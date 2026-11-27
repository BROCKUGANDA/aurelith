export const THEME_IDS = [
  "obsidian-intelligence",
  "arctic-clarity",
  "midnight-graphite",
  "solar-meridian",
  "deep-aurora",
  "high-contrast",
] as const;

export type ThemeId = (typeof THEME_IDS)[number];

export interface ThemePreview {
  /** Page background. */
  readonly background: string;
  /** Elevated surface. */
  readonly surface: string;
  readonly text: string;
  readonly accent: string;
  readonly secondary: string;
}

export interface ThemeDefinition {
  readonly id: ThemeId;
  readonly name: string;
  readonly description: string;
  readonly scheme: "dark" | "light";
  readonly motionIntensity: number;
  readonly accessibilityFirst: boolean;
  readonly preview: ThemePreview;
}

export const THEMES: readonly ThemeDefinition[] = [
  {
    id: "obsidian-intelligence",
    name: "Obsidian Intelligence",
    description: "The default. Deep obsidian surfaces with cyan-to-amethyst intelligence light.",
    scheme: "dark",
    motionIntensity: 1,
    accessibilityFirst: false,
    preview: {
      background: "#090D16",
      surface: "#172235",
      text: "#F2F5FA",
      accent: "#55E6E0",
      secondary: "#528CFF",
    },
  },
  {
    id: "arctic-clarity",
    name: "Arctic Clarity",
    description: "Daylight surfaces for long analysis sessions and printed review.",
    scheme: "light",
    motionIntensity: 0.9,
    accessibilityFirst: false,
    preview: {
      background: "#F4F7FB",
      surface: "#FFFFFF",
      text: "#0B1424",
      accent: "#0A7A80",
      secondary: "#1D4ED8",
    },
  },
  {
    id: "midnight-graphite",
    name: "Midnight Graphite",
    description: "Cool graphite slabs with an ion-blue accent for low-light control rooms.",
    scheme: "dark",
    motionIntensity: 1,
    accessibilityFirst: false,
    preview: {
      background: "#0B111C",
      surface: "#16202F",
      text: "#E8EEF8",
      accent: "#8FB4FF",
      secondary: "#6FE3DD",
    },
  },
  {
    id: "solar-meridian",
    name: "Solar Meridian",
    description: "Warm champagne light over dark umber. For evening strategy work.",
    scheme: "dark",
    motionIntensity: 0.85,
    accessibilityFirst: false,
    preview: {
      background: "#100C07",
      surface: "#201810",
      text: "#F6EFE2",
      accent: "#D5B77A",
      secondary: "#9DB8E0",
    },
  },
  {
    id: "deep-aurora",
    name: "Deep Aurora",
    description: "Blue-violet depth for generative and multimodal work.",
    scheme: "dark",
    motionIntensity: 1,
    accessibilityFirst: false,
    preview: {
      background: "#07060F",
      surface: "#121026",
      text: "#EDEBFF",
      accent: "#A68AFF",
      secondary: "#8FA8FF",
    },
  },
  {
    id: "high-contrast",
    name: "High Contrast",
    description: "Pure black, pure white, amber focus rings. Zero decorative gradients.",
    scheme: "dark",
    motionIntensity: 0.4,
    accessibilityFirst: true,
    preview: {
      background: "#000000",
      surface: "#121212",
      text: "#FFFFFF",
      accent: "#00E5FF",
      secondary: "#FFD400",
    },
  },
];

export const DEFAULT_THEME_ID: ThemeId = "obsidian-intelligence";

export const THEME_MAP: Readonly<Record<ThemeId, ThemeDefinition>> = Object.fromEntries(
  THEMES.map((theme) => [theme.id, theme]),
) as Record<ThemeId, ThemeDefinition>;

export function isThemeId(value: unknown): value is ThemeId {
  return typeof value === "string" && THEME_IDS.includes(value as ThemeId);
}

export const ACCENT_IDS = ["cyan", "ion", "amethyst", "champagne"] as const;
export type AccentId = (typeof ACCENT_IDS)[number];

export interface AccentDefinition {
  readonly id: AccentId;
  readonly name: string;
  readonly color: string;
  /** Gradient used by swatches and CTA surfaces. */
  readonly gradient: string;
}

export const ACCENTS: readonly AccentDefinition[] = [
  { id: "cyan", name: "Aurelith Cyan", color: "#55E6E0", gradient: "linear-gradient(135deg,#55E6E0,#46C99A)" },
  { id: "ion", name: "Ion Blue", color: "#528CFF", gradient: "linear-gradient(135deg,#528CFF,#A68AFF)" },
  { id: "amethyst", name: "Amethyst", color: "#A68AFF", gradient: "linear-gradient(125deg,#A68AFF,#528CFF)" },
  { id: "champagne", name: "Champagne", color: "#D5B77A", gradient: "linear-gradient(135deg,#D5B77A,#F0DDAF)" },
];

/**
 * The theme's own designed accent. Used when the user has not chosen one, and by
 * the token tests that prove per-theme accents are reachable.
 */
export const THEME_ACCENT: Readonly<Record<ThemeId, AccentId>> = {
  "obsidian-intelligence": "cyan",
  "arctic-clarity": "cyan",
  "midnight-graphite": "ion",
  "solar-meridian": "champagne",
  "deep-aurora": "amethyst",
  "high-contrast": "cyan",
};

/** `theme` means "use the theme's own accent" and sets no override attribute. */
export const ACCENT_PREFERENCES = ["theme", ...ACCENT_IDS] as const;
export type AccentPreference = (typeof ACCENT_PREFERENCES)[number];

export const DEFAULT_ACCENT: AccentPreference = "theme";

export function isAccentPreference(value: unknown): value is AccentPreference {
  return typeof value === "string" && ACCENT_PREFERENCES.includes(value as AccentPreference);
}

/**
 * Attributes the provider writes on `<html>`. `data-accent-choice` is what the
 * stylesheet keys on, so leaving it off keeps the theme's own accent; `data-accent`
 * mirrors the effective value for tests and tooling.
 */
export function accentAttributes(preference: AccentPreference): {
  readonly "data-accent-choice"?: AccentId;
  readonly "data-accent"?: AccentId;
} {
  if (preference === "theme") return {};
  return { "data-accent-choice": preference, "data-accent": preference };
}

export function isAccentId(value: unknown): value is AccentId {
  return typeof value === "string" && ACCENT_IDS.includes(value as AccentId);
}

/** `system` defers to the OS; `reduced` and `full` are explicit overrides. */
export const MOTION_PREFERENCES = ["system", "reduced", "full"] as const;
export type MotionPreference = (typeof MOTION_PREFERENCES)[number];

export function isMotionPreference(value: unknown): value is MotionPreference {
  return typeof value === "string" && MOTION_PREFERENCES.includes(value as MotionPreference);
}
