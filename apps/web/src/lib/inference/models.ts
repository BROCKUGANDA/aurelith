import { defaultCloudModel } from "@/lib/firebase/config";

export type ModelTier = "standard" | "premium";

export interface ModelDescriptor {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly provider: "google";
  readonly backend: "firebase-ai-logic";
  readonly tier: ModelTier;
  readonly contextWindowTokens: number;
  readonly capabilities: readonly ("text" | "vision" | "tools" | "structured-output")[];
}

const FLASH: ModelDescriptor = {
  id: "gemini-3.8-flash",
  label: "Gemini 3.8 Flash",
  description: "Low-latency default for interactive chat and agent steps.",
  provider: "google",
  backend: "firebase-ai-logic",
  tier: "standard",
  contextWindowTokens: 1_048_576,
  capabilities: ["text", "vision", "tools", "structured-output"],
};

const LITE: ModelDescriptor = {
  id: "gemini-3.5-flash-lite",
  label: "Gemini 3.5 Flash-Lite",
  description: "Cost-efficient model for high-volume tasks and fallback.",
  provider: "google",
  backend: "firebase-ai-logic",
  tier: "standard",
  contextWindowTokens: 1_048_576,
  capabilities: ["text", "vision", "tools", "structured-output"],
};

const BASE_MODELS: readonly ModelDescriptor[] = [FLASH, LITE];

/**
 * The configured default is added to the catalogue when it is not one of the
 * built-ins, so an operator can point at a newer model without a code change.
 */
const configuredModel: ModelDescriptor | null = BASE_MODELS.some(
  (model) => model.id === defaultCloudModel,
)
  ? null
  : {
      id: defaultCloudModel,
      label: defaultCloudModel,
      description: "Configured through NEXT_PUBLIC_FIREBASE_AI_MODEL.",
      provider: "google",
      backend: "firebase-ai-logic",
      tier: "standard",
      contextWindowTokens: 0,
      capabilities: ["text"],
    };

export const MODELS: readonly ModelDescriptor[] = [
  ...BASE_MODELS,
  ...(configuredModel === null ? [] : [configuredModel]),
];

export const MODEL_MAP: Readonly<Record<string, ModelDescriptor>> = Object.fromEntries(
  MODELS.map((model) => [model.id, model]),
);

export const DEFAULT_MODEL_ID: string = MODEL_MAP[defaultCloudModel]
  ? defaultCloudModel
  : FLASH.id;

export const MODEL_IDS: readonly string[] = MODELS.map((model) => model.id);
