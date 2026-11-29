import test from 'node:test';
import assert from 'node:assert/strict';
import { handleRequest } from '../worker/index.mjs';
import { trafficClient } from '../worker/traffic.mjs';
import { createTestAppStorage } from './d1-fixture.mjs';

const site = 'https://canvas.test',
  ownerHeaders = { 'oai-authenticated-user-email': 'Owner@Example.Test' };
const safari =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/27.2 Safari/605.1.15';
const phone =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 27_3_0 like Mac OS X) AppleWebKit/605.1.15 EdgiOS/158.0.4370.33 Mobile/15E148 Safari/604.1';
function request(path, body, headers = {}, method = body ? 'POST' : 'GET') {
  return new Request(site + path, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), Origin: site, ...headers },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}

test('durable basic traffic separates owner browsers, other devices and automated QA without storing speech, IP or identity', async () => {
  const { env, database } = createTestAppStorage();
  env.CANVAS_OWNER_EMAIL = 'owner@example.test';
  env.OPENAI_API_KEY = 'fixture-key';
  const call = (r, fetcher) => handleRequest(r, env, fetcher);
  try {
    const a = crypto.randomUUID(),
      b = crypto.randomUUID(),
      c = crypto.randomUUID();
    const visit = await call(
      request(
        '/api/traffic/visit',
        { visit_id: a, is_owner: true, transcript: 'Not analytics data' },
        { 'User-Agent': safari, 'CF-IPCountry': 'US', 'CF-Connecting-IP': '203.0.113.10' },
      ),
    );
    assert.equal(visit.status, 200);
    assert.equal((await visit.json()).is_owner, false, 'A self-reported owner flag is ignored');
    assert.match(visit.headers.get('Set-Cookie'), /Secure; HttpOnly; SameSite=Lax/);
    const cookieA = visit.headers.get('Set-Cookie').split(';')[0];
    await call(
      request('/api/traffic/visit', { visit_id: a }, { Cookie: cookieA, 'User-Agent': safari }),
    );
    const page = await call(
        request('/api/traffic/visit', { visit_id: b }, { 'User-Agent': phone }),
      ),
      cookieB = page.headers.get('Set-Cookie').split(';')[0];
    await call(
      request(
        '/api/traffic/visit',
        { visit_id: c },
        { 'User-Agent': 'Mozilla/5.0 HeadlessChrome/148.0.0.0' },
      ),
    );
    const stream = await call(
      request(
        '/api/scene',
        { transcript: 'A private sentence for the model', visualProtocol: 6 },
        { Cookie: cookieB, 'X-Spoken-Visit': b },
      ),
      async () => new Response('fixture SSE'),
    );
    assert.equal(stream.status, 200);
    assert.equal((await call(request('/api/traffic'))).status, 403);
    assert.equal(
      (await call(request('/api/traffic/mine', { visit_id: a }, { Cookie: cookieA }))).status,
      403,
    );
    let stats = await (await call(request('/api/traffic', null, ownerHeaders))).json();
    assert.equal(stats.summary.other_devices, 2);
    assert.equal(
      stats.summary.other_visits,
      2,
      'A retried page registration does not add another visit',
    );
    assert.equal(stats.summary.other_drawings, 1);
    assert.equal(stats.summary.automated_devices, 1);
    await call(
      request(
        '/api/traffic/visit',
        { visit_id: a },
        { ...ownerHeaders, Cookie: cookieA, 'User-Agent': safari },
      ),
    );
    stats = await (await call(request('/api/traffic', null, ownerHeaders))).json();
    assert.equal(stats.summary.own_devices, 1);
    assert.equal(stats.summary.other_devices, 1);
    assert.equal(stats.devices.find((d) => d.system === 'iOS').browser, 'Edge');
    const phoneDevice = stats.devices.find((d) => d.system === 'iOS').id;
    await call(
      request(
        '/api/traffic/mine',
        { visit_id: a, device_id: phoneDevice },
        { ...ownerHeaders, Cookie: cookieA },
      ),
    );
    stats = await (await call(request('/api/traffic', null, ownerHeaders))).json();
    assert.equal(stats.summary.other_devices, 0);
    assert.equal(
      stats.summary.other_drawings,
      0,
      'Marking an earlier device excludes its earlier usage too',
    );
    await call(
      request(
        '/api/traffic/mine',
        { visit_id: a, device_id: phoneDevice, is_owner: false },
        ownerHeaders,
      ),
    );
    await call(
      request('/api/traffic/recording', { visit_id: b, event: 'finished' }, { Cookie: cookieB }),
    );
    await call(
      request('/api/traffic/recording', { visit_id: b, event: 'finished' }, { Cookie: cookieB }),
    );
    stats = await (await call(request('/api/traffic', null, ownerHeaders))).json();
    assert.equal(stats.summary.other_devices, 1);
    assert.equal(stats.devices.find((d) => d.id === phoneDevice).recordings, 1);
    const stored =
      JSON.stringify(database.prepare('SELECT * FROM canvas_traffic_devices').all()) +
      JSON.stringify(database.prepare('SELECT * FROM canvas_traffic_visits').all());
    for (const privateValue of [
      'owner@example.test',
      '203.0.113.10',
      'Not analytics data',
      'A private sentence',
      safari,
    ])
      assert.ok(!stored.includes(privateValue));
  } finally {
    database.close();
  }
});

test('analytics cannot bypass same-origin rules or delay/fail an otherwise valid drawing', async () => {
  const { env, database } = createTestAppStorage();
  try {
    env.CANVAS_OWNER_EMAIL = 'owner@example.test';
    const foreign = await handleRequest(
      request(
        '/api/traffic/visit',
        { visit_id: crypto.randomUUID() },
        { Origin: 'https://elsewhere.test' },
      ),
      env,
    );
    assert.equal(foreign.status, 403);
    const invalid = await handleRequest(request('/api/traffic/visit', { visit_id: 'bad' }), env);
    assert.equal(invalid.status, 400);
    const huge = await handleRequest(
      request('/api/traffic/visit', { visit_id: crypto.randomUUID(), ignored: 'x'.repeat(3000) }),
      env,
    );
    assert.equal(huge.status, 400);
    assert.deepEqual(trafficClient(phone), {
      browser: 'Edge',
      system: 'iOS',
      device: 'Phone',
      automated: false,
    });
    assert.equal(trafficClient('HeadlessChrome/148').automated, true);
  } finally {
    database.close();
  }
});
