"use client";

import {
  DEFAULT_ACCENT,
  DEFAULT_THEME_ID,
  isAccentPreference,
  isMotionPreference,
  isThemeId,
  type AccentPreference,
  type MotionPreference,
  type ThemeId,
} from "@/lib/design/themes";
import { ROUTING_POLICIES, type RoutingPolicy } from "@/lib/inference/router";

/**
 * Onboarding persistence. Everything here is device-local: the server profile has
 * no preferences-completion field, so these markers are the only durable signals.
 */
export const STEPS = ["profile", "preferences", "privacy", "device", "integrations", "complete"] as const;
export type Step = (typeof STEPS)[number];

const KEY = "aurelith.onboarding.step";
const DONE = "aurelith.onboarding.dismissed";
const SAVED = "aurelith.onboarding.completed";
const DRAFT = "aurelith.onboarding.draft";

export function readStep(): Step {
  if (typeof window === "undefined") return "profile";
  const raw = window.localStorage.getItem(KEY);
  return (STEPS as readonly string[]).includes(raw ?? "") ? (raw as Step) : "profile";
}

export function writeStep(step: Step): void {
  if (typeof window !== "undefined") window.localStorage.setItem(KEY, step);
}

export function isDismissed(): boolean {
  return typeof window !== "undefined" && window.localStorage.getItem(DONE) === "1";
}

export function dismiss(): void {
  if (typeof window !== "undefined") {
    window.localStorage.setItem(DONE, "1");
    window.localStorage.setItem(SAVED, "1");
  }
}

export function isCompletedLocally(): boolean {
  return typeof window !== "undefined" && window.localStorage.getItem(SAVED) === "1";
}

export function markCompleted(): void {
  if (typeof window !== "undefined") window.localStorage.setItem(SAVED, "1");
}

export interface Draft {
  displayName: string;
  locale: string;
  timeZone: string;
  theme: ThemeId;
  accent: AccentPreference;
  reducedMotion: MotionPreference;
  executionPolicy: RoutingPolicy;
  retentionAck: boolean;
  analyticsOptOut: boolean;
}

export const EMPTY_DRAFT: Draft = {
  displayName: "",
  locale: "en",
  timeZone: "UTC",
  theme: DEFAULT_THEME_ID,
  accent: DEFAULT_ACCENT,
  reducedMotion: "system",
  executionPolicy: "auto",
  retentionAck: false,
  analyticsOptOut: false,
};

export function isExecutionPolicy(value: unknown): value is RoutingPolicy {
  return typeof value === "string" && (ROUTING_POLICIES as readonly string[]).includes(value);
}

/**
 * Reads the locally saved draft, validating every enum against the real catalog so
 * a stale or hand-edited value falls back instead of reaching a theme lookup.
 */
export function readDraft(): Draft {
  if (typeof window === "undefined") return EMPTY_DRAFT;
  const raw = window.localStorage.getItem(DRAFT);
  if (raw === null) return EMPTY_DRAFT;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    // A corrupted draft must not block setup; the defaults below are the fallback.
    return EMPTY_DRAFT;
  }
  if (typeof parsed !== "object" || parsed === null) return EMPTY_DRAFT;
  const value = parsed as Record<string, unknown>;
  return {
    displayName: typeof value.displayName === "string" ? value.displayName : EMPTY_DRAFT.displayName,
    locale: typeof value.locale === "string" && value.locale.length > 0 ? value.locale : EMPTY_DRAFT.locale,
    timeZone: typeof value.timeZone === "string" && value.timeZone.length > 0 ? value.timeZone : EMPTY_DRAFT.timeZone,
    theme: isThemeId(value.theme) ? value.theme : EMPTY_DRAFT.theme,
    accent: isAccentPreference(value.accent) ? value.accent : EMPTY_DRAFT.accent,
    reducedMotion: isMotionPreference(value.reducedMotion) ? value.reducedMotion : EMPTY_DRAFT.reducedMotion,
    executionPolicy: isExecutionPolicy(value.executionPolicy) ? value.executionPolicy : EMPTY_DRAFT.executionPolicy,
    retentionAck: value.retentionAck === true,
    analyticsOptOut: value.analyticsOptOut === true,
  };
}

export function writeDraft(draft: Draft): void {
  if (typeof window !== "undefined") window.localStorage.setItem(DRAFT, JSON.stringify(draft));
}
