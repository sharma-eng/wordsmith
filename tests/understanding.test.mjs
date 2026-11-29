import test from 'node:test';
import assert from 'node:assert/strict';
import {
  speechChange,
  onlyVocalFillers,
  readVisualDecision,
  partialVisualDecision,
  sameScene,
} from '../client/understanding.mjs';
import { LiveEngine } from '../client/live-engine.mjs';
import { handleRequest } from '../worker/index.mjs';

const scene = {
  title: 'Application',
  type: 'architecture',
  nodes: [
    { id: 'api', label: 'API', kind: 'process', detail: '' },
    { id: 'db', label: 'Postgres', kind: 'database', detail: 'Persistent data' },
  ],
  edges: [{ from: 'api', to: 'db', label: 'Reads' }],
};

test('speech deltas preserve corrections and meaningful short words, while pure vocal filler is cheap to ignore', () => {
  const old = 'The API reads Postgres.';
  assert.equal(speechChange(old, old), null);
  assert.deepEqual(speechChange(old, old + ' um, uh...'), {
    start: old.length,
    type: 'addition',
    text: ' um, uh...',
  });
  assert.equal(speechChange('The API reads Postg', 'The API reads Postgres').text, 'Postgres');
  assert.equal(speechChange(old, 'The API reads Redis.').type, 'revision');
  assert.equal(speechChange(old, 'The API reads Redis.').text, 'Redis.');
  assert.equal(speechChange(old, 'The API').type, 'revision');
  assert.equal(onlyVocalFillers('Um, uh... ermm'), true);
  for (const text of [
    'No',
    'yes',
    'not Redis',
    'if traffic increases',
    'HMM',
    'C++',
    '3',
    'well water',
  ])
    assert.equal(onlyVocalFillers(text), false, text);
});

test('hold, focus and repeated scenes do not create replacement diagrams', () => {
  assert.deepEqual(readVisualDecision({ action: 'hold', focus_ids: ['db'], scene: null }, scene), {
    action: 'hold',
  });
  assert.deepEqual(
    readVisualDecision({ action: 'focus', focus_ids: ['db', 'missing', 'db'], scene: null }, scene),
    { action: 'focus', focusIds: ['db'] },
  );
  assert.deepEqual(
    readVisualDecision(
      { action: 'update', focus_ids: [], scene: { ...scene, nodes: [...scene.nodes].reverse() } },
      scene,
    ),
    { action: 'hold' },
  );
  assert.equal(partialVisualDecision('{"action":"hold","focus_ids":[],"scene":null}', scene), null);
  assert.equal(
    partialVisualDecision('{"action":"focus","focus_ids":["db"],"scene":null}', scene),
    null,
  );
  assert.throws(() => readVisualDecision({ action: 'execute' }, scene));
});

test('stable IDs survive harmless model ID changes, while useful edits and technical distinctions survive', () => {
  const renamed = {
    ...scene,
    nodes: scene.nodes.map((n) => ({ ...n, id: n.id + '-new' })),
    edges: [{ from: 'api-new', to: 'db-new', label: 'Reads' }],
  };
  assert.deepEqual(
    readVisualDecision({ action: 'update', scene: renamed, focus_ids: ['db-new'] }, scene),
    { action: 'focus', focusIds: ['db'] },
  );
  const changed = {
    ...scene,
    nodes: scene.nodes.map((n) => (n.id === 'db' ? { ...n, label: 'Redis', detail: 'Cache' } : n)),
  };
  const decision = readVisualDecision(
    { action: 'update', scene: changed, focus_ids: ['db'] },
    scene,
  );
  assert.equal(decision.action, 'update');
  assert.equal(decision.scene.nodes[1].id, 'db');
  assert.equal(decision.scene.nodes[1].label, 'Redis');
  for (const [a, b] of [
    ['C++', 'C#'],
    ['Reads', 'Does not read'],
    ['3 retries', '5 retries'],
    ['US', 'us'],
  ]) {
    assert.equal(sameScene({ ...scene, title: a }, { ...scene, title: b }), false);
  }
  assert.equal(
    sameScene(
      { ...scene, type: 'mindmap' },
      { ...scene, type: 'mindmap', nodes: [...scene.nodes].reverse() },
    ),
    false,
    'Changing the central idea is a real visual update',
  );
  const streamed = JSON.stringify({ action: 'update', focus_ids: ['db'], scene: changed });
  const partial = partialVisualDecision(
    streamed.slice(0, streamed.indexOf('],"edges"') + 1),
    scene,
  );
  assert.equal(partial.scene.nodes.find((n) => n.id === 'db').label, 'Redis');
});

test('unexpected provider control characters cannot break text or a standalone SVG export', () => {
  const supplied = {
    ...scene,
    title: 'An\u0000idea',
    nodes: scene.nodes.map((n) => ({ ...n, detail: 'Proposed \u0000 Payments above $500' })),
    edges: scene.edges.map((e) => ({ ...e, label: 'Reads\u0001data' })),
  };
  const next = readVisualDecision(
    { action: 'update', scene: supplied, focus_ids: ['db'] },
    scene,
  ).scene;
  assert.doesNotMatch(JSON.stringify(next), /\\u000[01]/);
  assert.match(next.nodes[1].detail, /^Proposed\s+Payments above \$500$/);
  assert.equal(next.edges[0].label, 'Reads data');
});

test('quiet and focus responses are epoch guarded and never enter the scene/undo path', async () => {
  const scenes = [],
    focused = [],
    states = [],
    pending = [];
  const engine = new LiveEngine({
    generate: () => new Promise((resolve) => pending.push(resolve)),
    onScene: (s, meta) => scenes.push({ s, meta }),
    onFocus: (ids) => focused.push(ids),
    onState: (state) => states.push(state),
    schedule: () => 1,
    cancel() {},
  });
  engine.submit('an aside');
  const first = engine.run();
  pending[0]({ action: 'hold' });
  await first;
  assert.deepEqual(scenes, []);
  assert.equal(states.at(-1), 'held');
  engine.submit('look at the database');
  const second = engine.run();
  pending[1]({ action: 'focus', focusIds: ['db'] });
  await second;
  assert.deepEqual(focused, [['db']]);
  assert.deepEqual(scenes, []);
  engine.submit('old reference');
  const old = engine.run();
  engine.reset();
  pending[2]({ action: 'focus', focusIds: ['api'] });
  await old;
  assert.deepEqual(focused, [['db']]);
  engine.submit('new fact');
  const update = engine.run();
  pending[3]({ action: 'update', scene, focusIds: ['db'] });
  await update;
  assert.deepEqual(scenes, [{ s: scene, meta: { partial: false, focusIds: ['db'] } }]);
});

test('server requests one semantic decision using the latest speech and bounded recent context; old tabs retain their schema', async () => {
  const transcript = 'older words '.repeat(300) + 'Actually use Redis instead.';
  const request = new Request('https://canvas.test/api/scene', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      transcript,
      previous: scene,
      visualProtocol: 1,
      changeType: 'addition',
      changeStart: transcript.indexOf('Actually'),
    }),
  });
  let payload,
    calls = 0;
  const response = await handleRequest(
    request,
    { OPENAI_API_KEY: 'test-key' },
    async (_, options) => {
      calls++;
      payload = JSON.parse(options.body);
      return new Response('data: [DONE]\n\n');
    },
  );
  assert.equal(response.status, 200);
  assert.equal(calls, 1);
  assert.equal(payload.text.format.name, 'live_visual_decision');
  assert.deepEqual(payload.text.format.schema.properties.action.enum, ['update', 'focus', 'hold']);
  const input = JSON.parse(payload.input[0].content);
  assert.equal(input.latest_change, 'Actually use Redis instead.');
  assert.equal(input.recent_context.length, 2400);
  assert.deepEqual(input.previous_scene, scene);
  assert.match(payload.instructions, /negated relation/);
  assert.match(payload.instructions, /repeated facts/);
  const oldRequest = new Request('https://canvas.test/api/scene', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ transcript: 'An API', previous: scene }),
  });
  await handleRequest(oldRequest, { OPENAI_API_KEY: 'test-key' }, async (_, options) => {
    payload = JSON.parse(options.body);
    return new Response('');
  });
  assert.equal(payload.text.format.name, 'live_visual_scene');
  assert.equal(payload.text.format.schema.properties.action, undefined);
});
