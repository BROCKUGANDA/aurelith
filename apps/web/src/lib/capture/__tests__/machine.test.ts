import { describe, expect, it } from "vitest";
import { AurelithError } from "@/lib/domain/errors";
import {
  CAPTURE_BODY_MAX_CHARS,
  INITIAL_CAPTURE_STATE,
  captureReducer,
  isCaptureBusy,
  validateCaptureDraft,
  type CaptureEvent,
  type CaptureState,
} from "@/lib/capture/machine";

function run(events: readonly CaptureEvent[], from: CaptureState = INITIAL_CAPTURE_STATE): CaptureState {
  return events.reduce(captureReducer, from);
}

describe("capture state machine", () => {
  it("walks upload → record → track → done", () => {
    const state = run([
      { type: "submit" },
      { type: "validated" },
      { type: "upload-progress", fraction: 0.5 },
      { type: "uploaded", storagePath: "orgs/o_1/documents/d_1/note.md" },
      { type: "recorded", documentId: "d_1" },
      { type: "status", status: "processing", failureCode: null },
      { type: "status", status: "indexed", failureCode: null },
    ]);
    expect(state.phase).toBe("done");
    expect(state.documentId).toBe("d_1");
    expect(state.status).toBe("indexed");
    expect(isCaptureBusy(state)).toBe(false);
  });

  it("keeps tracking while the document is still processing", () => {
    const state = run([
      { type: "submit" },
      { type: "validated" },
      { type: "uploaded", storagePath: "p" },
      { type: "recorded", documentId: "d" },
      { type: "status", status: "processing", failureCode: null },
    ]);
    expect(state.phase).toBe("tracking");
    expect(state.status).toBe("processing");
  });

  it("fails with the ingestion failure code", () => {
    const state = run([
      { type: "submit" },
      { type: "validated" },
      { type: "uploaded", storagePath: "p" },
      { type: "recorded", documentId: "d" },
      { type: "status", status: "failed", failureCode: "parse_failed" },
    ]);
    expect(state.phase).toBe("failed");
    expect(state.failureCode).toBe("parse_failed");
    expect(state.error?.code).toBe("DOCUMENT_PROCESSING_FAILED");
  });

  it("fails on an upload error and stays retryable", () => {
    const state = run([
      { type: "submit" },
      { type: "validated" },
      {
        type: "failed",
        error: new AurelithError("STORAGE_UNAVAILABLE", { context: { reason: "upload_failed" } }),
      },
    ]);
    expect(state.phase).toBe("failed");
    const retried = captureReducer(state, { type: "submit" });
    expect(retried.phase).toBe("validating");
  });

  it("ignores a status event before a document exists", () => {
    const state = run([{ type: "submit" }, { type: "validated" }]);
    const after = captureReducer(state, { type: "status", status: "indexed", failureCode: null });
    expect(after.phase).toBe("uploading");
  });
});

describe("capture validation", () => {
  const base = { title: "Note", body: "Body", file: null, collectionId: "c_1" };

  it("requires a collection", () => {
    const result = validateCaptureDraft({ ...base, collectionId: null });
    expect(result).toEqual({
      ok: false,
      message: "Choose a collection. Documents belong to exactly one collection.",
    });
  });

  it("requires a title or a file", () => {
    expect(validateCaptureDraft({ ...base, title: "  " }).ok).toBe(false);
  });

  it("requires a body when no file is dropped", () => {
    expect(validateCaptureDraft({ ...base, body: "   " }).ok).toBe(false);
  });

  it("turns text into a Markdown document", () => {
    const result = validateCaptureDraft(base);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.fileName).toBe("Note.md");
    expect(result.file.type).toBe("text/markdown");
  });

  it("uses a dropped file as the object and its name as the title", () => {
    const file = new File(["hello"], "scan.txt", { type: "text/plain" });
    const result = validateCaptureDraft({ ...base, title: "", body: "", file });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.file).toBe(file);
    expect(result.title).toBe("scan.txt");
  });

  it("rejects text above the quick-capture bound", () => {
    const result = validateCaptureDraft({ ...base, body: "x".repeat(CAPTURE_BODY_MAX_CHARS + 1) });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.message).toContain("Drop a file");
  });
});
