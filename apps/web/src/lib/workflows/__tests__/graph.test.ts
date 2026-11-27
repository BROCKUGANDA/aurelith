import { describe, expect, it } from "vitest";
import {
  NODE_TYPE_META,
  addNode,
  connect,
  createEmptyDraft,
  deleteEdge,
  deleteNode,
  localPrechecks,
  setEdgeLabel,
  updateNode,
  type WorkflowDraft,
} from "@/lib/workflows/graph";
import { projectRun } from "@/lib/workflows/projection";
import type { WorkflowRunRecord } from "@/lib/workflows/remote";

/** trigger → branch(true)→output, branch(false)→output */
function branchingDraft(): WorkflowDraft {
  let draft = createEmptyDraft();
  draft = addNode(draft, "logic.branch").draft;
  draft = addNode(draft, "output.return").draft;
  const [trigger, branch, output] = draft.nodes;
  if (trigger === undefined || branch === undefined || output === undefined) throw new Error("bad fixture");
  const first = connect(draft, trigger.id, branch.id);
  if (!first.ok) throw new Error(first.error);
  const second = connect(first.draft, branch.id, output.id, "true");
  if (!second.ok) throw new Error(second.error);
  return second.draft;
}

describe("graph reducers", () => {
  it("keeps draft parallelism within the server execution ceiling", () => {
    expect(createEmptyDraft().limits.maxParallel).toBe(8);
  });

  it("adds nodes and deletes them with their edges", () => {
    const draft = branchingDraft();
    expect(draft.nodes).toHaveLength(3);
    expect(draft.edges).toHaveLength(2);

    const branch = draft.nodes[1];
    if (branch === undefined) throw new Error("bad fixture");
    const trimmed = deleteNode(draft, branch.id);
    expect(trimmed.nodes).toHaveLength(2);
    expect(trimmed.edges).toHaveLength(0);
  });

  it("refuses self-edges, duplicates and edges out of a terminal node", () => {
    const draft = branchingDraft();
    const [trigger, branch, output] = draft.nodes;
    if (trigger === undefined || branch === undefined || output === undefined) throw new Error("bad fixture");

    expect(connect(draft, trigger.id, trigger.id).ok).toBe(false);
    expect(connect(draft, branch.id, output.id, "true").ok).toBe(false);
    expect(connect(draft, output.id, trigger.id).ok).toBe(false);
  });

  it("requires true/false labels from a branch and only approved from an approval", () => {
    const draft = createEmptyDraft();
    const withApproval = addNode(draft, "approval.human").draft;
    const withBranch = addNode(withApproval, "logic.branch").draft;
    const [trigger, approval, branch] = withBranch.nodes;
    if (trigger === undefined || approval === undefined || branch === undefined) throw new Error("bad fixture");

    const unlabelledBranch = connect(withBranch, branch.id, trigger.id);
    expect(unlabelledBranch.ok).toBe(false);
    expect(unlabelledBranch.error).toContain("labelled");

    const unlabelledApproval = connect(withBranch, approval.id, trigger.id);
    expect(unlabelledApproval.ok).toBe(false);

    const wrongLabel = connect(withBranch, branch.id, trigger.id, "approved" as never);
    expect(wrongLabel.ok).toBe(false);

    const valid = connect(withBranch, branch.id, trigger.id, "false");
    expect(valid.ok).toBe(true);

    const deniedApproval = connect(withBranch, approval.id, trigger.id, "denied");
    expect(deniedApproval.ok).toBe(false);
  });

  it("labels are editable and edges deletable", () => {
    const draft = branchingDraft();
    const edge = draft.edges[1];
    if (edge === undefined) throw new Error("bad fixture");
    const relabelled = setEdgeLabel(draft, edge.id, "false");
    expect(relabelled.edges[1]?.label).toBe("false");
    expect(deleteEdge(relabelled, edge.id).edges).toHaveLength(1);
  });

  it("updates node config immutably", () => {
    const draft = branchingDraft();
    const branch = draft.nodes[1];
    if (branch === undefined) throw new Error("bad fixture");
    const updated = updateNode(draft, branch.id, {
      config: { condition: { left: { type: "path", path: "a" }, op: "exists" } },
    });
    expect(updated.nodes[1]?.config).not.toBe(branch.config);
    expect(draft.nodes[1]?.config).toBe(branch.config);
  });
});

describe("local pre-checks (convenience only)", () => {
  it("reports missing output, branch edges and approval TTL", () => {
    let draft = createEmptyDraft();
    draft = addNode(draft, "logic.branch").draft;
    draft = addNode(draft, "approval.human").draft;
    const branch = draft.nodes[1];
    const approval = draft.nodes[2];
    if (branch === undefined || approval === undefined) throw new Error("bad fixture");

    const codes = localPrechecks(draft).map((issue) => issue.code);
    expect(codes).toContain("no_output_node");
    expect(codes).toContain("branch_edges");
    expect(codes).toContain("approval_edges");

    const withoutTtl = updateNode(draft, approval.id, { config: { ttlMs: 30_000 } });
    expect(localPrechecks(withoutTtl).map((issue) => issue.code)).toContain("approval_ttl");
  });

  it("passes a well-formed graph", () => {
    const draft = branchingDraft();
    const withSecondEdge = connect(draft, draft.nodes[1]?.id ?? "", draft.nodes[2]?.id ?? "", "false");
    expect(withSecondEdge.ok).toBe(true);
    expect(localPrechecks(withSecondEdge.draft).map((issue) => issue.code)).not.toContain("branch_edges");
  });

  it("knows which nodes are entry and terminal", () => {
    expect(NODE_TYPE_META["trigger.manual"].entry).toBe(true);
    expect(NODE_TYPE_META["output.return"].terminal).toBe(true);
    expect(NODE_TYPE_META["approval.human"].requiresApproval).toBe(true);
  });
});

describe("run projection", () => {
  const draft = branchingDraft();
  const [trigger, branch, output] = draft.nodes;
  if (trigger === undefined || branch === undefined || output === undefined) throw new Error("bad fixture");

  const run: WorkflowRunRecord = {
    id: "run_1",
    orgId: "org_1",
    workflowId: "wf_1",
    workflowVersionId: "ver_1",
    status: "paused",
    phase: "AWAITING_APPROVAL",
    inputs: {},
    nodeStates: {
      [output.id]: { status: "pending", attempts: 0, startedAtMs: null, endedAtMs: null, durationMs: null, outputSummary: null, errorCode: null, approvalId: null },
      [trigger.id]: { status: "succeeded", attempts: 1, startedAtMs: 1_000, endedAtMs: 1_050, durationMs: 50, outputSummary: "ok", errorCode: null, approvalId: null },
      [branch.id]: { status: "awaiting_approval", attempts: 2, startedAtMs: 1_050, endedAtMs: null, durationMs: null, outputSummary: null, errorCode: null, approvalId: "apr_1" },
    },
    stepCount: 2,
    errorCode: null,
    approvals: [
      { approvalId: "apr_1", nodeId: branch.id, status: "pending", requestedAt: null, expiresAtMs: 99_000, decidedBy: null, note: null },
    ],
    startedAtMs: 1_000,
    endedAtMs: null,
    errorMessage: null,
  };

  it("orders nodes by the draft and counts states", () => {
    const projection = projectRun({ run, draft, nowMs: 6_000 });
    expect(projection.nodes.map((node) => node.nodeId)).toEqual([trigger.id, branch.id, output.id]);
    expect(projection.counts.succeeded).toBe(1);
    expect(projection.counts.awaiting_approval).toBe(1);
    expect(projection.nodes[0]?.durationMs).toBe(50);
    expect(projection.stepsUsed).toBe(2);
    expect(projection.stepBudget).toBe(draft.limits.maxSteps);
    expect(projection.elapsedMs).toBe(5_000);
    expect(projection.terminal).toBe(false);
  });

  it("surfaces the pending approval with its expiry", () => {
    const projection = projectRun({ run, draft, nowMs: 6_000 });
    expect(projection.pendingApproval).toEqual({
      nodeId: branch.id,
      approvalId: "apr_1",
      expiresAtMs: 99_000,
    });
  });

  it("marks terminal runs and stops counting elapsed at endedAt", () => {
    const terminalRun: WorkflowRunRecord = {
      ...run,
      status: "completed",
      phase: "COMPLETED",
      endedAtMs: 9_000,
      approvals: [{ ...run.approvals[0]!, status: "approved" }],
    };
    const projection = projectRun({ run: terminalRun, draft, nowMs: 60_000 });
    expect(projection.terminal).toBe(true);
    expect(projection.elapsedMs).toBe(8_000);
    expect(projection.pendingApproval).toBeNull();
  });
});
