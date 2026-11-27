import { clsx, type ClassValue } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

/**
 * Tailwind-merge must know the project's type scale and colour tokens.
 *
 * Without this, `text-label` (a font size) and `text-accent-fg` (a colour) look
 * like the same `text-*` group to tailwind-merge, and `cn()` silently drops the
 * colour — a primary button then renders body-coloured text on the accent fill
 * (measured 1.39:1 by axe). Declaring the scale keeps size and colour
 * independent while colour-vs-colour still resolves last-wins.
 */
const TYPE_SCALE = [
  "display",
  "title",
  "section",
  "heading",
  "body",
  "label",
  "caption",
  "numeric",
] as const;

const COLOR_TOKENS = [
  "ink",
  "ink-secondary",
  "ink-muted",
  "ink-inverse",
  "surface",
  "surface-secondary",
  "surface-elevated",
  "surface-overlay",
  "surface-inset",
  "line",
  "line-subtle",
  "line-strong",
  "line-focus",
  "accent",
  "accent-hover",
  "accent-active",
  "accent-fg",
  "accent-ink",
  "accent-selected",
  "accent-muted",
  "danger",
  "danger-hover",
  "danger-fg",
  "success",
  "warning",
  "info",
  "error",
  "intel-local",
  "intel-cloud",
  "intel-hybrid",
  "intel-unavailable",
  "chart-1",
  "chart-2",
  "chart-3",
  "chart-4",
  "chart-5",
  "chart-6",
] as const;

const twMerge = extendTailwindMerge({
  extend: {
    classGroups: {
      "font-size": [{ text: [...TYPE_SCALE] }, { leading: [...TYPE_SCALE] }],
      "text-color": [{ text: [...COLOR_TOKENS] }],
    },
  },
});

/** Merge conditional class names, resolving Tailwind conflicts last-wins. */
export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}
