import test from 'node:test';
import assert from 'node:assert/strict';
import { createTestAppStorage } from './d1-fixture.mjs';
import { handleRequest } from '../worker/index.mjs';
import { rememberConnection } from '../worker/connection-store.mjs';
const key = 'test-shared-app-credential';
const request = (path, body, headers = {}) =>
  new Request('https://canvas.test' + path, {
    method: body ? 'POST' : 'GET',
    headers: {
      ...(body ? { 'Content-Type': 'application/json', Origin: 'https://canvas.test' } : {}),
      ...headers,
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
const ready = async () =>
  Response.json({
    status: 'completed',
    output: [{ type: 'message', content: [{ type: 'output_text', text: 'ready' }] }],
  });

test('one saved app connection works for another device with no browser cookie or key entry', async () => {
  const { env, database } = createTestAppStorage();
  try {
    const connected = await handleRequest(
      request('/api/connection', { sessionKey: key }),
      env,
      ready,
    );
    assert.equal(connected.status, 200);
    assert.equal((await connected.json()).connectionSource, 'app');
    const stored = database
      .prepare('SELECT encrypted_connection FROM app_model_connection WHERE id = 1')
      .get().encrypted_connection;
    assert.ok(stored);
    assert.ok(!stored.includes(key));
    const config = await (await handleRequest(request('/api/config'), env)).json();
    assert.equal(config.configured, true);
    assert.equal(config.connectionSource, 'app');
    assert.equal(config.appStorageReady, true);
    assert.ok(!JSON.stringify(config).includes(key));
    let authorization;
    const result = await handleRequest(
      request('/api/scene', { transcript: 'Draw an idea.' }),
      { ...env },
      async (_, options) => {
        authorization = options.headers.Authorization;
        return new Response('data: test\n\n');
      },
    );
    assert.equal(result.status, 200);
    assert.equal(authorization, 'Bearer ' + key);
  } finally {
    database.close();
  }
});

test('legacy remembered browser connections migrate to the app once and cannot undo a global disconnect', async () => {
  const { env, database } = createTestAppStorage();
  try {
    const cookie = (
      await rememberConnection(request('/api/config'), env, key, 'gpt-4.1-mini')
    ).split(';')[0];
    const promoted = await (
      await handleRequest(request('/api/config', null, { Cookie: cookie }), env)
    ).json();
    assert.equal(promoted.connectionSource, 'app');
    const forgotten = await handleRequest(
      new Request('https://canvas.test/api/connection', {
        method: 'DELETE',
        headers: { Origin: 'https://canvas.test' },
      }),
      env,
    );
    assert.equal(forgotten.status, 200);
    const stale = await (
      await handleRequest(request('/api/config', null, { Cookie: cookie }), env)
    ).json();
    assert.equal(stale.configured, false);
    let called = false;
    const blocked = await handleRequest(
      request('/api/scene', { transcript: 'Old open tab', sessionKey: key }, { Cookie: cookie }),
      env,
      async () => {
        called = true;
        return new Response();
      },
    );
    assert.equal(blocked.status, 503);
    assert.equal(called, false);
    const reconnect = await handleRequest(
      request('/api/connection', { sessionKey: key }),
      env,
      ready,
    );
    assert.equal(reconnect.status, 200);
  } finally {
    database.close();
  }
});

test('a rejected replacement key leaves the existing app connection intact', async () => {
  const { env, database } = createTestAppStorage();
  try {
    await handleRequest(request('/api/connection', { sessionKey: key }), env, ready);
    const before = database
      .prepare('SELECT encrypted_connection FROM app_model_connection WHERE id = 1')
      .get().encrypted_connection;
    const rejected = await handleRequest(
      request('/api/connection', { sessionKey: 'invalid-replacement' }),
      env,
      async () => Response.json({ error: { code: 'invalid_api_key' } }, { status: 401 }),
    );
    assert.equal(rejected.status, 401);
    assert.equal(
      database.prepare('SELECT encrypted_connection FROM app_model_connection WHERE id = 1').get()
        .encrypted_connection,
      before,
    );
  } finally {
    database.close();
  }
});

test('cross-origin requests cannot cause app credential migration or writes', async () => {
  const { env, database } = createTestAppStorage();
  try {
    const cookie = (
      await rememberConnection(request('/api/config'), env, key, 'gpt-4.1-mini')
    ).split(';')[0];
    const result = await handleRequest(
      request(
        '/api/connection',
        { sessionKey: key },
        { Origin: 'https://other.test', Cookie: cookie },
      ),
      env,
      ready,
    );
    assert.equal(result.status, 403);
    assert.equal(
      database
        .prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'app_model_connection'")
        .get().n,
      0,
    );
  } finally {
    database.close();
  }
});
