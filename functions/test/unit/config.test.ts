import { afterEach, describe, expect, it } from "vitest";
import {
  describeConfig,
  findEvmChain,
  findSolanaChain,
  loadConfig,
  requireInviteSigningSecret,
  resetConfigForTests,
  setConfigForTests,
} from "../../src/config";
import { ConfigurationError } from "../../src/lib/errors";

const EVM_CHAINS = JSON.stringify([
  {
    chainId: 84532,
    rpcUrl: "https://base-sepolia.example.invalid/rpc",
    recipient: "0x1111111111111111111111111111111111111111",
    confirmations: 6,
    tokens: {
      USDC: {
        address: "0x036CbD53842c5426634e7929541eC2318f3dCF7e",
        decimals: 6,
        symbol: "USDC",
      },
    },
    native: { symbol: "ETH", decimals: 18 },
  },
]);

const SOLANA_CHAINS = JSON.stringify([
  {
    genesisHash: "EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG",
    rpcUrl: "https://solana-devnet.example.invalid",
    recipient: "9xQeWvG816bUx9EPjHmaT23yvVM2ZWbrrpZb9PusVFin",
    commitment: "confirmed",
    tokens: {
      "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU": { symbol: "USDC", decimals: 6 },
    },
  },
]);

const MANAGED_KEYS = [
  "AURELITH_ENV",
  "AURELITH_PROJECT_ID",
  "GCLOUD_PROJECT",
  "AURELITH_ENFORCE_APP_CHECK",
  "AURELITH_EVM_CHAINS",
  "AURELITH_SOLANA_CHAINS",
  "AURELITH_ALLOWED_ORIGINS",
  "AURELITH_ENTITLEMENT_CACHE_TTL_SECONDS",
  "AURELITH_FIAT_PROVIDER",
  "AURELITH_FIAT_WEBHOOK_SECRET",
  "AURELITH_INVITE_SIGNING_SECRET",
] as const;

const saved = new Map<string, string | undefined>();

function clearManagedEnv(): void {
  for (const key of MANAGED_KEYS) {
    if (!saved.has(key)) saved.set(key, process.env[key]);
    delete process.env[key];
  }
  resetConfigForTests();
}

function setEnv(values: Record<string, string>): void {
  for (const [key, value] of Object.entries(values)) process.env[key] = value;
}

function validEnv(): void {
  setEnv({
    AURELITH_ENV: "local",
    AURELITH_PROJECT_ID: "demo-aurelith",
    AURELITH_EVM_CHAINS: EVM_CHAINS,
    AURELITH_SOLANA_CHAINS: SOLANA_CHAINS,
  });
}

afterEach(() => {
  clearManagedEnv();
});

describe("configuration validation", () => {
  it("fails explicitly when the environment is missing", () => {
    clearManagedEnv();
    try {
      loadConfig();
      expect.unreachable("should have thrown");
    } catch (error) {
      expect(error).toBeInstanceOf(ConfigurationError);
      expect((error as ConfigurationError).variable).toBe("AURELITH_ENV");
    }
  });

  it("fails when the chain registry is absent (never invents an RPC)", () => {
    clearManagedEnv();
    setEnv({ AURELITH_ENV: "local", AURELITH_PROJECT_ID: "demo-aurelith" });
    expect(() => loadConfig()).toThrow(ConfigurationError);
    try {
      loadConfig();
    } catch (error) {
      expect((error as ConfigurationError).variable).toBe("AURELITH_EVM_CHAINS");
    }
  });

  it("rejects malformed chain JSON", () => {
    clearManagedEnv();
    setEnv({
      AURELITH_ENV: "local",
      AURELITH_PROJECT_ID: "demo-aurelith",
      AURELITH_EVM_CHAINS: "{not-json",
      AURELITH_SOLANA_CHAINS: SOLANA_CHAINS,
    });
    expect(() => loadConfig()).toThrow(
      expect.objectContaining({ name: "ConfigurationError", variable: "AURELITH_EVM_CHAINS" }),
    );
  });

  it("rejects a chain entry with a non-URL rpc", () => {
    clearManagedEnv();
    const broken = JSON.parse(EVM_CHAINS) as Array<Record<string, unknown>>;
    broken[0]!["rpcUrl"] = "not-a-url";
    setEnv({
      AURELITH_ENV: "local",
      AURELITH_PROJECT_ID: "demo-aurelith",
      AURELITH_EVM_CHAINS: JSON.stringify(broken),
      AURELITH_SOLANA_CHAINS: SOLANA_CHAINS,
    });
    expect(() => loadConfig()).toThrow(ConfigurationError);
  });

  it("rejects duplicate chain ids", () => {
    clearManagedEnv();
    const chains = JSON.parse(EVM_CHAINS) as Array<Record<string, unknown>>;
    setEnv({
      AURELITH_ENV: "local",
      AURELITH_PROJECT_ID: "demo-aurelith",
      AURELITH_EVM_CHAINS: JSON.stringify([...chains, ...chains]),
      AURELITH_SOLANA_CHAINS: SOLANA_CHAINS,
    });
    expect(() => loadConfig()).toThrow(
      expect.objectContaining({ variable: "AURELITH_EVM_CHAINS" }),
    );
  });

  it("parses a valid configuration and memoizes it", () => {
    clearManagedEnv();
    validEnv();
    const first = loadConfig();
    expect(first.projectId).toBe("demo-aurelith");
    expect(first.environment).toBe("local");
    expect(first.evmChains).toHaveLength(1);
    expect(first.solanaChains).toHaveLength(1);
    expect(first.enforceAppCheck).toBe(false);
    expect(loadConfig()).toBe(first);
  });

  it("enforces App Check by default in production and refuses to disable it", () => {
    clearManagedEnv();
    validEnv();
    process.env["AURELITH_ENV"] = "production";
    resetConfigForTests();
    expect(loadConfig().enforceAppCheck).toBe(true);

    process.env["AURELITH_ENFORCE_APP_CHECK"] = "false";
    resetConfigForTests();
    expect(() => loadConfig()).toThrow(
      expect.objectContaining({ variable: "AURELITH_ENFORCE_APP_CHECK" }),
    );
  });

  it("rejects a wildcard origin when App Check is enforced", () => {
    clearManagedEnv();
    validEnv();
    setEnv({ AURELITH_ENFORCE_APP_CHECK: "true", AURELITH_ALLOWED_ORIGINS: "*" });
    expect(() => loadConfig()).toThrow(
      expect.objectContaining({ variable: "AURELITH_ALLOWED_ORIGINS" }),
    );
  });

  it("rejects a non-boolean App Check flag instead of guessing", () => {
    clearManagedEnv();
    validEnv();
    setEnv({ AURELITH_ENFORCE_APP_CHECK: "yes-please" });
    expect(() => loadConfig()).toThrow(
      expect.objectContaining({ variable: "AURELITH_ENFORCE_APP_CHECK" }),
    );
  });
});

describe("registry lookups", () => {
  it("resolves allowlisted chains and rejects others", () => {
    clearManagedEnv();
    validEnv();
    expect(findEvmChain(84532).confirmations).toBe(6);
    expect(() => findEvmChain(1)).toThrow(
      expect.objectContaining({ variable: "AURELITH_EVM_CHAINS" }),
    );
    expect(findSolanaChain("EtWTRABZaYq6iMfeYKouRu166VU2xqa1wcaWoxPkrZBG").commitment).toBe(
      "confirmed",
    );
    expect(() => findSolanaChain("5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2NFD")).toThrow(
      expect.objectContaining({ variable: "AURELITH_SOLANA_CHAINS" }),
    );
  });

  it("requires an invitation signing secret rather than defaulting", () => {
    clearManagedEnv();
    validEnv();
    expect(() => requireInviteSigningSecret()).toThrow(
      expect.objectContaining({ variable: "AURELITH_INVITE_SIGNING_SECRET" }),
    );
    setEnv({ AURELITH_INVITE_SIGNING_SECRET: "x".repeat(32) });
    resetConfigForTests();
    expect(requireInviteSigningSecret()).toHaveLength(32);
  });

  it("describes configuration without leaking endpoints or secrets", () => {
    clearManagedEnv();
    validEnv();
    setEnv({
      AURELITH_FIAT_PROVIDER: "hmac",
      AURELITH_FIAT_WEBHOOK_SECRET: "whsec_super_secret_value",
    });
    const described = JSON.stringify(describeConfig(loadConfig()));
    expect(described).not.toContain("whsec_super_secret_value");
    expect(described).not.toContain("example.invalid");
    expect(described).toContain("fiatWebhookConfigured");
  });

  it("accepts an injected config for tests without touching env", () => {
    clearManagedEnv();
    validEnv();
    const config = loadConfig();
    setConfigForTests({ ...config, environment: "staging" });
    expect(loadConfig().environment).toBe("staging");
  });
});
