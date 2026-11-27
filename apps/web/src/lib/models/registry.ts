import { z } from "zod";

/**
 * Model registry as returned by `listModelProfiles`
 * (`functions/src/models/registry.ts`). The registry is a static snapshot: it
 * reports declared attributes and never probes a provider, so nothing here may
 * be presented as a measured benchmark or a live latency figure.
 */
export const MODEL_PROVIDER_IDS = ["firebase-ai-logic", "vertex", "on-device"] as const;
export type ModelProviderId = (typeof MODEL_PROVIDER_IDS)[number];

export const MODEL_MODALITIES = ["text", "image", "audio", "video"] as const;
export type ModelModality = (typeof MODEL_MODALITIES)[number];

export const MODEL_EXECUTION_ENVIRONMENTS = ["cloud", "on-device"] as const;
export type ModelExecutionEnvironment = (typeof MODEL_EXECUTION_ENVIRONMENTS)[number];

export const MODEL_COST_CLASSES = ["low", "standard", "premium"] as const;
export type ModelCostClass = (typeof MODEL_COST_CLASSES)[number];

export const modelProfileSchema = z
  .object({
    id: z.string().min(1),
    provider: z.enum(MODEL_PROVIDER_IDS),
    modalities: z.array(z.enum(MODEL_MODALITIES)),
    contextLimitTokens: z.number().int().positive().nullable(),
    capabilities: z.array(z.string()),
    executionEnvironment: z.enum(MODEL_EXECUTION_ENVIRONMENTS),
    costClass: z.enum(MODEL_COST_CLASSES),
    deprecated: z.boolean(),
    available: z.boolean(),
    unavailableReason: z.string().min(1).optional(),
  })
  .passthrough();

export type ModelProfile = z.infer<typeof modelProfileSchema>;

export const modelProfilesSnapshotSchema = z
  .object({
    profiles: z.array(modelProfileSchema),
    fetchedAtMs: z.number().int().nonnegative(),
  })
  .passthrough();

export type ModelProfilesSnapshot = z.infer<typeof modelProfilesSnapshotSchema>;

export interface ProviderGroup {
  readonly provider: ModelProviderId;
  readonly profiles: readonly ModelProfile[];
}

/** Provider order follows the registry's enum; ids sort ascending inside a group. */
export function groupProfilesByProvider(profiles: readonly ModelProfile[]): readonly ProviderGroup[] {
  const groups = new Map<ModelProviderId, ModelProfile[]>();
  for (const provider of MODEL_PROVIDER_IDS) groups.set(provider, []);
  for (const profile of profiles) {
    groups.get(profile.provider)?.push(profile);
  }
  return MODEL_PROVIDER_IDS.map((provider) => ({
    provider,
    profiles: [...(groups.get(provider) ?? [])].sort((left, right) => left.id.localeCompare(right.id)),
  })).filter((group) => group.profiles.length > 0);
}

export const NOT_DECLARED = "not declared";

export interface ComparisonRow {
  readonly label: string;
  /** model id → declared value, or `not declared` when the field is absent. */
  readonly values: Readonly<Record<string, string>>;
}

function declaredList(values: readonly string[]): string {
  return values.length === 0 ? NOT_DECLARED : values.join(", ");
}

/**
 * Side-by-side projection of declared attributes only. There is deliberately no
 * throughput, latency, price or benchmark row: the registry declares none.
 */
export function comparisonRows(models: readonly ModelProfile[]): readonly ComparisonRow[] {
  const row = (label: string, pick: (model: ModelProfile) => string): ComparisonRow => ({
    label,
    values: Object.fromEntries(models.map((model) => [model.id, pick(model)])),
  });

  return [
    row("Provider", (model) => model.provider),
    row("Modalities", (model) => declaredList(model.modalities)),
    row("Context limit", (model) =>
      model.contextLimitTokens === null
        ? NOT_DECLARED
        : `${new Intl.NumberFormat("en-US").format(model.contextLimitTokens)} tokens`,
    ),
    row("Capabilities", (model) => declaredList(model.capabilities)),
    row("Execution environment", (model) => model.executionEnvironment),
    row("Cost class", (model) => model.costClass),
    row("Deprecated", (model) => (model.deprecated ? "yes" : "no")),
    row("Available here", (model) => (model.available ? "yes" : "no")),
    row("Unavailable reason", (model) => model.unavailableReason ?? "—"),
  ];
}

export function compareSelectionError(selected: readonly ModelProfile[]): string | null {
  if (selected.length < 2) return "Select at least two models.";
  if (selected.length > 4) return "Select at most four models.";
  return null;
}
