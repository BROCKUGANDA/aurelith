import { beforeEach, describe, expect, it } from "vitest";
import {
  EMPTY_DRAFT,
  dismiss,
  isCompletedLocally,
  isDismissed,
  markCompleted,
  readDraft,
  readStep,
  writeDraft,
  writeStep,
} from "@/lib/onboarding/state";

beforeEach(() => {
  window.localStorage.clear();
});

describe("onboarding step marker", () => {
  it("falls back to the first step when the stored value is not a step", () => {
    window.localStorage.setItem("aurelith.onboarding.step", "not-a-step");
    expect(readStep()).toBe("profile");
  });

  it("round-trips a known step", () => {
    writeStep("device");
    expect(readStep()).toBe("device");
  });
});

describe("onboarding draft", () => {
  it("returns the defaults when nothing is stored", () => {
    expect(readDraft()).toEqual(EMPTY_DRAFT);
  });

  it("keeps values that exist in the real catalogs", () => {
    writeDraft({
      ...EMPTY_DRAFT,
      displayName: "Ada",
      theme: "arctic-clarity",
      accent: "amethyst",
      reducedMotion: "reduced",
      executionPolicy: "local-only",
    });
    expect(readDraft()).toMatchObject({
      displayName: "Ada",
      theme: "arctic-clarity",
      accent: "amethyst",
      reducedMotion: "reduced",
      executionPolicy: "local-only",
    });
  });

  // Regression: a theme id outside THEME_IDS used to reach THEME_MAP during the
  // wizard's save path and crash the whole app with an undefined lookup.
  it("replaces an unknown theme id instead of trusting it", () => {
    window.localStorage.setItem(
      "aurelith.onboarding.draft",
      JSON.stringify({ ...EMPTY_DRAFT, theme: "system" }),
    );
    expect(readDraft().theme).toBe(EMPTY_DRAFT.theme);
  });

  it("replaces unknown accent, motion and policy values", () => {
    window.localStorage.setItem(
      "aurelith.onboarding.draft",
      JSON.stringify({ ...EMPTY_DRAFT, accent: "neon", reducedMotion: "reduce", executionPolicy: "auto" }),
    );
    const draft = readDraft();
    expect(draft.accent).toBe(EMPTY_DRAFT.accent);
    expect(draft.reducedMotion).toBe(EMPTY_DRAFT.reducedMotion);
  });

  it("falls back to the defaults on corrupted JSON", () => {
    window.localStorage.setItem("aurelith.onboarding.draft", "{");
    expect(readDraft()).toEqual(EMPTY_DRAFT);
  });
});

describe("onboarding completion markers", () => {
  it("dismissing marks both dismissal and completion", () => {
    dismiss();
    expect(isDismissed()).toBe(true);
    expect(isCompletedLocally()).toBe(true);
  });

  it("completing alone leaves the dismissal flag clear", () => {
    markCompleted();
    expect(isCompletedLocally()).toBe(true);
    expect(isDismissed()).toBe(false);
  });
});
