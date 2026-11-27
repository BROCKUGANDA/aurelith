/**
 * Voice provider boundary (STT + TTS).
 *
 * Two implementations per direction, and no third:
 *   - `google_speech`: Cloud Speech-to-Text **v2** (`SpeechClient`) and
 *     Cloud Text-to-Speech **v1** (`TextToSpeechClient`), authenticated with
 *     Application Default Credentials (the Cloud Functions service account).
 *     Clients are constructed lazily on first use and cached per provider
 *     instance; project/location come from the environment.
 *   - `disabled`: present so "voice is off" is a configuration, not a crash and
 *     not a fake transcript. Every method throws `ConfigurationError` naming the
 *     env variable the operator must set.
 *
 * There is no API key anywhere in this file and no mock/echo fallback: a
 * provider that is not configured must be visible to the caller.
 */

import { v2 as SpeechV2, type protos as speechProtos } from "@google-cloud/speech";
import {
  TextToSpeechClient,
  type protos as ttsProtos,
} from "@google-cloud/text-to-speech";
import { AurelithError, ConfigurationError } from "../lib/errors";
import {
  VOICE_FORMATS,
  VOICE_LANGUAGE_CODES,
  assertLanguageAllowed,
  assertTtsText,
  type SttProvider,
  type SynthesizeRequest,
  type SynthesisResult,
  type TranscribeRequest,
  type TranscriptSegment,
  type TranscriptionResult,
  type TtsProvider,
  type VoiceOption,
} from "./types";

export type { SttProvider, TtsProvider } from "./types";

export const STT_PROVIDER_ENV = "AURELITH_STT_PROVIDER";
export const TTS_PROVIDER_ENV = "AURELITH_TTS_PROVIDER";
export const SPEECH_PROJECT_ENV = "AURELITH_SPEECH_PROJECT";
export const SPEECH_LOCATION_ENV = "AURELITH_SPEECH_LOCATION";
export const SPEECH_MODEL_ENV = "AURELITH_SPEECH_MODEL";
export const SPEECH_DEFAULT_MODEL = "long";
export const SPEECH_DEFAULT_LOCATION = "global";

/** Words closer than this start a new transcript segment. */
export const SEGMENT_GAP_MS = 700;

type SpeechRecognizeRequest = speechProtos.google.cloud.speech.v2.IRecognizeRequest;
type SpeechRecognizeResponse = speechProtos.google.cloud.speech.v2.IRecognizeResponse;
type SpeechWordInfo = speechProtos.google.cloud.speech.v2.IWordInfo;
type TtsListVoicesRequest = ttsProtos.google.cloud.texttospeech.v1.IListVoicesRequest;
type TtsListVoicesResponse = ttsProtos.google.cloud.texttospeech.v1.IListVoicesResponse;
type TtsSynthesizeRequest = ttsProtos.google.cloud.texttospeech.v1.ISynthesizeSpeechRequest;
type TtsSynthesizeResponse = ttsProtos.google.cloud.texttospeech.v1.ISynthesizeSpeechResponse;
type TtsVoice = ttsProtos.google.cloud.texttospeech.v1.IVoice;

/**
 * The exact slice of `SpeechClient` this module uses. Typing the seam (instead
 * of the whole client) keeps the real SDK assignable and lets tests inject a
 * fake without a cast.
 */
export interface SttClient {
  recognize(
    request: SpeechRecognizeRequest,
  ): Promise<[SpeechRecognizeResponse, SpeechRecognizeRequest | undefined, unknown]>;
}

/** The exact slice of `TextToSpeechClient` this module uses. */
export interface TtsClient {
  listVoices(
    request: TtsListVoicesRequest,
  ): Promise<[TtsListVoicesResponse, TtsListVoicesRequest | undefined, unknown]>;
  synthesizeSpeech(
    request: TtsSynthesizeRequest,
  ): Promise<[TtsSynthesizeResponse, TtsSynthesizeRequest | undefined, unknown]>;
}

/** Provider selection reads only these variables. */
export interface VoiceProviderEnv {
  readonly AURELITH_STT_PROVIDER?: string;
  readonly AURELITH_TTS_PROVIDER?: string;
  readonly AURELITH_SPEECH_PROJECT?: string;
  readonly AURELITH_SPEECH_LOCATION?: string;
  readonly AURELITH_SPEECH_MODEL?: string;
  readonly AURELITH_PROJECT_ID?: string;
  readonly GCLOUD_PROJECT?: string;
  readonly GOOGLE_CLOUD_PROJECT?: string;
}

export type VoiceProviderId = "google_speech" | "disabled";

/** Protobuf `Duration` shape, narrowed to what we read. */
export interface DurationLike {
  readonly seconds?: number | string | { toNumber?(): number } | null;
  readonly nanos?: number | null;
}

function normaliseProviderId(
  variable: string,
  raw: string | undefined,
): VoiceProviderId {
  const configured = (raw ?? "").trim().toLowerCase();
  if (configured === "" || configured === "disabled") return "disabled";
  if (configured === "google_speech") return "google_speech";
  throw new ConfigurationError(
    variable,
    `unknown provider "${configured}" (expected "google_speech" or "disabled")`,
  );
}

export function configuredSttProviderId(
  env: VoiceProviderEnv = process.env as VoiceProviderEnv,
): VoiceProviderId {
  return normaliseProviderId(STT_PROVIDER_ENV, env.AURELITH_STT_PROVIDER);
}

export function configuredTtsProviderId(
  env: VoiceProviderEnv = process.env as VoiceProviderEnv,
): VoiceProviderId {
  return normaliseProviderId(TTS_PROVIDER_ENV, env.AURELITH_TTS_PROVIDER);
}

/** Converts a protobuf Duration (or a plain `{seconds,nanos}`) to millis. */
export function durationToMs(value: DurationLike | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  const rawSeconds: unknown = value.seconds;
  let seconds = 0;
  if (typeof rawSeconds === "number") {
    seconds = rawSeconds;
  } else if (typeof rawSeconds === "string") {
    seconds = Number(rawSeconds);
  } else if (typeof rawSeconds === "object" && rawSeconds !== null && "toNumber" in rawSeconds) {
    const toNumber: unknown = rawSeconds.toNumber;
    if (typeof toNumber === "function") {
      seconds = Number((toNumber as () => number).call(rawSeconds));
    }
  }
  const nanos = typeof value.nanos === "number" && Number.isFinite(value.nanos) ? value.nanos : 0;
  const total = seconds * 1000 + nanos / 1_000_000;
  return Number.isFinite(total) ? Math.round(total) : null;
}

interface PendingSegment {
  startMs: number;
  endMs: number;
  words: string[];
  speaker?: string;
}

/**
 * Groups word timings into segments. A segment breaks on a speaker change or a
 * silence gap; nothing is invented for words that carry no timing.
 */
export function segmentsFromWords(words: readonly SpeechWordInfo[]): TranscriptSegment[] {
  const segments: TranscriptSegment[] = [];
  let current: PendingSegment | null = null;

  const flush = (): void => {
    const segment = current;
    if (segment === null) return;
    const text = segment.words.join(" ").trim();
    if (text !== "") {
      segments.push({
        startMs: segment.startMs,
        endMs: segment.endMs,
        text,
        ...(segment.speaker === undefined ? {} : { speaker: segment.speaker }),
      });
    }
    current = null;
  };

  for (const word of words) {
    const text = typeof word.word === "string" ? word.word.trim() : "";
    if (text === "") continue;
    const previousEnd: number = current === null ? 0 : current.endMs;
    const startMs: number = durationToMs(word.startOffset) ?? previousEnd;
    const endMs: number = Math.max(startMs, durationToMs(word.endOffset) ?? startMs);
    const speaker =
      typeof word.speakerLabel === "string" && word.speakerLabel !== ""
        ? word.speakerLabel
        : undefined;

    const speakerChanged =
      speaker !== undefined &&
      current !== null &&
      current.speaker !== undefined &&
      speaker !== current.speaker;
    const gap = current !== null && startMs - current.endMs > SEGMENT_GAP_MS;

    if (current === null || speakerChanged || gap) {
      flush();
      current = {
        startMs,
        endMs,
        words: [text],
        ...(speaker === undefined ? {} : { speaker }),
      };
    } else {
      current.words.push(text);
      current.endMs = Math.max(current.endMs, endMs);
    }
  }
  flush();
  return segments;
}

/** Maps a Cloud Speech v2 `RecognizeResponse` to the voice contract. */
export function mapSpeechResponse(
  response: SpeechRecognizeResponse,
  languageCode: string,
): TranscriptionResult {
  const texts: string[] = [];
  const segments: TranscriptSegment[] = [];
  let confidence: number | undefined;

  for (const result of response.results ?? []) {
    const alternative = result.alternatives?.[0];
    if (alternative === undefined) continue;
    const transcript =
      typeof alternative.transcript === "string" ? alternative.transcript.trim() : "";
    if (transcript !== "") texts.push(transcript);
    if (
      confidence === undefined &&
      typeof alternative.confidence === "number" &&
      alternative.confidence > 0
    ) {
      confidence = alternative.confidence;
    }
    segments.push(...segmentsFromWords(alternative.words ?? []));
  }

  return {
    text: texts.join(" ").trim(),
    segments,
    languageCode,
    ...(confidence === undefined ? {} : { confidence }),
  };
}

const SSML_GENDERS: Readonly<Record<string, string>> = {
  "1": "male",
  "2": "female",
  "3": "neutral",
  MALE: "male",
  FEMALE: "female",
  NEUTRAL: "neutral",
};

export function ssmlGenderName(value: unknown): string | undefined {
  if (typeof value === "number") return SSML_GENDERS[String(value)];
  if (typeof value === "string") return SSML_GENDERS[value];
  return undefined;
}

/** Only voices that speak one of the allowlisted languages are advertised. */
export function mapVoices(voices: readonly TtsVoice[]): VoiceOption[] {
  const allowed = new Set<string>(VOICE_LANGUAGE_CODES);
  const options: VoiceOption[] = [];
  for (const voice of voices) {
    const name = typeof voice.name === "string" ? voice.name : "";
    if (name === "") continue;
    const languageCodes = (voice.languageCodes ?? []).filter(
      (code): code is string => typeof code === "string" && allowed.has(code),
    );
    if (languageCodes.length === 0) continue;
    const gender = ssmlGenderName(voice.ssmlGender);
    options.push({
      voiceId: name,
      name,
      languageCodes,
      ...(gender === undefined ? {} : { gender }),
    });
  }
  return options;
}

export function ttsEncodingFor(format: SynthesizeRequest["format"]): "MP3" | "LINEAR16" | "OGG_OPUS" {
  switch (format) {
    case "mp3":
      return "MP3";
    case "wav":
      return "LINEAR16";
    case "ogg":
      return "OGG_OPUS";
  }
}

function toAudioBuffer(value: Uint8Array | string | null | undefined): Buffer | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "string") return Buffer.from(value, "base64");
  if (Buffer.isBuffer(value)) return value;
  return Buffer.from(value);
}

export class DisabledSttProvider implements SttProvider {
  readonly id = "disabled" as const;
  readonly configured = false;

  async transcribe(): Promise<TranscriptionResult> {
    throw new ConfigurationError(
      STT_PROVIDER_ENV,
      "speech-to-text is disabled for this deployment",
    );
  }
}

export class DisabledTtsProvider implements TtsProvider {
  readonly id = "disabled" as const;
  readonly configured = false;

  async listVoices(): Promise<readonly VoiceOption[]> {
    throw new ConfigurationError(
      TTS_PROVIDER_ENV,
      "text-to-speech is disabled for this deployment",
    );
  }

  async synthesize(): Promise<SynthesisResult> {
    throw new ConfigurationError(
      TTS_PROVIDER_ENV,
      "text-to-speech is disabled for this deployment",
    );
  }
}

export interface GoogleSttOptions {
  readonly projectId: string;
  readonly location: string;
  readonly model?: string;
  /** Injection seam for tests; defaults to the real ADC client. */
  readonly createClient?: () => SttClient;
}

export class GoogleSttProvider implements SttProvider {
  readonly id = "google_speech" as const;
  readonly configured = true;
  readonly #projectId: string;
  readonly #location: string;
  readonly #model: string;
  readonly #createClient: () => SttClient;
  #client: SttClient | undefined;

  constructor(options: GoogleSttOptions) {
    this.#projectId = options.projectId;
    this.#location = options.location;
    this.#model = options.model ?? SPEECH_DEFAULT_MODEL;
    this.#createClient =
      options.createClient ??
      ((): SttClient => {
        const endpoint =
          this.#location === SPEECH_DEFAULT_LOCATION
            ? undefined
            : `${this.#location}-speech.googleapis.com`;
        return new SpeechV2.SpeechClient(endpoint === undefined ? {} : { apiEndpoint: endpoint });
      });
  }

  #clientOrThrow(): SttClient {
    this.#client ??= this.#createClient();
    return this.#client;
  }

  async transcribe(request: TranscribeRequest): Promise<TranscriptionResult> {
    assertLanguageAllowed(request.languageCode);
    const [response] = await this.#clientOrThrow().recognize({
      recognizer: `projects/${this.#projectId}/locations/${this.#location}/recognizers/_`,
      config: {
        autoDecodingConfig: {},
        model: this.#model,
        languageCodes: [request.languageCode],
        features: {
          enableWordTimeOffsets: true,
          enableAutomaticPunctuation: true,
          ...(request.diarization ? { diarizationConfig: {} } : {}),
        },
      },
      uri: request.gsUri,
    });
    return mapSpeechResponse(response, request.languageCode);
  }
}

export interface GoogleTtsOptions {
  /** Injection seam for tests; defaults to the real ADC client. */
  readonly createClient?: () => TtsClient;
}

export class GoogleTtsProvider implements TtsProvider {
  readonly id = "google_speech" as const;
  readonly configured = true;
  readonly #createClient: () => TtsClient;
  #client: TtsClient | undefined;

  constructor(options: GoogleTtsOptions = {}) {
    this.#createClient = options.createClient ?? ((): TtsClient => new TextToSpeechClient());
  }

  #clientOrThrow(): TtsClient {
    this.#client ??= this.#createClient();
    return this.#client;
  }

  async listVoices(_nowMs: number): Promise<readonly VoiceOption[]> {
    const [response] = await this.#clientOrThrow().listVoices({});
    return mapVoices(response.voices ?? []);
  }

  async synthesize(request: SynthesizeRequest, _nowMs: number): Promise<SynthesisResult> {
    assertLanguageAllowed(request.languageCode);
    assertTtsText(request.text);
    const format = VOICE_FORMATS[request.format];
    const [response] = await this.#clientOrThrow().synthesizeSpeech({
      input: { text: request.text },
      voice: { languageCode: request.languageCode, name: request.voiceId },
      audioConfig: { audioEncoding: ttsEncodingFor(request.format) },
    });
    const audio = toAudioBuffer(response.audioContent);
    if (audio === null || audio.length === 0) {
      // A zero-byte synthesis is a provider failure, never a silent success.
      throw new AurelithError("MODEL_UNAVAILABLE", "The speech provider returned no audio.", {
        reason: "tts_empty_audio",
        diagnostics: { voiceId: request.voiceId, format: request.format },
      });
    }
    return { audio, contentType: format.contentType, voiceId: request.voiceId };
  }
}

function resolveProjectId(env: VoiceProviderEnv): string {
  const projectId =
    env.AURELITH_SPEECH_PROJECT ??
    env.AURELITH_PROJECT_ID ??
    env.GCLOUD_PROJECT ??
    env.GOOGLE_CLOUD_PROJECT;
  if (projectId === undefined || projectId.trim() === "") {
    throw new ConfigurationError(
      SPEECH_PROJECT_ENV,
      "required by the google_speech speech-to-text provider",
    );
  }
  return projectId.trim();
}

/** Selection is explicit: unset/unknown never becomes an implicit network call. */
export function createSttProvider(
  env: VoiceProviderEnv = process.env as VoiceProviderEnv,
): SttProvider {
  if (configuredSttProviderId(env) === "disabled") return new DisabledSttProvider();
  return new GoogleSttProvider({
    projectId: resolveProjectId(env),
    location: (env.AURELITH_SPEECH_LOCATION ?? SPEECH_DEFAULT_LOCATION).trim(),
    model: (env.AURELITH_SPEECH_MODEL ?? SPEECH_DEFAULT_MODEL).trim(),
  });
}

export function createTtsProvider(
  env: VoiceProviderEnv = process.env as VoiceProviderEnv,
): TtsProvider {
  if (configuredTtsProviderId(env) === "disabled") return new DisabledTtsProvider();
  return new GoogleTtsProvider();
}

// ---------------------------------------------------------------------------
// Process-wide registry. Callables resolve through here so tests can inject
// fakes without touching production selection logic.
// ---------------------------------------------------------------------------

let sttOverride: SttProvider | undefined;
let ttsOverride: TtsProvider | undefined;
let cachedStt: SttProvider | undefined;
let cachedTts: TtsProvider | undefined;

export function getSttProvider(): SttProvider {
  if (sttOverride !== undefined) return sttOverride;
  cachedStt ??= createSttProvider();
  return cachedStt;
}

export function getTtsProvider(): TtsProvider {
  if (ttsOverride !== undefined) return ttsOverride;
  cachedTts ??= createTtsProvider();
  return cachedTts;
}

export function setVoiceProvidersForTests(providers: {
  readonly stt?: SttProvider;
  readonly tts?: TtsProvider;
}): void {
  if (providers.stt !== undefined) sttOverride = providers.stt;
  if (providers.tts !== undefined) ttsOverride = providers.tts;
}

export function resetVoiceProvidersForTests(): void {
  sttOverride = undefined;
  ttsOverride = undefined;
  cachedStt = undefined;
  cachedTts = undefined;
}
