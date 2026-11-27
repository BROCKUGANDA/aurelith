/**
 * Integration coverage for metered inference against the Firestore emulator.
 *
 * Exercises the reservation lifecycle end to end: begin reserves, complete
 * releases and commits, failures release without charging, timeouts release via
 * the same path the scheduled reconciler uses.
 *
 * Run: npm run test:integration
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import type { CallableRequest } from "firebase-functions/v2/https";
import { getDb } from "../../src/lib/firebase";
import {
  DEFAULT_ESTIMATE_TOKENS,
  beginInferenceExecution,
  completeInferenceExecution,
  timeOutExecution,
} from "../../src/modules/inference";
import { recordUsageEvent } from "../../src/modules/usage";
import { currentPeriod } from "../../src/lib/usage-ledger";

const ORG = "org-a";
const MEMBER = "member-1";
const ADMIN = "admin-1";
const STRANGER = "stranger-1";

/** Reproduces the runtime envelope; `as unknown as` is the test boundary. */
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

const beginResult = z.object({
  executionId: z.string(),
  allowed: z.literal(true),
  alreadyStarted: z.boolean(),
  remaining: z.number().nullable(),
  reservedTokens: z.number(),
  mode: z.string(),
  provider: z.string(),
  metric: z.string(),
  entitlementKey: z.string(),
  period: z.string(),
});

const completeResult = z.object({
  executionId: z.string(),
  status: z.string(),
  alreadyCompleted: z.boolean(),
  tokensRecorded: z.number(),
  overReserved: z.boolean(),
  usageEventId: z.string().nullable().optional(),
});

const begin = (data: unknown, uid = MEMBER) =>
  beginInferenceExecution.run(call(data, uid)).then((value) => beginResult.parse(value));

const complete = (data: unknown, uid = MEMBER) =>
  completeInferenceExecution.run(call(data, uid)).then((value) => completeResult.parse(value));

const db = () => getDb();

async function countersFor(period: string): Promise<Record<string, number>> {
  const snap = await db().collection("organizations").doc(ORG).get();
  const counters = snap.get("usageCounters") as Record<string, Record<string, number>> | undefined;
  return counters?.[period] ?? {};
}

async function seedOrganization(options: {
  cloudQuota?: number;
  localQuota?: number;
  cloudEntitlement?: boolean;
  localEntitlement?: boolean;
}): Promise<void> {
  const now = new Date();
  await db().collection("organizations").doc(ORG).set({
    orgId: ORG,
    name: "Alpha",
    slug: "alpha",
    ownerUid: ADMIN,
    plan: "pro",
    status: "active",
    usageCounters: {},
    createdAt: now,
    updatedAt: now,
  });

  const policy = {
    schemaVersion: 1,
    enabled: true,
    allowedModes: ["local", "cloud", "hybrid"],
    allowedProviders: ["local", "firebase-ai-logic"],
    allowedModels: ["*"],
    dataResidency: "any",
    retentionDays: 365,
  };
  await db().collection("organizations").doc(ORG).collection("policy").doc("current").set({
    orgId: ORG,
    schemaVersion: 1,
    version: 1,
    policy,
    publishedVersion: 1,
    publishedPolicy: policy,
    updatedAt: now,
    updatedAtMs: now.getTime(),
    publishedAt: now,
    publishedAtMs: now.getTime(),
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

  if (options.cloudEntitlement !== false) {
    await db().collection("entitlements").doc("ent-cloud").set({
      entitlementId: "ent-cloud",
      key: "intelligence.cloud",
      scope: "org",
      orgId: ORG,
      status: "active",
      ...(options.cloudQuota === undefined ? {} : { quotaRemaining: options.cloudQuota }),
      createdAt: now,
      updatedAt: now,
    });
  }
  if (options.localEntitlement !== false) {
    await db().collection("entitlements").doc("ent-local").set({
      entitlementId: "ent-local",
      key: "intelligence.local",
      scope: "org",
      orgId: ORG,
      status: "active",
      ...(options.localQuota === undefined ? {} : { quotaRemaining: options.localQuota }),
      createdAt: now,
      updatedAt: now,
    });
  }
}

async function wipe(): Promise<void> {
  const dbRef = db();
  for (const collection of [
    "organizations",
    "users",
    "entitlements",
    "inference_executions",
    "usage_events",
    "audit_events",
  ]) {
    const snap = await dbRef.collection(collection).get();
    await Promise.all(snap.docs.map((doc) => dbRef.recursiveDelete(doc.ref)));
  }
}

beforeAll(async () => {
  expect(process.env["FIRESTORE_EMULATOR_HOST"], "requires the Firestore emulator").toBeDefined();
});

beforeEach(async () => {
  await wipe();
  await seedOrganization({ cloudQuota: 100_000, localQuota: 50_000 });
});

afterAll(async () => {
  await wipe();
});

describe("beginInferenceExecution", () => {
  it("starts a cloud execution and reserves the server floor", async () => {
    const result = await begin({
      mode: "cloud",
      modelId: "gemini-2.5-flash",
      orgId: ORG,
      projectId: "project-a",
      estimatedTokens: 500,
    });

    expect(result.allowed).toBe(true);
    expect(result.provider).toBe("firebase-ai-logic");
    expect(result.entitlementKey).toBe("intelligence.cloud");
    expect(result.reservedTokens).toBe(DEFAULT_ESTIMATE_TOKENS.cloud);

    const snap = await db().collection("inference_executions").doc(result.executionId).get();
    expect(snap.get("status")).toBe("RUNNING");
    expect(snap.get("reservedTokens")).toBe(DEFAULT_ESTIMATE_TOKENS.cloud);
    expect(snap.get("reservationMetric")).toBe("inference.tokens");

    const counters = await countersFor(result.period);
    expect(counters["reserved.inference.tokens"]).toBe(DEFAULT_ESTIMATE_TOKENS.cloud);
    expect(counters["inference.tokens"]).toBeUndefined();
  });

  it("reserves the documented default when the caller has no estimate", async () => {
    const result = await begin({ mode: "cloud", modelId: "m", orgId: ORG });
    expect(result.reservedTokens).toBe(8_000);
  });
  it("rejects a zero estimate instead of reserving nothing", async () => {
    await expectFailure(
      beginInferenceExecution.run(call({ mode: "cloud", modelId: "m", orgId: ORG, estimatedTokens: 0 }, MEMBER)),
      "DOCUMENT_INVALID",
    );
  });

  it("records local runs without a cloud entitlement", async () => {
    await wipe();
    await seedOrganization({ localQuota: 50_000, cloudEntitlement: false });
    const result = await begin({ mode: "local", modelId: "llama-local", orgId: ORG });
    expect(result.provider).toBe("local");
    expect(result.entitlementKey).toBe("intelligence.local");
    expect(result.metric).toBe("local.inference.tokens");
  });

  it("rejects a cloud run with no cloud entitlement", async () => {
    await wipe();
    await seedOrganization({ cloudEntitlement: false, localQuota: 1_000 });
    await expectFailure(
      beginInferenceExecution.run(call({ mode: "cloud", modelId: "m", orgId: ORG }, MEMBER)),
      "ENTITLEMENT_DENIED",
    );
  });

  it("caps the server floor at remaining quota without overshooting", async () => {
    await wipe();
    await seedOrganization({ cloudQuota: 10_000, localQuota: 1_000 });

    const first = await begin({
      mode: "cloud",
      modelId: "m",
      orgId: ORG,
      estimatedTokens: 8_000,
    });
    expect(first.remaining).toBe(2_000);

    const second = await begin({
      mode: "cloud",
      modelId: "m",
      orgId: ORG,
      estimatedTokens: 100,
    });
    expect(second.reservedTokens).toBe(2_000);
    expect(second.remaining).toBe(0);

    await expectFailure(
      beginInferenceExecution.run(call({ mode: "cloud", modelId: "m", orgId: ORG }, MEMBER)),
      "INFERENCE_QUOTA_EXCEEDED",
    );

    const counters = await countersFor(first.period);
    expect(counters["reserved.inference.tokens"]).toBe(10_000);
  });

  it("is idempotent for the same executionId (no double reservation)", async () => {
    const payload = {
      executionId: "exec-fixed-1",
      mode: "cloud",
      modelId: "m",
      orgId: ORG,
      estimatedTokens: 1_000,
    };
    const first = await begin(payload);
    const second = await begin(payload);

    expect(first.alreadyStarted).toBe(false);
    expect(second.alreadyStarted).toBe(true);
    expect(second.reservedTokens).toBe(DEFAULT_ESTIMATE_TOKENS.cloud);

    const counters = await countersFor(first.period);
    expect(counters["reserved.inference.tokens"]).toBe(DEFAULT_ESTIMATE_TOKENS.cloud);
  });

  it("refuses a non-member entirely", async () => {
    await expectFailure(
      beginInferenceExecution.run(call({ mode: "local", modelId: "m", orgId: ORG }, STRANGER)),
      "AUTH_DENIED",
    );
  });

  it("does not let an unauthenticated caller start anything", async () => {
    await expectFailure(
      beginInferenceExecution.run(call({ mode: "local", modelId: "m", orgId: ORG })),
      "AUTH_REQUIRED",
    );
  });
});

describe("completeInferenceExecution", () => {
  it("bills at least the reservation, releases the hold and audits exactly once", async () => {
    const started = await begin({
      mode: "cloud",
      modelId: "gemini",
      orgId: ORG,
      estimatedTokens: 1_000,
    });

    const done = await complete({
      executionId: started.executionId,
      status: "succeeded",
      tokenUsage: { input: 100, output: 150 },
      latencyMs: 1_200,
    });

    expect(done.alreadyCompleted).toBe(false);
    expect(done.tokensRecorded).toBe(DEFAULT_ESTIMATE_TOKENS.cloud);
    expect(done.overReserved).toBe(false);

    const counters = await countersFor(started.period);
    expect(counters["inference.tokens"]).toBe(DEFAULT_ESTIMATE_TOKENS.cloud);
    expect(counters["reserved.inference.tokens"]).toBe(0);

    const execution = await db()
      .collection("inference_executions")
      .doc(started.executionId)
      .get();
    expect(execution.get("status")).toBe("succeeded");
    expect(execution.get("totalTokens")).toBe(250);
    expect(execution.get("billedTokens")).toBe(DEFAULT_ESTIMATE_TOKENS.cloud);
    expect(execution.get("billingBasis")).toBe("server_reservation_floor");
    expect(execution.get("reservedTokens")).toBe(0);

    const audit = await db()
      .collection("audit_events")
      .where("chainScope", "==", ORG)
      .orderBy("seq", "asc")
      .get();
    expect(audit.docs.map((doc) => doc.get("action"))).toEqual([
      "inference.execution.begun",
      "inference.execution.completed",
    ]);
  });

  it("bills reported usage above the reservation and flags it", async () => {
    const started = await begin({ mode: "cloud", modelId: "m", orgId: ORG, estimatedTokens: 10_000 });
    const done = await complete({
      executionId: started.executionId,
      status: "succeeded",
      tokenUsage: { input: 100, output: 10_000 },
      latencyMs: 10,
    });
    expect(done.overReserved).toBe(true);
    const counters = await countersFor(started.period);
    expect(counters["inference.tokens"]).toBe(10_100);
    expect(counters["reserved.inference.tokens"]).toBe(0);
  });

  it("releases the hold and bills nothing for a failed run", async () => {
    const started = await begin({ mode: "cloud", modelId: "m", orgId: ORG, estimatedTokens: 2_000 });
    const done = await complete({
      executionId: started.executionId,
      status: "failed",
      tokenUsage: { input: 50, output: 50 },
      latencyMs: 300,
      errorCode: "CLOUD_MODEL_UNAVAILABLE",
    });

    expect(done.tokensRecorded).toBe(0);
    const counters = await countersFor(started.period);
    expect(counters["reserved.inference.tokens"]).toBe(0);
    expect(counters["inference.tokens"]).toBeUndefined();

    const usage = await db().collection("usage_events").get();
    expect(usage.size).toBe(0);
  });

  it("is idempotent on a repeated identical completion", async () => {
    const started = await begin({ mode: "cloud", modelId: "m", orgId: ORG });
    const first = await complete({
      executionId: started.executionId,
      status: "succeeded",
      tokenUsage: { input: 10, output: 20 },
      latencyMs: 400,
    });
    const second = await complete({
      executionId: started.executionId,
      status: "succeeded",
      tokenUsage: { input: 10, output: 20 },
      latencyMs: 400,
    });

    expect(first.tokensRecorded).toBe(DEFAULT_ESTIMATE_TOKENS.cloud);
    expect(second.alreadyCompleted).toBe(true);
    expect(second.tokensRecorded).toBe(0);

    const counters = await countersFor(started.period);
    expect(counters["inference.tokens"]).toBe(DEFAULT_ESTIMATE_TOKENS.cloud);
    const usage = await db().collection("usage_events").get();
    expect(usage.size).toBe(1);
  });

  it("bills the reservation floor when a successful run omits provider usage", async () => {
    const started = await begin({ mode: "cloud", modelId: "m", orgId: ORG });
    const done = await complete({ executionId: started.executionId, status: "succeeded", latencyMs: 5 });
    expect(done.tokensRecorded).toBe(DEFAULT_ESTIMATE_TOKENS.cloud);
    const execution = await db().collection("inference_executions").doc(started.executionId).get();
    expect(execution.get("totalTokens")).toBeNull();
    expect(execution.get("billingBasis")).toBe("server_reservation_floor");
  });

  it("refuses to rewrite a terminal status", async () => {
    const started = await begin({ mode: "cloud", modelId: "m", orgId: ORG });
    await complete({ executionId: started.executionId, status: "succeeded", latencyMs: 10 });
    await expectFailure(
      completeInferenceExecution.run(
        call({ executionId: started.executionId, status: "failed", latencyMs: 10 }, MEMBER),
      ),
      "SYNC_CONFLICT",
    );
  });

  it("rejects a caller who does not own the execution", async () => {
    const started = await begin({ mode: "cloud", modelId: "m", orgId: ORG });
    await db().collection("organizations").doc(ORG).collection("memberships").doc(STRANGER).set({
      uid: STRANGER,
      orgId: ORG,
      roleIds: ["org.member"],
      status: "active",
    });
    await expectFailure(
      completeInferenceExecution.run(
        call({ executionId: started.executionId, status: "succeeded", latencyMs: 5 }, STRANGER),
      ),
      "AUTH_DENIED",
    );
  });

  it("lets an org admin complete on the member's behalf", async () => {
    const started = await begin({ mode: "cloud", modelId: "m", orgId: ORG });
    const done = await complete(
      { executionId: started.executionId, status: "succeeded", tokenUsage: { input: 1, output: 1 }, latencyMs: 5 },
      ADMIN,
    );
    expect(done.tokensRecorded).toBe(DEFAULT_ESTIMATE_TOKENS.cloud);
  });

  it("records nothing when no usage is reported", async () => {
    const started = await begin({ mode: "cloud", modelId: "m", orgId: ORG });
    const done = await complete({
      executionId: started.executionId,
      status: "cancelled",
      latencyMs: 5,
    });
    expect(done.tokensRecorded).toBe(0);
    expect(await db().collection("usage_events").get()).toMatchObject({ size: 0 });
    const counters = await countersFor(started.period);
    expect(counters["reserved.inference.tokens"]).toBe(0);
  });

  it("bills local runs to the local metric", async () => {
    const started = await begin({ mode: "local", modelId: "llama", orgId: ORG });
    await complete({
      executionId: started.executionId,
      status: "succeeded",
      tokenUsage: { input: 5, output: 25 },
      latencyMs: 300,
    });
    const execution = await db()
      .collection("inference_executions")
      .doc(started.executionId)
      .get();
    expect(execution.get("usageMetric")).toBe("local.inference.tokens");
    const counters = await countersFor(started.period);
    expect(counters["local.inference.tokens"]).toBe(DEFAULT_ESTIMATE_TOKENS.local);
    expect(counters["reserved.local.inference.tokens"]).toBe(0);
  });
});

describe("timeOutExecution (reconciler path)", () => {
  it("releases the reservation and marks TIMED_OUT", async () => {
    const started = await begin({
      mode: "cloud",
      modelId: "m",
      orgId: ORG,
      estimatedTokens: 3_000,
    });
    const result = await timeOutExecution(
      started.executionId,
      Date.now() + 3_600_000,
      "corr-timeout-1",
    );
    expect(result.status).toBe("TIMED_OUT");
    expect(result.releasedReserved).toBe(DEFAULT_ESTIMATE_TOKENS.cloud);

    const execution = await db()
      .collection("inference_executions")
      .doc(started.executionId)
      .get();
    expect(execution.get("status")).toBe("TIMED_OUT");
    expect(execution.get("errorCode")).toBe("AGENT_TIMEOUT");

    const counters = await countersFor(started.period);
    expect(counters["reserved.inference.tokens"]).toBe(0);
    expect(counters["inference.tokens"]).toBeUndefined();
  });

  it("is idempotent on an already-terminal execution", async () => {
    const started = await begin({ mode: "cloud", modelId: "m", orgId: ORG });
    const first = await timeOutExecution(started.executionId, Date.now(), "corr-1");
    const second = await timeOutExecution(started.executionId, Date.now(), "corr-2");
    expect(first.status).toBe("TIMED_OUT");
    expect(second).toEqual({ status: "TIMED_OUT", releasedReserved: 0 });
  });

  it("cannot override a completed execution", async () => {
    const started = await begin({ mode: "cloud", modelId: "m", orgId: ORG });
    await complete({ executionId: started.executionId, status: "succeeded", latencyMs: 5 });
    const result = await timeOutExecution(started.executionId, Date.now(), "corr-1");
    expect(result).toEqual({ status: "succeeded", releasedReserved: 0 });
  });
});

describe("recordUsageEvent (client metering gate)", () => {
  it("refuses client-reported cloud tokens even for an org admin", async () => {
    await expectFailure(
      recordUsageEvent.run(
        call(
          {
            orgId: ORG,
            idempotencyKey: "client-forged-0001",
            metric: "inference.tokens",
            quantity: 1_000_000,
          },
          ADMIN,
        ),
      ),
      "AUTH_DENIED",
    );
  });

  it("accepts a client-authoritative metric and is idempotent", async () => {
    const payload = {
      orgId: ORG,
      idempotencyKey: "local-batch-0001",
      metric: "local.inference.tokens",
      quantity: 1_000,
    };
    const parsed = z.object({ recorded: z.boolean(), duplicate: z.boolean() });
    const first = parsed.parse(await recordUsageEvent.run(call(payload, MEMBER)));
    const second = parsed.parse(await recordUsageEvent.run(call(payload, MEMBER)));

    expect(first).toMatchObject({ recorded: true, duplicate: false });
    expect(second).toMatchObject({ recorded: false, duplicate: true });

    const counters = await countersFor(currentPeriod(Date.now()));
    expect(counters["local.inference.tokens"]).toBe(1_000);
  });

  it("enforces the per-period cap for client metrics", async () => {
    await expectFailure(
      recordUsageEvent.run(
        call(
          {
            orgId: ORG,
            idempotencyKey: "local-batch-cap-01",
            metric: "documents.uploaded",
            quantity: 1_001,
          },
          MEMBER,
        ),
      ),
      "ENTITLEMENT_DENIED",
    );
  });

  it("rejects unknown metrics instead of inventing billing lines", async () => {
    await expectFailure(
      recordUsageEvent.run(
        call(
          { orgId: ORG, idempotencyKey: "unknown-metric-01", metric: "made.up", quantity: 1 },
          MEMBER,
        ),
      ),
      "DOCUMENT_INVALID",
    );
  });
});
