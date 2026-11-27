"use client";

import { useSyncExternalStore } from "react";

const REDUCED_QUERY = "(prefers-reduced-motion: reduce)";

function subscribe(onChange: () => void): () => void {
  if (typeof window === "undefined") return () => undefined;

  const media = window.matchMedia(REDUCED_QUERY);
  const observer = new MutationObserver(onChange);
  media.addEventListener("change", onChange);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-motion"],
  });

  return () => {
    media.removeEventListener("change", onChange);
    observer.disconnect();
  };
}

/**
 * Reduced-motion state as the document actually resolves it: an explicit
 * `data-motion="full"` (user override) wins over the OS, and `reduced` wins over
 * everything. Server snapshot is `false`, so the SSR markup is the static
 * (non-animated) form.
 */
function getSnapshot(): boolean {
  const attribute = document.documentElement.getAttribute("data-motion");
  if (attribute === "reduced") return true;
  if (attribute === "full") return false;
  return window.matchMedia(REDUCED_QUERY).matches;
}

export function useReducedMotion(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, () => false);
}
