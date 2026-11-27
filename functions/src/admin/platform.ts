/**
 * Platform operations: model providers, feature flags, incidents, metrics.
 *
 * Mutations are platform-admin only and audited. Reads that the web app needs
 * (public flags, status banner) are exposed through narrow callables/endpoints
 * that return sanitised projections only.
 *
 * Secrets are reference-only: `secretRef` names an environment variable. A raw
 * key in a request body is rejected outright.
 */

import { z } from "zod";
import { onRequest, type Request } from "firebase-functions/v2/https";
import type { Response } from "express";
import { Collections, getDb } from "../lib/firebase";
import { defineCallable } from "../lib/callable";
import { AurelithError } from "../lib/errors";
import { documentIdSchema } from "../lib/validation";
import { readMillis, readString } from "../lib/values";
import { FUNCTIONS_REGION } from "../config";
import { auditAdminAction } from "./audit";

const PROVIDERS = ["vertex", "openai", "anthropic", "local"] as const;
const SECRET_REF_PATTERN = /^[A-Z][A-Z0-9_]{2,63}$/;

const providerSchema = z
  .object({
    provider: z.enum(PROVIDERS),
    modelId: z.string().trim().min(1).max(128).optional(),
    secretRef: z
      .string()
      .trim()
      .regex(SECRET_REF_PATTERN, "secretRef must name an env var (e.g. AURELITH_VERTEX_SA)")
      .optional(),
    enabled: z.boolean().default(true),
  })
  .strict();

const configureProvidersSchema = z
  .object({
    scope: z.enum(["platform", "org"]),
    orgId: documentIdSchema().optional(),
    providers: z.array(providerSchema).min(1).max(20),
  })
  .strict()
  .refine((value) => (value.scope === "org") === (value.orgId !== undefined), {
    message: "orgId is required only when scope is org",
  });

export const configureModelProviders = defineCallable(
  { platformAdminOnly: true, consumeAppCheckToken: true, timeoutSeconds: 30 },
  configureProvidersSchema,
  async ({ caller, data, correlationId, ip, nowMs }) => {
    const db = getDb();
    const now = new Date(nowMs);
    // Reject any attempt to smuggle a credential through a non-secretRef field.
    for (const provider of data.providers) {
      const keys = Object.keys(provider);
      if (keys.some((key) => /key|token|password|secret$/i.test(key) && key !== "secretRef")) {
        throw new AurelithError("DOCUMENT_INVALID", "Secrets must use secretRef.", {
          reason: "raw_secret_rejected",
        });
      }
    }

    if (data.scope === "platform") {
      const ref = db.collection(Collections.platformConfig).doc("model_providers");
      await ref.set(
        {
          key: "model_providers",
          scope: "platform",
          isPublic: false,
          providers: data.providers,
          updatedBy: caller.uid,
          updatedAt: now,
        },
        { merge: true },
      );
    } else {
      const orgId = data.orgId as string;
      const batch = db.batch();
      for (const provider of data.providers) {
        const ref = db
          .collection(Collections.modelProfiles)
          .doc(`provider_${orgId}_${provider.provider}`);
        batch.set(
          ref,
          {
            modelId: ref.id,
            orgId,
            name: provider.provider,
            taskClass: "chat",
            primaryModelId: provider.modelId ?? provider.provider,
            domainPolicy: "auto",
            secretRef: provider.secretRef ?? null,
            enabled: provider.enabled,
            updatedBy: caller.uid,
            updatedAt: now,
          },
          { merge: true },
        );
      }
      await batch.commit();
    }

    await auditAdminAction({
      actorUid: caller.uid,
      action: "platform.model_providers.configured",
      targetPath:
        data.scope === "platform"
          ? `${Collections.platformConfig}/model_providers`
          : `${Collections.modelProfiles}/*`,
      ...(data.orgId === undefined ? {} : { targetId: data.orgId, orgId: data.orgId }),
      after: {
        scope: data.scope,
        providers: data.providers.map((provider) => provider.provider).join(","),
      },
      correlationId,
      ...(ip === undefined ? {} : { ip }),
    });

    return { scope: data.scope, configured: data.providers.length };
  },
);

const flagSchema = z
  .object({
    key: z
      .string()
      .trim()
      .regex(/^[a-z][a-z0-9_.]{2,63}$/, "must be a lowercase dotted key"),
    value: z.union([z.boolean(), z.string().max(200), z.number().finite()]),
    isPublic: z.boolean().default(false),
    scope: z.enum(["platform", "org"]).default("platform"),
    orgId: documentIdSchema().optional(),
  })
  .strict();

export const setFeatureFlag = defineCallable(
  { platformAdminOnly: true, consumeAppCheckToken: true, timeoutSeconds: 20 },
  flagSchema,
  async ({ caller, data, correlationId, ip, nowMs }) => {
    const db = getDb();
    const ref = db.collection(Collections.platformConfig).doc(data.key);
    const before = await ref.get();
    await ref.set(
      {
        key: data.key,
        value: data.value,
        valueType: typeof data.value,
        isPublic: data.isPublic,
        scope: data.scope,
        orgId: data.orgId ?? null,
        updatedBy: caller.uid,
        updatedAt: new Date(nowMs),
      },
      { merge: true },
    );
    await auditAdminAction({
      actorUid: caller.uid,
      action: "platform.feature_flag.set",
      targetPath: `${Collections.platformConfig}/${data.key}`,
      targetId: data.key,
      ...(data.orgId === undefined ? {} : { orgId: data.orgId }),
      ...(before.exists ? { before: { value: before.get("value") ?? null } } : {}),
      after: { value: data.value, isPublic: data.isPublic },
      correlationId,
      ...(ip === undefined ? {} : { ip }),
    });
    return { key: data.key, value: data.value, isPublic: data.isPublic };
  },
);

/** Public-safe flags for the web app; no org scoping, no secrets. */
export const getClientConfig = defineCallable(
  { timeoutSeconds: 15 },
  z.object({}).strict(),
  async () => {
    const snap = await getDb()
      .collection(Collections.platformConfig)
      .where("isPublic", "==", true)
      .limit(100)
      .get();
    const flags: Record<string, boolean | string | number> = {};
    for (const doc of snap.docs) {
      const value = doc.get("value");
      if (typeof value === "boolean" || typeof value === "string" || typeof value === "number") {
        flags[doc.id] = value;
      }
    }
    return { flags, modelProvider: process.env["AURELITH_MODEL_PROVIDER"] ?? "disabled" };
  },
);

export const INCIDENT_SEVERITIES = ["minor", "major", "critical"] as const;
export const INCIDENT_STATUSES = ["investigating", "identified", "monitoring", "resolved"] as const;

const createIncidentSchema = z
  .object({
    title: z.string().trim().min(3).max(160),
    severity: z.enum(INCIDENT_SEVERITIES),
    status: z.enum(INCIDENT_STATUSES).default("investigating"),
    affectedServices: z.array(z.string().trim().min(1).max(40)).min(1).max(10),
    message: z.string().trim().min(1).max(500),
  })
  .strict();

const updateIncidentSchema = z
  .object({
    incidentId: documentIdSchema(),
    status: z.enum(INCIDENT_STATUSES).optional(),
    message: z.string().trim().min(1).max(500).optional(),
    postmortemUrl: z.string().url().max(500).optional(),
  })
  .strict();

const listIncidentsSchema = z
  .object({
    status: z.enum(INCIDENT_STATUSES).optional(),
    limit: z.number().int().min(1).max(50).default(25),
  })
  .strict();

export const createIncident = defineCallable(
  { platformAdminOnly: true, consumeAppCheckToken: true, timeoutSeconds: 20 },
  createIncidentSchema,
  async ({ caller, data, correlationId, ip, nowMs }) => {
    const db = getDb();
    const ref = db.collection(Collections.platformIncidents).doc();
    const now = new Date(nowMs);
    await ref.create({
      incidentId: ref.id,
      title: data.title,
      severity: data.severity,
      status: data.status,
      affectedServices: data.affectedServices,
      timeline: [
        { at: now, status: data.status, message: data.message, authorUid: caller.uid },
      ],
      postmortemUrl: null,
      createdBy: caller.uid,
      createdAt: now,
      updatedAt: now,
    });
    await auditAdminAction({
      actorUid: caller.uid,
      action: "platform.incident.created",
      targetPath: `${Collections.platformIncidents}/${ref.id}`,
      targetId: ref.id,
      after: { severity: data.severity, status: data.status, services: data.affectedServices },
      correlationId,
      ...(ip === undefined ? {} : { ip }),
    });
    return { incidentId: ref.id, status: data.status };
  },
);

export const updateIncident = defineCallable(
  { platformAdminOnly: true, consumeAppCheckToken: true, timeoutSeconds: 20 },
  updateIncidentSchema,
  async ({ caller, data, correlationId, ip, nowMs }) => {
    const db = getDb();
    const ref = db.collection(Collections.platformIncidents).doc(data.incidentId);
    const snap = await ref.get();
    if (!snap.exists) {
      throw new AurelithError("DOCUMENT_INVALID", "Incident not found.", {
        reason: "incident_missing",
      });
    }
    const now = new Date(nowMs);
    const previousStatus = readString(snap.get("status")) ?? "unknown";
    const timeline = Array.isArray(snap.get("timeline")) ? (snap.get("timeline") as unknown[]) : [];
    const entry = {
      at: now,
      status: data.status ?? previousStatus,
      message: data.message ?? "Status updated.",
      authorUid: caller.uid,
    };
    await ref.set(
      {
        ...(data.status === undefined ? {} : { status: data.status }),
        ...(data.postmortemUrl === undefined ? {} : { postmortemUrl: data.postmortemUrl }),
        timeline: [...timeline, entry].slice(-50),
        updatedAt: now,
      },
      { merge: true },
    );
    await auditAdminAction({
      actorUid: caller.uid,
      action: "platform.incident.updated",
      targetPath: `${Collections.platformIncidents}/${data.incidentId}`,
      targetId: data.incidentId,
      before: { status: previousStatus },
      after: { status: data.status ?? previousStatus },
      correlationId,
      ...(ip === undefined ? {} : { ip }),
    });
    return { incidentId: data.incidentId, status: data.status ?? previousStatus };
  },
);

export const listIncidents = defineCallable(
  { platformAdminOnly: true, timeoutSeconds: 20 },
  listIncidentsSchema,
  async ({ data }) => {
    const db = getDb();
    const base = db.collection(Collections.platformIncidents);
    const query =
      data.status === undefined
        ? base.orderBy("createdAt", "desc").limit(data.limit)
        : base.where("status", "==", data.status).orderBy("createdAt", "desc").limit(data.limit);
    const snap = await query.get();
    return {
      incidents: snap.docs.map((doc) => ({
        incidentId: doc.id,
        title: readString(doc.get("title")) ?? "",
        severity: readString(doc.get("severity")) ?? "minor",
        status: readString(doc.get("status")) ?? "investigating",
        affectedServices: Array.isArray(doc.get("affectedServices"))
          ? (doc.get("affectedServices") as unknown[]).filter(
              (entry): entry is string => typeof entry === "string",
            )
          : [],
        postmortemUrl: readString(doc.get("postmortemUrl")) ?? null,
        updatedAtMs: readMillis(doc.get("updatedAt")),
        timelineLength: Array.isArray(doc.get("timeline")) ? (doc.get("timeline") as unknown[]).length : 0,
      })),
    };
  },
);

export interface IncidentSummaryRow {
  readonly severity: string;
  readonly affectedServices: readonly string[];
}

export interface StatusSummary {
  readonly status: "operational" | "minor" | "major" | "critical";
  readonly affectedServices: readonly string[];
  readonly activeIncidents: number;
}

/**
 * Pure projection used by the public banner. Deliberately drops titles,
 * messages, timelines and identifiers.
 */
export function summariseIncidents(rows: readonly IncidentSummaryRow[]): StatusSummary {
  const services = new Set<string>();
  const rank = { minor: 1, major: 2, critical: 3 } as const;
  let worst: StatusSummary["status"] = "operational";
  for (const row of rows) {
    for (const service of row.affectedServices) services.add(service);
    if (row.severity === "minor" || row.severity === "major" || row.severity === "critical") {
      if (worst === "operational" || rank[row.severity] > rank[worst]) worst = row.severity;
    }
  }
  return {
    status: worst,
    affectedServices: [...services].sort(),
    activeIncidents: rows.length,
  };
}

/**
 * Public status banner. Unauthenticated by design, and deliberately minimal:
 * only overall status + affected services. No titles, messages, timeline, or
 * customer identifiers.
 */
export const getStatusSummary = onRequest(
  { region: FUNCTIONS_REGION, cors: true, timeoutSeconds: 15, memory: "256MiB" },
  async (_req: Request, res: Response): Promise<void> => {
    const snap = await getDb()
      .collection(Collections.platformIncidents)
      .where("status", "in", ["investigating", "identified", "monitoring"])
      .limit(20)
      .get();

    const summary = summariseIncidents(
      snap.docs.map((doc) => ({
        severity: readString(doc.get("severity")) ?? "minor",
        affectedServices: Array.isArray(doc.get("affectedServices"))
          ? (doc.get("affectedServices") as unknown[]).filter(
              (entry): entry is string => typeof entry === "string",
            )
          : [],
      })),
    );
    res
      .status(200)
      .set("cache-control", "public, max-age=30")
      .json({ ...summary, updatedAt: new Date().toISOString() });
  },
);
