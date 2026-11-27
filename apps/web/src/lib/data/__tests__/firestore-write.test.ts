import { describe, expect, it } from "vitest";
import { buildWritePayload } from "../firestore-io";

describe("Firestore write payload", () => {
  it("does not add server-forbidden fields to rule-constrained updates", () => {
    expect(buildWritePayload({ title: "Renamed" }, { operation: "update", idempotencyKey: "key-12345" }))
      .toEqual({ title: "Renamed" });
  });
  it("retains the mutation marker on creates for audit correlation", () => {
    expect(buildWritePayload({ title: "New" }, { operation: "set", idempotencyKey: "key-12345" }))
      .toEqual({ title: "New", clientMutationId: "key-12345" });
  });
});
