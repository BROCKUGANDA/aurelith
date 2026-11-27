/**
 * Types for the browser's built-in Prompt API (Chrome on-device model).
 *
 * Chrome 138+ exposes `globalThis.LanguageModel`; the earlier origin-trial shape
 * lived at `window.ai.languageModel`. Only the members the adapter calls are
 * declared, so a shape change fails a runtime guard instead of type-checking
 * silently.
 */

export type OnDeviceAvailabilityState =
  | "available"
  | "downloadable"
  | "downloading"
  | "unavailable";

export interface OnDevicePromptOptions {
  readonly signal?: AbortSignal;
}

export interface OnDeviceLanguageModelSession {
  prompt(input: string, options?: OnDevicePromptOptions): Promise<string>;
  promptStreaming(input: string, options?: OnDevicePromptOptions): ReadableStream<string>;
  destroy?(): void;
}

export interface OnDeviceLanguageModelCreateOptions {
  readonly signal?: AbortSignal;
  readonly temperature?: number;
  readonly topK?: number;
  readonly initialPrompts?: readonly {
    readonly role: "system" | "user" | "assistant";
    readonly content: string;
  }[];
  readonly monitor?: (monitor: EventTarget) => void;
}

export interface OnDeviceLanguageModelFactory {
  availability(options?: {
    readonly expectedInputs?: readonly { readonly type: string }[];
  }): Promise<OnDeviceAvailabilityState>;
  create(options?: OnDeviceLanguageModelCreateOptions): Promise<OnDeviceLanguageModelSession>;
}

/** Legacy `window.ai.languageModel` (origin trial) shape. */
export interface LegacyAiLanguageModel {
  capabilities(): Promise<{ readonly available: "readily" | "after-download" | "no" }>;
  create(options?: OnDeviceLanguageModelCreateOptions): Promise<OnDeviceLanguageModelSession>;
}
