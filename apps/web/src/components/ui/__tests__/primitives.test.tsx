import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Button } from "@/components/ui/button";
import { ExecutionIndicator, resolveExecutionState } from "@/components/ui/indicators";
import { Toggle } from "@/components/ui/checkbox";
import { ErrorState } from "@/components/ui/empty-state";
import { AurelithError } from "@/lib/domain/errors";

const available = {
  local: {
    available: false,
    source: "local" as const,
    reason: "No runtime",
    code: "LOCAL_MODEL_NOT_READY" as const,
  },
  cloud: { available: true, source: "cloud" as const, reason: "Configured", code: null },
};

describe("Button", () => {
  it("blocks activation and reports busy while loading", async () => {
    const user = userEvent.setup();
    let clicks = 0;
    render(
      <Button loading onClick={() => (clicks += 1)}>
        Send
      </Button>,
    );

    const button = screen.getByRole("button", { name: /send/i });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute("aria-busy", "true");
    await user.click(button);
    expect(clicks).toBe(0);
  });

  it("keeps an accessible name and forwards variant classes", () => {
    render(<Button variant="destructive">Delete</Button>);
    const button = screen.getByRole("button", { name: "Delete" });
    expect(button.className).toContain("bg-danger");
  });
});

describe("ErrorState", () => {
  it("offers retry only for a retryable error and waits for the action", async () => {
    const user = userEvent.setup();
    let resolveRetry!: () => void;
    const onRetry = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveRetry = resolve;
        }),
    );
    const { rerender } = render(
      <ErrorState error={new AurelithError("MODEL_UNAVAILABLE")} onRetry={onRetry} />,
    );
    const retry = screen.getByRole("button", { name: "Retry" });
    await user.click(retry);
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(retry).toBeDisabled();
    resolveRetry();
    rerender(<ErrorState error={new AurelithError("AUTH_DENIED")} onRetry={onRetry} />);
    expect(screen.queryByRole("button", { name: "Retry" })).not.toBeInTheDocument();
  });
});

describe("Toggle", () => {
  it("exposes switch semantics and toggles", async () => {
    const user = userEvent.setup();
    let value = false;
    const { rerender } = render(
      <Toggle
        checked={value}
        onCheckedChange={(next) => {
          value = next;
        }}
        label="Local only"
      />,
    );

    const switchControl = screen.getByRole("switch", { name: "Local only" });
    expect(switchControl).toHaveAttribute("aria-checked", "false");
    await user.click(switchControl);
    expect(value).toBe(true);

    rerender(
      <Toggle
        checked={value}
        onCheckedChange={(next) => {
          value = next;
        }}
        label="Local only"
      />,
    );
    expect(screen.getByRole("switch", { name: "Local only" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
  });
});

describe("execution indication", () => {
  it("reports hybrid routing to cloud when local is unavailable", () => {
    const resolved = resolveExecutionState("hybrid", available);
    expect(resolved.state).toBe("cloud");
    expect(resolved.detail).toContain("No runtime");
  });

  it("reports unavailable when neither backend can serve", () => {
    const resolved = resolveExecutionState("hybrid", {
      local: available.local,
      cloud: {
        available: false,
        source: "cloud",
        reason: "Not configured",
        code: "CLOUD_MODEL_UNAVAILABLE",
      },
    });
    expect(resolved.state).toBe("unavailable");
    expect(resolved.label).toContain("unavailable");
  });

  it("renders an accessible label describing the reason", () => {
    render(<ExecutionIndicator mode="cloud" availability={available} />);
    const chip = screen.getByLabelText(/Execution mode: Cloud/);
    expect(chip).toBeInTheDocument();
  });
});
