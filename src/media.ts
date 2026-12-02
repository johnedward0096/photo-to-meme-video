// Signed, short-lived public links to objects in a private R2 bucket.
// The video model has to download the photo and the template video from a public URL,
// so the Worker serves them at /api/media/<key>?exp=<unix seconds>&sig=<HMAC>.
// The bucket itself never gets public access.

export const MEDIA_MAX_TTL_SEC = 2 * 3600;
const ALLOWED_PREFIXES = ['uploads/', 'templates/'];

function b64url(bytes: ArrayBuffer): string {
  let s = '';
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function hmac(secret: string, msg: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64url(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(msg)));
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}

export function mediaKeyAllowed(key: string): boolean {
  return ALLOWED_PREFIXES.some((p) => key.startsWith(p)) && !key.includes('..') && /^[\w./-]+$/.test(key);
}

export async function signMediaUrl(secret: string, origin: string, key: string, ttlSec = MEDIA_MAX_TTL_SEC, nowMs = Date.now()): Promise<string> {
  if (!secret) throw new Error('MEDIA_HMAC_KEY is not set');
  if (!mediaKeyAllowed(key)) throw new Error('media key not allowed');
  const exp = Math.floor(nowMs / 1000) + Math.min(ttlSec, MEDIA_MAX_TTL_SEC);
  const sig = await hmac(secret, `${key}\n${exp}`);
  return `${origin}/api/media/${key}?exp=${exp}&sig=${sig}`;
}

export async function verifyMediaSig(secret: string, key: string, exp: string | null, sig: string | null, nowMs = Date.now()): Promise<'ok' | 'bad' | 'expired'> {
  if (!secret || !exp || !sig || !/^\d{9,11}$/.test(exp) || !mediaKeyAllowed(key)) return 'bad';
  const expN = Number(exp);
  const nowS = Math.floor(nowMs / 1000);
  if (expN < nowS) return 'expired';
  if (expN - nowS > MEDIA_MAX_TTL_SEC + 60) return 'bad';
  return timingSafeEqual(await hmac(secret, `${key}\n${exp}`), sig) ? 'ok' : 'bad';
}

/** Stream an R2 object with Range support (needed for video playback and for the model's downloader). */
export async function streamR2(bucket: R2Bucket, key: string, request: Request): Promise<Response> {
  const range = request.headers.get('range');
  const obj = await bucket.get(key, range ? { range: request.headers } : undefined);
  if (!obj) return new Response('Not found', { status: 404 });
  const headers = new Headers();
  obj.writeHttpMetadata(headers);
  headers.set('etag', obj.httpEtag);
  headers.set('accept-ranges', 'bytes');
  headers.set('cache-control', 'private, max-age=600');
  const body = (obj as R2ObjectBody).body;
  if (range && obj.range && 'offset' in obj.range) {
    const off = obj.range.offset ?? 0;
    const len = obj.range.length ?? obj.size - off;
    headers.set('content-range', `bytes ${off}-${off + len - 1}/${obj.size}`);
    headers.set('content-length', String(len));
    return new Response(body, { status: 206, headers });
  }
  headers.set('content-length', String(obj.size));
  return new Response(body, { status: 200, headers });
}
