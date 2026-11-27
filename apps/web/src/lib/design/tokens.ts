/**
 * Typed mirror of the CSS token layer (src/styles/tokens.css).
 *
 * Layer 1 primitives are exposed for design tooling and previews only — product
 * code must use semantic tokens. Layer 2 semantic names are listed so docs,
 * tests and the design-system gallery can enumerate them without string drift.
 */

export const palette = {
  obsidian: "#090D16",
  midnight: "#101827",
  graphite: "#172235",
  carbon: "#202D40",
  cyan: "#55E6E0",
  ionBlue: "#528CFF",
  amethyst: "#A68AFF",
  champagne: "#D5B77A",
  cloudWhite: "#F2F5FA",
  slate: "#94A3B8",
  success: "#46C99A",
  warning: "#F2B95C",
  danger: "#F16D78",
} as const;

export const gradients = {
  primary: "linear-gradient(125deg,#55E6E0 0%,#528CFF 48%,#A68AFF 100%)",
  cloud: "linear-gradient(135deg,#528CFF,#A68AFF)",
  local: "linear-gradient(135deg,#55E6E0,#46C99A)",
  premium: "linear-gradient(135deg,#D5B77A,#F0DDAF 45%,#A88B52)",
  ambient:
    "radial-gradient(ellipse at 20% 15%, rgba(85,230,224,.12), transparent 38%), radial-gradient(ellipse at 85% 75%, rgba(166,138,255,.12), transparent 42%) over #090D16",
} as const;

/**
 * 4pt spacing scale. Tailwind's numeric spacing already equals these values
 * (`p-4` = 16px), so this map exists for typography/layout code that needs
 * numbers (charts, canvas, clipboard-safe inline styles).
 */
export const spacing = {
  "0": 0,
  "1": 4,
  "2": 8,
  "3": 12,
  "4": 16,
  "5": 20,
  "6": 24,
  "8": 32,
  "10": 40,
  "12": 48,
  "14": 56,
  "16": 64,
  "18": 72,
  "20": 80,
} as const;

export const radii = {
  xs: 3,
  sm: 6,
  md: 10,
  lg: 14,
  xl: 20,
  "2xl": 28,
  "3xl": 36,
  full: 999,
} as const;

export const elevation = {
  "1": "0 1px 2px rgba(2,6,14,.5)",
  "2": "0 2px 6px rgba(2,6,14,.45), 0 1px 2px rgba(2,6,14,.5)",
  "3": "0 12px 32px -12px rgba(2,6,14,.7), 0 2px 8px rgba(2,6,14,.45)",
  "4": "0 24px 56px -20px rgba(2,6,14,.8), 0 4px 14px rgba(2,6,14,.5)",
  "5": "0 40px 90px -28px rgba(2,6,14,.85), 0 8px 24px rgba(2,6,14,.55)",
} as const;

export const typography = {
  display: "clamp(2.75rem, 1.55rem + 4.6vw, 4.5rem)",
  title: "clamp(2rem, 1.35rem + 2.4vw, 3rem)",
  section: "clamp(1.5rem, 1.2rem + 1.25vw, 2.0625rem)",
  heading: "clamp(1.125rem, 1.05rem + .4vw, 1.375rem)",
  body: "0.9375rem",
  label: "0.8125rem",
  caption: "0.75rem",
  numeric: "clamp(1.5rem, 1.2rem + 1vw, 2.25rem)",
} as const;

export const layout = {
  max: 1440,
  content: 1240,
  narrow: 760,
  proseCh: 68,
  sidebar: 268,
  sidebarCollapsed: 76,
  topbar: 64,
  mobileNav: 60,
  modal: { sm: 380, md: 520, lg: 720, xl: 960 },
  control: { sm: 32, md: 40, lg: 48 },
} as const;

/** Durations in ms. Every transition in the product reads one of these. */
export const motion = {
  instant: 80,
  fast: 140,
  standard: 220,
  deliberate: 360,
  expressive: 520,
  easing: {
    standard: [0.2, 0, 0, 1],
    decelerate: [0, 0, 0, 1],
    accelerate: [0.3, 0, 1, 1],
    emphasized: [0.2, 0, 0, 1],
    spring: [0.34, 1.4, 0.64, 1],
  },
  spring: {
    snappy: { stiffness: 420, damping: 32 },
    gentle: { stiffness: 180, damping: 26 },
  },
} as const;

export const zIndex = {
  base: 0,
  docked: 10,
  sticky: 20,
  banner: 30,
  overlay: 40,
  modal: 50,
  popover: 60,
  toast: 70,
  tooltip: 80,
} as const;

export const breakpoints = {
  xs: 480,
  sm: 640,
  md: 768,
  lg: 1024,
  xl: 1280,
  "2xl": 1536,
  "3xl": 1728,
} as const;

/**
 * Canonical semantic token names mapped to their CSS custom property. The names
 * are the contract; the CSS variable is the implementation.
 */
export const semanticTokens = {
  background: {
    primary: "--color-background-primary",
    secondary: "--color-background-secondary",
    elevated: "--color-background-elevated",
    overlay: "--color-background-overlay",
    inset: "--color-background-inset",
  },
  text: {
    primary: "--color-text-primary",
    secondary: "--color-text-secondary",
    muted: "--color-text-muted",
    inverse: "--color-text-inverse",
  },
  border: {
    default: "--color-border-default",
    subtle: "--color-border-subtle",
    strong: "--color-border-strong",
    focus: "--color-border-focus",
  },
  action: {
    primary: "--color-action-primary",
    "primary-hover": "--color-action-primary-hover",
    "primary-active": "--color-action-primary-active",
    "primary-disabled": "--color-action-primary-disabled",
    "primary-focus": "--color-action-primary-focus",
    "primary-selected": "--color-action-primary-selected",
    "primary-foreground": "--color-action-primary-foreground",
    secondary: "--color-action-secondary",
    "secondary-hover": "--color-action-secondary-hover",
    "secondary-active": "--color-action-secondary-active",
    "secondary-disabled": "--color-action-secondary-disabled",
    "secondary-focus": "--color-action-secondary-focus",
    "secondary-selected": "--color-action-secondary-selected",
    "secondary-foreground": "--color-action-secondary-foreground",
    destructive: "--color-action-destructive",
    "destructive-hover": "--color-action-destructive-hover",
    "destructive-active": "--color-action-destructive-active",
    "destructive-disabled": "--color-action-destructive-disabled",
    "destructive-focus": "--color-action-destructive-focus",
    "destructive-selected": "--color-action-destructive-selected",
    "destructive-foreground": "--color-action-destructive-foreground",
  },
  state: {
    success: "--color-state-success",
    "success-surface": "--color-state-success-surface",
    "success-border": "--color-state-success-border",
    warning: "--color-state-warning",
    "warning-surface": "--color-state-warning-surface",
    "warning-border": "--color-state-warning-border",
    error: "--color-state-error",
    "error-surface": "--color-state-error-surface",
    "error-border": "--color-state-error-border",
    information: "--color-state-information",
    "information-surface": "--color-state-information-surface",
    "information-border": "--color-state-information-border",
  },
  intelligence: {
    local: "--color-intelligence-local",
    "local-surface": "--color-intelligence-local-surface",
    "local-border": "--color-intelligence-local-border",
    cloud: "--color-intelligence-cloud",
    "cloud-surface": "--color-intelligence-cloud-surface",
    "cloud-border": "--color-intelligence-cloud-border",
    hybrid: "--color-intelligence-hybrid",
    "hybrid-surface": "--color-intelligence-hybrid-surface",
    "hybrid-border": "--color-intelligence-hybrid-border",
    unavailable: "--color-intelligence-unavailable",
    "unavailable-surface": "--color-intelligence-unavailable-surface",
    "unavailable-border": "--color-intelligence-unavailable-border",
  },
} as const;

export type SemanticTokenGroup = keyof typeof semanticTokens;
