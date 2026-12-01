import test from 'node:test';
import assert from 'node:assert/strict';
import { drawingTransition, easeDrawing, pointAlongDrawing } from '../client/freeform-motion.ts';
import { validateFreeformPrimitive } from '../client/freeform.ts';
import { handleRequest } from '../worker/index.ts';
import { createTestAppStorage } from './d1-fixture.ts';
import { saveAppConnection } from '../worker/connection-store.ts';
import { TRANSCRIPTION_MODEL } from '../shared/transcription.ts';
import type { Primitive } from '../shared/scene.ts';

const primitive: Primitive = {
  id: 'ink',
  kind: 'rect',
  x: 20,
  y: 20,
  width: 60,
  height: 40,
  path: '',
  text: '',
  fill: '#669977',
  stroke: 'none',
  strokeWidth: 1,
  opacity: 1,
  fontSize: 0,
  fontFamily: 'sans',
  rotation: 0,
  motion: 'none',
};
const request = (path: string, body: unknown, headers = {}) =>
  new Request(`https://canvas.test${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://canvas.test', ...headers },
    body: JSON.stringify(body),
  });

test('bounded purposeful motion preserves geometry and keeps factual text still', () => {
  for (const motion of ['grow', 'reveal', 'float', 'pulse']) {
    assert.deepEqual(
      validateFreeformPrimitive({ ...primitive, motion }, { width: 300, height: 200 }),
      { ...primitive, motion },
    );
  }
  const path = {
    ...primitive,
    kind: 'path',
    path: 'M 0 0 L 60 40',
    fill: 'none',
    stroke: '#669977',
  };
  for (const motion of ['flow', 'draw'])
    assert.equal(validateFreeformPrimitive({ ...path, motion }).motion, motion);
  assert.throws(() => validateFreeformPrimitive({ ...primitive, motion: 'flow' }), /path/);
  assert.throws(
    () => validateFreeformPrimitive({ ...path, motion: 'draw', fill: '#669977' }),
    /unfilled/,
  );
  assert.throws(() => validateFreeformPrimitive({ ...primitive, motion: 'execute' }));
  assert.equal(
    validateFreeformPrimitive({
      ...primitive,
      kind: 'text',
      text: '2 workers',
      fontSize: 16,
      y: 30,
      motion: 'float',
    }).motion,
    'none',
  );
  const transition = drawingTransition(primitive, { ...primitive, x: 80, width: 120 });
  assert.equal(transition.x, -60);
  assert.equal(transition.scaleX, 0.5);
  assert.equal(easeDrawing(0), 0);
  assert.equal(easeDrawing(1), 1);
  assert.equal(easeDrawing(100), 1);
  assert.deepEqual(
    pointAlongDrawing(
      [
        { x: 0, y: 0 },
        { x: 30, y: 60 },
      ],
      0.5,
    ),
    { x: 15, y: 30 },
  );
});

test('protocol 7 offers only pinned memory IDs and richer motion; protocol 6 stays compatible', async () => {
  const component = {
    id: 'reviewed-sail',
    name: 'Sailboat',
    description: 'Two red sails',
    width: 200,
    height: 140,
    primitive_count: 8,
    facts: ['2 red sails'],
  };
  for (const version of [6, 7]) {
    let payload;
    const response = await handleRequest(
      request('/api/scene', {
        transcript: 'Draw that two-sail boat again.',
        visualProtocol: version,
        components: [component],
      }),
      { OPENAI_API_KEY: 'fixture-secret' },
      async (_, options) => {
        payload = JSON.parse(String(options?.body));
        return new Response('data: {"type":"response.completed"}\n\n', {
          headers: { 'Content-Type': 'text/event-stream' },
        });
      },
    );
    assert.equal(response.status, 200);
    const drawing = payload.text.format.schema.properties.drawings.items;
    if (version === 7) {
      const [fresh, reference] = drawing.properties.primitives.items.anyOf;
      assert.deepEqual(reference.properties.component_id.enum, ['reviewed-sail']);
      assert.ok(fresh.properties.motion.enum.includes('draw'));
      assert.ok(drawing.required.includes('parts'));
      assert.deepEqual(JSON.parse(payload.input[0].content).reusable_components, [component]);
    } else {
      assert.deepEqual(drawing.properties.primitives.items.properties.motion.enum, [
        'none',
        'pulse',
        'float',
      ]);
      assert.equal(drawing.properties.parts, undefined);
    }
  }
  const invalid = await handleRequest(
    request('/api/scene', {
      transcript: 'Hello',
      visualProtocol: 7,
      components: [{ ...component, primitive_count: 900 }],
    }),
    { OPENAI_API_KEY: 'fixture-secret' },
    () => assert.fail('Malformed manifests must not reach provider'),
  );
  assert.equal(invalid.status, 400);
});

test('anonymous AI speech uses the saved server key and exposes only an expiring credential', async () => {
  const { env, database } = createTestAppStorage();
  env.CANVAS_OWNER_EMAIL = 'owner@example.test';
  const secret = 'permanent-provider-fixture';
  try {
    await saveAppConnection(new Request('https://canvas.test/'), env, secret, 'gpt-4.1-mini');
    let payload;
    const response = await handleRequest(
      request('/api/transcription/session', {
        language: 'en',
        glossary: 'PixiJS, Kubernetes',
        context: 'We discussed queues.',
        sessionKey: 'attacker-key',
      }),
      env,
      async (url, options) => {
        assert.equal(url, 'https://api.openai.com/v1/realtime/client_secrets');
        assert.equal(new Headers(options?.headers).get('Authorization'), `Bearer ${secret}`);
        payload = JSON.parse(String(options?.body));
        return Response.json({
          value: 'ephemeral-fixture-only',
          expires_at: 2000000000,
          session: { hidden: secret },
        });
      },
    );
    assert.equal(response.status, 200);
    const text = await response.text();
    assert.ok(!text.includes(secret));
    assert.ok(!text.includes('hidden'));
    assert.deepEqual(JSON.parse(text), {
      value: 'ephemeral-fixture-only',
      expiresAt: 2000000000,
      model: TRANSCRIPTION_MODEL,
    });
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    assert.equal(payload.session.type, 'transcription');
    assert.equal(payload.session.audio.input.transcription.model, TRANSCRIPTION_MODEL);
    assert.deepEqual(payload.session.audio.input.transcription.keywords, ['PixiJS', 'Kubernetes']);
    assert.equal(payload.session.audio.input.turn_detection, null);
    assert.equal(payload.expires_after.seconds, 600);
    assert.equal(JSON.stringify(payload).includes('attacker-key'), false);
  } finally {
    database.close();
  }
});

test('transcription validates origin, bounded settings and provider errors without leaking credentials', async () => {
  const env = { OPENAI_API_KEY: 'permanent-fixture' };
  const neverFetch = () => assert.fail('Invalid requests cannot reach provider');
  assert.equal(
    (
      await handleRequest(
        request('/api/transcription/session', {}, { Origin: 'https://other.test' }),
        env,
        neverFetch,
      )
    ).status,
    403,
  );
  assert.equal(
    (
      await handleRequest(
        request('/api/transcription/session', { glossary: ['<unsafe>'] }),
        env,
        neverFetch,
      )
    ).status,
    400,
  );
  assert.equal(
    (
      await handleRequest(
        request('/api/transcription/session', { glossary: 'x'.repeat(20000) }),
        env,
        neverFetch,
      )
    ).status,
    413,
  );
  assert.equal(
    (await handleRequest(request('/api/transcription/session', {}), {}, neverFetch)).status,
    503,
  );
  const failure = await handleRequest(request('/api/transcription/session', {}), env, async () =>
    Response.json({ error: { message: env.OPENAI_API_KEY } }, { status: 429 }),
  );
  assert.equal(failure.status, 429);
  assert.ok(!(await failure.text()).includes(env.OPENAI_API_KEY));
});
