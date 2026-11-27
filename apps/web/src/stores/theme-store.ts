"use client";

import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import {
  DEFAULT_ACCENT,
  DEFAULT_THEME_ID,
  MOTION_PREFERENCES,
  THEME_IDS,
  isAccentPreference,
  type AccentPreference,
  type MotionPreference,
  type ThemeId,
} from "@/lib/design/themes";
import { browserStorage } from "@/lib/utils/storage";

export interface ThemeState {
  theme: ThemeId;
  accent: AccentPreference;
  motion: MotionPreference;
  setTheme: (theme: ThemeId) => void;
  setAccent: (accent: AccentPreference) => void;
  setMotion: (motion: MotionPreference) => void;
}

const THEME_STORAGE_KEY = "aurelith.theme.v1";

interface PersistedTheme {
  theme?: unknown;
  accent?: unknown;
  motion?: unknown;
}

/**
 * Theme preference survives reloads and applies without a flash: the inline boot
 * script in the root layout writes the same localStorage key to `<html>` before
 * first paint, and this store keeps the React tree in sync afterwards.
 */
export const useThemeStore = create<ThemeState>()(
  persist(
    (set) => ({
      theme: DEFAULT_THEME_ID,
      accent: DEFAULT_ACCENT,
      motion: "system",
      setTheme: (theme) => set({ theme }),
      setAccent: (accent) => set({ accent }),
      setMotion: (motion) => set({ motion }),
    }),
    {
      name: THEME_STORAGE_KEY,
      version: 1,
      storage: createJSONStorage(browserStorage),
      partialize: (state) => ({
        theme: state.theme,
        accent: state.accent,
        motion: state.motion,
      }),
      merge: (persisted, current) => {
        const value = (persisted ?? {}) as PersistedTheme;
        return {
          ...current,
          theme: THEME_IDS.includes(value.theme as ThemeId)
            ? (value.theme as ThemeId)
            : current.theme,
          accent: isAccentPreference(value.accent) ? value.accent : current.accent,
          motion: MOTION_PREFERENCES.includes(value.motion as MotionPreference)
            ? (value.motion as MotionPreference)
            : current.motion,
        };
      },
    },
  ),
);

export const THEME_BOOT_STORAGE_KEY = THEME_STORAGE_KEY;
