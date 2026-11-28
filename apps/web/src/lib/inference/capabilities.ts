/**
 * Device capability probe.
 *
 * Everything here answers "what can this browser actually do right now?" — not
 * "what might it do". The result is cached per tab (sessionStorage, versioned) so
 * the router does not re-probe on every keystroke, and it is invalidated when the
 * version key changes or the caller forces a re-probe.
 */

import { z } from "zod";
import type {
  LegacyAiLanguageModel,
  OnDeviceLanguageModelFactory,
} from "./on-device-types";

export const CAPABILITY_VERSION = 2;
export const CAPABILITY_CACHE_KEY = `aurelith.capabilities.v${CAPABILITY_VERSION}`;
/** A probe older than this is stale: the Prompt API may have become available. */
export const CAPABILITY_TTL_MS = 15 * 60 * 1000;
/** Prompt tokens the on-device model is allowed to receive from this app. */
export const LOCAL_CONTEXT_BUDGET_TOKENS = 3_500;
/** Cloud budget used by the auto policy; below the model's real 1M window. */
export const CLOUD_CONTEXT_BUDGET_TOKENS = 120_000;

export type OnDeviceApi = "language-model" | "window-ai" | "none";
export type OnDeviceAvailability =
  | "available"
  | "downloadable"
  | "downloading"
  | "unavailable"
  | "unknown";

export interface OnDeviceCapability {
  readonly api: OnDeviceApi;
  readonly availability: OnDeviceAvailability;
  readonly reason: string;
}

export interface CapabilityProfile {
  readonly version: number;
  readonly probedAt: string;
  readonly webgpu: boolean;
  readonly wasm: boolean;
  readonly onDevice: OnDeviceCapability;
  readonly memoryGB: number | null;
  readonly cores: number | null;
  readonly browser: string;
  readonly platform: string;
}

interface NavigatorLike {
  readonly userAgent?: string;
  readonly platform?: string;
  readonly hardwareConcurrency?: number;
  readonly deviceMemory?: number;
  readonly gpu?: unknown;
  readonly userAgentData?: { readonly platform?: string };
}

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** The slice of `globalThis` the probe reads; structurally testable. */
export interface GlobalLike {
  readonly WebAssembly?: { readonly instantiate?: unknown };
  readonly LanguageModel?: OnDeviceLanguageModelFactory;
  readonly ai?: { readonly languageModel?: LegacyAiLanguageModel };
}

export interface ProbeScope {
  readonly global: GlobalLike;
  readonly navigator: NavigatorLike | undefined;
  readonly storage: StorageLike | null;
  readonly now: () => Date;
}

function defaultScope(): ProbeScope {
  return {
    global: globalThis as GlobalLike,
    navigator: typeof navigator === "undefined" ? undefined : navigator,
    storage: typeof sessionStorage === "undefined" ? null : sessionStorage,
    now: () => new Date(),
  };
}

function detectBrowser(userAgent: string): string {
  if (/Edg\//.test(userAgent)) return "Edge";
  if (/OPR\//.test(userAgent)) return "Opera";
  if (/Firefox\//.test(userAgent)) return "Firefox";
  if (/Chrome\//.test(userAgent)) return "Chrome";
  if (/Safari\//.test(userAgent)) return "Safari";
  return "Unknown";
}

function detectPlatform(scope: ProbeScope): string {
  const uaDataPlatform = scope.navigator?.userAgentData?.platform;
  if (typeof uaDataPlatform === "string" && uaDataPlatform.length > 0) return uaDataPlatform;
  const platform = scope.navigator?.platform;
  return typeof platform === "string" && platform.length > 0 ? platform : "unknown";
}

function factoryFrom(scope: ProbeScope): OnDeviceLanguageModelFactoryLike | null {
  const direct = scope.global.LanguageModel;
  if (direct !== undefined && typeof direct.availability === "function") {
    return direct;
  }
  const legacy = scope.global.ai?.languageModel;
  if (legacy !== undefined && typeof legacy.capabilities === "function") {
    return {
      legacy: true,
      capabilities: legacy.capabilities.bind(legacy),
    };
  }
  return null;
}

type LegacyAvailability = "readily" | "after-download" | "no";

interface OnDeviceLanguageModelFactoryLike {
  readonly legacy?: boolean;
  availability?(options?: unknown): Promise<OnDeviceAvailability>;
  capabilities?(): Promise<{ readonly available: LegacyAvailability }>;
}

async function probeOnDevice(scope: ProbeScope): Promise<OnDeviceCapability> {
  const factory = factoryFrom(scope);

  if (factory === null) {
    return {
      api: "none",
      availability: "unavailable",
      reason:
        "This browser exposes no built-in language model API. Chrome 138+ with the Prompt API enabled is required.",
    };
  }

  if (factory.legacy === true && factory.capabilities !== undefined) {
    try {
      const caps = await factory.capabilities();
      const availability: OnDeviceAvailability =
        caps.available === "readily"
          ? "available"
          : caps.available === "after-download"
            ? "downloadable"
            : "unavailable";
      return {
        api: "window-ai",
        availability,
        reason:
          availability === "available"
            ? "Legacy window.ai.languageModel reports the model is ready."
            : availability === "downloadable"
              ? "Legacy window.ai.languageModel reports the model must be downloaded first."
              : "Legacy window.ai.languageModel reports no model available.",
      };
    } catch (error) {
      return {
        api: "window-ai",
        availability: "unknown",
        reason: `Legacy capability probe failed: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
  }

  if (factory.availability === undefined) {
    return {
      api: "language-model",
      availability: "unknown",
      reason: "LanguageModel exists but exposes no availability() function.",
    };
  }

  try {
    const availability = await factory.availability({
      expectedInputs: [{ type: "text" }],
    });
    return {
      api: "language-model",
      availability,
      reason:
        availability === "available"
          ? "The on-device model is loaded and ready."
          : availability === "downloadable"
            ? "The on-device model is supported but not downloaded yet."
            : availability === "downloading"
              ? "The on-device model is downloading."
              : "The on-device model is not available on this device.",
    };
  } catch (error) {
    return {
      api: "language-model",
      availability: "unknown",
      reason: `availability() failed: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

/** Pure probe; inject a scope in tests to avoid depending on the host browser. */
export async function probeCapabilities(scope: ProbeScope = defaultScope()): Promise<CapabilityProfile> {
  const userAgent = scope.navigator?.userAgent ?? "";
  const onDevice = await probeOnDevice(scope);
  const cores = scope.navigator?.hardwareConcurrency;
  const memory = scope.navigator?.deviceMemory;

  return {
    version: CAPABILITY_VERSION,
    probedAt: scope.now().toISOString(),
    webgpu: scope.navigator?.gpu !== undefined && scope.navigator.gpu !== null,
    wasm: typeof scope.global.WebAssembly?.instantiate === "function",
    onDevice,
    memoryGB: typeof memory === "number" && Number.isFinite(memory) ? memory : null,
    cores: typeof cores === "number" && Number.isFinite(cores) ? cores : null,
    browser: detectBrowser(userAgent),
    platform: detectPlatform(scope),
  };
}

const capabilityProfileSchema = z.object({
  version: z.literal(CAPABILITY_VERSION),
  probedAt: z.string().min(1),
  webgpu: z.boolean(),
  wasm: z.boolean(),
  onDevice: z.object({
    api: z.enum(["language-model", "window-ai", "none"]),
    availability: z.enum(["available", "downloadable", "downloading", "unavailable", "unknown"]),
    reason: z.string(),
  }),
  memoryGB: z.number().nullable(),
  cores: z.number().nullable(),
  browser: z.string(),
  platform: z.string(),
});

export function readCachedCapabilities(scope: ProbeScope = defaultScope()): CapabilityProfile | null {
  if (scope.storage === null) return null;
  try {
    const raw = scope.storage.getItem(CAPABILITY_CACHE_KEY);
    if (raw === null) return null;
    const parsed = capabilityProfileSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function writeCachedCapabilities(
  profile: CapabilityProfile,
  scope: ProbeScope = defaultScope(),
): void {
  if (scope.storage === null) return;
  try {
    scope.storage.setItem(CAPABILITY_CACHE_KEY, JSON.stringify(profile));
  } catch {
    // Quota or privacy mode: the probe result stays in memory for this call only.
  }
}

/**
 * Registry the UI reads. `get()` is cached per tab; `refresh()` re-probes and
 * rewrites the cache (used by the diagnostics panel and after a model install).
 */
export class CapabilityRegistry {
  private readonly scope: ProbeScope;
  private current: CapabilityProfile | null;
  private inFlight: Promise<CapabilityProfile> | null = null;

  constructor(scope: ProbeScope = defaultScope()) {
    this.scope = scope;
    this.current = readCachedCapabilities(scope);
  }

  get(): CapabilityProfile | null {
    return this.current;
  }

  async load(): Promise<CapabilityProfile> {
    if (this.current !== null) {
      const age = Date.now() - Date.parse(this.current.probedAt);
      if (Number.isFinite(age) && age <= CAPABILITY_TTL_MS) return this.current;
      this.current = null;
    }
    if (this.inFlight !== null) return this.inFlight;

    this.inFlight = probeCapabilities(this.scope).then((profile) => {
      this.current = profile;
      writeCachedCapabilities(profile, this.scope);
      this.inFlight = null;
      return profile;
    });

    return this.inFlight;
  }

  async refresh(): Promise<CapabilityProfile> {
    this.current = null;
    // Drop an in-flight probe too: otherwise it resolves after the refresh and
    // writes the stale profile back into the cache it just cleared.
    this.inFlight = null;
    if (this.scope.storage !== null) {
      try {
        this.scope.storage.removeItem(CAPABILITY_CACHE_KEY);
      } catch {
        // ignore: cache removal is best-effort
      }
    }
    return this.load();
  }

  /** Test seam. */
  set(profile: CapabilityProfile | null): void {
    this.current = profile;
  }
}

export const capabilityRegistry = new CapabilityRegistry();
