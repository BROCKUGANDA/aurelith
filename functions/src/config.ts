/**
 * Environment-driven configuration with fail-fast validation.
 *
 * Contract:
 *   - Required values are required. Nothing is invented, defaulted to a
 *     plausible-looking placeholder, or silently degraded.
 *   - Absent configuration throws `ConfigurationError` naming the variable and
 *     why it is needed. Callers turn that into INTERNAL_ERROR (server fault).
 *   - Parsing is lazy + memoized so importing a function module never crashes
 *     at deploy/analyse time, and tests can inject a config.
 *   - Secrets are never logged; `describeConfig` returns only presence flags.
 */

import { z } from "zod";
import { ConfigurationError } from "./lib/errors";

/** Deployment region. Pinned for latency/data-residency, overridable by env. */
export const FUNCTIONS_REGION = process.env["AURELITH_REGION"] ?? "us-central1";

const evmTokenSchema = z.object({
  address: z.string().regex(/^0x[0-9a-fA-F]{40}$/, "must be a 0x-prefixed EVM address"),
  decimals: z.number().int().min(0).max(36),
  symbol: z.string().min(1).max(16),
});

const evmChainSchema = z.object({
  chainId: z.number().int().positive(),
  rpcUrl: z.string().url(),
  /** Treasury address that must receive the transfer. */
  recipient: z
    .string()
    .regex(/^0x[0-9a-fA-F]{40}$/, "must be a 0x-prefixed EVM address"),
  confirmations: z.number().int().min(1).max(1000),
  tokens: z.record(z.string().min(1).max(16), evmTokenSchema),
  /** Native coin symbol (e.g. ETH) -> decimals, for native-coin payments. */
  native: z
    .object({
      symbol: z.string().min(1).max(16),
      decimals: z.number().int().min(0).max(36),
    })
    .optional(),
});

const solanaChainSchema = z.object({
  /** Expected genesis hash, distinguishes mainnet/devnet/testnet/localnet. */
  genesisHash: z.string().min(32).max(64),
  rpcUrl: z.string().url(),
  recipient: z.string().min(32).max(44),
  commitment: z.enum(["confirmed", "finalized"]),
  /** Native lamport asset (mint null, 9 decimals). */
  native: z
    .object({ symbol: z.string().min(1).max(16).default("SOL"), decimals: z.number().int().min(0).max(18).default(9) })
    .default({ symbol: "SOL", decimals: 9 }),
  /** SPL mint address -> symbol/decimals. */
  tokens: z.record(
    z.string().min(32).max(44),
    z.object({
      symbol: z.string().min(1).max(16),
      decimals: z.number().int().min(0).max(18),
    }),
  ),
});

const rawConfigSchema = z.object({
  projectId: z.string().min(1),
  environment: z.enum(["local", "staging", "production"]),
  region: z.string().min(1),
  /** Enforce App Check on callables. Mandatory in production. */
  enforceAppCheck: z.boolean(),
  /** Default freshness window for entitlement cache reads, in seconds. */
  entitlementCacheTtlSeconds: z.number().int().min(0).max(300),
  evmChains: z.array(evmChainSchema),
  solanaChains: z.array(solanaChainSchema),
  fiat: z
    .object({
      /** Adapter id, e.g. "stripe". Adapter must be registered in code. */
      provider: z.string().min(1).optional(),
      /** Webhook signing secret. Absent => webhook returns 503. */
      webhookSecret: z.string().min(8).optional(),
      /** API key for outbound calls. Absent => those calls raise ConfigurationError. */
      stripeSecretKey: z.string().min(8).optional(),
    })
    .optional(),
  /** Optional: allowlisted CORS origins for HTTPS endpoints. */
  allowedOrigins: z.array(z.string().min(1)),
  /** HMAC key for signed invitations. Required by invite/accept callables. */
  inviteSigningSecret: z.string().min(32).optional(),
});

export type EvmChainConfig = z.infer<typeof evmChainSchema>;
export type SolanaChainConfig = z.infer<typeof solanaChainSchema>;
export type AppConfig = z.infer<typeof rawConfigSchema>;

let cached: AppConfig | undefined;

function requireEnv(name: string, purpose: string): string {
  const value = process.env[name];
  if (value === undefined || value.trim() === "") {
    throw new ConfigurationError(name, `required ${purpose}`);
  }
  return value;
}

function parseJsonEnv(name: string, purpose: string): unknown {
  const raw = requireEnv(name, purpose);
  try {
    return JSON.parse(raw);
  } catch {
    throw new ConfigurationError(name, "must be valid JSON");
  }
}

function parseBooleanEnv(name: string, fallback: boolean): boolean {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const normalized = raw.trim().toLowerCase();
  if (normalized === "true" || normalized === "1") return true;
  if (normalized === "false" || normalized === "0") return false;
  throw new ConfigurationError(name, "must be 'true' or 'false'");
}

function readRawConfig(): unknown {
  const environment = requireEnv("AURELITH_ENV", "deployment environment");
  const allowedOriginsRaw = process.env["AURELITH_ALLOWED_ORIGINS"];

  return {
    // Prefer the explicit project id; FIREBASE_CONFIG is provided by the
    // runtime but we only accept it as a fallback, never as a guess.
    projectId:
      process.env["AURELITH_PROJECT_ID"] ??
      process.env["GCLOUD_PROJECT"] ??
      requireEnv("AURELITH_PROJECT_ID", "target Firebase project id"),
    environment,
    region: FUNCTIONS_REGION,
    enforceAppCheck: parseBooleanEnv("AURELITH_ENFORCE_APP_CHECK", environment === "production"),
    entitlementCacheTtlSeconds: Number(
      process.env["AURELITH_ENTITLEMENT_CACHE_TTL_SECONDS"] ?? "30",
    ),
    evmChains: parseJsonEnv("AURELITH_EVM_CHAINS", "EVM chain/token registry"),
    solanaChains: parseJsonEnv("AURELITH_SOLANA_CHAINS", "Solana cluster/token registry"),
    fiat:
      process.env["AURELITH_FIAT_PROVIDER"] === undefined
        ? undefined
        : {
            provider: process.env["AURELITH_FIAT_PROVIDER"],
            webhookSecret: process.env["AURELITH_FIAT_WEBHOOK_SECRET"],
            stripeSecretKey: process.env["AURELITH_STRIPE_SECRET_KEY"],
          },
    inviteSigningSecret: process.env["AURELITH_INVITE_SIGNING_SECRET"],
    allowedOrigins:
      allowedOriginsRaw === undefined || allowedOriginsRaw.trim() === ""
        ? []
        : allowedOriginsRaw
            .split(",")
            .map((origin) => origin.trim())
            .filter((origin) => origin.length > 0),
  };
}

/** Loads, validates, and memoizes configuration. Throws ConfigurationError. */
export function loadConfig(): AppConfig {
  if (cached !== undefined) return cached;

  const parsed = rawConfigSchema.safeParse(readRawConfig());
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    const path = first?.path.join(".") ?? "config";
    throw new ConfigurationError(path, first?.message ?? "invalid configuration");
  }

  const config = parsed.data;

  if (config.environment === "production" && !config.enforceAppCheck) {
    throw new ConfigurationError(
      "AURELITH_ENFORCE_APP_CHECK",
      "App Check enforcement cannot be disabled in production",
    );
  }
  if (config.enforceAppCheck && config.allowedOrigins.includes("*")) {
    throw new ConfigurationError(
      "AURELITH_ALLOWED_ORIGINS",
      "wildcard origin is incompatible with App Check enforcement",
    );
  }

  const chainIds = config.evmChains.map((chain) => chain.chainId);
  if (new Set(chainIds).size !== chainIds.length) {
    throw new ConfigurationError("AURELITH_EVM_CHAINS", "duplicate chainId entries");
  }

  cached = config;
  return config;
}

/** Test seam: injects a known-good config without touching process.env. */
export function setConfigForTests(config: AppConfig): void {
  cached = config;
}

export function resetConfigForTests(): void {
  cached = undefined;
}

/** Secret-safe projection for logs/health checks. */
export function describeConfig(config: AppConfig): Record<string, unknown> {
  return {
    projectId: config.projectId,
    environment: config.environment,
    region: config.region,
    enforceAppCheck: config.enforceAppCheck,
    evmChains: config.evmChains.map((chain) => chain.chainId),
    solanaClusters: config.solanaChains.map((chain) => chain.genesisHash.slice(0, 8)),
    fiatProviderConfigured: config.fiat?.provider !== undefined,
    fiatWebhookConfigured: config.fiat?.webhookSecret !== undefined,
  };
}

/** Invitations are unsigned without this; callers must fail, not guess. */
export function requireInviteSigningSecret(): string {
  const secret = loadConfig().inviteSigningSecret;
  if (secret === undefined) {
    throw new ConfigurationError(
      "AURELITH_INVITE_SIGNING_SECRET",
      "required to sign and verify organization invitations",
    );
  }
  return secret;
}

export function findSolanaChain(genesisHash: string): SolanaChainConfig {
  const config = loadConfig();
  const chain = config.solanaChains.find((entry) => entry.genesisHash === genesisHash);
  if (chain === undefined) {
    throw new ConfigurationError(
      "AURELITH_SOLANA_CHAINS",
      `cluster ${genesisHash.slice(0, 8)} is not in the allowlist`,
    );
  }
  return chain;
}

export function findEvmChain(chainId: number): EvmChainConfig {
  const config = loadConfig();
  const chain = config.evmChains.find((entry) => entry.chainId === chainId);
  if (chain === undefined) {
    throw new ConfigurationError(
      "AURELITH_EVM_CHAINS",
      `chainId ${chainId} is not in the allowlist`,
    );
  }
  return chain;
}
