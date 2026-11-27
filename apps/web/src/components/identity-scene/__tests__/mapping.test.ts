import { describe, expect, it } from "vitest";
import { PREVIEW_CYCLE, deriveSceneVisual, type ExecutionSummary } from "@/components/identity-scene/mapping";

function execution(overrides: Partial<ExecutionSummary> = {}): ExecutionSummary {
  return {
    id: "x_1",
    requestedMode: "hybrid",
    status: "running",
    errorCode: null,
    ...overrides,
  };
}

describe("scene state mapping", () => {
  it("rests with dim rings when no execution has run", () => {
    const visual = deriveSceneVisual({ mode: "hybrid", lastExecution: null, acknowledgedFailureId: null });
    expect(visual).toMatchObject({
      state: "resting",
      localRing: "dim",
      cloudRing: "dim",
      transferPulse: false,
      failureSegment: false,
    });
    expect(visual.ariaLabel).toContain("No execution has run");
  });

  it("lights only the local ring for a local run", () => {
    const visual = deriveSceneVisual({
      mode: "local",
      lastExecution: execution({ requestedMode: "local" }),
      acknowledgedFailureId: null,
    });
    expect(visual).toMatchObject({ state: "active", localRing: "lit", cloudRing: "dim", transferPulse: false });
  });

  it("lights only the cloud ring for a cloud run", () => {
    const visual = deriveSceneVisual({
      mode: "cloud",
      lastExecution: execution({ requestedMode: "cloud" }),
      acknowledgedFailureId: null,
    });
    expect(visual).toMatchObject({ state: "active", localRing: "dim", cloudRing: "lit" });
  });

  it("lights both rings and pulses the transfer path for a hybrid run", () => {
    const visual = deriveSceneVisual({
      mode: "hybrid",
      lastExecution: execution({ requestedMode: "hybrid" }),
      acknowledgedFailureId: null,
    });
    expect(visual).toMatchObject({
      state: "active",
      localRing: "lit",
      cloudRing: "lit",
      transferPulse: true,
    });
  });

  it("marks a failed run with a red segment and no pulse", () => {
    const visual = deriveSceneVisual({
      mode: "cloud",
      lastExecution: execution({ requestedMode: "cloud", status: "failed", errorCode: "MODEL_UNAVAILABLE" }),
      acknowledgedFailureId: null,
    });
    expect(visual).toMatchObject({ state: "failure", failureSegment: true, transferPulse: false });
    expect(visual.ariaLabel).toContain("MODEL_UNAVAILABLE");
  });

  it("treats a cancelled run as a failure of the path", () => {
    const visual = deriveSceneVisual({
      mode: "local",
      lastExecution: execution({ requestedMode: "local", status: "cancelled" }),
      acknowledgedFailureId: null,
    });
    expect(visual.state).toBe("failure");
  });

  it("returns to a dim resting scene once the failure is acknowledged", () => {
    const visual = deriveSceneVisual({
      mode: "hybrid",
      lastExecution: execution({ id: "x_9", status: "failed" }),
      acknowledgedFailureId: "x_9",
    });
    expect(visual).toMatchObject({
      state: "resting",
      localRing: "dim",
      cloudRing: "dim",
      failureSegment: false,
    });
    expect(visual.ariaLabel).toContain("acknowledged");
  });

  it("holds a steady resting state after success", () => {
    const visual = deriveSceneVisual({
      mode: "hybrid",
      lastExecution: execution({ status: "succeeded" }),
      acknowledgedFailureId: null,
    });
    expect(visual).toMatchObject({ state: "success", transferPulse: false, failureSegment: false });
    expect(visual.localRing).toBe("lit");
  });

  it("previews each state in order without pretending it is live", () => {
    expect(PREVIEW_CYCLE).toEqual(["resting", "active", "success", "failure"]);
    for (const state of PREVIEW_CYCLE) {
      const visual = deriveSceneVisual({
        mode: "hybrid",
        lastExecution: execution({ status: "failed" }),
        acknowledgedFailureId: null,
        previewState: state,
      });
      expect(visual.state).toBe(state);
      expect(visual.ariaLabel).toContain("Preview mode");
    }
  });
});
