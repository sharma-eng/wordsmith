import { getErrorMessage } from '../shared/errors.ts';
import type { Environment, Database } from './types.ts';
const deviceCookieName = '__Host-spoken-device';
const deviceIdPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const trafficSchemaInitialization = new WeakMap();
const millisecondsPerDay = 86400000;
function createTrafficResponse(data: unknown, status = 200, newDeviceId?: string) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex, nofollow, noarchive',
      ...(newDeviceId
        ? {
            'Set-Cookie': `${deviceCookieName}=${newDeviceId}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=31536000`,
          }
        : {}),
    },
  });
}
export function trafficDevice(request: Request) {
  const deviceId = request.headers
    .get('Cookie')
    ?.split(';')
    .map((cookiePart) => cookiePart.trim())
    .find((cookiePart) => cookiePart.startsWith(deviceCookieName + '='))
    ?.slice(deviceCookieName.length + 1);
  return deviceIdPattern.test(deviceId || '') ? deviceId : null;
}
export function trafficClient(userAgent: string = '') {
  const automated =
    /HeadlessChrome|Playwright|puppeteer|\b(?:curl|wget|python|undici|node|bot|crawler|spider)\b/i.test(
      userAgent,
    );
  return {
    automated,
    browser: detectBrowserName(userAgent),
    system: detectOperatingSystem(userAgent),
    device: detectDeviceType(userAgent),
  };
}
function detectBrowserName(userAgent: string) {
  if (/Edg(?:e|A|iOS)?\//.test(userAgent)) return 'Edge';
  if (/(?:Firefox|FxiOS)\//.test(userAgent)) return 'Firefox';
  if (/(?:Chrome|CriOS)\//.test(userAgent)) return 'Chrome';
  if (/Safari\//.test(userAgent)) return 'Safari';
  return 'Other';
}
function detectOperatingSystem(userAgent: string) {
  if (/iPhone|iPad|iPod/.test(userAgent)) return 'iOS';
  if (/Android/.test(userAgent)) return 'Android';
  if (/Macintosh|Mac OS X/.test(userAgent)) return 'macOS';
  if (/Windows/.test(userAgent)) return 'Windows';
  if (/Linux/.test(userAgent)) return 'Linux';
  return 'Other';
}
function detectDeviceType(userAgent: string) {
  if (/iPad|Tablet/.test(userAgent)) return 'Tablet';
  if (/iPhone|Mobile|Android/.test(userAgent)) return 'Phone';
  return 'Computer';
}
async function ensureTrafficTables(database: Database) {
  if (!trafficSchemaInitialization.has(database))
    trafficSchemaInitialization.set(
      database,
      (async () => {
        // These two app-owned tables are separate from deployment migration tables
        // and the encrypted model connection. No speech, audio, IP or name is stored.
        await database
          .prepare(
            'CREATE TABLE IF NOT EXISTS canvas_traffic_devices (id TEXT PRIMARY KEY, is_owner INTEGER NOT NULL DEFAULT 0, is_automated INTEGER NOT NULL DEFAULT 0, browser TEXT NOT NULL, system TEXT NOT NULL, device TEXT NOT NULL, country TEXT NOT NULL, first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL)',
          )
          .run();
        await database
          .prepare(
            'CREATE TABLE IF NOT EXISTS canvas_traffic_visits (id TEXT PRIMARY KEY, device_id TEXT NOT NULL, started_at INTEGER NOT NULL, last_seen INTEGER NOT NULL, drawings INTEGER NOT NULL DEFAULT 0, recordings_started INTEGER NOT NULL DEFAULT 0, recordings_finished INTEGER NOT NULL DEFAULT 0)',
          )
          .run();
        await database
          .prepare(
            'CREATE INDEX IF NOT EXISTS canvas_traffic_visit_device ON canvas_traffic_visits (device_id, started_at)',
          )
          .run();
      })().catch((error) => {
        trafficSchemaInitialization.delete(database);
        throw error;
      }),
    );
  return trafficSchemaInitialization.get(database);
}
async function readTrafficRequest(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) throw Error('Send a visit identifier.');
  let text = '';
  let size = 0;
  const decoder = new TextDecoder();
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > 2048) {
      await reader.cancel();
      throw Error('Request too large.');
    }
    text += decoder.decode(value, {
      stream: true,
    });
  }
  const data = JSON.parse(text + decoder.decode());
  if (!data || !deviceIdPattern.test(data.visit_id || '')) throw Error('Invalid visit identifier.');
  return data;
}
export async function handleTraffic(
  request: Request,
  environment: Environment,
  isOwner: boolean,
  nowMilliseconds = Date.now(),
) {
  const requestPath = new URL(request.url).pathname;
  if (!requestPath.startsWith('/api/traffic')) return null;
  if ((requestPath === '/api/traffic' || requestPath === '/api/traffic/mine') && !isOwner)
    return createTrafficResponse(
      {
        error: 'Only the owner can view traffic or mark owner devices.',
      },
      403,
    );
  if (!environment.DB)
    return createTrafficResponse(
      {
        error: 'Traffic storage is unavailable.',
      },
      503,
    );
  try {
    await ensureTrafficTables(environment.DB);
    const currentDeviceId = trafficDevice(request);
    if (requestPath === '/api/traffic' && request.method === 'GET') {
      const periodStartedAt = nowMilliseconds - 30 * millisecondsPerDay;
      const summary = await environment.DB.prepare(
        `SELECT COUNT(DISTINCT CASE WHEN d.is_owner = 1 AND d.is_automated = 0 THEN d.id END) AS own_devices,
        COUNT(DISTINCT CASE WHEN d.is_owner = 0 AND d.is_automated = 0 THEN d.id END) AS other_devices,
        COUNT(DISTINCT CASE WHEN d.is_automated = 1 THEN d.id END) AS automated_devices,
        COALESCE(SUM(CASE WHEN d.is_owner = 0 AND d.is_automated = 0 THEN 1 ELSE 0 END), 0) AS other_visits,
        COALESCE(SUM(CASE WHEN d.is_owner = 0 AND d.is_automated = 0 THEN v.drawings ELSE 0 END), 0) AS other_drawings
        FROM canvas_traffic_visits v JOIN canvas_traffic_devices d ON d.id = v.device_id WHERE v.started_at >= ?`,
      )
        .bind(periodStartedAt)
        .first();
      const deviceRows = await environment.DB.prepare(
        `SELECT d.id, d.is_owner, d.is_automated, d.browser, d.system, d.device, d.country, d.first_seen, d.last_seen,
        COUNT(v.id) AS visits, COALESCE(SUM(v.drawings), 0) AS drawings, COALESCE(SUM(v.recordings_finished), 0) AS recordings
        FROM canvas_traffic_devices d JOIN canvas_traffic_visits v ON d.id = v.device_id WHERE v.started_at >= ? GROUP BY d.id ORDER BY d.last_seen DESC LIMIT 100`,
      )
        .bind(periodStartedAt)
        .all();
      return createTrafficResponse({
        days: 30,
        summary,
        devices: deviceRows.results,
        current_device: currentDeviceId,
        note: 'Devices are browser profiles, not confirmed people. Private browsing or cleared cookies creates a new device.',
      });
    }
    if (request.method !== 'POST')
      return createTrafficResponse(
        {
          error: 'Use POST.',
        },
        405,
      );
    if (!request.headers.get('Content-Type')?.startsWith('application/json'))
      return createTrafficResponse(
        {
          error: 'Send JSON.',
        },
        415,
      );
    const requestBody = await readTrafficRequest(request);
    if (requestPath === '/api/traffic/visit') {
      const deviceId = currentDeviceId || crypto.randomUUID();
      const browserDetails = trafficClient(request.headers.get('User-Agent') || '');
      const country = /^[A-Z]{2}$/.test(request.headers.get('CF-IPCountry') || '')
        ? request.headers.get('CF-IPCountry')
        : '';
      await environment.DB.prepare(
        `INSERT INTO canvas_traffic_devices (id, is_owner, is_automated, browser, system, device, country, first_seen, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET is_owner = MAX(is_owner, excluded.is_owner), browser = excluded.browser, system = excluded.system, device = excluded.device, country = excluded.country, last_seen = excluded.last_seen`,
      )
        .bind(
          deviceId,
          isOwner ? 1 : 0,
          browserDetails.automated ? 1 : 0,
          browserDetails.browser,
          browserDetails.system,
          browserDetails.device,
          country,
          nowMilliseconds,
          nowMilliseconds,
        )
        .run();
      await environment.DB.prepare(
        'INSERT OR IGNORE INTO canvas_traffic_visits (id, device_id, started_at, last_seen) VALUES (?, ?, ?, ?)',
      )
        .bind(requestBody.visit_id, deviceId, nowMilliseconds, nowMilliseconds)
        .run();
      await environment.DB.prepare('DELETE FROM canvas_traffic_visits WHERE last_seen < ?')
        .bind(nowMilliseconds - 90 * millisecondsPerDay)
        .run();
      await environment.DB.prepare('DELETE FROM canvas_traffic_devices WHERE last_seen < ?')
        .bind(nowMilliseconds - 90 * millisecondsPerDay)
        .run();
      const savedDevice = await environment.DB.prepare(
        'SELECT is_owner FROM canvas_traffic_devices WHERE id = ?',
      )
        .bind(deviceId)
        .first();
      return createTrafficResponse(
        {
          tracked: true,
          is_owner: !!savedDevice?.is_owner,
          automated: browserDetails.automated,
        },
        200,
        currentDeviceId ? undefined : deviceId,
      );
    }
    if (requestPath === '/api/traffic/mine') {
      const deviceIdToMark = deviceIdPattern.test(requestBody.device_id || '')
        ? requestBody.device_id
        : currentDeviceId;
      if (!deviceIdToMark)
        return createTrafficResponse(
          {
            error: 'Open the canvas on this device first.',
          },
          400,
        );
      await environment.DB.prepare('UPDATE canvas_traffic_devices SET is_owner = ? WHERE id = ?')
        .bind(requestBody.is_owner === false ? 0 : 1, deviceIdToMark)
        .run();
      return createTrafficResponse({
        is_owner: requestBody.is_owner !== false,
      });
    }
    if (
      requestPath === '/api/traffic/recording' &&
      ['started', 'finished'].includes(requestBody.event)
    ) {
      if (currentDeviceId)
        await environment.DB.prepare(
          `UPDATE canvas_traffic_visits SET ${requestBody.event === 'started' ? 'recordings_started' : 'recordings_finished'} = 1, last_seen = ? WHERE id = ? AND device_id = ?`,
        )
          .bind(nowMilliseconds, requestBody.visit_id, currentDeviceId)
          .run();
      return createTrafficResponse({
        tracked: !!currentDeviceId,
      });
    }
    return createTrafficResponse(
      {
        error: 'Unknown traffic event.',
      },
      400,
    );
  } catch (error) {
    return createTrafficResponse(
      {
        error: /visit|large|JSON/i.test(getErrorMessage(error) || '')
          ? 'Invalid traffic request.'
          : 'Traffic storage is temporarily unavailable.',
      },
      /visit|large|JSON/i.test(getErrorMessage(error) || '') ? 400 : 503,
    );
  }
}
export async function recordTrafficDrawing(
  request: Request,
  environment: Environment,
  nowMilliseconds = Date.now(),
) {
  const device = trafficDevice(request);
  const visit = request.headers.get('X-Spoken-Visit');
  if (!environment.DB || !device || !deviceIdPattern.test(visit || '')) return;
  await ensureTrafficTables(environment.DB);
  await environment.DB.prepare(
    'UPDATE canvas_traffic_visits SET drawings = drawings + 1, last_seen = ? WHERE id = ? AND device_id = ?',
  )
    .bind(nowMilliseconds, visit, device)
    .run();
  await environment.DB.prepare('UPDATE canvas_traffic_devices SET last_seen = ? WHERE id = ?')
    .bind(nowMilliseconds, device)
    .run();
}
