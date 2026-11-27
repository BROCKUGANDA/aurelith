/**
 * Multimodal unit tests — header probes, OCR/description adapters, inline cap.
 * All provider clients are fakes; no network call is made.
 */

import { describe, expect, it } from "vitest";
import type { GenerateContentParameters, GenerateContentResponse } from "@google/genai";
import { AurelithError, ConfigurationError } from "../../src/lib/errors";
import {
  IMAGE_MAX_DIMENSION,
  probeImage,
  isSupportedImageContentType,
} from "../../src/multimodal/probe-image";
import { probeStoredVideoDuration, probeVideoDurationMs } from "../../src/multimodal/probe-video";
import {
  DEFAULT_VISION_PROMPT,
  DisabledVisionModelProvider,
  DisabledVisionProvider,
  GoogleVisionProvider,
  GoogleVisionPdfProvider,
  VertexVisionModelProvider,
  VISION_INLINE_MAX_BYTES,
  assertInlineImageSize,
  configuredVisionModelProviderId,
  configuredVisionProviderId,
  createVisionModelProvider,
  createVisionProvider,
  withTimeout,
  type GenAiVisionClient,
  type VisionClient,
} from "../../src/multimodal/vision";

async function captureError(fn: () => Promise<unknown>): Promise<unknown> {
  try {
    await fn();
  } catch (error) {
    return error;
  }
  throw new Error("expected the operation to fail");
}

function errorCode(error: unknown): string | undefined {
  return error instanceof AurelithError ? error.code : undefined;
}

interface AnnotateRequestView {
  readonly image?: { readonly content?: unknown };
  readonly features?: ReadonlyArray<{ readonly type?: unknown }>;
}

/** Structural read of the first annotate request (proto shapes are unknown here). */
function firstAnnotateRequest(value: unknown): AnnotateRequestView | undefined {
  if (typeof value !== "object" || value === null || !("requests" in value)) return undefined;
  const requests: unknown = value.requests;
  if (!Array.isArray(requests)) return undefined;
  const first: unknown = requests[0];
  if (typeof first !== "object" || first === null) return undefined;
  return first as AnnotateRequestView;
}

// ---------------------------------------------------------------------------
// Fixtures (headers only; no pixel data is decoded by the probe)
// ---------------------------------------------------------------------------

function png(width: number, height: number): Buffer {
  const buffer = Buffer.alloc(33);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buffer, 0);
  buffer.writeUInt32BE(13, 8);
  buffer.write("IHDR", 12, "ascii");
  buffer.writeUInt32BE(width, 16);
  buffer.writeUInt32BE(height, 20);
  return buffer;
}

function jpegWithApp0(width: number, height: number): Buffer {
  const buffer = Buffer.alloc(29);
  buffer[0] = 0xff;
  buffer[1] = 0xd8;
  // APP0 segment: marker at 2, length 16 (covers the length field + 14 payload bytes).
  buffer[2] = 0xff;
  buffer[3] = 0xe0;
  buffer.writeUInt16BE(16, 4);
  // SOF0 at offset 20.
  buffer[20] = 0xff;
  buffer[21] = 0xc0;
  buffer.writeUInt16BE(11, 22);
  buffer[24] = 8;
  buffer.writeUInt16BE(height, 25);
  buffer.writeUInt16BE(width, 27);
  return buffer;
}

function webpVp8x(width: number, height: number): Buffer {
  const buffer = Buffer.alloc(30);
  buffer.write("RIFF", 0, "ascii");
  buffer.writeUInt32LE(22, 4);
  buffer.write("WEBP", 8, "ascii");
  buffer.write("VP8X", 12, "ascii");
  buffer.writeUInt32LE(10, 16);
  buffer.writeUIntLE(width - 1, 24, 3);
  buffer.writeUIntLE(height - 1, 27, 3);
  return buffer;
}

function webpVp8l(width: number, height: number): Buffer {
  const buffer = Buffer.alloc(25);
  buffer.write("RIFF", 0, "ascii");
  buffer.writeUInt32LE(17, 4);
  buffer.write("WEBP", 8, "ascii");
  buffer.write("VP8L", 12, "ascii");
  buffer.writeUInt32LE(8, 16);
  buffer[20] = 0x2f;
  buffer.writeUInt32LE((width - 1) | ((height - 1) << 14), 21);
  return buffer;
}

function webpVp8(width: number, height: number): Buffer {
  const buffer = Buffer.alloc(30);
  buffer.write("RIFF", 0, "ascii");
  buffer.writeUInt32LE(22, 4);
  buffer.write("WEBP", 8, "ascii");
  buffer.write("VP8 ", 12, "ascii");
  buffer.writeUInt32LE(10, 16);
  buffer[23] = 0x9d;
  buffer[24] = 0x01;
  buffer[25] = 0x2a;
  buffer.writeUInt16LE(width, 26);
  buffer.writeUInt16LE(height, 28);
  return buffer;
}

function mp4WithMvhd(timescale: number, duration: number): Buffer {
  const buffer = Buffer.alloc(32);
  buffer.write("mvhd", 4, "ascii");
  buffer.writeUInt32BE(0, 8); // version + flags
  buffer.writeUInt32BE(0, 12); // creation time
  buffer.writeUInt32BE(0, 16); // modification time
  buffer.writeUInt32BE(timescale, 20);
  buffer.writeUInt32BE(duration, 24);
  return buffer;
}

function webmWithDuration(durationMs: number): Buffer {
  const buffer = Buffer.alloc(16);
  buffer[0] = 0x44;
  buffer[1] = 0x89;
  buffer[2] = 0x88;
  buffer.writeDoubleBE(durationMs, 3);
  return buffer;
}

// ---------------------------------------------------------------------------
// Image probe
// ---------------------------------------------------------------------------

describe("image probe", () => {
  it("reads dimensions from PNG, JPEG and all three WebP headers", () => {
    expect(probeImage(png(1920, 1080), "image/png")).toEqual({
      ok: true,
      contentType: "image/png",
      width: 1920,
      height: 1080,
    });
    expect(probeImage(jpegWithApp0(640, 480), "image/jpeg")).toEqual({
      ok: true,
      contentType: "image/jpeg",
      width: 640,
      height: 480,
    });
    expect(probeImage(webpVp8x(800, 600), "image/webp")).toEqual({
      ok: true,
      contentType: "image/webp",
      width: 800,
      height: 600,
    });
    expect(probeImage(webpVp8l(320, 200), "image/webp")).toEqual({
      ok: true,
      contentType: "image/webp",
      width: 320,
      height: 200,
    });
    expect(probeImage(webpVp8(1024, 768), "image/webp")).toEqual({
      ok: true,
      contentType: "image/webp",
      width: 1024,
      height: 768,
    });
  });

  it("returns typed failures instead of guessing", () => {
    expect(probeImage(png(10, 10), "image/gif")).toEqual({ ok: false, reason: "unsupported_type" });
    expect(probeImage(png(10, 10), "image/jpeg")).toEqual({ ok: false, reason: "corrupt_header" });
    expect(probeImage(png(10, 10).subarray(0, 16), "image/png")).toEqual({
      ok: false,
      reason: "truncated_header",
    });
    expect(probeImage(png(0, 10), "image/png")).toEqual({ ok: false, reason: "invalid_dimensions" });
    expect(probeImage(png(IMAGE_MAX_DIMENSION + 1, 10), "image/png")).toEqual({
      ok: false,
      reason: "invalid_dimensions",
    });
    expect(probeImage(Buffer.from("not an image at all"), "image/png")).toEqual({
      ok: false,
      reason: "corrupt_header",
    });
  });

  it("pins the supported content types", () => {
    expect(isSupportedImageContentType("image/png")).toBe(true);
    expect(isSupportedImageContentType("image/webp")).toBe(true);
    expect(isSupportedImageContentType("image/svg+xml")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Video probe
// ---------------------------------------------------------------------------

describe("video probe", () => {
  it("reads MP4 mvhd and WebM EBML durations", () => {
    expect(probeVideoDurationMs(mp4WithMvhd(1000, 3000), "video/mp4")).toBe(3000);
    expect(probeVideoDurationMs(webmWithDuration(2500), "video/webm")).toBe(2500);
  });

  it("never guesses for unknown types or unparseable headers", () => {
    expect(probeVideoDurationMs(mp4WithMvhd(1000, 3000), "video/quicktime")).toBeNull();
    expect(probeVideoDurationMs(Buffer.from("garbage"), "video/mp4")).toBeNull();
    expect(probeVideoDurationMs(Buffer.from("garbage"), "video/webm")).toBeNull();
  });

  it("falls back to the tail window when the header lacks the duration", async () => {
    const head = Buffer.alloc(64, 0);
    const tail = mp4WithMvhd(1000, 4000);
    const size = 2 * 1024 * 1024;
    const file = {
      download: async (options?: { start?: number; end?: number }): Promise<[Buffer]> => {
        if ((options?.start ?? 0) === 0) return [head];
        return [tail];
      },
    };
    await expect(probeStoredVideoDuration(file, size, "video/mp4")).resolves.toBe(4000);
    await expect(probeStoredVideoDuration({ download: async () => [head] }, 64, "video/mp4")).resolves.toBeNull();
  });
});

// ---------------------------------------------------------------------------
// OCR adapter
// ---------------------------------------------------------------------------

describe("OCR provider", () => {
  it("selects disabled by default and refuses with the env variable named", async () => {
    expect(configuredVisionProviderId({})).toBe("disabled");
    expect(createVisionProvider({}).id).toBe("disabled");
    const error = await captureError(() => new DisabledVisionProvider().extractText());
    expect(error).toBeInstanceOf(ConfigurationError);
    expect(error instanceof ConfigurationError ? error.variable : "").toBe("AURELITH_VISION_PROVIDER");
    expect(() => configuredVisionProviderId({ AURELITH_VISION_PROVIDER: "tesseract" })).toThrow(
      ConfigurationError,
    );
  });

  it("maps DOCUMENT_TEXT_DETECTION and returns text + detected languages", async () => {
    let captured: unknown;
    const buffer = png(120, 80);
    const client: VisionClient = {
      batchAnnotateImages: async (request) => {
        captured = request;
        return [
          {
            responses: [
              {
                fullTextAnnotation: {
                  text: "  INVOICE 42  ",
                  pages: [
                    { property: { detectedLanguages: [{ languageCode: "en" }, { languageCode: "en" }] } },
                    { property: { detectedLanguages: [{ languageCode: "ar" }] } },
                  ],
                },
              },
            ],
          },
          undefined,
          undefined,
        ];
      },
    };
    const provider = new GoogleVisionProvider({ projectId: "aurelith-test", createClient: () => client });
    const result = await provider.extractText({ buffer, contentType: "image/png" });
    expect(result).toEqual({ text: "INVOICE 42", languageCodes: ["en", "ar"] });

    const request = firstAnnotateRequest(captured);
    expect(request?.features?.[0]?.type).toBe("DOCUMENT_TEXT_DETECTION");
    expect(request?.image?.content).toEqual(buffer);
  });

  it("extracts page-scoped scanned PDF text in batches of at most five pages", async () => {
    const batches: number[] = [];
    const client = {
      batchAnnotateFiles: async (request: { requests: Array<{ pages?: number[] }> }) => {
        const pages = request.requests[0]?.pages ?? [];
        batches.push(pages.length);
        return [{ responses: [{ totalPages: 6, responses: pages.map((page) => ({
          fullTextAnnotation: { text: `Scanned page ${page}`, pages: [{ property: { detectedLanguages: [{ languageCode: "en" }] } }] },
        })) }] }, undefined, undefined];
      },
    };
    const provider = new GoogleVisionPdfProvider({ createClient: () => client as never });
    const result = await provider.extractPages(Buffer.from("%PDF-1.7 fixture"), 6);
    expect(result.pages).toEqual([
      { page: 1, text: "Scanned page 1" }, { page: 2, text: "Scanned page 2" },
      { page: 3, text: "Scanned page 3" }, { page: 4, text: "Scanned page 4" },
      { page: 5, text: "Scanned page 5" }, { page: 6, text: "Scanned page 6" },
    ]);
    expect(batches).toEqual([5, 1]);
  });

  it("treats an upstream annotation error as MODEL_UNAVAILABLE", async () => {
    const client: VisionClient = {
      batchAnnotateImages: async () => [{ responses: [{ error: { code: 3, message: "bad image" } }] }, undefined, undefined],
    };
    const provider = new GoogleVisionProvider({ createClient: () => client });
    const error = await captureError(() =>
      provider.extractText({ buffer: png(1, 1), contentType: "image/png" }),
    );
    expect(errorCode(error)).toBe("MODEL_UNAVAILABLE");
  });
});

// ---------------------------------------------------------------------------
// Description provider
// ---------------------------------------------------------------------------

describe("vision model provider", () => {
  it("is disabled by default and names its variable", async () => {
    expect(configuredVisionModelProviderId({})).toBe("disabled");
    expect(createVisionModelProvider({}).id).toBe("disabled");
    const error = await captureError(() => new DisabledVisionModelProvider().describe());
    expect(error).toBeInstanceOf(ConfigurationError);
    expect(error instanceof ConfigurationError ? error.variable : "").toBe(
      "AURELITH_VISION_MODEL_PROVIDER",
    );
  });

  it("requires a project for vertex", () => {
    expect(() => createVisionModelProvider({ AURELITH_VISION_MODEL_PROVIDER: "vertex" })).toThrow(
      /AURELITH_VISION_PROJECT/,
    );
    const provider = createVisionModelProvider({
      AURELITH_VISION_MODEL_PROVIDER: "vertex",
      AURELITH_VISION_PROJECT: "aurelith-test",
    });
    expect(provider.id).toBe("vertex");
    expect(provider.configured).toBe(true);
  });

  it("sends inline base64 image data with the prompt", async () => {
    let captured: GenerateContentParameters | undefined;
    const buffer = png(64, 64);
    const client: GenAiVisionClient = {
      models: {
        generateContent: async (params) => {
          captured = params;
          return { text: " A red mug on a desk. " } as unknown as GenerateContentResponse;
        },
      },
    };
    const provider = new VertexVisionModelProvider({
      projectId: "aurelith-test",
      location: "us-central1",
      modelId: "gemini-2.5-flash",
      createClient: () => client,
    });
    const result = await provider.describe({
      buffer,
      contentType: "image/png",
      prompt: "Describe the receipt.",
    });
    expect(result).toEqual({ text: "A red mug on a desk.", modelId: "gemini-2.5-flash", provider: "vertex" });
    const serialized = JSON.stringify(captured);
    expect(captured?.model).toBe("gemini-2.5-flash");
    expect(serialized).toContain('"mimeType":"image/png"');
    expect(serialized).toContain(buffer.toString("base64"));
    expect(serialized).toContain("Describe the receipt.");
  });

  it("uses the documented default prompt and rejects empty completions", async () => {
    let captured: GenerateContentParameters | undefined;
    const client: GenAiVisionClient = {
      models: {
        generateContent: async (params) => {
          captured = params;
          return { text: "" } as unknown as GenerateContentResponse;
        },
      },
    };
    const provider = new VertexVisionModelProvider({
      projectId: "p",
      location: "us-central1",
      modelId: "gemini-2.5-flash",
      createClient: () => client,
    });
    const error = await captureError(() =>
      provider.describe({ buffer: png(1, 1), contentType: "image/png" }),
    );
    expect(errorCode(error)).toBe("MODEL_UNAVAILABLE");
    expect(JSON.stringify(captured)).toContain(DEFAULT_VISION_PROMPT);
  });

  it("enforces the 20 s-style deadline without leaving a timer", async () => {
    await expect(withTimeout(Promise.resolve("ok"), 1_000)).resolves.toBe("ok");
    const error = await captureError(() => withTimeout(new Promise<string>(() => undefined), 5));
    expect(errorCode(error)).toBe("INFERENCE_TIMEOUT");
  });
});

describe("inline cap", () => {
  it("accepts exactly 4 MiB and refuses one byte more", () => {
    expect(() => assertInlineImageSize(1)).not.toThrow();
    expect(() => assertInlineImageSize(VISION_INLINE_MAX_BYTES)).not.toThrow();
    let caught: unknown;
    try {
      assertInlineImageSize(VISION_INLINE_MAX_BYTES + 1);
    } catch (error) {
      caught = error;
    }
    expect(errorCode(caught)).toBe("DOCUMENT_TOO_LARGE");
    caught = undefined;
    try {
      assertInlineImageSize(0);
    } catch (error) {
      caught = error;
    }
    expect(errorCode(caught)).toBe("DOCUMENT_INVALID");
  });
});
