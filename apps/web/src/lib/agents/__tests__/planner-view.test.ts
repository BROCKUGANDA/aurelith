import { describe, expect, it } from "vitest";
import { plannerModeLabel, validatePlannerSelection } from "@/lib/agents/planner-view";

describe("planner selection", () => {
  it("labels caller planning honestly", () => {
    expect(plannerModeLabel({ mode: "caller", modelId: "" })).toBe("Caller-supplied plan");
  });

  it("requires a model id for model planning", () => {
    expect(validatePlannerSelection({ mode: "model", modelId: "" })).toBe(
      "Enter the server-configured model ID for model planning.",
    );
    expect(validatePlannerSelection({ mode: "model", modelId: "gemini-2.5-flash" })).toBeNull();
  });

  it("does not present caller mode as model output", () => {
    expect(validatePlannerSelection({ mode: "caller", modelId: "ignored" })).toBeNull();
  });
});
