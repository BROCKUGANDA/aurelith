import { describe, expect, it } from "vitest";
import { formatAdminValue } from "../admin-collection-table";

describe("platform collection formatting", () => {
  it("keeps missing values distinct from zero and false", () => {
    expect(formatAdminValue(undefined)).toBe("—");
    expect(formatAdminValue(null)).toBe("—");
    expect(formatAdminValue(0)).toBe("0");
    expect(formatAdminValue(false)).toBe("false");
  });

  it("formats dates and bounded structured values without leaking objects", () => {
    expect(formatAdminValue(new Date("2026-01-02T03:04:05Z"))).toBe("2026-01-02T03:04:05.000Z");
    expect(formatAdminValue({ status: "active" })).toBe('{"status":"active"}');
    expect(formatAdminValue(["a", "b"])).toBe("a, b");
  });
});
