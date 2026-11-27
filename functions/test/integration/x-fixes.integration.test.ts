/** X1/X2/X3/X7 + webhook producer, against the Firestore emulator. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { CallableRequest } from "firebase-functions/v2/https";
import { getDb } from "../../src/lib/firebase";
import { shareCollection, revokeShare } from "../../src/collaboration/shares";
import { beginIntegrationConnect, completeIntegrationCallback } from "../../src/integrations/callables";
import { searchOrg } from "../../src/search/callables";
import { runApprovalExpirySweep } from "../../src/workflows/expiry";
import { enqueueWebhookEvent, deliveryDocumentId } from "../../src/integrations/events";
import { runWebhookDeliveries } from "../../src/integrations/deliveries";

const ORG = "org-x";
const ADMIN = "admin-x";
const MEMBER = "member-x";
const TEAM = "team-x";

const db = () => getDb();
const NOW = Date.now();

function call(data: unknown, uid: string): CallableRequest<unknown> {
  return {
    data,
    auth: { uid, token: { sub: uid, email: `${uid}@example.com`, email_verified: true }, rawToken: "t" },
    rawRequest: { header: () => undefined, ip: "127.0.0.1" },
  } as unknown as CallableRequest<unknown>;
}

async function expectWire(promise: Promise<unknown>): Promise<string | undefined> {
  try {
    await promise;
    return undefined;
  } catch (error) {
    if (typeof error === "object" && error !== null && "details" in error) {
      const details = (error as { details?: { code?: unknown } }).details;
      return typeof details?.code === "string" ? details.code : undefined;
    }
    return "unknown";
  }
}

async function wipe(): Promise<void> {
  for (const name of [
    "organizations",
    "users",
    "collections",
    "workflow_runs",
    "agent_runs",
    "integrations",
    "integration_deliveries",
    "integration_states",
    "entitlements",
    "audit_events",
    "notifications",
    "documents",
  ]) {
    const snap = await db().collection(name).get();
    await Promise.all(snap.docs.map((doc) => db().recursiveDelete(doc.ref)));
  }
}

async function seed(): Promise<void> {
  const now = new Date();
  await db().collection("organizations").doc(ORG).set({
    name: "X Org",
    slug: "x-org",
    status: "active",
    ownerUid: ADMIN,
    usageCounters: {},
    createdAt: now,
    updatedAt: now,
  });
  for (const [uid, roleIds] of [[ADMIN, ["org.owner"]], [MEMBER, ["org.member"]]] as const) {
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
  await db().collection("organizations").doc(ORG).collection("teams").doc(TEAM).set({
    teamId: TEAM,
    orgId: ORG,
    name: "X Team",
    slug: "x-team",
    memberUids: [MEMBER],
    projectIds: [],
    createdBy: ADMIN,
    createdAt: now,
    updatedAt: now,
  });
  await db().collection("collections").doc("col-a").set({
    orgId: ORG,
    name: "Revenue pack",
    description: "Revenue notes",
    createdBy: ADMIN,
    shares: {},
    updatedAt: now,
  });
}

beforeAll(() => expect(process.env["FIRESTORE_EMULATOR_HOST"]).toBeDefined());
beforeEach(async () => {
  await wipe();
  await seed();
});
afterAll(wipe);

describe("X2 share model", () => {
  it("stores one key per grant and never freezes team membership", async () => {
    await shareCollection.run(call({ collectionId: "col-a", target: { kind: "team", id: TEAM }, access: "view" }, ADMIN));
    let shares = (await db().collection("collections").doc("col-a").get()).get("shares") as Record<string, unknown>;
    expect(Object.keys(shares)).toEqual([`team_${TEAM}`]);

    const visible = async (): Promise<string[]> => {
      const result = (await searchOrg.run(call({ orgId: ORG, query: "revenue", filters: { kinds: ["collections"] } }, MEMBER))) as {
        hits: Array<{ id: string }>;
      };
      return result.hits.map((hit) => hit.id);
    };
    expect(await visible()).toEqual(["col-a"]);
    await db().collection("organizations").doc(ORG).collection("teams").doc(TEAM).update({ memberUids: [] });
    expect(await visible()).toEqual([]);
    await db().collection("organizations").doc(ORG).collection("teams").doc(TEAM).update({ memberUids: [MEMBER] });

    // Direct grant for the same member, then team revoke must not remove it.
    await shareCollection.run(call({ collectionId: "col-a", target: { kind: "user", id: MEMBER }, access: "view" }, ADMIN));
    await revokeShare.run(call({ collectionId: "col-a", target: { kind: "team", id: TEAM } }, ADMIN));
    shares = (await db().collection("collections").doc("col-a").get()).get("shares") as Record<string, unknown>;
    expect(shares[`user_${MEMBER}`]).toBeDefined();
    expect(shares[`team_${TEAM}`]).toBeUndefined();
    expect(await visible()).toEqual(["col-a"]);

    // Direct revoke leaves nothing behind for the team path (already gone).
    await revokeShare.run(call({ collectionId: "col-a", target: { kind: "user", id: MEMBER } }, ADMIN));
    expect(await visible()).toEqual([]);
  });
});

describe("X3 entitlement gate", () => {
  it("requires both an admin role and integrations.manage", async () => {
    const payload = { orgId: ORG, providerId: "http", redirectUri: "https://app.example.com/cb" };
    // Admin, no entitlement.
    expect(await expectWire(beginIntegrationConnect.run(call(payload, ADMIN)))).toBe("ENTITLEMENT_DENIED");

    await db().collection("entitlements").doc("ent-int-manage").set({
      entitlementId: "ent-int-manage",
      key: "integrations.connect",
      scope: "org",
      orgId: ORG,
      status: "active",
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    // Entitlement, no admin role.
    expect(await expectWire(beginIntegrationConnect.run(call(payload, MEMBER)))).toBe("AUTH_DENIED");
    // Admin + entitlement: begin succeeds, but completing an HTTP connect with an
    // empty allowlist is refused (X1).
    const begun = (await beginIntegrationConnect.run(call(payload, ADMIN))) as { mode: string; state: string };
    expect(begun.mode).toBe("secret");
    expect(
      await expectWire(
        completeIntegrationCallback.run(
          call(
            {
              orgId: ORG,
              providerId: "http",
              state: begun.state,
              secret: "integration-secret-token",
              config: { baseUrl: "https://api.example.com/", headerName: "authorization", allowedHosts: [] },
            },
            ADMIN,
          ),
        ),
      ),
    ).toBe("DOCUMENT_INVALID");
    // A valid allowlist passes validation and reaches the secret store (disabled
    // in tests), proving the allowlist itself was the refusal above.
    const second = (await beginIntegrationConnect.run(call(payload, ADMIN))) as { state: string };
    expect(
      await expectWire(
        completeIntegrationCallback.run(
          call(
            {
              orgId: ORG,
              providerId: "http",
              state: second.state,
              secret: "integration-secret-token",
              config: { baseUrl: "https://api.example.com/", headerName: "authorization", allowedHosts: ["api.example.com"] },
            },
            ADMIN,
          ),
        ),
      ),
    ).not.toBe("DOCUMENT_INVALID");
  });
});

describe("X7 approval expiry sweep", () => {
  it("closes expired workflow and agent approvals as TIMED_OUT", async () => {
    const expiredAt = NOW - 60_000;
    await db().collection("workflow_runs").doc("run-expired").set({
      orgId: ORG,
      workflowId: "wf",
      status: "paused",
      phase: "AWAITING_APPROVAL",
      createdBy: MEMBER,
      approvals: [
        { approvalId: "ap-1", nodeId: "gate", status: "pending", expiresAtMs: expiredAt, requestedAt: new Date(NOW - 120_000) },
      ],
      createdAt: new Date(NOW - 120_000),
      updatedAt: new Date(NOW - 120_000),
    });
    await db().collection("agent_runs").doc("run-agent").set({
      orgId: ORG,
      agentId: "agent",
      status: "paused",
      triggeredBy: { type: "user", id: MEMBER },
      approvals: [{ approvalId: "ap-2", nodeId: "gate", status: "pending", expiresAt: new Date(expiredAt) }],
      createdAt: new Date(NOW - 120_000),
      updatedAt: new Date(NOW - 120_000),
    });

    const summary = await runApprovalExpirySweep({ nowMs: NOW });
    expect(summary.expiredWorkflowRuns).toBe(1);
    expect(summary.expiredAgentRuns).toBe(1);
    const run = await db().collection("workflow_runs").doc("run-expired").get();
    expect(run.get("status")).toBe("timed_out");
    expect(run.get("phase")).toBe("TIMED_OUT");
    const agent = await db().collection("agent_runs").doc("run-agent").get();
    expect(agent.get("status")).toBe("failed");
    expect(agent.get("phase")).toBe("TIMED_OUT");
    const audit = await db().collection("audit_events").where("action", "==", "workflow.run.approval_expired").get();
    expect(audit.empty).toBe(false);
    const notified = await db().collection("notifications").where("kind", "==", "approval_expired").get();
    expect(notified.empty).toBe(false);
  });
});

describe("rate limiter precedes expensive work", () => {
  it("refuses startWorkflowRun before any run is created when the bucket is empty", async () => {
    const definition = {
      name: "Limit workflow",
      trigger: "manual",
      nodes: [
        { id: "start", type: "trigger.manual", config: {} },
        { id: "out", type: "output.return", config: {} },
      ],
      edges: [{ from: "start", to: "out" }],
      limits: { maxNodes: 40, maxSteps: 20, maxWallClockMs: 60_000, maxParallel: 4 },
    };
    await db().collection("workflows").doc("wf-rate").set({
      orgId: ORG,
      status: "published",
      publishedVersionId: "wfv-rate",
      name: "Limit workflow",
      createdAt: new Date(NOW),
      updatedAt: new Date(NOW),
    });
    await db().collection("workflow_versions").doc("wfv-rate").set({
      orgId: ORG,
      workflowId: "wf-rate",
      version: 1,
      graph: definition,
      immutable: true,
    });
    await db().collection("rate_limits").doc(`u_workflow.start_${MEMBER}`).set({
      windowStartMs: NOW,
      tokens: 0,
      capacity: 10,
      refillPerMs: 0,
      updatedAtMs: NOW,
    });
    let caught: unknown;
    try {
      const { startWorkflowRun } = await import("../../src/workflows/callables");
      await startWorkflowRun.run(call({ workflowId: "wf-rate", inputs: {} }, MEMBER));
    } catch (error) {
      caught = error;
    }
    const code = (caught as { details?: { code?: string } } | undefined)?.details?.code;
    expect(code).toBe("RATE_LIMITED");
    const runs = await db().collection("workflow_runs").where("workflowId", "==", "wf-rate").get();
    expect(runs.empty).toBe(true);
  });

  it("refuses beginInferenceExecution before any execution document exists", async () => {
    await db().collection("rate_limits").doc(`u_inference.begin_${MEMBER}`).set({
      windowStartMs: NOW,
      tokens: 0,
      capacity: 30,
      refillPerMs: 0,
      updatedAtMs: NOW,
    });
    let caught: unknown;
    try {
      const { beginInferenceExecution } = await import("../../src/modules/inference");
      await beginInferenceExecution.run(
        call({ mode: "cloud", modelId: "model-x", orgId: ORG, estimatedTokens: 10 }, MEMBER),
      );
    } catch (error) {
      caught = error;
    }
    const code = (caught as { details?: { code?: string } } | undefined)?.details?.code;
    expect(code).toBe("RATE_LIMITED");
    const executions = await db().collection("inference_executions").get();
    expect(executions.empty).toBe(true);
  });
});

describe("webhook producer", () => {
  it("fans out to subscribed integrations only, leases the claim, and gives up after four attempts", async () => {
    await db().collection("integrations").doc("int-hook").set({
      integrationId: "int-hook",
      orgId: ORG,
      provider: "webhook_out",
      kind: "webhook_out",
      status: "connected",
      events: ["document.indexed"],
      allowedHosts: ["receiver.example.com"],
      config: { url: "https://receiver.example.com/hook" },
      secretRef: null,
      capabilities: ["post"],
      consecutiveFailures: 0,
      circuitOpenUntilMs: null,
      createdAt: new Date(NOW),
      updatedAt: new Date(NOW),
    });
    await db().collection("entitlements").doc("ent-integrations-connect").set({
      key: "integrations.connect",
      scope: "org",
      orgId: ORG,
      status: "active",
      createdAt: new Date(NOW),
      updatedAt: new Date(NOW),
    });
    const first = await enqueueWebhookEvent({
      orgId: ORG,
      event: "document.indexed",
      sourceId: "document:doc-1",
      data: { documentId: "doc-1", title: "Report" },
      nowMs: NOW,
    });
    expect(first.enqueued).toBe(1);
    const other = await enqueueWebhookEvent({
      orgId: ORG,
      event: "payment.settled",
      sourceId: "payment:1",
      data: {},
      nowMs: NOW,
    });
    expect(other.enqueued).toBe(0);
    // B5: a redelivered trigger maps to the same envelope/delivery id.
    const redelivered = await enqueueWebhookEvent({
      orgId: ORG,
      event: "document.indexed",
      sourceId: "document:doc-1",
      data: { documentId: "doc-1", title: "Report" },
      nowMs: NOW + 3_600_000,
    });
    expect(redelivered.envelope.id).toBe(first.envelope.id);
    expect(redelivered.enqueued).toBe(0);

    const deliveryId = deliveryDocumentId(first.envelope.id, "int-hook");
    const sent: string[] = [];
    const fetchImpl = (async (url: string | URL | Request) => {
      sent.push(String(url));
      return new Response(null, { status: 204 });
    }) as unknown as typeof fetch;

    // Two overlapping ticks: the lease allows exactly one claim.
    const [left, right] = await Promise.all([
      runWebhookDeliveries({ nowMs: NOW, fetchImpl }),
      runWebhookDeliveries({ nowMs: NOW, fetchImpl }),
    ]);
    expect(left.claimed + right.claimed).toBe(1);
    // Secret Manager is not configured in tests → attempt fails and retries.
    let doc = await db().collection("integration_deliveries").doc(deliveryId).get();
    expect(doc.get("status")).toBe("retrying");
    expect(doc.get("attempt")).toBe(1);
    expect(doc.get("lastErrorCode")).toBe("secret_store_unavailable");

    const waits = [1, 5, 25];
    let clock = NOW;
    for (const delay of waits) {
      clock += delay * 60_000 + 1;
      await runWebhookDeliveries({ nowMs: clock, fetchImpl });
    }
    doc = await db().collection("integration_deliveries").doc(deliveryId).get();
    expect(doc.get("status")).toBe("dropped");
    expect(doc.get("attempt")).toBe(4);
    expect(sent).toHaveLength(0);
    const audit = await db().collection("audit_events").where("action", "==", "integration.delivery.dropped").get();
    expect(audit.empty).toBe(false);
    const notified = await db().collection("notifications").where("kind", "==", "integration_webhook_dropped").get();
    expect(notified.empty).toBe(false);
  });
});
