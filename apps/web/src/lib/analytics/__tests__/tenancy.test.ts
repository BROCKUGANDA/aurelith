import { describe, expect, it } from "vitest";
import { activeTenancyMetrics } from "../repository";

describe("platform active metric mapping", () => {
  it("reads active counts from tenancy rather than the absent active field", () => {
    expect(activeTenancyMetrics({ active: { organizations: 99 }, tenancy: { activeOrgs: 4, activeUsers: 17 } })).toEqual({ activeOrgs: 4, activeUsers: 17 });
  });

  it("does not invent zero when tenancy data is unavailable", () => {
    expect(activeTenancyMetrics({ tenancy: undefined })).toEqual({ activeOrgs: null, activeUsers: null });
  });
});
