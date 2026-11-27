import { describe, expect, it } from "vitest";
import {
  NOT_DECLARED,
  compareSelectionError,
  comparisonRows,
  groupProfilesByProvider,
  type ModelProfile,
} from "@/lib/models/registry";

function profile(overrides: Partial<ModelProfile> & Pick<ModelProfile, "id" | "provider">): ModelProfile {
  return {
    modalities: ["text"],
    contextLimitTokens: 1_048_576,
    capabilities: ["text_generation"],
    executionEnvironment: "cloud",
    costClass: "standard",
    deprecated: false,
    available: true,
    ...overrides,
  };
}

const PROFILES: readonly ModelProfile[] = [
  profile({ id: "gemini-nano", provider: "on-device", executionEnvironment: "on-device", contextLimitTokens: null }),
  profile({ id: "gemini-3.8-flash", provider: "vertex" }),
  profile({
    id: "gemini-1.5-flash",
    provider: "vertex",
    deprecated: true,
    available: false,
    unavailableReason: "model_retired",
  }),
  profile({ id: "gemini-3.5-flash-lite", provider: "firebase-ai-logic", available: false, unavailableReason: "provider_not_wired" }),
];

describe("registry grouping", () => {
  it("orders providers by the registry enum and sorts ids inside a group", () => {
    const groups = groupProfilesByProvider(PROFILES);
    expect(groups.map((group) => group.provider)).toEqual(["firebase-ai-logic", "vertex", "on-device"]);
    expect(groups[1]?.profiles.map((entry) => entry.id)).toEqual(["gemini-1.5-flash", "gemini-3.8-flash"]);
  });

  it("omits providers with no profiles", () => {
    const groups = groupProfilesByProvider([profile({ id: "a", provider: "vertex" })]);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.provider).toBe("vertex");
  });
});

describe("comparison projection", () => {
  it("projects only declared attributes and says not declared for a null limit", () => {
    const selected = [PROFILES[1]!, PROFILES[0]!];
    const rows = comparisonRows(selected);
    const byLabel = Object.fromEntries(rows.map((row) => [row.label, row.values]));

    expect(byLabel["Context limit"]?.["gemini-nano"]).toBe(NOT_DECLARED);
    expect(byLabel["Context limit"]?.["gemini-3.8-flash"]).toBe("1,048,576 tokens");
    expect(byLabel["Modalities"]?.["gemini-3.8-flash"]).toBe("text");
    expect(byLabel["Unavailable reason"]?.["gemini-3.8-flash"]).toBe("—");
    expect(byLabel["Unavailable reason"]?.["gemini-nano"]).toBe("—");
  });

  it("carries the unavailable reason verbatim", () => {
    const rows = comparisonRows([PROFILES[2]!, PROFILES[3]!]);
    const reasons = rows.find((row) => row.label === "Unavailable reason")?.values;
    expect(reasons?.["gemini-1.5-flash"]).toBe("model_retired");
    expect(reasons?.["gemini-3.5-flash-lite"]).toBe("provider_not_wired");
  });

  it("never adds a measured metric row", () => {
    const labels = comparisonRows(PROFILES).map((row) => row.label.toLowerCase());
    for (const forbidden of ["latency", "throughput", "tokens per second", "price", "benchmark", "score"]) {
      expect(labels.some((label) => label.includes(forbidden))).toBe(false);
    }
  });

  it("bounds the selection at 2–4 models", () => {
    expect(compareSelectionError([PROFILES[0]!])).toBe("Select at least two models.");
    expect(compareSelectionError([PROFILES[0]!, PROFILES[1]!])).toBeNull();
    expect(compareSelectionError(PROFILES)).toBeNull();
    expect(compareSelectionError([...PROFILES, PROFILES[0]!])).toBe("Select at most four models.");
  });
});
