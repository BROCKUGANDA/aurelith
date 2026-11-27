import { consumeRateLimit } from "../guards/rate-limit";
/**
 * `searchOrg` — permission-aware unified search over org content.
 *
 * Trust model:
 *   - any active member may search; role decides *which* states are visible
 *     (admins also see draft/disabled agents and unpublished workflows);
 *   - collections are visible to admins, their creator, or through an explicit
 *     `collections.shares` entry (`user_<uid>`) or a team grant whose team lists
 *     the caller in `memberUids` — membership alone is not a share;
 *   - only ids, titles and a ≤200-char snippet leave the callable.
 *
 * Bounds: a kind with more than 20 000 candidates refuses (suggest filters);
 * at most 400 docs per kind and 2 000 docs overall are read per request, and
 * `truncated` says when the answer is a prefix of the result set. `cursor` is a
 * millisecond timestamp; documents updated in the exact cursor millisecond are
 * excluded from the next page (documented, so pages never duplicate).
 */
import { z } from "zod";
import type { DocumentSnapshot } from "firebase-admin/firestore";
import { Collections, getDb } from "../lib/firebase";
import { defineCallable } from "../lib/callable";
import { AurelithError } from "../lib/errors";
import { readMillis, readString } from "../lib/values";
import { documentIdSchema } from "../lib/validation";
import { ADMIN_ROLE_KEYS, requireMember, type Caller } from "../lib/authz";
import { canAccessKnowledgeCollection, canAccessKnowledgeDocument } from "../knowledge/access";
import {
  SEARCH_KINDS,
  pathFor,
  rankCandidates,
  type SearchCandidate,
  type SearchKind,
} from "./rank";

export const PER_KIND_LIMIT = 400;
export const TOTAL_SCAN_CAP = 2_000;
export const KIND_CANDIDATE_LIMIT = 20_000;
export const MAX_RESULTS = 25;

const kindSchema = z.enum(SEARCH_KINDS);

const searchSchema = z
  .object({
    orgId: documentIdSchema(),
    query: z.string().trim().min(2).max(200),
    filters: z
      .object({
        kinds: z.array(kindSchema).min(1).max(SEARCH_KINDS.length).optional(),
        collectionId: documentIdSchema().optional(),
        projectId: documentIdSchema().optional(),
        updatedAfter: z.number().int().min(0).optional(),
      })
      .strict()
      .optional(),
    cursor: z.string().regex(/^[0-9]{1,16}$/).optional(),
    limit: z.number().int().min(1).max(MAX_RESULTS).default(MAX_RESULTS),
  })
  .strict();

const TITLE_FIELDS = ["title", "name", "filename", "fileName"] as const;
const TEXT_FIELDS = ["text", "content", "description", "summary", "objective", "instructions"] as const;

function titleOf(data: Record<string, unknown>): string {
  for (const field of TITLE_FIELDS) {
    const value = readString(data[field]);
    if (value !== undefined && value.trim() !== "") return value.slice(0, 300);
  }
  return "(untitled)";
}

function textOf(data: Record<string, unknown>): string {
  const parts: string[] = [];
  let size = 0;
  for (const field of TEXT_FIELDS) {
    const value = readString(data[field]);
    if (value === undefined || value.trim() === "") continue;
    parts.push(value);
    size += value.length;
    if (size >= 20_000) break;
  }
  return parts.join("\n").slice(0, 20_000);
}

function isAdminRole(roleIds: readonly string[]): boolean {
  return roleIds.some((role) => (ADMIN_ROLE_KEYS as readonly string[]).includes(role));
}

function hasCollectionGrant(params: {
  data: Record<string, unknown>;
  uid: string;
  teamIds: ReadonlySet<string>;
}): boolean {
  const shares = params.data["shares"];
  if (typeof shares === "object" && shares !== null) {
    const record = shares as Record<string, unknown>;
    if (record[`user_${params.uid}`] !== undefined) return true;
    const teamMap = record["__teams"] ?? record["teams"];
    if (typeof teamMap === "object" && teamMap !== null) {
      if (Object.keys(teamMap as Record<string, unknown>).some((teamId) => params.teamIds.has(teamId))) {
        return true;
      }
    }
    for (const teamId of params.teamIds) {
      if (record[`team_${teamId}`] !== undefined) return true;
    }
  }
  const teamShares = params.data["teamShares"];
  if (typeof teamShares === "object" && teamShares !== null) {
    if (Object.keys(teamShares as Record<string, unknown>).some((teamId) => params.teamIds.has(teamId))) {
      return true;
    }
  }
  return false;
}

async function loadKind(params: {
  kind: SearchKind;
  orgId: string;
  uid: string;
  caller: Caller;
  admin: boolean;
  filters: { collectionId?: string; projectId?: string };
  cursorMs?: number;
  updatedAfterMs?: number;
  fetchLimit: number;
  teamIds: ReadonlySet<string>;
}): Promise<{ candidates: SearchCandidate[]; scanned: number; total: number }> {
  const db = getDb();
  const collectionName = Collections[params.kind];
  const build = (withRange: boolean): ReturnType<ReturnType<typeof db.collection>["where"]> => {
    let q = db.collection(collectionName).where("orgId", "==", params.orgId);
    if (params.kind !== "collections" && params.filters.projectId !== undefined) {
      q = q.where("projectId", "==", params.filters.projectId);
    }
    if (params.kind === "documents" && params.filters.collectionId !== undefined) {
      q = q.where("collectionId", "==", params.filters.collectionId);
    }
    if (withRange && params.updatedAfterMs !== undefined) {
      q = q.where("updatedAt", ">=", new Date(params.updatedAfterMs));
    }
    if (withRange && params.cursorMs !== undefined) {
      q = q.where("updatedAt", "<", new Date(params.cursorMs));
    }
    return q;
  };

  const total = (await build(true).count().get()).data().count;
  if (total > KIND_CANDIDATE_LIMIT) {
    throw new AurelithError(
      "DOCUMENT_TOO_LARGE",
      `Too many ${params.kind} match this search (${total}). Add a project, collection or date filter.`,
      { reason: "search_kind_too_large", diagnostics: { kind: params.kind, count: total } },
    );
  }

  const snap = await build(true).orderBy("updatedAt", "desc").limit(params.fetchLimit).get();
  const collectionDocs = new Map<string, DocumentSnapshot>();
  if (params.kind === "documents" && !params.admin) {
    const ids = [...new Set(snap.docs.map((doc) => readString(doc.get("collectionId"))).filter((id): id is string => id !== undefined))];
    if (ids.length > 0) {
      const collections = await db.getAll(...ids.map((id) => db.collection(Collections.collections).doc(id)));
      for (const collection of collections) collectionDocs.set(collection.id, collection);
    }
  }
  const candidates: SearchCandidate[] = [];
  for (const doc of snap.docs) {
    const data = doc.data() as Record<string, unknown>;
    if (params.kind === "collections" && !params.admin) {
      const createdBy = readString(data["createdBy"]) ?? readString(data["ownerUid"]);
      if (createdBy !== params.uid && !hasCollectionGrant({ data, uid: params.uid, teamIds: params.teamIds })) {
        continue;
      }
    }
    if (params.kind === "agents" && !params.admin && (readString(data["status"]) ?? "active") !== "active") {
      continue;
    }
    if (params.kind === "workflows" && !params.admin && (readString(data["status"]) ?? "draft") !== "published") {
      continue;
    }
    if (params.kind === "documents") {
      const status = readString(data["status"]);
      if (status === "deleted" || status === "quarantined") continue;
      if (!params.admin) {
        let allowed = await canAccessKnowledgeDocument(params.caller, params.orgId, doc.id, data);
        if (!allowed) {
          const collectionId = readString(data["collectionId"]);
          const collection = collectionId === undefined ? undefined : collectionDocs.get(collectionId);
          allowed = collectionId !== undefined && collection !== undefined &&
            await canAccessKnowledgeCollection(
              params.caller,
              params.orgId,
              collectionId,
              collection.data() ?? null,
              async (teamId) => params.teamIds.has(teamId),
            );
        }
        if (!allowed) continue;
      }
    }
    candidates.push({
      kind: params.kind,
      id: doc.id,
      title: titleOf(data),
      text: textOf(data),
      updatedAtMs: readMillis(data["updatedAt"]) ?? 0,
      path: pathFor(params.kind, doc.id),
    });
  }
  return { candidates, scanned: snap.size, total };
}

export const searchOrg = defineCallable(
  { timeoutSeconds: 30 },
  searchSchema,
  async ({ caller, data }) => {
    await consumeRateLimit({
      tier: "search",
      uid: caller.uid,
      orgId:
        typeof (data as { orgId?: unknown }).orgId === "string"
          ? (data as { orgId: string }).orgId
          : undefined,
      nowMs: Date.now(),
    });
    const membership = requireMember(caller, data.orgId);
    const admin = isAdminRole(membership.roleIds);
    const kinds = data.filters?.kinds ?? [...SEARCH_KINDS];
    const db = getDb();

    const teamIds = new Set<string>();
    if (kinds.includes("collections") || kinds.includes("documents")) {
      const teams = await db
        .collection(Collections.organizations)
        .doc(data.orgId)
        .collection("teams")
        .where("memberUids", "array-contains", caller.uid)
        .limit(100)
        .get();
      for (const team of teams.docs) teamIds.add(team.id);
    }

    const cursorMs = data.cursor === undefined ? undefined : Number(data.cursor);
    const candidates: SearchCandidate[] = [];
    let scanned = 0;
    let truncated = false;
    let oldestReadMs: number | null = null;

    for (const kind of kinds) {
      const remaining = TOTAL_SCAN_CAP - scanned;
      if (remaining <= 0) {
        truncated = true;
        break;
      }
      const loaded = await loadKind({
        kind,
        orgId: data.orgId,
        uid: caller.uid,
        caller,
        admin,
        filters: {
          ...(data.filters?.collectionId === undefined ? {} : { collectionId: data.filters.collectionId }),
          ...(data.filters?.projectId === undefined ? {} : { projectId: data.filters.projectId }),
        },
        ...(cursorMs === undefined ? {} : { cursorMs }),
        ...(data.filters?.updatedAfter === undefined ? {} : { updatedAfterMs: data.filters.updatedAfter }),
        fetchLimit: Math.min(PER_KIND_LIMIT, remaining),
        teamIds,
      });
      scanned += loaded.scanned;
      if (loaded.total > loaded.scanned) truncated = true;
      candidates.push(...loaded.candidates);
      for (const candidate of loaded.candidates) {
        if (candidate.updatedAtMs > 0 && (oldestReadMs === null || candidate.updatedAtMs < oldestReadMs)) {
          oldestReadMs = candidate.updatedAtMs;
        }
      }
    }

    const hits = rankCandidates(candidates, data.query, data.limit);
    return {
      query: data.query,
      hits,
      scanned,
      truncated,
      ...(truncated && oldestReadMs !== null ? { nextCursor: String(oldestReadMs) } : {}),
      kinds,
    };
  },
);
