import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/lib/firebase", () => ({
  Collections: { workflowRuns: "workflow_runs", agentRuns: "agent_runs" },
  getDb: vi.fn(),
}));
vi.mock("../../src/lib/audit", () => ({ appendAuditEvent: vi.fn() }));
vi.mock("../../src/notifications/create", () => ({
  notifyPlatformAdmins: vi.fn().mockResolvedValue(undefined),
  notifyUser: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../../src/guards/saturation", () => ({ isSaturated: () => false }));

import { getDb } from "../../src/lib/firebase";
import { appendAuditEvent } from "../../src/lib/audit";
import { runApprovalExpirySweep } from "../../src/workflows/expiry";

const NOW = 1_800_000_000_000;
const stale = {
  orgId: "org-a",
  agentId: "agent-a",
  status: "paused",
  phase: "AWAITING_APPROVAL",
  triggeredBy: { type: "user", id: "user-a" },
  approvals: [{
    approvalId: "approval-a",
    stepIndex: 0,
    status: "pending",
    expiresAt: new Date(NOW - 1_000),
  }],
};

function fakeDb(current: () => Record<string, unknown>) {
  const apply = vi.fn(async (data: Record<string, unknown>) => {
    Object.assign(current(), data);
  });
  const update = vi.fn(async (_ref: unknown, data: Record<string, unknown>) => apply(data));
  const doc = {
    id: "run-a",
    ref: { update },
    get: (key: string) => stale[key as keyof typeof stale],
  };
  const emptyQuery = { where: () => emptyQuery, limit: () => emptyQuery, get: async () => ({ size: 0, docs: [] }) };
  const agentQuery = { where: () => agentQuery, limit: () => agentQuery, get: async () => ({ size: 1, docs: [doc] }) };
  const runTransaction = vi.fn(async (operation: (tx: unknown) => Promise<unknown>) => operation({
    get: async () => ({
      exists: true,
      get: (key: string) => current()[key],
    }),
    update: async (_ref: unknown, data: Record<string, unknown>) => apply(data),
  }));
  return {
    update,
    runTransaction,
    db: {
      collection: (name: string) => name === "agent_runs" ? agentQuery : emptyQuery,
      runTransaction,
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("agent approval expiry concurrency", () => {
  it("does not overwrite an approval claimed after the sweep query", async () => {
    const current: Record<string, unknown> = {
      ...stale,
      status: "running",
      phase: "EXECUTING",
      approvals: [{ ...stale.approvals[0], status: "approved", decidedAt: new Date(NOW) }],
    };
    const fake = fakeDb(() => current);
    vi.mocked(getDb).mockReturnValue(fake.db as never);

    const summary = await runApprovalExpirySweep({ nowMs: NOW });

    expect(summary.expiredAgentRuns).toBe(0);
    expect(fake.runTransaction).toHaveBeenCalledOnce();
    expect(fake.update).not.toHaveBeenCalled();
    expect(current.status).toBe("running");
    expect((current.approvals as Array<Record<string, unknown>>)[0]?.["status"]).toBe("approved");
    expect(appendAuditEvent).not.toHaveBeenCalled();
  });

  it("expires an approval that is still pending when re-read", async () => {
    const current: Record<string, unknown> = structuredClone(stale);
    const fake = fakeDb(() => current);
    vi.mocked(getDb).mockReturnValue(fake.db as never);

    const summary = await runApprovalExpirySweep({ nowMs: NOW });

    expect(summary.expiredAgentRuns).toBe(1);
    expect(fake.runTransaction).toHaveBeenCalledOnce();
    expect(current.status).toBe("failed");
    expect(current.phase).toBe("TIMED_OUT");
    expect((current.approvals as Array<Record<string, unknown>>)[0]?.["status"]).toBe("expired");
  });
});
