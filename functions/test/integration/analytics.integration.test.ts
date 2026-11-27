/**
 * Organisation analytics + audit export against the emulators.
 *
 * Fixtures are ordinary documents written by the test; no callable is mocked.
 * Run: npm run test:integration
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { CallableRequest } from "firebase-functions/v2/https";
import { getAdminStorage, getDb } from "../../src/lib/firebase";
import { appendAuditEvent } from "../../src/lib/audit";
import { currentPeriod } from "../../src/lib/usage-ledger";
import { exportOrgAudit, getOrgAnalytics } from "../../src/analytics/callables";
import type { OrgAnalytics } from "../../src/analytics/aggregate";

const PROJECT_ID = "demo-aurelith";
const BUCKET = `${PROJECT_ID}.appspot.com`;
const ORG = "org-an";
const TRUNC_ORG = "org-an-trunc";
const ADMIN = "admin-an";
const MEMBER = "member-an";
const OUTSIDER = "outsider-an";

const db = () => getDb();
const storage = () => getAdminStorage().bucket(BUCKET);

function call(data: unknown, uid: string): CallableRequest<unknown> {
  return {
    data,
    auth: { uid, token: { sub: uid, email: `${uid}@example.com`, email_verified: true }, rawToken: "t" },
    rawRequest: { header: () => undefined, ip: "127.0.0.1" },
  } as unknown as CallableRequest<unknown>;
}

function wireCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null || !("details" in error)) return undefined;
  const details: unknown = error.details;
  if (typeof details !== "object" || details === null || !("code" in details)) return undefined;
  return typeof details.code === "string" ? details.code : undefined;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "";
}

async function captureError(fn: () => Promise<unknown>): Promise<unknown> {
  try {
    await fn();
  } catch (error) {
    return error;
  }
  throw new Error("expected the operation to fail");
}

async function wipe(): Promise<void> {
  const ref = db();
  for (const collection of [
    "organizations",
    "users",
    "inference_executions",
    "agent_runs",
    "workflow_runs",
    "documents",
    "payment_transactions",
    "usage_events",
    "audit_events",
    "entitlements",
    "rate_limits",
  ]) {
    const snap = await ref.collection(collection).get();
    await Promise.all(snap.docs.map((doc) => ref.recursiveDelete(doc.ref)));
  }
  const [files] = await storage().getFiles({ prefix: "orgs/" });
  await Promise.all(files.map((file) => file.delete().catch(() => undefined)));
}

async function seedOrg(orgId: string, ownerUid: string): Promise<void> {
  const now = new Date();
  await db().collection("organizations").doc(orgId).set({
    orgId,
    name: orgId,
    slug: orgId,
    status: "active",
    ownerUid,
    plan: "pro",
    usageCounters: {},
    createdAt: now,
    updatedAt: now,
  });
}

async function seedMembership(orgId: string, uid: string, roleIds: string[]): Promise<void> {
  const now = new Date();
  await db().collection("organizations").doc(orgId).collection("memberships").doc(uid).set({
    uid,
    orgId,
    roleIds,
    status: "active",
    createdAt: now,
    updatedAt: now,
  });
}

async function seedFixtures(nowMs: number): Promise<void> {
  const now = new Date(nowMs);
  await seedOrg(ORG, ADMIN);
  await seedOrg(TRUNC_ORG, ADMIN);
  await seedMembership(ORG, ADMIN, ["org.owner"]);
  await seedMembership(ORG, MEMBER, ["org.member"]);
  await seedMembership(TRUNC_ORG, ADMIN, ["org.owner"]);

  const period = currentPeriod(nowMs);
  await db().collection("organizations").doc(ORG).set(
    {
      usageCounters: {
        [period]: {
          "inference.tokens": 800,
          "reserved.inference.tokens": 100,
          __total: 800,
        },
      },
    },
    { merge: true },
  );
  await db().collection("entitlements").doc("ent-cloud").set({
    entitlementId: "ent-cloud",
    key: "intelligence.cloud",
    scope: "org",
    orgId: ORG,
    status: "active",
    quotaRemaining: 1_000,
    createdAt: now,
    updatedAt: now,
  });
  for (const [orgId, keys] of [
    [ORG, ["analytics.advanced", "organization.audit"]],
    [TRUNC_ORG, ["analytics.advanced"]],
  ] as const) {
    for (const key of keys) {
      await db().collection("entitlements").doc(`ent-${orgId}-${key}`).set({
        entitlementId: `ent-${orgId}-${key}`,
        key,
        scope: "org",
        orgId,
        status: "active",
        createdAt: now,
        updatedAt: now,
      });
    }
  }

  const hour = 60 * 60 * 1000;
  await db().collection("inference_executions").doc("exec-1").set({
    executionId: "exec-1",
    orgId: ORG,
    mode: "cloud",
    provider: "firebase-ai-logic",
    status: "succeeded",
    latencyMs: 100,
    billedTokens: 10,
    startedAtMs: nowMs - 2 * hour,
    startedAt: new Date(nowMs - 2 * hour),
  });
  await db().collection("inference_executions").doc("exec-2").set({
    executionId: "exec-2",
    orgId: ORG,
    mode: "cloud",
    provider: "firebase-ai-logic",
    status: "succeeded",
    latencyMs: 300,
    billedTokens: 20,
    startedAtMs: nowMs - hour,
    startedAt: new Date(nowMs - hour),
  });
  await db().collection("inference_executions").doc("exec-3").set({
    executionId: "exec-3",
    orgId: ORG,
    mode: "local",
    provider: "local",
    status: "failed",
    latencyMs: 200,
    billedTokens: null,
    errorCode: "MODEL_UNAVAILABLE",
    startedAtMs: nowMs - 30 * 60 * 1000,
    startedAt: new Date(nowMs - 30 * 60 * 1000),
  });

  await db().collection("agent_runs").doc("agent-run-1").set({
    runId: "agent-run-1",
    orgId: ORG,
    status: "completed",
    phase: "COMPLETED",
    startedAtMs: nowMs - 2 * hour,
    endedAtMs: nowMs - 2 * hour + 1_000,
  });
  await db().collection("agent_runs").doc("agent-run-2").set({
    runId: "agent-run-2",
    orgId: ORG,
    status: "failed",
    phase: "FAILED",
    startedAtMs: nowMs - hour,
    endedAtMs: nowMs - hour + 500,
  });
  await db().collection("workflow_runs").doc("wf-run-1").set({
    runId: "wf-run-1",
    orgId: ORG,
    status: "completed",
    phase: "COMPLETED",
    startedAtMs: nowMs - hour,
    endedAtMs: nowMs - hour + 2_000,
  });

  await db().collection("documents").doc("doc-an-1").set({
    documentId: "doc-an-1",
    orgId: ORG,
    kind: "image",
    status: "indexed",
    createdAt: new Date(nowMs - 2 * hour),
  });
  await db().collection("documents").doc("doc-an-2").set({
    documentId: "doc-an-2",
    orgId: ORG,
    kind: "video",
    status: "metadata_only",
    createdAt: new Date(nowMs - hour),
  });

  await db().collection("payment_transactions").doc("tx-1").set({
    transactionId: "tx-1",
    orgId: ORG,
    status: "SETTLED",
    chain: "evm",
    currency: "USD",
    amountMinor: 1_000,
    settledAtMs: nowMs - hour,
  });
  await db().collection("payment_transactions").doc("tx-2").set({
    transactionId: "tx-2",
    orgId: ORG,
    status: "SETTLED",
    chain: "solana",
    currency: "USDC",
    amountMinor: 2_500,
    settledAtMs: nowMs - hour,
  });

  await db().collection("usage_events").doc("use-1").set({
    eventId: "use-1",
    orgId: ORG,
    metric: "inference.tokens",
    quantity: 100,
    occurredAt: new Date(nowMs - hour),
  });
  await db().collection("usage_events").doc("use-2").set({
    eventId: "use-2",
    orgId: ORG,
    metric: "documents.uploaded",
    quantity: 2,
    occurredAt: new Date(nowMs - 2 * hour),
  });
}

let nowMs = 0;

beforeAll(() => {
  expect(process.env["FIRESTORE_EMULATOR_HOST"], "requires the Firestore emulator").toBeDefined();
  expect(process.env["STORAGE_EMULATOR_HOST"], "requires the Storage emulator").toBeDefined();
});

afterAll(async () => {
  await wipe();
});

beforeEach(async () => {
  nowMs = Date.now();
  await wipe();
  await seedFixtures(nowMs);
});

function period(fromMs: number, toMs: number) {
  return { fromMs, toMs };
}

describe("getOrgAnalytics", () => {
  it("aggregates stored data for an org admin", async () => {
    const hour = 60 * 60 * 1000;
    const response = (await getOrgAnalytics.run(
      call({ orgId: ORG, period: period(nowMs - 24 * hour, nowMs + hour) }, ADMIN),
    )) as OrgAnalytics;

    expect(response.totals.inference).toMatchObject({
      requests: 3,
      succeeded: 2,
      failed: 1,
      running: 0,
      tokens: 30,
      latencyMs: { p50: 200, p95: 300, samples: 3 },
      byMode: { cloud: 2, local: 1 },
      byProvider: { "firebase-ai-logic": 2, local: 1 },
      errorCodes: { MODEL_UNAVAILABLE: 1 },
    });
    expect(response.totals.inference.errorRate).toBeCloseTo(1 / 3, 10);

    expect(response.totals.runs.agents).toMatchObject({
      total: 2,
      succeeded: 1,
      failed: 1,
      successRate: 0.5,
      meanDurationMs: 750,
      durationSamples: 2,
    });
    expect(response.totals.runs.workflows.successRate).toBe(1);
    expect(response.totals.documents).toMatchObject({
      total: 2,
      byKind: { image: 1, video: 1 },
      byStatus: { indexed: 1, metadata_only: 1 },
    });
    expect(response.totals.payments).toEqual({
      settledCount: 2,
      byChainCurrency: {
        "evm:USD": { count: 1, amountMinor: 1_000 },
        "solana:USDC": { count: 1, amountMinor: 2_500 },
      },
    });
    expect(response.totals.usage).toEqual({
      total: 102,
      byMetric: { "documents.uploaded": 2, "inference.tokens": 100 },
    });

    const quota = response.quota.metrics.find((metric) => metric.metric === "inference.tokens");
    expect(quota).toEqual({
      metric: "inference.tokens",
      committed: 800,
      reserved: 100,
      limit: 1_000,
      utilisationBps: 9_000,
    });
    expect(response.quota.period).toBe(currentPeriod(nowMs));
    expect(response.truncated).toBe(false);
    expect(response.series.buckets.length).toBeGreaterThan(0);
    expect(response.series.inferenceRequests.reduce((sum, value) => sum + value, 0)).toBe(3);
  });

  it("emits no PII or document text", async () => {
    const hour = 60 * 60 * 1000;
    const response = await getOrgAnalytics.run(
      call({ orgId: ORG, period: period(nowMs - 24 * hour, nowMs + hour) }, ADMIN),
    );
    const serialized = JSON.stringify(response);
    expect(serialized).not.toContain("@");
    for (const forbidden of ['"text"', '"prompt"', '"email"', '"title"', '"storagePath"', '"uid"']) {
      expect(serialized).not.toContain(forbidden);
    }
  });

  it("refuses members and outsiders with admin_required guidance", async () => {
    const hour = 60 * 60 * 1000;
    const memberError = await captureError(() =>
      getOrgAnalytics.run(
        call({ orgId: ORG, period: period(nowMs - 24 * hour, nowMs + hour) }, MEMBER),
      ),
    );
    expect(wireCode(memberError)).toBe("AUTH_DENIED");
    expect(errorMessage(memberError)).toContain("org admin");
    expect(errorMessage(memberError)).toContain("getUsageSummary");

    const outsiderError = await captureError(() =>
      getOrgAnalytics.run(
        call({ orgId: ORG, period: period(nowMs - 24 * hour, nowMs + hour) }, OUTSIDER),
      ),
    );
    expect(wireCode(outsiderError)).toBe("AUTH_DENIED");
  });

  it("refuses a range longer than 90 days", async () => {
    const day = 24 * 60 * 60 * 1000;
    const error = await captureError(() =>
      getOrgAnalytics.run(call({ orgId: ORG, period: period(nowMs - 91 * day, nowMs) }, ADMIN)),
    );
    expect(wireCode(error)).toBe("DOCUMENT_INVALID");
  });

  it("sets truncated when a collection scan saturates", async () => {
    const hour = 60 * 60 * 1000;
    const ref = db();
    for (let offset = 0; offset < 2_000; offset += 400) {
      const batch = ref.batch();
      for (let index = offset; index < Math.min(offset + 400, 2_000); index += 1) {
        batch.set(ref.collection("agent_runs").doc(`trunc-${index}`), {
          runId: `trunc-${index}`,
          orgId: TRUNC_ORG,
          status: "completed",
          phase: "COMPLETED",
          startedAtMs: nowMs - hour,
          endedAtMs: nowMs - hour + 100,
        });
      }
      await batch.commit();
    }

    const response = (await getOrgAnalytics.run(
      call({ orgId: TRUNC_ORG, period: period(nowMs - 24 * hour, nowMs + hour) }, ADMIN),
    )) as OrgAnalytics;
    expect(response.truncated).toBe(true);
    expect(response.totals.runs.agents.total).toBe(2_000);
  }, 60_000);
});

describe("exportOrgAudit", () => {
  async function seedAudit(): Promise<void> {
    await appendAuditEvent({
      orgId: ORG,
      actor: { uid: ADMIN, type: "user", roleIds: ["org.owner"] },
      action: "organization.member.invited",
      targetPath: `organizations/${ORG}/invitations/inv-1`,
      targetId: "inv-1",
      correlationId: "corr-audit-1",
      metadata: { email: "person@example.com" },
    });
    await appendAuditEvent({
      orgId: ORG,
      actor: { uid: ADMIN, type: "user", roleIds: ["org.owner"] },
      action: "organization.member.roles_changed",
      targetPath: `organizations/${ORG}/memberships/${MEMBER}`,
      targetId: MEMBER,
      correlationId: "corr-audit-2",
    });
  }

  it("writes sanitized JSONL, records the retention marker and audits the export", async () => {
    await seedAudit();
    const hour = 60 * 60 * 1000;
    const result = (await exportOrgAudit.run(
      call({ orgId: ORG, fromMs: nowMs - hour, toMs: nowMs + hour, format: "jsonl" }, ADMIN),
    )) as { storagePath: string; count: number; expiresAtMs: number };

    expect(result.count).toBe(2);
    expect(result.storagePath.startsWith(`orgs/${ORG}/exports/audit-`)).toBe(true);
    expect(result.storagePath.endsWith(".jsonl")).toBe(true);
    expect(result.expiresAtMs).toBeGreaterThan(nowMs + 23 * hour);
    expect(result.expiresAtMs).toBeLessThanOrEqual(nowMs + 25 * hour);

    const [body] = await storage().file(result.storagePath).download();
    const lines = body.toString("utf8").trimEnd().split("\n");
    expect(lines).toHaveLength(2);
    const rows = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    for (const row of rows) {
      expect(Object.keys(row).sort()).toEqual(
        [
          "action",
          "actorType",
          "actorUid",
          "correlationId",
          "metadata",
          "occurredAtIso",
          "seq",
          "targetId",
          "targetPath",
        ].sort(),
      );
    }
    const serialized = body.toString("utf8");
    expect(serialized).not.toContain("person@example.com");
    expect(serialized).not.toContain('"ip"');
    expect(serialized).not.toContain('"hash"');
    expect(serialized).toContain("[redacted-email]");

    const tasks = await db()
      .collection("organizations")
      .doc(ORG)
      .collection("export_tasks")
      .get();
    expect(tasks.size).toBe(1);
    const task = tasks.docs[0];
    expect(task?.get("scope")).toBe("audit");
    expect(task?.get("path")).toBe(result.storagePath);
    expect(task?.get("recordCount")).toBe(2);
    expect(task?.get("completedAtMs")).toBeTypeOf("number");

    const exportAudit = await db()
      .collection("audit_events")
      .where("orgId", "==", ORG)
      .where("action", "==", "org.audit.exported")
      .get();
    expect(exportAudit.size).toBe(1);
  });

  it("refuses members, oversized ranges and unsupported formats", async () => {
    const hour = 60 * 60 * 1000;
    const memberError = await captureError(() =>
      exportOrgAudit.run(call({ orgId: ORG, fromMs: nowMs - hour, toMs: nowMs, format: "jsonl" }, MEMBER)),
    );
    expect(wireCode(memberError)).toBe("AUTH_DENIED");
    expect(errorMessage(memberError)).toContain("org admin");

    const day = 24 * 60 * 60 * 1000;
    const rangeError = await captureError(() =>
      exportOrgAudit.run(
        call({ orgId: ORG, fromMs: nowMs - 32 * day, toMs: nowMs, format: "jsonl" }, ADMIN),
      ),
    );
    expect(wireCode(rangeError)).toBe("DOCUMENT_INVALID");

    const formatError = await captureError(() =>
      exportOrgAudit.run(call({ orgId: ORG, fromMs: nowMs - hour, toMs: nowMs, format: "csv" }, ADMIN)),
    );
    expect(wireCode(formatError)).toBe("DOCUMENT_INVALID");
  });
});
