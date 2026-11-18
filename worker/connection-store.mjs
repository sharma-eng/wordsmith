const MODEL_COOKIE = '__Host-spoken-model';
const CONNECTION_LIFETIME = 365 * 24 * 60 * 60;
const connectionEncoder = new TextEncoder();

function connectionBase64(bytes) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
function connectionBytes(text) {
  if (!/^[A-Za-z0-9_-]+$/.test(text)) throw Error('Invalid encrypted connection');
  return Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0));
}
async function connectionEncryptionKey(env) {
  const bytes = Uint8Array.from(atob(env.CANVAS_COOKIE_SECRET), char => char.charCodeAt(0));
  if (bytes.length !== 32) throw Error('Invalid connection storage configuration');
  return crypto.subtle.importKey('raw', bytes, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}
function connectionContext(request) {
  return connectionEncoder.encode('spoken-model:v1:' + new URL(request.url).origin);
}
export async function readRememberedConnection(request, env, now = Date.now()) {
  if (!env.CANVAS_COOKIE_SECRET) return null;
  const value = (request.headers.get('Cookie') || '').split(';').map(part => part.trim()).find(part => part.startsWith(MODEL_COOKIE + '='))?.slice(MODEL_COOKIE.length + 1);
  if (!value || value.length > 4096) return null;
  try {
    const parts = value.split('.');
    if (parts.length !== 2) return null;
    const iv = connectionBytes(parts[0]);
    if (iv.length !== 12) return null;
    const key = await connectionEncryptionKey(env);
    const data = await crypto.subtle.decrypt({ name: 'AES-GCM', iv, additionalData: connectionContext(request) }, key, connectionBytes(parts[1]));
    const connection = JSON.parse(new TextDecoder().decode(data));
    if (typeof connection.key !== 'string' || !connection.key || connection.key.length > 512 || !/^[a-zA-Z0-9._:-]{1,100}$/.test(connection.model) || !Number.isFinite(connection.expires) || connection.expires <= now) return null;
    return { key: connection.key, model: connection.model };
  } catch { return null; }
}
export async function rememberConnection(request, env, apiKey, model, now = Date.now()) {
  if (!env.CANVAS_COOKIE_SECRET) return null;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await connectionEncryptionKey(env);
  const value = connectionEncoder.encode(JSON.stringify({ key: apiKey, model, expires: now + CONNECTION_LIFETIME * 1000 }));
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: connectionContext(request) }, key, value);
  return `${MODEL_COOKIE}=${connectionBase64(iv)}.${connectionBase64(new Uint8Array(encrypted))}; Path=/; Max-Age=${CONNECTION_LIFETIME}; Secure; HttpOnly; SameSite=Lax`;
}
export function forgetConnectionCookie() {
  return `${MODEL_COOKIE}=; Path=/; Max-Age=0; Secure; HttpOnly; SameSite=Lax`;
}
