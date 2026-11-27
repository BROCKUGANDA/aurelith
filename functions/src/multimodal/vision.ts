/**
 * Vision provider boundary.
 *
 * Two independent adapters, each with a real `disabled` implementation:
 *   - `VisionProvider` (OCR) — Cloud Vision `DOCUMENT_TEXT_DETECTION` through
 *     `@google-cloud/vision` v1 `ImageAnnotatorClient`, ADC, lazy + injectable.
 *   - `VisionModelProvider` (description) — Vertex AI multimodal through
 *     `@google/genai`, ADC, lazy + injectable, 20 s deadline.
 *
 * No API key exists anywhere. `disabled` throws `ConfigurationError` naming the
 * env variable; callers decide whether that is recorded (OCR, ingestion keeps
 * going) or surfaced as `MODEL_UNAVAILABLE` (description, the caller asked for
 * an answer that cannot be produced).
 */

import {
  ImageAnnotatorClient,
  type protos as visionProtos,
} from "@google-cloud/vision";
import {
  GoogleGenAI,
  type GenerateContentParameters,
  type GenerateContentResponse,
} from "@google/genai";
import { AurelithError, ConfigurationError } from "../lib/errors";

export const VISION_PROVIDER_ENV = "AURELITH_VISION_PROVIDER";
export const VISION_MODEL_PROVIDER_ENV = "AURELITH_VISION_MODEL_PROVIDER";
export const VISION_PROJECT_ENV = "AURELITH_VISION_PROJECT";
export const VISION_LOCATION_ENV = "AURELITH_VISION_LOCATION";
export const VISION_MODEL_ID_ENV = "AURELITH_VISION_MODEL_ID";
export const VISION_DEFAULT_LOCATION = "us-central1";
export const VISION_DEFAULT_MODEL_ID = "gemini-3.8-flash";
export const VISION_MODEL_TIMEOUT_MS = 20_000;
/** Inline (base64-in-request) image cap for `describeImage`. */
export const VISION_INLINE_MAX_BYTES = 4 * 1024 * 1024;
export const DEFAULT_VISION_PROMPT =
  "Describe this image factually for a business record. State what is visible, transcribe legible text verbatim, and do not speculate about anything you cannot see.";

// ---------------------------------------------------------------------------
// OCR (Cloud Vision)
// ---------------------------------------------------------------------------

export interface OcrExtraction {
  readonly text: string;
  readonly languageCodes: readonly string[];
}

export interface VisionProvider {
  readonly id: "google_vision" | "disabled";
  readonly configured: boolean;
  extractText(params: { readonly buffer: Buffer; readonly contentType: string }): Promise<OcrExtraction>;
}

export interface VisionClient {
  batchAnnotateImages(
    request: visionProtos.google.cloud.vision.v1.IBatchAnnotateImagesRequest,
  ): Promise<
    [
      visionProtos.google.cloud.vision.v1.IBatchAnnotateImagesResponse,
      visionProtos.google.cloud.vision.v1.IBatchAnnotateImagesRequest | undefined,
      unknown,
    ]
  >;
}

export class DisabledVisionProvider implements VisionProvider {
  readonly id = "disabled" as const;
  readonly configured = false;

  async extractText(): Promise<OcrExtraction> {
    throw new ConfigurationError(
      VISION_PROVIDER_ENV,
      "image OCR is disabled for this deployment",
    );
  }
}

export interface GoogleVisionOptions {
  /** Optional: ADC infers the project when omitted. */
  readonly projectId?: string;
  readonly createClient?: () => VisionClient;
}

function collectLanguages(
  annotation: visionProtos.google.cloud.vision.v1.IAnnotateImageResponse,
): readonly string[] {
  const languages = new Set<string>();
  for (const page of annotation.fullTextAnnotation?.pages ?? []) {
    for (const language of page.property?.detectedLanguages ?? []) {
      if (typeof language.languageCode === "string" && language.languageCode !== "") {
        languages.add(language.languageCode);
      }
    }
  }
  return [...languages];
}

export class GoogleVisionProvider implements VisionProvider {
  readonly id = "google_vision" as const;
  readonly configured = true;
  readonly #projectId: string | undefined;
  readonly #createClient: () => VisionClient;
  #client: VisionClient | undefined;

  constructor(options: GoogleVisionOptions = {}) {
    this.#projectId = options.projectId;
    this.#createClient =
      options.createClient ??
      ((): VisionClient => new ImageAnnotatorClient(this.#projectId === undefined ? {} : { projectId: this.#projectId }));
  }

  #clientOrThrow(): VisionClient {
    this.#client ??= this.#createClient();
    return this.#client;
  }

  async extractText(params: { readonly buffer: Buffer; readonly contentType: string }): Promise<OcrExtraction> {
    const [response] = await this.#clientOrThrow().batchAnnotateImages({
      requests: [
        {
          image: { content: params.buffer },
          features: [{ type: "DOCUMENT_TEXT_DETECTION" }],
        },
      ],
    });
    const annotation = response.responses?.[0];
    if (annotation?.error !== undefined && annotation?.error !== null) {
      throw new AurelithError("MODEL_UNAVAILABLE", "The OCR provider returned an error.", {
        reason: "vision_ocr_failed",
        diagnostics: { upstreamCode: annotation.error.code ?? 0 },
      });
    }
    const text =
      annotation?.fullTextAnnotation?.text ??
      annotation?.textAnnotations?.[0]?.description ??
      "";
    return {
      text: text.trim(),
      languageCodes: annotation === undefined ? [] : collectLanguages(annotation),
    };
  }
}

export interface PdfVisionClient {
  batchAnnotateFiles(
    request: visionProtos.google.cloud.vision.v1.IBatchAnnotateFilesRequest,
  ): Promise<[
    visionProtos.google.cloud.vision.v1.IBatchAnnotateFilesResponse,
    visionProtos.google.cloud.vision.v1.IBatchAnnotateFilesRequest | undefined,
    unknown,
  ]>;
}

export interface PdfOcrPage {
  readonly page: number;
  readonly text: string;
}

/** Cloud Vision file OCR; inline content is supported in batches of five pages. */
export class GoogleVisionPdfProvider {
  readonly id = "google_vision" as const;
  readonly configured = true;
  readonly #createClient: () => PdfVisionClient;
  #client: PdfVisionClient | undefined;

  constructor(options: { readonly createClient?: () => PdfVisionClient } = {}) {
    this.#createClient = options.createClient ?? (() => new ImageAnnotatorClient());
  }

  async extractPages(buffer: Buffer, pageCount: number): Promise<{ readonly pages: readonly PdfOcrPage[] }> {
    if (!Number.isInteger(pageCount) || pageCount < 1) throw new AurelithError("DOCUMENT_INVALID", undefined, { reason: "pdf_page_count_invalid" });
    const client = this.#client ??= this.#createClient();
    const pages: PdfOcrPage[] = [];
    for (let start = 1; start <= pageCount; start += 5) {
      const requested = Array.from({ length: Math.min(5, pageCount - start + 1) }, (_, index) => start + index);
      const [response] = await client.batchAnnotateFiles({ requests: [{
        inputConfig: { content: buffer, mimeType: "application/pdf" },
        features: [{ type: "DOCUMENT_TEXT_DETECTION" }],
        pages: requested,
      }] });
      const file = response.responses?.[0];
      if (file?.error !== undefined && file.error !== null) {
        throw new AurelithError("MODEL_UNAVAILABLE", undefined, { reason: "vision_pdf_ocr_failed" });
      }
      requested.forEach((page, index) => {
        const text = file?.responses?.[index]?.fullTextAnnotation?.text?.trim() ?? "";
        if (text !== "") pages.push({ page, text });
      });
    }
    return { pages };
  }
}

// ---------------------------------------------------------------------------
// Description (Vertex multimodal)
// ---------------------------------------------------------------------------

export interface VisionDescription {
  readonly text: string;
  readonly modelId: string;
  readonly provider: "vertex" | "disabled";
}

export interface VisionModelProvider {
  readonly id: "vertex" | "disabled";
  readonly configured: boolean;
  describe(params: {
    readonly buffer: Buffer;
    readonly contentType: string;
    readonly prompt?: string;
  }): Promise<VisionDescription>;
}

/** The slice of `GoogleGenAI` this module uses (keeps the fake cast-free). */
export interface GenAiVisionClient {
  readonly models: {
    generateContent(params: GenerateContentParameters): Promise<GenerateContentResponse>;
  };
}

export class DisabledVisionModelProvider implements VisionModelProvider {
  readonly id = "disabled" as const;
  readonly configured = false;

  async describe(): Promise<VisionDescription> {
    throw new ConfigurationError(
      VISION_MODEL_PROVIDER_ENV,
      "image description is disabled for this deployment",
    );
  }
}

/** Rejects with INFERENCE_TIMEOUT once the deadline passes; never leaves a timer. */
export async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  const { promise: deadline, reject } = Promise.withResolvers<never>();
  const timer = setTimeout(() => {
    reject(
      new AurelithError("INFERENCE_TIMEOUT", undefined, {
        reason: "vision_model_timeout",
        diagnostics: { timeoutMs },
      }),
    );
  }, timeoutMs);
  try {
    return await Promise.race([promise, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

export interface VertexVisionOptions {
  readonly projectId: string;
  readonly location: string;
  readonly modelId: string;
  readonly timeoutMs?: number;
  readonly createClient?: () => GenAiVisionClient;
}

export class VertexVisionModelProvider implements VisionModelProvider {
  readonly id = "vertex" as const;
  readonly configured = true;
  readonly #projectId: string;
  readonly #location: string;
  readonly #modelId: string;
  readonly #timeoutMs: number;
  readonly #createClient: () => GenAiVisionClient;
  #client: GenAiVisionClient | undefined;

  constructor(options: VertexVisionOptions) {
    this.#projectId = options.projectId;
    this.#location = options.location;
    this.#modelId = options.modelId;
    this.#timeoutMs = Math.max(1, options.timeoutMs ?? VISION_MODEL_TIMEOUT_MS);
    this.#createClient =
      options.createClient ??
      ((): GenAiVisionClient =>
        new GoogleGenAI({
          vertexai: true,
          project: this.#projectId,
          location: this.#location,
        }));
  }

  #clientOrThrow(): GenAiVisionClient {
    this.#client ??= this.#createClient();
    return this.#client;
  }

  async describe(params: {
    readonly buffer: Buffer;
    readonly contentType: string;
    readonly prompt?: string;
  }): Promise<VisionDescription> {
    const prompt = params.prompt ?? DEFAULT_VISION_PROMPT;
    const response = await withTimeout(
      this.#clientOrThrow().models.generateContent({
        model: this.#modelId,
        contents: [
          {
            role: "user",
            parts: [
              {
                inlineData: {
                  mimeType: params.contentType,
                  data: params.buffer.toString("base64"),
                },
              },
              { text: prompt },
            ],
          },
        ],
        config: { maxOutputTokens: 1_024, temperature: 0.2 },
      }),
      this.#timeoutMs,
    );
    const text = typeof response.text === "string" ? response.text.trim() : "";
    if (text === "") {
      // An empty completion is a provider failure, never an empty description.
      throw new AurelithError("MODEL_UNAVAILABLE", undefined, { reason: "empty_completion" });
    }
    return { text, modelId: this.#modelId, provider: "vertex" };
  }
}

// ---------------------------------------------------------------------------
// Selection
// ---------------------------------------------------------------------------

export interface VisionEnv {
  readonly AURELITH_VISION_PROVIDER?: string;
  readonly AURELITH_VISION_MODEL_PROVIDER?: string;
  readonly AURELITH_VISION_PROJECT?: string;
  readonly AURELITH_VISION_LOCATION?: string;
  readonly AURELITH_VISION_MODEL_ID?: string;
  readonly AURELITH_PROJECT_ID?: string;
  readonly GCLOUD_PROJECT?: string;
  readonly GOOGLE_CLOUD_PROJECT?: string;
}

function normaliseChoice(variable: string, raw: string | undefined, enabled: string): "enabled" | "disabled" {
  const value = (raw ?? "").trim().toLowerCase();
  if (value === "" || value === "disabled") return "disabled";
  if (value === enabled) return "enabled";
  throw new ConfigurationError(
    variable,
    `unknown provider "${value}" (expected "${enabled}" or "disabled")`,
  );
}

export function configuredVisionProviderId(
  env: VisionEnv = process.env as VisionEnv,
): "google_vision" | "disabled" {
  return normaliseChoice(VISION_PROVIDER_ENV, env.AURELITH_VISION_PROVIDER, "google_vision") === "enabled"
    ? "google_vision"
    : "disabled";
}

export function configuredVisionModelProviderId(
  env: VisionEnv = process.env as VisionEnv,
): "vertex" | "disabled" {
  return normaliseChoice(VISION_MODEL_PROVIDER_ENV, env.AURELITH_VISION_MODEL_PROVIDER, "vertex") === "enabled"
    ? "vertex"
    : "disabled";
}

function resolveVisionProject(env: VisionEnv): string | undefined {
  const project =
    env.AURELITH_VISION_PROJECT ??
    env.AURELITH_PROJECT_ID ??
    env.GCLOUD_PROJECT ??
    env.GOOGLE_CLOUD_PROJECT;
  return project === undefined || project.trim() === "" ? undefined : project.trim();
}

export function createVisionProvider(env: VisionEnv = process.env as VisionEnv): VisionProvider {
  if (configuredVisionProviderId(env) === "disabled") return new DisabledVisionProvider();
  return new GoogleVisionProvider({ projectId: resolveVisionProject(env) });
}

export function createVisionModelProvider(
  env: VisionEnv = process.env as VisionEnv,
): VisionModelProvider {
  if (configuredVisionModelProviderId(env) === "disabled") return new DisabledVisionModelProvider();
  const projectId = resolveVisionProject(env);
  if (projectId === undefined) {
    throw new ConfigurationError(
      VISION_PROJECT_ENV,
      "required by the vertex vision model provider",
    );
  }
  return new VertexVisionModelProvider({
    projectId,
    location: (env.AURELITH_VISION_LOCATION ?? VISION_DEFAULT_LOCATION).trim(),
    modelId: (env.AURELITH_VISION_MODEL_ID ?? VISION_DEFAULT_MODEL_ID).trim(),
  });
}

/** Inline analysis is refused above the documented cap, never truncated. */
export function assertInlineImageSize(sizeBytes: number): void {
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) {
    throw new AurelithError("DOCUMENT_INVALID", "Image size is unknown.", {
      reason: "image_size_unknown",
    });
  }
  if (sizeBytes > VISION_INLINE_MAX_BYTES) {
    throw new AurelithError("DOCUMENT_TOO_LARGE", "Image is too large for inline analysis.", {
      reason: "image_too_large_for_inline",
      diagnostics: { sizeBytes, max: VISION_INLINE_MAX_BYTES },
    });
  }
}

// ---------------------------------------------------------------------------
// Process-wide registry (test injection seam, same pattern as voice)
// ---------------------------------------------------------------------------

let ocrOverride: VisionProvider | undefined;
let modelOverride: VisionModelProvider | undefined;
let cachedOcr: VisionProvider | undefined;
let cachedModel: VisionModelProvider | undefined;

export function getVisionProvider(): VisionProvider {
  if (ocrOverride !== undefined) return ocrOverride;
  cachedOcr ??= createVisionProvider();
  return cachedOcr;
}

export function getVisionModelProvider(): VisionModelProvider {
  if (modelOverride !== undefined) return modelOverride;
  cachedModel ??= createVisionModelProvider();
  return cachedModel;
}

export function setVisionProvidersForTests(providers: {
  readonly ocr?: VisionProvider;
  readonly model?: VisionModelProvider;
}): void {
  if (providers.ocr !== undefined) ocrOverride = providers.ocr;
  if (providers.model !== undefined) modelOverride = providers.model;
}

export function resetVisionProvidersForTests(): void {
  ocrOverride = undefined;
  modelOverride = undefined;
  cachedOcr = undefined;
  cachedModel = undefined;
}
