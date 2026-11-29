/**
 * Tamper-evident audit trail.
 *
 * Design:
 *   - Each event stores `beforeHash`/`afterHash` (sha256 of the canonicalized
 *     before/after snapshots) instead of raw documents, so the log is useful
 *     for forensics without retaining customer content.
 *   - Events are chained per scope (org id, or `__platform__`) via
 *     `prevHash -> hash`, with a monotonic `seq`. Altering or deleting any
 *     event breaks verification from that point on.
 *   - Chaining happens inside a Firestore transaction that reads the current
 *     tail, so concurrent appends cannot reuse the same seq.
 *   - Clients can never create these docs (see firestore.rules) and reads are
 *     platform-admin only.
 */

import { createHash } from "node:crypto";
import type { Transaction } from "firebase-admin/firestore";
import { Collections, getDb } from "./firebase";

export const PLATFORM_AUDIT_SCOPE = "__platform__";

export type AuditActorType = "user" | "platform_admin" | "system";

export interface AuditActor {
  readonly uid: string;
  readonly type: AuditActorType;
  /** Role set at the time of the action (contract v1 multi-role). */
  readonly roleIds?: readonly string[];
}

export interface AuditEventInput {
  readonly orgId?: string;
  readonly actor: AuditActor;
  /** Dotted verb, e.g. "organization.member.invited". */
  readonly action: string;
  /** Firestore path of the affected document. */
  readonly targetPath: string;
  readonly targetId?: string;
  /** Snapshot before the change; only its hash is persisted. */
  readonly before?: unknown;
  /** Snapshot after the change; only its hash is persisted. */
  readonly after?: unknown;
  readonly correlationId: string;
  readonly ip?: string;
  readonly metadata?: Readonly<Record<string, string | number | boolean>>;
}

/** Fields that participate in the hash chain. */
export interface AuditChainFields {
  readonly seq: number;
  readonly chainScope: string;
  readonly action: string;
  readonly targetPath: string;
  readonly actorUid: string;
  readonly actorType: AuditActorType;
  readonly beforeHash: string | null;
  readonly afterHash: string | null;
  readonly correlationId: string;
  readonly occurredAtIso: string;
}

export const GENESIS_HASH = "0".repeat(64);

/**
 * Deterministic JSON: object keys sorted recursively, `undefined` omitted,
 * non-finite numbers rejected (they cannot be hashed meaningfully).
 */
export function canonicalize(value: unknown): string {
  return JSON.stringify(normalizeForHash(value));
}

function normalizeForHash(value: unknown): unknown {
  if (value === null) return null;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new TypeError("audit hash input contains a non-finite number");
    }
    return value;
  }
  if (typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "bigint") return value.toString();
  if (Array.isArray(value)) return value.map((entry) => normalizeForHash(entry));
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const output: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      const entry = record[key];
      if (entry === undefined) continue;
      output[key] = normalizeForHash(entry);
    }
    return output;
  }
  // function/symbol/undefined at the leaves: not hashable content.
  throw new TypeError(`audit hash input contains unsupported type: ${typeof value}`);
}

export function sha256Hex(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

/**
 * hash = sha256(prevHash || canonical(fields))
 * The prevHash prefix makes reordering or truncation detectable.
 */
export function computeAuditHash(prevHash: string, fields: AuditChainFields): string {
  if (!/^[0-9a-f]{64}$/.test(prevHash)) {
    throw new TypeError("prevHash must be a 64-char lowercase hex digest");
  }
  return sha256Hex(`${prevHash}\n${canonicalize(fields)}`);
}

export function hashSnapshot(value: unknown): string | null {
  if (value === undefined) return null;
  return sha256Hex(canonicalize(value));
}

/** Recomputes the chain over an ordered log; returns the first broken link. */
export function verifyAuditChain(
  events: readonly AuditChainFields[],
  events_hashes: readonly string[],
  initialPrevHash: string = GENESIS_HASH,
): { readonly valid: boolean; readonly brokenAtSeq?: number } {
  if (events.length !== events_hashes.length) {
    throw new TypeError("events and hashes must be the same length");
  }
  let prevHash = initialPrevHash;
  for (let index = 0; index < events.length; index += 1) {
    const event = events[index];
    const storedHash = events_hashes[index];
    if (event === undefined || storedHash === undefined) {
      return { valid: false, brokenAtSeq: index };
    }
    const expected = computeAuditHash(prevHash, event);
    if (expected !== storedHash) {
      return { valid: false, brokenAtSeq: event.seq };
    }
    prevHash = storedHash;
  }
  return { valid: true };
}

export interface AppendedAuditEvent {
  readonly id: string;
  readonly seq: number;
  readonly hash: string;
  readonly prevHash: string;
  readonly occurredAtIso: string;
}

/**
 * Audit inside a caller-owned transaction is two-phase.
 *
 * Firestore requires every read in a transaction to happen before any write, so
 * callers that mutate first MUST read the chain tail first:
 *
 *   const tail = await readAuditTail(tx, orgId);
 *   tx.update(...); tx.create(...);
 *   writeAuditEvent(tx, input, tail);
 *
 * `appendAuditEventTx` bundles both phases and is only valid when the caller has
 * not written anything in `tx` yet.
 */
export interface AuditTail {
  readonly prevHash: string;
  readonly seq: number;
}

export async function readAuditTail(
  tx: Transaction,
  orgId: string | undefined,
): Promise<AuditTail> {
  const chainScope = orgId === undefined ? PLATFORM_AUDIT_SCOPE : orgId;
  const events = getDb().collection(Collections.auditEvents);
  const tail = await tx.get(
    events.where("chainScope", "==", chainScope).orderBy("seq", "desc").limit(1),
  );

  if (tail.empty) return { prevHash: GENESIS_HASH, seq: 1 };

  const last = tail.docs[0];
  if (last === undefined) throw new Error("audit tail query returned no document");
  const data = last.data();
  const lastHash: unknown = data["hash"];
  const lastSeq: unknown = data["seq"];
  if (typeof lastHash !== "string" || typeof lastSeq !== "number") {
    throw new Error(`audit chain ${chainScope} is corrupt at seq ${String(lastSeq)}`);
  }
  return { prevHash: lastHash, seq: lastSeq + 1 };
}

/** Phase two: writes the already-chained event. Performs no reads. */
export function writeAuditEvent(
  tx: Transaction,
  input: AuditEventInput,
  tail: AuditTail,
): AppendedAuditEvent {
  const eventRef = getDb().collection(Collections.auditEvents).doc();
  const occurredAtIso = new Date().toISOString();

  const chainFields: AuditChainFields = {
    seq: tail.seq,
    chainScope: input.orgId === undefined ? PLATFORM_AUDIT_SCOPE : input.orgId,
    action: input.action,
    targetPath: input.targetPath,
    actorUid: input.actor.uid,
    actorType: input.actor.type,
    beforeHash: hashSnapshot(input.before),
    afterHash: hashSnapshot(input.after),
    correlationId: input.correlationId,
    occurredAtIso,
  };
  const hash = computeAuditHash(tail.prevHash, chainFields);

  tx.create(eventRef, {
    eventId: eventRef.id,
    orgId: input.orgId ?? null,
    ...chainFields,
    prevHash: tail.prevHash,
    hash,
    actorRoleIds: input.actor.roleIds === undefined ? null : [...input.actor.roleIds],
    targetId: input.targetId ?? null,
    ip: input.ip ?? null,
    metadata: input.metadata ?? null,
    // Server timestamp for querying; not part of the hash.
    createdAt: new Date(),
    // Explicit marker consumed by rules/tests: these docs are append-only.
    immutable: true,
  });

  return { id: eventRef.id, seq: tail.seq, hash, prevHash: tail.prevHash, occurredAtIso };
}

/** Convenience for transactions that have not written anything yet. */
export async function appendAuditEventTx(
  tx: Transaction,
  input: AuditEventInput,
): Promise<AppendedAuditEvent> {
  const tail = await readAuditTail(tx, input.orgId);
  return writeAuditEvent(tx, input, tail);
}

/**
 * Appends an event in its own transaction. Throws if the chain cannot be read
 * or extended — callers must then treat their operation as failed.
 */
export async function appendAuditEvent(input: AuditEventInput): Promise<AppendedAuditEvent> {
  return getDb().runTransaction((tx) => appendAuditEventTx(tx, input));
}

/** Exposed for pure-logic tests: builds the doc data without Firestore. */
export function auditChainFieldsFor(input: AuditEventInput, seq: number): AuditChainFields {
  return {
    seq,
    chainScope: input.orgId ?? PLATFORM_AUDIT_SCOPE,
    action: input.action,
    targetPath: input.targetPath,
    actorUid: input.actor.uid,
    actorType: input.actor.type,
    beforeHash: hashSnapshot(input.before),
    afterHash: hashSnapshot(input.after),
    correlationId: input.correlationId,
    occurredAtIso: new Date(0).toISOString(),
  };
}

/** Convenience for platform-admin actions: privilege use is always audited. */
export async function appendPlatformAdminAudit(
  input: Omit<AuditEventInput, "actor"> & { readonly actorUid: string; readonly correlationId: string },
): Promise<AppendedAuditEvent> {
  return appendAuditEvent({
    ...input,
    actor: { uid: input.actorUid, type: "platform_admin" },
    correlationId: input.correlationId,
  });
}

/**
 * Deterministic delivery id: lets webhook handlers make retries idempotent
 * without scanning.
 */
export function webhookDeliveryId(provider: string, eventId: string): string {
  return sha256Hex(`${provider}\n${eventId}`).slice(0, 32);
}
