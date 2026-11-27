/** Durable, actor-bound conversation writes consumed by the browser outbox. */
import { createHash } from "node:crypto";
import type { Transaction } from "firebase-admin/firestore";
import { z } from "zod";
import { defineCallable } from "../lib/callable";
import { AurelithError } from "../lib/errors";
import { getDb } from "../lib/firebase";
import { CONTRIBUTOR_ROLE_KEYS, requireAnyRole } from "../lib/authz";

const mutationSchema = z.object({
  orgId: z.string().uuid(),
  actorUid: z.string().min(1).max(128),
  idempotencyKey: z.string().min(8).max(128).regex(/^[A-Za-z0-9_.:-]+$/),
  path: z.string().regex(/^conversations\/[A-Za-z0-9_-]+(?:\/messages\/[A-Za-z0-9_-]+)?$/),
  operation: z.enum(["set", "update", "delete"]),
  data: z.record(z.string(), z.unknown()).nullable(),
}).strict();

export type ConversationMutation = z.infer<typeof mutationSchema>;

/** Narrow DI surface: Firestore implements this without casts in the callable. */
export interface MutationStore {
  transaction<T>(operation: (tx: BoundMutationStore) => Promise<T>): Promise<T>;
  get(path: string): Promise<Record<string, unknown> | undefined>;
  set(path: string, data: Record<string, unknown>): Promise<void>;
  create(path: string, data: Record<string, unknown>): Promise<void>;
  update(path: string, data: Record<string, unknown>): Promise<void>;
  delete(path: string): Promise<void>;
}

export type BoundMutationStore = Omit<MutationStore, "transaction">;

function fingerprint(input: ConversationMutation): string {
  return createHash("sha256").update(JSON.stringify({
    orgId: input.orgId, path: input.path, operation: input.operation, data: input.data,
  })).digest("hex");
}

export async function commitConversationMutation(
  store: MutationStore,
  authorize: (tx: BoundMutationStore, parent: Record<string, unknown> | undefined) => Promise<void> | void,
  input: ConversationMutation,
): Promise<{ replayed: boolean }> {
  const parsed = mutationSchema.parse(input);
  const [, conversationId, , messageId] = parsed.path.split("/");
  if (parsed.operation === "update" && parsed.data === null) {
    throw new AurelithError("DOCUMENT_INVALID", undefined, { reason: "mutation_data_required" });
  }
  const data = parsed.data ?? {};
  if (data.orgId !== undefined && data.orgId !== parsed.orgId) {
    throw new AurelithError("AUTH_DENIED", undefined, { reason: "tenant_mismatch" });
  }
  if (parsed.operation === "set" && messageId === undefined && data.createdBy !== parsed.actorUid) {
    throw new AurelithError("AUTH_DENIED", undefined, { reason: "actor_mismatch" });
  }
  if (parsed.operation === "set" && messageId !== undefined && data.senderId !== parsed.actorUid) {
    throw new AurelithError("AUTH_DENIED", undefined, { reason: "actor_mismatch" });
  }
  const receiptPath = `mutation_receipts/${parsed.orgId}_${parsed.idempotencyKey}`;
  const hash = fingerprint(parsed);
  return store.transaction(async (tx) => {
    const receipt = await tx.get(receiptPath);
    if (receipt !== undefined) {
      if (receipt.actorUid !== parsed.actorUid) {
        throw new AurelithError("AUTH_DENIED", undefined, { reason: "receipt_actor_mismatch" });
      }
      if (receipt.fingerprint !== hash) {
        throw new AurelithError("SYNC_CONFLICT", undefined, { reason: "idempotency_key_reused" });
      }
      return { replayed: true };
    }
    const parent = await tx.get(`conversations/${conversationId}`);
    await authorize(tx, parent);
    if (parent !== undefined && parent.orgId !== parsed.orgId) {
      throw new AurelithError("AUTH_DENIED", undefined, { reason: "conversation_org_mismatch" });
    }
    if (parsed.operation === "set" && messageId === undefined) {
      if (parent !== undefined) throw new AurelithError("SYNC_CONFLICT", undefined, { reason: "conversation_exists" });
      await tx.set(parsed.path, data);
    } else if (parsed.operation === "set" && messageId !== undefined) {
      if (typeof data.senderId !== "string" || !["text", "markdown", "tool_call", "tool_result", "system", "error"].includes(String(data.contentType))) {
        throw new AurelithError("DOCUMENT_INVALID", undefined, { reason: "message_contract_invalid" });
      }
      await tx.create(parsed.path, data);
    } else if (parsed.operation === "update") {
      const allowed = messageId === undefined
        ? ["title", "updatedAt", "lastMessageAt", "pinned", "archived"]
        : [];
      if (Object.keys(data).some((key) => !allowed.includes(key))) {
        throw new AurelithError("AUTH_DENIED", undefined, { reason: "message_immutable_or_field_forbidden" });
      }
      await tx.update(parsed.path, data);
    } else if (messageId !== undefined) {
      throw new AurelithError("AUTH_DENIED", undefined, { reason: "message_immutable" });
    } else {
      await tx.delete(parsed.path);
    }
    await tx.set(receiptPath, { orgId: parsed.orgId, actorUid: parsed.actorUid, fingerprint: hash, at: new Date().toISOString() });
    return { replayed: false };
  });
}

function firestoreStore(): MutationStore {
  const db = getDb();
  const bound = (tx: Transaction): BoundMutationStore => ({
    get: async (path) => (await tx.get(db.doc(path))).data(),
    set: async (path, data) => { tx.set(db.doc(path), data); },
    create: async (path, data) => { tx.create(db.doc(path), data); },
    update: async (path, data) => { tx.update(db.doc(path), data); },
    delete: async (path) => { tx.delete(db.doc(path)); },
  });
  return {
    transaction: (operation) => db.runTransaction((tx) => operation(bound(tx))),
    get: async (path) => (await db.doc(path).get()).data(),
    set: async (path, data) => { await db.doc(path).set(data); },
    create: async (path, data) => { await db.doc(path).create(data); },
    update: async (path, data) => { await db.doc(path).update(data); },
    delete: async (path) => { await db.doc(path).delete(); },
  };
}

/** Main agent must export this from functions/src/index.ts. */
export const commitConversationMutationCallable = defineCallable(
  { timeoutSeconds: 30, consumeAppCheckToken: true },
  mutationSchema,
  async ({ caller, data }) => {
    if (data.actorUid !== caller.uid) throw new AurelithError("AUTH_DENIED", undefined, { reason: "actor_mismatch" });
    const [, conversationId, , messageId] = data.path.split("/");
    if (conversationId === undefined) throw new AurelithError("DOCUMENT_INVALID");
    return commitConversationMutation(firestoreStore(), (_tx, parent) => {
      requireAnyRole(caller, data.orgId, CONTRIBUTOR_ROLE_KEYS);
      if (parent !== undefined && parent.orgId !== data.orgId) {
        throw new AurelithError("AUTH_DENIED", undefined, { reason: "conversation_org_mismatch" });
      }
      if (parent === undefined && !(data.operation === "set" && messageId === undefined)) {
        throw new AurelithError("AUTH_DENIED", undefined, { reason: "conversation_org_mismatch" });
      }
      if (data.operation === "set" && messageId === undefined && data.data?.createdBy !== caller.uid) {
        throw new AurelithError("AUTH_DENIED", undefined, { reason: "actor_mismatch" });
      }
      if (data.operation === "set" && messageId !== undefined && data.data?.senderId !== caller.uid) {
        throw new AurelithError("AUTH_DENIED", undefined, { reason: "actor_mismatch" });
      }
      if (data.operation === "delete" && (parent === undefined || parent.createdBy !== caller.uid) && !caller.platformAdmin) {
        throw new AurelithError("AUTH_DENIED", undefined, { reason: "conversation_owner_required" });
      }
    }, data);
  },
);
