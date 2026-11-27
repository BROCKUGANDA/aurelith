"use client";

import { useInfiniteQuery } from "@tanstack/react-query";
import { useOrgContext } from "@/lib/data/hooks";
import { queryKeys } from "@/lib/data/query-keys";
import {
  EXECUTION_PAGE_SIZE,
  listExecutions,
  type ExecutionCursor,
  type ExecutionPage,
} from "@/lib/data/repositories/executions";
import { useAuthStore } from "@/stores/auth-store";
import { rangeToBounds, type ExecutionFilters, type ExecutionRange } from "@/lib/executions/schema";

/** Shared execution query so the list and any future saved view paginate identically. */
export function useExecutions(range: ExecutionRange, filters: ExecutionFilters) {
  const { context } = useOrgContext();
  const platformAdmin = useAuthStore((state) => state.claims?.platformAdmin === true);
  const canRead = context !== null && (context.isAdmin || platformAdmin);

  const query = useInfiniteQuery<ExecutionPage, Error, { pages: ExecutionPage[] }, readonly unknown[], ExecutionCursor | null>({
    queryKey:
      context === null
        ? ["org", "none", "executions", "list"]
        : [
            ...queryKeys.executions(context.orgId),
            range,
            filters.mode,
            filters.provider,
            filters.status,
          ],
    enabled: canRead,
    initialPageParam: null,
    queryFn: ({ pageParam }) => {
      if (context === null) throw new Error("org context missing");
      const bounds = rangeToBounds(range, Date.now());
      return listExecutions(context, {
        fromMs: bounds.fromMs,
        toMs: bounds.toMs,
        cursor: pageParam,
        pageSize: EXECUTION_PAGE_SIZE,
        platformAdmin,
      });
    },
    getNextPageParam: (last) => last.nextCursor,
  });

  return { ...query, canRead };
}
