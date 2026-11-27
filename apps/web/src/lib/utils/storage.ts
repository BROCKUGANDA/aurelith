import type { StateStorage } from "zustand/middleware";

/** Server-side placeholder so Zustand's persist middleware stays inert during SSR. */
export const noopStorage: StateStorage = {
  getItem: () => null,
  setItem: () => undefined,
  removeItem: () => undefined,
};

export function browserStorage(): StateStorage {
  return typeof window === "undefined" ? noopStorage : window.localStorage;
}
