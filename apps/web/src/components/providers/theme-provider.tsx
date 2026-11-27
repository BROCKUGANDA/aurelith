"use client";

import { useEffect } from "react";
import { THEME_MAP, accentAttributes } from "@/lib/design/themes";
import { useThemeStore } from "@/stores/theme-store";

/**
 * Keeps `<html>` in sync with the persisted preference. The inline boot script in
 * the root layout performs the same write before first paint, so switching a
 * theme never reloads the page and never flashes the wrong palette.
 */
export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const theme = useThemeStore((state) => state.theme);
  const accent = useThemeStore((state) => state.accent);
  const motion = useThemeStore((state) => state.motion);

  useEffect(() => {
    const root = document.documentElement;
    root.setAttribute("data-theme", theme);
    // Only an explicit choice overrides the theme's own accent.
    const attributes = accentAttributes(accent);
    if (attributes["data-accent-choice"] === undefined) {
      root.removeAttribute("data-accent-choice");
      root.removeAttribute("data-accent");
    } else {
      root.setAttribute("data-accent-choice", attributes["data-accent-choice"]);
      root.setAttribute("data-accent", attributes["data-accent-choice"]);
    }
    root.style.colorScheme = THEME_MAP[theme].scheme;
  }, [accent, theme]);

  useEffect(() => {
    const root = document.documentElement;

    if (motion !== "system") {
      root.setAttribute("data-motion", motion === "reduced" ? "reduced" : "full");
      return;
    }

    const query = window.matchMedia("(prefers-reduced-motion: reduce)");
    const apply = () => {
      root.setAttribute("data-motion", query.matches ? "reduced" : "full");
    };
    apply();
    query.addEventListener("change", apply);
    return () => {
      query.removeEventListener("change", apply);
    };
  }, [motion]);

  return children;
}
