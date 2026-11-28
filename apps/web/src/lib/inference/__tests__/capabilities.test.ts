import { describe, expect, it } from "vitest";
import {
  CAPABILITY_CACHE_KEY,
  CAPABILITY_TTL_MS,
  CAPABILITY_VERSION,
  CapabilityRegistry,
  probeCapabilities,
  readCachedCapabilities,
  writeCachedCapabilities,
  type CapabilityProfile,
  type GlobalLike,
  type ProbeScope,
} from "@/lib/inference/capabilities";

function memoryStorage(): StorageLike & { readonly raw: Map<string, string> } {
  const raw = new Map<string, string>();
  return {
    raw,
    getItem: (key) => raw.get(key) ?? null,
    setItem: (key, value) => {
      raw.set(key, value);
    },
    removeItem: (key) => {
      raw.delete(key);
    },
  };
}

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function scope(overrides: {
  global?: GlobalLike;
  navigator?: ProbeScope["navigator"];
  storage?: ProbeScope["storage"];
}): ProbeScope {
  return {
    global: overrides.global ?? {},
    navigator: overrides.navigator ?? undefined,
    storage: overrides.storage ?? null,
    now: () => new Date("2026-11-26T10:00:00.000Z"),
  };
}

const baseNavigator = {
  userAgent: "Mozilla/5.0 Chrome/140.0.0.0 Safari/537.36",
  platform: "Win32",
  hardwareConcurrency: 12,
  deviceMemory: 16,
  gpu: {},
};

describe("capability probe", () => {
  it("reports a ready on-device model when LanguageModel.availability() agrees", async () => {
    const profile = await probeCapabilities(
      scope({
        global: {
          LanguageModel: {
            availability: async () => "available",
            create: async () => {
              throw new Error("not used in probe");
            },
          },
          WebAssembly: { instantiate: () => undefined },
        },
        navigator: baseNavigator,
      }),
    );

    expect(profile.version).toBe(CAPABILITY_VERSION);
    expect(profile.webgpu).toBe(true);
    expect(profile.wasm).toBe(true);
    expect(profile.onDevice.api).toBe("language-model");
    expect(profile.onDevice.availability).toBe("available");
    expect(profile.memoryGB).toBe(16);
    expect(profile.cores).toBe(12);
    expect(profile.browser).toBe("Chrome");
    expect(profile.platform).toBe("Win32");
  });

  it("distinguishes downloadable from available", async () => {
    const profile = await probeCapabilities(
      scope({
        global: {
          LanguageModel: {
            availability: async () => "downloadable",
            create: async () => {
              throw new Error("not used in probe");
            },
          },
        },
      }),
    );

    expect(profile.onDevice.availability).toBe("downloadable");
    expect(profile.onDevice.reason).toContain("not downloaded");
  });

  it("reports no model API when the browser exposes none", async () => {
    const profile = await probeCapabilities(scope({ navigator: baseNavigator }));

    expect(profile.onDevice.api).toBe("none");
    expect(profile.onDevice.availability).toBe("unavailable");
    expect(profile.onDevice.reason).toContain("no built-in language model API");
    expect(profile.webgpu).toBe(true);
  });

  it("maps the legacy window.ai shape onto the same availability model", async () => {
    const profile = await probeCapabilities(
      scope({
        global: {
          ai: {
            languageModel: {
              capabilities: async () => ({ available: "readily" }),
              create: async () => {
                throw new Error("not used in probe");
              },
            },
          },
        },
      }),
    );

    expect(profile.onDevice.api).toBe("window-ai");
    expect(profile.onDevice.availability).toBe("available");
  });

  it("degrades to unknown when availability() throws", async () => {
    const profile = await probeCapabilities(
      scope({
        global: {
          LanguageModel: {
            availability: async () => {
              throw new Error("probe exploded");
            },
            create: async () => {
              throw new Error("not used");
            },
          },
        },
      }),
    );

    expect(profile.onDevice.availability).toBe("unknown");
    expect(profile.onDevice.reason).toContain("probe exploded");
  });

  it("treats a missing GPU as no WebGPU", async () => {
    const profile = await probeCapabilities(
      scope({ navigator: { ...baseNavigator, gpu: undefined } }),
    );
    expect(profile.webgpu).toBe(false);
  });

  it("recognises Firefox and Edge user agents", async () => {
    const firefox = await probeCapabilities(
      scope({ navigator: { userAgent: "Mozilla/5.0 Firefox/141.0" } }),
    );
    expect(firefox.browser).toBe("Firefox");

    const edge = await probeCapabilities(
      scope({ navigator: { userAgent: "Mozilla/5.0 Chrome/140.0 Edg/140.0" } }),
    );
    expect(edge.browser).toBe("Edge");
  });
});

describe("capability cache", () => {
  const profile: CapabilityProfile = {
    version: CAPABILITY_VERSION,
    probedAt: "2026-11-26T10:00:00.000Z",
    webgpu: true,
    wasm: true,
    onDevice: { api: "language-model", availability: "available", reason: "ready" },
    memoryGB: 8,
    cores: 8,
    browser: "Chrome",
    platform: "Linux",
  };

  it("round-trips a validated profile", () => {
    const storage = memoryStorage();
    writeCachedCapabilities(profile, scope({ storage }));

    expect(storage.raw.has(CAPABILITY_CACHE_KEY)).toBe(true);
    expect(readCachedCapabilities(scope({ storage }))).toEqual(profile);
  });

  it("ignores corrupt or version-mismatched entries", () => {
    const storage = memoryStorage();
    storage.setItem(CAPABILITY_CACHE_KEY, "{not json");
    expect(readCachedCapabilities(scope({ storage }))).toBeNull();

    storage.setItem(CAPABILITY_CACHE_KEY, JSON.stringify({ ...profile, version: 1 }));
    expect(readCachedCapabilities(scope({ storage }))).toBeNull();

    storage.setItem(CAPABILITY_CACHE_KEY, JSON.stringify({ ...profile, onDevice: { api: "nope" } }));
    expect(readCachedCapabilities(scope({ storage }))).toBeNull();
  });

  it("returns null without storage", () => {
    expect(readCachedCapabilities(scope({}))).toBeNull();
  });
});

describe("CapabilityRegistry freshness", () => {
  it("re-probes a profile older than the TTL", async () => {
    const stale: CapabilityProfile = {
      version: CAPABILITY_VERSION,
      probedAt: new Date(Date.now() - CAPABILITY_TTL_MS - 1000).toISOString(),
      webgpu: true,
      wasm: true,
      onDevice: { api: "none", availability: "unavailable", reason: "old probe" },
      memoryGB: 8,
      cores: 8,
      browser: "Chrome",
      platform: "Win32",
    };
    const registry = new CapabilityRegistry(
      scope({
        global: {
          LanguageModel: {
            availability: async () => "available",
          } as unknown as NonNullable<GlobalLike["LanguageModel"]>,
        },
        navigator: baseNavigator,
      }),
    );
    registry.set(stale);
    const fresh = await registry.load();
    expect(fresh.onDevice.availability).toBe("available");
  });
});
