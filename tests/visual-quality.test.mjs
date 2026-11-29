import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validateQualityImage,
  validateVisualReview,
  validateQualityCandidate,
  runVisualRefinement,
} from '../client/visual-quality.mjs';
import { handleRequest } from '../worker/index.mjs';
import { qualityPNG, qualityAccepted } from './quality-fixtures.mjs';

const mark = (id, kind, extra = {}) => ({
  id,
  kind,
  x: 0,
  y: 0,
  width: 0,
  height: 0,
  path: '',
  text: '',
  fill: 'none',
  stroke: '#303b40',
  strokeWidth: 2,
  opacity: 1,
  fontSize: 24,
  fontFamily: 'sans',
  rotation: 0,
  motion: 'none',
  ...extra,
});
const scope = {
  id: 'boat',
  label: 'Launch Team',
  description: 'Launch Team has exactly two red sails.',
  x: 40,
  y: 100,
  width: 400,
  height: 360,
  primitives: [
    mark('hull', 'path', { path: 'M 20 200 Q 160 260 300 200 Z', fill: '#6385a6' }),
    mark('caption', 'text', {
      x: 20,
      y: 310,
      width: 350,
      text: 'Launch Team · 2 red sails',
      fill: '#303b40',
      stroke: 'none',
      strokeWidth: 0,
    }),
  ],
};
const patch = {
  action: 'refine',
  scope_id: 'boat',
  base_version: 3,
  primitives: [{ ...scope.primitives[0], path: 'M 20 200 Q 160 240 300 200 Z' }],
  remove_ids: [],
};
const reject = {
  verdict: 'repair',
  needs_more: true,
  summary: 'The sails are missing.',
  findings: {
    alignment: [],
    recognizability: [],
    quantities: ['Draw two distinct red sail panels; the label alone is insufficient.'],
    relationships: [],
    legibility: [],
  },
};
const task = (extra) => ({
  scope: structuredClone(scope),
  scope_id: 'boat',
  base_version: 3,
  signal: new AbortController().signal,
  onStage() {},
  ...extra,
});

test('visual inputs require bounded real local PNG bytes and truthful dimensions', () => {
  const image = qualityPNG();
  assert.deepEqual(validateQualityImage(image), image);
  for (const invalid of [
    { ...image, data_url: 'https://example.com/image.png' },
    { ...image, data_url: 'data:image/svg+xml;base64,PHN2Zy8+' },
    { ...image, width: 1000 },
    { ...image, data_url: image.data_url.slice(0, -24) },
    { ...image, data_url: 'data:image/png;base64,' + 'A'.repeat(2800000) },
  ])
    assert.throws(() => validateQualityImage(invalid));
  const bytes = Buffer.from(image.data_url.slice(22), 'base64');
  bytes.writeUInt32BE(8000, 16);
  assert.throws(() =>
    validateQualityImage({
      ...image,
      width: 8000,
      data_url: 'data:image/png;base64,' + bytes.toString('base64'),
    }),
  );
});

test('a candidate renders offscreen and is accepted only after two actual pixel inputs are reviewed', async () => {
  const calls = [],
    current = qualityPNG(),
    candidate = qualityPNG(64, 64, 240),
    original = structuredClone(scope);
  const result = await runVisualRefinement(
    task({
      onPartial() {
        assert.fail('An unreviewed candidate must not stream onto the live scene.');
      },
      onStage: (s) => calls.push(s),
    }),
    {
      capture: async (drawing) => {
        calls.push(
          drawing.primitives[0].path === scope.primitives[0].path
            ? 'capture-current'
            : 'capture-candidate',
        );
        return calls.includes('capture-candidate') ? candidate : current;
      },
      repair: async (input) => {
        assert.deepEqual(input.current_image, current);
        assert.deepEqual(input.scope, scope);
        calls.push('repair');
        return structuredClone(patch);
      },
      review: async (input) => {
        calls.push('review');
        assert.deepEqual(input.current_image, current);
        assert.deepEqual(input.candidate_image, candidate);
        assert.equal(input.candidate_scope.description, scope.description);
        assert.equal(input.candidate_scope.primitives[1].text, scope.primitives[1].text);
        return qualityAccepted;
      },
    },
  );
  assert.deepEqual(scope, original);
  assert.equal(result.action, 'refine');
  assert.equal(result.stop_after_accept, true);
  assert.equal(result.visual_review.verdict, 'accept');
  assert.ok(calls.indexOf('capture-candidate') < calls.indexOf('review'));
});

test('a rejected or repair verdict retains the current drawing and carries specific critique into bounded retry', async () => {
  const original = structuredClone(scope),
    reviews = [];
  const result = await runVisualRefinement(task(), {
    capture: async () => qualityPNG(),
    repair: async () => structuredClone(patch),
    review: async () => reject,
    onReview: (r) => reviews.push(r),
  });
  assert.equal(result.action, 'retry');
  assert.equal(result.feedback.findings.quantities[0], reject.findings.quantities[0]);
  assert.deepEqual(scope, original);
  assert.equal(reviews[0].accepted, false);
  assert.equal(result.visual_review.verdict, 'repair');
});

test('a done/unchanged candidate still receives pixel review, including accept-but-needs-more', async () => {
  let captures = 0,
    reviews = 0;
  const done = {
    action: 'done',
    scope_id: 'boat',
    base_version: 3,
    primitives: [],
    remove_ids: [],
  };
  const deps = {
    capture: async () => {
      captures++;
      return qualityPNG();
    },
    repair: async () => done,
    review: async (input) => {
      reviews++;
      assert.equal(input.changed, false);
      assert.equal(input.current_image, input.candidate_image);
      return qualityAccepted;
    },
  };
  assert.equal((await runVisualRefinement(task(), deps)).action, 'done');
  assert.equal(captures, 1);
  assert.equal(reviews, 1);
  const retry = await runVisualRefinement(task(), {
    ...deps,
    review: async () => ({
      ...qualityAccepted,
      needs_more: true,
      summary: 'The source is usable but the two sail outlines still need clearer separation.',
    }),
  });
  assert.equal(retry.action, 'retry');
  assert.equal(retry.visual_review.verdict, 'accept');
  assert.equal(retry.visual_review.needs_more, true);
});

test('stale visual reviews and cancelled captures cannot publish a verdict or candidate', async () => {
  const controller = new AbortController();
  let finish,
    emitted = false;
  const promise = runVisualRefinement(task({ signal: controller.signal }), {
    capture: async () => qualityPNG(),
    repair: async () => patch,
    review: () =>
      new Promise((r) => {
        finish = r;
      }),
    onReview() {
      emitted = true;
    },
  });
  while (!finish) await Promise.resolve();
  controller.abort();
  finish(qualityAccepted);
  await assert.rejects(promise, { name: 'AbortError' });
  assert.equal(emitted, false);
  const aborted = new AbortController();
  aborted.abort();
  await assert.rejects(
    runVisualRefinement(task({ signal: aborted.signal }), {
      capture() {
        assert.fail();
      },
    }),
    { name: 'AbortError' },
  );
});

test('invalid candidate facts and malformed critic output never cross the acceptance boundary', async () => {
  let captures = 0,
    critic = 0;
  await assert.rejects(
    runVisualRefinement(task(), {
      capture: async () => {
        captures++;
        return qualityPNG();
      },
      repair: async () => ({
        ...patch,
        primitives: [{ ...scope.primitives[1], text: '3 blue sails' }],
      }),
      review() {
        critic++;
        return qualityAccepted;
      },
    }),
    /preserve factual text/,
  );
  assert.equal(captures, 1);
  assert.equal(critic, 0);
  const candidate = { ...scope, description: 'Three sails' };
  assert.throws(() => validateQualityCandidate(scope, candidate, 3));
  assert.throws(() =>
    validateVisualReview({ verdict: 'accept', needs_more: false, summary: 'Great', findings: {} }),
  );
  await assert.rejects(
    runVisualRefinement(task(), {
      capture: async () => qualityPNG(),
      repair: async () => patch,
      review: async () => ({ verdict: 'accept' }),
    }),
    /invalid verdict/,
  );
});

test('quality routes forward actual image inputs to strong separate models with explicit reasoning and immutable facts', async () => {
  const current = qualityPNG(),
    candidate = qualityPNG(64, 64, 240);
  let payload,
    calls = 0;
  const fetcher = async (_, options) => {
    calls++;
    payload = JSON.parse(options.body);
    return new Response('');
  };
  const request = (path, body) =>
    new Request('https://canvas.test' + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        transcript: 'Show Launch Team with two red sails.',
        visualProtocol: 6,
        scope,
        scope_id: scope.id,
        base_version: 3,
        model: 'gpt-4.1-mini',
        ...body,
      }),
    });
  const env = { OPENAI_API_KEY: 'fixture-secret' };
  let response = await handleRequest(
    request('/api/refine', { current_image: current }),
    env,
    fetcher,
  );
  assert.equal(response.status, 200);
  assert.equal(payload.model, 'gpt-6.2-astra');
  assert.equal(response.headers.get('X-Model'), 'gpt-6.2-astra');
  assert.equal(payload.reasoning.effort, 'high');
  assert.equal(payload.store, false);
  let content = payload.input[0].content;
  assert.equal(content.filter((c) => c.type === 'input_image').length, 1);
  assert.equal(content.find((c) => c.type === 'input_image').image_url, current.data_url);
  assert.ok(content[0].text.includes('exactly two red sails'));
  assert.ok(!JSON.stringify(payload).includes('fixture-secret'));
  const next = { ...scope, primitives: [patch.primitives[0], scope.primitives[1]] };
  response = await handleRequest(
    request('/api/review', {
      current_image: current,
      candidate_image: candidate,
      candidate_scope: next,
      changed: true,
    }),
    env,
    fetcher,
  );
  assert.equal(response.status, 200);
  assert.equal(payload.model, 'gpt-6.2-astra');
  assert.equal(payload.text.format.name, 'scoped_pixel_review');
  content = payload.input[0].content;
  assert.deepEqual(
    content.filter((c) => c.type === 'input_image').map((c) => c.image_url),
    [current.data_url, candidate.data_url],
  );
  const called = calls;
  response = await handleRequest(
    request('/api/refine', {
      current_image: { ...current, data_url: 'https://example.com/private' },
    }),
    env,
    fetcher,
  );
  assert.equal(response.status, 400);
  assert.equal(calls, called);
  response = await handleRequest(request('/api/refine', {}), env, fetcher);
  assert.equal(response.status, 400);
  assert.equal(calls, called, 'No text-only fallback may masquerade as pixel review');
  response = await handleRequest(
    request('/api/scene', { previous: { title: '', type: 'freeform', drawings: [] } }),
    env,
    fetcher,
  );
  assert.equal(response.status, 200);
  assert.equal(payload.model, 'gpt-6.2-sol');
  assert.equal(payload.reasoning.effort, 'low');
  assert.equal(response.headers.get('X-Model-Role'), 'main');
  const config = await (
    await handleRequest(new Request('https://canvas.test/api/config'), env, fetcher)
  ).json();
  assert.equal(config.model, 'gpt-4.1-mini');
  assert.deepEqual(config.visual_models, {
    main: 'gpt-6.2-sol',
    refine: 'gpt-6.2-astra',
    review: 'gpt-6.2-astra',
  });
});

test('pixel review rejects a candidate that changes protected words before calling the model', async () => {
  const candidate = {
    ...scope,
    primitives: [scope.primitives[0], { ...scope.primitives[1], text: '2 blue sails' }],
  };
  let calls = 0;
  const response = await handleRequest(
    new Request('https://canvas.test/api/review', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        transcript: 'Two red sails',
        visualProtocol: 6,
        scope,
        scope_id: scope.id,
        base_version: 3,
        current_image: qualityPNG(),
        candidate_image: qualityPNG(),
        candidate_scope: candidate,
      }),
    }),
    { OPENAI_API_KEY: 'fixture' },
    async () => {
      calls++;
      return new Response('');
    },
  );
  assert.equal(response.status, 400);
  assert.equal(calls, 0);
});
