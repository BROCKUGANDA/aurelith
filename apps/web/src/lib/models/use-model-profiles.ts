"use client";

import { useQuery } from "@tanstack/react-query";
import { useOrgContext } from "@/lib/data/hooks";
import { queryKeys } from "@/lib/data/query-keys";
import { callFunction } from "@/lib/firebase/functions";
import { toAurelithError, type AurelithError } from "@/lib/domain/errors";
import {
  modelProfilesSnapshotSchema,
  type ModelProfilesSnapshot,
} from "@/lib/models/registry";
import { useAuthStore } from "@/stores/auth-store";
import { readDefaultModelProfileId } from "@/lib/models/preferences";

/** `listModelProfiles` is a static snapshot; there is no live probing to poll for. */
export function useModelProfiles() {
  const { context } = useOrgContext();
  return useQuery<ModelProfilesSnapshot, AurelithError>({
    queryKey: context === null ? ["org", "none", "models"] : queryKeys.models(context.orgId),
    enabled: context !== null,
    staleTime: 5 * 60 * 1000,
    queryFn: async () => {
      if (context === null) throw new Error("org context missing");
      const raw = await callFunction<{ orgId: string }, unknown>("listModelProfiles", {
        orgId: context.orgId,
      });
      const parsed = modelProfilesSnapshotSchema.safeParse(raw);
      if (!parsed.success) {
        throw toAurelithError(parsed.error, { context: { operation: "models.list", reason: "registry_shape" } });
      }
      return parsed.data;
    },
  });
}

/** The owner's own `users/{uid}.defaultModelProfileId`; rules allow a self get. */
export function useDefaultModelProfileId() {
  const uid = useAuthStore((state) => state.user?.uid ?? "");
  return useQuery<string | null, AurelithError>({
    queryKey: ["user", uid, "defaultModelProfileId"],
    enabled: uid.length > 0,
    queryFn: async () => readDefaultModelProfileId(uid),
  });
}
