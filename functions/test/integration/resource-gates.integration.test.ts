import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { CallableRequest } from "firebase-functions/v2/https";
import { getDb } from "../../src/lib/firebase";
import { createAgentDraft } from "../../src/modules/agent-definitions";
import { createWorkflowDraft } from "../../src/modules/workflow-definitions";

const ORG = "org-resource-gates";
const OTHER = "org-resource-other";
const ADMIN = "resource-admin";
const CONTRIBUTOR = "resource-contributor";
const OUTSIDER = "resource-outsider";
const NONMEMBER = "resource-nonmember";
const db = () => getDb();

function call(data: unknown, uid: string): CallableRequest<unknown> {
  return {
    data,
    auth: { uid, token: { sub: uid, email: `${uid}@example.com`, email_verified: true }, rawToken: "t" },
    rawRequest: { header: () => undefined, ip: "127.0.0.1" },
  } as unknown as CallableRequest<unknown>;
}
function codeOf(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("details" in error)) return undefined;
  const details = error.details;
  if (typeof details !== "object" || details === null || !("code" in details)) return undefined;
  return typeof details.code === "string" ? details.code : undefined;
}
async function rejects(promise: Promise<unknown>, code: string): Promise<void> {
  await expect(promise).rejects.toSatisfy((error: unknown) => codeOf(error) === code);
}
function agentInput(idempotencyKey = "agent-request") {
  return {
    orgId: ORG,
    idempotencyKey,
    name: "Support agent",
    description: "Support",
    instructions: "Help the user",
    toolPermissions: ["knowledge.read"],
    memoryScope: "project",
  };
}
function workflowInput(idempotencyKey = "workflow-request") {
  return {
    orgId: ORG,
    idempotencyKey,
    draft: {
      name: "Draft workflow",
      description: "",
      trigger: "manual",
      nodes: [
        { id: "start", type: "trigger.manual", config: {} },
        { id: "out", type: "output.return", config: {} },
      ],
      edges: [{ id: "edge", from: "start", to: "out" }],
      variables: {},
      inputs: [],
      outputs: [],
      limits: { maxNodes: 40, maxSteps: 20, maxWallClockMs: 60_000, maxParallel: 4 },
    },
  };
}
async function wipe(): Promise<void> {
  for (const name of ["organizations", "users", "agents", "workflows", "entitlements", "audit_events"]) {
    const snap = await db().collection(name).get();
    await Promise.all(snap.docs.map((doc) => db().recursiveDelete(doc.ref)));
  }
}
async function seed(): Promise<void> {
  const now = new Date();
  for (const orgId of [ORG, OTHER]) {
    await db().collection("organizations").doc(orgId).set({
      orgId, name: orgId, slug: orgId, status: "active", ownerUid: ADMIN,
      planId: orgId === ORG ? "pro" : "starter", usageCounters: {}, createdAt: now, updatedAt: now,
    });
  }
  await db().collection("users").doc(NONMEMBER).set({ uid: NONMEMBER, status: "active", createdAt: now, updatedAt: now });
  for (const [uid, orgId, roleIds] of [
    [ADMIN, ORG, ["org.owner"]],
    [CONTRIBUTOR, ORG, ["org.member"]],
    [OUTSIDER, OTHER, ["org.owner"]],
  ] as const) {
    await db().collection("users").doc(uid).set({ uid, status: "active", createdAt: now, updatedAt: now });
    await db().collection("organizations").doc(orgId).collection("memberships").doc(uid).set({
      uid, orgId, roleIds, status: "active", createdAt: now, updatedAt: now,
    });
  }
  for (const key of ["agents.create", "workflows.create"]) {
    await db().collection("entitlements").doc(`ent-${ORG}-${key}`).set({
      key, scope: "org", orgId: ORG, status: "active", createdAt: now, updatedAt: now,
    });
  }
}
async function seedDefinitions(collection: "agents" | "workflows", count: number): Promise<void> {
  for (let i = 0; i < count; i += 1) {
    await db().collection(collection).doc(`existing-${i}`).set({ orgId: ORG, deletedAt: null });
  }
}

beforeAll(() => expect(process.env["FIRESTORE_EMULATOR_HOST"]).toBeDefined());
beforeEach(async () => { await wipe(); await seed(); });
afterAll(wipe);

describe("server-owned definition creates", () => {
  it("allows contributors and writes the definition and audit atomically", async () => {
    const result = await createAgentDraft.run(call(agentInput(), CONTRIBUTOR)) as { agentId: string; duplicate: boolean };
    expect(result.duplicate).toBe(false);
    const doc = await db().collection("agents").doc(result.agentId).get();
    expect(doc.get("orgId")).toBe(ORG);
    expect(doc.get("status")).toBe("draft");
    expect(doc.get("createdBy")).toBe(CONTRIBUTOR);
    expect(doc.get("deletedAt")).toBeNull();
    const audit = await db().collection("audit_events").where("action", "==", "agent.created").get();
    expect(audit.size).toBe(1);
    expect(audit.docs[0]?.get("targetId")).toBe(result.agentId);
  });

  it("denies missing create entitlements for both resource kinds", async () => {
    for (const key of ["agents.create", "workflows.create"]) {
      await db().collection("entitlements").doc(`ent-${ORG}-${key}`).delete();
    }
    await rejects(createAgentDraft.run(call(agentInput(), ADMIN)), "ENTITLEMENT_DENIED");
    await rejects(createWorkflowDraft.run(call(workflowInput(), ADMIN)), "ENTITLEMENT_DENIED");
  });

  it("denies non-members and cross-tenant callers without creating documents", async () => {
    await rejects(createAgentDraft.run(call(agentInput(), NONMEMBER)), "AUTH_DENIED");
    await rejects(createWorkflowDraft.run(call(workflowInput(), NONMEMBER)), "AUTH_DENIED");
    await rejects(createAgentDraft.run(call(agentInput(), OUTSIDER)), "AUTH_DENIED");
    await rejects(createWorkflowDraft.run(call(workflowInput(), OUTSIDER)), "AUTH_DENIED");
    expect((await db().collection("agents").get()).empty).toBe(true);
    expect((await db().collection("workflows").get()).empty).toBe(true);
  });

  it("enforces paid caps and ignores deleted definitions", async () => {
    await seedDefinitions("workflows", 20);
    await db().collection("workflows").doc("deleted").set({ orgId: ORG, deletedAt: new Date() });
    await rejects(createWorkflowDraft.run(call(workflowInput(), ADMIN)), "ENTITLEMENT_DENIED");
    await db().collection("workflows").doc("existing-0").delete();
    const created = await createWorkflowDraft.run(call(workflowInput(), ADMIN)) as { workflowId: string };
    expect((await db().collection("workflows").doc(created.workflowId).get()).exists).toBe(true);
    await seedDefinitions("agents", 50);
    await rejects(createAgentDraft.run(call(agentInput(), ADMIN)), "ENTITLEMENT_DENIED");
  });

  it("enforces free agent cap and the free workflow cap of zero", async () => {
    await db().collection("organizations").doc(ORG).update({ planId: null });
    await seedDefinitions("agents", 5);
    await rejects(createAgentDraft.run(call(agentInput(), ADMIN)), "ENTITLEMENT_DENIED");
    await rejects(createWorkflowDraft.run(call(workflowInput(), ADMIN)), "ENTITLEMENT_DENIED");
  });

  it("serializes concurrent creates at the cap", async () => {
    await db().collection("organizations").doc(ORG).update({ planId: null });
    await seedDefinitions("agents", 4);
    const results = await Promise.allSettled([
      createAgentDraft.run(call(agentInput("race-request-a"), ADMIN)),
      createAgentDraft.run(call(agentInput("race-request-b"), CONTRIBUTOR)),
    ]);
    const outcomes = results.map((entry) => entry.status === "rejected"
      ? { code: codeOf(entry.reason), message: entry.reason instanceof Error ? entry.reason.message : String(entry.reason) }
      : { code: "ok", message: "" });
    expect(outcomes.map((entry) => entry.code).sort(), outcomes.map((entry) => entry.message).join(" | "))
      .toEqual(["ENTITLEMENT_DENIED", "ok"]);
  });

  it("returns the same deterministic id on retry without a second audit or count", async () => {
    const first = await createAgentDraft.run(call(agentInput(), ADMIN)) as { agentId: string };
    const second = await createAgentDraft.run(call(agentInput(), CONTRIBUTOR)) as { agentId: string; duplicate: boolean };
    expect(second).toEqual({ agentId: first.agentId, duplicate: true });
    expect((await db().collection("agents").get()).size).toBe(1);
    expect((await db().collection("audit_events").where("action", "==", "agent.created").get()).size).toBe(1);
    await rejects(createAgentDraft.run(call({ ...agentInput(), name: "Changed" }, ADMIN)), "SYNC_CONFLICT");
    const workflow = await createWorkflowDraft.run(call(workflowInput(), CONTRIBUTOR)) as { workflowId: string };
    await expect(createWorkflowDraft.run(call(workflowInput(), ADMIN))).resolves.toEqual({
      workflowId: workflow.workflowId,
      duplicate: true,
    });
    expect((await db().collection("audit_events").where("action", "==", "workflow.created").get()).size).toBe(1);
  });
});
