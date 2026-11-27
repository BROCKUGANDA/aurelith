"use client";

import { useSyncExternalStore } from "react";

const subscribe = () => () => undefined;

/**
 * Hydration-safe `mounted` flag without setState-in-effect: the server snapshot
 * is false, the client snapshot is true, so persisted-state UI renders its stable
 * default during hydration and the stored value immediately after.
 */
export function useMounted(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => true,
    () => false,
  );
}
