/**
 * Platform-admin helpers.
 *
 * Every mutation performed by a platform admin goes through `auditAdminAction`,
 * which writes an immutable, chained audit event with `actor.type =
 * "platform_admin"`. Reads are not audited (they would flood the log), but they
 * are gated by the same claim check.
 *
 * The claim is the only authority: no Firestore flag, no email domain.
 */

import { appendAuditEvent } from "../lib/audit";

export interface AdminAuditInput {
  readonly actorUid: string;
  readonly action: string;
  readonly targetPath: string;
  readonly targetId?: string;
  readonly correlationId: string;
  readonly ip?: string;
  readonly reason?: string;
  readonly before?: unknown;
  readonly after?: unknown;
  readonly orgId?: string;
  readonly metadata?: Readonly<Record<string, string | number | boolean>>;
}

export async function auditAdminAction(input: AdminAuditInput): Promise<void> {
  await appendAuditEvent({
    ...(input.orgId === undefined ? {} : { orgId: input.orgId }),
    actor: { uid: input.actorUid, type: "platform_admin" },
    action: input.action,
    targetPath: input.targetPath,
    ...(input.targetId === undefined ? {} : { targetId: input.targetId }),
    ...(input.before === undefined ? {} : { before: input.before }),
    ...(input.after === undefined ? {} : { after: input.after }),
    correlationId: input.correlationId,
    ...(input.ip === undefined ? {} : { ip: input.ip }),
    metadata: {
      ...(input.reason === undefined ? {} : { reason: input.reason }),
      ...(input.metadata ?? {}),
    },
  });
}

/** 30-char, URL-safe, deterministic prefix filter for name/slug lookups. */
export function prefixUpperBound(prefix: string): string {
  return `${prefix}\uf8ff`;
}
