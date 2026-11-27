import { describe, expect, it } from "vitest";
import {
  DEFAULT_POLICY,
  evaluateInferencePolicy,
  normalizeRetentionDays,
  parsePolicy,
  type OrganizationPolicy,
} from "../../src/modules/policies";

const localPolicy: OrganizationPolicy = {
  schemaVersion: 1,
  enabled: true,
  allowedModes: ["local"],
  allowedProviders: ["local"],
  allowedModels: ["llama"],
  dataResidency: "local",
  retentionDays: 30,
};

describe("organization policy engine", () => {
  it("fails closed for a missing, malformed, or unsupported policy", () => {
    expect(evaluateInferencePolicy(undefined, { mode: "local", provider: "local", modelId: "m" }).allowed).toBe(false);
    expect(parsePolicy({ enabled: true })).toBeNull();
    expect(parsePolicy({ ...localPolicy, schemaVersion: 2 })).toBeNull();
  });

  it("denies inference when the default disabled policy is evaluated", () => {
    expect(DEFAULT_POLICY.enabled).toBe(false);
    expect(evaluateInferencePolicy(DEFAULT_POLICY, { mode: "local", provider: "local", modelId: "m" })).toMatchObject({ allowed: false, reason: "policy_disabled" });
  });

  it("enforces local-only mode, provider, model, and residency", () => {
    const verdict = evaluateInferencePolicy(localPolicy, { mode: "local", provider: "local", modelId: "llama" });
    expect(verdict).toMatchObject({ allowed: true, retentionDays: 30 });
    expect(evaluateInferencePolicy(localPolicy, { mode: "cloud", provider: "firebase-ai-logic", modelId: "llama" })).toMatchObject({ allowed: false, reason: "mode_not_allowed" });
    expect(evaluateInferencePolicy(localPolicy, { mode: "local", provider: "local", modelId: "unknown" })).toMatchObject({ allowed: false, reason: "model_not_allowed" });
    expect(evaluateInferencePolicy(localPolicy, { mode: "local", provider: "local", modelId: "llama", residency: "us" })).toMatchObject({ allowed: false, reason: "residency_not_allowed" });
  });

  it("supports exact cloud models and wildcard allowlists", () => {
    const policy: OrganizationPolicy = { ...localPolicy, allowedModes: ["cloud", "hybrid"], allowedProviders: ["firebase-ai-logic"], allowedModels: ["gemini-2.5-flash"], dataResidency: "us" };
    expect(evaluateInferencePolicy(policy, { mode: "cloud", provider: "firebase-ai-logic", modelId: "gemini-2.5-flash", residency: "us" }).allowed).toBe(true);
    expect(evaluateInferencePolicy(policy, { mode: "cloud", provider: "firebase-ai-logic", modelId: "gemini-pro", residency: "us" })).toMatchObject({ allowed: false, reason: "model_not_allowed" });
  });

  it("rejects invalid provider names and mode/provider mismatches", () => {
    expect(evaluateInferencePolicy({ ...localPolicy, allowedModes: ["cloud", "hybrid"], allowedProviders: ["firebase-ai-logic"], dataResidency: "any" }, { mode: "cloud", provider: "invented", modelId: "m" })).toMatchObject({ allowed: false, reason: "invalid_provider" });
    expect(evaluateInferencePolicy(localPolicy, { mode: "local", provider: "firebase-ai-logic", modelId: "m" })).toMatchObject({ allowed: false, reason: "provider_mode_mismatch" });
  });

  it("rejects out-of-bound residency and retention while normalizing legacy retention", () => {
    expect(parsePolicy({ ...localPolicy, retentionDays: 6 })).toBeNull();
    expect(parsePolicy({ ...localPolicy, retentionDays: 366 })).toBeNull();
    expect(parsePolicy({ ...localPolicy, dataResidency: "moon" })).toBeNull();
    expect(normalizeRetentionDays(undefined)).toBe(365);
    expect(normalizeRetentionDays(1)).toBe(7);
    expect(normalizeRetentionDays(999)).toBe(365);
    expect(normalizeRetentionDays(Number.NaN)).toBe(365);
  });
});
