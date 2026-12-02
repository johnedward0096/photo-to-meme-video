# Photo to Meme Video

Put the person from one photo into a short template video: a meme clip, a dance trend, a street freestyle. You keep the original scene, the other people and the camera movement; only the person you describe gets replaced.

It is a single Cloudflare Worker with a small web page. You deploy it to your own Cloudflare account and bring your own AI video API key.

> **Don't want to self-host?** The hosted version for the Bulin 47 "Dame Hombro" freestyle trend is at **[bulin47aivid.com](https://bulin47aivid.com/)**: upload one photo, no API key, no setup. This repository is the open-source core it grew out of, without the payments, accounts and tuned templates.

## How it works

1. You upload a photo and a template video (2–15 seconds) and say who to replace, e.g. *"the man in the pink shirt and black sunglasses at the center"*.
2. The Worker stores both files in a private R2 bucket and hands the model short-lived signed links (`/api/media/...`, HMAC, 2 hours max).
3. It calls **Seedance 2.0 Mini** on [Kie](https://kie.ai) with the template as `@Video1`, the photo as `@Image1` and a prompt that replaces only that person and keeps everything else.
4. The page polls the task and shows the result. If you set a [nanoapi](https://nanoapi.ai) key, it also puts the template's original audio back with `merge-audio-video`.

```
photo + template ──> R2 (private) ──signed URLs──> Kie Seedance 2.0 Mini ──> silent MP4
                                                         │
                                  (optional) nanoapi merge-audio-video ──> MP4 with the original audio
```

## Deploy

You need Node 18+, a Cloudflare account and a Kie API key.

```bash
git clone https://github.com/johnedward0096/photo-to-meme-video.git
cd photo-to-meme-video
npm install

npx wrangler r2 bucket create photo-to-meme-video-media
npx wrangler secret put KIE_API_KEY
npx wrangler secret put MEDIA_HMAC_KEY      # any long random string
npx wrangler secret put ACCESS_TOKEN        # recommended: a password for your deployment
npx wrangler secret put NANOAPI_API_KEY     # optional: puts the template audio back

npm run deploy
```

Open the `*.workers.dev` URL Wrangler prints. If you set `ACCESS_TOKEN`, the page asks for it once.

**Set an access token.** Anyone who can open your deployment can spend your model credits.

**Clean up uploads.** Add an R2 lifecycle rule that deletes objects after 1 day (Cloudflare dashboard → R2 → your bucket → Settings → Object lifecycle rules). Photos and templates are only needed while the model downloads them.

### Local development

```bash
cp .dev.vars.example .dev.vars   # fill in your keys
npm run dev
```

The model has to download the photo and the template from a public URL, so a full render does not work on `localhost`. Either deploy to `workers.dev` or expose your dev server with a tunnel (`cloudflared tunnel --url http://localhost:8787`).

## Cost

Kie bills Seedance with a reference video as *(reference seconds + output seconds) × price per second*, so short templates are cheaper. Check Kie's current price list before you run many jobs. Failed jobs are not charged by Kie.

## No nanoapi key? Add the audio with ffmpeg

The model returns a silent video. Put the template's audio back locally:

```bash
ffmpeg -i result.mp4 -i template.mp4 -map 0:v -map 1:a -c:v copy -c:a aac -shortest output.mp4
```

## Writing a good "who to replace"

- Name clothes and position: *"the woman in the yellow jacket on the left"*, not *"the woman"*.
- Use a photo with one clear, front-facing face and even light.
- Parts of the body the photo doesn't show (arms in a head-and-shoulders shot) are drawn plain, with no tattoos or jewelry, so the result doesn't copy them from the original person.
- The prompt template is in `src/providers.ts` (`buildPrompt`). Edit it for your own templates.

## Acceptable use

Only use photos of yourself or of people who agreed to it, and only of adults. No nudity or sexual content. Don't use the results to impersonate anyone, to deceive, or as fake evidence or news. Label videos as AI-generated when you post them. Only use template videos you have the right to use; this repository ships no third-party clips.

The model provider's own content policy also applies and may reject some inputs.

## Project layout

```
src/index.ts      routes: jobs, polling, audio merge, signed media
src/providers.ts  Kie Seedance and nanoapi calls, prompt template
src/media.ts      HMAC-signed links to the private R2 bucket
public/index.html the web page
```

## Changelog

See [CHANGELOG.md](CHANGELOG.md).

## License

MIT. See [LICENSE](LICENSE).
