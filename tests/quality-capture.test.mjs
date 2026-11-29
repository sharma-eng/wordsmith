import test from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';
import {
  Container as NativeContainer,
  Graphics as NativeGraphics,
  Rectangle as NativeRectangle,
  Texture as NativeTexture,
  TextureSource as NativeTextureSource,
} from 'pixi.js';
import {
  rasterizeDrawing,
  qualityCaptureFrame,
  qualityCaptureLimits,
  waitForQualityCapture,
  QualityCaptureError,
} from '../client/quality-capture.mjs';
import { PixiStage } from '../client/pixi-stage.mjs';
import { installVectorDOM, serializeVector } from './vector-dom.mjs';

const captureMark = (id, kind, extras = {}) => ({
  id,
  kind,
  x: 0,
  y: 0,
  width: 0,
  height: 0,
  path: '',
  text: '',
  fill: 'none',
  stroke: '#30362f',
  strokeWidth: 1.5,
  opacity: 1,
  fontSize: 18,
  fontFamily: 'sans',
  rotation: 0,
  motion: 'none',
  ...extras,
});
const captureDrawing = () => ({
  id: 'scope-one',
  label: 'A scoped thought',
  description: 'Only this drawing is approved for visual review.',
  x: 80,
  y: 100,
  width: 400,
  height: 240,
  primitives: [
    captureMark('shape', 'path', { path: 'M 20 190 Q 130 20 270 190 Z', fill: '#d9e5d6' }),
    captureMark('label', 'text', {
      x: 20,
      y: 220,
      width: 350,
      text: 'Only this scoped drawing',
      fill: '#30362f',
      stroke: 'none',
      fontFamily: 'serif',
      fontSize: 24,
    }),
  ],
});
const captureDeferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
};
const captureCRC = (bytes) => {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
};
function captureChunk(kind, data) {
  const name = Buffer.from(kind),
    output = Buffer.alloc(data.length + 12);
  output.writeUInt32BE(data.length, 0);
  name.copy(output, 4);
  data.copy(output, 8);
  output.writeUInt32BE(captureCRC(Buffer.concat([name, data])), data.length + 8);
  return output;
}
function capturePNG(width, height) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 6;
  const pixels = Buffer.alloc((width * 4 + 1) * height);
  return (
    'data:image/png;base64,' +
    Buffer.concat([
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
      captureChunk('IHDR', header),
      captureChunk('IDAT', deflateSync(pixels)),
      captureChunk('IEND', Buffer.alloc(0)),
    ]).toString('base64')
  );
}
function captureFixture(options = {}) {
  installVectorDOM();
  const state = { containers: [], vectors: [], generated: [], extracted: [], textures: [] };
  class Container {
    constructor() {
      this.children = [];
      this.parent = null;
      this.destroyCalls = [];
      state.containers.push(this);
    }
    addChild(child) {
      assert.equal(child.parent, null);
      this.children.push(child);
      child.parent = this;
      return child;
    }
    destroy(settings) {
      this.destroyCalls.push(settings);
      if (settings.children) for (const child of this.children) child.destroy(settings);
      this.destroyed = true;
    }
  }
  class Graphics extends Container {
    rect(...args) {
      this.rectangle = args;
      return this;
    }
    fill(color) {
      this.color = color;
      return this;
    }
  }
  class Text extends Container {
    constructor() {
      super();
      this.resolution = 1;
    }
  }
  class Rectangle {
    constructor(x, y, width, height) {
      Object.assign(this, { x, y, width, height });
    }
  }
  const PIXI = { Container, Graphics, Rectangle, Text };
  const renderer = {
    type: 1,
    context: { isLost: false },
    generateTexture(config) {
      state.generated.push(config);
      if (options.generate) return options.generate(config, state);
      const texture = {
        width: Math.max(1, Math.round(config.frame.width * config.resolution)),
        height: Math.max(1, Math.round(config.frame.height * config.resolution)),
        destroyCalls: [],
        destroy(source) {
          this.destroyCalls.push(source);
          this.destroyed = true;
        },
      };
      state.textures.push(texture);
      return texture;
    },
    extract: {
      base64(config) {
        state.extracted.push(config);
        return options.extract
          ? options.extract(config, state)
          : Promise.resolve(capturePNG(config.target.width, config.target.height));
      },
    },
  };
  const convert = (vector) => {
    state.vectors.push(serializeVector(vector));
    if (options.convert) return options.convert(vector, state, PIXI);
    const drawing = new Container(),
      text = new Text();
    drawing.addChild(text);
    return drawing;
  };
  return { state, PIXI, renderer, convert, drawing: captureDrawing() };
}
function assertCaptureDisposed(fixture) {
  for (const texture of fixture.state.textures) assert.deepEqual(texture.destroyCalls, [true]);
  for (const container of fixture.state.containers) {
    assert.equal(container.destroyed, true);
    assert.deepEqual(
      container.destroyCalls[0],
      { children: true, context: true, style: true },
      'Owned objects are disposed without forcibly destroying shared textures or sources',
    );
  }
}

test('scoped capture uses the installed Pixi v8 generateTexture/extract contract, fixed paper and no live camera', async () => {
  const fixture = captureFixture();
  document.getElementById = () => {
    throw Error('Credential and UI DOM must never be queried');
  };
  document.querySelector = document.getElementById;
  Object.defineProperty(fixture.renderer, 'canvas', {
    get() {
      throw Error('The live renderer canvas must not be captured');
    },
  });
  const snapshot = await rasterizeDrawing(fixture),
    frame = qualityCaptureFrame(fixture.drawing),
    call = fixture.state.generated[0];
  assert.deepEqual(Object.keys(snapshot), ['data_url', 'width', 'height']);
  assert.equal(snapshot.width, 1120);
  assert.equal(snapshot.height, 800);
  assert.deepEqual(call.frame, new fixture.PIXI.Rectangle(-280, -200, 560, 400));
  assert.equal(call.resolution, 2);
  assert.equal(call.antialias, true);
  assert.equal(call.clearColor, '#f7f5f0');
  assert.equal(call.target.parent, null);
  assert.equal(call.target.children.length, 2);
  assert.deepEqual(call.target.children[0].rectangle, [
    frame.x,
    frame.y,
    frame.logicalWidth,
    frame.logicalHeight,
  ]);
  assert.equal(call.target.children[0].color, '#f7f5f0');
  assert.equal(
    call.target.children[1].children[0].resolution,
    2,
    'Private text textures use capture resolution even on a 1x display',
  );
  assert.deepEqual(fixture.state.extracted[0], {
    target: fixture.state.textures[0],
    format: 'png',
    quality: 1,
  });
  assert.ok(fixture.state.vectors[0].includes('data-freeform-drawing="scope-one"'));
  assert.equal(fixture.state.vectors[0].includes('credential'), false);
  assertCaptureDisposed(fixture);
});

test('current and candidate use identical scope framing independent of placement and receive their own trusted vectors', async () => {
  const fixture = captureFixture(),
    a = await rasterizeDrawing(fixture),
    before = fixture.state.generated[0];
  const candidate = {
    ...fixture.drawing,
    x: 5000,
    y: 5000,
    primitives: fixture.drawing.primitives.map((p) =>
      p.kind === 'path' ? { ...p, path: 'M20 190 Q130 90 270 190 Z' } : p,
    ),
  };
  const b = await rasterizeDrawing({ ...fixture, drawing: candidate }),
    after = fixture.state.generated[1];
  assert.equal(a.width, b.width);
  assert.equal(a.height, b.height);
  assert.deepEqual(before.frame, after.frame);
  assert.equal(before.resolution, after.resolution);
  assert.notEqual(before.target, after.target);
  assert.notEqual(fixture.state.vectors[0], fixture.state.vectors[1]);
  assert.equal(fixture.drawing.primitives[0].path, 'M 20 190 Q 130 20 270 190 Z');
  assertCaptureDisposed(fixture);
});

test('native Graphics teardown keeps a shared fill texture alive while the owned render texture is destroyed', async () => {
  const fixture = captureFixture(),
    shared = new NativeTexture({ source: new NativeTextureSource({ width: 2, height: 2 }) });
  let destroyed = 0;
  const destroy = shared.destroy.bind(shared);
  shared.destroy = (value) => {
    destroyed++;
    destroy(value);
  };
  const PIXI = { Container: NativeContainer, Graphics: NativeGraphics, Rectangle: NativeRectangle };
  const convert = () => {
    const root = new NativeContainer(),
      shape = new NativeGraphics();
    shape.rect(0, 0, 40, 40).fill({ texture: shared });
    root.addChild(shape);
    return root;
  };
  await rasterizeDrawing({ ...fixture, PIXI, convert });
  assert.equal(fixture.state.generated[0].target.destroyed, true);
  assert.equal(destroyed, 0);
  assert.equal(shared.destroyed, false);
  assert.deepEqual(
    fixture.state.textures[0].destroyCalls,
    [true],
    'Only the owned capture RenderTexture destroys its GPU source',
  );
  shared.destroy(true);
});

test('capture explicitly waits for registered typefaces and glyphs before converting text', async () => {
  const fixture = captureFixture(),
    readiness = captureDeferred(),
    loaded = [];
  document.fonts = {
    ready: readiness.promise,
    load: async (font, text) => {
      loaded.push({ font, text });
      return [];
    },
  };
  const pending = rasterizeDrawing(fixture);
  await Promise.resolve();
  assert.equal(fixture.state.vectors.length, 0);
  readiness.resolve();
  await pending;
  assert.deepEqual(loaded, [{ font: '24px "Instrument Serif"', text: 'Only this scoped drawing' }]);
  assertCaptureDisposed(fixture);
});

test('dimensions use 2x for ordinary scopes and enforce the same pixel and byte budgets for large scopes', async () => {
  const fixture = captureFixture(),
    large = { ...fixture.drawing, x: 0, y: 0, width: 6000, height: 6000 };
  const image = await rasterizeDrawing({ ...fixture, drawing: large }),
    largeFrame = fixture.state.generated[0];
  assert.equal(image.width, 1536);
  assert.equal(image.height, 1536);
  assert.ok(largeFrame.resolution < 1);
  assert.ok(image.width * image.height <= qualityCaptureLimits.maxPixels);
  const fractional = qualityCaptureFrame({ ...fixture.drawing, width: 400.25, height: 240.25 });
  assert.equal(fractional.logicalWidth, 561);
  assert.equal(fractional.logicalHeight, 401);
  assert.equal(fractional.width, 1122);
  assertCaptureDisposed(fixture);
});

test('GPU unavailability, invalid geometry and unavailable conversion fail explicitly without falling back to JSON', async () => {
  const fixture = captureFixture();
  fixture.renderer.context.isLost = true;
  await assert.rejects(
    rasterizeDrawing(fixture),
    (error) => error instanceof QualityCaptureError && error.code === 'CAPTURE_UNAVAILABLE',
  );
  assert.equal(fixture.state.generated.length, 0);
  fixture.renderer.context.isLost = false;
  fixture.renderer.type = 4;
  await assert.rejects(rasterizeDrawing(fixture), /GPU image capture is unavailable/);
  fixture.renderer.type = 1;
  await assert.rejects(
    rasterizeDrawing({ ...fixture, drawing: { ...fixture.drawing, width: 100000 } }),
  );
  const noConvert = captureFixture({ convert: () => null });
  await assert.rejects(rasterizeDrawing(noConvert), /independent offstage/);
  assertCaptureDisposed(noConvert);
  const noTexture = captureFixture({ generate: () => null });
  await assert.rejects(rasterizeDrawing(noTexture), /did not create a scoped texture/);
  assertCaptureDisposed(noTexture);
});

test('capture does not attach, render or destroy a converter result owned by the live stage', async () => {
  let shared;
  const fixture = captureFixture({
    convert: (_, __, PIXI) => {
      const live = new PIXI.Container();
      shared = new PIXI.Container();
      live.addChild(shared);
      return shared;
    },
  });
  await assert.rejects(rasterizeDrawing(fixture), /independent offstage/);
  assert.equal(shared.destroyed, undefined);
  assert.ok(shared.parent);
  assert.equal(fixture.state.generated.length, 0);
  assert.equal(fixture.state.containers[0].destroyed, true, 'The private target is still disposed');
});

test('aborted capture cannot begin rendering, and cancellation during font readiness never captures later', async () => {
  const before = captureFixture(),
    cancelled = new AbortController();
  cancelled.abort();
  await assert.rejects(
    rasterizeDrawing({ ...before, signal: cancelled.signal }),
    (error) => error.name === 'AbortError',
  );
  assert.equal(before.state.containers.length, 0);
  const fixture = captureFixture(),
    ready = captureDeferred(),
    controller = new AbortController();
  document.fonts = { ready: ready.promise };
  const pending = rasterizeDrawing({ ...fixture, signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, (error) => error.name === 'AbortError');
  ready.resolve();
  await Promise.resolve();
  assert.equal(fixture.state.generated.length, 0);
});

test('cancellation during asynchronous PNG extraction rejects immediately, disposes resources and suppresses late completion', async () => {
  const delayed = captureDeferred(),
    controller = new AbortController(),
    fixture = captureFixture({ extract: () => delayed.promise });
  let resolved = false;
  const pending = rasterizeDrawing({ ...fixture, signal: controller.signal });
  pending.then(
    () => {
      resolved = true;
    },
    () => {},
  );
  for (let i = 0; i < 4 && !fixture.state.extracted.length; i++) await Promise.resolve();
  assert.equal(fixture.state.extracted.length, 1);
  const texture = fixture.state.textures[0];
  controller.abort();
  await assert.rejects(pending, (error) => error.name === 'AbortError');
  assertCaptureDisposed(fixture);
  delayed.resolve(capturePNG(texture.width, texture.height));
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(resolved, false);
});

test('extraction failures, malformed data, mismatched dimensions and oversize PNGs all clean up GPU resources', async () => {
  const invalid = [
    () => Promise.reject(Error('GPU readback failed')),
    () => 'data:application/json;base64,e30=',
    () => 'data:image/png;base64,***=',
    () => capturePNG(1, 1),
    () =>
      'data:image/png;base64,' +
      'A'.repeat(Math.ceil((qualityCaptureLimits.maxPNGBytes + 3) / 3) * 4),
    (config) => capturePNG(config.target.width, config.target.height).slice(0, -16),
  ];
  for (const extract of invalid) {
    const fixture = captureFixture({ extract });
    await assert.rejects(rasterizeDrawing(fixture));
    assertCaptureDisposed(fixture);
  }
});

test('PixiStage capture waits for initialization and uses its bound trusted converter without reading live camera state', async () => {
  const fixture = captureFixture(),
    startup = captureDeferred(),
    stage = Object.create(PixiStage.prototype);
  Object.assign(stage, {
    initializing: startup.promise,
    P: fixture.PIXI,
    ready: false,
    app: { renderer: fixture.renderer },
    convert(vector) {
      assert.equal(this, stage);
      return fixture.convert(vector);
    },
  });
  Object.defineProperty(stage, 'root', {
    get() {
      throw Error('The live root must not be captured');
    },
  });
  const pending = stage.captureDrawing(fixture.drawing);
  await Promise.resolve();
  assert.equal(fixture.state.generated.length, 0);
  stage.ready = true;
  startup.resolve();
  const image = await pending;
  assert.equal(image.width, 1120);
  assertCaptureDisposed(fixture);
  stage.ready = false;
  await assert.rejects(stage.captureDrawing(fixture.drawing), /GPU image capture is unavailable/);
  const cancelled = new AbortController();
  cancelled.abort();
  await assert.rejects(
    stage.captureDrawing(fixture.drawing, { signal: cancelled.signal }),
    (error) => error.name === 'AbortError',
  );
});

test('readiness races remove abort listeners and never resolve after cancellation', async () => {
  const controller = new AbortController(),
    pending = captureDeferred();
  let adds = 0,
    removes = 0;
  const signal = {
    get aborted() {
      return controller.signal.aborted;
    },
    addEventListener(...args) {
      adds++;
      controller.signal.addEventListener(...args);
    },
    removeEventListener(...args) {
      removes++;
      controller.signal.removeEventListener(...args);
    },
  };
  const value = waitForQualityCapture(pending.promise, signal);
  controller.abort();
  await assert.rejects(value, (error) => error.name === 'AbortError');
  pending.resolve(4);
  await Promise.resolve();
  assert.equal(adds, 1);
  assert.equal(removes, 1);
});
