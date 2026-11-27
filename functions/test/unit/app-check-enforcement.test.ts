/**
 * App Check enforcement is resolved from the validated config, not a raw env read.
 *
 * Regression this pins: `AURELITH_ENFORCE_APP_CHECK` could be absent while the
 * deployment claimed enforcement (production default lives in config.ts), so the
 * wrapper never checked the token.
 */
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import type { CallableRequest } from "firebase-functions/v2/https";
import {
  resetConfigForTests,
  setConfigForTests,
  type AppConfig,
} from "../../src/config";
import { defineCallable, resolveAppCheckEnforcement } from "../../src/lib/callable";

const MANAGED_KEYS = [
  "AURELITH_ENV",
  "AURELITH_ENFORCE_APP_CHECK",
  // The anonymous request path constructs the admin SDK (no reads). These keep
  // construction happy without an emulator; nothing connects.
  "GCLOUD_PROJECT",
  "FIRESTORE_EMULATOR_HOST",
] as const;
const saved = new Map<string, string | undefined>();

function saveEnv(): void {
  for (const key of MANAGED_KEYS) {
    if (!saved.has(key)) saved.set(key, process.env[key]);
    delete process.env[key];
  }
  process.env["GCLOUD_PROJECT"] = "demo-aurelith";
  process.env["FIRESTORE_EMULATOR_HOST"] = "127.0.0.1:8080";
  resetConfigForTests();
}

function restoreEnv(): void {
  for (const [key, value] of saved) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  saved.clear();
  resetConfigForTests();
}

function appConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    projectId: "demo-aurelith",
    environment: "local",
    region: "us-central1",
    enforceAppCheck: false,
    entitlementCacheTtlSeconds: 30,
    evmChains: [],
    solanaChains: [],
    allowedOrigins: [],
    ...overrides,
  };
}

interface WireShape {
  readonly code?: string;
}

/** Structural read of an HttpsError's wire fields without asserting a shape. */
function wireOf(value: unknown): WireShape {
  if (typeof value !== "object" || value === null) return {};
  const errorDetails =
    "details" in value && typeof value.details === "object" && value.details !== null ? value.details : undefined;
  const detailCode =
    errorDetails !== undefined && "code" in errorDetails && typeof errorDetails.code === "string"
      ? errorDetails.code
      : undefined;
  const topLevelCode = "code" in value && typeof value.code === "string" ? value.code : undefined;
  const code = detailCode ?? topLevelCode;
  return code === undefined ? {} : { code };
}

function requestWithoutApp(): CallableRequest<unknown> {
  return {
    data: {},
    rawRequest: { header: () => undefined, ip: "127.0.0.1" },
  } as unknown as CallableRequest<unknown>;
}

function probe() {
  return defineCallable({ timeoutSeconds: 10, allowUnauthenticated: true }, z.object({}).strict(), async () => ({
    ok: true,
  }));
}

async function capture(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  return undefined;
}

afterEach(() => {
  restoreEnv();
});

describe("resolveAppCheckEnforcement", () => {
  it("follows the validated config, not the raw environment variable", () => {
    saveEnv();
    process.env["AURELITH_ENFORCE_APP_CHECK"] = "true";
    setConfigForTests(appConfig({ environment: "local", enforceAppCheck: false }));
    expect(resolveAppCheckEnforcement()).toBe(false);

    setConfigForTests(appConfig({ environment: "production", enforceAppCheck: true }));
    expect(resolveAppCheckEnforcement()).toBe(true);
  });

  it("fails closed when the config cannot be read in production", () => {
    saveEnv();
    process.env["AURELITH_ENV"] = "production";
    resetConfigForTests();
    expect(resolveAppCheckEnforcement()).toBe(true);
  });

  it("stays unenforced outside production when the config cannot be read", () => {
    saveEnv();
    process.env["AURELITH_ENV"] = "local";
    resetConfigForTests();
    expect(resolveAppCheckEnforcement()).toBe(false);
  });
});

describe("defineCallable App Check gate", () => {
  it("rejects a production-mode call without an App Check token", async () => {
    saveEnv();
    setConfigForTests(appConfig({ environment: "production", enforceAppCheck: true }));
    const callable = probe();
    const error = await capture(callable.run(requestWithoutApp()));
    expect(wireOf(error).code).toBe("APP_CHECK_FAILED");
  });

  it("accepts the same call in a local/test environment", async () => {
    saveEnv();
    setConfigForTests(appConfig({ environment: "local", enforceAppCheck: false }));
    const callable = probe();
    await expect(callable.run(requestWithoutApp())).resolves.toEqual({ ok: true });
  });
});
