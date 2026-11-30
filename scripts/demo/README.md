# Demo video pipeline

Reproducible source for `artifacts/demo/aurelith-demo.mp4` (2m55s, 1920×1080, H.264/AAC).

All scripts write under `artifacts/demo/` by default (`DEMO_ROOT` overrides it). That directory is
gitignored, so the generated media, TTS phrases and HyperFrames project stay out of the repository.

1. `node scripts/demo/capture-screens.cjs` — Playwright screenshots from
   `https://aurelith.aiazimara.com`. For local-first workspace screens, temporarily move
   `apps/web/.env.local` aside, run `pnpm build && pnpm start`, set
   `DEMO_BASE_URL=http://localhost:3000`, then restore the env file.
2. `python scripts/demo/generate-tts-elevenlabs.py` — 23 breath-sized phrases. The delivery used
   ElevenLabs (voice Sarah); OpenAI TTS was tried first but had no credits and free Edge TTS was
   blocked with 403. The credential path in that script is machine-local and must be supplied on
   another machine.
3. `python scripts/demo/build-audio.py` — ffprobe measures each phrase; ffmpeg stitches them with
   0.42 s breath pauses into nine scene tracks and writes `artifacts/demo/timing.json`.
4. `python scripts/demo/build-captions.py` — Pillow renders per-phrase caption cards and the end
   card (including the AI-narration disclosure).
5. `python scripts/demo/build-hyperframes.py` — generates the editable HyperFrames project with
   nine screen scenes, one caption lane, timed narration and a synthesized ambient bed.
6. `npx hyperframes check --json`, `snapshot`, then
   `npx hyperframes render --quality delivery --output ../aurelith-demo.mp4` from
   `artifacts/demo/hyperframes/`.

`youtube-upload.py` / `youtube-authorize.py` implement the optional YouTube publish step (standard
OAuth localhost callback; no token is stored). Uploading was intentionally left as a manual step for
this submission.
