import { describe, expect, it } from "vitest";
import { AurelithError } from "@/lib/domain/errors";
import type { StartAgentRunResponse } from "@/lib/data/agent-transport";
import type { CloudRunRecord } from "@/lib/data/repositories/agents";
import {
  EMPTY_RUN_VIEW,
  applyRunSnapshot,
  applyRunSubscriptionError,
  approvalAvailable,
  startRunView,
} from "@/lib/agents/run-view";

const ACK: StartAgentRunResponse = {
  runId: "run_1",
  status: "paused",
  phase: "AWAITING_APPROVAL",
  stepCount: 1,
  toolCallCount: 0,
  pendingApproval: { approvalId: "apr_1", stepIndex: 0 },
};

const SNAPSHOT: CloudRunRecord = {
  id: "run_1",
  orgId: "org_a",
  agentId: "agent_1",
  status: "paused",
  phase: "AWAITING_APPROVAL",
  stepCount: 1,
  toolCallCount: 0,
  errorCode: null,
  steps: [],
  approvals: [
    {
      approvalId: "apr_1",
      stepIndex: 0,
      toolId: "org.members.list",
      status: "pending",
      requestedAt: "2026-11-26T10:00:00.000Z",
      expiresAt: null,
      decidedBy: null,
      decidedAt: null,
      note: null,
    },
  ],
  limits: { maxSteps: 20, maxWallClockMs: 60_000, maxToolCalls: 20 },
  tokenTotal: 0,
  startedAt: "2026-11-26T10:00:00.000Z",
  endedAt: null,
  cancelReason: null,
};

describe("run view starts pending and fabricates nothing", () => {
  it("marks the ack pendingSync with no run, limits or approvals", () => {
    const state = startRunView(ACK, "2026-11-26T10:00:00.000Z");
    expect(state.pendingSync).toBe(true);
    expect(state.run).toBeNull();
    expect(state.pending?.runId).toBe("run_1");
    expect(state.pending?.pendingApprovalId).toBe("apr_1");
    // The projection type carries no limits and no tool id at all.
    expect(Object.keys(state.pending ?? {})).not.toContain("limits");
    expect(approvalAvailable(state)).toBe(false);
  });

  it("offers approval controls only after the first server snapshot", () => {
    const pending = startRunView(ACK, "2026-11-26T10:00:00.000Z");
    expect(approvalAvailable(pending)).toBe(false);

    const synced = applyRunSnapshot(pending, SNAPSHOT);
    expect(synced.pendingSync).toBe(false);
    expect(synced.run?.limits.maxSteps).toBe(20);
    expect(approvalAvailable(synced)).toBe(true);
  });

  it("clears the run and keeps the typed error on a subscription error", () => {
    const synced = applyRunSnapshot(startRunView(ACK, "2026-11-26T10:00:00.000Z"), SNAPSHOT);
    const failure = new AurelithError("NETWORK_UNAVAILABLE", {
      context: { reason: "watch_dropped" },
    });
    const errored = applyRunSubscriptionError(synced, failure);
    expect(errored.run).toBeNull();
    expect(errored.runId).toBeNull();
    expect(errored.pending).toBeNull();
    expect(errored.error).toBe(failure);
    expect(approvalAvailable(errored)).toBe(false);
  });

  it("has a neutral empty state", () => {
    expect(EMPTY_RUN_VIEW.pendingSync).toBe(false);
    expect(approvalAvailable(EMPTY_RUN_VIEW)).toBe(false);
  });
});

describe("a fake transport drives the same transitions", () => {
  it("ack → error never leaves a fabricated run on screen", async () => {
    const transport = {
      start: async () => ACK,
      approve: async () => ({}),
      cancel: async () => ({}),
    };
    const ack = await transport.start();
    const pending = startRunView(ack, "2026-11-26T10:00:00.000Z");
    const errored = applyRunSubscriptionError(
      pending,
      new AurelithError("AUTH_DENIED", { context: { reason: "membership_revoked" } }),
    );
    expect(errored.run).toBeNull();
    expect(errored.pendingSync).toBe(false);
    expect(errored.error?.code).toBe("AUTH_DENIED");
  });
});
