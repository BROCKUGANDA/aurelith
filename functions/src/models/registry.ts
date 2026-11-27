/**
 * Model registry — what this deployment can actually route to.
 *
 * Source of truth for routing is `src/workflows/ai.ts`: `createModelProvider`
 * supports exactly one configured provider (`vertex`) and one default model id
 * (`AURELITH_MODEL_ID`, default `gemini-3.8-flash`). A profile is
 * `available: true` only when that path can reach it; everything else is listed
 * with the reason it cannot be used, so clients render a truthful catalogue
 * instead of an empty or invented one.
 *
 * This module is data + invariants only (no network, no SDK import).
 */

export const MODEL_PROVIDER_IDS = ["firebase-ai-logic", "vertex", "on-device"] as const;
export type ModelProviderId = (typeof MODEL_PROVIDER_IDS)[number];

export const MODEL_MODALITIES = ["text", "image", "audio", "video"] as const;
export type ModelModality = (typeof MODEL_MODALITIES)[number];

export type ModelExecutionEnvironment = "cloud" | "on-device";
export type ModelCostClass = "low" | "standard" | "premium";

export interface ModelProfile {
  readonly id: string;
  readonly provider: ModelProviderId;
  readonly modalities: readonly ModelModality[];
  /** `null` when the vendor does not publish a single number for the runtime. */
  readonly contextLimitTokens: number | null;
  readonly capabilities: readonly string[];
  readonly executionEnvironment: ModelExecutionEnvironment;
  readonly costClass: ModelCostClass;
  readonly deprecated: boolean;
  readonly available: boolean;
  readonly unavailableReason?: string;
}

/** Providers `createModelProvider` can actually construct today. */
export const ROUTABLE_MODEL_PROVIDERS: readonly ModelProviderId[] = ["vertex"];

/** Modalities each provider can carry at all (independent of current routing). */
export const PROVIDER_MODALITIES: Readonly<Record<ModelProviderId, readonly ModelModality[]>> = {
  vertex: ["text", "image", "audio", "video"],
  "firebase-ai-logic": ["text", "image"],
  "on-device": ["text"],
};

export const MODEL_PROFILES: readonly ModelProfile[] = [
  {
    id: "gemini-3.8-flash",
    provider: "vertex",
    modalities: ["text", "image"],
    contextLimitTokens: 1_048_576,
    capabilities: ["text_generation", "structured_output", "multimodal_input", "long_context"],
    executionEnvironment: "cloud",
    costClass: "standard",
    deprecated: false,
    available: true,
  },
  {
    id: "gemini-1.5-flash",
    provider: "vertex",
    modalities: ["text", "image"],
    contextLimitTokens: 1_048_576,
    capabilities: ["text_generation", "structured_output", "multimodal_input", "long_context"],
    executionEnvironment: "cloud",
    costClass: "low",
    deprecated: true,
    available: false,
    unavailableReason: "model_retired",
  },
  {
    id: "gemini-3.5-flash-lite",
    provider: "firebase-ai-logic",
    modalities: ["text", "image"],
    contextLimitTokens: 1_048_576,
    capabilities: ["text_generation", "structured_output"],
    executionEnvironment: "cloud",
    costClass: "low",
    deprecated: false,
    available: false,
    unavailableReason: "provider_not_wired",
  },
  {
    id: "gemini-nano",
    provider: "on-device",
    modalities: ["text"],
    contextLimitTokens: null,
    capabilities: ["text_generation"],
    executionEnvironment: "on-device",
    costClass: "low",
    deprecated: false,
    available: false,
    unavailableReason: "on_device_runtime_not_shipped",
  },
];

export interface ModelProfilesSnapshot {
  readonly profiles: readonly ModelProfile[];
  readonly fetchedAtMs: number;
}

/** Stable order: provider, then id. Pure, so callables and tests agree. */
export function modelProfilesSnapshot(nowMs: number): ModelProfilesSnapshot {
  const profiles = [...MODEL_PROFILES].sort((left, right) => {
    if (left.provider !== right.provider) return left.provider.localeCompare(right.provider);
    return left.id.localeCompare(right.id);
  });
  return { profiles, fetchedAtMs: nowMs };
}
