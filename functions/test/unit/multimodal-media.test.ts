import { describe, expect, it } from "vitest";
import { extractVideoFrames, normalizeMediaDocument } from "../../src/modules/media";

describe("media normalization", () => {
  it("maps server media fields to the web document contract", () => {
    expect(normalizeMediaDocument({
      documentId: "img-1", orgId: "org-1", collectionId: "col-1", kind: "image",
      title: "Receipt", contentType: "image/png", sizeBytes: 42, status: "indexed",
      storagePath: "orgs/org-1/images/img-1/a.png", createdAt: new Date(0), updatedAt: new Date(1),
    })).toMatchObject({
      orgId: "org-1", collectionId: "col-1", fileName: "Receipt", mimeType: "image/png",
      sizeBytes: 42, status: "indexed", storagePath: "orgs/org-1/images/img-1/a.png",
    });
  });

  it("requires a collection instead of silently dropping media from tenant views", () => {
    expect(() => normalizeMediaDocument({
      documentId: "img-2", orgId: "org-1", kind: "image", title: "Receipt",
      contentType: "image/png", sizeBytes: 42, status: "metadata_only",
    })).toThrow(/collectionId/);
  });
});

describe("browser frame extraction", () => {
  it("extracts bounded frames and preserves timestamp citations", async () => {
    const draws: number[] = [];
    const canvas = {
      width: 0, height: 0,
      getContext: () => ({ drawImage: (video: { currentTime: number }) => draws.push(video.currentTime) }),
      toBlob: (callback: (blob: Blob) => void) => callback(new Blob(["frame"], { type: "image/jpeg" })),
    };
    const video = {
      duration: 10, currentTime: 0, muted: true, playsInline: true,
      readyState: 4, src: "blob:video",
      play: async () => undefined,
      pause: () => undefined,
      addEventListener: (_event: string, callback: () => void) => callback(),
      removeEventListener: () => undefined,
    };
    const frames = await extractVideoFrames({
      createVideo: () => video,
      createCanvas: () => canvas,
      seek: async (_video: unknown, time: number) => { video.currentTime = time; },
      intervalMs: 4000,
      maxFrames: 3,
    });
    expect(frames.map((frame) => frame.timestampMs)).toEqual([0, 4000, 8000]);
    expect(draws).toEqual([0, 4, 8]);
    expect(frames.every((frame) => frame.blob.type === "image/jpeg")).toBe(true);
  });
});
