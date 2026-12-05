import { getErrorMessage } from '../shared/errors.ts';
import type { Environment, SavedConnectionState } from './types.ts';
const MODEL_COOKIE = '__Host-spoken-model';
const CONNECTION_LIFETIME = 365 * 24 * 60 * 60;
const connectionEncoder = new TextEncoder();
function connectionBase64(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}
function connectionBytes(text: string) {
  if (!/^[A-Za-z0-9_-]+$/.test(text)) throw Error('Invalid encrypted connection');
  return Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (char) =>
    char.charCodeAt(0),
  );
}
async function connectionEncryptionKey(env: Environment) {
  const bytes = Uint8Array.from(atob(env.CANVAS_COOKIE_SECRET!), (char) => char.charCodeAt(0));
  if (bytes.length !== 32) throw Error('Invalid connection storage configuration');
  return crypto.subtle.importKey(
    'raw',
    bytes,
    {
      name: 'AES-GCM',
    },
    false,
    ['encrypt', 'decrypt'],
  );
}
function connectionContext(request: Request) {
  return connectionEncoder.encode('spoken-model:v1:' + new URL(request.url).origin);
}
export async function readRememberedConnection(
  request: Request,
  env: Environment,
  now = Date.now(),
) {
  if (!env.CANVAS_COOKIE_SECRET) return null;
  const value = (request.headers.get('Cookie') || '')
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(MODEL_COOKIE + '='))
    ?.slice(MODEL_COOKIE.length + 1);
  if (!value || value.length > 4096) return null;
  try {
    const parts = value.split('.');
    if (parts.length !== 2) return null;
    const iv = connectionBytes(parts[0]);
    if (iv.length !== 12) return null;
    const key = await connectionEncryptionKey(env);
    const data = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv,
        additionalData: connectionContext(request),
      },
      key,
      connectionBytes(parts[1]),
    );
    const connection = JSON.parse(new TextDecoder().decode(data));
    if (
      typeof connection.key !== 'string' ||
      !connection.key ||
      connection.key.length > 512 ||
      !/^[a-zA-Z0-9._:-]{1,100}$/.test(connection.model) ||
      !Number.isFinite(connection.expires) ||
      connection.expires <= now
    )
      return null;
    return {
      key: connection.key,
      model: connection.model,
    };
  } catch {
    return null;
  }
}
export async function rememberConnection(
  request: Request,
  env: Environment,
  apiKey: string,
  model: string,
  now = Date.now(),
) {
  if (!env.CANVAS_COOKIE_SECRET) return null;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await connectionEncryptionKey(env);
  const value = connectionEncoder.encode(
    JSON.stringify({
      key: apiKey,
      model,
      expires: now + CONNECTION_LIFETIME * 1000,
    }),
  );
  const encrypted = await crypto.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv,
      additionalData: connectionContext(request),
    },
    key,
    value,
  );
  return `${MODEL_COOKIE}=${connectionBase64(iv)}.${connectionBase64(new Uint8Array(encrypted))}; Path=/; Max-Age=${CONNECTION_LIFETIME}; Secure; HttpOnly; SameSite=Lax`;
}
export function forgetConnectionCookie() {
  return `${MODEL_COOKIE}=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Lax`;
}

// This application-owned table is bootstrapped only if absent; it is not migration-owned.
const APP_CONNECTION_TABLE = `CREATE TABLE IF NOT EXISTS app_model_connection (id INTEGER PRIMARY KEY CHECK (id = 1), encrypted_connection TEXT NOT NULL, updated_at INTEGER NOT NULL)`;
async function appConnectionRow(env: Environment) {
  try {
    return await env
      .DB!.prepare('SELECT encrypted_connection FROM app_model_connection WHERE id = 1')
      .first<{ encrypted_connection: string | null }>();
  } catch (error) {
    if (!String(getErrorMessage(error)).includes('no such table')) throw error;
    await env.DB!.prepare(APP_CONNECTION_TABLE).run();
    return await env
      .DB!.prepare('SELECT encrypted_connection FROM app_model_connection WHERE id = 1')
      .first<{ encrypted_connection: string | null }>();
  }
}
function appConnectionContext(request: Request, env: Environment) {
  // Keep the app's encrypted record bound to its original origin across domain aliases.
  // Browser cookies remain bound to the actual request origin above.
  const origin = new URL(env.CANVAS_CONNECTION_ORIGIN || request.url).origin;
  return connectionEncoder.encode('spoken-app-model:v1:' + origin);
}
export async function readAppConnection(
  request: Request,
  env: Environment,
): Promise<SavedConnectionState> {
  if (!env.DB || !env.CANVAS_COOKIE_SECRET)
    return {
      available: false,
      initialized: false,
      connection: null,
    };
  const row = await appConnectionRow(env);
  if (!row)
    return {
      available: true,
      initialized: false,
      connection: null,
    };
  if (!row.encrypted_connection)
    return {
      available: true,
      initialized: true,
      connection: null,
    };
  try {
    const [iv, ciphertext] = row.encrypted_connection.split('.');
    const key = await connectionEncryptionKey(env);
    const data = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: connectionBytes(iv),
        additionalData: appConnectionContext(request, env),
      },
      key,
      connectionBytes(ciphertext),
    );
    const connection = JSON.parse(new TextDecoder().decode(data));
    if (
      typeof connection.key !== 'string' ||
      !connection.key ||
      connection.key.length > 512 ||
      !/^[a-zA-Z0-9._:-]{1,100}$/.test(connection.model)
    )
      throw Error();
    return {
      available: true,
      initialized: true,
      connection,
    };
  } catch {
    throw Error('The saved app connection could not be opened.');
  }
}
export async function saveAppConnection(
  request: Request,
  env: Environment,
  apiKey: string,
  model: string,
) {
  if (!env.DB || !env.CANVAS_COOKIE_SECRET) return false;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await connectionEncryptionKey(env);
  const data = connectionEncoder.encode(
    JSON.stringify({
      key: apiKey,
      model,
    }),
  );
  const encrypted = await crypto.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv,
      additionalData: appConnectionContext(request, env),
    },
    key,
    data,
  );
  await env.DB!.prepare(APP_CONNECTION_TABLE).run();
  await env
    .DB!.prepare(
      'INSERT INTO app_model_connection (id, encrypted_connection, updated_at) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET encrypted_connection = excluded.encrypted_connection, updated_at = excluded.updated_at',
    )
    .bind(connectionBase64(iv) + '.' + connectionBase64(new Uint8Array(encrypted)), Date.now())
    .run();
  return true;
}
export async function forgetAppConnection(env: Environment) {
  if (!env.DB || !env.CANVAS_COOKIE_SECRET) return;
  await env.DB!.prepare(APP_CONNECTION_TABLE).run();
  // Keep a non-secret tombstone so an old browser cookie cannot restore a disconnected key.
  await env
    .DB!.prepare(
      'INSERT INTO app_model_connection (id, encrypted_connection, updated_at) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET encrypted_connection = excluded.encrypted_connection, updated_at = excluded.updated_at',
    )
    .bind('', Date.now())
    .run();
}
