import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BehaviorWorld,
  validateBehaviorScene,
  behaviorPath,
  partialBehaviorScene,
} from '../client/behaviors.mjs';
import { pressureStory } from '../client/behavior-demo.mjs';
import { readVisualDecision, sameScene } from '../client/understanding.mjs';
import { handleRequest } from '../worker/index.mjs';

const stages = pressureStory.stages.map((s) => s.scene);
const advance = (world, seconds) => {
  for (let i = 0; i < seconds * 20; i++) world.step(0.05);
};

test('the same flow and waiting work survive queue insertion, then drain under parallel processing', () => {
  const world = new BehaviorWorld();
  world.reconcile(stages[0]);
  advance(world, 4);
  const flow = world.flows.get('request-stream'),
    waiting = flow.backlog.length;
  assert.ok(waiting > 3);
  const tokenIds = flow.backlog.map((t) => t.id);
  world.reconcile(stages[1]);
  assert.equal(world.flows.get('request-stream'), flow);
  assert.deepEqual(
    flow.backlog.map((t) => t.id),
    tokenIds,
  );
  assert.equal(world.settings(flow).buffer, 'queue');
  advance(world, 2);
  const buffered = flow.backlog.length;
  world.reconcile(stages[2]);
  assert.equal(world.flows.get('request-stream'), flow);
  advance(world, 4);
  assert.ok(flow.backlog.length < buffered);
  assert.ok(flow.processed > 0);
  assert.equal(world.settings(flow).parallel.quantity, 3);
});

test('corrections remove obsolete buffers and a clear cannot retain animated work', () => {
  const world = new BehaviorWorld();
  world.reconcile(stages[1]);
  advance(world, 4);
  for (const state of ['running', 'congested']) {
    world.reconcile({ ...stages[0], behaviors: [{ ...stages[0].behaviors[0], state }] });
    advance(world, 4);
    assert.equal(
      world.snapshot()[0].waiting,
      0,
      'An unbuffered direct route cannot recreate a removed backlog',
    );
    assert.equal(world.snapshot()[0].outgoing, 0);
    assert.ok(world.snapshot()[0].incoming > 0, 'Direct requests continue moving');
  }
  world.clear();
  advance(world, 10);
  assert.deepEqual(world.snapshot(), []);
});

test('paused and tentative flows do not silently become running simulations', () => {
  const world = new BehaviorWorld();
  const paused = {
    ...stages[0],
    behaviors: stages[0].behaviors.map((b) => ({ ...b, state: 'paused' })),
  };
  world.reconcile(paused);
  const before = world.snapshot();
  advance(world, 5);
  assert.deepEqual(world.snapshot(), before);
  const proposed = validateBehaviorScene({
    ...stages[1],
    nodes: stages[1].nodes.map((n) => (n.id === 'queue' ? { ...n, state: 'proposed' } : n)),
  });
  assert.equal(proposed.behaviors.find((b) => b.kind === 'flow').state, 'proposed');
  world.clear();
  world.reconcile(proposed);
  advance(world, 10);
  assert.equal(world.snapshot()[0].incoming, 0);
});

test('accumulation can explain an isolated bottleneck without inventing an upstream entity', () => {
  const world = new BehaviorWorld();
  world.reconcile({ ...stages[0], behaviors: [stages[0].behaviors[1]] });
  advance(world, 3);
  assert.equal(world.flows.size, 0);
  assert.ok(world.snapshot()[0].waiting > 3);
  const scene = { ...stages[0], behaviors: [{ ...stages[0].behaviors[1], state: 'running' }] };
  world.reconcile(scene);
  advance(world, 5);
  assert.equal(world.snapshot()[0].waiting, 0);
});

test('animation plans are bounded and cannot reference unsupported routes or arbitrary commands', () => {
  const scene = validateBehaviorScene({
    ...stages[0],
    behaviors: [
      { ...stages[0].behaviors[0], id: 'wrong-way', sources: ['api'], targets: ['requests'] },
      { ...stages[0].behaviors[0], id: 'missing-node', targets: ['unknown'] },
      { ...stages[0].behaviors[0], id: 'script', kind: 'execute' },
      stages[0].behaviors[0],
    ],
  });
  assert.equal(scene.behaviors.length, 1);
  assert.equal(scene.behaviors[0].id, 'request-stream');
  assert.throws(() =>
    validateBehaviorScene({ ...stages[0], behaviors: Array(9).fill(stages[0].behaviors[0]) }),
  );
  assert.deepEqual(behaviorPath(stages[2], 'requests', 'api'), [
    'requests',
    'queue',
    'workers',
    'api',
  ]);
  const world = new BehaviorWorld();
  world.reconcile(stages[0]);
  advance(world, 300);
  const flow = world.flows.get('request-stream');
  assert.ok(flow.backlog.length <= 24 && flow.incoming.length <= 12 && flow.outgoing.length <= 16);
});

test('streamed plans preserve existing behavior until final replacement, and worker counts count as meaningful changes', () => {
  const text = JSON.stringify({ action: 'update', focus_ids: ['queue'], scene: stages[1] });
  const cut = text.indexOf('"behaviors"');
  const partial = partialBehaviorScene(text.slice(0, cut), stages[0]);
  assert.ok(partial.behaviors.some((b) => b.id === 'request-stream'));
  const changed = {
    ...stages[2],
    behaviors: stages[2].behaviors.map((b) => (b.kind === 'parallel' ? { ...b, quantity: 2 } : b)),
  };
  assert.equal(sameScene(stages[2], changed), false);
  assert.equal(
    readVisualDecision(
      { action: 'update', focus_ids: ['workers'], scene: changed },
      stages[2],
    ).scene.behaviors.find((b) => b.kind === 'parallel').quantity,
    2,
  );
});

test('protocol 3 sends the behavior catalogue while preserving older protocol contracts', async () => {
  let payload;
  const req = new Request('https://canvas.test/api/scene', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      visualProtocol: 3,
      transcript: 'Add three workers and drain the queue.',
      previous: stages[1],
    }),
  });
  const response = await handleRequest(req, { OPENAI_API_KEY: 'fixture' }, async (_, options) => {
    payload = JSON.parse(options.body);
    return new Response('');
  });
  assert.equal(response.status, 200);
  const schema = payload.text.format.schema.properties.scene.anyOf[0];
  assert.ok(schema.required.includes('behaviors'));
  assert.deepEqual(schema.properties.behaviors.items.properties.kind.enum, [
    'flow',
    'accumulate',
    'parallel',
    'wrap',
  ]);
  assert.deepEqual(JSON.parse(payload.input[0].content).previous_scene, stages[1]);
});
