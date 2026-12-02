# Changelog

## 0.1.0 · 2026-12-02

First public version.

- Upload a photo and a 2–15 second template video; describe who to replace.
- Seedance 2.0 Mini on Kie with the template as `@Video1` and the photo as `@Image1`; 480p or 720p, 9:16, 4–15 seconds.
- Optional audio merge with nanoapi `merge-audio-video`, or an ffmpeg one-liner without it.
- Private R2 bucket with HMAC-signed links that expire after 2 hours.
- Optional access token so strangers can't spend your credits.
- Prompt rules learned from the hosted [Bulin 47 AI video generator](https://bulin47aivid.com/): keep everyone else in the shot, and don't copy tattoos or jewelry from the original person onto body parts the photo doesn't show.
