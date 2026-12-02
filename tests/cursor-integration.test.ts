import { createUiStore } from '../client/ui/store.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { VectorElement } from './vector-dom.ts';
import { validateFreeformScene, applyRefinementDrawing } from '../client/freeform.ts';
import { rebaseMainDecision, rebaseMainPreview } from '../client/cursor-patches.ts';
import { CursorOverlay } from '../client/cursor-overlay.ts';
import { handleRequest } from '../worker/index.ts';
import { PixiStage } from '../client/pixi-stage.ts';
import { qualityPNG, qualityAccepted } from './quality-fixtures.ts';
const primitive = (id, kind, extra = {}) => ({
  id,
  kind,
  x: 0,
  y: 0,
  width: 0,
  height: 0,
  path: '',
  text: '',
  fill: 'none',
  stroke: '#6385a6',
  strokeWidth: 2,
  opacity: 1,
  fontSize: 20,
  fontFamily: 'sans',
  rotation: 0,
  motion: 'none',
  ...extra,
});
const drawing = (id, x, fact = id) => ({
  id,
  label: id,
  description: fact,
  x,
  y: 140,
  width: 340,
  height: 260,
  primitives: [
    primitive('outline', 'path', {
      path: 'M 20 160 L 100 60 L 180 160',
    }),
    primitive('label', 'text', {
      x: 20,
      y: 220,
      width: 300,
      text: fact,
      fill: '#303b40',
      stroke: 'none',
      strokeWidth: 0,
    }),
  ],
});
const update = (drawings, focus = drawings.at(-1)?.id) => ({
  action: 'update',
  title: 'A landscape taking shape',
  drawings,
  remove_ids: [],
  focus_ids: focus ? [focus] : [],
});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn) {
  const start = Date.now();
  while (!fn()) {
    if (Date.now() - start > 2500) throw Error('Timed out waiting for the application state.');
    await sleep(5);
  }
}
function sse(value) {
  return 'data: ' + JSON.stringify(value) + '\n\n';
}
function responseStream(body, signal) {
  let controller;
  const stream = new ReadableStream({
    start(c) {
      controller = c;
    },
  });
  return {
    body,
    signal,
    open: true,
    response: new Response(stream),
    delta(value) {
      controller.enqueue(
        new TextEncoder().encode(
          sse({
            type: 'response.output_text.delta',
            delta: value,
          }),
        ),
      );
    },
    finish(value = '') {
      if (value) this.delta(value);
      controller.enqueue(
        new TextEncoder().encode(
          sse({
            type: 'response.completed',
          }),
        ),
      );
      controller.close();
      this.open = false;
    },
  };
}
function completeResponse(value) {
  return new Response(
    sse({
      type: 'response.output_text.delta',
      delta: JSON.stringify(value),
    }) +
      sse({
        type: 'response.completed',
      }),
  );
}
test('main patches rebase on live refinements, including unchanged snapshot echoes and partial previews', () => {
  const a = drawing('valley', 40),
    b = drawing('river', 430, '3 branches'),
    baseline = validateFreeformScene({
      title: 'Landscape',
      type: 'freeform',
      drawings: [a, b],
    });
  const refined = applyRefinementDrawing(a, {
    action: 'refine',
    scope_id: a.id,
    base_version: 1,
    primitives: [
      {
        ...a.primitives[0],
        path: 'M 20 160 Q 100 20 180 160',
      },
    ],
    remove_ids: [],
  });
  const current = validateFreeformScene({
      ...baseline,
      drawings: [refined, b],
    }),
    c = drawing('village', 820);
  const decision = rebaseMainDecision(update([a, c]), baseline, current);
  assert.equal(
    decision.scene.drawings.find((d) => d.id === 'valley').primitives[0].path,
    refined.primitives[0].path,
  );
  assert.deepEqual(decision.changedIds, ['village']);
  const preview = rebaseMainPreview(
    {
      action: 'update',
      changedIds: ['village'],
      scene: validateFreeformScene({
        ...baseline,
        drawings: [a, b, c],
      }),
    },
    current,
  );
  assert.equal(preview.scene.drawings[0].primitives[0].path, refined.primitives[0].path);
});
test('cursor SVG visibility uses the real hidden attribute and follows the camera without moving it', () => {
  const original = globalThis.document;
  globalThis.document = {
    createElementNS: (_, tag) => {
      const el = new VectorElement(tag);
      el.removeAttribute = (name) => el.attributes.delete(name);
      return el;
    },
  };
  try {
    const svg = document.createElementNS('', 'svg'),
      camera = {
        current: {
          x: 0,
          y: 0,
          width: 1300,
          height: 800,
        },
      },
      before = structuredClone(camera.current);
    svg.setAttribute('hidden', '');
    const overlay = new CursorOverlay(
      svg,
      {
        getBoundingClientRect: () => ({
          width: 1200,
        }),
      },
      camera,
    );
    overlay.setScene(
      validateFreeformScene({
        title: 'Test',
        type: 'freeform',
        drawings: [drawing('valley', 40)],
      }),
    );
    overlay.activity({
      id: 'main',
      state: 'composing',
      scopeId: 'valley',
    });
    assert.equal(svg.hasAttribute('hidden'), false);
    assert.equal(
      svg.querySelector('[data-drawing-cursor="main"]').getAttribute('data-cursor-scope'),
      'valley',
    );
    assert.deepEqual(camera.current, before);
    overlay.clear();
    assert.equal(svg.hasAttribute('hidden'), true);
  } finally {
    globalThis.document = original;
  }
});
test('real app streams its first primitive, refines an older region during newer speech, and rejects stale corrections/undo/clear', async (t) => {
  class Element extends VectorElement {
    constructor(tag = 'div') {
      super(tag);
      this.value = '';
      this.hidden = false;
      this.dataset = {};
      this.listeners = {};
      this.classes = new Set();
      this.classList = {
        toggle: (k, v) => {
          const next = v ?? !this.classes.has(k);
          next ? this.classes.add(k) : this.classes.delete(k);
          return next;
        },
        add: (k) => this.classes.add(k),
        remove: (k) => this.classes.delete(k),
        contains: (k) => this.classes.has(k),
      };
    }
    removeAttribute(key) {
      this.attributes.delete(key);
    }
    addEventListener(type, fn) {
      this.listeners[type] = fn;
    }
    click() {
      return this.onclick?.({
        target: this,
        preventDefault() {},
      });
    }
    focus() {
      document.activeElement = this;
    }
    getBoundingClientRect() {
      return {
        width: 1200,
        height: 700,
        left: 0,
        top: 0,
      };
    }
  }
  const previous = {
      document: globalThis.document,
      window: globalThis.window,
      fetch: globalThis.fetch,
      capture: PixiStage.prototype.captureDrawing,
    },
    elements = new Map(),
    main = [],
    background = [],
    reviews = [];
  PixiStage.prototype.captureDrawing = async () => qualityPNG();
  const get = (id) => {
      if (!elements.has(id))
        elements.set(id, new Element(id === 'visual' || id === 'cursor-overlay' ? 'svg' : 'div'));
      return elements.get(id);
    },
    a = drawing('valley', 40),
    b = drawing('river', 430, '3 branches'),
    c = drawing('village', 820),
    d = drawing('forest', 40);
  d.y = 460;
  globalThis.document = {
    getElementById: get,
    createElement: (tag) => new Element(tag),
    createElementNS: (_, tag) => new Element(tag),
    querySelectorAll: () => [],
    addEventListener() {},
    body: new Element('body'),
    activeElement: null,
  };
  globalThis.window = {
    innerWidth: 1200,
    matchMedia: () => ({
      matches: true,
      addEventListener() {},
    }),
  };
  globalThis.fetch = async (url, options) => {
    if (url === '/api/config')
      return Response.json({
        configured: true,
        model: 'gpt-4.1-mini',
        connectionSource: 'app',
      });
    if (url.startsWith('/api/traffic'))
      return Response.json({
        tracked: true,
        is_owner: false,
      });
    const body = JSON.parse(options.body);
    if (url === '/api/scene') {
      assert.equal(body.visualProtocol, 7);
      const call = responseStream(body, options.signal);
      main.push(call);
      return call.response;
    }
    if (url === '/api/review') {
      assert.ok(body.current_image.data_url.startsWith('data:image/png;base64,'));
      assert.ok(body.candidate_image.data_url.startsWith('data:image/png;base64,'));
      if (body.scope_id !== 'valley') return completeResponse(qualityAccepted);
      const call = responseStream(body, options.signal);
      reviews.push(call);
      return call.response;
    }
    assert.equal(url, '/api/refine');
    assert.ok(body.current_image.data_url.startsWith('data:image/png;base64,'));
    if (
      body.pass === 2 ||
      body.scope_id === 'village' ||
      (body.scope_id === 'river' && body.scope.description === '2 branches')
    )
      return completeResponse({
        action: 'done',
        scope_id: body.scope_id,
        base_version: body.base_version,
        primitives: [],
        remove_ids: [],
      });
    const call = responseStream(body, options.signal);
    background.push(call);
    return call.response;
  };
  t.after(async () => {
    await controller.dispose();
    for (const call of [...main, ...background, ...reviews]) if (call.open) call.finish();
    PixiStage.prototype.captureDrawing = previous.capture;
    Object.assign(globalThis, {
      document: previous.document,
      window: previous.window,
      fetch: previous.fetch,
    });
  });
  const ui = createUiStore();
  const { createCanvasController } = await import('../client/canvas-controller.ts?integration');
  const controller = createCanvasController(ui),
    actions = controller.actions;
  await until(() => ui.getSnapshot().modelStatus === 'connected');
  const say = (words) => {
    actions.updateTranscript(words);
  };
  say('Draw a valley and a river with 3 branches.');
  await until(() => main.length === 1);
  const first = JSON.stringify(update([a, b])),
    cut = first.indexOf(JSON.stringify(a.primitives[0])) + JSON.stringify(a.primitives[0]).length;
  main[0].delta(first.slice(0, cut));
  await until(() => get('visual').querySelector('[data-freeform-primitive="outline"]'));
  assert.equal(
    main[0].open,
    true,
    'A useful primitive is visible before the drawing and response close',
  );
  assert.equal(get('cursor-overlay').hasAttribute('hidden'), false);
  assert.equal(background.length, 0, 'Main has priority before its first response finishes');
  main[0].finish(first.slice(cut));
  await until(() => background.length === 2);
  const oldA = background.find((call) => call.body.scope_id === 'valley'),
    oldB = background.find((call) => call.body.scope_id === 'river');
  assert.ok(oldA && oldB, 'Two real independent requests own distinct earlier scopes');
  say('Draw a valley and a river with 3 branches. Add a village.');
  await until(() => main.length === 2);
  const second = JSON.stringify(update([a, c])),
    secondCut =
      second.indexOf(JSON.stringify(c.primitives[0]), second.indexOf('"id":"village"')) +
      JSON.stringify(c.primitives[0]).length;
  main[1].delta(second.slice(0, secondCut));
  await until(() => get('visual').querySelector('[data-node="village"]'));
  const viewBefore = get('visual').getAttribute('viewBox'),
    aRefined = {
      ...a.primitives[0],
      path: 'M 20 160 Q 100 20 180 160',
    };
  const refinement = JSON.stringify({
    action: 'refine',
    scope_id: 'valley',
    base_version: oldA.body.base_version,
    primitives: [aRefined],
    remove_ids: [],
  });
  const refineCut = refinement.indexOf(JSON.stringify(aRefined)) + JSON.stringify(aRefined).length;
  oldA.delta(refinement.slice(0, refineCut));
  await sleep(10);
  assert.notEqual(
    get('visual').querySelector('[data-node="valley"]').querySelector('path').getAttribute('d'),
    aRefined.path,
    'An unreviewed candidate never becomes visible',
  );
  oldA.finish(refinement.slice(refineCut));
  await until(() => reviews.length === 1);
  assert.ok(
    get('cursor-overlay').querySelector('[data-drawing-cursor="refine-1"]'),
    'The real worker cursor remains visible while inspecting pixels',
  );
  reviews[0].finish(JSON.stringify(qualityAccepted));
  await until(
    () =>
      get('visual')
        .querySelector('[data-node="valley"]')
        .querySelector('path')
        .getAttribute('d') === aRefined.path,
  );
  assert.equal(
    main[1].open,
    true,
    'An older component actually improves while main is still composing newer speech',
  );
  assert.equal(
    get('visual').getAttribute('viewBox'),
    viewBefore,
    'Background work never steals the main camera',
  );
  assert.equal(
    get('visual').querySelector('[data-node="village"]').getAttribute('data-focused'),
    'true',
  );
  assert.equal(oldA.signal.aborted, false);
  main[1].finish(second.slice(secondCut));
  await until(() => ui.getSnapshot().renderStatus.startsWith('LIVE ·'));
  assert.equal(
    get('visual').querySelector('[data-node="valley"]').querySelector('path').getAttribute('d'),
    aRefined.path,
    'An unchanged old snapshot echo cannot overwrite refinement',
  );
  say(ui.getSnapshot().transcript + ' Actually the river has 2 branches, not 3.');
  await until(() => main.length === 3);
  const corrected = {
    ...b,
    description: '2 branches',
    primitives: b.primitives.map((p) =>
      p.kind === 'text'
        ? {
            ...p,
            text: '2 branches',
          }
        : p,
    ),
  };
  main[2].finish(JSON.stringify(update([corrected], 'river')));
  await until(() =>
    get('visual').querySelector('[data-node="river"]').textContent.includes('2 branches'),
  );
  assert.equal(
    oldB.signal.aborted,
    true,
    'A main correction cancels only its superseded worker lease',
  );
  oldB.finish(
    JSON.stringify({
      action: 'refine',
      scope_id: 'river',
      base_version: oldB.body.base_version,
      primitives: [b.primitives[1]],
      remove_ids: [],
    }),
  );
  await sleep(10);
  assert.ok(
    !get('visual').querySelector('[data-node="river"]').textContent.includes('3 branches'),
    'A late background stream cannot restore an old fact',
  );
  say(ui.getSnapshot().transcript + ' Add a forest.');
  await until(() => main.length === 4);
  main[3].finish(JSON.stringify(update([d])));
  await until(() => background.some((call) => call.body.scope_id === 'forest'));
  const oldForest = background.find((call) => call.body.scope_id === 'forest');
  actions.toggleRefinements();
  assert.equal(oldForest.signal.aborted, true);
  assert.equal(ui.getSnapshot().refinementButtonLabel, 'Resume minions');
  actions.undoVisual();
  assert.equal(get('visual').querySelector('[data-node="forest"]'), null);
  oldForest.finish(
    JSON.stringify({
      action: 'refine',
      scope_id: 'forest',
      base_version: oldForest.body.base_version,
      primitives: [
        {
          ...d.primitives[0],
          path: 'M 30 160 L 90 30 L 200 160',
        },
      ],
      remove_ids: [],
    }),
  );
  await sleep(10);
  assert.equal(
    get('visual').querySelector('[data-node="forest"]'),
    null,
    'Undo cancels the entire stale refinement epoch',
  );
  actions.cancelRefinements();
  assert.match(ui.getSnapshot().refinementStatus, /cancelled|paused/);
  actions.clearCanvas();
  assert.equal(get('visual').children.length, 0);
  assert.equal(get('cursor-overlay').hasAttribute('hidden'), true);
});
test('freeform API uses scoped schemas, safe prior snapshots and consistent header/body limits', async () => {
  const scope = drawing('valley', 40),
    prior = validateFreeformScene({
      title: 'Landscape',
      type: 'freeform',
      drawings: [scope],
    });
  let payload;
  const fetcher = async (_, options) => {
    payload = JSON.parse(options.body);
    return new Response('');
  };
  const request = (body) =>
    new Request('https://canvas.test/api/scene', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });
  await handleRequest(
    request({
      transcript: 'Draw a valley.',
      visualProtocol: 5,
      previous: prior,
    }),
    {
      OPENAI_API_KEY: 'fixture-secret',
    },
    fetcher,
  );
  assert.equal(
    payload.text.format.schema.properties.drawings.items.properties.primitives.items.properties.kind.enum.includes(
      'path',
    ),
    true,
  );
  assert.deepEqual(JSON.parse(payload.input[0].content).previous_scene.drawings, [scope]);
  assert.equal(payload.store, false);
  assert.ok(!JSON.stringify(payload).includes('fixture-secret'));
  const refinement = new Request('https://canvas.test/api/refine', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      transcript: 'Draw a valley.',
      scope,
      scope_id: scope.id,
      base_version: 2,
      pass: 1,
      context: {},
    }),
  });
  const response = await handleRequest(
    refinement,
    {
      OPENAI_API_KEY: 'fixture-secret',
    },
    fetcher,
  );
  assert.equal(response.status, 200);
  assert.equal(payload.text.format.name, 'scoped_visual_refinement');
  const large = JSON.stringify({
    transcript: 'Draw a valley.',
    visualProtocol: 5,
    previous: prior,
    ignored_padding: ' '.repeat(97000),
  });
  const largeResponse = await handleRequest(
    new Request('https://canvas.test/api/scene', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': String(Buffer.byteLength(large)),
      },
      body: large,
    }),
    {
      OPENAI_API_KEY: 'fixture-secret',
    },
    fetcher,
  );
  assert.equal(largeResponse.status, 200);
  const rejected = await handleRequest(
    new Request('https://canvas.test/api/scene', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': '400000',
      },
      body: '{}',
    }),
    {
      OPENAI_API_KEY: 'fixture-secret',
    },
    fetcher,
  );
  assert.equal(rejected.status, 413);
});
