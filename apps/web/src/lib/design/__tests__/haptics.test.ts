import { describe, expect, it, vi } from "vitest";
import {
  HAPTIC_PATTERNS,
  HAPTIC_STORAGE_KEY,
  setHapticsPreference,
  triggerHaptic,
  type HapticEnvironment,
} from "../haptics";

function environment({
  vibrate,
  reducedMotion,
  enabled,
}: {
  vibrate?: (pattern: number | number[]) => boolean;
  reducedMotion: boolean;
  enabled: string | null;
}): HapticEnvironment {
  return {
    navigator: vibrate ? { vibrate } : {},
    matchMedia: (query: string) => ({ matches: query.includes("reduced-motion") && reducedMotion }),
    getItem: () => enabled,
  };
}

describe("haptics", () => {
  it("persists the explicit preference at the versioned key", () => {
    const setItem = vi.fn();
    setHapticsPreference(false, { setItem });
    expect(setItem).toHaveBeenCalledWith(HAPTIC_STORAGE_KEY, "false");
  });

  it("uses a supported device and the user preference", () => {
    const vibrate = vi.fn(() => true);
    triggerHaptic("success", environment({ vibrate, reducedMotion: false, enabled: "true" }));
    expect(vibrate).toHaveBeenCalledWith(HAPTIC_PATTERNS.success);
  });

  it("does not vibrate when the device has no capability", () => {
    triggerHaptic("success", environment({ reducedMotion: false, enabled: "true" }));
  });

  it("respects both a stored opt-out and reduced motion", () => {
    const vibrate = vi.fn(() => true);
    triggerHaptic("success", environment({ vibrate, reducedMotion: false, enabled: "false" }));
    triggerHaptic("success", environment({ vibrate, reducedMotion: true, enabled: "true" }));
    expect(vibrate).not.toHaveBeenCalled();
  });

  it("never throws when the browser rejects vibration", () => {
    expect(() =>
      triggerHaptic(
        "success",
        environment({
          vibrate: () => {
            throw new Error("blocked");
          },
          reducedMotion: false,
          enabled: "true",
        }),
      ),
    ).not.toThrow();
  });
});
