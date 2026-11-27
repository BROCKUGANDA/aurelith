import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createDigestUnsubscribeToken,
  verifyDigestUnsubscribeToken,
} from "../../src/notifications/unsubscribe";

const NOW = 1_800_000_000_000;

beforeEach(() => {
  process.env["AURELITH_INVITE_SIGNING_SECRET"] = "test-unsubscribe-secret-at-least-32-characters";
});

afterEach(() => {
  delete process.env["AURELITH_INVITE_SIGNING_SECRET"];
});

describe("digest unsubscribe tokens", () => {
  it("round-trips a signed token and rejects tampering", () => {
    const token = createDigestUnsubscribeToken("user-1", NOW);
    expect(token).not.toBeNull();
    expect(verifyDigestUnsubscribeToken(token ?? "", NOW)).toBe("user-1");
    const [payload, signature] = (token ?? "").split(".");
    expect(verifyDigestUnsubscribeToken(`${payload}.${signature === "aa" ? "bb" : "aa"}`, NOW)).toBeNull();
  });

  it("rejects expired tokens", () => {
    const token = createDigestUnsubscribeToken("user-1", NOW);
    expect(verifyDigestUnsubscribeToken(token ?? "", NOW + 31 * 24 * 60 * 60 * 1000)).toBeNull();
  });

  it("fails closed without a signing secret", () => {
    delete process.env["AURELITH_INVITE_SIGNING_SECRET"];
    expect(createDigestUnsubscribeToken("user-1", NOW)).toBeNull();
    expect(verifyDigestUnsubscribeToken("anything", NOW)).toBeNull();
  });
});
