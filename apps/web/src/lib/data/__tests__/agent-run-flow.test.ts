import { describe, expect, it, vi } from "vitest";
import { AurelithError } from "@/lib/domain/errors";
import { resolveOrgContext } from "@/lib/data/org-context";
import { createAgentRunGateway } from "@/lib/data/repositories/agents";
import type { AgentTransport } from "@/lib/data/agent-transport";
import {
  PHASE_VIEWS,
  budgetUsage,
  deniedSteps,
  pendingApproval,
  phaseView,
  toolRequirement,
} from "@/lib/agents/phase-view";
import type { RunPhase } from "@/lib/data/schemas";
import type { OrganizationMembership } from "@/stores/auth-store";

const adminContext = resolveOrgContext(
  [
    {
      orgId: "org_a",
      name: "Northwind",
      slug: "northwind",
      plan: "pro",
      roleIds: ["org.admin"],
      status: "active",
    } satisfies OrganizationMembership,
  ],
  "uid_admin",
);

const memberContext = resolveOrgContext(
  [
    {
      orgId: "org_a",
      name: "Northwind",
      slug: "northwind",
      plan: "pro",
      roleIds: ["org.member"],
      status: "active",
    } satisfies OrganizationMembership,
  ],
  "uid_member",
);

function fakeTransport() {
  const calls: unknown[][] = [];
  const transport: AgentTransport = {
    start: async (input) => {
      calls.push(["start", input]);
      return {
        runId: "run_1",
        status: "paused",
        phase: "AWAITING_APPROVAL",
        stepCount: 1,
        toolCallCount: 0,
        pendingApproval: { approvalId: "apr_1", stepIndex: 0 },
      };
    },
    approve: async (input) => {
      calls.push(["approve", input]);
      return input.decision === "approve"
        ? { runId: input.runId, approvalId: input.approvalId, status: "completed", phase: "COMPLETED" }
        : {
            runId: input.runId,
            approvalId: input.approvalId,
            status: "failed",
            phase: "REJECTED",
          };
    },
    cancel: async (input) => {
      calls.push(["cancel", input]);
      return { runId: input.runId, status: "cancelled", phase: "CANCELLED" };
    },
  };
  return { transport, calls };
}

describe("agent run gateway", () => {
  it("sends the exact callable payload and surfaces the pending approval", async () => {
    const { transport, calls } = fakeTransport();
    const gateway = createAgentRunGateway(transport);

    const response = await gateway.start(adminContext, {
      agentId: "agent_1",
      objective: "Summarise usage",
      plan: [{ toolId: "org.members.list", input: { orgId: "org_a" } }],
    });

    expect(calls[0]).toEqual([
      "start",
      {
        orgId: "org_a",
        agentId: "agent_1",
        input: { objective: "Summarise usage" },
        plan: [{ toolId: "org.members.list", input: { orgId: "org_a" } }],
        planner: { mode: "caller" },
      },
    ]);
    expect(response.phase).toBe("AWAITING_APPROVAL");
    expect(response.pendingApproval?.approvalId).toBe("apr_1");
    expect(pendingApproval({
      approvals: [
        {
          approvalId: "apr_1",
          stepIndex: 0,
          toolId: "org.members.list",
          status: "pending",
          expiresAt: null,
        },
      ],
    })?.requirement?.requiresApproval).toBe(true);
  });

  it("approve → completed, with the note forwarded", async () => {
    const { transport, calls } = fakeTransport();
    const gateway = createAgentRunGateway(transport);

    const ack = await gateway.approve(adminContext, {
      runId: "run_1",
      approvalId: "apr_1",
      decision: "approve",
      note: "checked the roster",
    });

    expect(calls[0]).toEqual([
      "approve",
      { runId: "run_1", approvalId: "apr_1", decision: "approve", note: "checked the roster" },
    ]);
    expect(ack.phase).toBe("COMPLETED");
    expect(phaseView(ack.phase as RunPhase).terminal).toBe(true);
    expect(phaseView(ack.phase as RunPhase).status).toBe("completed");
  });

  it("deny → REJECTED (persisted failed) and the operator sees the denial", async () => {
    const { transport, calls } = fakeTransport();
    const gateway = createAgentRunGateway(transport);

    const ack = await gateway.approve(adminContext, {
      runId: "run_1",
      approvalId: "apr_1",
      decision: "deny",
      note: "not this quarter",
    });

    expect(calls[0]?.[0]).toBe("approve");
    expect(ack.phase).toBe("REJECTED");
    expect(phaseView(ack.phase as RunPhase).status).toBe("failed");
    expect(phaseView(ack.phase as RunPhase).tone).toBe("danger");
  });

  it("refuses approvals from non-admins before the round trip", async () => {
    const { transport, calls } = fakeTransport();
    const gateway = createAgentRunGateway(transport);

    await expect(
      gateway.approve(memberContext, {
        runId: "run_1",
        approvalId: "apr_1",
        decision: "approve",
      }),
    ).rejects.toMatchObject({ code: "AUTH_DENIED" });
    expect(calls).toHaveLength(0);
  });

  it("propagates a server denial as AGENT_PERMISSION_DENIED without retrying", async () => {
    const transport: AgentTransport = {
      start: async () => {
        throw new AurelithError("AGENT_PERMISSION_DENIED", {
          context: { reason: "agent_not_active" },
        });
      },
      approve: async () => ({}),
      cancel: async () => ({}),
    };
    const gateway = createAgentRunGateway(transport);
    const start = vi.fn(gateway.start);

    await expect(
      start(adminContext, { agentId: "a", objective: "o", plan: [{ toolId: "usage.summary", input: {} }] }),
    ).rejects.toMatchObject({ code: "AGENT_PERMISSION_DENIED" });
    expect(start).toHaveBeenCalledTimes(1);
  });

  it("cancels with an optional reason", async () => {
    const { transport, calls } = fakeTransport();
    const gateway = createAgentRunGateway(transport);
    await gateway.cancel(memberContext, { runId: "run_1", reason: "wrong objective" });
    expect(calls[0]).toEqual(["cancel", { runId: "run_1", reason: "wrong objective" }]);
  });
});

describe("phase projection", () => {
  it("maps all 15 phases onto the six persisted statuses", () => {
    const phases = Object.keys(PHASE_VIEWS) as RunPhase[];
    expect(phases).toHaveLength(15);
    const statuses = new Set(phases.map((phase) => phaseView(phase).status));
    expect([...statuses].sort()).toEqual(["cancelled", "completed", "failed", "paused", "queued", "running"]);
  });

  it("marks only AWAITING_APPROVAL as an approval gate", () => {
    for (const phase of Object.keys(PHASE_VIEWS) as RunPhase[]) {
      expect(phaseView(phase).awaitingApproval).toBe(phase === "AWAITING_APPROVAL");
    }
  });

  it("treats the five terminal phases as terminal", () => {
    const terminal = (Object.keys(PHASE_VIEWS) as RunPhase[]).filter((phase) => phaseView(phase).terminal);
    expect(terminal.sort()).toEqual(["CANCELLED", "COMPLETED", "FAILED", "REJECTED", "TIMED_OUT"]);
  });

  it("reports denied steps and budget fractions", () => {
    const steps = [
      { index: 0, status: "ok", errorCode: null },
      { index: 1, status: "denied", errorCode: "AGENT_PERMISSION_DENIED" },
    ];
    expect(deniedSteps({ steps })).toEqual([{ index: 1, errorCode: "AGENT_PERMISSION_DENIED" }]);
    expect(
      budgetUsage({
        stepCount: 2,
        toolCallCount: 2,
        limits: { maxSteps: 20, maxWallClockMs: 60_000, maxToolCalls: 20 },
      }),
    ).toEqual({ steps: 0.1, tools: 0.1 });
  });

  it("declares approval on the roster tool only", () => {
    expect(toolRequirement("org.members.list")?.requiresApproval).toBe(true);
    expect(toolRequirement("usage.summary")?.requiresApproval).toBe(false);
    expect(toolRequirement("made.up")).toBeNull();
  });
});
