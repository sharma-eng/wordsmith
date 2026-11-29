import test from 'node:test';
import assert from 'node:assert/strict';
import {
  readRememberedConnection,
  rememberConnection,
  forgetConnectionCookie,
} from '../worker/connection-store.mjs';
import { handleRequest } from '../worker/index.mjs';
const env = { CANVAS_COOKIE_SECRET: Buffer.alloc(32, 9).toString('base64') };
const apiKey = 'test-remembered-credential';
const ready = () =>
  Response.json({
    status: 'completed',
    output: [{ type: 'message', content: [{ type: 'output_text', text: 'ready' }] }],
  });
const request = (path, options = {}) => new Request('https://canvas.test' + path, options);
const connect = () =>
  request('/api/connection', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://canvas.test' },
    body: JSON.stringify({ sessionKey: apiKey, model: 'gpt-4.1-mini' }),
  });

test('remembered credentials are encrypted, HTTP-only, and scoped to the exact app origin', async () => {
  const header = await rememberConnection(connect(), env, apiKey, 'gpt-4.1-mini', 1000);
  assert.ok(!header.includes(apiKey));
  assert.match(header, /Secure; HttpOnly; SameSite=Lax/);
  assert.match(header, /Max-Age=31536000/);
  assert.ok(!header.includes('Domain='));
  const cookie = header.split(';')[0];
  const restored = await readRememberedConnection(
    request('/api/config', { headers: { Cookie: cookie } }),
    env,
    1001,
  );
  assert.deepEqual(restored, { key: apiKey, model: 'gpt-4.1-mini' });
  assert.equal(
    await readRememberedConnection(
      new Request('https://another-app.test/api/config', { headers: { Cookie: cookie } }),
      env,
      1001,
    ),
    null,
  );
  assert.equal(
    await readRememberedConnection(
      request('/api/config', { headers: { Cookie: cookie.slice(0, -3) + 'xyz' } }),
      env,
      1001,
    ),
    null,
  );
  assert.equal(
    await readRememberedConnection(
      request('/api/config', { headers: { Cookie: cookie } }),
      env,
      31536000001 + 1000,
    ),
    null,
  );
});

test('a successful one-time connection is reused without returning the key or asking for it again', async () => {
  const response = await handleRequest(connect(), env, async () => ready());
  const cookie = response.headers.get('Set-Cookie');
  assert.equal(response.status, 200);
  assert.ok(cookie);
  assert.equal((await response.json()).remembered, true);
  const configResponse = await handleRequest(
    request('/api/config', { headers: { Cookie: cookie.split(';')[0] } }),
    env,
  );
  const config = await configResponse.json();
  assert.equal(config.configured, true);
  assert.equal(config.connectionSource, 'browser');
  assert.ok(!JSON.stringify(config).includes(apiKey));
  let authorization;
  const scene = await handleRequest(
    request('/api/scene', {
      method: 'POST',
      headers: { Cookie: cookie.split(';')[0], 'Content-Type': 'application/json' },
      body: JSON.stringify({ transcript: 'The app calls an API.' }),
    }),
    env,
    async (_, options) => {
      authorization = options.headers.Authorization;
      return new Response('data: test\n\n');
    },
  );
  assert.equal(scene.status, 200);
  assert.equal(authorization, 'Bearer ' + apiKey);
});

test('existing connected tabs can migrate their working session without key re-entry', async () => {
  const response = await handleRequest(
    request('/api/scene', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ transcript: 'An idea connects to a plan.', sessionKey: apiKey }),
    }),
    env,
    async () => new Response('data: test\n\n'),
  );
  assert.equal(response.status, 200);
  assert.match(response.headers.get('Set-Cookie'), /HttpOnly/);
  const rejected = await handleRequest(connect(), env, async () =>
    Response.json({ error: { code: 'invalid_api_key' } }, { status: 401 }),
  );
  assert.equal(rejected.headers.get('Set-Cookie'), null);
  assert.equal(rejected.status, 401);
});

test('forget clears browser persistence and rejects cross-origin deletion', async () => {
  const forgotten = await handleRequest(
    request('/api/connection', { method: 'DELETE', headers: { Origin: 'https://canvas.test' } }),
    env,
  );
  assert.equal(forgotten.headers.get('Set-Cookie'), forgetConnectionCookie());
  assert.equal((await forgotten.json()).configured, false);
  const forbidden = await handleRequest(
    request('/api/connection', { method: 'DELETE', headers: { Origin: 'https://other.test' } }),
    env,
  );
  assert.equal(forbidden.status, 403);
  assert.equal(forbidden.headers.get('Set-Cookie'), null);
});
