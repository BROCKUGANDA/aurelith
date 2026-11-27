"use client";

import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit as limitTo,
  orderBy as orderByField,
  query as buildQuery,
  setDoc,
  updateDoc,
  where,
  type DocumentData,
  type QueryConstraint,
  type Unsubscribe,
  onSnapshot,
} from "firebase/firestore";
import type { z } from "zod";
import { AurelithError } from "@/lib/domain/errors";
import { getFirestoreDb } from "@/lib/firebase/firestore";
import { LOCAL_ACTOR_ID, useAuthStore } from "@/stores/auth-store";
import { invalidateCollectionCache, readCache, writeCache } from "./cloud-cache";
import { mapFirestoreError, parseDoc } from "./firestore-map";
import { enqueueOutbox } from "./outbox";

export interface ServerSlice<T> {
  readonly items: readonly T[];
  /** True when Firestore was unreachable and the payload came from IndexedDB. */
  readonly fromCache: boolean;
  readonly cachedAt: string | null;
}

export interface ListOptions {
  readonly orgId: string;
  readonly collectionPath: string;
  readonly schema: z.ZodType<unknown>;
  readonly cacheKey: string;
  readonly constraints?: readonly QueryConstraint[];
  /** Applied client-side after parsing (for fields the index does not cover). */
  readonly filter?: (item: unknown) => boolean;
  readonly max?: number;
}

function parseList(
  schema: z.ZodType<unknown>,
  docs: readonly { id: string; data: () => DocumentData }[],
  schemaName: string,
): unknown[] {
  return docs.map((entry) =>
    parseDoc(schema, { id: entry.id, data: entry.data(), schemaName }),
  );
}

/**
 * Org-scoped list read. The org filter is always applied here, not by callers:
 * `where("orgId", "==", orgId)` is the first constraint on every query.
 */
export async function listOrgDocuments<T>(options: ListOptions): Promise<ServerSlice<T>> {
  const orgConstraint = where("orgId", "==", options.orgId);
  const constraints: QueryConstraint[] = [
    orgConstraint,
    ...(options.constraints ?? []),
    ...(options.max === undefined ? [] : [limitTo(options.max)]),
  ];

  try {
    const snapshot = await getDocs(
      buildQuery(collection(getFirestoreDb(), options.collectionPath), ...constraints),
    );
    const parsed = parseList(options.schema, snapshot.docs, options.cacheKey) as T[];
    const filtered =
      options.filter === undefined ? parsed : parsed.filter((item) => options.filter?.(item) === true);
    await writeCache(options.orgId, options.cacheKey, filtered);
    return { items: filtered, fromCache: false, cachedAt: null };
  } catch (error) {
    const normalized = mapFirestoreError(error, `list:${options.collectionPath}`);
    if (normalized.code === "NETWORK_UNAVAILABLE" || normalized.code === "DATABASE_UNAVAILABLE") {
      const cached = await readCache<readonly T[]>(options.orgId, options.cacheKey, (value) => {
        if (!Array.isArray(value)) throw new AurelithError("INTERNAL_ERROR", { context: { reason: "cache_shape" } });
        const items = value as readonly T[];
        return options.filter === undefined ? items : items.filter((item) => options.filter?.(item) === true);
      });
      if (cached !== null) {
        return { items: cached.data, fromCache: true, cachedAt: cached.cachedAt };
      }
    }
    throw normalized;
  }
}

export async function getOrgDocument<T>(options: {
  readonly orgId: string;
  readonly collectionPath: string;
  readonly id: string;
  readonly schema: z.ZodType<unknown>;
  readonly schemaName: string;
  /** `field` compares data.orgId; `id` compares the document id (organizations). */
  readonly tenantBy?: "field" | "id";
}): Promise<T | null> {
  try {
    const snapshot = await getDoc(doc(getFirestoreDb(), options.collectionPath, options.id));
    if (!snapshot.exists()) return null;
    const parsed = parseDoc(options.schema, {
      id: snapshot.id,
      data: snapshot.data(),
      schemaName: options.schemaName,
    }) as T;
    const record = parsed as { orgId?: string };
    const tenantValue = options.tenantBy === "id" ? snapshot.id : record.orgId;
    if (tenantValue !== options.orgId) {
      // Tenant guard: the document exists but belongs elsewhere.
      throw new AurelithError("AUTH_DENIED", {
        context: { reason: "document_org_mismatch", collection: options.collectionPath },
      });
    }
    return parsed;
  } catch (error) {
    throw mapFirestoreError(error, `get:${options.collectionPath}/${options.id}`);
  }
}

export interface WatchOptions {
  readonly orgId: string;
  readonly collectionPath: string;
  readonly id: string;
  readonly schema: z.ZodType<unknown>;
  readonly schemaName: string;
  readonly onData: (value: unknown | null) => void;
  readonly onError: (error: AurelithError) => void;
}

/** Org-checked single-document subscription (run detail, document detail). */
export function watchOrgDocument(options: WatchOptions): Unsubscribe {
  const reference = doc(getFirestoreDb(), options.collectionPath, options.id);
  return onSnapshot(
    reference,
    (snapshot) => {
      if (!snapshot.exists()) {
        options.onData(null);
        return;
      }
      try {
        const parsed = parseDoc(options.schema, {
          id: snapshot.id,
          data: snapshot.data(),
          schemaName: options.schemaName,
        }) as { orgId?: string };
        if (parsed.orgId !== options.orgId) {
          throw new AurelithError("AUTH_DENIED", {
            context: { reason: "document_org_mismatch", collection: options.collectionPath },
          });
        }
        options.onData(parsed);
      } catch (error) {
        options.onError(mapFirestoreError(error, `watch:${options.collectionPath}`));
      }
    },
    (error) => options.onError(mapFirestoreError(error, `watch:${options.collectionPath}`)),
  );
}

export type WriteOperation = "set" | "update" | "delete";

export interface WriteRequest {
  readonly orgId: string;
  readonly path: string;
  readonly operation: WriteOperation;
  readonly data?: Record<string, unknown>;
  readonly idempotencyKey: string;
}

export function buildWritePayload(
  data: Record<string, unknown>,
  request: Pick<WriteRequest, "operation" | "idempotencyKey">,
): Record<string, unknown> {
  return request.operation === "set" ? { ...data, clientMutationId: request.idempotencyKey } : { ...data };
}

async function performWrite(request: WriteRequest): Promise<void> {
  const reference = doc(getFirestoreDb(), request.path);
  if (request.operation === "delete") {
    await deleteDoc(reference);
    await invalidateCollectionCache(request.orgId, request.path.split("/")[0] ?? request.path);
    return;
  }
  const payload = buildWritePayload(request.data ?? {}, request);
  if (request.operation === "set") {
    await setDoc(reference, payload, { merge: true });
  } else {
    await updateDoc(reference, payload);
  }
  // The cached list is now pre-write; drop it so the next read refetches.
  await invalidateCollectionCache(request.orgId, request.path.split("/")[0] ?? request.path);
}

export interface WriteOutcome {
  readonly queued: boolean;
  readonly idempotencyKey: string;
}

/**
 * Firestore-first write. Transport failures are queued with an idempotency key
 * and replayed on reconnect; permission/schema failures throw so the UI can show
 * the taxonomy recovery instead of pretending the write landed.
 */
export async function writeOrgDocument(request: WriteRequest): Promise<WriteOutcome> {
  try {
    await performWrite(request);
    return { queued: false, idempotencyKey: request.idempotencyKey };
  } catch (error) {
    const normalized = mapFirestoreError(error, `write:${request.path}`);
    if (normalized.code === "NETWORK_UNAVAILABLE") {
      const auth = useAuthStore.getState();
      const queued = await enqueueOutbox({
        orgId: request.orgId,
        actorUid: auth.user?.uid ?? LOCAL_ACTOR_ID,
        sessionGeneration: auth.sessionGeneration,
        path: request.path,
        operation: request.operation,
        data: request.data ?? null,
        idempotencyKey: request.idempotencyKey,
      });
      return { queued, idempotencyKey: request.idempotencyKey };
    }
    throw normalized;
  }
}

/** Used by the outbox replay; same transport, no re-queueing. */
export async function replayWrite(row: {
  readonly orgId: string;
  readonly path: string;
  readonly operation: WriteOperation;
  readonly data: Record<string, unknown> | null;
  readonly idempotencyKey: string;
}): Promise<void> {
  await performWrite({
    orgId: row.orgId,
    path: row.path,
    operation: row.operation,
    ...(row.data === null ? {} : { data: row.data }),
    idempotencyKey: row.idempotencyKey,
  });
}

export async function listWithOrder(params: {
  readonly orgId: string;
  readonly collectionPath: string;
  readonly schema: z.ZodType<unknown>;
  readonly cacheKey: string;
  readonly orderField?: string;
  readonly direction?: "asc" | "desc";
  readonly max?: number;
  readonly extra?: readonly QueryConstraint[];
  readonly filter?: (item: unknown) => boolean;
}): Promise<ServerSlice<unknown>> {
  const constraints = [
    ...(params.orderField === undefined
      ? []
      : [orderByField(params.orderField, params.direction ?? "desc")]),
    ...(params.extra ?? []),
  ];
  return listOrgDocuments({
    orgId: params.orgId,
    collectionPath: params.collectionPath,
    schema: params.schema,
    cacheKey: params.cacheKey,
    constraints,
    ...(params.max === undefined ? {} : { max: params.max }),
    ...(params.filter === undefined ? {} : { filter: params.filter }),
  });
}
