export interface ScenePalette {
  readonly local: string;
  readonly cloud: string;
  readonly hybrid: string;
  readonly danger: string;
  readonly nucleus: string;
  readonly line: string;
}

export const FALLBACK_SCENE_PALETTE: ScenePalette = {
  local: "#55e6e0",
  cloud: "#7aa7ff",
  hybrid: "#a68aff",
  danger: "#ff6b6b",
  nucleus: "#8fb4ff",
  line: "#2a3550",
};

const TOKEN_ROLES = {
  local: "--color-intelligence-local",
  cloud: "--color-intelligence-cloud",
  hybrid: "--color-intelligence-hybrid",
  danger: "--color-state-error",
  nucleus: "--color-text-secondary",
  line: "--color-border-strong",
} as const;

/** Maps computed CSS tokens (which include theme and explicit accent overrides). */
export function mapThemeToScenePalette(tokens: Readonly<Record<string, string>>): ScenePalette {
  return {
    local: tokens[TOKEN_ROLES.local]?.trim() || FALLBACK_SCENE_PALETTE.local,
    cloud: tokens[TOKEN_ROLES.cloud]?.trim() || FALLBACK_SCENE_PALETTE.cloud,
    hybrid: tokens[TOKEN_ROLES.hybrid]?.trim() || FALLBACK_SCENE_PALETTE.hybrid,
    danger: tokens[TOKEN_ROLES.danger]?.trim() || FALLBACK_SCENE_PALETTE.danger,
    nucleus: tokens[TOKEN_ROLES.nucleus]?.trim() || FALLBACK_SCENE_PALETTE.nucleus,
    line: tokens[TOKEN_ROLES.line]?.trim() || FALLBACK_SCENE_PALETTE.line,
  };
}

export function readScenePalette(): ScenePalette {
  if (typeof window === "undefined") return FALLBACK_SCENE_PALETTE;
  const computed = window.getComputedStyle(window.document.documentElement);
  return mapThemeToScenePalette(
    Object.fromEntries(
      Object.values(TOKEN_ROLES).map((token) => [token, computed.getPropertyValue(token)]),
    ),
  );
}

/** Subscribes to the exact attributes written by the theme provider. */
export function observeScenePalette(onChange: () => void): () => void {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme", "data-accent", "data-accent-choice", "class", "style"],
  });
  return () => observer.disconnect();
}
