# AURELITH — Voice (module K)

**Status: implemented (server), no web UI.** Source of truth is `functions/src/voice/{types,probe,providers,callables}.ts`
and the sweep integration in `functions/src/privacy/purge.ts`. The browser has no capture, VAD or
playback surface yet.

Evidence: `functions/test/unit/voice.test.ts` (26) in the 569-test unit run and
`functions/test/integration/voice.integration.test.ts` (14), both `# exit: 0` in
`functions/test-results/{unit,integration}.log`. No live Google Speech call is made by any test; the
providers are injected or `disabled`.

---

## 1. Provider matrix

Two providers per direction, and only two. Selection is explicit; unset or unknown never becomes an
implicit network call.

| Direction | Provider id | SDK (functions/package.json) | Env | Auth | Defaults |
|---|---|---|---|---|---|
| STT | `google_speech` | `@google-cloud/speech ^8.2.1` — **v2** `SpeechClient` | `AURELITH_STT_PROVIDER=google_speech` | Application Default Credentials (the Functions service account); no API key is read anywhere | location `global`, model `long`, endpoint default for `global` else `{location}-speech.googleapis.com` |
| TTS | `google_speech` | `@google-cloud/text-to-speech ^7.2.0` — **v1** `TextToSpeechClient` | `AURELITH_TTS_PROVIDER=google_speech` | ADC | voices filtered to the allowlisted language set |
| STT | `disabled` | — | unset or `disabled` | — | every method throws `ConfigurationError(STT_PROVIDER_ENV, "speech-to-text is disabled for this deployment")` |
| TTS | `disabled` | — | unset or `disabled` | — | every method throws `ConfigurationError(TTS_PROVIDER_ENV, "text-to-speech is disabled for this deployment")` |

Any other value is refused at provider selection with `ConfigurationError` —
`unknown provider "<value>" (expected "google_speech" or "disabled")`. There is no mock/echo provider
and no fake transcript: "voice is off" is a configuration, not a silently empty result.

| Variable | Used by | Behaviour when absent |
|---|---|---|
| `AURELITH_STT_PROVIDER` | STT selection | `disabled` |
| `AURELITH_TTS_PROVIDER` | TTS selection | `disabled` |
| `AURELITH_SPEECH_PROJECT` | STT project id | falls back to `AURELITH_PROJECT_ID`, then `GCLOUD_PROJECT`, then `GOOGLE_CLOUD_PROJECT`; if all are empty, `ConfigurationError` naming `AURELITH_SPEECH_PROJECT` |
| `AURELITH_SPEECH_LOCATION` | STT location | `global` |
| `AURELITH_SPEECH_MODEL` | STT model | `long` |
| `AURELITH_VOICE_RETENTION_DAYS` | purge sweep | `30`, clamped 1–365 |

Asymmetry worth knowing: **STT resolves an explicit project id; TTS does not** — `GoogleTtsProvider`
constructs `TextToSpeechClient()` and therefore uses the ADC default project. A deployment that needs
TTS in a specific project must supply it through ADC/`GOOGLE_CLOUD_PROJECT`, not
`AURELITH_SPEECH_PROJECT`.

### 1.1 STT request shape

`recognize` is called with:

- `recognizer: projects/{projectId}/locations/{location}/recognizers/_`
- `config.autoDecodingConfig: {}` (container sniffing by the service)
- `config.model` from `AURELITH_SPEECH_MODEL` (default `long`)
- `config.languageCodes: [languageCode]` (one allowlisted code)
- `config.features.enableWordTimeOffsets: true`, `enableAutomaticPunctuation: true`
- `config.features.diarizationConfig: {}` only when `diarization: true`
- `uri: gs://{bucket}/{storagePath}`

Provider throw → `MODEL_UNAVAILABLE` with `stt_provider_failed` (TTS: `tts_provider_failed`); an empty
TTS audio response is `MODEL_UNAVAILABLE / tts_empty_audio` — never a silent success.

---

## 2. Consent

Consent is required before transcription or synthesis. It is stored per user, not per org:
`voice_consents/{uid}` (server-only — no Firestore rules block, so the global deny applies).

| Field | Type | Meaning |
|---|---|---|
| `uid` | string | == doc id |
| `orgId` | string | org in which consent was given; the caller must be a member |
| `granted` | bool | the decision |
| `policyVersion` | string | `VOICE_CONSENT_POLICY_VERSION = "2026-01"` |
| `grantedAtMs` | int? / null | `null` when revoked |
| `updatedAtMs` | int | |

`consentDecision(doc, policyVersion)` refuses with:

- `voice_consent_required` — no document, `granted !== true`, or a malformed document (missing
  `policyVersion` / non-boolean `granted` grants nothing);
- `voice_consent_policy_changed` — the stored `policyVersion` differs from `2026-01`, so consent must be
  re-taken after a policy change.

`setVoiceConsent` writes the document in one set (merge) and audits
`voice.consent.granted` / `voice.consent.revoked`; `assertNoTokenMaterial` runs first.

---

## 3. Callables

All go through `defineCallable` (App Check, strict Zod, correlation id). Every one requires a resolved
membership for `data.orgId` (`requireMember`; missing membership → `AUTH_DENIED / not_a_member`).

| Callable | Request (strict) | Gate | Rate tier | Timeout / memory | Response |
|---|---|---|---|---|---|
| `setVoiceConsent` | `{ orgId, granted }` | membership | none (single audited write) | 30 s / 256 MiB | `{ granted, policyVersion, grantedAtMs, updatedAtMs }` |
| `transcribeAudio` | `{ orgId, storagePath, languageCode, diarization? }` | membership, language, consent, path/tenant/size/type/duration | `callable.write` | 120 s / 1 GiB | `{ text, segments, languageCode, confidence?, audio { storagePath, contentType, sizeBytes, durationMs }, signedUrl, signedUrlUnavailableReason? }` |
| `synthesizeSpeech` | `{ orgId, text, voiceId, languageCode, format: "mp3"\|"wav"\|"ogg" }` | membership, `assertTtsText`, language, consent | `callable.write` | 60 s / 512 MiB | `{ voiceId, format, contentType, bytes, storagePath, audioBase64, inlineUnavailableReason?, signedUrl, signedUrlUnavailableReason? }` |
| `listVoices` | `{ orgId }` | membership | `callable.read` | 30 s / 256 MiB | `{ provider, configured, voices, fetchedAtMs }` |

`transcribeAudio` order is deliberate: consent is checked **before** any provider call, and the stored
object is validated (path → org → size → content type → probed duration) before the provider is called.

---

## 4. Limits (exact)

| Constant | Value | Enforced as |
|---|---|---|
| `VOICE_MAX_AUDIO_BYTES` | `25 * 1024 * 1024` | a size of zero or less, or greater than max → `DOCUMENT_TOO_LARGE / audio_too_large` (25 MiB exactly is accepted) |
| `VOICE_MAX_DURATION_MS` | `10 * 60 * 1000` | probed duration > 600 000 → `DOCUMENT_TOO_LARGE / audio_too_long` |
| `VOICE_MAX_TTS_CHARS` | `5_000` | `assertTtsText` → `DOCUMENT_TOO_LARGE / text_too_long` |
| `VOICE_SIGNED_URL_TTL_MS` | `15 * 60 * 1000` | signed read URL `expires = nowMs + ttlMs` |
| `VOICE_INLINE_AUDIO_MAX_BYTES` | `2 * 1024 * 1024` | larger audio returns `audioBase64: null` + `inlineUnavailableReason: "audio_too_large_for_inline"` |
| `VOICE_PROBE_WINDOW_BYTES` | `1 MiB` | head window; ogg/mp4 also get a 1 MiB tail window |

Language must be one of the 13 allowlisted BCP-47 codes (`VOICE_LANGUAGE_CODES`):
`en-US`, `en-GB`, `ar-AE`, `ar-SA`, `fr-FR`, `de-DE`, `es-ES`, `hi-IN`, `ur-PK`, `sw-KE`, `pt-BR`,
`ja-JP`, `zh-CN`. Anything else is `DOCUMENT_INVALID / language_not_allowed`.

Audio content types: `audio/wav`, `audio/x-wav`, `audio/mpeg`, `audio/ogg`, `audio/webm`, `audio/mp4`.
Anything else is `DOCUMENT_INVALID / unsupported_audio_type`.

Path gate (`VOICE_STORAGE_PATH_PATTERN` = `/^orgs\/([^/]+)\/voice\/([A-Za-z0-9][A-Za-z0-9._-]{0,199})$/`):

- `..` or `\` → `DOCUMENT_INVALID / voice_path_invalid` (refused, never normalised);
- a path outside `orgs/{orgId}/voice/{fileName}` → `voice_path_invalid`;
- a path under another tenant → `AUTH_DENIED / org_mismatch` (checked both by parsing and by the stored
  metadata).

---

## 5. Transcript segments

`segmentsFromWords` groups Google word timings (`enableWordTimeOffsets`). A new segment starts when:

- there is no current segment, **or**
- the speaker label changed (`speakerLabel` differs from the current segment's), **or**
- the silence gap is greater than `SEGMENT_GAP_MS = 700` ms (`startMs - current.endMs > 700`).

Words without timing do not invent one (missing offsets fall back to the previous end or zero); empty
word text is skipped; the segment text is the words joined by a single space. A word with no
`speakerLabel` inherits the segment's speaker (no label is invented).

---

## 6. TTS format mapping

`ttsEncodingFor(format)` is total on the three accepted formats:

| Requested format | Google `audioEncoding` | Stored content type | Extension |
|---|---|---|---|
| `mp3` | `MP3` | `audio/mpeg` | `.mp3` |
| `wav` | `LINEAR16` | `audio/wav` | `.wav` |
| `ogg` | `OGG_OPUS` | `audio/ogg` | `.ogg` |

TTS output path is `orgs/{orgId}/voice/tts-{uid}-{nowMs}.{extension}` with metadata
`createdBy`, `orgId`, `kind: "tts"`, `cacheControl: private, max-age=0`.

---

## 7. Signed URLs and inline audio

`signVoiceUrl` returns `{ url, reason? }`; it never throws. On failure (for example, no default
credentials in a local emulator) it returns `url: null` with the reason truncated to 200 characters.
The callables then:

- still succeed with the transcript / synthesized bytes;
- set `signedUrl: null` and `signedUrlUnavailableReason` (redacted via `redactForLog`);
- log `voice_signed_url_unavailable` at WARNING with `operation`, `storagePath` (a path, not content)
  and the redacted reason.

Synthesis additionally returns `audioBase64` only when the audio is `<= 2 MiB`; otherwise
`signedUrl` (if available) is the only delivery path.

---

## 8. Duration probing (no ffmpeg)

`probeDurationMs(buffer, contentType, totalBytes)` dispatches by content type. The callable reads a head
window of up to 1 MiB; for `audio/ogg` and `audio/mp4` that are larger than the window it also reads the
**last** 1 MiB. Anything unparseable returns `null`, and `enforceDuration` refuses with
`DOCUMENT_INVALID / duration_unprobeable` rather than guessing.

| Container | Rule | Known assumptions |
|---|---|---|
| WAV | parse RIFF chunks; `byteRate` is the third dword of the `fmt ` chunk body (`offset + 16`); duration = `dataSize / byteRate * 1000`, rounded; refuses if `byteRate` is 0/missing or the declared `dataSize` exceeds the bytes actually present | the `data` chunk must be within the probe window; a truncated head makes the header disagree and returns `null` |
| MP3 | skip an ID3v2 header, scan for a frame sync, accept only MPEG-1 Layer III with a valid bitrate/sample-rate index, then estimate `(totalBytes - offset) * 8 * 1000 / bitrateKbps` | **CBR estimate**; VBR without a Xing/VBRI parse is approximate or `null`; rates limited to 44.1/48/32 kHz |
| MP4 | find `mvhd`; version 0 reads timescale/duration at +16/+20, version 1 at +24/+28/+32; duration/timescale | requires `mvhd` inside the head window; fragments with no `mvhd` are unprobeable |
| WebM | find the EBML `Duration` element (`0x44 0x89`), accept a 4- or 8-byte float | assumes the default `TimecodeScale` (duration value is treated as milliseconds); a non-default scale is not read |
| Ogg | find the last `OggS` page (scanning back at most 32 pages) and read its granule position | assumes **48 kHz Opus**; a non-48 kHz stream is mis-scaled |

`enforceDuration` also caps at 10 minutes (`audio_too_long`) and refuses non-finite/zero values.

---

## 9. Retention sweep

Voice artefacts are purged by the daily `purgeExpiredData` job (`functions/src/privacy/purge.ts`). It
sweeps the flat prefix `orgs/{orgId}/voice/` with `maxResults = VOICE_PURGE_MAX_OBJECTS_PER_ORG = 500`
per org per tick, using `file.metadata.updated ?? file.metadata.timeCreated`.

| Symbol | Semantics |
|---|---|
| `isVoiceArtefactExpired(updatedAtMs, retentionDays, nowMs)` | true when `nowMs - updatedAtMs >= max(1, retentionDays) * 86 400 000` — **boundary inclusive** |
| `normaliseVoiceRetentionDays(value)` | clamps to `VOICE_RETENTION_DAYS_MIN = 1` … `VOICE_RETENTION_DAYS_MAX = 365`, default `VOICE_RETENTION_DAYS_DEFAULT = 30`, floor of the value |
| `voiceRetentionDaysFromEnv(env)` | reads `AURELITH_VOICE_RETENTION_DAYS`; unset/blank → 30; non-finite → 30; otherwise clamped |
| `selectExpiredVoiceObjects(objects, retentionDays, nowMs)` | pure filter over `{ path, updatedAtMs }` |

A delete failure is logged (`voice_artefact_delete_failed`) and counted nowhere (the object is retried
on the next tick). The summary field is `voiceObjectsDeleted`. Objects with an unparseable
`updated`/`timeCreated` are skipped, not deleted.

---

## 10. Storage prefix

`orgs/{orgId}/voice/{fileName}` — flat (exactly one file-name segment), implemented in `storage.rules`:

| Rule | Value |
|---|---|
| Client read | any active member |
| Client write | contributor tier (`org.owner`, `org.admin`, `org.member`, `project.editor`) |
| Size | **inclusive** `<= 25 MiB` (`atMost`), unlike every other prefix which uses `<` |
| Content type | exact audio matches: `audio/mpeg`, `audio/wav`, `audio/x-wav`, `audio/ogg`, `audio/webm`, `audio/mp4` |
| Client delete | not allowed; the server sweep owns deletion |

The callable's path gate mirrors the rule, so a client cannot use a nested path the rules would refuse.

---

## 11. Honest gaps

1. **No web UI.** No microphone capture, VAD, waveform, read-aloud control or consent screen; the
   callables are server-only.
2. **No live provider verification.** Tests inject fakes; no test has called Google Speech/TTS, and
   `disabled` is the default in `.env.example`.
3. **TTS project asymmetry** (§1): `AURELITH_SPEECH_PROJECT` is honoured by STT only.
4. **Probe assumptions** (§8): Ogg assumes 48 kHz, WebM assumes the default TimecodeScale, MP3 is a CBR
   estimate; VBR MP3 and fragmented MP4 can be `duration_unprobeable`.
5. **Diarization is passed through, not verified.** The request sets `diarizationConfig: {}`; the
   quality/number of speakers is the provider's behaviour and is not asserted.
6. **Sweep bounds.** 500 objects per org per tick; a larger backlog takes multiple days to drain, and
   there is no saturation alert for voice specifically.
7. **No consent revocation cascade.** Revoking consent blocks new calls; existing artefacts remain until
   retention deletes them.
8. **`voice_consents` has no Firestore rules block** — it is server-only by global deny, which means a
   client read fails with `PERMISSION_DENIED` rather than a typed error, by design.
