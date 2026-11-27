import { describe, expect, it } from "vitest";
import {
  ERROR_CATALOG,
  SPEC_ERROR_CODES,
  AurelithError,
  isAurelithError,
  toAurelithError,
} from "@/lib/domain/errors";

describe("error taxonomy", () => {
  it("covers every specification code with a complete definition", () => {
    expect(Object.keys(ERROR_CATALOG)).toHaveLength(SPEC_ERROR_CODES.length);

    for (const code of SPEC_ERROR_CODES) {
      const definition = ERROR_CATALOG[code];
      expect(definition, `missing definition for ${code}`).toBeDefined();
      expect(definition.code).toBe(code);
      expect(definition.title.length).toBeGreaterThan(3);
      expect(definition.explanation.length).toBeGreaterThan(20);
      expect(definition.recovery.length).toBeGreaterThan(10);
      expect(typeof definition.retryable).toBe("boolean");
    }
  });

  it("declares no code outside the specification", () => {
    const spec = new Set<string>(SPEC_ERROR_CODES);
    for (const code of Object.keys(ERROR_CATALOG)) {
      expect(spec.has(code)).toBe(true);
    }
  });

  it("exposes retryability and recovery from the catalogue", () => {
    const error = new AurelithError("NETWORK_UNAVAILABLE");
    expect(error.retryable).toBe(true);
    expect(error.recovery).toContain("Reconnect");
    expect(error.toJSON().code).toBe("NETWORK_UNAVAILABLE");
  });

  it("maps Firebase AI codes to inference or network failures", () => {
    const quotaLike = Object.assign(new Error("quota"), { code: "ai/quota-exceeded" });
    expect(toAurelithError(quotaLike).code).toBe("INFERENCE_QUOTA_EXCEEDED");

    const fetchFailure = Object.assign(new Error("fetch"), { code: "ai/fetch-error" });
    expect(toAurelithError(fetchFailure).code).toBe("NETWORK_UNAVAILABLE");

    const authRequired = Object.assign(new Error("auth"), { code: "auth/unauthenticated" });
    expect(toAurelithError(authRequired).code).toBe("AUTH_REQUIRED");

    const appCheck = Object.assign(new Error("appcheck"), { code: "appCheck/failed" });
    expect(toAurelithError(appCheck).code).toBe("APP_CHECK_FAILED");
  });

  it("treats user cancellation as a timeout marked aborted", () => {
    const abort = new DOMException("aborted", "AbortError");
    const mapped = toAurelithError(abort);
    expect(mapped.code).toBe("INFERENCE_TIMEOUT");
    expect(mapped.context.aborted).toBe(true);
  });

  it("passes existing AurelithErrors through unchanged", () => {
    const original = new AurelithError("SYNC_CONFLICT");
    expect(toAurelithError(original)).toBe(original);
    expect(isAurelithError(original)).toBe(true);
  });
});
