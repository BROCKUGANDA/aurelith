"use client";

import { useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { useAuthStore } from "@/stores/auth-store";
import { toAurelithError, type AurelithError } from "@/lib/domain/errors";
import type { ServerSlice } from "./firestore-io";
import { resolveOrgContext, type OrgContext } from "./org-context";
import { queryKeys } from "./query-keys";
import {
  getDocument,
  listChunks,
  listCollections,
  listDocuments,
  listEntitlements,
  readUsage,
  type CloudChunkRecord,
  type CloudCollectionRecord,
  type CloudDocumentRecord,
} from "./repositories/knowledge";
import {
  getAgent,
  getRun,
  listAgents,
  listRuns,
  type CloudAgentRecord,
  type CloudRunRecord,
} from "./repositories/agents";
import { listNotifications, type CloudNotificationRecord } from "./repositories/notifications";

/**
 * Tenant resolution for React: the org comes from the authenticated memberships,
 * never from a route param. `error` is set (and context null) when the caller has
 * no active membership, so pages fail closed before issuing a query.
 */
export function useOrgContext(requestedOrgId?: string | null): {
  context: OrgContext | null;
  error: AurelithError | null;
} {
  const organizations = useAuthStore((state) => state.organizations);
  const user = useAuthStore((state) => state.user);
  const status = useAuthStore((state) => state.status);

  if (status !== "signed-in" || user === null || organizations.length === 0) {
    return { context: null, error: null };
  }
  try {
    const context = resolveOrgContext(organizations, user.uid, requestedOrgId);
    return { context, error: null };
  } catch (error) {
    return { context: null, error: toAurelithError(error) };
  }
}

function useOrgQuery<T>(
  key: readonly unknown[],
  context: OrgContext | null,
  run: (context: OrgContext) => Promise<T>,
): UseQueryResult<T, AurelithError> {
  return useQuery<T, AurelithError>({
    queryKey: key,
    enabled: context !== null,
    queryFn: async () => {
      if (context === null) throw new Error("org context missing");
      return run(context);
    },
    staleTime: 15_000,
  });
}

export function useCollections(context: OrgContext | null) {
  return useOrgQuery<ServerSlice<CloudCollectionRecord>>(
    context === null ? ["org", "none", "collections"] : queryKeys.collections(context.orgId),
    context,
    listCollections,
  );
}

export function useDocuments(context: OrgContext | null, collectionId: string | null) {
  return useOrgQuery<ServerSlice<CloudDocumentRecord>>(
    context === null ? ["org", "none", "documents"] : queryKeys.documents(context.orgId, collectionId),
    context,
    (ctx) => listDocuments(ctx, collectionId),
  );
}

export function useDocument(context: OrgContext | null, documentId: string) {
  return useOrgQuery<CloudDocumentRecord | null>(
    context === null ? ["org", "none", "document", documentId] : queryKeys.document(context.orgId, documentId),
    context,
    (ctx) => getDocument(ctx, documentId),
  );
}

export function useChunks(context: OrgContext | null, documentId: string) {
  return useOrgQuery<CloudChunkRecord[]>(
    context === null ? ["org", "none", "chunks", documentId] : queryKeys.chunks(context.orgId, documentId),
    context,
    (ctx) => listChunks(ctx, documentId),
  );
}

export function useAgents(context: OrgContext | null) {
  return useOrgQuery<ServerSlice<CloudAgentRecord>>(
    context === null ? ["org", "none", "agents"] : queryKeys.agents(context.orgId),
    context,
    listAgents,
  );
}

export function useAgent(context: OrgContext | null, agentId: string) {
  return useOrgQuery<CloudAgentRecord | null>(
    context === null ? ["org", "none", "agent", agentId] : queryKeys.agent(context.orgId, agentId),
    context,
    (ctx) => getAgent(ctx, agentId),
  );
}

export function useRuns(context: OrgContext | null) {
  return useOrgQuery<ServerSlice<CloudRunRecord>>(
    context === null ? ["org", "none", "runs"] : queryKeys.runs(context.orgId),
    context,
    listRuns,
  );
}

export function useRun(context: OrgContext | null, runId: string) {
  return useOrgQuery<CloudRunRecord | null>(
    context === null ? ["org", "none", "run", runId] : queryKeys.run(context.orgId, runId),
    context,
    (ctx) => getRun(ctx, runId),
  );
}

export function useNotifications(context: OrgContext | null) {
  const uid = useAuthStore((state) => state.user?.uid ?? "");
  return useOrgQuery<readonly CloudNotificationRecord[]>(
    context === null ? ["org", "none", "notifications"] : queryKeys.notifications(context.orgId, uid),
    context,
    (ctx) => listNotifications(ctx, uid),
  );
}

export function useUsage(context: OrgContext | null, period: string) {
  return useOrgQuery<{ period: string; metrics: Record<string, number> }>(
    context === null ? ["org", "none", "usage", period] : queryKeys.usage(context.orgId, period),
    context,
    (ctx) => readUsage(ctx, period),
  );
}

export function useEntitlements(context: OrgContext | null) {
  return useOrgQuery<{ featureKey: string; scope: string; value: Record<string, unknown> }[]>(
    context === null ? ["org", "none", "entitlements"] : queryKeys.entitlements(context.orgId),
    context,
    listEntitlements,
  );
}

/** Invalidation helpers keep mutation callers from inventing key shapes. */
export function useKnowledgeInvalidation() {
  const client = useQueryClient();
  return {
    invalidateCollections: async (orgId: string) => {
      await client.invalidateQueries({ queryKey: ["org", orgId, "knowledge"] });
    },
    invalidateAgents: async (orgId: string) => {
      await client.invalidateQueries({ queryKey: ["org", orgId, "agents"] });
    },
    invalidateRuns: async (orgId: string) => {
      await client.invalidateQueries({ queryKey: ["org", orgId, "agentRuns"] });
    },
  };
}
