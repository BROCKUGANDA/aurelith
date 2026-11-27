"use client";

import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit as limitTo,
  orderBy,
  query,
  startAfter,
  where,
  type QueryDocumentSnapshot,
} from "firebase/firestore";
import { AurelithError } from "@/lib/domain/errors";
import { getFirestoreDb } from "@/lib/firebase/firestore";
import type { OrgContext } from "@/lib/data/org-context";
import { mapFirestoreError } from "@/lib/data/firestore-map";
import { executionSchema, type InferenceExecution } from "@/lib/executions/schema";

/**
 * `inference_executions` reads.
 *
 * firestore.rules allows `isPlatformAdmin() || isOrgAdmin(resource.data.orgId)`
 * — admin-only, not member-wide — and the server writes these documents, never a
 * client. Queries are therefore scoped by `orgId` and ordered by `startedAtMs`,
 * which is the only composite index this deployment ships for the collection.
 */

const COLLECTION = "inference_executions";
export const EXECUTION_PAGE_SIZE = 25;

export interface ExecutionCursor {
  /** Opaque Firestore snapshot; ties on `startedAtMs` page correctly with it. */
  readonly snapshot: QueryDocumentSnapshot;
}

export interface ExecutionPage {
  readonly items: readonly InferenceExecution[];
  readonly nextCursor: ExecutionCursor | null;
}

function parseExecution(id: string, data: Record<string, unknown>): InferenceExecution {
  const parsed = executionSchema.safeParse({ executionId: id, ...data });
  if (!parsed.success) {
    throw new AurelithError("DOCUMENT_INVALID", {
      context: { reason: "execution_shape", executionId: id },
    });
  }
  return parsed.data;
}

export async function listExecutions(
  context: OrgContext,
  options: {
    readonly fromMs: number | null;
    readonly toMs: number | null;
    readonly cursor?: ExecutionCursor | null;
    readonly pageSize?: number;
    readonly platformAdmin?: boolean;
  },
): Promise<ExecutionPage> {
  if (!context.isAdmin && options.platformAdmin !== true) {
    throw new AurelithError("AUTH_DENIED", {
      context: { reason: "requires_org_admin", operation: "executions.list" },
    });
  }
  const constraints = [
    where("orgId", "==", context.orgId),
    ...(options.fromMs === null ? [] : [where("startedAtMs", ">=", options.fromMs)]),
    ...(options.toMs === null ? [] : [where("startedAtMs", "<=", options.toMs)]),
    orderBy("startedAtMs", "desc"),
    ...(options.cursor === undefined || options.cursor === null
      ? []
      : [startAfter(options.cursor.snapshot)]),
    limitTo(options.pageSize ?? EXECUTION_PAGE_SIZE),
  ];

  try {
    const snapshot = await getDocs(query(collection(getFirestoreDb(), COLLECTION), ...constraints));
    const items = snapshot.docs.map((entry) => parseExecution(entry.id, entry.data()));
    const last = snapshot.docs.at(-1);
    return {
      items,
      nextCursor: snapshot.size === (options.pageSize ?? EXECUTION_PAGE_SIZE) && last !== undefined ? { snapshot: last } : null,
    };
  } catch (error) {
    throw mapFirestoreError(error, "executions.list");
  }
}

export async function getExecution(
  context: OrgContext,
  executionId: string,
  platformAdmin = false,
): Promise<InferenceExecution | null> {
  try {
    const snapshot = await getDoc(doc(getFirestoreDb(), COLLECTION, executionId));
    if (!snapshot.exists()) return null;
    const execution = parseExecution(snapshot.id, snapshot.data());
    // Rules already deny other tenants; this is the same predicate in the client
    // so a platform-admin read is never silently attributed to another org.
    if (execution.orgId !== null && execution.orgId !== context.orgId && !context.isAdmin && !platformAdmin) {
      throw new AurelithError("AUTH_DENIED", { context: { reason: "org_mismatch", operation: "executions.get" } });
    }
    return execution;
  } catch (error) {
    throw mapFirestoreError(error, "executions.get");
  }
}
