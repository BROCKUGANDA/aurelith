import { describe, expect, it } from "vitest";
import { queryKeys, QUERY_KEY_ROOTS } from "@/lib/data/query-keys";

describe("query key registry", () => {
  it("puts the org id in the second slot of every tenant key", () => {
    const tenantBuilders = [
      queryKeys.tasks("org_a"),
      queryKeys.tasksForProject("org_a", "proj_1"),
      queryKeys.projects("org_a"),
      queryKeys.project("org_a", "proj_1"),
      queryKeys.projectMembers("org_a", "proj_1"),
      queryKeys.shares("org_a", "col_1"),
      queryKeys.integrations("org_a"),
      queryKeys.workflows("org_a"),
      queryKeys.workflow("org_a", "wf_1"),
    ];
    for (const key of tenantBuilders) {
      expect(key[0]).toBe("org");
      expect(key[1]).toBe("org_a");
    }
  });

  it("derives different keys for different filters", () => {
    expect(queryKeys.tasks("org_a")).not.toEqual(queryKeys.tasksForProject("org_a", "proj_1"));
    expect(queryKeys.project("org_a", "proj_1")).not.toEqual(queryKeys.project("org_a", "proj_2"));
  });

  it("registers only account or tenant roots", () => {
    expect([...QUERY_KEY_ROOTS]).toEqual(["org", "org-admin", "user", "admin"]);
  });
});
