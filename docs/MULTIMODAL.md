# AURELITH — Multimodal (images, video metadata) and the model registry

**Status: implemented (server), no multimodal UI. No live Cloud Vision or Gemini call has been made.**
Source of truth is `functions/src/multimodal/{vision,probe-image,probe-video,ingest,describe}.ts`,
`functions/src/models/{registry,callables}.ts`, and `functions/src/knowledge/store.ts` for the index
documents.

Evidence: `functions/test/unit/multimodal.test.ts` (15), `functions/test/unit/models.test.ts` (8), and
`functions/test/integration/multimodal.integration.test.ts` (15), all `# exit: 0` in
`functions/test-results/{unit,integration}.log`.

---

## 1. Storage prefixes

| Prefix | Client write | Limit | Types | Purpose |
|---|---|---|---|---|
| `orgs/{orgId}/images/{documentId}/{fileName}` | contributor tier | **≤ 20 MiB inclusive** (`IMAGE_MAX_BYTES = 20 * 1024 * 1024`) | `image/png`, `image/jpeg`, `image/webp` | image source for ingestion and `describeImage` |
| `orgs/{orgId}/videos/{documentId}/{fileName}` | contributor tier | **≤ 200 MiB inclusive** (`VIDEO_MAX_BYTES = 200 * 1024 * 1024`) | `video/mp4`, `video/webm` | video metadata record only |

Members can read both; read-only roles and other tenants are denied by `storage.rules`. Ingestion runs
server-side on `onObjectFinalized` and never widens these rules.

---

## 2. OCR adapter

| Adapter | SDK | Client | Auth | Selection |
|---|---|---|---|---|
| `google_vision` | `@google-cloud/vision` v1 `ImageAnnotatorClient` | constructed lazily; injectable through `createClient` | Application Default Credentials — no API key is read anywhere | `AURELITH_VISION_PROVIDER=google_vision` |
| `disabled` | — | — | — | unset or `disabled` (the default) |

`extractText({ buffer, contentType })` calls `batchAnnotateImages` with one request:
`image.content = buffer`, `features: [{ type: "DOCUMENT_TEXT_DETECTION" }]`. Text is
`fullTextAnnotation.text`, falling back to `textAnnotations[0].description`, trimmed. Detected language
codes are collected from `fullTextAnnotation.pages[].property.detectedLanguages[].languageCode`
(deduplicated). An upstream annotation error is `MODEL_UNAVAILABLE / vision_ocr_failed` carrying only an
`upstreamCode` in diagnostics.

Project resolution chain for the Vision client: `AURELITH_VISION_PROJECT` → `AURELITH_PROJECT_ID` →
`GCLOUD_PROJECT` → `GOOGLE_CLOUD_PROJECT`. If all are empty the client is constructed with no project
option and ADC infers it. An unknown `AURELITH_VISION_PROVIDER` value is a `ConfigurationError`, not a
silent fallback.

### 2.1 Disabled OCR never fails ingestion

`runOcr` distinguishes these cases and always returns a record:

- provider cannot be constructed, or `configured === false` → `ocr.status: "unavailable"` with
  `reason: "MODEL_UNAVAILABLE"` and `variable: "AURELITH_VISION_PROVIDER"`; ingestion continues and the
  document becomes `metadata_only`;
- the org lacks `documents.advanced` → `ocr.status: "entitlement_denied"` with
  `key: "documents.advanced"`; the image stays `metadata_only` and the outcome carries
  `entitlementDenied` (no provider call);
- provider answers with empty text → `ocr.status: "empty"` with the detected `languageCodes`;
- provider answers with text → `ocr.status: "extracted"` with `chars` and `languageCodes`;
- provider throws → `ocr.status: "failed"`, `reason: "MODEL_UNAVAILABLE"`; ingestion continues.

The variable name appears **in the stored record** for the disabled case (it is a configuration fact the
tenant can act on), and in server logs for the failure case; it is never echoed from an upstream error.

### 2.2 OCR record shape

| `status` | Fields | Meaning |
|---|---|---|
| `extracted` | `chars: number`, `languageCodes: string[]` | provider returned text; it is chunked and indexed |
| `empty` | `languageCodes: string[]` | provider returned no text (a blank page, not a failure) |
| `unavailable` | `reason: "MODEL_UNAVAILABLE"`, `variable: string` | OCR is disabled for this deployment |
| `entitlement_denied` | `key: "documents.advanced"` | OCR is a paid capability and the org lacks `documents.advanced`; the image stays `metadata_only` with `entitlementDenied` |
| `failed` | `reason: "MODEL_UNAVAILABLE"` | the provider call failed |

---

## 3. `documents/{documentId}` — multimodal shape

Common fields: `documentId`, `orgId`, `kind: "image" | "video"`, `title` (filename stem, separators
normalized, ≤ 200 chars), `storagePath`, `contentType`, `sizeBytes`, `status`,
`processedBy: "multimodal-ingest"`, `updatedAt`, and `createdAt` only when the document did not already
exist.

### 3.1 Image

Additions: `width`, `height` (header-probed), `ocr` (one of §2.2), and on success `chunkCount`,
`indexedAt`.

| `status` | When | Extra fields |
|---|---|---|
| `processing` | first write, before type/size/header checks | — |
| `indexed` | OCR produced text **and** chunks were written | `chunkCount`, `indexedAt` |
| `metadata_only` | no text (OCR empty/unavailable/failed) | `ocr` records why |
| `failed` | unsupported type, bad header, size, chunk limit, or storage/index failure | `failureCode`, `failureReason` |

`failureCode` / `failureReason` pairs written by ingestion:

| `failureCode` | `failureReason` | Trigger |
|---|---|---|
| `DOCUMENT_TOO_LARGE` | `image_too_large` | declared or downloaded size above 20 MiB |
| `DOCUMENT_INVALID` | `unsupported_image_type` | content type not png/jpeg/webp |
| `DOCUMENT_INVALID` | `image_probe_unsupported_type` | the probe's own type gate (defence in depth) |
| `DOCUMENT_INVALID` | `image_probe_truncated_header` | header shorter than the format needs |
| `DOCUMENT_INVALID` | `image_probe_corrupt_header` | magic bytes missing, type/magic disagreement, or malformed segment |
| `DOCUMENT_INVALID` | `image_probe_invalid_dimensions` | width/height < 1 or > `IMAGE_MAX_DIMENSION = 100_000` |
| `DOCUMENT_TOO_LARGE` | `chunk_limit_exceeded` | OCR text exceeds `MAX_CHUNKS_PER_DOCUMENT` |
| `STORAGE_UNAVAILABLE` | `download_failed` | object download failed; the handler rethrows so the platform retries |

An index-write failure marks the document failed with the normalized error code and rethrows (retryable).
An existing document under a different `orgId` is logged (`multimodal_image_ingest_org_mismatch`) and
**nothing is written** (`skipped`, `reason: "org_mismatch"`).

### 3.2 `indexed` only when chunks exist

`status: "indexed"` is written by `indexDocument` only after chunk documents were batched. The index
document (`knowledge_indexes/{documentId}`) has its own status:

- `ready` when **every** chunk has an embedding (`embeddedCount === chunkCount`);
- `pending_embeddings` when embeddings are disabled or only partly available. Chunk documents then carry
  `embedding: null` and `embeddingProvider: null`, and the document still has `status: "indexed"` +
  `chunkCount` + `indexedAt`.

The distinction is deliberate: "indexed" means the text is chunked and stored; "pending_embeddings" means
semantic retrieval is not available yet. With `AURELITH_EMBEDDING_PROVIDER` unset, every multimodal image
lands in this state (the integration log shows `status:"pending_embeddings"` with `embedded: 0`).

---

## 4. Image header probe

`probeImage(buffer, declaredContentType)` is pure and header-only — no pixel decoding:

1. the declared type must be one of the three supported types (`unsupported_type`);
2. magic bytes must be present (`corrupt_header` if none);
3. magic bytes must **agree** with the declared type (`corrupt_header` if not);
4. dimensions are read per format:
   - PNG: `IHDR` at bytes 12–16, width/height big-endian at 16/20 (needs ≥ 24 bytes);
   - JPEG: walk segment headers to the first SOFn marker, skipping standalone markers; width/height
     little-endian within that segment (needs the segment in the buffer);
   - WebP: `VP8 ` (start code `9d 01 2a`, 14-bit dimensions), `VP8L` (signature `0x2f`, packed 14-bit
     dimensions + 1), or `VP8X` (24-bit dimensions + 1);
5. dimensions must be 1…100 000 (`invalid_dimensions`).

Typed failures: `unsupported_type`, `truncated_header`, `corrupt_header`, `invalid_dimensions`. A header
that cannot be trusted is refused, never repaired or guessed.

---

## 5. Video: metadata only

Video ingestion never extracts frames, scenes, transcripts or thumbnails. It writes:

- `contentType`, `sizeBytes` (from object metadata, falling back to the event size);
- `durationMs` from a bounded probe, or `null`;
- `analysis: { status: "unsupported", reason: "frame_extraction_not_implemented" }`;
- `status: "metadata_only"`.

Duration probing reuses the voice probes (`probeMp4DurationMs` on `mvhd`, `probeWebmDurationMs` on the
EBML `Duration` element): it reads the first `VIDEO_PROBE_WINDOW_BYTES = 1 MiB`, and if that lacks the
duration it reads the **last** 1 MiB. If neither window contains it, `durationMs: null` — never a guess.
A probe read failure is logged (`multimodal_video_probe_failed`) and also yields `null`; the metadata
record is still written. Failures: `DOCUMENT_TOO_LARGE / video_too_large`,
`DOCUMENT_INVALID / unsupported_video_type`; other errors mark the document failed and rethrow.

Triggers: `onImageObjectFinalized` (300 s, 1 GiB, `retry: false`) and `onVideoObjectFinalized`
(300 s, 512 MiB, `retry: false`), region-pinned. Handlers are exported as `ingestImageObject` /
`ingestVideoObject` so integration tests drive the real pipeline against the Storage emulator.

---

## 6. `describeImage`

Request: `{ orgId, documentId, prompt? }` (prompt 1–2 000 chars). Timeout 30 s / 512 MiB. Gates, in
order:

1. **membership** — `requireMember(caller, orgId)` → `AUTH_DENIED / not_a_member`;
2. **rate tier** — `callable.write` (user + org bucket);
3. **entitlement** — active `intelligence.multimodal` → `ENTITLEMENT_DENIED /
   missing_intelligence_multimodal`;
4. **document checks** — exists (`DOCUMENT_INVALID / document_not_found`), same org
   (`AUTH_DENIED / org_mismatch`), `kind === "image"` (`DOCUMENT_INVALID / not_an_image`), metadata
   present (`DOCUMENT_INVALID / image_metadata_incomplete`), and `storagePath` under **this** org's
   images prefix (`AUTH_DENIED / org_mismatch`);
5. **inline cap** — object metadata read (`STORAGE_UNAVAILABLE / image_metadata_failed` on failure);
   unknown size is `DOCUMENT_INVALID / image_size_unknown`; above
   `VISION_INLINE_MAX_BYTES = 4 MiB` is `DOCUMENT_TOO_LARGE / image_too_large_for_inline`; then download.

Only then is the provider called:

- `AURELITH_VISION_MODEL_PROVIDER` (`vertex` | `disabled`, default `disabled`);
- `AURELITH_VISION_PROJECT` (falls back through `AURELITH_PROJECT_ID` → `GCLOUD_PROJECT` →
  `GOOGLE_CLOUD_PROJECT`), `AURELITH_VISION_LOCATION` (default `us-central1`),
  `AURELITH_VISION_MODEL_ID` (default `gemini-3.8-flash`);
- Vertex multimodal via `@google/genai` (`vertexai: true`, ADC), inline base64 image + prompt,
  `maxOutputTokens: 1024`, `temperature: 0.2`, `DEFAULT_VISION_PROMPT` when no prompt is supplied.

Failure mapping:

| Condition | Wire result |
|---|---|
| provider disabled (`ConfigurationError`) | `MODEL_UNAVAILABLE / vision_model_disabled`; the variable name stays in server-side diagnostics only |
| deadline `VISION_MODEL_TIMEOUT_MS = 20_000` exceeded | `INFERENCE_TIMEOUT / vision_model_timeout` (timer always cleared) |
| provider returns empty/whitespace text | `MODEL_UNAVAILABLE / empty_completion` |

There is **no canned or template description path** anywhere in the module. The response is
`{ text, modelId, provider, latencyMs }`.

---

## 7. `listModelProfiles` and the registry

`listModelProfiles({ orgId })` is membership-gated, rate-limited on `callable.read`, timeout 30 s /
256 MiB, and returns `{ profiles, fetchedAtMs }` in a stable order (provider, then id). It performs **no
provider call and no live availability probe** — it is a pure snapshot of `MODEL_PROFILES`.

| id | provider | modalities | contextLimitTokens | cost | available | reason |
|---|---|---|---|---|---|---|
| `gemini-3.8-flash` | `vertex` | text, image | 1 048 576 | standard | **true** | — (matches the `AURELITH_MODEL_ID` default) |
| `gemini-1.5-flash` | `vertex` | text, image | 1 048 576 | low | false | `model_retired` (also `deprecated: true`) |
| `gemini-3.5-flash-lite` | `firebase-ai-logic` | text, image | 1 048 576 | low | false | `provider_not_wired` |
| `gemini-nano` | `on-device` | text | `null` | low | false | `on_device_runtime_not_shipped` |

Invariants (pure, unit-tested):

- unique ids;
- **`available: true` only for a model whose provider is in `ROUTABLE_MODEL_PROVIDERS` (`["vertex"]`)
  and whose id is the routable default** — test name: `marks only routable providers/models as
  available`;
- no profile claims a modality its provider cannot carry (`PROVIDER_MODALITIES`);
- every unavailable entry has an `unavailableReason`; every available entry has none;
- deprecated models are never in the available set;
- provider ids and modalities are pinned.

**Authoritative for routing: the code registry + `functions/src/workflows/ai.ts`.** `createModelProvider`
supports exactly one provider (`vertex`, via `AURELITH_MODEL_ID`, default `gemini-3.8-flash`). The
`model_profiles` collection is *not* read by `listModelProfiles` or by routing; it stores per-org provider
configuration (`provider_<orgId>_<provider>` documents written by `configureModelProviders`) and is not
an availability source. Treat a `model_profiles` document as configuration evidence, never as proof a
model is routable.

---

## 8. Honest gaps (verbatim)

- No live Cloud Vision or Gemini call was made; adapters are exercised with injected fakes only.
- No frame extraction, scene detection, transcription or thumbnail generation for video: the document
  records `analysis.status:"unsupported"` explicitly.
- OCR language hints are not sent; Cloud Vision auto-detects and the detected codes are recorded. No
  per-language accuracy claim is made.
- Image probing is header-only: an image whose header disagrees with its bytes (magic vs declared type,
  implausible dimensions) is refused, not repaired.
- MP4/WebM duration can be absent from both the first and last 1 MiB; those documents keep
  `durationMs: null`.

Additional limits worth stating:

- No multimodal UI: upload goes through Storage rules; `describeImage` and `listModelProfiles` have no
  web surface.
- `listModelProfiles` does not probe availability, so `available: true` means "the configured routing
  path can reach it", not "the provider is up right now".
- No OCR language selection, no PDF rendering into images, no video transcription.
