import { z } from "zod";
import { idSchema, metadataSchema, opaqueIdSchema, slugSchema, timestampSchema } from "./common";

/* -------------------------------------------------------------------------- */
/* Audit events                                                               */
/* -------------------------------------------------------------------------- */

export const AUDIT_OUTCOMES = ["success", "denied", "failure"] as const;
export const auditOutcomeSchema = z.enum(AUDIT_OUTCOMES);

export const AUDIT_ACTOR_TYPES = ["user", "agent", "system"] as const;
export const auditActorTypeSchema = z.enum(AUDIT_ACTOR_TYPES);

export const auditEventSchema = z.object({
  id: idSchema,
  organizationId: idSchema,
  actorId: opaqueIdSchema.nullish(),
  actorType: auditActorTypeSchema.default("user"),
  /** Dotted action name, e.g. `agent.publish` or `payment.verify`. */
  action: z
    .string()
    .min(3)
    .max(80)
    .regex(/^[a-z][a-z0-9]*(?:\.[a-z][a-z0-9_]*)+$/, "Expected a dotted lowercase action"),
  resourceType: slugSchema,
  resourceId: z.string().min(1).max(128),
  outcome: auditOutcomeSchema,
  ipAddress: z.ipv4().nullish(),
  correlationId: z.string().max(64).nullish(),
  metadata: metadataSchema.default({}),
  occurredAt: timestampSchema,
});
export type AuditEvent = z.infer<typeof auditEventSchema>;

/* -------------------------------------------------------------------------- */
/* Notifications                                                              */
/* -------------------------------------------------------------------------- */

export const NOTIFICATION_KINDS = [
  "info",
  "success",
  "warning",
  "error",
  "security",
  "billing",
  "agent",
] as const;
export const notificationKindSchema = z.enum(NOTIFICATION_KINDS);
export type NotificationKind = z.infer<typeof notificationKindSchema>;

export const notificationSchema = z.object({
  id: idSchema,
  organizationId: idSchema,
  userId: opaqueIdSchema,
  kind: notificationKindSchema,
  title: z.string().trim().min(1).max(120),
  body: z.string().trim().min(1).max(600),
  read: z.boolean().default(false),
  actionUrl: z.string().max(300).nullish(),
  errorCode: z.string().max(64).nullish(),
  createdAt: timestampSchema,
  expiresAt: timestampSchema.nullish(),
});
export type Notification = z.infer<typeof notificationSchema>;
