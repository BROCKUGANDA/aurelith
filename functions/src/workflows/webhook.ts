/**
 * Workflow webhook trigger (HTTPS).
 *
 * Trust boundary: the per-workflow HMAC secret stored in Secret Manager. The
 * signed canonical string binds every routing input — method, path, workflowId,
 * idempotency key and the raw body — so a captured body cannot be replayed
 * against another workflow, org or idempotency key:
 *
 *   `${timestampSeconds}.${method}\n${path}\n${workflowId}\n${idempotencyKey}\n${rawBody}`
 *
 * Header format is the same `t=<unix>,v1=<hex>` envelope used by the fiat
 * webhook (`parseStripeSignatureHeader`), with a 300 s tolerance.
 *
 * Before a run starts the handler re-checks the stored workflow state: the
 * version's trigger must be `webhook`, the workflow must be `published`, the
 * org must hold the `workflows.execute` entitlement, and the workflow owner must
 * still be an active contributor member. Calls are rate-limited per workflow and
 * per org. Idempotency: `x-idempotency-key` is required and determines the run
 * document id, so a replayed delivery returns the existing run.
 */

import { onRequest, type Request } from "firebase-functions/v2/https";
import type { Response } from "express";
import { createHmac, timingSafeEqual } from "node:crypto";
import { Collections, getDb } from "../lib/firebase";
import { sha256Hex } from "../lib/audit";
import { AurelithError, isAurelithError, newCorrelationId, redactForLog } from "../lib/errors";
import { readString } from "../lib/values";
import { CONTRIBUTOR_ROLE_KEYS, requireOrgEntitlement } from "../lib/authz";
import { createFirestoreAuthzSource } from "../lib/authz-firestore";
import { FUNCTIONS_REGION } from "../config";
import {
  STRIPE_TOLERANCE_SECONDS,
  parseStripeSignatureHeader,
} from "../payments/fiat/stripe";
import { createSecretStore } from "../integrations/secrets";
import { consumeRateLimit } from "../guards/rate-limit";
import { startRun } from "./callables";
import { WORKFLOWS_EXECUTE_ENTITLEMENT } from "./callables";
import { definitionFromVersionData } from "./schedule-support";

const SECRET_REF_PATTERN = /^projects\/[a-z0-9-]+\/secrets\/[A-Za-z0-9_-]+\/versions\/[0-9]+$/;

function respond(
  res: Response,
  status: number,
  body: Readonly<Record<string, unknown>>,
  correlationId: string,
): void {
  res.status(status).set("cache-control", "no-store").json({ ...body, correlationId });
}

export interface WorkflowWebhookSignatureInput {
  readonly timestampSeconds: number;
  readonly method: string;
  readonly path: string;
  readonly workflowId: string;
  readonly idempotencyKey: string;
  readonly rawBody: Buffer | string;
}

/** Pure canonical byte string covered by the signature. */
export function workflowWebhookSignaturePayload(input: WorkflowWebhookSignatureInput): string {
  return (
    `${input.timestampSeconds}.` +
    `${input.method.toUpperCase()}\n` +
    `${input.path}\n` +
    `${input.workflowId}\n` +
    `${input.idempotencyKey}\n` +
    input.rawBody.toString()
  );
}

export function computeWorkflowWebhookSignature(
  secret: string,
  input: WorkflowWebhookSignatureInput,
): string {
  return createHmac("sha256", secret)
    .update(workflowWebhookSignaturePayload(input))
    .digest("hex");
}

export interface WorkflowSignatureVerdict {
  readonly valid: boolean;
  readonly reason?: string;
  readonly timestamp?: number;
}

/** Pure verification; `nowMs` injected so clock skew is testable. */
export function verifyWorkflowWebhookSignature(params: {
  readonly secret: string;
  readonly header: string | undefined;
  readonly method: string;
  readonly path: string;
  readonly workflowId: string;
  readonly idempotencyKey: string;
  readonly rawBody: Buffer;
  readonly nowMs: number;
  readonly toleranceSeconds?: number;
}): WorkflowSignatureVerdict {
  const toleranceSeconds = params.toleranceSeconds ?? STRIPE_TOLERANCE_SECONDS;
  if (params.header === undefined || params.header.trim() === "") {
    return { valid: false, reason: "missing_signature_header" };
  }
  const parsed = parseStripeSignatureHeader(params.header);
  if (parsed.timestamp === undefined) return { valid: false, reason: "missing_timestamp" };
  if (parsed.signatures.length === 0) return { valid: false, reason: "missing_v1_signature" };

  const ageSeconds = params.nowMs / 1000 - parsed.timestamp;
  if (ageSeconds > toleranceSeconds) {
    return { valid: false, reason: "signature_timestamp_too_old", timestamp: parsed.timestamp };
  }
  if (-ageSeconds > toleranceSeconds) {
    return { valid: false, reason: "signature_timestamp_in_future", timestamp: parsed.timestamp };
  }

  const expected = Buffer.from(
    computeWorkflowWebhookSignature(params.secret, {
      timestampSeconds: parsed.timestamp,
      method: params.method,
      path: params.path,
      workflowId: params.workflowId,
      idempotencyKey: params.idempotencyKey,
      rawBody: params.rawBody,
    }),
    "utf8",
  );
  for (const candidate of parsed.signatures) {
    const provided = Buffer.from(candidate, "utf8");
    if (provided.length === expected.length && timingSafeEqual(provided, expected)) {
      return { valid: true, timestamp: parsed.timestamp };
    }
  }
  return { valid: false, reason: "signature_mismatch", timestamp: parsed.timestamp };
}

/** Test seam: replaces Secret Manager reads for the webhook secret only. */
let secretResolverOverride: ((secretRef: string) => Promise<string>) | null = null;

export function setWorkflowSecretResolverForTests(
  resolver: ((secretRef: string) => Promise<string>) | null,
): void {
  secretResolverOverride = resolver;
}

/**
 * Resolves the workflow's `secretRef` (Secret Manager). Returns `null` for an
 * absent/foreign reference or an unreadable secret; the caller responds 503.
 */
async function resolveWorkflowSecret(secretRef: string | undefined): Promise<string | null> {
  if (secretRef === undefined || !SECRET_REF_PATTERN.test(secretRef)) return null;
  const configuredProject = process.env["AURELITH_SECRET_PROJECT"];
  if (
    configuredProject !== undefined &&
    configuredProject.trim() !== "" &&
    !secretRef.startsWith(`projects/${configuredProject.trim()}/secrets/`)
  ) {
    return null;
  }
  try {
    const value = await (secretResolverOverride ?? ((ref: string) => createSecretStore().get(ref)))(
      secretRef,
    );
    return value.trim() === "" ? null : value;
  } catch {
    return null;
  }
}

interface WebhookMembership {
  readonly status: string;
  readonly roleIds: readonly string[];
}

function readMembership(data: Record<string, unknown>): WebhookMembership {
  const roleIds = Array.isArray(data["roleIds"])
    ? data["roleIds"].filter((entry): entry is string => typeof entry === "string")
    : [];
  return { status: readString(data["status"]) ?? "invited", roleIds };
}

/**
 * Resolves the run's actor: the workflow's creator must still be an active
 * contributor member of the org. Returns the membership roles for the audit.
 */
async function requireWorkflowOwnerMembership(
  orgId: string,
  createdBy: string | undefined,
): Promise<readonly string[]> {
  if (createdBy === undefined || createdBy.trim() === "") {
    throw new AurelithError("AUTH_DENIED", "Workflow has no owner record.", {
      reason: "workflow_owner_missing",
    });
  }
  const snap = await getDb()
    .collection(Collections.memberships(orgId))
    .doc(createdBy)
    .get();
  if (!snap.exists) {
    throw new AurelithError("AUTH_DENIED", undefined, { reason: "workflow_owner_not_a_member" });
  }
  const membership = readMembership(snap.data() ?? {});
  const isContributor =
    membership.status === "active" &&
    membership.roleIds.some((roleId) => (CONTRIBUTOR_ROLE_KEYS as readonly string[]).includes(roleId));
  if (!isContributor) {
    throw new AurelithError("AUTH_DENIED", undefined, {
      reason: "workflow_owner_not_a_contributor",
    });
  }
  return membership.roleIds;
}

export const workflowWebhook = onRequest(
  {
    region: FUNCTIONS_REGION,
    cors: false,
    timeoutSeconds: 300,
    memory: "512MiB",
  },
  async (req: Request, res: Response): Promise<void> => {
    const correlationId = newCorrelationId();

    if (req.method !== "POST") {
      respond(res, 405, { code: "AUTH_DENIED", message: "POST required." }, correlationId);
      return;
    }

    const workflowId = typeof req.query["workflowId"] === "string" ? req.query["workflowId"] : "";
    if (workflowId.trim() === "") {
      respond(res, 400, { code: "DOCUMENT_INVALID", message: "workflowId is required." }, correlationId);
      return;
    }

    try {
      const db = getDb();
      const workflowSnap = await db.collection(Collections.workflows).doc(workflowId).get();
      const status = workflowSnap.exists ? readString(workflowSnap.get("status")) : undefined;
      const versionId = workflowSnap.exists ? readString(workflowSnap.get("publishedVersionId")) : undefined;
      const orgId = workflowSnap.exists ? readString(workflowSnap.get("orgId")) : undefined;
      if (!workflowSnap.exists || status !== "published" || versionId === undefined || orgId === undefined) {
        // Unknown and disabled are deliberately indistinguishable.
        respond(res, 404, { code: "DOCUMENT_INVALID", message: "Workflow not found." }, correlationId);
        return;
      }

      const secret = await resolveWorkflowSecret(readString(workflowSnap.get("secretRef")));
      if (secret === null) {
        respond(
          res,
          503,
          {
            code: "INTEGRATION_UNAVAILABLE",
            message: "Workflow webhook secret is not configured.",
            recovery: "contact_support",
            retryable: true,
            reason: "workflow_webhook_secret_unavailable",
          },
          correlationId,
        );
        return;
      }

      const idempotencyKey = req.get("x-idempotency-key");
      if (typeof idempotencyKey !== "string" || idempotencyKey.trim().length < 8) {
        respond(
          res,
          400,
          { code: "DOCUMENT_INVALID", message: "x-idempotency-key (≥8 chars) is required." },
          correlationId,
        );
        return;
      }

      const verdict = verifyWorkflowWebhookSignature({
        secret,
        header: req.get("x-aurelith-signature"),
        method: req.method,
        path: req.path,
        workflowId,
        idempotencyKey,
        rawBody: req.rawBody,
        nowMs: Date.now(),
      });
      if (!verdict.valid) {
        respond(
          res,
          401,
          {
            code: "INTEGRATION_AUTH_FAILED",
            message: "Webhook signature verification failed.",
            recovery: "contact_support",
            retryable: false,
            reason: verdict.reason,
          },
          correlationId,
        );
        return;
      }

      // Idempotent replay returns the existing run; it never starts another.
      // Checked after the gates/rate limit so a captured request cannot be
      // replayed without consuming quota, but before any graph execution.
      const runId = `wh_${sha256Hex(`${workflowId}\n${idempotencyKey}`).slice(0, 30)}`;
      const versionSnap = await db.collection(Collections.workflowVersions).doc(versionId).get();
      if (!versionSnap.exists) {
        respond(res, 500, { code: "INTERNAL_ERROR", message: "Published version missing." }, correlationId);
        return;
      }
      const definition = definitionFromVersionData(versionSnap.data() ?? {});
      if (definition.trigger !== "webhook") {
        // A workflow not published for webhook delivery is not addressable here.
        respond(res, 404, { code: "DOCUMENT_INVALID", message: "Workflow not found." }, correlationId);
        return;
      }

      const nowMs = Date.now();
      await requireOrgEntitlement(
        createFirestoreAuthzSource(),
        orgId,
        WORKFLOWS_EXECUTE_ENTITLEMENT,
        nowMs,
      );
      const actorRoleIds = await requireWorkflowOwnerMembership(
        orgId,
        readString(workflowSnap.get("createdBy")),
      );
      await consumeRateLimit({
        tier: "workflow.webhook",
        uid: `wf:${workflowId}`,
        orgId,
        nowMs,
      });

      const existingRun = await db.collection(Collections.workflowRuns).doc(runId).get();
      if (existingRun.exists) {
        respond(res, 200, { received: true, duplicate: true, runId }, correlationId);
        return;
      }

      let inputs: Record<string, unknown> = {};
      try {
        const parsed: unknown = JSON.parse(req.rawBody.toString("utf8") || "{}");
        if (typeof parsed === "object" && parsed !== null) inputs = parsed as Record<string, unknown>;
      } catch {
        respond(res, 400, { code: "DOCUMENT_INVALID", message: "Body must be JSON." }, correlationId);
        return;
      }

      const result = await startRun({
        orgId,
        workflowId,
        workflowVersionId: versionId,
        definition,
        inputs,
        trigger: { type: "webhook", id: `idem:${idempotencyKey.slice(0, 32)}` },
        actorUid: readString(workflowSnap.get("createdBy")) ?? "system:webhook",
        actorRoleIds,
        correlationId,
        nowMs,
        runId,
      });
      respond(
        res,
        200,
        {
          received: true,
          duplicate: false,
          runId,
          status: result.phase,
          steps: result.steps,
          ...(result.errorCode === undefined ? {} : { errorCode: result.errorCode }),
        },
        correlationId,
      );
    } catch (error) {
      if (isAurelithError(error)) {
        respond(
          res,
          error.httpStatus,
          { ...error.toWire(correlationId), reason: error.details.reason ?? null },
          correlationId,
        );
        return;
      }
      console.error(
        JSON.stringify({
          severity: "ERROR",
          message: "workflow_webhook_failed",
          correlationId,
          detail: error instanceof Error ? redactForLog(error.message) : typeof error,
        }),
      );
      respond(res, 500, { code: "INTERNAL_ERROR", message: "Webhook failed." }, correlationId);
    }
  },
);
