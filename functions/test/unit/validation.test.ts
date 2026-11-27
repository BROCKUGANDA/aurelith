import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  assertPayloadSize,
  boundedId,
  documentIdSchema,
  parseWithSchema,
} from "../../src/lib/validation";
import { AurelithError } from "../../src/lib/errors";

const schema = z
  .object({
    orgId: z.string().min(1),
    quantity: z.number().int().positive(),
  })
  .strict();

describe("parseWithSchema", () => {
  it("returns typed data on success", () => {
    const parsed = parseWithSchema(schema, { orgId: "org-a", quantity: 2 }, "input");
    expect(parsed).toEqual({ orgId: "org-a", quantity: 2 });
  });

  it("maps failures to DOCUMENT_INVALID with field paths, not values", () => {
    try {
      parseWithSchema(schema, { orgId: "org-a", quantity: 0 }, "input");
      expect.unreachable("should have thrown");
    } catch (error) {
      expect(error).toBeInstanceOf(AurelithError);
      const typed = error as AurelithError;
      expect(typed.code).toBe("DOCUMENT_INVALID");
      expect(typed.details.reason).toBe("input_invalid");
      expect(typed.details.diagnostics?.["fields"]).toBe("quantity");
    }
  });

  it("rejects unknown keys instead of ignoring them", () => {
    expect(() =>
      parseWithSchema(schema, { orgId: "org-a", quantity: 1, plan: "enterprise" }, "input"),
    ).toThrow(expect.objectContaining({ code: "DOCUMENT_INVALID" }));
  });

  it("rejects wrong primitive types", () => {
    expect(() =>
      parseWithSchema(schema, { orgId: "org-a", quantity: "2" }, "input"),
    ).toThrow(expect.objectContaining({ code: "DOCUMENT_INVALID" }));
  });
});

describe("document ids", () => {
  it("rejects path traversal and separators", () => {
    const idSchema = documentIdSchema();
    for (const bad of ["", "a/b", "../x", "a b", "x".repeat(129), "é"]) {
      expect(idSchema.safeParse(bad).success).toBe(false);
    }
    for (const good of ["org-1", "A_b9", "x"]) {
      expect(idSchema.safeParse(good).success).toBe(true);
    }
  });

  it("trims bounded ids", () => {
    expect(boundedId(5).parse("  abc  ")).toBe("abc");
    expect(boundedId(5).safeParse("      ").success).toBe(false);
  });
});

describe("payload size", () => {
  it("rejects oversized payloads before they reach the database", () => {
    const big = { blob: "x".repeat(2000) };
    expect(() => assertPayloadSize(big, 1000, "document")).toThrow(
      expect.objectContaining({ code: "DOCUMENT_TOO_LARGE" }),
    );
  });

  it("accepts payloads within budget", () => {
    expect(() => assertPayloadSize({ blob: "ok" }, 1000, "document")).not.toThrow();
  });
});
