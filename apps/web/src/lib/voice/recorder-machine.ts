import type { AurelithError } from "@/lib/domain/errors";
import {
  VOICE_COUNTDOWN_AFTER_MS,
  VOICE_MAX_DURATION_MS,
  type TranscribeAudioResult,
} from "./contracts";

/**
 * Recording pipeline as an explicit state machine.
 *
 * The component owns MediaRecorder, the analyser and the network; this module
 * owns the allowed order of phases and every failure branch, so the ordering can
 * be tested without a microphone.
 *
 * idle → requesting → recording → stopping → uploading → transcribing → done
 * any active phase → failed (with the phase recorded, so the UI can offer the
 * right retry); failed/done → idle via `reset`.
 */
export type RecorderPhase =
  | "idle"
  | "requesting"
  | "recording"
  | "stopping"
  | "uploading"
  | "transcribing"
  | "done"
  | "failed";

export type EnvironmentFailureReason =
  | "permission_denied"
  | "no_device"
  | "insecure_context"
  | "unsupported_browser"
  | "unsupported_container";

export type RecorderFailure =
  | {
      readonly kind: "environment";
      readonly reason: EnvironmentFailureReason;
      readonly detail: string;
      readonly mimeType?: string;
    }
  | { readonly kind: "taxonomy"; readonly error: AurelithError };

export interface RecorderState {
  readonly phase: RecorderPhase;
  readonly mimeType: string | null;
  readonly startedAtMs: number | null;
  readonly durationMs: number | null;
  /** Upload progress in the 0–1 range; 0 until an upload starts. */
  readonly uploadProgress: number;
  readonly storagePath: string | null;
  readonly transcript: TranscribeAudioResult | null;
  readonly failure: RecorderFailure | null;
  readonly limitReached: boolean;
}

export const INITIAL_RECORDER_STATE: RecorderState = {
  phase: "idle",
  mimeType: null,
  startedAtMs: null,
  durationMs: null,
  uploadProgress: 0,
  storagePath: null,
  transcript: null,
  failure: null,
  limitReached: false,
};

export type RecorderEvent =
  | { readonly type: "request" }
  | { readonly type: "started"; readonly startedAtMs: number; readonly mimeType: string }
  | { readonly type: "stop" }
  | { readonly type: "limit-reached" }
  | { readonly type: "stopped"; readonly durationMs: number }
  | { readonly type: "upload-progress"; readonly fraction: number }
  | { readonly type: "uploaded"; readonly storagePath: string }
  | { readonly type: "transcribed"; readonly transcript: TranscribeAudioResult }
  | { readonly type: "failed"; readonly failure: RecorderFailure }
  | { readonly type: "reset" };

const ACTIVE_PHASES: readonly RecorderPhase[] = [
  "requesting",
  "recording",
  "stopping",
  "uploading",
  "transcribing",
];

/** True while a recording pipeline is in flight; the page blocks a second one. */
export function isRecorderBusy(state: RecorderState): boolean {
  return ACTIVE_PHASES.includes(state.phase);
}

export function recorderReducer(state: RecorderState, event: RecorderEvent): RecorderState {
  switch (event.type) {
    case "reset":
      return INITIAL_RECORDER_STATE;

    case "request":
      if (state.phase !== "idle" && state.phase !== "failed" && state.phase !== "done") return state;
      return { ...INITIAL_RECORDER_STATE, phase: "requesting" };

    case "started":
      if (state.phase !== "requesting") return state;
      return {
        ...state,
        phase: "recording",
        startedAtMs: event.startedAtMs,
        mimeType: event.mimeType,
        failure: null,
      };

    case "stop":
      if (state.phase !== "recording") return state;
      return { ...state, phase: "stopping" };

    case "limit-reached":
      if (state.phase !== "recording") return state;
      return { ...state, phase: "stopping", limitReached: true };

    case "stopped":
      if (state.phase !== "stopping") return state;
      return { ...state, phase: "uploading", durationMs: event.durationMs, uploadProgress: 0 };

    case "upload-progress":
      if (state.phase !== "uploading") return state;
      return { ...state, uploadProgress: Math.min(1, Math.max(0, event.fraction)) };

    case "uploaded":
      if (state.phase !== "uploading") return state;
      return { ...state, phase: "transcribing", storagePath: event.storagePath, uploadProgress: 1 };

    case "transcribed":
      if (state.phase !== "transcribing") return state;
      return { ...state, phase: "done", transcript: event.transcript };

    case "failed":
      if (state.phase === "done") return state;
      return { ...state, phase: "failed", failure: event.failure };
  }
}

/** The 10-minute cap is enforced client-side; the server re-probes the file. */
export function exceedsDurationLimit(durationMs: number): boolean {
  return durationMs >= VOICE_MAX_DURATION_MS;
}

/** Whole seconds left before the cap, or null before the countdown threshold. */
export function countdownSecondsRemaining(elapsedMs: number): number | null {
  if (elapsedMs < VOICE_COUNTDOWN_AFTER_MS) return null;
  return Math.max(0, Math.ceil((VOICE_MAX_DURATION_MS - elapsedMs) / 1000));
}

export function formatDuration(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}:${seconds.toString().padStart(2, "0")}`;
}
