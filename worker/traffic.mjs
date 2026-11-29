const trafficCookie = '__Host-spoken-device';
const trafficUUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const trafficSchemas = new WeakMap();
const trafficDay = 86400000;

function trafficJSON(data, status = 200, cookie) {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow, noarchive', ...(cookie ? { 'Set-Cookie': `${trafficCookie}=${cookie}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=31536000` } : {}) } });
}
export function trafficDevice(request) {
  const id = request.headers.get('Cookie')?.split(';').map(p => p.trim()).find(p => p.startsWith(trafficCookie + '='))?.slice(trafficCookie.length + 1);
  return trafficUUID.test(id || '') ? id : null;
}
export function trafficClient(userAgent = '') {
  const automated = /HeadlessChrome|Playwright|puppeteer|\b(?:curl|wget|python|undici|node|bot|crawler|spider)\b/i.test(userAgent);
  const browser = /Edg(?:e|A|iOS)?\//.test(userAgent) ? 'Edge' : /(?:Firefox|FxiOS)\//.test(userAgent) ? 'Firefox' : /(?:Chrome|CriOS)\//.test(userAgent) ? 'Chrome' : /Safari\//.test(userAgent) ? 'Safari' : 'Other';
  const system = /iPhone|iPad|iPod/.test(userAgent) ? 'iOS' : /Android/.test(userAgent) ? 'Android' : /Macintosh|Mac OS X/.test(userAgent) ? 'macOS' : /Windows/.test(userAgent) ? 'Windows' : /Linux/.test(userAgent) ? 'Linux' : 'Other';
  const device = /iPad|Tablet/.test(userAgent) ? 'Tablet' : /iPhone|Mobile|Android/.test(userAgent) ? 'Phone' : 'Computer';
  return { automated, browser, system, device };
}
async function ensureTraffic(db) {
  if (!trafficSchemas.has(db)) trafficSchemas.set(db, (async () => {
    // These two app-owned tables are separate from deployment migration tables
    // and the encrypted model connection. No speech, audio, IP or name is stored.
    await db.prepare('CREATE TABLE IF NOT EXISTS canvas_traffic_devices (id TEXT PRIMARY KEY, is_owner INTEGER NOT NULL DEFAULT 0, is_automated INTEGER NOT NULL DEFAULT 0, browser TEXT NOT NULL, system TEXT NOT NULL, device TEXT NOT NULL, country TEXT NOT NULL, first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL)').run();
    await db.prepare('CREATE TABLE IF NOT EXISTS canvas_traffic_visits (id TEXT PRIMARY KEY, device_id TEXT NOT NULL, started_at INTEGER NOT NULL, last_seen INTEGER NOT NULL, drawings INTEGER NOT NULL DEFAULT 0, recordings_started INTEGER NOT NULL DEFAULT 0, recordings_finished INTEGER NOT NULL DEFAULT 0)').run();
    await db.prepare('CREATE INDEX IF NOT EXISTS canvas_traffic_visit_device ON canvas_traffic_visits (device_id, started_at)').run();
  })().catch(error => { trafficSchemas.delete(db); throw error; }));
  return trafficSchemas.get(db);
}
async function trafficBody(request) {
  const reader = request.body?.getReader(); if (!reader) throw Error('Send a visit identifier.');
  let text = '', size = 0; const decoder = new TextDecoder();
  for (;;) { const { value, done } = await reader.read(); if (done) break; size += value.byteLength; if (size > 2048) { await reader.cancel(); throw Error('Request too large.'); } text += decoder.decode(value, { stream: true }); }
  const data = JSON.parse(text + decoder.decode()); if (!data || !trafficUUID.test(data.visit_id || '')) throw Error('Invalid visit identifier.'); return data;
}
export async function handleTraffic(request, env, isOwner, now = Date.now()) {
  const path = new URL(request.url).pathname;
  if (!path.startsWith('/api/traffic')) return null;
  if ((path === '/api/traffic' || path === '/api/traffic/mine') && !isOwner) return trafficJSON({ error: 'Only the owner can view traffic or mark owner devices.' }, 403);
  if (!env.DB) return trafficJSON({ error: 'Traffic storage is unavailable.' }, 503);
  try {
    await ensureTraffic(env.DB);
    const current = trafficDevice(request);
    if (path === '/api/traffic' && request.method === 'GET') {
      const since = now - 30 * trafficDay;
      const summary = await env.DB.prepare(`SELECT COUNT(DISTINCT CASE WHEN d.is_owner = 1 AND d.is_automated = 0 THEN d.id END) AS own_devices,
        COUNT(DISTINCT CASE WHEN d.is_owner = 0 AND d.is_automated = 0 THEN d.id END) AS other_devices,
        COUNT(DISTINCT CASE WHEN d.is_automated = 1 THEN d.id END) AS automated_devices,
        COALESCE(SUM(CASE WHEN d.is_owner = 0 AND d.is_automated = 0 THEN 1 ELSE 0 END), 0) AS other_visits,
        COALESCE(SUM(CASE WHEN d.is_owner = 0 AND d.is_automated = 0 THEN v.drawings ELSE 0 END), 0) AS other_drawings
        FROM canvas_traffic_visits v JOIN canvas_traffic_devices d ON d.id = v.device_id WHERE v.started_at >= ?`).bind(since).first();
      const rows = await env.DB.prepare(`SELECT d.id, d.is_owner, d.is_automated, d.browser, d.system, d.device, d.country, d.first_seen, d.last_seen,
        COUNT(v.id) AS visits, COALESCE(SUM(v.drawings), 0) AS drawings, COALESCE(SUM(v.recordings_finished), 0) AS recordings
        FROM canvas_traffic_devices d JOIN canvas_traffic_visits v ON d.id = v.device_id WHERE v.started_at >= ? GROUP BY d.id ORDER BY d.last_seen DESC LIMIT 100`).bind(since).all();
      return trafficJSON({ days: 30, summary, devices: rows.results, current_device: current, note: 'Devices are browser profiles, not confirmed people. Private browsing or cleared cookies creates a new device.' });
    }
    if (request.method !== 'POST') return trafficJSON({ error: 'Use POST.' }, 405);
    if (!request.headers.get('Content-Type')?.startsWith('application/json')) return trafficJSON({ error: 'Send JSON.' }, 415);
    const body = await trafficBody(request);
    if (path === '/api/traffic/visit') {
      const id = current || crypto.randomUUID(), client = trafficClient(request.headers.get('User-Agent') || '');
      const country = /^[A-Z]{2}$/.test(request.headers.get('CF-IPCountry') || '') ? request.headers.get('CF-IPCountry') : '';
      await env.DB.prepare(`INSERT INTO canvas_traffic_devices (id, is_owner, is_automated, browser, system, device, country, first_seen, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET is_owner = MAX(is_owner, excluded.is_owner), browser = excluded.browser, system = excluded.system, device = excluded.device, country = excluded.country, last_seen = excluded.last_seen`).bind(id, isOwner ? 1 : 0, client.automated ? 1 : 0, client.browser, client.system, client.device, country, now, now).run();
      await env.DB.prepare('INSERT OR IGNORE INTO canvas_traffic_visits (id, device_id, started_at, last_seen) VALUES (?, ?, ?, ?)').bind(body.visit_id, id, now, now).run();
      await env.DB.prepare('DELETE FROM canvas_traffic_visits WHERE last_seen < ?').bind(now - 90 * trafficDay).run();
      await env.DB.prepare('DELETE FROM canvas_traffic_devices WHERE last_seen < ?').bind(now - 90 * trafficDay).run();
      const row = await env.DB.prepare('SELECT is_owner FROM canvas_traffic_devices WHERE id = ?').bind(id).first();
      return trafficJSON({ tracked: true, is_owner: !!row?.is_owner, automated: client.automated }, 200, current ? undefined : id);
    }
    if (path === '/api/traffic/mine') {
      const target = trafficUUID.test(body.device_id || '') ? body.device_id : current;
      if (!target) return trafficJSON({ error: 'Open the canvas on this device first.' }, 400);
      await env.DB.prepare('UPDATE canvas_traffic_devices SET is_owner = ? WHERE id = ?').bind(body.is_owner === false ? 0 : 1, target).run();
      return trafficJSON({ is_owner: body.is_owner !== false });
    }
    if (path === '/api/traffic/recording' && ['started', 'finished'].includes(body.event)) {
      if (current) await env.DB.prepare(`UPDATE canvas_traffic_visits SET ${body.event === 'started' ? 'recordings_started' : 'recordings_finished'} = 1, last_seen = ? WHERE id = ? AND device_id = ?`).bind(now, body.visit_id, current).run();
      return trafficJSON({ tracked: !!current });
    }
    return trafficJSON({ error: 'Unknown traffic event.' }, 400);
  } catch (error) { return trafficJSON({ error: /visit|large|JSON/i.test(error.message || '') ? 'Invalid traffic request.' : 'Traffic storage is temporarily unavailable.' }, /visit|large|JSON/i.test(error.message || '') ? 400 : 503); }
}
export async function recordTrafficDrawing(request, env, now = Date.now()) {
  const device = trafficDevice(request), visit = request.headers.get('X-Spoken-Visit');
  if (!env.DB || !device || !trafficUUID.test(visit || '')) return;
  await ensureTraffic(env.DB);
  await env.DB.prepare('UPDATE canvas_traffic_visits SET drawings = drawings + 1, last_seen = ? WHERE id = ? AND device_id = ?').bind(now, visit, device).run();
  await env.DB.prepare('UPDATE canvas_traffic_devices SET last_seen = ? WHERE id = ?').bind(now, device).run();
}
