import { AurelithError } from "@/lib/domain/errors";
import type { CloudDocumentStatus } from "@/lib/data/schemas";

/**
 * Quick-capture pipeline as an explicit state machine.
 *
 * idle → validating → uploading → recording → tracking → done | failed
 *
 * "recording" is the Firestore document write; "tracking" is the ingestion
 * status the finalize trigger owns. The component performs the I/O and feeds
 * events here, so the ordering and every failure branch are unit-testable.
 */
export type CapturePhase = "idle" | "validating" | "uploading" | "recording" | "tracking" | "done" | "failed";

export interface CaptureState {
  readonly phase: CapturePhase;
  readonly progress: number;
  readonly documentId: string | null;
  readonly storagePath: string | null;
  readonly status: CloudDocumentStatus | null;
  readonly failureCode: string | null;
  readonly error: AurelithError | null;
}

export const INITIAL_CAPTURE_STATE: CaptureState = {
  phase: "idle",
  progress: 0,
  documentId: null,
  storagePath: null,
  status: null,
  failureCode: null,
  error: null,
};

export type CaptureEvent =
  | { readonly type: "submit" }
  | { readonly type: "validated" }
  | { readonly type: "upload-progress"; readonly fraction: number }
  | { readonly type: "uploaded"; readonly storagePath: string }
  | { readonly type: "recorded"; readonly documentId: string }
  | { readonly type: "status"; readonly status: CloudDocumentStatus; readonly failureCode: string | null }
  | { readonly type: "failed"; readonly error: AurelithError }
  | { readonly type: "reset" };

export function captureReducer(state: CaptureState, event: CaptureEvent): CaptureState {
  switch (event.type) {
    case "reset":
      return INITIAL_CAPTURE_STATE;

    case "submit":
      if (state.phase !== "idle" && state.phase !== "failed" && state.phase !== "done") return state;
      return { ...INITIAL_CAPTURE_STATE, phase: "validating" };

    case "validated":
      if (state.phase !== "validating") return state;
      return { ...state, phase: "uploading" };

    case "upload-progress":
      if (state.phase !== "uploading") return state;
      return { ...state, progress: Math.min(1, Math.max(0, event.fraction)) };

    case "uploaded":
      if (state.phase !== "uploading") return state;
      return { ...state, phase: "recording", progress: 1, storagePath: event.storagePath };

    case "recorded":
      if (state.phase !== "recording") return state;
      return { ...state, phase: "tracking", documentId: event.documentId, status: "uploaded" };

    case "status":
      if (state.phase !== "tracking") return state;
      if (event.status === "failed") {
        return {
          ...state,
          phase: "failed",
          status: "failed",
          failureCode: event.failureCode,
          error: new AurelithError("DOCUMENT_PROCESSING_FAILED", {
            context: { reason: event.failureCode ?? "ingestion_failed" },
          }),
        };
      }
      return {
        ...state,
        status: event.status,
        // `metadata_only` is terminal too: the file was ingested without text
        // (for example an image with no OCR), so polling further would never move.
        ...(event.status === "indexed" || event.status === "metadata_only"
          ? { phase: "done" as const }
          : {}),
      };

    case "failed":
      if (state.phase === "done") return state;
      return { ...state, phase: "failed", error: event.error };
  }
}

export const CAPTURE_BODY_MAX_CHARS = 50_000;

export interface CaptureDraft {
  readonly title: string;
  readonly body: string;
  readonly file: File | null;
  readonly collectionId: string | null;
}

export type CaptureValidation =
  | {
      readonly ok: true;
      readonly file: File;
      readonly fileName: string;
      readonly title: string;
    }
  | { readonly ok: false; readonly message: string };

function markdownFile(title: string, body: string): File {
  const heading = title.trim().length > 0 ? `# ${title.trim()}\n\n` : "";
  return new File([`${heading}${body.trim()}\n`], `${title.trim() || "capture"}.md`, {
    type: "text/markdown",
  });
}

/**
 * A capture is either a dropped file or text. Text becomes a Markdown document,
 * because `documents` has no body column — the object is the content.
 */
export function validateCaptureDraft(draft: CaptureDraft): CaptureValidation {
  if (draft.collectionId === null || draft.collectionId.trim().length === 0) {
    return { ok: false, message: "Choose a collection. Documents belong to exactly one collection." };
  }
  const title = draft.title.trim();
  if (title.length > 200) {
    return { ok: false, message: "Title must be 200 characters or fewer." };
  }
  if (draft.file !== null) {
    return { ok: true, file: draft.file, fileName: draft.file.name, title: title || draft.file.name };
  }
  if (title.length === 0) {
    return { ok: false, message: "Add a title, or drop a file to use its name." };
  }
  if (draft.body.trim().length === 0) {
    return { ok: false, message: "Add a body, or drop a file." };
  }
  if (draft.body.length > CAPTURE_BODY_MAX_CHARS) {
    return {
      ok: false,
      message: `Quick capture is limited to ${CAPTURE_BODY_MAX_CHARS.toLocaleString("en-US")} characters of text. Drop a file for anything longer.`,
    };
  }
  return { ok: true, file: markdownFile(title, draft.body), fileName: `${title}.md`, title };
}

export function isCaptureBusy(state: CaptureState): boolean {
  return state.phase === "validating" || state.phase === "uploading" || state.phase === "recording";
}
