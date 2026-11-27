/** Retrieval egress aggregation: unresolvable is local-only, never cloud. */
import { describe, expect, it } from "vitest";
import {
  COLLECTION_EGRESS_POLICIES,
  EGRESS_UNRESOLVED_REASON,
  MAX_UNRESOLVED_COLLECTION_IDS,
  aggregateRetrievalEgress,
  isCollectionEgressPolicy,
} from "../../src/knowledge/retrieve";

describe("isCollectionEgressPolicy", () => {
  it("accepts exactly the documented policies", () => {
    expect(COLLECTION_EGRESS_POLICIES).toEqual(["local-only", "allow-cloud"]);
    expect(isCollectionEgressPolicy("local-only")).toBe(true);
    expect(isCollectionEgressPolicy("allow-cloud")).toBe(true);
  });

  it("rejects absent, empty and unknown values instead of defaulting", () => {
    for (const value of [undefined, null, "", "allow_cloud", "private-restricted", true, 1]) {
      expect(isCollectionEgressPolicy(value)).toBe(false);
    }
  });
});

describe("aggregateRetrievalEgress", () => {
  it("reports local-only for an empty result set (nothing may egress)", () => {
    expect(aggregateRetrievalEgress([])).toEqual({
      egress: "local-only",
      egressUnresolved: false,
      unresolvedCollectionIds: [],
    });
  });

  it("reports allow-cloud only when every contributing collection allows it", () => {
    expect(
      aggregateRetrievalEgress([
        { collectionId: "col-a", egress: "allow-cloud" },
        { collectionId: "col-b", egress: "allow-cloud" },
      ]),
    ).toEqual({ egress: "allow-cloud", egressUnresolved: false, unresolvedCollectionIds: [] });
  });

  it("reports local-only when any contributing collection is local-only", () => {
    expect(
      aggregateRetrievalEgress([
        { collectionId: "col-a", egress: "allow-cloud" },
        { collectionId: "col-b", egress: "local-only" },
      ]),
    ).toEqual({ egress: "local-only", egressUnresolved: false, unresolvedCollectionIds: [] });
  });

  it("treats an unknown policy as unresolved: local-only plus the collection id", () => {
    expect(
      aggregateRetrievalEgress([
        { collectionId: "col-a", egress: "allow-cloud" },
        { collectionId: "col-missing" },
      ]),
    ).toEqual({
      egress: "local-only",
      egressUnresolved: true,
      egressReason: EGRESS_UNRESOLVED_REASON,
      unresolvedCollectionIds: ["col-missing"],
    });
  });

  it("treats a chunk without a collectionId as unresolved with no id to name", () => {
    expect(aggregateRetrievalEgress([{ collectionId: "col-a", egress: "allow-cloud" }, {}])).toEqual({
      egress: "local-only",
      egressUnresolved: true,
      egressReason: EGRESS_UNRESOLVED_REASON,
      unresolvedCollectionIds: [],
    });
  });

  it("dedupes and bounds the unresolved collection list", () => {
    const results = [
      ...Array.from({ length: 25 }, (_, index) => ({ collectionId: `col-${String(index).padStart(2, "0")}` })),
      { collectionId: "col-00" },
    ];
    const summary = aggregateRetrievalEgress(results);
    expect(summary.egressUnresolved).toBe(true);
    expect(summary.unresolvedCollectionIds).toHaveLength(MAX_UNRESOLVED_COLLECTION_IDS);
    expect(summary.unresolvedCollectionIds[0]).toBe("col-00");
    expect(new Set(summary.unresolvedCollectionIds).size).toBe(MAX_UNRESOLVED_COLLECTION_IDS);
    expect([...summary.unresolvedCollectionIds].sort()).toEqual([...summary.unresolvedCollectionIds]);
  });
});
