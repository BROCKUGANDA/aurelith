import { describe, expect, it, vi } from "vitest";
import { AurelithError } from "@/lib/domain/errors";
import {
  isRetryableCode,
  runFallbackLadder,
  type FallbackTriggeredEvent,
} from "@/lib/inference/fallback";

const noSleep = () => Promise.resolve();

describe("retryability policy", () => {
  it("never retries auth, entitlement, subscription or payment codes", () => {
    for (const code of [
      "AUTH_REQUIRED",
      "AUTH_EXPIRED",
      "AUTH_DENIED",
      "ENTITLEMENT_DENIED",
      "SUBSCRIPTION_EXPIRED",
      "SUBSCRIPTION_SUSPENDED",
      "PAYMENT_FAILED",
      "PAYMENT_NETWORK_MISMATCH",
    ] as const) {
      expect(isRetryableCode(code), code).toBe(false);
    }
  });

  it("never retries quota exhaustion or a missing local model", () => {
    expect(isRetryableCode("INFERENCE_QUOTA_EXCEEDED")).toBe(false);
    expect(isRetryableCode("LOCAL_MODEL_NOT_READY")).toBe(false);
    expect(isRetryableCode("APP_CHECK_FAILED")).toBe(false);
  });

  it("retries transient transport and provider failures", () => {
    expect(isRetryableCode("NETWORK_UNAVAILABLE")).toBe(true);
    expect(isRetryableCode("NETWORK_INTERRUPTED")).toBe(true);
    expect(isRetryableCode("INFERENCE_TIMEOUT")).toBe(true);
    expect(isRetryableCode("CLOUD_MODEL_UNAVAILABLE")).toBe(true);
    expect(isRetryableCode("MODEL_UNAVAILABLE")).toBe(true);
    expect(isRetryableCode("INFERENCE_RATE_LIMITED")).toBe(true);
  });
});

describe("fallback ladder execution", () => {
  it("succeeds on the primary target without fallback events", async () => {
    const events: FallbackTriggeredEvent[] = [];
    const result = await runFallbackLadder({
      ladder: ["local", "cloud"],
      attempt: async () => "ok",
      onFallback: (event) => events.push(event),
      sleep: noSleep,
    });

    expect(result).toMatchObject({ ok: true, target: "local", attempts: 1, value: "ok" });
    expect(events).toEqual([]);
  });

  it("retries a transient failure on the same target, then advances", async () => {
    const events: FallbackTriggeredEvent[] = [];
    const attempts: string[] = [];

    const result = await runFallbackLadder({
      ladder: ["local", "cloud"],
      maxAttemptsPerTarget: 2,
      sleep: noSleep,
      onFallback: (event) => events.push(event),
      attempt: async (target, attempt) => {
        attempts.push(`${target}#${attempt}`);
        if (target === "local") {
          throw new AurelithError("NETWORK_UNAVAILABLE");
        }
        return "cloud-answer";
      },
    });

    expect(result).toMatchObject({ ok: true, target: "cloud" });
    expect(attempts).toEqual(["local#1", "local#2", "cloud#1"]);
    expect(events.map((event) => event.reason)).toEqual([
      "retry_same_target",
      "ladder_advance",
    ]);
    expect(events[1]?.code).toBe("NETWORK_UNAVAILABLE");
  });

  it("does not retry a non-retryable failure and advances immediately", async () => {
    const attempts: string[] = [];

    const result = await runFallbackLadder({
      ladder: ["local", "cloud"],
      maxAttemptsPerTarget: 3,
      sleep: noSleep,
      attempt: async (target, attempt) => {
        attempts.push(`${target}#${attempt}`);
        if (target === "local") throw new AurelithError("ENTITLEMENT_DENIED");
        return "cloud-answer";
      },
    });

    expect(result).toMatchObject({ ok: true, target: "cloud" });
    expect(attempts).toEqual(["local#1", "cloud#1"]);
  });

  it("reports every target's failure when the ladder is exhausted", async () => {
    const result = await runFallbackLadder({
      ladder: ["local", "cloud"],
      maxAttemptsPerTarget: 1,
      sleep: noSleep,
      attempt: async (target) => {
        throw new AurelithError(target === "local" ? "LOCAL_MODEL_NOT_READY" : "CLOUD_MODEL_UNAVAILABLE");
      },
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.failures.map((failure) => failure.target)).toEqual(["local", "cloud"]);
    expect(result.failures[0]?.error.code).toBe("LOCAL_MODEL_NOT_READY");
    expect(result.failures[1]?.error.code).toBe("CLOUD_MODEL_UNAVAILABLE");
  });

  it("normalises non-Aurelith throws into the taxonomy", async () => {
    const result = await runFallbackLadder({
      ladder: ["cloud"],
      maxAttemptsPerTarget: 1,
      sleep: noSleep,
      attempt: async () => {
        throw new Error("kaboom");
      },
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.failures[0]?.error.code).toBe("INTERNAL_ERROR");
  });

  it("uses exponential backoff between retries", async () => {
    const sleep = vi.fn((_ms: number) => Promise.resolve());
    await runFallbackLadder({
      ladder: ["cloud"],
      maxAttemptsPerTarget: 3,
      baseDelayMs: 100,
      sleep,
      attempt: async (_target, attempt) => {
        if (attempt < 3) throw new AurelithError("INFERENCE_TIMEOUT");
        return "done";
      },
    });

    expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([100, 200]);
  });

  it("returns no result for an empty ladder", async () => {
    const result = await runFallbackLadder({
      ladder: [],
      attempt: async () => "never",
      sleep: noSleep,
    });
    expect(result).toEqual({ ok: false, failures: [] });
  });
});
