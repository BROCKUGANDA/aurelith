/**
 * Workflow webhook trust path against the Firestore emulator: per-workflow
 * secret, signed routing inputs, and every gate (trigger, status, entitlement,
 * contributor membership, rate limit) evaluated before a run starts.
 */
import { EventEmitter } from "node:events";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Request } from "firebase-functions/v2/https";
import type { Response } from "express";
import { getDb } from "../../src/lib/firebase";
import {
  computeWorkflowWebhookSignature,
  setWorkflowSecretResolverForTests,
  workflowWebhook,
} from "../../src/workflows/webhook";

const ORG = "org-wh";
const OWNER = "owner-wh";
const VIEWER = "viewer-wh";
const WF = "wf-wh";
const WF_OTHER = "wf-wh-other";
const VERSION = "ver-wh-1";
const SECRET = "whsec_workflow_integration_000000000000";
const SECRET_REF = "projects/demo-aurelith/secrets/wf-wk/versions/1";
const PATH = "/workflowWebhook";

const db = () => getDb();

interface WebhookResult {
  readonly status: number;
  readonly body: Record<string, unknown>;
}

function signedRequest(params: {
  raw: string;
  workflowId?: string;
  idempotencyKey?: string;
  /** Sent in the header while the signature still covers `idempotencyKey`. */
  sentIdempotencyKey?: string;
  path?: string;
  timestampSeconds?: number;
  omitSignature?: boolean;
  omitIdempotency?: boolean;
}): { request: Request; signature: string; timestamp: number } {
  const workflowId = params.workflowId ?? WF;
  const idempotencyKey = params.idempotencyKey ?? "idem-0001";
  const path = params.path ?? PATH;
  const timestampSeconds = params.timestampSeconds ?? Math.floor(Date.now() / 1000);
  const signature = computeWorkflowWebhookSignature(SECRET, {
    timestampSeconds,
    method: "POST",
    path,
    workflowId,
    idempotencyKey,
    rawBody: Buffer.from(params.raw, "utf8"),
  });
  const headers: Record<string, string> = {
    // `sentIdempotencyKey` lets a test sign one key and send another.
    "x-idempotency-key": params.sentIdempotencyKey ?? idempotencyKey,
    "x-aurelith-signature": `t=${timestampSeconds},v1=${signature}`,
  };
  if (params.omitSignature === true) delete headers["x-aurelith-signature"];
  if (params.omitIdempotency === true) delete headers["x-idempotency-key"];
  const request = {
    method: "POST",
    path,
    query: { workflowId },
    rawBody: Buffer.from(params.raw, "utf8"),
    ip: "127.0.0.1",
    get(name: string) {
      return headers[name.toLowerCase()];
    },
  };
  return { request: request as unknown as Request, signature, timestamp: timestampSeconds };
}

async function invoke(request: Request): Promise<WebhookResult> {
  let status = 0;
  let payload: Record<string, unknown> = {};
  const headers: Record<string, string> = {};
  const emitter = new EventEmitter();
  const response = Object.assign(emitter, {
    statusCode: 200,
    headersSent: false,
    finished: false,
    status(code: number) {
      status = code;
      response.statusCode = code;
      return response;
    },
    set(key: string, value: unknown) {
      headers[key] = String(value);
      return response;
    },
    setHeader(key: string, value: unknown) {
      headers[key] = String(value);
      return response;
    },
    getHeader(key: string) {
      return headers[key];
    },
    removeHeader(key: string) {
      delete headers[key];
    },
    json(value: Record<string, unknown>) {
      payload = value;
      response.finished = true;
      response.emit("finish");
      return response;
    },
    send(value?: unknown) {
      if (value !== undefined) payload = { body: value };
      response.finished = true;
      response.emit("finish");
      return response;
    },
    end() {
      response.finished = true;
      response.emit("finish");
      return response;
    },
    write() {
      return true;
    },
    type() {
      return response;
    },
  });
  await workflowWebhook(request, response as unknown as Response);
  return { status, body: payload };
}

async function callWebhook(params: Parameters<typeof signedRequest>[0]): Promise<WebhookResult> {
  const { request } = signedRequest(params);
  return invoke(request);
}

function webhookVersion(graphTrigger: "webhook" | "manual" = "webhook"): Record<string, unknown> {
  return {
    versionId: VERSION,
    orgId: ORG,
    workflowId: WF,
    version: 1,
    immutable: true,
    graph: {
      name: "Webhook echo",
      trigger: graphTrigger,
      nodes: [
        { id: "start", type: `trigger.${graphTrigger}`, config: {} },
        { id: "out", type: "output.return", config: {} },
      ],
      edges: [{ from: "start", to: "out" }],
      variables: {},
      inputs: [],
      outputs: [],
      limits: { maxNodes: 40, maxSteps: 20, maxWallClockMs: 60_000, maxParallel: 4 },
    },
  };
}

async function seed(): Promise<void> {
  const now = new Date();
  await db().collection("organizations").doc(ORG).set({
    name: "Webhook Org",
    slug: "webhook-org",
    status: "active",
    ownerUid: OWNER,
    usageCounters: {},
    createdAt: now,
    updatedAt: now,
  });
  for (const [uid, roleIds] of [
    [OWNER, ["org.owner"]],
    [VIEWER, ["project.viewer"]],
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
  for (const workflowId of [WF, WF_OTHER]) {
    await db().collection("workflows").doc(workflowId).set({
      workflowId,
      orgId: ORG,
      name: workflowId,
      status: "published",
      draft: {},
      publishedVersion: 1,
      publishedVersionId: VERSION,
      createdBy: OWNER,
      secretRef: SECRET_REF,
      createdAt: now,
      updatedAt: now,
    });
  }
  await db().collection("workflow_versions").doc(VERSION).set(webhookVersion());
}

async function wipe(): Promise<void> {
  const ref = db();
  for (const collection of [
    "organizations",
    "users",
    "workflows",
    "workflow_versions",
    "workflow_runs",
    "entitlements",
    "notifications",
    "audit_events",
    "rate_limits",
  ]) {
    const snap = await ref.collection(collection).get();
    await Promise.all(snap.docs.map((doc) => ref.recursiveDelete(doc.ref)));
  }
}

beforeAll(() => {
  expect(process.env["FIRESTORE_EMULATOR_HOST"]).toBeDefined();
  setWorkflowSecretResolverForTests(async (secretRef: string) => {
    if (secretRef === SECRET_REF) return SECRET;
    throw new Error("secret not found");
  });
});

beforeEach(async () => {
  await wipe();
  await seed();
});

afterAll(async () => {
  setWorkflowSecretResolverForTests(null);
  await wipe();
});

describe("workflow webhook security", () => {
  it("rejects a replay against a different workflow id", async () => {
    const raw = JSON.stringify({ probe: 1 });
    const { request } = signedRequest({ raw, workflowId: WF });
    // Same signed material, different ?workflowId.
    const forged = { ...request, query: { workflowId: WF_OTHER } } as unknown as Request;
    const result = await invoke(forged);
    expect(result.status).toBe(401);
    expect(result.body).toMatchObject({ code: "INTEGRATION_AUTH_FAILED", reason: "signature_mismatch" });
  });

  it("rejects a replay with a different idempotency key", async () => {
    const result = await callWebhook({
      raw: JSON.stringify({ probe: 1 }),
      idempotencyKey: "idem-0001",
      sentIdempotencyKey: "idem-zzzz",
    });
    expect(result.status).toBe(401);
    expect(result.body).toMatchObject({ reason: "signature_mismatch" });
  });

  it("starts a run with the pinned published version", async () => {
    const result = await callWebhook({ raw: JSON.stringify({ orderId: "o-1" }) });
    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ received: true, duplicate: false, runId: expect.any(String) });
    const runId = String(result.body["runId"]);
    const run = await db().collection("workflow_runs").doc(runId).get();
    expect(run.get("workflowVersionId")).toBe(VERSION);
    expect(run.get("workflowId")).toBe(WF);
    expect(run.get("orgId")).toBe(ORG);
    expect(run.get("trigger")).toMatchObject({ type: "webhook" });

    // The same delivery replays idempotently.
    const replay = await callWebhook({ raw: JSON.stringify({ orderId: "o-1" }) });
    expect(replay.status).toBe(200);
    expect(replay.body).toMatchObject({ duplicate: true, runId });
  });

  it("denies an org without the workflows.execute entitlement", async () => {
    await db().collection("entitlements").doc("ent-workflows-execute").delete();
    const result = await callWebhook({ raw: JSON.stringify({ probe: 1 }) });
    expect(result.status).toBe(403);
    expect(result.body).toMatchObject({ code: "ENTITLEMENT_DENIED" });
    const runs = await db().collection("workflow_runs").where("orgId", "==", ORG).get();
    expect(runs.size).toBe(0);
  });

  it("returns 404 for a draft or disabled workflow", async () => {
    for (const status of ["draft", "disabled"]) {
      await db().collection("workflows").doc(WF).update({ status });
      const result = await callWebhook({ raw: JSON.stringify({ probe: 1 }) });
      expect(result.status, status).toBe(404);
      expect(result.body).toMatchObject({ message: "Workflow not found." });
    }
  });

  it("returns 404 when the published version is not a webhook trigger", async () => {
    await db().collection("workflow_versions").doc(VERSION).set(webhookVersion("manual"));
    const result = await callWebhook({ raw: JSON.stringify({ probe: 1 }) });
    expect(result.status).toBe(404);
  });

  it("refuses when the workflow has no resolvable secret", async () => {
    await db().collection("workflows").doc(WF).update({ secretRef: "projects/demo-aurelith/secrets/other/versions/1" });
    const result = await callWebhook({ raw: JSON.stringify({ probe: 1 }) });
    expect(result.status).toBe(503);
    expect(result.body).toMatchObject({ reason: "workflow_webhook_secret_unavailable" });
  });

  it("refuses when the workflow owner is no longer a contributor", async () => {
    await db()
      .collection("organizations")
      .doc(ORG)
      .collection("memberships")
      .doc(OWNER)
      .update({ roleIds: ["project.viewer"] });
    const result = await callWebhook({ raw: JSON.stringify({ probe: 1 }) });
    expect(result.status).toBe(403);
    expect(result.body).toMatchObject({ code: "AUTH_DENIED", reason: "workflow_owner_not_a_contributor" });
  });
});
