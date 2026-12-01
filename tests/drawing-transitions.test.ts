import test from 'node:test';
import assert from 'node:assert/strict';
import { Container, Graphics } from 'pixi.js';
import { PixiStage } from '../client/pixi-stage.ts';
import {
  drawingArrivalFrame,
  drawingEditMs,
  drawingFlowContours,
  drawingFlowOpacity,
  easeDrawing,
  pointAlongDrawing,
} from '../client/freeform-motion.ts';
import type { Drawing, Primitive } from '../shared/scene.ts';

function mark(id: string, changes: Partial<Primitive> = {}): Primitive {
  return {
    id,
    kind: 'rect',
    x: 40,
    y: 40,
    width: 60,
    height: 40,
    path: '',
    text: '',
    fill: '#669977',
    stroke: 'none',
    strokeWidth: 1,
    opacity: 1,
    fontSize: 16,
    fontFamily: 'sans',
    rotation: 0,
    motion: 'none',
    ...changes,
  };
}
function drawing(primitives: Primitive[], changes: Partial<Drawing> = {}): Drawing {
  return {
    id: 'drawing',
    label: 'A thought',
    description: '',
    x: 0,
    y: 0,
    width: 400,
    height: 240,
    primitives,
    ...changes,
  };
}

// Real retained Pixi containers run the production synchronizer and animation
// loop. Only the GPU and SVG conversion are replaced for this focused test.
function nativeStage() {
  const stage = Object.create(PixiStage.prototype) as PixiStage;
  let stops = 0;
  const geometry = { nodes: new Map(), edges: new Map(), focusIds: [], scene: null };
  Object.assign(stage, {
    P: { Container, Graphics },
    geometry,
    nodes: new Map(),
    edges: new Map(),
    nodeLayer: new Container(),
    root: new Container(),
    tokens: new Map(),
    preference: { matches: false },
    ready: true,
    motionPaused: false,
    retiringNodes: [],
    isChangingTheme: false,
    svg: { viewBox: { baseVal: { x: 0, y: 0, width: 500, height: 300 } } },
    surface: { dataset: {} },
    app: {
      screen: { width: 500, height: 300 },
      renderer: { render() {} },
      ticker: {
        stop() {
          stops++;
        },
      },
    },
    world: { reconcile() {}, step() {}, moving: false, flows: new Map(), snapshot: () => [] },
    explanationWorld: { reconcile() {}, step() {}, moving: false },
    applyExplanationFrames() {},
    resize() {},
    syncDecorations() {},
    syncEdges() {},
    invalidate() {},
    drawEffects() {},
    drawExplanationEffects() {},
    effectsPlan: () => ({ pools: [], tokens: [], buffers: [], wraps: [] }),
    convert(element) {
      const root = new Container();
      const content = new Container();
      content.position.set(-element.drawing.width / 2, -element.drawing.height / 2);
      root.addChild(content);
      for (const primitive of element.drawing.primitives) {
        const object = new Container();
        const x = primitive.kind === 'path' ? primitive.x : 0;
        const y = primitive.kind === 'path' ? primitive.y : 0;
        object.position.set(x, y);
        Object.assign(object, {
          freeformMotion: {
            id: primitive.id,
            kind: primitive.motion,
            x,
            y,
            alpha: primitive.opacity,
            scaleX: 1,
            scaleY: 1,
            elapsedMs: 0,
            transitionMs: 0,
            arrivalMs: 0,
            isEntering: false,
            isText: false,
            isCrossfading: false,
          },
        });
        content.addChild(object);
      }
      return root;
    },
  });
  function paint(drawings: Drawing[]) {
    geometry.nodes.clear();
    for (const current of drawings) {
      const point = { x: current.x + current.width / 2, y: current.y + current.height / 2 };
      geometry.nodes.set(current.id, {
        drawing: current,
        content: { drawing: current },
        signature: JSON.stringify(current),
        point,
        target: point,
      });
    }
    geometry.scene = {
      title: '',
      type: 'freeform',
      nodes: drawings.map((current) => ({ id: current.id })),
    };
    stage.sync();
  }
  const object = (id: string) =>
    stage.nodes.get('drawing')!.freeformMotion!.find((item) => item.freeformMotion!.id === id)!;
  return {
    stage,
    paint,
    object,
    get stops() {
      return stops;
    },
  };
}

test('ordinary marks arrive gently while factual words remain fully readable, and streamed additions retain native identity', () => {
  const f = nativeStage();
  const shape = mark('shape');
  const text = mark('text', { kind: 'text', text: 'Exactly 2 workers' });
  const source = drawing([shape, text]);
  const canonical = structuredClone(source);
  f.paint([source]);
  f.stage.update(0);
  assert.equal(f.object('shape').alpha, 0);
  assert.equal(f.object('text').alpha, 1);
  f.stage.update(0.21);
  const retained = f.object('shape');
  assert.equal(retained.alpha, 0.5);
  f.paint([drawing([shape, text, mark('new-detail')])]);
  assert.equal(f.object('shape'), retained);
  f.stage.update(0);
  assert.equal(retained.alpha, 0.5, 'A later streamed mark does not restart earlier arrivals');
  assert.equal(f.object('new-detail').alpha, 0);
  assert.deepEqual(source, canonical, 'Animation does not mutate canonical geometry or words');
  f.stage.update(1);
  assert.equal(f.object('shape').alpha, 1);
  assert.equal(f.stage.surface.dataset.freeformMotion, 'false');
  assert.ok(f.stops > 0, 'Finite entrances stop requesting frames');
});

test('interrupted movement continues from the displayed position and size with gentle starts and stops', () => {
  const f = nativeStage();
  f.paint([drawing([mark('shape')])]);
  f.stage.update(1);
  f.paint([drawing([mark('shape', { x: 120, width: 120 })])]);
  f.stage.update(0.21);
  const displayed = () => {
    const object = f.object('shape');
    const primitive = f.stage.nodes.get('drawing')!.drawing!.primitives[0];
    return { x: object.x + primitive.x * object.scale.x, width: primitive.width * object.scale.x };
  };
  assert.deepEqual(displayed(), { x: 80, width: 90 });
  f.paint([drawing([mark('shape', { x: 200, width: 180 })])]);
  f.stage.update(0);
  assert.deepEqual(displayed(), { x: 80, width: 90 });
  f.stage.update(0.21);
  assert.deepEqual(displayed(), { x: 140, width: 135 });
  f.stage.update(0.21);
  assert.deepEqual(displayed(), { x: 200, width: 180 });
  assert.ok(easeDrawing(0.001) < 0.00001);
  assert.ok(1 - easeDrawing(0.999) < 0.00001);
});

test('path repairs and removals crossfade in bounded layers, but corrected words are never ghosted', () => {
  const f = nativeStage();
  const path = mark('outline', { kind: 'path', x: 0, y: 0, path: 'M 20 20 L 100 20' });
  const text = mark('text', { kind: 'text', text: '3 workers' });
  f.paint([drawing([path, text])]);
  f.stage.update(1);
  const oldPath = f.object('outline');
  const oldWords = f.object('text');
  f.paint([
    drawing([
      { ...path, path: 'M 20 20 Q 60 60 100 20' },
      { ...text, text: '2 workers' },
    ]),
  ]);
  f.stage.update(0);
  assert.equal(oldWords.destroyed, true);
  assert.equal(oldPath.destroyed, false);
  assert.equal(f.object('text').alpha, 1);
  assert.equal(f.object('outline').alpha, 0);
  f.stage.update(0.21);
  assert.equal(f.object('outline').alpha, 0.5);
  assert.equal(f.stage.nodes.get('drawing')!.outgoing![0].container.alpha, 0.5);
  for (let index = 0; index < 5; index++) {
    f.paint([
      drawing([
        { ...path, path: `M 20 20 Q 60 ${70 + index} 100 20` },
        { ...text, text: '2 workers' },
      ]),
    ]);
    f.stage.update(0.04);
    assert.ok(f.stage.nodes.get('drawing')!.outgoing!.length <= 2);
  }
  f.stage.update(1);
  assert.equal(f.stage.nodes.get('drawing')!.outgoing!.length, 0);
  assert.equal(oldPath.destroyed, true);
});

test('scope movement is smooth, pause/reduced motion settle all transient layers, and clear is immediate', () => {
  for (const shouldPause of [true, false]) {
    const f = nativeStage();
    const path = mark('outline', { kind: 'path', path: 'M 0 0 L 40 40' });
    f.paint([drawing([path])]);
    f.stage.update(1);
    f.paint([drawing([{ ...path, path: 'M 0 0 L 60 40' }], { x: 200 })]);
    f.stage.update(0.21);
    assert.equal(f.stage.nodes.get('drawing')!.container.x, 300);
    if (shouldPause) f.stage.setMotionPaused(true);
    else {
      f.stage.preference!.matches = true;
      f.stage.update(0);
    }
    assert.equal(f.stage.nodes.get('drawing')!.container.x, 400);
    assert.equal(f.object('outline').alpha, 1);
    assert.equal(f.stage.nodes.get('drawing')!.outgoing!.length, 0);
    f.paint([]);
    assert.equal(f.stage.nodeLayer.children.length, 0);
  }
});

test('removed marks and scopes fade without retaining old factual text', () => {
  const f = nativeStage();
  const shape = mark('shape');
  const text = mark('text', { kind: 'text', text: '2 workers' });
  const other = drawing([mark('other-shape')], { id: 'other', x: 500 });
  f.paint([drawing([shape, text]), other]);
  f.stage.update(1);
  const removed = f.object('shape');
  f.paint([drawing([text]), other]);
  f.stage.update(0);
  assert.equal(removed.destroyed, false);
  f.stage.update(0.42);
  assert.equal(removed.destroyed, true);
  f.paint([drawing([shape, text]), other]);
  f.stage.update(1);
  const oldContainer = f.stage.nodes.get('drawing')!.container;
  const oldText = f.object('text');
  f.paint([other]);
  f.stage.update(0.21);
  assert.equal(oldText.destroyed, true);
  assert.equal(oldContainer.alpha, 0.5);
  f.stage.update(0.21);
  assert.equal(oldContainer.destroyed, true);
});

test('changing a scope boundary preserves the displayed mark position through the whole transition', () => {
  const f = nativeStage();
  f.paint([drawing([mark('shape')])]);
  f.stage.update(1);
  const retained = f.object('shape');
  f.paint([drawing([mark('shape')], { width: 600 })]);
  for (const seconds of [0, 0.21, 0.21]) {
    f.stage.update(seconds);
    const native = f.stage.nodes.get('drawing')!;
    assert.equal(f.object('shape'), retained);
    assert.equal(native.container.x - 300 + retained.x + 40 * retained.scale.x, 40);
  }
});

test('flow particles fade around pen lifts rather than visibly jumping between separate contours', () => {
  const points = [
    { x: 0, y: 0, isMove: true },
    { x: 50, y: 0 },
    { x: 100, y: 0 },
    { x: 200, y: 0, isMove: true },
    { x: 250, y: 0 },
    { x: 300, y: 0 },
  ];
  const contours = drawingFlowContours(points);
  assert.deepEqual(contours, [
    { from: 0, to: 0.4 },
    { from: 0.6, to: 1 },
  ]);
  assert.equal(drawingFlowOpacity(contours, 0.2), 0.85);
  assert.equal(drawingFlowOpacity(contours, 0.4), 0);
  assert.equal(drawingFlowOpacity(contours, 0.5), 0);
  assert.equal(drawingFlowOpacity(contours, 0.6), 0);
  assert.equal(drawingFlowOpacity(contours, 0.8), 0.85);
  assert.equal(pointAlongDrawing(points, 0.599).x, 100);
  assert.equal(pointAlongDrawing(points, 0.6).x, 200);
  assert.deepEqual(drawingArrivalFrame(drawingEditMs, false), { alpha: 1, y: 0 });
});
