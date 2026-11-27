/**
 * Organisation analytics (module O) + audit export.
 *
 * `getOrgAnalytics` — admin-only org-wide numbers, aggregated from stored data
 * only (`usage_events`, `inference_executions`, `agent_runs`, `workflow_runs`,
 * `documents`, `payment_transactions`) plus the current-period quota counters.
 * Members get `AUTH_DENIED reason admin_required` and are pointed at
 * `getUsageSummary` for their own scope. Scans are bounded (≤2 000 docs per
 * collection) and the response says `truncated: true` when any scan saturated.
 *
 * `exportOrgAudit` — admin-only JSONL export of sanitized audit rows to
 * `orgs/{orgId}/exports/audit-<id>.jsonl`, with an `export_tasks` marker the
 * existing 24 h export purge already deletes. The export itself is audited.
 *
 * No PII: the analytics payload carries ids and counts only (no emails, prompts
 * or document text). Audit rows are sanitized (no IP, no hashes, metadata
 * strings pass through `sanitizeForLog`).
 */

import { z } from "zod";
import { Collections, defaultBucketName, getAdminStorage, getDb } from "../lib/firebase";
import { defineCallable } from "../lib/callable";
import { appendAuditEvent } from "../lib/audit";
import { createFirestoreAuthzSource } from "../lib/authz-firestore";
import {
  ADMIN_ROLE_KEYS,
  hasAnyRole,
  requireMember,
  requireOrgEntitlement,
  type Caller,
  type MembershipRecord,
} from "../lib/authz";
import { AurelithError, newCorrelationId } from "../lib/errors";
import { documentIdSchema } from "../lib/validation";
import { readMillis, readNumber, readString } from "../lib/values";
import { sanitizeForLog } from "../lib/log";
import { consumeRateLimit } from "../guards/rate-limit";
import { currentPeriod, readPeriodTotal, readReservedTotal } from "../lib/usage-ledger";
import { selectActiveEntitlement } from "../modules/inference";
import { EXPORT_RETENTION_MS } from "../privacy/purge";
import {
  ANALYTICS_MAX_RANGE_MS,
  ANALYTICS_SCAN_LIMIT,
  AUDIT_EXPORT_MAX_EVENTS,
  AUDIT_EXPORT_MAX_RANGE_MS,
  aggregateOrgAnalytics,
  type AnalyticsRange,
  type DocumentRow,
  type Granularity,
  type InferenceRow,
  type OrgAnalytics,
  type PaymentRow,
  type QuotaMetricRow,
  type RunRow,
  type UsageRow,
} from "./aggregate";

export { ANALYTICS_MAX_RANGE_MS, ANALYTICS_SCAN_LIMIT, AUDIT_EXPORT_MAX_EVENTS, AUDIT_EXPORT_MAX_RANGE_MS };

/** Metric → entitlement whose `quotaRemaining` is the enforced period limit. */
export const QUOTA_ENTITLEMENT_BY_METRIC: Readonly<Record<string, string>> = {
  "inference.tokens": "intelligence.cloud",
  "local.inference.tokens": "intelligence.local",
};

const ADMIN_REQUIRED_MESSAGE =
  "Org-wide analytics require an org admin. Members can call getUsageSummary for their own usage.";

function requireOrgAdmin(caller: Caller, orgId: string): MembershipRecord {
  const membership = requireMember(caller, orgId);
  if (!hasAnyRole(caller, orgId, ADMIN_ROLE_KEYS)) {
    throw new AurelithError("AUTH_DENIED", ADMIN_REQUIRED_MESSAGE, {
      reason: "admin_required",
      diagnostics: { orgId },
    });
  }
  return membership;
}

function assertRange(range: AnalyticsRange, maxRangeMs: number, what: string): void {
  if (range.toMs <= range.fromMs) {
    throw new AurelithError("DOCUMENT_INVALID", "Period end must be after its start.", {
      reason: "period_invalid",
    });
  }
  if (range.toMs - range.fromMs > maxRangeMs) {
    throw new AurelithError("DOCUMENT_INVALID", "Requested period is too large.", {
      reason: "period_too_large",
      diagnostics: { days: Math.ceil((range.toMs - range.fromMs) / (24 * 60 * 60 * 1000)), what },
    });
  }
}

function toInferenceRow(data: Record<string, unknown>): InferenceRow {
  return {
    status: readString(data["status"]) ?? null,
    mode: readString(data["mode"]) ?? null,
    provider: readString(data["provider"]) ?? null,
    latencyMs: readNumber(data["latencyMs"]) ?? null,
    billedTokens: readNumber(data["billedTokens"]) ?? null,
    errorCode: readString(data["errorCode"]) ?? null,
    startedAtMs: readMillis(data["startedAtMs"]) ?? readMillis(data["startedAt"]) ?? null,
  };
}

function toRunRow(data: Record<string, unknown>): RunRow {
  return {
    status: readString(data["status"]) ?? null,
    phase: readString(data["phase"]) ?? null,
    startedAtMs: readMillis(data["startedAtMs"]) ?? readMillis(data["startedAt"]) ?? null,
    endedAtMs: readMillis(data["endedAtMs"]) ?? readMillis(data["endedAt"]) ?? null,
  };
}

function toDocumentRow(data: Record<string, unknown>): DocumentRow {
  return {
    kind: readString(data["kind"]) ?? null,
    status: readString(data["status"]) ?? null,
    createdAtMs: readMillis(data["createdAt"]) ?? null,
  };
}

function toPaymentRow(data: Record<string, unknown>): PaymentRow {
  return {
    chain: readString(data["chain"]) ?? null,
    currency: readString(data["currency"]) ?? null,
    amountMinor: readNumber(data["amountMinor"]) ?? null,
  };
}

function toUsageRow(data: Record<string, unknown>): UsageRow {
  return {
    metric: readString(data["metric"]) ?? null,
    quantity: readNumber(data["quantity"]) ?? null,
    occurredAtMs: readMillis(data["occurredAt"]) ?? readMillis(data["createdAt"]) ?? null,
  };
}

/** Union of committed and reserved metric keys in one billing period. */
export function quotaMetricKeys(counters: unknown, period: string): string[] {
  if (typeof counters !== "object" || counters === null) return [];
  const periodValue = Object.fromEntries(Object.entries(counters))[period];
  if (typeof periodValue !== "object" || periodValue === null) return [];
  const keys = new Set<string>();
  for (const key of Object.keys(periodValue)) {
    if (key === "__total") continue;
    keys.add(key.startsWith("reserved.") ? key.slice("reserved.".length) : key);
  }
  return [...keys].sort();
}

function quotaMetricsFor(params: {
  readonly counters: unknown;
  readonly period: string;
  readonly entitlements: Parameters<typeof selectActiveEntitlement>[0];
  readonly nowMs: number;
}): QuotaMetricRow[] {
  return quotaMetricKeys(params.counters, params.period).map((metric) => {
    const entitlementKey = QUOTA_ENTITLEMENT_BY_METRIC[metric];
    const entitlement =
      entitlementKey === undefined
        ? undefined
        : selectActiveEntitlement(params.entitlements, [entitlementKey], params.nowMs);
    return {
      metric,
      committed: readPeriodTotal(params.counters, params.period, metric),
      reserved: readReservedTotal(params.counters, params.period, metric),
      limit: entitlement?.quotaRemaining ?? null,
    };
  });
}

const periodSchema = z
  .object({
    fromMs: z.number().int().nonnegative(),
    toMs: z.number().int().positive(),
  })
  .strict();

const analyticsSchema = z
  .object({
    orgId: documentIdSchema(),
    period: periodSchema,
    granularity: z.enum(["day", "week"]).default("day"),
  })
  .strict();

export const getOrgAnalytics = defineCallable(
  { timeoutSeconds: 120, memory: "512MiB" },
  analyticsSchema,
  async ({ caller, data, nowMs }): Promise<OrgAnalytics> => {
    requireOrgAdmin(caller, data.orgId);
    await requireOrgEntitlement(
      createFirestoreAuthzSource(),
      data.orgId,
      "analytics.advanced",
      nowMs,
    );
    await consumeRateLimit({
      tier: "callable.read",
      uid: caller.uid,
      orgId: data.orgId,
      nowMs,
    });
    assertRange(data.period, ANALYTICS_MAX_RANGE_MS, "analytics");

    const { fromMs, toMs } = data.period;
    const from = new Date(fromMs);
    const to = new Date(toMs);
    const db = getDb();
    const granularity: Granularity = data.granularity;

    const [inference, agents, workflows, documents, payments, usage, orgSnap, entitlements] =
      await Promise.all([
        db
          .collection(Collections.inferenceExecutions)
          .where("orgId", "==", data.orgId)
          .where("startedAtMs", ">=", fromMs)
          .where("startedAtMs", "<", toMs)
          .limit(ANALYTICS_SCAN_LIMIT)
          .get(),
        db
          .collection(Collections.agentRuns)
          .where("orgId", "==", data.orgId)
          .where("startedAtMs", ">=", fromMs)
          .where("startedAtMs", "<", toMs)
          .limit(ANALYTICS_SCAN_LIMIT)
          .get(),
        db
          .collection(Collections.workflowRuns)
          .where("orgId", "==", data.orgId)
          .where("startedAtMs", ">=", fromMs)
          .where("startedAtMs", "<", toMs)
          .limit(ANALYTICS_SCAN_LIMIT)
          .get(),
        db
          .collection(Collections.documents)
          .where("orgId", "==", data.orgId)
          .where("createdAt", ">=", from)
          .where("createdAt", "<", to)
          .limit(ANALYTICS_SCAN_LIMIT)
          .get(),
        db
          .collection(Collections.paymentTransactions)
          .where("orgId", "==", data.orgId)
          .where("status", "==", "SETTLED")
          .where("settledAtMs", ">=", fromMs)
          .where("settledAtMs", "<", toMs)
          .limit(ANALYTICS_SCAN_LIMIT)
          .get(),
        db
          .collection(Collections.usageEvents)
          .where("orgId", "==", data.orgId)
          .where("occurredAt", ">=", from)
          .where("occurredAt", "<", to)
          .limit(ANALYTICS_SCAN_LIMIT)
          .get(),
        db.collection(Collections.organizations).doc(data.orgId).get(),
        createFirestoreAuthzSource().getEntitlementsForOrg(data.orgId),
      ]);

    const billingPeriod = currentPeriod(nowMs);
    const counters: unknown = orgSnap.exists ? orgSnap.get("usageCounters") : undefined;

    const truncated =
      inference.size >= ANALYTICS_SCAN_LIMIT ||
      agents.size >= ANALYTICS_SCAN_LIMIT ||
      workflows.size >= ANALYTICS_SCAN_LIMIT ||
      documents.size >= ANALYTICS_SCAN_LIMIT ||
      payments.size >= ANALYTICS_SCAN_LIMIT ||
      usage.size >= ANALYTICS_SCAN_LIMIT;

    return aggregateOrgAnalytics({
      range: { fromMs, toMs },
      granularity,
      billingPeriod,
      inference: inference.docs.map((doc) => toInferenceRow(doc.data())),
      agentRuns: agents.docs.map((doc) => toRunRow(doc.data())),
      workflowRuns: workflows.docs.map((doc) => toRunRow(doc.data())),
      documents: documents.docs.map((doc) => toDocumentRow(doc.data())),
      payments: payments.docs.map((doc) => toPaymentRow(doc.data())),
      usage: usage.docs.map((doc) => toUsageRow(doc.data())),
      quotaMetrics: quotaMetricsFor({
        counters,
        period: billingPeriod,
        entitlements,
        nowMs,
      }),
      truncated,
    });
  },
);

// ---------------------------------------------------------------------------
// Audit export
// ---------------------------------------------------------------------------

export interface AuditExportRow {
  readonly seq: number | null;
  readonly action: string | null;
  readonly targetPath: string | null;
  readonly targetId: string | null;
  readonly actorUid: string | null;
  readonly actorType: string | null;
  readonly occurredAtIso: string | null;
  readonly correlationId: string | null;
  readonly metadata: Readonly<Record<string, string | number | boolean>> | null;
}

function sanitizeMetadata(value: unknown): Record<string, string | number | boolean> | null {
  if (typeof value !== "object" || value === null) return null;
  const entries: Array<[string, string | number | boolean]> = [];
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === "string") entries.push([key, sanitizeForLog(entry)]);
    else if (typeof entry === "number" && Number.isFinite(entry)) entries.push([key, entry]);
    else if (typeof entry === "boolean") entries.push([key, entry]);
  }
  if (entries.length === 0) return null;
  return Object.fromEntries(entries.sort(([left], [right]) => left.localeCompare(right)));
}

/** Allow-listed audit fields only: no IP, no hashes, no role arrays. */
export function sanitizeAuditRow(data: Record<string, unknown>): AuditExportRow {
  const targetPath = readString(data["targetPath"]);
  const correlationId = readString(data["correlationId"]);
  return {
    seq: readNumber(data["seq"]) ?? null,
    action: readString(data["action"]) ?? null,
    targetPath: targetPath === undefined ? null : sanitizeForLog(targetPath),
    targetId: readString(data["targetId"]) ?? null,
    actorUid: readString(data["actorUid"]) ?? null,
    actorType: readString(data["actorType"]) ?? null,
    occurredAtIso: readString(data["occurredAtIso"]) ?? null,
    correlationId: correlationId === undefined ? null : sanitizeForLog(correlationId),
    metadata: sanitizeMetadata(data["metadata"]),
  };
}

export function auditRowsToJsonl(rows: readonly AuditExportRow[]): string {
  return rows.map((row) => JSON.stringify(row)).join("\n") + (rows.length > 0 ? "\n" : "");
}

const auditExportSchema = z
  .object({
    orgId: documentIdSchema(),
    fromMs: z.number().int().nonnegative(),
    toMs: z.number().int().positive(),
    format: z.literal("jsonl"),
  })
  .strict();

export interface AuditExportResult {
  readonly storagePath: string;
  readonly count: number;
  readonly expiresAtMs: number;
}

export const exportOrgAudit = defineCallable(
  { timeoutSeconds: 120, memory: "512MiB", consumeAppCheckToken: true },
  auditExportSchema,
  async ({ caller, data, correlationId, ip, nowMs }): Promise<AuditExportResult> => {
    const membership = requireOrgAdmin(caller, data.orgId);
    await requireOrgEntitlement(
      createFirestoreAuthzSource(),
      data.orgId,
      "organization.audit",
      nowMs,
    );
    await consumeRateLimit({
      tier: "callable.write",
      uid: caller.uid,
      orgId: data.orgId,
      nowMs,
    });
    assertRange({ fromMs: data.fromMs, toMs: data.toMs }, AUDIT_EXPORT_MAX_RANGE_MS, "audit_export");

    const snap = await getDb()
      .collection(Collections.auditEvents)
      .where("orgId", "==", data.orgId)
      .where("createdAt", ">=", new Date(data.fromMs))
      .where("createdAt", "<", new Date(data.toMs))
      .orderBy("createdAt", "asc")
      .limit(AUDIT_EXPORT_MAX_EVENTS + 1)
      .get();

    if (snap.size > AUDIT_EXPORT_MAX_EVENTS) {
      throw new AurelithError("DOCUMENT_TOO_LARGE", "Audit export exceeds the event cap.", {
        reason: "audit_export_range_too_large",
        diagnostics: { limit: AUDIT_EXPORT_MAX_EVENTS },
      });
    }

    const rows = snap.docs.map((doc) => sanitizeAuditRow(doc.data()));
    const body = Buffer.from(auditRowsToJsonl(rows), "utf8");

    const taskId = newCorrelationId();
    const fileName = `audit-${taskId}.jsonl`;
    const storagePath = `orgs/${data.orgId}/exports/${fileName}`;
    const expiresAtMs = nowMs + EXPORT_RETENTION_MS;
    await getAdminStorage()
      .bucket(defaultBucketName())
      .file(storagePath)
      .save(body, {
        contentType: "application/x-ndjson",
        resumable: false,
        metadata: { cacheControl: "private, max-age=0" },
      });

    // Marker consumed by the existing export purge (24 h retention).
    const taskRef = getDb()
      .collection(Collections.organizations)
      .doc(data.orgId)
      .collection("export_tasks")
      .doc(taskId);
    await taskRef.set({
      taskId,
      scope: "audit",
      orgId: data.orgId,
      status: "completed",
      path: storagePath,
      bytes: body.byteLength,
      recordCount: rows.length,
      fromMs: data.fromMs,
      toMs: data.toMs,
      requestedAtMs: nowMs,
      completedAtMs: nowMs,
      requestedBy: caller.uid,
      correlationId,
      expiresAtMs,
    });

    await appendAuditEvent({
      orgId: data.orgId,
      actor: { uid: caller.uid, type: "user", roleIds: membership.roleIds },
      action: "org.audit.exported",
      targetPath: `${Collections.organizations}/${data.orgId}/export_tasks/${taskId}`,
      targetId: taskId,
      after: {
        count: rows.length,
        fromMs: data.fromMs,
        toMs: data.toMs,
        bytes: body.byteLength,
      },
      correlationId,
      ...(ip === undefined ? {} : { ip }),
    });

    console.log(
      JSON.stringify({
        severity: "INFO",
        message: "org_audit_exported",
        orgId: data.orgId,
        count: rows.length,
        bytes: body.byteLength,
        correlationId,
      }),
    );

    return { storagePath, count: rows.length, expiresAtMs };
  },
);
