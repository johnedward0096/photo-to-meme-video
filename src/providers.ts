// Video model calls.
//   1. Kie (Seedance 2.0 Mini, multimodal reference): template video as @Video1, photo as @Image1,
//      and a prompt that says who to replace and what to keep.
//   2. Optional: put the template's original audio back with nanoapi's merge-audio-video.
//      Without a nanoapi key you get a silent video; see README for a one-line ffmpeg alternative.

export interface Task {
  status: 'queued' | 'running' | 'succeeded' | 'failed';
  outputUrl?: string | null;
  error?: string | null;
}

export class ProviderError extends Error {
  constructor(message: string, public status = 502) { super(message); }
}

// ---------- Kie: Seedance 2.0 Mini ----------
// Docs: https://docs.kie.ai — reference video 2–15 s, output 4–15 s.
// Billing is (reference seconds + output seconds) x price per second, so keep templates short.
const KIE_API = 'https://api.kie.ai/api/v1';
export const KIE_MODEL = 'bytedance/seedance-2-mini';

export interface CreateInput {
  prompt: string;
  photoUrl: string;
  templateUrl: string;
  resolution: '480p' | '720p';
  durationSec: number;
}

export async function kieCreate(apiKey: string, input: CreateInput): Promise<string> {
  const body = {
    model: KIE_MODEL,
    input: {
      prompt: input.prompt.slice(0, 20000),
      reference_image_urls: [input.photoUrl],
      reference_video_urls: [input.templateUrl],
      generate_audio: false,
      resolution: input.resolution,
      aspect_ratio: '9:16',
      duration: Math.max(4, Math.min(15, Math.round(input.durationSec))),
    },
  };
  let res: Response;
  try {
    res = await fetch(`${KIE_API}/jobs/createTask`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60000),
    });
  } catch (e) {
    throw new ProviderError(`Kie did not respond: ${(e as Error)?.message ?? e}`);
  }
  const j: any = await res.json().catch(() => null);
  if (j?.code === 200 && j?.data?.taskId) return String(j.data.taskId);
  throw new ProviderError(`Kie createTask failed: ${j?.msg ?? res.statusText} (code ${j?.code ?? res.status})`, res.status >= 400 && res.status < 500 ? 400 : 502);
}

export function parseKieRecord(d: any): Task {
  const st = String(d?.state ?? 'waiting').toLowerCase();
  if (st === 'success') {
    let urls: string[] = [];
    try { urls = JSON.parse(d?.resultJson || '{}')?.resultUrls || []; } catch { /* ignore */ }
    return { status: 'succeeded', outputUrl: urls[0] ?? null };
  }
  if (st === 'fail' || st === 'failed' || st === 'cancel') {
    return { status: 'failed', error: String(d?.failMsg ?? d?.failMessage ?? 'Generation failed').slice(0, 300) };
  }
  return { status: st === 'generating' ? 'running' : 'queued' };
}

export async function kieGet(apiKey: string, taskId: string): Promise<Task> {
  const res = await fetch(`${KIE_API}/jobs/recordInfo?taskId=${encodeURIComponent(taskId)}`, { headers: { Authorization: `Bearer ${apiKey}` } });
  const j: any = await res.json().catch(() => ({}));
  if (j?.code !== 200 || !j?.data) throw new ProviderError(`Kie recordInfo failed: ${j?.msg ?? res.statusText}`);
  return parseKieRecord(j.data);
}

// ---------- nanoapi: merge-audio-video (optional) ----------
const NANO_API = 'https://api.nanoapi.ai/v1';

export async function nanoMerge(apiKey: string, videoUrl: string, audioUrl: string): Promise<string> {
  const res = await fetch(`${NANO_API}/tasks`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() },
    body: JSON.stringify({ model: 'merge-audio-video', video_url: videoUrl, audio_url: audioUrl }),
  });
  const j: any = await res.json().catch(() => ({}));
  if (res.ok && j?.data?.id) return String(j.data.id);
  throw new ProviderError(`nanoapi merge failed: ${j?.message ?? res.statusText}`);
}

export function parseNanoTask(d: any): Task {
  const st = String(d?.status ?? '');
  const status: Task['status'] = st === 'succeeded' || st === 'failed' || st === 'running' ? st : 'queued';
  return { status, outputUrl: d?.outputs?.[0]?.url ?? null, error: d?.error?.message ?? null };
}

export async function nanoGet(apiKey: string, taskId: string): Promise<Task> {
  const res = await fetch(`${NANO_API}/tasks/${encodeURIComponent(taskId)}`, { headers: { Authorization: `Bearer ${apiKey}` } });
  const j: any = await res.json().catch(() => ({}));
  if (!res.ok || !j?.data) throw new ProviderError(`nanoapi get failed: ${j?.message ?? res.statusText}`);
  return parseNanoTask(j.data);
}

// ---------- prompt ----------
/**
 * Default prompt. `who` describes the person to replace in the template, as precisely as you can
 * (clothes, position in the frame). Everything else in the shot is told to stay the same.
 */
export function buildPrompt(who: string): string {
  const target = who.trim() || 'the main person at the center of the frame';
  return [
    `Use @Video1 as the base video and keep it the same shot.`,
    `Replace only ${target} in @Video1 with the person in @Image1.`,
    `Keep the face, hair, glasses, facial hair and skin tone of @Image1 exactly as in the photo, and dress them in the clothes visible in @Image1.`,
    `Any part of the body that @Image1 does not show should look plain and natural, in the same skin tone, with no tattoos and no accessories.`,
    `Keep the exact movements, gestures, mouth movements and timing from @Video1.`,
    `Keep everyone else, the background, the lighting and the camera movement exactly as they are in @Video1.`,
    `Do not add or remove people. No text, no captions, no logos.`,
  ].join(' ');
}
