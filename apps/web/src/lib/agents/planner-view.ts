export interface PlannerSelection {
  readonly mode: "caller" | "model";
  readonly modelId: string;
}

export function plannerModeLabel(selection: PlannerSelection): string {
  return selection.mode === "model"
    ? `Model planning · ${selection.modelId}`
    : "Caller-supplied plan";
}

export function validatePlannerSelection(selection: PlannerSelection): string | null {
  if (selection.mode === "model" && selection.modelId.trim().length === 0) {
    return "Enter the server-configured model ID for model planning.";
  }
  return null;
}
