/**
 * Workflows end-to-end against the Firestore emulator.
 *
 * Covers validation, publishing (immutable version + pointer), execution,
 * approval parking/resume, cancellation and the auth/entitlement gates.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { CallableRequest } from "firebase-functions/v2/https";
import { getDb } from "../../src/lib/firebase";
import {
  approveWorkflowStep,
  cancelWorkflowRun,
  publishWorkflow,
  startRun,
  startWorkflowRun,
  validateWorkflow,
} from "../../src/workflows/callables";
import { shouldStartScheduledRun } from "../../src/workflows/lease";
import { NODE_EXECUTORS } from "../../src/workflows/executors";
import type { WorkflowDefinition } from "../../src/workflows/types";

const ORG = "org-wf";
const ADMIN = "admin-wf";
const MEMBER = "member-wf";

const db = () => getDb();

function call(data: unknown, uid: string): CallableRequest<unknown> {
  return {
    data,
    auth: {
      uid,
      token: { sub: uid, email: `${uid}@example.com`, email_verified: true },
      rawToken: "test-token",
    },
    rawRequest: { header: () => undefined, ip: "127.0.0.1" },
  } as unknown as CallableRequest<unknown>;
}

function wireCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("details" in error)) return undefined;
  const details = error.details;
  if (typeof details !== "object" || details === null || !("code" in details)) return undefined;
  return typeof details.code === "string" ? details.code : undefined;
}

async function expectFailure(promise: Promise<unknown>, code: string): Promise<void> {
  let caught: unknown;
  try {
    await promise;
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeDefined();
  expect(wireCode(caught)).toBe(code);
}

function simpleDraft(): Record<string, unknown> {
  return {
    name: "Echo workflow",
    trigger: "manual",
    nodes: [
      { id: "start", type: "trigger.manual", config: {} },
      { id: "out", type: "output.return", config: {} },
    ],
    edges: [{ from: "start", to: "out" }],
    limits: { maxNodes: 40, maxSteps: 20, maxWallClockMs: 60_000, maxParallel: 4 },
  };
}

function approvalDraft(): Record<string, unknown> {
  return {
    name: "Approval workflow",
    trigger: "manual",
    nodes: [
      { id: "start", type: "trigger.manual", config: {} },
      { id: "gate", type: "approval.human", config: { ttlMs: 120_000 } },
      { id: "out", type: "output.return", config: {} },
    ],
    edges: [
      { from: "start", to: "gate" },
      { from: "gate", to: "out", label: "approved" },
    ],
    limits: { maxNodes: 40, maxSteps: 20, maxWallClockMs: 60_000, maxParallel: 4 },
  };
}

async function wipe(): Promise<void> {
  const ref = db();
  for (const collection of [
    "organizations",
    "users",
    "workflows",
    "workflow_versions",
    "workflow_runs",
    "usage_events",
    "entitlements",
    "notifications",
    "audit_events",
    "rate_limits",
  ]) {
    const snap = await ref.collection(collection).get();
    await Promise.all(snap.docs.map((doc) => ref.recursiveDelete(doc.ref)));
  }
}

async function seed(): Promise<void> {
  const now = new Date();
  await db().collection("organizations").doc(ORG).set({
    name: "Workflow Org",
    slug: "workflow-org",
    status: "active",
    ownerUid: ADMIN,
    usageCounters: {},
    createdAt: now,
    updatedAt: now,
  });
  for (const [uid, roleIds] of [
    [ADMIN, ["org.owner"]],
    [MEMBER, ["org.member"]],
  ] as const) {
    await db().collection("organizations").doc(ORG).collection("memberships").doc(uid).set({
      uid,
      orgId: ORG,
      roleIds,
      status: "active",
      createdAt: now,
      updatedAt: now,
    });
    await db().collection("users").doc(uid).set({
      uid,
      email: `${uid}@example.com`,
      status: "active",
      notificationPrefs: {},
      createdAt: now,
      updatedAt: now,
    });
  }
  await db().collection("entitlements").doc("ent-workflows-execute").set({
    entitlementId: "ent-workflows-execute",
    key: "workflows.execute",
    scope: "org",
    orgId: ORG,
    status: "active",
    createdAt: now,
    updatedAt: now,
  });
}

async function createWorkflow(workflowId: string, draft: Record<string, unknown>): Promise<void> {
  const now = new Date();
  await db().collection("workflows").doc(workflowId).set({
    workflowId,
    orgId: ORG,
    name: String(draft["name"] ?? "workflow"),
    status: "draft",
    draft,
    publishedVersion: 0,
    createdBy: ADMIN,
    createdAt: now,
    updatedAt: now,
  });
}

beforeAll(() => {
  expect(process.env["FIRESTORE_EMULATOR_HOST"]).toBeDefined();
});

beforeEach(async () => {
  await wipe();
  await seed();
});

afterAll(async () => {
  await wipe();
});

describe("validation + publishing", () => {
  it("returns violations without saving anything", async () => {
    const result = z
      .object({ valid: z.boolean(), violations: z.array(z.object({ code: z.string(), message: z.string() })) })
      .parse(
        await validateWorkflow.run(
          call(
            {
              orgId: ORG,
              definition: {
                ...simpleDraft(),
                nodes: [{ id: "start", type: "trigger.manual", config: {} }],
                edges: [],
              },
            },
            MEMBER,
          ),
        ),
      );
    expect(result.valid).toBe(false);
    expect(result.violations.map((violation) => violation.code)).toContain("no_output_node");
  });

  it("publishes an immutable version and moves the pointer", async () => {
    await createWorkflow("wf-1", simpleDraft());
    const published = z
      .object({ versionId: z.string(), version: z.number(), trigger: z.string() })
      .parse(await publishWorkflow.run(call({ workflowId: "wf-1" }, ADMIN)));

    expect(published.version).toBe(1);
    expect(published.trigger).toBe("manual");

    const workflow = await db().collection("workflows").doc("wf-1").get();
    expect(workflow.get("status")).toBe("published");
    expect(workflow.get("publishedVersionId")).toBe(published.versionId);

    const version = await db().collection("workflow_versions").doc(published.versionId).get();
    expect(version.get("immutable")).toBe(true);
    expect(version.get("version")).toBe(1);

    // Republish creates version 2; the old version is untouched.
    const second = z
      .object({ version: z.number(), versionId: z.string() })
      .parse(await publishWorkflow.run(call({ workflowId: "wf-1" }, ADMIN)));
    expect(second.version).toBe(2);
    expect(second.versionId).not.toBe(published.versionId);
  });

  it("persists a webhook secret reference from the published trigger", async () => {
    await createWorkflow("wf-webhook", {
      ...simpleDraft(),
      trigger: "webhook",
      nodes: [
        { id: "start", type: "trigger.webhook", config: { secretRef: "projects/demo/secrets/workflow/versions/1" } },
        { id: "out", type: "output.return", config: {} },
      ],
    });
    await publishWorkflow.run(call({ workflowId: "wf-webhook" }, ADMIN));
    const workflow = await db().collection("workflows").doc("wf-webhook").get();
    expect(workflow.get("secretRef")).toBe("projects/demo/secrets/workflow/versions/1");
  });

  it("refuses to publish an invalid draft and to publish as a member", async () => {
    await createWorkflow("wf-bad", { ...simpleDraft(), edges: [] });
    await expectFailure(publishWorkflow.run(call({ workflowId: "wf-bad" }, ADMIN)), "WORKFLOW_INVALID");
    await createWorkflow("wf-1", simpleDraft());
    await expectFailure(publishWorkflow.run(call({ workflowId: "wf-1" }, MEMBER)), "AUTH_DENIED");
  });
});

describe("execution", () => {
  async function published(workflowId: string, draft: Record<string, unknown>): Promise<string> {
    await createWorkflow(workflowId, draft);
    const result = z
      .object({ versionId: z.string() })
      .parse(await publishWorkflow.run(call({ workflowId }, ADMIN)));
    return result.versionId;
  }

  it("runs a published workflow and records node state", async () => {
    const versionId = await published("wf-run", simpleDraft());
    const started = z
      .object({ runId: z.string(), status: z.string(), phase: z.string() })
      .parse(await startWorkflowRun.run(call({ workflowId: "wf-run", inputs: { x: 1 } }, MEMBER)));

    expect(started).toMatchObject({ status: "completed", phase: "COMPLETED" });

    const run = await db().collection("workflow_runs").doc(started.runId).get();
    expect(run.get("orgId")).toBe(ORG);
    expect(run.get("workflowVersionId")).toBe(versionId);
    expect(run.get("status")).toBe("completed");
    const nodeStates = run.get("nodeStates") as Record<string, { status: string }>;
    expect(nodeStates["start"]?.status).toBe("succeeded");
    expect(nodeStates["out"]?.status).toBe("succeeded");
    const metered = await db().collection("usage_events").where("metric", "==", "workflow.runs").get();
    expect(metered.size).toBe(1);
  });

  it("parks on approval and resumes after approval", async () => {
    await published("wf-approve", approvalDraft());
    const started = z
      .object({
        runId: z.string(),
        status: z.string(),
        pendingApproval: z.object({ nodeId: z.string(), approvalId: z.string() }).optional(),
      })
      .parse(await startWorkflowRun.run(call({ workflowId: "wf-approve", inputs: {} }, MEMBER)));

    expect(started.status).toBe("paused");
    expect(started.pendingApproval?.nodeId).toBe("gate");

    const resumed = z
      .object({ status: z.string(), phase: z.string() })
      .parse(
        await approveWorkflowStep.run(
          call({ runId: started.runId, nodeId: "gate", decision: "approve" }, ADMIN),
        ),
      );
    expect(resumed).toMatchObject({ status: "completed", phase: "COMPLETED" });

    const run = await db().collection("workflow_runs").doc(started.runId).get();
    expect(run.get("status")).toBe("completed");
    const approvals = run.get("approvals") as Array<Record<string, unknown>>;
    expect(approvals.some((entry) => entry["status"] === "approved")).toBe(true);

    // The approval request notified admins.
    const notifications = await db().collection("notifications").where("orgId", "==", ORG).get();
    expect(notifications.docs.map((doc) => doc.get("kind"))).toContain("approval_requested");
  });

  it("requires workflows.execute to approve a paused run", async () => {
    await published("wf-approve-ent", approvalDraft());
    const started = z.object({ runId: z.string() })
      .parse(await startWorkflowRun.run(call({ workflowId: "wf-approve-ent", inputs: {} }, MEMBER)));
    await db().collection("entitlements").doc("ent-workflows-execute").delete();

    await expectFailure(
      approveWorkflowStep.run(call({ runId: started.runId, nodeId: "gate", decision: "approve" }, ADMIN)),
      "ENTITLEMENT_DENIED",
    );
    const run = await db().collection("workflow_runs").doc(started.runId).get();
    expect(run.get("status")).toBe("paused");
    expect((run.get("approvals") as Array<Record<string, unknown>>)[0]?.["status"]).toBe("pending");
  });

  it("claims a paused run once when two approvals compete", async () => {
    await published("wf-approve-race", approvalDraft());
    const started = z.object({ runId: z.string() })
      .parse(await startWorkflowRun.run(call({ workflowId: "wf-approve-race", inputs: {} }, MEMBER)));
    const results = await Promise.all([
      approveWorkflowStep.run(call({ runId: started.runId, nodeId: "gate", decision: "approve" }, ADMIN)),
      approveWorkflowStep.run(call({ runId: started.runId, nodeId: "gate", decision: "approve" }, ADMIN)),
    ]);
    expect(results.filter((result) => (result as { duplicate?: boolean }).duplicate === true)).toHaveLength(1);
    const run = await db().collection("workflow_runs").doc(started.runId).get();
    expect(run.get("status")).toBe("completed");
    const finished = await db().collection("audit_events")
      .where("action", "==", "workflow.run.finished").get();
    expect(finished.size).toBe(1);
  });

  it("keeps approval and denial atomic when decisions compete", async () => {
    await published("wf-decision-race", approvalDraft());
    const started = z.object({ runId: z.string() })
      .parse(await startWorkflowRun.run(call({ workflowId: "wf-decision-race", inputs: {} }, MEMBER)));
    const results = await Promise.all([
      approveWorkflowStep.run(call({ runId: started.runId, nodeId: "gate", decision: "approve" }, ADMIN)),
      approveWorkflowStep.run(call({ runId: started.runId, nodeId: "gate", decision: "deny" }, ADMIN)),
    ]);
    expect(results.filter((result) => (result as { duplicate?: boolean }).duplicate === true)).toHaveLength(1);
    const run = await db().collection("workflow_runs").doc(started.runId).get();
    const approval = (run.get("approvals") as Array<Record<string, unknown>>)[0];
    expect([run.get("status"), approval?.["status"]]).toEqual(
      run.get("status") === "completed" ? ["completed", "approved"] : ["rejected", "denied"],
    );
  });

  it("preserves cancellation when an in-flight workflow finalizes", async () => {
    const versionId = await published("wf-cancel-finalize", simpleDraft());
    const runId = "wf-run-cancel-finalize";
    await db().collection("workflow_runs").doc(runId).set({
      orgId: ORG,
      workflowId: "wf-cancel-finalize",
      workflowVersionId: versionId,
      status: "running",
      phase: null,
      inputs: {},
      nodeStates: {
        start: { status: "succeeded", attempts: 1 },
        out: { status: "pending", attempts: 0 },
      },
      approvals: [],
      startedAt: new Date(),
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    let entered!: () => void;
    let release!: () => void;
    const executorEntered = new Promise<void>((resolve) => { entered = resolve; });
    const executorRelease = new Promise<void>((resolve) => { release = resolve; });
    const executor = vi.spyOn(NODE_EXECUTORS, "output.return")
      .mockImplementation(async () => {
        entered();
        await executorRelease;
        return { ok: true };
      });
    try {
      const finalizing = startRun({
        orgId: ORG,
        workflowId: "wf-cancel-finalize",
        workflowVersionId: versionId,
        definition: simpleDraft() as unknown as WorkflowDefinition,
        inputs: {},
        trigger: { type: "manual", id: MEMBER },
        actorUid: MEMBER,
        actorRoleIds: ["org.member"],
        correlationId: "corr-cancel-finalize",
        nowMs: Date.now(),
        runId,
      });
      await executorEntered;
      await cancelWorkflowRun.run(call({ runId, reason: "stop before completion" }, MEMBER));
      release();
      const result = await finalizing;
      expect(result.phase).toBe("CANCELLED");
      const run = await db().collection("workflow_runs").doc(runId).get();
      expect(run.get("status")).toBe("cancelled");
      expect(run.get("phase")).toBe("CANCELLED");
      expect(run.get("cancelReason")).toBe("stop before completion");
    } finally {
      release();
      executor.mockRestore();
    }
  });

  it("rejects on a denied approval", async () => {
    await published("wf-deny", approvalDraft());
    const started = z
      .object({ runId: z.string() })
      .parse(await startWorkflowRun.run(call({ workflowId: "wf-deny", inputs: {} }, MEMBER)));
    const denied = z
      .object({ status: z.string(), phase: z.string() })
      .parse(
        await approveWorkflowStep.run(
          call({ runId: started.runId, nodeId: "gate", decision: "deny" }, ADMIN),
        ),
      );
    expect(denied).toMatchObject({ status: "rejected", phase: "REJECTED" });
  });

  it("returns the existing decision for a repeated approval (idempotent)", async () => {
    await published("wf-approve-twice", approvalDraft());
    const started = z
      .object({ runId: z.string() })
      .parse(await startWorkflowRun.run(call({ workflowId: "wf-approve-twice", inputs: {} }, MEMBER)));

    const first = z.object({ status: z.string(), phase: z.string(), duplicate: z.boolean().optional() }).parse(
      await approveWorkflowStep.run(call({ runId: started.runId, nodeId: "gate", decision: "approve" }, ADMIN)),
    );
    expect(first.status).toBe("completed");

    const second = z
      .object({ status: z.string(), phase: z.string(), decision: z.string(), duplicate: z.boolean() })
      .parse(await approveWorkflowStep.run(call({ runId: started.runId, nodeId: "gate", decision: "approve" }, ADMIN)));
    expect(second).toMatchObject({
      status: "completed",
      phase: "COMPLETED",
      decision: "approved",
      duplicate: true,
    });

    // A contradicting retry still reads back the recorded decision.
    const conflicting = z
      .object({ decision: z.string(), duplicate: z.boolean() })
      .parse(await approveWorkflowStep.run(call({ runId: started.runId, nodeId: "gate", decision: "deny" }, ADMIN)));
    expect(conflicting).toEqual({ decision: "approved", duplicate: true });
  });

  it("expires an approval as TIMED_OUT (not REJECTED) and audits it", async () => {
    await published("wf-expire", approvalDraft());
    const started = z
      .object({ runId: z.string() })
      .parse(await startWorkflowRun.run(call({ workflowId: "wf-expire", inputs: {} }, MEMBER)));

    const runRef = db().collection("workflow_runs").doc(started.runId);
    const current = await runRef.get();
    const approvals = (current.get("approvals") as Array<Record<string, unknown>>).map((entry) => ({
      ...entry,
      expiresAtMs: Date.now() - 1_000,
    }));
    await runRef.update({ approvals });

    await expectFailure(
      approveWorkflowStep.run(call({ runId: started.runId, nodeId: "gate", decision: "approve" }, ADMIN)),
      "AGENT_TIMEOUT",
    );

    const expired = await runRef.get();
    expect(expired.get("status")).toBe("timed_out");
    expect(expired.get("phase")).toBe("TIMED_OUT");
    expect(expired.get("errorCode")).toBe("AGENT_TIMEOUT");
    const audit = await db()
      .collection("audit_events")
      .where("orgId", "==", ORG)
      .where("action", "==", "workflow.run.approval_expired")
      .get();
    expect(audit.empty).toBe(false);
  });

  it("cancels a paused run and refuses further approvals", async () => {
    await published("wf-cancel", approvalDraft());
    const started = z
      .object({ runId: z.string() })
      .parse(await startWorkflowRun.run(call({ workflowId: "wf-cancel", inputs: {} }, MEMBER)));
    const cancelled = z
      .object({ status: z.string(), alreadyTerminal: z.boolean() })
      .parse(await cancelWorkflowRun.run(call({ runId: started.runId, reason: "nope" }, MEMBER)));
    expect(cancelled).toMatchObject({ status: "cancelled", alreadyTerminal: false });

    await expectFailure(
      approveWorkflowStep.run(call({ runId: started.runId, nodeId: "gate", decision: "approve" }, ADMIN)),
      "SYNC_CONFLICT",
    );
  });

  it("charges both the user and org rate-limit buckets before running (V0)", async () => {
    await published("wf-limits", simpleDraft());
    await startWorkflowRun.run(call({ workflowId: "wf-limits", inputs: {} }, MEMBER));

    const userBucket = await db().collection("rate_limits").doc(`u_workflow.start_${MEMBER}`).get();
    const orgBucket = await db().collection("rate_limits").doc(`o_workflow.start_${ORG}`).get();
    expect(userBucket.exists).toBe(true);
    expect(orgBucket.exists).toBe(true);
    // workflow.start: 10/min per user, 100/min per org.
    expect(userBucket.get("capacity")).toBe(10);
    expect(userBucket.get("tokens") as number).toBeLessThan(10);
    expect(orgBucket.get("capacity")).toBe(100);
    expect(orgBucket.get("tokens") as number).toBeLessThan(100);

    const before = orgBucket.get("tokens") as number;
    await startWorkflowRun.run(call({ workflowId: "wf-limits", inputs: {} }, MEMBER));
    const after = await db().collection("rate_limits").doc(`o_workflow.start_${ORG}`).get();
    expect(after.get("tokens") as number).toBeLessThan(before);
  });

  it("renews the schedule lease after each node and blocks the next tick (D4)", async () => {
    const workflowId = "wf-lease";
    const staleLease = Date.now() - 1_000;
    await db()
      .collection("workflows")
      .doc(workflowId)
      .set({
        orgId: ORG,
        createdBy: MEMBER,
        status: "published",
        publishedVersionId: "v-lease",
        schedule: {
          intervalMinutes: 5,
          nextRunAt: new Date(Date.now() - 60_000),
          lockedUntil: new Date(staleLease),
          lockedUntilMs: staleLease,
        },
      });
    await db().collection("workflow_versions").doc("v-lease").set({
      orgId: ORG,
      workflowId,
      version: 1,
      graph: simpleDraft(),
      immutable: true,
    });

    const result = await startRun({
      orgId: ORG,
      workflowId,
      workflowVersionId: "v-lease",
      definition: simpleDraft() as unknown as WorkflowDefinition,
      inputs: {},
      trigger: { type: "schedule", id: workflowId },
      actorUid: "system:scheduler",
      actorRoleIds: [],
      correlationId: "corr-lease",
      nowMs: Date.now(),
      lease: { workflowId },
    });
    expect(result.phase).toBe("COMPLETED");

    const snap = await db().collection("workflows").doc(workflowId).get();
    const schedule = snap.get("schedule") as Record<string, unknown>;
    const lockedUntilMs = schedule["lockedUntilMs"];
    expect(typeof lockedUntilMs).toBe("number");
    expect(lockedUntilMs as number).toBeGreaterThan(Date.now());
    expect(
      shouldStartScheduledRun({
        nextRunAtMs: Date.now() - 1,
        lockedUntilMs: lockedUntilMs as number,
        nowMs: Date.now(),
      }),
    ).toBe(false);

    // The run document was created before execution and holds per-node state.
    const run = await db().collection("workflow_runs").doc(result.runId).get();
    expect(run.get("status")).toBe("completed");
    const states = run.get("nodeStates") as Record<string, { status: string }>;
    expect(states["start"]?.status).toBe("succeeded");
    expect(states["out"]?.status).toBe("succeeded");
  });

  it("requires the workflows.execute entitlement", async () => {
    await published("wf-ent", simpleDraft());
    await db().collection("entitlements").doc("ent-workflows-execute").delete();
    await expectFailure(
      startWorkflowRun.run(call({ workflowId: "wf-ent", inputs: {} }, MEMBER)),
      "ENTITLEMENT_DENIED",
    );
  });

  it("refuses a non-member", async () => {
    await published("wf-nm", simpleDraft());
    await expectFailure(
      startWorkflowRun.run(call({ workflowId: "wf-nm", inputs: {} }, "stranger-wf")),
      "AUTH_DENIED",
    );
  });
});
