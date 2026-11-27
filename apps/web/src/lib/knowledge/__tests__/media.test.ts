import { describe, expect, it } from "vitest";
import { extractFramesForKnowledge, ingestAudioKnowledgeFile } from "@/lib/knowledge/media";
import { citationLinks } from "@/lib/knowledge/retrieve";

describe("media UI callers", () => {
  it("preserves timestamp citations in document deep links", () => {
    expect(citationLinks({ results: [{
      chunkId: "video:v1:0", documentId: "video", text: "[0:04] chart", score: 1,
      charStart: 0, charEnd: 12, timestampMs: 4000,
    }] })[0]).toMatchObject({ timestampMs: 4000, href: "/app/documents/video?t=4000#chunk-video:v1:0" });
  });
  it("submits canvas frames with timestamps to the existing image-understanding caller", async () => {
    const requests: unknown[] = [];
    const result = await extractFramesForKnowledge({
      orgId: "org", documentId: "video", collectionId: "col",
      frames: [{ timestampMs: 5000, blob: new Blob(["frame"], { type: "image/jpeg" }) }],
    }, {
      understand: async (orgId, imageDocumentId, prompt) => { requests.push({ orgId, imageDocumentId, prompt }); return { text: "Chart", modelId: "m", provider: "vertex" as const, latencyMs: 1 }; },
      ingestImage: async (frame) => { requests.push(frame); return { documentId: "frame-1", storagePath: "orgs/org/images/frame-1/f.jpg" }; },
      attach: async (request) => { requests.push(request); return { status: "indexed", frameCount: 1 }; },
    });
    expect(result.frameCount).toBe(1);
    expect(requests).toContainEqual({ orgId: "org", documentId: "video", collectionId: "col", frames: [{ imageDocumentId: "frame-1", timestampMs: 5000, text: "Chart" }] });
  });

  it("uploads audio before calling the STT knowledge callable", async () => {
    const events: string[] = [];
    await ingestAudioKnowledgeFile({ orgId: "org", uploadedBy: "user-1", collectionId: "col", documentId: "audio", fileName: "a.wav", contentType: "audio/wav", sizeBytes: 4, languageCode: "en-US" }, new Blob(["wave"]), {
      upload: async () => { events.push("upload"); return "orgs/org/voice/a.wav"; },
      invoke: async (_name, request) => { events.push("stt"); expect(request).toMatchObject({ storagePath: "orgs/org/voice/a.wav" }); return { status: "indexed" }; },
    });
    expect(events).toEqual(["upload", "stt"]);
  });
});
