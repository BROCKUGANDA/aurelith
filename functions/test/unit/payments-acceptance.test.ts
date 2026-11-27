import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getServerTemplate: vi.fn(),
  getBoolean: vi.fn(),
}));

vi.mock("firebase-admin/remote-config", () => ({
  getRemoteConfig: () => ({ getServerTemplate: mocks.getServerTemplate }),
}));
vi.mock("../../src/lib/firebase", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../src/lib/firebase")>(),
  getAdminApp: () => ({}),
}));

async function acceptance(): Promise<typeof import("../../src/payments/index")> {
  return import("../../src/payments/index");
}

describe("server payments acceptance gate", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.setSystemTime(1_700_000_000_000);
    mocks.getBoolean.mockReturnValue(true);
    mocks.getServerTemplate.mockResolvedValue({
      evaluate: () => ({ getBoolean: mocks.getBoolean }),
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("loads the server template with the runbook key and a fail-closed default", async () => {
    const { areNewPaymentsAccepted } = await acceptance();
    await expect(areNewPaymentsAccepted()).resolves.toBe(true);
    expect(mocks.getServerTemplate).toHaveBeenCalledWith({
      defaultConfig: { "feature_flags.payments_accept_new": "false" },
    });
    expect(mocks.getBoolean).toHaveBeenCalledWith("feature_flags.payments_accept_new");
  });

  it("rejects new payments when the server flag is false", async () => {
    mocks.getBoolean.mockReturnValue(false);
    const { areNewPaymentsAccepted } = await acceptance();
    await expect(areNewPaymentsAccepted()).resolves.toBe(false);
  });

  it("treats a missing or malformed flag as disabled", async () => {
    mocks.getBoolean.mockReturnValue(undefined);
    const { areNewPaymentsAccepted } = await acceptance();
    await expect(areNewPaymentsAccepted()).resolves.toBe(false);
  });

  it("caches a successful template read for one minute", async () => {
    const { areNewPaymentsAccepted } = await acceptance();
    await expect(areNewPaymentsAccepted()).resolves.toBe(true);
    vi.advanceTimersByTime(59_999);
    await expect(areNewPaymentsAccepted()).resolves.toBe(true);
    expect(mocks.getServerTemplate).toHaveBeenCalledTimes(1);
  });

  it("fails closed when the template cannot be loaded", async () => {
    mocks.getServerTemplate.mockRejectedValue(new Error("remote config unavailable"));
    const { areNewPaymentsAccepted } = await acceptance();
    await expect(areNewPaymentsAccepted()).rejects.toMatchObject({ code: "PAYMENT_REJECTED" });
  });

  it("does not use a stale allowed value when refresh fails", async () => {
    const { areNewPaymentsAccepted } = await acceptance();
    await expect(areNewPaymentsAccepted()).resolves.toBe(true);
    vi.advanceTimersByTime(60_001);
    mocks.getServerTemplate.mockRejectedValue(new Error("remote config unavailable"));
    await expect(areNewPaymentsAccepted()).rejects.toMatchObject({ code: "PAYMENT_REJECTED" });
  });
});
