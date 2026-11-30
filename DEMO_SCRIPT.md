# AURELITH — Three-Minute Demonstration

Target length: **2:45**. Record the hosted web application at 1440×900 or 1920×1080. English narration
or English subtitles are mandatory. Do not show credentials, private organization data or browser
developer tools containing tokens.

## Storyboard

| Time | Footage | Narration / on-screen text |
|---:|---|---|
| 0:00–0:15 | Landing page, scroll through the hybrid-intelligence hero and product surfaces. | “AURELITH is a hybrid intelligence workspace for teams that need useful AI without giving up control of sensitive work.” |
| 0:15–0:35 | Open **Intelligence**; show the execution-policy selector and supported model. | “Requests can run on-device, in Firebase AI Logic, or through a policy-controlled hybrid route.” |
| 0:35–1:00 | Submit a real prompt; show streaming output and the provider/model provenance footer. | “This response is produced by the actual Firebase AI Logic SDK. The execution record shows the model, route, latency and usage.” |
| 1:00–1:20 | Open **Knowledge**; ask a question over an uploaded public sample document. | “Grounded answers cite their sources. Local-only collections cannot silently fall back to a cloud provider.” |
| 1:20–1:40 | Open an **Agent** run; show the allowed-tool list and an approval checkpoint if the sample requires one. | “Agents are bounded. Every tool call is authorized, budgeted and auditable; sensitive actions can pause for human approval.” |
| 1:40–2:00 | Open **Workflows**; show a published version, node graph and run history. | “The same governance extends to workflows: versions, checkpoints, retries, cancellation and an execution history.” |
| 2:00–2:20 | Open **Administration**; show roles, organization policy and audit events without secrets. | “Administrators control models, providers, residency, roles and usage across the organization.” |
| 2:20–2:40 | Switch theme or show mobile-width responsive navigation; return to the workspace. | “The product is responsive, keyboard accessible and available in multiple themes, with offline-first caching and reconnect replay.” |
| 2:40–2:55 | End card: AURELITH, “Hybrid intelligence with execution boundaries,” repository and hosted URLs. | “AURELITH: intelligence that adapts to the environment — and stays accountable to it.” |

## Recording checklist

- Use a clean browser profile and a synthetic judge organization.
- Pre-create one public sample document and one grounded question.
- Confirm the provenance footer names `firebase-ai-logic` and `gemini-3.8-flash`.
- Confirm no local-model fallback is misrepresented as cloud inference.
- Keep every sensitive field out of frame.
- Verify narration is intelligible and all on-screen text is English.
- Export H.264 MP4 with AAC audio; maximum evaluated length is three minutes.
- Upload publicly to YouTube, set visibility to Public or Unlisted as permitted by the contest, then record the URL in `RELEASE_STATUS.md`.

## Reproducible capture

Use Playwright's video recording against the hosted URL after the production smoke test passes. Keep the
raw recording outside the public repository if it contains a judge account; publish only the edited,
redacted three-minute video.

## Reproducible pipeline used for the submitted video

The delivered `artifacts/demo/aurelith-demo.mp4` was built from the reproducible scripts under
`scripts/demo/` (see `scripts/demo/README.md`), in order:

1. `scripts/demo/capture-screens.cjs` — Playwright captures 1920×1080 screens from the hosted site
   and from a Firebase-unconfigured local build (`DEMO_BASE_URL=http://localhost:3000`), so the
   honest local-first gates are shown instead of fabricated cloud output.
2. `scripts/demo/generate-tts-elevenlabs.py` — narration split into 23 breath-sized phrases; OpenAI
   TTS was tried first but the account has no credits, and free Edge TTS returned 403.
3. `scripts/demo/build-audio.py` — `ffprobe` measures every phrase, ffmpeg normalises and
   concatenates them with 0.42 s breath pauses into nine per-scene tracks; `timing.json` drives the
   captions.
4. `scripts/demo/build-captions.py` — Pillow renders per-phrase lower-thirds and the end card with
   AURELITH brand colours and an AI-narration disclosure.
5. `scripts/demo/build-hyperframes.py` — generates the editable HyperFrames project (nine screen
   scenes, one caption lane, timed narration and a synthesised ambient bed).
6. `npx hyperframes check --json` (all gates clean), `snapshot`, then
   `npx hyperframes render --quality delivery --output ../aurelith-demo.mp4`.

Public landing/product screens and local-first workspace gates are shown. No credentials, tenant data
or browser developer tools appear in the video.
