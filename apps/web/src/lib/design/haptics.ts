export const HAPTIC_STORAGE_KEY = "aurelith.haptics.v1";

export const HAPTIC_PATTERNS = {
  selection: 8,
  success: [12, 40, 18] as number[],
  warning: [18, 60, 18] as number[],
  error: [24, 50, 24, 50, 24] as number[],
} as const;

export type HapticIntent = keyof typeof HAPTIC_PATTERNS;

export interface HapticEnvironment {
  readonly navigator?: { readonly vibrate?: (pattern: number | number[]) => boolean };
  readonly matchMedia?: (query: string) => { readonly matches: boolean };
  readonly getItem?: (key: string) => string | null;
  readonly document?: {
    readonly documentElement?: { readonly getAttribute?: (name: string) => string | null };
  };
}

function browserEnvironment(): HapticEnvironment {
  if (typeof window === "undefined") return {};
  return {
    navigator: window.navigator,
    matchMedia: (query) => window.matchMedia(query),
    getItem: (key) => window.localStorage.getItem(key),
    document: window.document,
  };
}

export function setHapticsPreference(
  enabled: boolean,
  storage?: { readonly setItem: (key: string, value: string) => void },
): void {
  if (typeof window === "undefined") return;
  (storage ?? window.localStorage).setItem(HAPTIC_STORAGE_KEY, String(enabled));
}

/** Capability, explicit preference and OS reduced-motion all gate vibration. */
export function triggerHaptic(
  intent: HapticIntent,
  environment: HapticEnvironment = browserEnvironment(),
): boolean {
  try {
    const preference = environment.getItem?.(HAPTIC_STORAGE_KEY);
    if (preference === "false") return false;
    if (environment.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return false;
    if (environment.document?.documentElement?.getAttribute?.("data-motion") === "reduced")
      return false;
    return environment.navigator?.vibrate?.(HAPTIC_PATTERNS[intent]) ?? false;
  } catch {
    return false;
  }
}
