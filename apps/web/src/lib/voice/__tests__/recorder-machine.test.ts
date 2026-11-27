import { describe, expect, it } from "vitest";
import { AurelithError } from "@/lib/domain/errors";
import {
  INITIAL_RECORDER_STATE,
  countdownSecondsRemaining,
  exceedsDurationLimit,
  formatDuration,
  isRecorderBusy,
  recorderReducer,
  type RecorderEvent,
  type RecorderState,
} from "@/lib/voice/recorder-machine";

function run(events: readonly RecorderEvent[], from: RecorderState = INITIAL_RECORDER_STATE): RecorderState {
  return events.reduce(recorderReducer, from);
}

const START = 1_700_000_000_000;

describe("recorder state machine", () => {
  it("walks the happy path in order", () => {
    const state = run([
      { type: "request" },
      { type: "started", startedAtMs: START, mimeType: "audio/webm;codecs=opus" },
      { type: "stop" },
      { type: "stopped", durationMs: 4_200 },
      { type: "upload-progress", fraction: 0.4 },
      { type: "uploaded", storagePath: "orgs/o_1/voice/v_1.webm" },
      {
        type: "transcribed",
        transcript: {
          text: "hello",
          segments: [{ startMs: 0, endMs: 1_000, text: "hello" }],
          languageCode: "en-US",
          audio: {
            storagePath: "orgs/o_1/voice/v_1.webm",
            contentType: "audio/webm",
            sizeBytes: 10,
            durationMs: 4_200,
          },
          signedUrl: null,
        },
      },
    ]);
    expect(state.phase).toBe("done");
    expect(state.transcript?.text).toBe("hello");
    expect(state.uploadProgress).toBe(1);
    expect(state.storagePath).toBe("orgs/o_1/voice/v_1.webm");
  });

  it("records the 10-minute limit and still stops", () => {
    const state = run([
      { type: "request" },
      { type: "started", startedAtMs: START, mimeType: "audio/webm" },
      { type: "limit-reached" },
    ]);
    expect(state.phase).toBe("stopping");
    expect(state.limitReached).toBe(true);
  });

  it("fails from requesting when permission is denied", () => {
    const state = run([
      { type: "request" },
      {
        type: "failed",
        failure: { kind: "environment", reason: "permission_denied", detail: "NotAllowedError" },
      },
    ]);
    expect(state.phase).toBe("failed");
    expect(state.failure).toMatchObject({ kind: "environment", reason: "permission_denied" });
  });

  it("fails from uploading and keeps the failure for retry copy", () => {
    const state = run([
      { type: "request" },
      { type: "started", startedAtMs: START, mimeType: "audio/webm" },
      { type: "stop" },
      { type: "stopped", durationMs: 900 },
      {
        type: "failed",
        failure: {
          kind: "taxonomy",
          error: new AurelithError("STORAGE_UNAVAILABLE", { context: { reason: "upload_failed" } }),
        },
      },
    ]);
    expect(state.phase).toBe("failed");
    expect(state.failure).toMatchObject({ kind: "taxonomy" });
  });

  it("fails from transcribing when the server refuses", () => {
    const state = run([
      { type: "request" },
      { type: "started", startedAtMs: START, mimeType: "audio/webm" },
      { type: "stop" },
      { type: "stopped", durationMs: 900 },
      { type: "uploaded", storagePath: "orgs/o_1/voice/v_1.webm" },
      {
        type: "failed",
        failure: {
          kind: "taxonomy",
          error: new AurelithError("AUTH_DENIED", { context: { reason: "consent_missing" } }),
        },
      },
    ]);
    expect(state.phase).toBe("failed");
  });

  it("ignores out-of-order events instead of corrupting the pipeline", () => {
    const idle = recorderReducer(INITIAL_RECORDER_STATE, {
      type: "started",
      startedAtMs: START,
      mimeType: "audio/webm",
    });
    expect(idle.phase).toBe("idle");

    const recording = run([
      { type: "request" },
      { type: "started", startedAtMs: START, mimeType: "audio/webm" },
    ]);
    const skipped = recorderReducer(recording, { type: "uploaded", storagePath: "orgs/o/voice/x.webm" });
    expect(skipped.phase).toBe("recording");
  });

  it("does not fail a finished recording", () => {
    const done: RecorderState = {
      ...INITIAL_RECORDER_STATE,
      phase: "done",
      transcript: {
        text: "t",
        segments: [],
        languageCode: "en-US",
        audio: { storagePath: "p", contentType: "audio/webm", sizeBytes: 1, durationMs: 1 },
        signedUrl: null,
      },
    };
    const after = recorderReducer(done, {
      type: "failed",
      failure: { kind: "environment", reason: "no_device", detail: "late" },
    });
    expect(after.phase).toBe("done");
  });

  it("resets to a clean idle state", () => {
    const busy = run([
      { type: "request" },
      { type: "started", startedAtMs: START, mimeType: "audio/webm" },
    ]);
    expect(isRecorderBusy(busy)).toBe(true);
    const reset = recorderReducer(busy, { type: "reset" });
    expect(reset).toEqual(INITIAL_RECORDER_STATE);
    expect(isRecorderBusy(reset)).toBe(false);
  });

  it("only shows a countdown in the last two minutes", () => {
    expect(countdownSecondsRemaining(7 * 60 * 1000)).toBeNull();
    expect(countdownSecondsRemaining(9 * 60 * 1000)).toBe(60);
    expect(countdownSecondsRemaining(10 * 60 * 1000)).toBe(0);
    expect(exceedsDurationLimit(10 * 60 * 1000)).toBe(true);
    expect(exceedsDurationLimit(9 * 60 * 1000)).toBe(false);
  });

  it("formats durations as m:ss", () => {
    expect(formatDuration(0)).toBe("0:00");
    expect(formatDuration(65_000)).toBe("1:05");
    expect(formatDuration(600_000)).toBe("10:00");
  });
});
