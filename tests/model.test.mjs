import test from 'node:test';
import assert from 'node:assert/strict';
import { handleRequest } from '../worker/index.mjs';
import { LiveEngine, consumeResponses } from '../client/live-engine.mjs';
import { validateScene, partialScene, positionScene } from '../client/scene.mjs';

const diagram = {
  title: 'Application',
  type: 'architecture',
  nodes: [
    { id: 'frontend', label: 'Frontend', kind: 'actor', detail: '' },
    { id: 'api', label: 'API', kind: 'process', detail: '' },
    { id: 'database', label: 'Postgres', kind: 'database', detail: '' },
  ],
  edges: [
    { from: 'frontend', to: 'api', label: 'Calls' },
    { from: 'api', to: 'database', label: 'Writes' },
  ],
};
const empty = { title: '', type: 'flow', nodes: [], edges: [] };
const req = (body, extra = {}) =>
  new Request('https://canvas.example/api/scene', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://canvas.example', ...extra },
    body: JSON.stringify(body),
  });
const packet = (data) => `event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`;
const streamText = (value) =>
  [
    packet({ type: 'response.output_text.delta', delta: value.slice(0, 80) }),
    packet({ type: 'response.output_text.delta', delta: value.slice(80) }),
    packet({ type: 'response.completed' }),
  ].join('');

function clock() {
  let now = 0,
    next = 0;
  const jobs = new Map();
  return {
    now: () => now,
    schedule: (fn, ms) => {
      const id = ++next;
      jobs.set(id, { fn, at: now + ms });
      return id;
    },
    cancel: (id) => jobs.delete(id),
    advance(ms) {
      const end = now + ms;
      for (;;) {
        const due = [...jobs.entries()]
          .filter(([, job]) => job.at <= end)
          .sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        const [id, job] = due;
        jobs.delete(id);
        now = job.at;
        job.fn();
      }
      now = end;
    },
  };
}
const settle = () => new Promise((resolve) => setImmediate(resolve));

test('unconfigured service reports setup required and never returns a pretend diagram', async () => {
  const config = await handleRequest(new Request('https://canvas.example/api/config'));
  assert.equal((await config.json()).configured, false);
  const response = await handleRequest(req({ transcript: 'Describe my architecture' }), {}, () => {
    throw Error('must not call provider');
  });
  assert.equal(response.status, 503);
  assert.equal((await response.json()).code, 'MODEL_NOT_CONFIGURED');
});

test('private server streams actual provider data, uses server secret and bounded schema', async () => {
  let captured;
  const body = {
    transcript: 'The frontend calls an API that writes to Postgres.',
    previous: empty,
    sessionKey: 'session-key-ignored',
  };
  const response = await handleRequest(
    req(body),
    { OPENAI_API_KEY: 'server-secret', OPENAI_MODEL: 'gpt-4.1-mini' },
    async (url, options) => {
      captured = { url, options, payload: JSON.parse(options.body) };
      return new Response(streamText(JSON.stringify(diagram)), {
        headers: { 'Content-Type': 'text/event-stream' },
      });
    },
  );
  assert.equal(captured.url, 'https://api.openai.com/v1/responses');
  assert.equal(captured.options.headers.Authorization, 'Bearer server-secret');
  assert.equal(captured.payload.stream, true);
  assert.equal(captured.payload.store, false);
  assert.equal(captured.payload.text.format.strict, true);
  assert.equal(captured.payload.model, 'gpt-4.1-mini');
  assert.ok(captured.payload.instructions.includes('NOT turn sentences into boxes'));
  assert.ok(!captured.options.body.includes('session-key-ignored'));
  assert.ok(!captured.options.body.includes('server-secret'));
  const config = await (
    await handleRequest(new Request('https://canvas.example/api/config'), {
      OPENAI_API_KEY: 'server-secret',
    })
  ).text();
  assert.ok(!config.includes('server-secret'));
  const output = await consumeResponses(response.body, () => {});
  assert.deepEqual(validateScene(JSON.parse(output)), diagram);
});

test('session key stays out of responses and requests are origin checked', async () => {
  let key;
  const response = await handleRequest(
    req({ transcript: 'An idea', sessionKey: 'session-secret' }),
    {},
    async (_, options) => {
      key = options.headers.Authorization;
      return new Response('rejected', { status: 401 });
    },
  );
  assert.equal(key, 'Bearer session-secret');
  const body = await response.text();
  assert.ok(body.includes('API key was rejected'));
  assert.ok(!body.includes('session-secret'));
  const forbidden = await handleRequest(
    req({ transcript: 'An idea' }, { Origin: 'https://attacker.example' }),
  );
  assert.equal(forbidden.status, 403);
  const huge = await handleRequest(req({ transcript: 'x'.repeat(24001) }, {}), {
    OPENAI_API_KEY: 'secret',
  });
  assert.equal(huge.status, 413);
});

test('continuous speech has a maximum wait and queues a latest snapshot without aborting work', async () => {
  const time = clock(),
    calls = [],
    scenes = [];
  const engine = new LiveEngine({
    ...time,
    generate: (text, signal, emit) =>
      new Promise((resolve) => calls.push({ text, signal, emit, resolve })),
    onScene: (value) => scenes.push(value),
  });
  for (let i = 1; i <= 8; i++) {
    engine.submit('word '.repeat(i));
    time.advance(200);
  }
  assert.equal(calls.length, 1);
  assert.equal(calls[0].signal.aborted, false);
  calls[0].emit(diagram);
  assert.equal(scenes.length, 1);
  calls[0].resolve(diagram);
  await settle();
  time.advance(100);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].text, 'word '.repeat(8).trim());
  calls[1].resolve(diagram);
  await settle();
});

test('clear discards late streams and final responses from an older session', async () => {
  const time = clock(),
    calls = [],
    scenes = [];
  const engine = new LiveEngine({
    ...time,
    generate: (text, signal, emit) =>
      new Promise((resolve) => calls.push({ signal, emit, resolve })),
    onScene: (value) => scenes.push(value),
  });
  engine.submit('old discussion');
  time.advance(350);
  engine.reset();
  engine.submit('new discussion');
  time.advance(350);
  assert.equal(calls[0].signal.aborted, true);
  calls[1].resolve(diagram);
  await settle();
  calls[0].emit(empty);
  calls[0].resolve(empty);
  await settle();
  assert.deepEqual(scenes, [diagram]);
});

test('complete streamed components can render before JSON closes, with inert malicious labels', () => {
  const malicious = {
    ...diagram,
    nodes: [
      {
        id: 'safe',
        label: '<img src=x onerror=alert(1)>',
        kind: 'code',
        detail: 'A "quote" and } bracket',
      },
    ],
  };
  const json = JSON.stringify(malicious),
    cut = json.indexOf('],"edges"') + 1;
  const partial = partialScene(json.slice(0, cut), empty);
  assert.equal(partial.nodes[0].label, malicious.nodes[0].label);
  assert.equal(partial.nodes[0].detail, malicious.nodes[0].detail);
  assert.equal(validateScene(malicious).edges.length, 0);
  assert.throws(() => validateScene({ ...diagram, nodes: [...diagram.nodes, diagram.nodes[0]] }));
  assert.throws(() =>
    validateScene({ ...diagram, nodes: [{ id: 'x'.repeat(81), label: 'too long' }] }),
  );
});

test('SSE consumes fragmented UTF-8 and rejects incomplete or failed provider streams', async () => {
  const text = streamText(JSON.stringify({ ...diagram, title: 'Ideas → café' }));
  const bytes = new TextEncoder().encode(text);
  const fragmented = new ReadableStream({
    start(controller) {
      for (let i = 0; i < bytes.length; i += 3) controller.enqueue(bytes.slice(i, i + 3));
      controller.close();
    },
  });
  assert.equal(JSON.parse(await consumeResponses(fragmented, () => {})).title, 'Ideas → café');
  await assert.rejects(
    () =>
      consumeResponses(
        new Response(packet({ type: 'response.output_text.delta', delta: '{}' })).body,
        () => {},
      ),
    /before the diagram was complete/,
  );
  await assert.rejects(
    () => consumeResponses(new Response(packet({ type: 'response.failed' })).body, () => {}),
    /interrupted/,
  );
});

test('graph layout follows relationships and handles cycles without overlaps', () => {
  const result = positionScene(diagram, 'architecture');
  assert.ok(result.points.get('frontend').x < result.points.get('api').x);
  assert.ok(result.points.get('api').x < result.points.get('database').x);
  const cyclical = {
    ...diagram,
    edges: [...diagram.edges, { from: 'database', to: 'api', label: 'Returns' }],
  };
  const cyclic = positionScene(cyclical, 'flow');
  assert.ok(Number.isFinite(cyclic.width));
  assert.equal(cyclic.points.size, 3);
  const many = {
    ...diagram,
    nodes: Array.from({ length: 16 }, (_, i) => ({ id: 'n' + i, label: 'Idea ' + i })),
    edges: [],
  };
  const map = positionScene(many, 'mindmap');
  const points = [...map.points.values()];
  for (let i = 0; i < points.length; i++)
    for (let j = i + 1; j < points.length; j++)
      assert.ok(
        Math.abs(points[i].x - points[j].x) >= 210 || Math.abs(points[i].y - points[j].y) >= 126,
      );
});

const connectionReq = (body) =>
  new Request('https://canvas.example/api/connection', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://canvas.example' },
    body: JSON.stringify(body),
  });
test('connection check calls the selected model without streaming or persisting the key', async () => {
  let payload;
  const response = await handleRequest(
    connectionReq({ sessionKey: 'test-session-key', model: 'gpt-4.1-mini' }),
    {},
    async (url, options) => {
      assert.equal(url, 'https://api.openai.com/v1/responses');
      assert.equal(options.headers.Authorization, 'Bearer test-session-key');
      payload = JSON.parse(options.body);
      return Response.json({
        status: 'completed',
        output: [{ type: 'message', content: [{ type: 'output_text', text: 'ready' }] }],
      });
    },
  );
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { connected: true, model: 'gpt-4.1-mini' });
  assert.equal(payload.store, false);
  assert.equal(payload.max_output_tokens, 32);
  assert.equal(payload.stream, undefined);
  assert.ok(!JSON.stringify(payload).includes('test-session-key'));
});
test('connection check reports billing and incomplete responses instead of accepting a broken connection', async () => {
  const credits = await handleRequest(connectionReq({ sessionKey: 'test-key' }), {}, async () =>
    Response.json({ error: { code: 'insufficient_quota' } }, { status: 429 }),
  );
  assert.equal(credits.status, 429);
  assert.match((await credits.json()).error, /available credit/);
  const incomplete = await handleRequest(connectionReq({ sessionKey: 'test-key' }), {}, async () =>
    Response.json({ status: 'incomplete', output: [] }),
  );
  assert.equal(incomplete.status, 502);
  assert.match((await incomplete.json()).error, /did not complete/);
  const missing = await handleRequest(connectionReq({}));
  assert.equal(missing.status, 503);
});

test('default queue timers preserve the browser Window receiver', () => {
  const originalSet = globalThis.setTimeout,
    originalClear = globalThis.clearTimeout;
  let scheduled = 0,
    canceled = 0;
  globalThis.setTimeout = function (handler, delay) {
    assert.equal(this, globalThis);
    assert.equal(typeof handler, 'function');
    assert.ok(delay >= 0);
    scheduled++;
    return 101;
  };
  globalThis.clearTimeout = function () {
    assert.equal(this, globalThis);
    canceled++;
  };
  try {
    const engine = new LiveEngine({ generate: async () => diagram });
    engine.submit('A live idea');
    engine.reset();
    assert.equal(scheduled, 1);
    assert.ok(canceled >= 2);
  } finally {
    globalThis.setTimeout = originalSet;
    globalThis.clearTimeout = originalClear;
  }
});
