import { describe, expect, it } from "vitest";
import { HttpsError } from "firebase-functions/v2/https";
import {
  AurelithError,
  ConfigurationError,
  ERROR_CODES,
  ERROR_SPECS,
  isTransientInfrastructureError,
  newCorrelationId,
  redactForLog,
  toAurelithError,
} from "../../src/lib/errors";
import { translateForTest } from "../../src/lib/callable";

const ALLOWED_GRPC = [
  "cancelled",
  "unknown",
  "invalid-argument",
  "deadline-exceeded",
  "not-found",
  "already-exists",
  "permission-denied",
  "resource-exhausted",
  "failed-precondition",
  "aborted",
  "out-of-range",
  "unimplemented",
  "internal",
  "unavailable",
  "data-loss",
  "unauthenticated",
];

describe("error taxonomy", () => {
  it("defines a spec for every code and nothing else", () => {
    expect(Object.keys(ERROR_SPECS).sort()).toEqual([...ERROR_CODES].sort());
  });

  it("uses gRPC statuses HttpsError accepts", () => {
    for (const code of ERROR_CODES) {
      expect(ALLOWED_GRPC).toContain(ERROR_SPECS[code].grpcStatus);
      expect(ERROR_SPECS[code].httpStatus).toBeGreaterThanOrEqual(200);
      expect(ERROR_SPECS[code].message.length).toBeGreaterThan(0);
    }
  });

  it("never marks a definitive payment failure retryable", () => {
    expect(ERROR_SPECS.PAYMENT_VERIFICATION_FAILED.retryable).toBe(false);
    expect(ERROR_SPECS.PAYMENT_REJECTED.retryable).toBe(false);
    expect(ERROR_SPECS.PAYMENT_NETWORK_MISMATCH.retryable).toBe(false);
    // Pending *is* retryable: the chain may still confirm.
    expect(ERROR_SPECS.PAYMENT_PENDING.retryable).toBe(true);
    expect(ERROR_SPECS.PAYMENT_PENDING.httpStatus).toBe(202);
  });

  it("produces a stable wire shape", () => {
    const error = new AurelithError("ENTITLEMENT_DENIED", undefined, { reason: "missing" });
    const wire = error.toWire("corr-1");
    expect(Object.keys(wire).sort()).toEqual(
      ["code", "correlationId", "message", "recovery", "retryable"].sort(),
    );
    expect(wire).toMatchObject({
      code: "ENTITLEMENT_DENIED",
      recovery: "upgrade_plan",
      retryable: false,
      correlationId: "corr-1",
    });
  });

  it("keeps the wire shape JSON-serializable and free of internals", () => {
    const wire = new AurelithError("AGENT_TIMEOUT").toWire("corr-2");
    expect(JSON.parse(JSON.stringify(wire))).toEqual(wire);
    expect(JSON.stringify(wire)).not.toContain("reason");
  });
});

describe("normalisation", () => {
  it("passes AurelithError through unchanged", () => {
    const original = new AurelithError("SYNC_CONFLICT");
    expect(toAurelithError(original)).toBe(original);
  });

  it("maps unknown throws to INTERNAL_ERROR and keeps the cause", () => {
    const cause = new Error("boom");
    const mapped = toAurelithError(cause);
    expect(mapped.code).toBe("INTERNAL_ERROR");
    expect(mapped.cause).toBe(cause);
  });

  it("maps transient backend codes to DATABASE_UNAVAILABLE", () => {
    expect(isTransientInfrastructureError({ code: 14 })).toBe(true);
    expect(isTransientInfrastructureError({ code: "deadline-exceeded" })).toBe(true);
    expect(isTransientInfrastructureError({ code: "permission-denied" })).toBe(false);
    expect(isTransientInfrastructureError(null)).toBe(false);
    expect(isTransientInfrastructureError("unavailable")).toBe(false);
    expect(toAurelithError({ code: 14 }).code).toBe("DATABASE_UNAVAILABLE");
  });

  it("mints unique correlation ids", () => {
    const ids = new Set(Array.from({ length: 50 }, () => newCorrelationId()));
    expect(ids.size).toBe(50);
  });
});

describe("callable transport translation", () => {
  it("maps taxonomy codes onto gRPC statuses with wire details", () => {
    const translated = translateForTest(
      new AurelithError("AUTH_DENIED", undefined, { reason: "not_a_member" }),
      "corr-3",
    );
    expect(translated).toBeInstanceOf(HttpsError);
    expect(translated.code).toBe("permission-denied");
    expect(translated.details).toMatchObject({
      code: "AUTH_DENIED",
      correlationId: "corr-3",
      retryable: false,
    });
  });

  it("never leaks configuration variable names to clients", () => {
    const translated = translateForTest(
      new ConfigurationError("AURELITH_EVM_CHAINS", "required EVM chain/token registry"),
      "corr-4",
    );
    const details = translated.details;
    expect(translated.code).toBe("internal");
    expect(typeof details).toBe("object");
    const wire = details as { code: string; message: string; correlationId: string };
    expect(wire.code).toBe("INTERNAL_ERROR");
    expect(wire.correlationId).toBe("corr-4");
    expect(wire.message).not.toContain("AURELITH_EVM_CHAINS");
    expect(JSON.stringify(details)).not.toContain("AURELITH_EVM_CHAINS");
  });

  it("maps an unexpected throw to internal without exposing the message", () => {
    const translated = translateForTest(new Error("connection string postgres://secret"), "corr-5");
    expect(translated.code).toBe("internal");
    expect(JSON.stringify(translated.details)).not.toContain("postgres://secret");
  });
});

describe("log redaction", () => {
  it("strips credentials embedded in connection strings", () => {
    expect(redactForLog("failed: postgres://admin:s3cret@db:5432/aurelith")).toBe(
      "failed: postgres://[redacted]@db:5432/aurelith",
    );
  });

  it("strips bearer tokens and key=value secrets", () => {
    expect(redactForLog("Authorization: Bearer eyJhbGciOi.payload.sig")).not.toContain("eyJhbGciOi");
    expect(redactForLog("api_key=sk_live_1234567890 rejected")).not.toContain("sk_live_1234567890");
  });

  it("bounds long messages", () => {
    expect(redactForLog("x".repeat(1000), 100)).toHaveLength(100);
  });

  it("leaves harmless text untouched", () => {
    expect(redactForLog("evm_receipt_unavailable")).toBe("evm_receipt_unavailable");
  });
});
