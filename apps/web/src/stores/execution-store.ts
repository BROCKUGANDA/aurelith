"use client";

import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { EXECUTION_MODES, type ExecutionMode } from "@/lib/domain/schemas";
import { browserStorage } from "@/lib/utils/storage";

export interface ExecutionState {
  /** User preference. Actual availability is resolved per request, never assumed. */
  mode: ExecutionMode;
  setMode: (mode: ExecutionMode) => void;
}

export const DEFAULT_EXECUTION_MODE: ExecutionMode = "hybrid";

export const useExecutionStore = create<ExecutionState>()(
  persist(
    (set) => ({
      mode: DEFAULT_EXECUTION_MODE,
      setMode: (mode) => set({ mode }),
    }),
    {
      name: "aurelith.execution.v1",
      version: 1,
      storage: createJSONStorage(browserStorage),
      partialize: (state) => ({ mode: state.mode }),
      merge: (persisted, current) => {
        const mode = (persisted as { mode?: unknown } | undefined)?.mode;
        return {
          ...current,
          mode: EXECUTION_MODES.includes(mode as ExecutionMode)
            ? (mode as ExecutionMode)
            : current.mode,
        };
      },
    },
  ),
);
