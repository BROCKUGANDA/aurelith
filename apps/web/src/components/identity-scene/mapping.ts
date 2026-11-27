import type { ExecutionMode, ExecutionStatus } from "@/lib/domain/schemas";

/**
 * Execution state → visual flags.
 *
 * This is the only place the scene decides what to draw. It reads the real
 * execution record (mode + status + error code) and produces ring/pulse/failure
 * flags plus the accessible label; the scene component renders those flags and
 * nothing else. No timer invents activity: with no execution the result is the
 * resting state.
 */
export type SceneVisualState = "resting" | "active" | "success" | "failure";
export type RingTone = "lit" | "dim" | "danger";

export interface ExecutionSummary {
  readonly id: string;
  readonly requestedMode: ExecutionMode;
  readonly status: ExecutionStatus;
  readonly errorCode: string | null;
}

export interface SceneInput {
  /** The user's requested routing mode (execution-store). */
  readonly mode: ExecutionMode;
  /** Newest local execution record, or null when none has run. */
  readonly lastExecution: ExecutionSummary | null;
  /** Execution id whose failure the user has acknowledged. */
  readonly acknowledgedFailureId: string | null;
  /** Preview-only override; never supplied by a data surface. */
  readonly previewState?: SceneVisualState | null;
}

export interface SceneVisual {
  readonly state: SceneVisualState;
  readonly localRing: RingTone;
  readonly cloudRing: RingTone;
  readonly transferPulse: boolean;
  readonly failureSegment: boolean;
  readonly ariaLabel: string;
}

const MODE_LABEL: Readonly<Record<ExecutionMode, string>> = {
  local: "on-device",
  cloud: "cloud",
  hybrid: "hybrid",
};

function ringsFor(mode: ExecutionMode, tone: RingTone): { localRing: RingTone; cloudRing: RingTone } {
  return {
    localRing: mode === "cloud" ? "dim" : tone,
    cloudRing: mode === "local" ? "dim" : tone,
  };
}

function labelFor(state: SceneVisualState, mode: ExecutionMode, detail: string): string {
  const route = MODE_LABEL[mode];
  switch (state) {
    case "resting":
      return `Identity scene at rest. Requested mode ${route}. ${detail}`;
    case "active":
      return `Identity scene: ${route} execution in progress. ${detail}`;
    case "success":
      return `Identity scene: last ${route} execution succeeded. ${detail}`;
    case "failure":
      return `Identity scene: last ${route} execution failed. ${detail}`;
  }
}

export function deriveSceneVisual(input: SceneInput): SceneVisual {
  if (input.previewState !== undefined && input.previewState !== null) {
    return visualForState(input.previewState, input.mode, "Preview mode — not live execution state.");
  }

  const execution = input.lastExecution;
  if (execution === null) {
    const rings = ringsFor(input.mode, "dim");
    return {
      state: "resting",
      ...rings,
      transferPulse: false,
      failureSegment: false,
      ariaLabel: labelFor("resting", input.mode, "No execution has run on this device yet."),
    };
  }

  if (execution.status === "failed" || execution.status === "cancelled") {
    const acknowledged = input.acknowledgedFailureId === execution.id;
    if (acknowledged) {
      const rings = ringsFor(input.mode, "dim");
      return {
        state: "resting",
        ...rings,
        transferPulse: false,
        failureSegment: false,
        ariaLabel: labelFor(
          "resting",
          execution.requestedMode,
          "The last failure was acknowledged; the scene is dim until the next run.",
        ),
      };
    }
    const rings = ringsFor(execution.requestedMode, "lit");
    return {
      state: "failure",
      ...rings,
      transferPulse: false,
      failureSegment: true,
      ariaLabel: labelFor(
        "failure",
        execution.requestedMode,
        execution.errorCode === null
          ? "No error code was recorded."
          : `Error code ${execution.errorCode}. The failing path is marked and no longer pulses.`,
      ),
    };
  }

  if (execution.status === "succeeded") {
    const rings = ringsFor(execution.requestedMode, "lit");
    return {
      state: "success",
      ...rings,
      transferPulse: false,
      failureSegment: false,
      ariaLabel: labelFor("success", execution.requestedMode, "The scene is holding the resting state."),
    };
  }

  // queued | running
  const rings = ringsFor(execution.requestedMode, "lit");
  return {
    state: "active",
    ...rings,
    transferPulse: execution.requestedMode === "hybrid",
    failureSegment: false,
    ariaLabel: labelFor(
      "active",
      execution.requestedMode,
      execution.requestedMode === "hybrid"
        ? "Both rings are lit and a transfer pulse runs between them."
        : "Only the matching ring is lit.",
    ),
  };
}

function visualForState(state: SceneVisualState, mode: ExecutionMode, detail: string): SceneVisual {
  if (state === "failure") {
    const rings = ringsFor(mode, "lit");
    return {
      state,
      ...rings,
      transferPulse: false,
      failureSegment: true,
      ariaLabel: labelFor(state, mode, detail),
    };
  }
  const tone: RingTone = state === "resting" ? "dim" : "lit";
  const rings = ringsFor(mode, tone);
  return {
    state,
    ...rings,
    transferPulse: state === "active" && mode === "hybrid",
    failureSegment: false,
    ariaLabel: labelFor(state, mode, detail),
  };
}

/** Preview cycles these in order; the panel owns the timer. */
export const PREVIEW_CYCLE: readonly SceneVisualState[] = ["resting", "active", "success", "failure"];
