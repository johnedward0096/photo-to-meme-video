// photo-to-meme-video: a self-hosted Cloudflare Worker that puts the person from one photo
// into a short template video (a meme clip, a dance trend, a freestyle) with an AI video model.
//
// Routes
//   GET  /                      static UI from ./public
//   GET  /api/config            what this deployment supports
//   POST /api/jobs              multipart: photo, template, who, resolution, duration -> Kie task
//   GET  /api/jobs/:id          poll a task (?kind=kie | nano)
//   POST /api/merge             put the template's audio back on the result (needs NANOAPI_API_KEY)
//   GET  /api/media/<key>       signed, short-lived links the model downloads from

import { signMediaUrl, verifyMediaSig, streamR2, mediaKeyAllowed } from './media';
import { kieCreate, kieGet, nanoMerge, nanoGet, buildPrompt, ProviderError } from './providers';

export interface Env {
  ASSETS: Fetcher;
  MEDIA: R2Bucket;
  KIE_API_KEY: string;
  MEDIA_HMAC_KEY: string;
  NANOAPI_API_KEY?: string;
  /** If set, every API call must send it in the x-access-token header, so strangers can't spend your credits. */
  ACCESS_TOKEN?: string;
}

const MAX_PHOTO_BYTES = 10 * 1024 * 1024;
const MAX_TEMPLATE_BYTES = 50 * 1024 * 1024;
const PHOTO_TYPES: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const VIDEO_TYPES: Record<string, string> = { 'video/mp4': 'mp4', 'video/quicktime': 'mov', 'video/webm': 'webm' };

/** MIME type from the upload, or from the file extension when the client sent none (curl, some Android browsers). */
function fileType(f: File, allowed: Record<string, string>): string | null {
  if (allowed[f.type]) return f.type;
  if (f.type && f.type !== 'application/octet-stream') return null;
  const ext = (f.name.split('.').pop() || '').toLowerCase().replace('jpeg', 'jpg');
  return Object.keys(allowed).find((t) => allowed[t] === ext) ?? null;
}

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });

function authorized(req: Request, env: Env): boolean {
  if (!env.ACCESS_TOKEN) return true;
  const got = req.headers.get('x-access-token') || '';
  if (got.length !== env.ACCESS_TOKEN.length) return false;
  let r = 0;
  for (let i = 0; i < got.length; i++) r |= got.charCodeAt(i) ^ env.ACCESS_TOKEN.charCodeAt(i);
  return r === 0;
}

async function createJob(req: Request, env: Env, origin: string): Promise<Response> {
  if (!env.KIE_API_KEY) return json({ error: 'KIE_API_KEY is not set on this deployment.' }, 500);
  const form = await req.formData().catch(() => null);
  if (!form) return json({ error: 'Send multipart/form-data.' }, 400);

  const photo = form.get('photo');
  const template = form.get('template');
  if (!(photo instanceof File) || !(template instanceof File)) return json({ error: 'Both a photo and a template video are required.' }, 400);
  const photoType = fileType(photo, PHOTO_TYPES);
  const videoType = fileType(template, VIDEO_TYPES);
  const photoExt = photoType && PHOTO_TYPES[photoType];
  const videoExt = videoType && VIDEO_TYPES[videoType];
  if (!photoExt) return json({ error: 'Photo must be JPG, PNG or WebP.' }, 400);
  if (!videoExt) return json({ error: 'Template must be MP4, MOV or WebM.' }, 400);
  if (photo.size > MAX_PHOTO_BYTES) return json({ error: 'Photo is larger than 10 MB.' }, 400);
  if (template.size > MAX_TEMPLATE_BYTES) return json({ error: 'Template video is larger than 50 MB.' }, 400);
  if (form.get('consent') !== 'yes') return json({ error: 'Confirm that you have the right to use this photo.' }, 400);

  const who = String(form.get('who') || '').slice(0, 400);
  const resolution = form.get('resolution') === '720p' ? '720p' : '480p';
  const durationSec = Number(form.get('duration')) || 10;

  const id = crypto.randomUUID();
  const photoKey = `uploads/${id}.${photoExt}`;
  const templateKey = `templates/${id}.${videoExt}`;
  await env.MEDIA.put(photoKey, photo.stream(), { httpMetadata: { contentType: photoType! } });
  await env.MEDIA.put(templateKey, template.stream(), { httpMetadata: { contentType: videoType! } });

  const photoUrl = await signMediaUrl(env.MEDIA_HMAC_KEY, origin, photoKey);
  const templateUrl = await signMediaUrl(env.MEDIA_HMAC_KEY, origin, templateKey);
  const taskId = await kieCreate(env.KIE_API_KEY, { prompt: buildPrompt(who), photoUrl, templateUrl, resolution, durationSec });
  return json({ taskId, kind: 'kie', templateKey });
}

async function merge(req: Request, env: Env, origin: string): Promise<Response> {
  if (!env.NANOAPI_API_KEY) return json({ error: 'NANOAPI_API_KEY is not set, so audio merge is off.' }, 400);
  const body: any = await req.json().catch(() => ({}));
  const videoUrl = String(body?.videoUrl || '');
  const templateKey = String(body?.templateKey || '');
  if (!/^https:\/\//.test(videoUrl)) return json({ error: 'videoUrl must be an https URL.' }, 400);
  if (!templateKey.startsWith('templates/') || !mediaKeyAllowed(templateKey)) return json({ error: 'Bad templateKey.' }, 400);
  const audioUrl = await signMediaUrl(env.MEDIA_HMAC_KEY, origin, templateKey);
  const taskId = await nanoMerge(env.NANOAPI_API_KEY, videoUrl, audioUrl);
  return json({ taskId, kind: 'nano' });
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    const { pathname } = url;

    // Signed media links: no access token here, the model's downloader can't send one.
    if (pathname.startsWith('/api/media/') && req.method === 'GET') {
      const key = decodeURIComponent(pathname.slice('/api/media/'.length));
      const v = await verifyMediaSig(env.MEDIA_HMAC_KEY, key, url.searchParams.get('exp'), url.searchParams.get('sig'));
      if (v !== 'ok') return new Response(v === 'expired' ? 'Link expired' : 'Forbidden', { status: 403 });
      return streamR2(env.MEDIA, key, req);
    }

    if (!pathname.startsWith('/api/')) return env.ASSETS.fetch(req);

    if (pathname === '/api/config') return json({ needsToken: !!env.ACCESS_TOKEN, canMerge: !!env.NANOAPI_API_KEY });
    if (!authorized(req, env)) return json({ error: 'Missing or wrong access token.' }, 401);

    try {
      if (pathname === '/api/jobs' && req.method === 'POST') return await createJob(req, env, url.origin);
      if (pathname === '/api/merge' && req.method === 'POST') return await merge(req, env, url.origin);
      const m = pathname.match(/^\/api\/jobs\/([\w-]+)$/);
      if (m && req.method === 'GET') {
        const kind = url.searchParams.get('kind') === 'nano' ? 'nano' : 'kie';
        if (kind === 'nano' && !env.NANOAPI_API_KEY) return json({ error: 'NANOAPI_API_KEY is not set.' }, 400);
        const task = kind === 'nano' ? await nanoGet(env.NANOAPI_API_KEY!, m[1]) : await kieGet(env.KIE_API_KEY, m[1]);
        return json(task);
      }
      return json({ error: 'Not found' }, 404);
    } catch (e) {
      const status = e instanceof ProviderError ? e.status : 500;
      return json({ error: (e as Error)?.message ?? String(e) }, status);
    }
  },
};
