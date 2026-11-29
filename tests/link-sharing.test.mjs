import test from 'node:test';
import assert from 'node:assert/strict';
import { handleRequest } from '../worker/index.mjs';
import { createTestAppStorage } from './d1-fixture.mjs';
import { saveAppConnection } from '../worker/connection-store.mjs';

test('anonymous link holders can use the saved model quota without accessing connection administration', async () => {
  const { env, database } = createTestAppStorage();
  env.CANVAS_OWNER_EMAIL = 'owner@example.test';
  const secret = 'fixture-shared-provider-credential';
  try {
    await saveAppConnection(new Request('https://canvas.test/'), env, secret, 'gpt-4.1-mini');
    const configResponse = await handleRequest(new Request('https://canvas.test/api/config'), env),
      config = await configResponse.json();
    assert.equal(config.configured, true);
    assert.equal(config.canManageModel, false);
    assert.ok(!JSON.stringify(config).includes(secret));
    let authorization;
    const scene = await handleRequest(
      new Request('https://canvas.test/api/scene', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://canvas.test' },
        body: JSON.stringify({ transcript: 'Draw two red sails.', visualProtocol: 6 }),
      }),
      env,
      async (_, options) => {
        authorization = options.headers.Authorization;
        return new Response('fixture');
      },
    );
    assert.equal(scene.status, 200);
    assert.equal(authorization, 'Bearer ' + secret);
    for (const method of ['POST', 'DELETE']) {
      const blocked = await handleRequest(
        new Request('https://canvas.test/api/connection', {
          method,
          headers: { 'Content-Type': 'application/json' },
          ...(method === 'POST' ? { body: JSON.stringify({ sessionKey: 'replacement' }) } : {}),
        }),
        env,
        () => assert.fail('A link visitor cannot change the shared connection'),
      );
      assert.equal(blocked.status, 403);
    }
    const owner = await (
      await handleRequest(
        new Request('https://canvas.test/api/config', {
          headers: { 'oai-authenticated-user-email': 'Owner@Example.Test' },
        }),
        env,
      )
    ).json();
    assert.equal(owner.canManageModel, true);
    const after = database
      .prepare('SELECT encrypted_connection FROM app_model_connection WHERE id = 1')
      .get();
    assert.ok(after.encrypted_connection);
    assert.match(configResponse.headers.get('X-Robots-Tag'), /noindex/);
    const html = await handleRequest(new Request('https://canvas.test/'), env, fetch, {
      '/': { type: 'text/html', content: '<html></html>' },
    });
    assert.match(html.headers.get('X-Robots-Tag'), /noindex/);
  } finally {
    database.close();
  }
});
test('an anonymous visitor cannot bootstrap a global saved connection using their own body key', async () => {
  const { env, database } = createTestAppStorage();
  env.CANVAS_OWNER_EMAIL = 'owner@example.test';
  try {
    const result = await handleRequest(
      new Request('https://canvas.test/api/scene', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ transcript: 'Hello', sessionKey: 'untrusted-body-key' }),
      }),
      env,
      () => assert.fail('No shared connection is configured'),
    );
    assert.equal(result.status, 503);
  } finally {
    database.close();
  }
});
