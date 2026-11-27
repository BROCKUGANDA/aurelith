import { consumeRateLimit } from "../guards/rate-limit";
/**
 * Integration callables.
 *
 * Credentials go to the SecretStore and only `secretRef` reaches Firestore;
 * every write is checked by `assertNoTokenMaterial` before it is issued.
 */
import { z } from "zod";
import { onSchedule } from "firebase-functions/v2/scheduler";
import { Collections, getDb } from "../lib/firebase";
import { defineCallable } from "../lib/callable";
import { appendAuditEvent } from "../lib/audit";
import { ConfigurationError, AurelithError, redactForLog } from "../lib/errors";
import { documentIdSchema } from "../lib/validation";
import { ADMIN_ROLE_KEYS, findActiveEntitlement, requireAnyRole } from "../lib/authz";
import { createFirestoreAuthzSource } from "../lib/authz-firestore";
import { readMillis, readNumber, readString } from "../lib/values";
import { FUNCTIONS_REGION } from "../config";
import { notifyOrgAdmins, notifyPlatformAdmins } from "../notifications/create";
import { getAdapter } from "./adapters";
import { breakerDecision, breakerFromDoc, recordFailure, recordSuccess } from "./circuit";
import { createSecretStore, type SecretStore } from "./secrets";
import { isSaturated } from "../guards/saturation";
import { createOAuthState, consumeOAuthState, STATE_TTL_MS } from "./state";
import {
  CONFIG_SCHEMAS,
  INTEGRATION_STATUSES,
  PROVIDERS,
  assertNoTokenMaterial,
  isProviderId,
  resolveAllowedHosts,
  type IntegrationRecord,
} from "./types";

export const FAILURES_BEFORE_NOTIFY = 3;
export const INTEGRATIONS_CONNECT_ENTITLEMENT = "integrations.connect";

/** X3: connector management needs the entitlement in addition to an admin role. */
async function requireIntegrationsManage(orgId: string, nowMs: number): Promise<void> {
  const records = await createFirestoreAuthzSource().getEntitlementsForOrg(orgId);
  const entitlement = findActiveEntitlement(records, { key: INTEGRATIONS_CONNECT_ENTITLEMENT }, nowMs);
  if (entitlement === undefined) {
    throw new AurelithError("ENTITLEMENT_DENIED", undefined, {
      reason: "missing_integrations_connect",
      diagnostics: { key: INTEGRATIONS_CONNECT_ENTITLEMENT },
    });
  }
}

const providerIdSchema = z.enum(PROVIDERS);

const listSchema = z.object({ orgId: documentIdSchema() }).strict();
const beginSchema = z
  .object({
    orgId: documentIdSchema(),
    providerId: providerIdSchema,
    redirectUri: z.string().url().max(500),
  })
  .strict();
const completeSchema = z
  .object({
    orgId: documentIdSchema(),
    providerId: providerIdSchema,
    state: z.string().trim().min(16).max(200),
    code: z.string().trim().min(1).max(2_000).optional(),
    secret: z.string().trim().min(8).max(2_000).optional(),
    config: z.record(z.string(), z.unknown()),
  })
  .strict();
const disconnectSchema = z
  .object({
    orgId: documentIdSchema(),
    integrationId: documentIdSchema(),
    reason: z.string().trim().min(3).max(500),
  })
  .strict();
const integrationRefSchema = z
  .object({ orgId: documentIdSchema(), integrationId: documentIdSchema() })
  .strict();

export function integrationDocumentId(orgId: string, providerId: string, identityRef: string): string {
  return `int_${orgId.slice(0, 10)}_${providerId}_${identityRef.replace(/[^A-Za-z0-9]/g, "").slice(0, 40)}`;
}

export function readIntegration(integrationId: string, data: Record<string, unknown>): IntegrationRecord {
  const orgId = readString(data["orgId"]);
  const provider = readString(data["provider"]);
  const status = readString(data["status"]);
  if (orgId === undefined || provider === undefined || !isProviderId(provider) || status === undefined) {
    throw new AurelithError("INTERNAL_ERROR", undefined, { reason: "integration_malformed" });
  }
  const capabilities = Array.isArray(data["capabilities"])
    ? (data["capabilities"] as unknown[]).filter((entry): entry is string => typeof entry === "string")
    : [];
  const config = typeof data["config"] === "object" && data["config"] !== null
    ? (data["config"] as Record<string, unknown>)
    : {};
  return {
    integrationId,
    orgId,
    provider,
    status: (INTEGRATION_STATUSES as readonly string[]).includes(status)
      ? (status as IntegrationRecord["status"])
      : "error",
    secretRef: readString(data["secretRef"]) ?? null,
    capabilities,
    allowedHosts: Array.isArray(data["allowedHosts"])
      ? (data["allowedHosts"] as unknown[]).filter((entry): entry is string => typeof entry === "string")
      : [],
    events: Array.isArray(data["events"])
      ? (data["events"] as unknown[]).filter((entry): entry is string => typeof entry === "string")
      : [],
    config,
    providerRef: readString(data["providerRef"]) ?? null,
    identityRef: readString(data["identityRef"]) ?? null,
    lastCheckAtMs: readMillis(data["lastCheckAt"]) ?? null,
    lastErrorCode: readString(data["lastErrorCode"]) ?? null,
    consecutiveFailures: readNumber(data["consecutiveFailures"]) ?? 0,
    circuitOpenUntilMs: readNumber(data["circuitOpenUntilMs"]) ?? null,
  };
}

async function loadIntegrationDoc(orgId: string, integrationId: string): Promise<IntegrationRecord> {
  const snap = await getDb().collection(Collections.integrations).doc(integrationId).get();
  if (!snap.exists) {
    throw new AurelithError("DOCUMENT_INVALID", "Integration not found.", { reason: "integration_missing" });
  }
  const record = readIntegration(integrationId, snap.data() ?? {});
  if (record.orgId !== orgId) {
    // Cross-tenant id probing gets the same answer as a missing document.
    throw new AurelithError("DOCUMENT_INVALID", "Integration not found.", { reason: "integration_missing" });
  }
  return record;
}

export function sanitiseIntegration(record: IntegrationRecord): Record<string, unknown> {
  // `secretRef` is never returned to a caller; only its presence is.
  return {
    integrationId: record.integrationId,
    orgId: record.orgId,
    provider: record.provider,
    status: record.status,
    capabilities: record.capabilities,
    events: record.events,
    allowedHosts: record.allowedHosts,
    config: record.config,
    providerRef: record.providerRef,
    identityRef: record.identityRef,
    hasSecret: record.secretRef !== null,
    lastCheckAtMs: record.lastCheckAtMs,
    lastErrorCode: record.lastErrorCode,
    consecutiveFailures: record.consecutiveFailures,
    circuitOpenUntilMs: record.circuitOpenUntilMs,
  };
}

export const listIntegrations = defineCallable(
  { timeoutSeconds: 20 },
  listSchema,
  async ({ caller, data }) => {
    requireAnyRole(caller, data.orgId, ADMIN_ROLE_KEYS);
    const snap = await getDb().collection(Collections.integrations).where("orgId", "==", data.orgId).limit(100).get();
    return {
      integrations: snap.docs.map((doc) => sanitiseIntegration(readIntegration(doc.id, doc.data()))),
    };
  },
);

export const beginIntegrationConnect = defineCallable(
  { timeoutSeconds: 20, consumeAppCheckToken: true },
  beginSchema,
  async ({ caller, data, nowMs }) => {
    await consumeRateLimit({
      tier: "integration.connect",
      uid: caller.uid,
      orgId:
        typeof (data as { orgId?: unknown }).orgId === "string"
          ? (data as { orgId: string }).orgId
          : undefined,
      nowMs: Date.now(),
    });
    requireAnyRole(caller, data.orgId, ADMIN_ROLE_KEYS);
    await requireIntegrationsManage(data.orgId, nowMs);
    const adapter = getAdapter(data.providerId);
    const { state, expiresAtMs } = await createOAuthState({
      uid: caller.uid,
      orgId: data.orgId,
      providerId: data.providerId,
      redirectUri: data.redirectUri,
      nowMs,
    });
    if (!adapter.oauth) {
      return { state, mode: "secret" as const, authorizeUrl: null, expiresAtMs };
    }
    const envName = data.providerId === "slack" ? "AURELITH_SLACK_CLIENT_ID" : "AURELITH_GITHUB_CLIENT_ID";
    const clientId = process.env[envName];
    if (clientId === undefined || clientId === "") {
      throw new ConfigurationError(envName, "required to start the OAuth flow");
    }
    const url = adapter.authorizeUrl({ state, redirectUri: data.redirectUri, clientId });
    return { state, mode: "oauth" as const, authorizeUrl: url, expiresAtMs, ttlMs: STATE_TTL_MS };
  },
);

export const completeIntegrationCallback = defineCallable(
  { timeoutSeconds: 60, consumeAppCheckToken: true },
  completeSchema,
  async ({ caller, data, correlationId, ip, nowMs }) => {
    requireAnyRole(caller, data.orgId, ADMIN_ROLE_KEYS);
    await requireIntegrationsManage(data.orgId, nowMs);
    const state = await consumeOAuthState({
      state: data.state,
      uid: caller.uid,
      orgId: data.orgId,
      providerId: data.providerId,
      nowMs,
    });
    const adapter = getAdapter(data.providerId);
    const configParsed = CONFIG_SCHEMAS[data.providerId].safeParse(data.config);
    if (!configParsed.success) {
      throw new AurelithError("DOCUMENT_INVALID", "Integration config is invalid.", {
        reason: "invalid_config",
      });
    }

    let token: string;
    let identityRef: string;
    let providerRef: string | undefined;
    if (adapter.oauth) {
      const clientIdEnv = data.providerId === "slack" ? "AURELITH_SLACK_CLIENT_ID" : "AURELITH_GITHUB_CLIENT_ID";
      const secretEnv = data.providerId === "slack" ? "AURELITH_SLACK_CLIENT_SECRET" : "AURELITH_GITHUB_CLIENT_SECRET";
      const clientId = process.env[clientIdEnv];
      const clientSecret = process.env[secretEnv];
      if (clientId === undefined || clientSecret === undefined) {
        throw new ConfigurationError(clientId === undefined ? clientIdEnv : secretEnv, "required for OAuth exchange");
      }
      if (data.code === undefined) {
        throw new AurelithError("DOCUMENT_INVALID", "OAuth code is required.", { reason: "code_missing" });
      }
      const exchanged = await adapter.exchangeCode({
        code: data.code,
        redirectUri: state.redirectUri,
        clientId,
        clientSecret,
        nowMs,
      });
      token = exchanged.token;
      identityRef = exchanged.identityRef;
      providerRef = exchanged.providerRef;
    } else {
      if (data.secret === undefined) {
        throw new AurelithError("DOCUMENT_INVALID", "A credential is required for this provider.", {
          reason: "secret_missing",
        });
      }
      token = data.secret;
      identityRef = `${data.providerId}:${data.orgId}`;
    }

    const configuredHosts = (configParsed.data as Record<string, unknown>)["allowedHosts"];
    const allowedHosts = resolveAllowedHosts(
      data.providerId,
      Array.isArray(configuredHosts) ? configuredHosts.filter((entry): entry is string => typeof entry === "string") : [],
    );

    const store: SecretStore = createSecretStore();
    const integrationId = integrationDocumentId(data.orgId, data.providerId, identityRef);
    const { secretRef } = await store.put(`${data.orgId}-${data.providerId}`, token);

    const document = {
      integrationId,
      orgId: data.orgId,
      provider: data.providerId,
      kind: data.providerId,
      status: "connected" as const,
      capabilities: [...adapter.capabilities],
      allowedHosts,
      events:
        data.providerId === "webhook_out"
          ? ((configParsed.data as Record<string, unknown>)["events"] as string[] | undefined) ?? [
              "document.indexed",
              "workflow.run.completed",
              "workflow.run.failed",
              "agent.run.failed",
              "payment.settled",
              "subscription.changed",
            ]
          : [],
      config: { ...(configParsed.data as Record<string, unknown>) },
      secretRef,
      providerRef: providerRef ?? null,
      identityRef,
      connectedBy: caller.uid,
      connectedAt: new Date(nowMs),
      lastCheckAt: null,
      lastStatus: "connected",
      lastErrorCode: null,
      consecutiveFailures: 0,
      circuitOpenUntilMs: null,
      createdAt: new Date(nowMs),
      updatedAt: new Date(nowMs),
    };
    // Last line of defence: no credential material may reach Firestore.
    assertNoTokenMaterial(document, "integration");
    await getDb().collection(Collections.integrations).doc(integrationId).set(document, { merge: true });

    await appendAuditEvent({
      orgId: data.orgId,
      actor: { uid: caller.uid, type: "user" },
      action: "integration.connected",
      targetPath: `${Collections.integrations}/${integrationId}`,
      targetId: integrationId,
      after: { provider: data.providerId, identityRef, capabilities: document.capabilities },
      correlationId,
      ...(ip === undefined ? {} : { ip }),
    });

    return {
      integrationId,
      provider: data.providerId,
      status: "connected" as const,
      capabilities: document.capabilities,
      hasSecret: true,
    };
  },
);

export const disconnectIntegration = defineCallable(
  { timeoutSeconds: 60, consumeAppCheckToken: true },
  disconnectSchema,
  async ({ caller, data, correlationId, ip, nowMs }) => {
    requireAnyRole(caller, data.orgId, ADMIN_ROLE_KEYS);
    await requireIntegrationsManage(data.orgId, nowMs);
    const record = await loadIntegrationDoc(data.orgId, data.integrationId);
    const adapter = getAdapter(record.provider);
    const store = createSecretStore();

    let secret: string | null = null;
    if (record.secretRef !== null && store.available) {
      secret = await store.get(record.secretRef).catch(() => null);
    }
    if (secret !== null) {
      await adapter
        .revoke({ integration: record, secret, nowMs })
        .catch((error: unknown) => {
          console.warn(
            JSON.stringify({
              severity: "WARNING",
              message: "integration_revoke_failed",
              correlationId,
              integrationId: record.integrationId,
              detail: error instanceof Error ? redactForLog(error.message) : typeof error,
            }),
          );
        });
    }
    let secretDeleted = false;
    if (record.secretRef !== null && store.available) {
      await store.delete(record.secretRef).catch(() => undefined);
      secretDeleted = true;
    }

    await getDb().collection(Collections.integrations).doc(record.integrationId).set(
      {
        status: "disconnected" as const,
        secretRef: null,
        disconnectedAt: new Date(nowMs),
        disconnectedBy: caller.uid,
        disconnectReason: data.reason,
        updatedAt: new Date(nowMs),
      },
      { merge: true },
    );

    await appendAuditEvent({
      orgId: data.orgId,
      actor: { uid: caller.uid, type: "user" },
      action: "integration.disconnected",
      targetPath: `${Collections.integrations}/${record.integrationId}`,
      targetId: record.integrationId,
      before: { status: record.status },
      after: { status: "disconnected", secretDeleted },
      correlationId,
      ...(ip === undefined ? {} : { ip }),
    });

    return { integrationId: record.integrationId, status: "disconnected" as const, secretDeleted };
  },
);

export interface HealthCheckOutcome {
  readonly integrationId: string;
  readonly skipped: boolean;
  readonly ok: boolean;
  readonly errorCode?: string;
  readonly circuitOpenUntilMs: number | null;
  readonly consecutiveFailures: number;
}

/** Shared by `testIntegration` and the hourly job. */
export async function runHealthCheck(record: IntegrationRecord, nowMs: number): Promise<HealthCheckOutcome> {
  const breaker = breakerFromDoc({
    consecutiveFailures: record.consecutiveFailures,
    circuitOpenUntilMs: record.circuitOpenUntilMs,
  });
  const decision = breakerDecision(breaker, nowMs);
  if (decision === "open") {
    return {
      integrationId: record.integrationId,
      skipped: true,
      ok: false,
      circuitOpenUntilMs: record.circuitOpenUntilMs,
      consecutiveFailures: record.consecutiveFailures,
    };
  }

  const adapter = getAdapter(record.provider);
  const store = createSecretStore();
  let secret: string | null = null;
  let storeUnavailable = false;
  if (record.secretRef !== null) {
    if (!store.available) storeUnavailable = true;
    else secret = await store.get(record.secretRef).catch(() => null);
  }

  const result: { ok: boolean; errorCode?: string } = storeUnavailable
    ? { ok: false, errorCode: "INTEGRATION_UNAVAILABLE" }
    : await adapter.healthCheck({ integration: record, secret, nowMs });

  const nextBreaker = result.ok ? recordSuccess() : recordFailure(breaker, nowMs);
  const db = getDb();
  await db.collection(Collections.integrations).doc(record.integrationId).set(
    {
      lastCheckAt: new Date(nowMs),
      lastStatus: result.ok ? "connected" : "degraded",
      lastErrorCode: result.errorCode ?? null,
      consecutiveFailures: nextBreaker.failures,
      circuitOpenUntilMs: nextBreaker.openUntilMs,
      updatedAt: new Date(nowMs),
    },
    { merge: true },
  );

  const enteredFailure =
    !result.ok &&
    nextBreaker.failures >= FAILURES_BEFORE_NOTIFY &&
    record.consecutiveFailures < FAILURES_BEFORE_NOTIFY;
  if (enteredFailure && nextBreaker.openUntilMs !== null) {
    await appendAuditEvent({
      orgId: record.orgId,
      actor: { uid: "system:integration-health", type: "system" },
      action: "integration.health.degraded",
      targetPath: `${Collections.integrations}/${record.integrationId}`,
      targetId: record.integrationId,
      after: {
        provider: record.provider,
        errorCode: result.errorCode ?? null,
        consecutiveFailures: nextBreaker.failures,
      },
      correlationId: `health:${record.integrationId}`,
    });
    await notifyOrgAdmins({
      orgId: record.orgId,
      kind: "integration_degraded",
      data: {
        integrationId: record.integrationId,
        provider: record.provider,
        errorCode: result.errorCode ?? "INTEGRATION_UNAVAILABLE",
        attempts: nextBreaker.failures,
        atMs: nowMs,
      },
      idempotencyKey: `integration_degraded:${record.integrationId}:${nextBreaker.openUntilMs}`,
      nowMs,
      correlationId: `health:${record.integrationId}`,
    }).catch(() => undefined);
  }

  return {
    integrationId: record.integrationId,
    skipped: false,
    ok: result.ok,
    ...(result.errorCode === undefined ? {} : { errorCode: result.errorCode }),
    circuitOpenUntilMs: nextBreaker.openUntilMs,
    consecutiveFailures: nextBreaker.failures,
  };
}

export const testIntegration = defineCallable(
  { timeoutSeconds: 30, consumeAppCheckToken: true },
  integrationRefSchema,
  async ({ caller, data, nowMs }) => {
    requireAnyRole(caller, data.orgId, ADMIN_ROLE_KEYS);
    await requireIntegrationsManage(data.orgId, nowMs);
    const record = await loadIntegrationDoc(data.orgId, data.integrationId);
    return runHealthCheck(record, nowMs);
  },
);

export const listIntegrationHealth = defineCallable(
  { timeoutSeconds: 20 },
  listSchema,
  async ({ caller, data }) => {
    requireAnyRole(caller, data.orgId, ADMIN_ROLE_KEYS);
    const snap = await getDb().collection(Collections.integrations).where("orgId", "==", data.orgId).limit(100).get();
    return {
      health: snap.docs.map((doc) => {
        const record = readIntegration(doc.id, doc.data());
        return {
          integrationId: record.integrationId,
          provider: record.provider,
          status: record.status,
          lastCheckAtMs: record.lastCheckAtMs,
          lastErrorCode: record.lastErrorCode,
          consecutiveFailures: record.consecutiveFailures,
          circuitOpenUntilMs: record.circuitOpenUntilMs,
          circuit: breakerDecision(breakerFromDoc(doc.data() ?? {}), Date.now()),
        };
      }),
    };
  },
);

export const HEALTH_CHUNK_SIZE = 20;
export const HEALTH_MAX_PER_TICK = 200;
const HEALTH_CURSOR_ID = "health_cursor";

export const checkIntegrationHealth = onSchedule(
  {
    schedule: "every 60 minutes",
    region: FUNCTIONS_REGION,
    timeoutSeconds: 540,
    memory: "512MiB",
    retryCount: 0,
  },
  async () => {
    const db = getDb();
    const nowMs = Date.now();
    const cursorRef = db.collection(Collections.integrationStates).doc(HEALTH_CURSOR_ID);
    const cursorSnap = await cursorRef.get();
    const cursor = readString(cursorSnap.get("lastIntegrationId")) ?? undefined;

    let query = db
      .collection(Collections.integrations)
      .where("status", "==", "connected")
      .orderBy("__name__")
      .limit(HEALTH_MAX_PER_TICK);
    if (cursor !== undefined) query = query.startAfter(cursor);
    let snap = await query.get();
    // Wrap to the start when the tail of the collection has been reached.
    if (snap.empty && cursor !== undefined) {
      snap = await db
        .collection(Collections.integrations)
        .where("status", "==", "connected")
        .orderBy("__name__")
        .limit(HEALTH_MAX_PER_TICK)
        .get();
    }

    let checkedThisTick = 0;
    let skipped = 0;
    let failed = 0;
    for (let index = 0; index < snap.docs.length; index += HEALTH_CHUNK_SIZE) {
      const chunk = snap.docs.slice(index, index + HEALTH_CHUNK_SIZE);
      const results = await Promise.all(
        chunk.map(async (doc) => {
          const record = readIntegration(doc.id, doc.data());
          try {
            return await runHealthCheck(record, nowMs);
          } catch (error) {
            failed += 1;
            console.error(
              JSON.stringify({
                severity: "ERROR",
                message: "integration_health_failed",
                integrationId: doc.id,
                detail: error instanceof Error ? redactForLog(error.message) : typeof error,
              }),
            );
            return null;
          }
        }),
      );
      for (const outcome of results) {
        if (outcome === null) continue;
        if (outcome.skipped) skipped += 1;
        else checkedThisTick += 1;
        if (!outcome.ok && !outcome.skipped) failed += 1;
      }
    }

    const saturated = isSaturated(snap.size, HEALTH_MAX_PER_TICK);
    if (saturated) {
      console.warn(
        JSON.stringify({
          severity: "WARNING",
          message: "integration_health_saturated",
          cap: HEALTH_MAX_PER_TICK,
        }),
      );
      await notifyPlatformAdmins({
        kind: "operations_alert",
        data: {
          job: "integration-health",
          message: `health sweep saturating at ${HEALTH_MAX_PER_TICK} connectors/tick`,
          atMs: nowMs,
        },
        idempotencyKey: `health_saturated:${Math.floor(nowMs / 3_600_000)}`,
        nowMs,
        correlationId: "health:saturation",
      }).catch(() => undefined);
    }
    const lastId = snap.docs.at(-1)?.id;
    await cursorRef.set(
      {
        lastIntegrationId: snap.size < HEALTH_MAX_PER_TICK ? null : (lastId ?? null),
        updatedAt: new Date(nowMs),
      },
      { merge: true },
    );
    console.log(
      JSON.stringify({
        severity: "INFO",
        message: "check_integration_health",
        checkedThisTick,
        skipped,
        failed,
        cap: HEALTH_MAX_PER_TICK,
        nextCursor: snap.size < HEALTH_MAX_PER_TICK ? null : (lastId ?? null),
      }),
    );
  },
);
