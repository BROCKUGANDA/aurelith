import type {
  LegacyAiLanguageModel,
  OnDeviceLanguageModelFactory,
} from "@/lib/inference/on-device-types";

declare global {
  var LanguageModel: OnDeviceLanguageModelFactory | undefined;
  var ai: { languageModel?: LegacyAiLanguageModel } | undefined;

  interface Window {
    LanguageModel?: OnDeviceLanguageModelFactory;
    ai?: { languageModel?: LegacyAiLanguageModel };
  }
}

export {};
