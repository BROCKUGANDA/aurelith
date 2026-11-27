/**
 * Model registry invariants + the `listModelProfiles` snapshot contract.
 *
 * The registry must never advertise a model the code cannot route to, and an
 * unavailable entry must explain itself.
 */

import { describe, expect, it } from "vitest";
import {
  MODEL_PROFILES,
  PROVIDER_MODALITIES,
  ROUTABLE_MODEL_PROVIDERS,
  modelProfilesSnapshot,
  type ModelProviderId,
} from "../../src/models/registry";
import { listModelProfiles } from "../../src/models/callables";

describe("model registry", () => {
  it("has unique ids", () => {
    const ids = MODEL_PROFILES.map((profile) => profile.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("marks only routable providers/models as available", () => {
    const available = MODEL_PROFILES.filter((profile) => profile.available);
    expect(available.length).toBeGreaterThan(0);
    for (const profile of available) {
      expect(ROUTABLE_MODEL_PROVIDERS).toContain(profile.provider);
    }
    for (const provider of ROUTABLE_MODEL_PROVIDERS) {
      expect(
        MODEL_PROFILES.some((profile) => profile.provider === provider && profile.available),
        `no available profile for routable provider ${provider}`,
      ).toBe(true);
    }
  });

  it("never claims a modality its provider lacks", () => {
    for (const profile of MODEL_PROFILES) {
      for (const modality of profile.modalities) {
        expect(PROVIDER_MODALITIES[profile.provider]).toContain(modality);
      }
    }
  });

  it("explains every unavailable entry and keeps available entries clean", () => {
    for (const profile of MODEL_PROFILES) {
      if (profile.available) {
        expect(profile.unavailableReason).toBeUndefined();
      } else {
        expect(typeof profile.unavailableReason).toBe("string");
        expect((profile.unavailableReason ?? "").length).toBeGreaterThan(0);
      }
    }
    expect(MODEL_PROFILES.some((profile) => !profile.available)).toBe(true);
  });

  it("keeps deprecated models out of the available set", () => {
    for (const profile of MODEL_PROFILES.filter((entry) => entry.deprecated)) {
      expect(profile.available).toBe(false);
    }
  });

  it("pins the documented provider ids and modalities", () => {
    const providers: ModelProviderId[] = ["firebase-ai-logic", "vertex", "on-device"];
    for (const provider of providers) {
      expect(PROVIDER_MODALITIES[provider].length).toBeGreaterThan(0);
    }
    expect(ROUTABLE_MODEL_PROVIDERS).toEqual(["vertex"]);
  });
});

describe("listModelProfiles snapshot", () => {
  it("returns a stable provider-then-id order and the request timestamp", () => {
    const snapshot = modelProfilesSnapshot(1_800_000_000_000);
    expect(snapshot.fetchedAtMs).toBe(1_800_000_000_000);
    const order = snapshot.profiles.map((profile) => `${profile.provider}/${profile.id}`);
    expect(order).toEqual([...order].sort((left, right) => left.localeCompare(right)));
    expect(snapshot.profiles.length).toBe(MODEL_PROFILES.length);
    // A fresh copy: mutating the snapshot cannot reorder the module constant.
    expect(snapshot.profiles).not.toBe(MODEL_PROFILES);
  });

  it("exports a callable", () => {
    expect(typeof listModelProfiles).toBe("function");
  });
});
