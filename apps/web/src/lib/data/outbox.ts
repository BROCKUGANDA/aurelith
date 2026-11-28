"use client";

import { create } from "zustand";
import { AurelithError } from "@/lib/domain/errors";
import { newId } from "@/lib/utils/id";
import { getCloudDb, OUTBOX_LIMIT, type OutboxRow } from "./cloud-cache";

export interface DroppedOutboxRow {
  readonly path: string;
  readonly actorUid: string;
  readonly reason: string;
  readonly at: string;
}

export interface FailedOutboxRow {
  readonly path: string;
  readonly error: string;
  readonly at: string;
}

export interface OutboxState {
  /** Rows still queued for the active org + actor. */
  pending: number;
  lastError: string | null;
  lastSyncedAt: string | null;
  replaying: boolean;
  /** Rows removed without replay because they belong to another account. */
  dropped: number;
  lastDroppedReason: string | null;
  /** Bounded audit of dropped rows (path/actor/reason), not only a count. */
  droppedRows: readonly DroppedOutboxRow[];
  /** Rows that failed permanently in the last pass (still queued). */
  failed: number;
  /** Bounded audit of permanently failed rows. */
  failedRows: readonly FailedOutboxRow[];
  refresh: (scope?: OutboxScope) => Promise<void>;
  setReplaying: (replaying: boolean) => void;
  markSynced: () => void;
  setLastError: (error: string | null) => void;
  recordDropped: (row: { readonly path: string; readonly actorUid: string; readonly reason: string }) => void;
  recordFailed: (row: { readonly path: string; readonly error: string }) => void;
  setFailed: (failed: number) => void;
}

const OUTBOX_AUDIT_LIMIT = 20;

export interface OutboxScope {
  readonly orgId?: string;
  readonly actorUid?: string;
  readonly sessionGeneration?: number;
  readonly consumer?: "firestore" | "conversation-callable";
}

export const useOutboxStore = create<OutboxState>()((set) => ({
  pending: 0,
  lastError: null,
  lastSyncedAt: null,
  replaying: false,
  dropped: 0,
  lastDroppedReason: null,
  droppedRows: [],
  failed: 0,
  failedRows: [],
  refresh: async (scope) => {
    try {
      const rows = await listOutbox(scope);
      set({ pending: rows.length });
    } catch {
      set({ pending: 0 });
    }
  },
  setReplaying: (replaying) => set({ replaying }),
  markSynced: () => set({ lastSyncedAt: new Date().toISOString(), lastError: null }),
  setLastError: (lastError) => set({ lastError }),
  recordDropped: (row) =>
    set((state) => ({
      dropped: state.dropped + 1,
      lastDroppedReason: row.reason,
      lastError: row.reason,
      droppedRows: [
        { ...row, at: new Date().toISOString() },
        ...state.droppedRows,
      ].slice(0, OUTBOX_AUDIT_LIMIT),
    })),
  recordFailed: (row) =>
    set((state) => ({
      failedRows: [{ ...row, at: new Date().toISOString() }, ...state.failedRows].slice(
        0,
        OUTBOX_AUDIT_LIMIT,
      ),
    })),
  setFailed: (failed) => set({ failed }),
}));

export interface EnqueueInput {
  readonly orgId: string;
  /** Signed-in uid (or LOCAL_ACTOR_ID) that owns this write. */
  readonly actorUid: string;
  readonly sessionGeneration: number;
  readonly path: string;
  readonly operation: "set" | "update" | "delete";
  readonly data: Record<string, unknown> | null;
  readonly idempotencyKey: string;
  readonly consumer?: "firestore" | "conversation-callable";
}

/**
 * Queues one write. The cap is per organization: a full queue for one tenant
 * refuses that tenant's write with SYNC_FAILED, never another tenant's.
 */
export async function enqueueOutbox(input: EnqueueInput): Promise<boolean> {
  const db = getCloudDb();
  const existing = (await db.outbox.where("orgId").equals(input.orgId).toArray())
    .find((row) => row.idempotencyKey === input.idempotencyKey);
  if (existing !== undefined) {
    if (existing.path !== input.path || existing.operation !== input.operation ||
      JSON.stringify(existing.data) !== JSON.stringify(input.data)) {
      throw new AurelithError("SYNC_CONFLICT", { context: { reason: "idempotency_key_reused" } });
    }
    return false;
  }
  const pending = await db.outbox.where("orgId").equals(input.orgId).count();
  if (pending >= OUTBOX_LIMIT) {
    throw new AurelithError("SYNC_FAILED", {
      context: { reason: "outbox_full", pending, limit: OUTBOX_LIMIT, orgId: input.orgId },
    });
  }

  const row: OutboxRow = {
    id: newId(),
    orgId: input.orgId,
    actorUid: input.actorUid,
    sessionGeneration: input.sessionGeneration,
    path: input.path,
    operation: input.operation,
    data: input.data,
    idempotencyKey: input.idempotencyKey,
    ...(input.consumer === undefined ? {} : { consumer: input.consumer }),
    createdAt: new Date().toISOString(),
    attempts: 0,
    lastError: null,
  };
  await db.outbox.add(row);
  await useOutboxStore.getState().refresh({ orgId: input.orgId, actorUid: input.actorUid });
  return true;
}

export async function listOutbox(scope?: OutboxScope): Promise<OutboxRow[]> {
  const db = getCloudDb();
  const rows =
    scope?.orgId === undefined
      ? await db.outbox.toArray()
      : await db.outbox.where("orgId").equals(scope.orgId).toArray();
  const scoped =
    scope?.actorUid === undefined
      ? rows
      : rows.filter((row) => row.actorUid === scope.actorUid);
  return scoped.sort((left, right) => left.createdAt.localeCompare(right.createdAt));
}

export interface ReplayResult {
  readonly replayed: number;
  readonly remaining: number;
  readonly dropped: number;
  readonly stoppedOn: AurelithError | null;
}

/**
 * Replays queued writes in order, scoped to one org and one actor. Transport
 * failures stop the pass (the rest stay queued); permanent failures are recorded
 * against the row and the pass continues so one bad entry cannot block the queue
 * forever. Rows owned by another account are dropped, never replayed.
 */
export async function replayOutbox(options: {
  readonly write: (row: OutboxRow) => Promise<void>;
  readonly orgId?: string;
  /** When supplied, rows queued by any other actor are dropped. */
  readonly actorUid?: string;
  /** Rows queued before this auth epoch are dropped, never sent with new credentials. */
  readonly sessionGeneration?: number;
  /** Only replay rows owned by this consumer; `undefined` means every consumer. */
  readonly consumer?: "firestore" | "conversation-callable";
}): Promise<ReplayResult> {
  const db = getCloudDb();
  const store = useOutboxStore.getState();
  if (typeof navigator !== "undefined" && navigator.onLine === false) {
    return { replayed: 0, remaining: (await listOutbox(options)).length, dropped: 0, stoppedOn: null };
  }

  store.setReplaying(true);
  let replayed = 0;
  let dropped = 0;
  let permanentlyFailed = 0;
  let stoppedOn: AurelithError | null = null;

  try {
    // List by org only: rows owned by another account must be *seen* so they can
    // be dropped and reported, not silently skipped by the actor filter.
    const rows = await listOutbox(
      options.orgId === undefined ? undefined : { orgId: options.orgId },
    );
    for (const row of rows) {
      // Two replay bridges can be mounted at once (global Firestore writes and
      // conversation callables). Each processes only its own rows so a queued
      // callable is never sent as a raw Firestore write, or vice versa.
      const rowConsumer = row.consumer ?? "firestore";
      if (options.consumer !== undefined && rowConsumer !== options.consumer) continue;

      const wrongActor = options.actorUid !== undefined && row.actorUid !== options.actorUid;
      if (wrongActor) {
        await db.outbox.delete(row.id);
        dropped += 1;
        store.recordDropped({
          path: row.path,
          actorUid: row.actorUid,
          reason: `dropped queued write for another account (${row.path}; actor ${row.actorUid})`,
        });
        continue;
      }
      const staleSession = options.sessionGeneration !== undefined && row.sessionGeneration !== options.sessionGeneration;
      if (staleSession) {
        // Same actor, new sign-in: the row is still valid. Re-stamp its epoch
        // instead of deleting it — dropping it silently loses an offline write.
        await db.outbox.update(row.id, { sessionGeneration: options.sessionGeneration });
      }
      try {
        await options.write(row);
        await db.outbox.delete(row.id);
        replayed += 1;
      } catch (error) {
        const normalized =
          error instanceof AurelithError
            ? error
            : new AurelithError("SYNC_FAILED", { cause: error, context: { path: row.path } });

        if (normalized.code === "NETWORK_UNAVAILABLE" || normalized.code === "NETWORK_INTERRUPTED") {
          stoppedOn = normalized;
          break;
        }

        await db.outbox.update(row.id, {
          attempts: row.attempts + 1,
          lastError: `${normalized.code}:${String(normalized.context["reason"] ?? "")}`,
        });
        permanentlyFailed += 1;
        const label = `${normalized.code}:${row.path}`;
        store.setLastError(label);
        store.recordFailed({ path: row.path, error: label });
      }
    }

    if (replayed > 0) store.markSynced();
    const remaining = (await listOutbox(options)).length;
    // Only rows that actually failed permanently are failed; rows left queued by
    // a transport stop are still pending, not lost.
    store.setFailed(permanentlyFailed);
    return { replayed, remaining, dropped, stoppedOn };
  } finally {
    store.setReplaying(false);
    await store.refresh(options);
  }
}

/**
 * Subscribes the online event to a replay pass for one org + actor; returns the
 * teardown. `AppProviders` installs this once and also replays on mount.
 */
export function installOutboxReplay(
  write: (row: OutboxRow) => Promise<void>,
  scope: OutboxScope = {},
): () => void {
  if (typeof window === "undefined") return () => undefined;
  const handler = () => {
    void replayOutbox({ write, ...scope });
  };
  window.addEventListener("online", handler);
  void useOutboxStore.getState().refresh(scope);
  return () => {
    window.removeEventListener("online", handler);
  };
}
