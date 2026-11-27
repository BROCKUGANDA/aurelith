/**
 * Agent-run callables against the Firestore emulator.
 *
 * Covers the contract-facing behaviour: run documents in the documented shape,
 * the approval gate (pause → approve/deny), cancellation, budgets and
 * entitlement/membership gating. Tool execution is real (the two builtin tools).
 *
 * Run: npm run test:integration
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import type { CallableRequest } from "firebase-functions/v2/https";
import { getDb } from "../../src/lib/firebase";
import { approveAgentRunStep, cancelAgentRun, startAgentRun } from "../../src/modules/agent-runs";
import { currentPeriod } from "../../src/lib/usage-ledger";

const ORG = "org-a";
const OTHER_ORG = "org-b";
const MEMBER = "member-1";
const ADMIN = "admin-1";
const STRANGER = "stranger-1";
const AGENT = "agent-a";

function call(data: unknown, uid?: string): CallableRequest<unknown> {
  const envelope: Record<string, unknown> = {
    data,
    rawRequest: { header: () => undefined, ip: "127.0.0.1" },
  };
  if (uid !== undefined) {
    envelope["auth"] = {
      uid,
      token: { sub: uid, email: `${uid}@example.com`, email_verified: true },
      rawToken: "test-token",
    };
  }
  return envelope as unknown as CallableRequest<unknown>;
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
  expect(caught, "expected the call to be rejected").toBeDefined();
  expect(wireCode(caught)).toBe(code);
}

const runResult = z.object({
  runId: z.string(),
  status: z.string(),
  phase: z.string(),
  stepCount: z.number(),
  toolCallCount: z.number(),
  cancelled: z.boolean(),
  errorCode: z.string().optional(),
  pendingApproval: z.object({ approvalId: z.string(), stepIndex: z.number() }).optional(),
});

const start = (data: unknown, uid = MEMBER) => {
  const payload = typeof data === "object" && data !== null
    ? { planner: { mode: "caller" }, ...data }
    : data;
  return startAgentRun.run(call(payload, uid)).then((value) => runResult.parse(value));
};

const db = () => getDb();

async function seed(options: { agentsExecute?: boolean; membersEntitlement?: boolean; knowledgeRead?: boolean; integrationsConnect?: boolean } = {}) {
  const now = new Date();
  const period = currentPeriod(now.getTime());

  await db().collection("organizations").doc(ORG).set({
    orgId: ORG,
    name: "Alpha",
    slug: "alpha",
    ownerUid: ADMIN,
    plan: "pro",
    status: "active",
    usageCounters: { [period]: { "inference.tokens": 250 } },
    usageUpdatedAt: now,
    createdAt: now,
    updatedAt: now,
  });

  for (const [uid, roleIds] of [
    [MEMBER, ["org.member"]],
    [ADMIN, ["org.admin"]],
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
      status: "active",
      plan: "pro",
      usageCounters: {},
      createdAt: now,
      updatedAt: now,
    });
  }

  await db().collection("organizations").doc(OTHER_ORG).set({
    orgId: OTHER_ORG,
    name: "Beta",
    slug: "beta",
    ownerUid: STRANGER,
    plan: "pro",
    status: "active",
    usageCounters: {},
    createdAt: now,
    updatedAt: now,
  });
  await db().collection("organizations").doc(OTHER_ORG).collection("memberships").doc(STRANGER).set({
    uid: STRANGER,
    orgId: OTHER_ORG,
    roleIds: ["org.owner"],
    status: "active",
  });

  await db().collection("agents").doc(AGENT).set({
    orgId: ORG,
    name: "Ops agent",
    status: "active",
    enabled: true,
    config: { toolPermissions: ["usage.summary", "org.members.list", "knowledge.retrieve", "documents.summarize", "integration.webhook.deliver"] },
    createdBy: ADMIN,
    createdAt: now,
    updatedAt: now,
  });
  await db().collection("agents").doc("agent-other").set({
    orgId: OTHER_ORG,
    name: "Other tenant agent",
    status: "active",
    enabled: true,
  });

  if (options.agentsExecute !== false) {
    await db().collection("entitlements").doc("ent-agents-execute").set({
      entitlementId: "ent-agents-execute",
      key: "agents.execute",
      scope: "org",
      orgId: ORG,
      status: "active",
      createdAt: now,
      updatedAt: now,
    });
  }
  if (options.membersEntitlement !== false) {
    await db().collection("entitlements").doc("ent-org-members").set({
      entitlementId: "ent-org-members",
      key: "organization.members",
      scope: "org",
      orgId: ORG,
      status: "active",
      createdAt: now,
      updatedAt: now,
    });
  }
  if (options.knowledgeRead !== false) {
    await db().collection("entitlements").doc("ent-knowledge-read").set({
      entitlementId: "ent-knowledge-read",
      key: "knowledge.read",
      scope: "org",
      orgId: ORG,
      status: "active",
      createdAt: now,
      updatedAt: now,
    });
  }
  if (options.integrationsConnect !== false) {
    await db().collection("entitlements").doc("ent-integrations-connect").set({
      entitlementId: "ent-integrations-connect",
      key: "integrations.connect",
      scope: "org",
      orgId: ORG,
      status: "active",
      createdAt: now,
      updatedAt: now,
    });
  }
  await db().collection("collections").doc("collection-a").set({
    orgId: ORG,
    shares: { [`user_${MEMBER}`]: { access: "view" } },
    egressPolicy: "local-only",
    createdAt: now,
    updatedAt: now,
  });
  await db().collection("documents").doc("doc-a").set({
    orgId: ORG,
    collectionId: "collection-a",
    uploadedBy: MEMBER,
    currentVersion: 1,
    status: "indexed",
    createdAt: now,
    updatedAt: now,
  });
  await db().collection("knowledge_chunks").doc("doc-a:0").set({
    orgId: ORG,
    documentId: "doc-a",
    collectionId: "collection-a",
    version: 1,
    text: "Private policy text for authorized summary.",
    charStart: 0,
    charEnd: 42,
    headingPath: [],
    createdAt: now,
  });
  await db().collection("integrations").doc("integration-a").set({
    orgId: ORG,
    provider: "webhook_out",
    status: "connected",
    events: ["agent.run.failed"],
    config: { url: "https://example.com/webhook" },
    secretRef: "projects/demo/secrets/test/versions/1",
    createdAt: now,
    updatedAt: now,
  });
}

async function wipe(): Promise<void> {
  const dbRef = db();
  for (const collection of [
    "organizations",
    "users",
    "agents",
    "documents",
    "collections",
    "knowledge_chunks",
    "integrations",
    "integration_deliveries",
    "entitlements",
    "agent_runs",
    "audit_events",
    "usage_events",
  ]) {
    const snap = await dbRef.collection(collection).get();
    await Promise.all(snap.docs.map((doc) => dbRef.recursiveDelete(doc.ref)));
  }
}

const usagePlan = [{ toolId: "usage.summary", input: { orgId: ORG } }];
const membersPlan = [{ toolId: "org.members.list", input: { orgId: ORG, pageSize: 10 } }];

beforeAll(async () => {
  expect(process.env["FIRESTORE_EMULATOR_HOST"], "requires the Firestore emulator").toBeDefined();
});

beforeEach(async () => {
  await wipe();
  await seed();
});

afterAll(async () => {
  await wipe();
});

describe("startAgentRun", () => {
  it("executes a permitted plan and stores a contract-shaped run", async () => {
    const result = await start({
      orgId: ORG,
      agentId: AGENT,
      input: { objective: "Show me this month's usage" },
      plan: usagePlan,
    });

    expect(result.status).toBe("completed");
    expect(result.stepCount).toBe(1);
    expect(result.cancelled).toBe(false);

    const run = await db().collection("agent_runs").doc(result.runId).get();
    expect(run.get("orgId")).toBe(ORG);
    expect(run.get("agentId")).toBe(AGENT);
    expect(run.get("status")).toBe("completed");
    expect(run.get("triggeredBy")).toEqual({ type: "user", id: MEMBER });
    expect(run.get("stepCount")).toBe(1);
    expect(run.get("toolCallCount")).toBe(1);
    expect(run.get("verifierVerdict")).toMatchObject({ passed: true });
    expect(run.get("costMinor")).toBe(0);
    expect(run.get("steps")).toHaveLength(1);
    expect(run.get("steps")[0]).toMatchObject({ index: 0, kind: "tool", toolKey: "usage.summary", status: "ok" });
    expect(run.get("approvals")).toEqual([]);
    expect(run.get("endedAt")).not.toBeNull();
    const metered = await db().collection("usage_events").where("metric", "==", "agent.runs").get();
    expect(metered.size).toBe(1);
    // Input hash, never raw input content.
    expect(JSON.stringify(run.get("steps"))).not.toContain("org-a");
  });

  it("executes authorized knowledge retrieval without putting private text in logs", async () => {
    const result = await start({
      orgId: ORG,
      agentId: AGENT,
      input: { objective: "Find policy" },
      plan: [{ toolId: "knowledge.retrieve", input: { orgId: ORG, query: "policy", mode: "lexical" } }],
    });
    expect(result.status).toBe("completed");
    const run = await db().collection("agent_runs").doc(result.runId).get();
    expect(JSON.stringify(run.get("steps"))).not.toContain("Private policy text");
  });

  it("summarizes only caller-readable document chunks", async () => {
    const result = await start({
      orgId: ORG,
      agentId: AGENT,
      input: { objective: "Summarize" },
      plan: [{ toolId: "documents.summarize", input: { orgId: ORG, documentId: "doc-a" } }],
    });
    expect(result.status).toBe("completed");
    const run = await db().collection("agent_runs").doc(result.runId).get();
    expect(JSON.stringify(run.get("steps"))).not.toContain("Private policy text");
  });

  it("denies knowledge tools without the entitlement", async () => {
    await wipe();
    await seed({ knowledgeRead: false });
    const result = await start({
      orgId: ORG,
      agentId: AGENT,
      input: { objective: "Find policy" },
      plan: [{ toolId: "knowledge.retrieve", input: { orgId: ORG, query: "policy", mode: "lexical" } }],
    });
    expect(result.phase).toBe("REJECTED");
    expect(result.toolCallCount).toBe(0);
  });

  it("pauses at an approval-gated tool and executes nothing else", async () => {
    const result = await start(
      {
        orgId: ORG,
        agentId: AGENT,
        input: { objective: "Export the member directory" },
        plan: membersPlan,
      },
      ADMIN,
    );

    expect(result.status).toBe("paused");
    expect(result.phase).toBe("AWAITING_APPROVAL");
    expect(result.pendingApproval?.stepIndex).toBe(0);
    expect(result.stepCount).toBe(0);

    const run = await db().collection("agent_runs").doc(result.runId).get();
    const approvals = run.get("approvals") as Array<Record<string, unknown>>;
    expect(approvals).toHaveLength(1);
    expect(approvals[0]).toMatchObject({ stepIndex: 0, status: "pending", toolId: "org.members.list" });
    expect(approvals[0]?.["expiresAt"]).toBeDefined();
  });

  it("queues an approved webhook once for a stable source id", async () => {
    const payload = {
      orgId: ORG,
      agentId: AGENT,
      input: { objective: "Deliver" },
      plan: [{
        toolId: "integration.webhook.deliver",
        input: { orgId: ORG, event: "agent.run.failed", sourceId: "stable-source", data: { runId: "r1" } },
      }],
    };
    const first = await start(payload, ADMIN);
    expect(first.phase).toBe("AWAITING_APPROVAL");
    await approveAgentRunStep.run(call({
      runId: first.runId,
      approvalId: first.pendingApproval?.approvalId,
      decision: "approve",
    }, ADMIN));
    const second = await start(payload, ADMIN);
    await approveAgentRunStep.run(call({
      runId: second.runId,
      approvalId: second.pendingApproval?.approvalId,
      decision: "approve",
    }, ADMIN));
    const deliveries = await db().collection("integration_deliveries").get();
    expect(deliveries.size).toBe(1);
    expect(deliveries.docs[0]?.get("status")).toBe("pending");
  });

  it("rejects a plan whose steps the caller cannot run", async () => {
    // A plain member cannot run the admin-only directory tool: POLICY_CHECK
    // rejects the whole run before anything executes.
    const result = await start({
      orgId: ORG,
      agentId: AGENT,
      input: { objective: "Directory" },
      plan: membersPlan,
    });
    expect(result.status).toBe("failed");
    expect(result.phase).toBe("REJECTED");
    expect(result.errorCode).toBe("AGENT_PERMISSION_DENIED");
    expect(result.toolCallCount).toBe(0);
  });

  it("requires explicit caller mode and never treats a supplied plan as model output", async () => {
    await expectFailure(
      startAgentRun.run(call({
        orgId: ORG,
        agentId: AGENT,
        input: { objective: "usage" },
        plan: usagePlan,
      }, MEMBER)),
      "DOCUMENT_INVALID",
    );
  });

  it("refuses a model id outside the server-configured planner model", async () => {
    await expectFailure(
      startAgentRun.run(call({
        orgId: ORG,
        agentId: AGENT,
        input: { objective: "usage" },
        planner: { mode: "model", modelId: "expensive-unapproved-model" },
      }, MEMBER)),
      "DOCUMENT_INVALID",
    );
  });

  it("fails honestly when model planning is selected but the provider is disabled", async () => {
    await expectFailure(
      startAgentRun.run(call({
        orgId: ORG,
        agentId: AGENT,
        input: { objective: "usage" },
        planner: { mode: "model" },
      }, MEMBER)),
      "MODEL_UNAVAILABLE",
    );
  });

  it("requires the agents.execute entitlement", async () => {
    await wipe();
    await seed({ agentsExecute: false });
    await expectFailure(
      startAgentRun.run(
        call({ orgId: ORG, agentId: AGENT, input: { objective: "x" }, plan: usagePlan, planner: { mode: "caller" } }, MEMBER),
      ),
      "ENTITLEMENT_DENIED",
    );
  });

  it("refuses a non-member", async () => {
    await expectFailure(
      startAgentRun.run(
        call({ orgId: ORG, agentId: AGENT, input: { objective: "x" }, plan: usagePlan, planner: { mode: "caller" } }, STRANGER),
      ),
      "AUTH_DENIED",
    );
  });

  it("refuses an agent owned by another tenant", async () => {
    await expectFailure(
      startAgentRun.run(
        call({ orgId: ORG, agentId: "agent-other", input: { objective: "x" }, plan: usagePlan, planner: { mode: "caller" } }, MEMBER),
      ),
      "AGENT_PERMISSION_DENIED",
    );
  });

  it("rejects a plan longer than the step budget", async () => {
    await expectFailure(
      startAgentRun.run(
        call(
          {
            orgId: ORG,
            agentId: AGENT,
            input: { objective: "x" },
            plan: [usagePlan[0], usagePlan[0]],
            limits: { maxSteps: 1 },
          },
          MEMBER,
        ),
      ),
      "DOCUMENT_INVALID",
    );
  });

  it("rejects a caller plan that exceeds the tool-call budget before execution", async () => {
    await expectFailure(
      startAgentRun.run(call({
        orgId: ORG,
        agentId: AGENT,
        input: { objective: "two reads" },
        plan: [usagePlan[0], usagePlan[0]],
        planner: { mode: "caller" },
        limits: { maxSteps: 5, maxToolCalls: 1 },
      }, MEMBER)),
      "DOCUMENT_INVALID",
    );
  });
});

describe("approveAgentRunStep", () => {
  async function pausedRun() {
    const started = await start(
      { orgId: ORG, agentId: AGENT, input: { objective: "Directory" }, plan: membersPlan },
      ADMIN,
    );
    const approvalId = started.pendingApproval?.approvalId;
    expect(approvalId).toBeDefined();
    return { runId: started.runId, approvalId: approvalId ?? "" };
  }

  it("resumes and completes the run after approval", async () => {
    const { runId, approvalId } = await pausedRun();
    const resumed = await approveAgentRunStep.run(
      call({ runId, approvalId, decision: "approve", note: "cleared for export" }, ADMIN),
    );
    const parsed = z.object({ runId: z.string(), status: z.string(), phase: z.string() }).parse(resumed);
    expect(parsed).toMatchObject({ status: "completed", phase: "COMPLETED" });

    const run = await db().collection("agent_runs").doc(runId).get();
    expect(run.get("stepCount")).toBe(1);
    const approvals = run.get("approvals") as Array<Record<string, unknown>>;
    expect(approvals[0]).toMatchObject({ status: "approved", decidedBy: ADMIN });
  });

  it("rejects the run on denial", async () => {
    const { runId, approvalId } = await pausedRun();
    const denied = await approveAgentRunStep.run(
      call({ runId, approvalId, decision: "deny" }, ADMIN),
    );
    const parsed = z.object({ status: z.string(), phase: z.string() }).parse(denied);
    expect(parsed).toMatchObject({ status: "failed", phase: "REJECTED" });

    const run = await db().collection("agent_runs").doc(runId).get();
    expect(run.get("stepCount")).toBe(0);
    expect(run.get("errorCode")).toBe("AGENT_PERMISSION_DENIED");
  });

  it("refuses approval from a plain member", async () => {
    const { runId, approvalId } = await pausedRun();
    await expectFailure(
      approveAgentRunStep.run(call({ runId, approvalId, decision: "approve" }, MEMBER)),
      "AUTH_DENIED",
    );
  });

  it("is idempotent once a decision exists", async () => {
    const { runId, approvalId } = await pausedRun();
    await approveAgentRunStep.run(call({ runId, approvalId, decision: "approve" }, ADMIN));
    const again = await approveAgentRunStep.run(
      call({ runId, approvalId, decision: "approve" }, ADMIN),
    );
    const parsed = z
      .object({ alreadyDecided: z.boolean().optional(), status: z.string() })
      .parse(again);
    // Retried decision reports the existing verdict, and the run stays completed.
    expect(parsed).toMatchObject({ alreadyDecided: true, status: "completed" });
  });

  it("claims a run once when two approvals compete", async () => {
    const { runId, approvalId } = await pausedRun();
    const results = await Promise.all([
      approveAgentRunStep.run(call({ runId, approvalId, decision: "approve" }, ADMIN)),
      approveAgentRunStep.run(call({ runId, approvalId, decision: "approve" }, ADMIN)),
    ]);
    const duplicates = results.map((result) =>
      (result as { alreadyDecided?: boolean }).alreadyDecided === true,
    );
    expect(duplicates.sort()).toEqual([false, true]);

    const run = await db().collection("agent_runs").doc(runId).get();
    expect(run.get("status")).toBe("completed");
    expect(run.get("stepCount")).toBe(1);
    const granted = await db().collection("audit_events")
      .where("action", "==", "agent.run.approval_granted").get();
    expect(granted.size).toBe(1);
  });

  it("keeps approval and denial atomic when decisions compete", async () => {
    const { runId, approvalId } = await pausedRun();
    const results = await Promise.all([
      approveAgentRunStep.run(call({ runId, approvalId, decision: "approve" }, ADMIN)),
      approveAgentRunStep.run(call({ runId, approvalId, decision: "deny" }, ADMIN)),
    ]);
    expect(results.filter((result) => (result as { alreadyDecided?: boolean }).alreadyDecided === true)).toHaveLength(1);

    const run = await db().collection("agent_runs").doc(runId).get();
    const approval = (run.get("approvals") as Array<Record<string, unknown>>)[0];
    expect([run.get("status"), approval?.["status"]]).toEqual(
      run.get("status") === "completed" ? ["completed", "approved"] : ["failed", "denied"],
    );
    const decisions = await db().collection("audit_events")
      .where("action", "in", ["agent.run.approval_granted", "agent.run.approval_denied"]).get();
    expect(decisions.size).toBe(1);
  });

  it("expires an approval that was not decided in time", async () => {
    const { runId, approvalId } = await pausedRun();
    // Push the approval's expiry into the past (simulating elapsed time).
    const ref = db().collection("agent_runs").doc(runId);
    const snap = await ref.get();
    const approvals = (snap.get("approvals") as Array<Record<string, unknown>>).map((entry) => ({
      ...entry,
      expiresAt: new Date(Date.now() - 60_000),
    }));
    await ref.update({ approvals });

    await expectFailure(
      approveAgentRunStep.run(call({ runId, approvalId, decision: "approve" }, ADMIN)),
      "AGENT_TIMEOUT",
    );
    const after = await ref.get();
    expect(after.get("phase")).toBe("TIMED_OUT");
    const updated = after.get("approvals") as Array<Record<string, unknown>>;
    expect(updated[0]).toMatchObject({ status: "expired" });
  });
});

describe("cancelAgentRun", () => {
  it("cancels a paused run and refuses further approvals", async () => {
    const started = await start(
      { orgId: ORG, agentId: AGENT, input: { objective: "Directory" }, plan: membersPlan },
      ADMIN,
    );
    const approvalId = started.pendingApproval?.approvalId ?? "";

    const cancelled = await cancelAgentRun.run(
      call({ runId: started.runId, reason: "no longer needed" }, MEMBER),
    );
    const parsed = z.object({ status: z.string(), alreadyTerminal: z.boolean() }).parse(cancelled);
    expect(parsed).toMatchObject({ status: "cancelled", alreadyTerminal: false });

    const run = await db().collection("agent_runs").doc(started.runId).get();
    expect(run.get("phase")).toBe("CANCELLED");
    expect(run.get("cancelReason")).toBe("no longer needed");

    await expectFailure(
      approveAgentRunStep.run(call({ runId: started.runId, approvalId, decision: "approve" }, ADMIN)),
      "SYNC_CONFLICT",
    );
  });

  it("is idempotent on an already-terminal run", async () => {
    const started = await start({
      orgId: ORG,
      agentId: AGENT,
      input: { objective: "usage" },
      plan: usagePlan,
    });
    const again = await cancelAgentRun.run(call({ runId: started.runId }, MEMBER));
    const parsed = z.object({ alreadyTerminal: z.boolean(), status: z.string() }).parse(again);
    expect(parsed).toEqual({ alreadyTerminal: true, status: "completed" });
  });

  it("refuses cancellation from another tenant", async () => {
    const started = await start({
      orgId: ORG,
      agentId: AGENT,
      input: { objective: "usage" },
      plan: usagePlan,
    });
    await expectFailure(
      cancelAgentRun.run(call({ runId: started.runId }, STRANGER)),
      "AUTH_DENIED",
    );
  });
});
