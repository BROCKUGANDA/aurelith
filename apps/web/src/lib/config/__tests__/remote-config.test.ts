import { describe, expect, it } from "vitest";
import { parseRemoteConfigSnapshot } from "@/lib/config/remote-config";

describe("remote config snapshot", () => {
  it("uses safe defaults for missing or malformed provider values", () => {
    const snapshot = parseRemoteConfigSnapshot({
      getBoolean: () => { throw new Error("missing"); },
      getNumber: () => { throw new Error("missing"); },
      getString: () => { throw new Error("missing"); },
    });
    expect(snapshot).toEqual({
      forceLocalOnly: false,
      paymentsAcceptNew: true,
      workflowMaxParallel: 8,
      modelProvider: "vertex",
    });
  });

  it("reads the runbook payments freeze key and preserves an explicit false", () => {
    const keys: string[] = [];
    const snapshot = parseRemoteConfigSnapshot({
      getBoolean: (key: string) => {
        keys.push(key);
        if (key === "feature_flags.payments_accept_new") return false;
        throw new Error("missing");
      },
      getNumber: () => { throw new Error("missing"); },
      getString: () => { throw new Error("missing"); },
    });
    expect(keys).toContain("feature_flags.payments_accept_new");
    expect(keys).not.toContain("payments_accept_new");
    expect(snapshot.paymentsAcceptNew).toBe(false);
  });

  it("clamps operational limits and accepts only known providers", () => {
    const snapshot = parseRemoteConfigSnapshot({
      getBoolean: (key: string) => key === "force_local_only",
      getNumber: () => 99,
      getString: (key: string) => key === "model_provider" ? "firebase-ai-logic" : "",
    });
    expect(snapshot.forceLocalOnly).toBe(true);
    expect(snapshot.workflowMaxParallel).toBe(8);
    expect(snapshot.modelProvider).toBe("firebase-ai-logic");
  });
});
