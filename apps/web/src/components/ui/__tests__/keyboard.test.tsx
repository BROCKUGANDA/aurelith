import { describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Tabs } from "@/components/ui/tabs";
import { Menu } from "@/components/ui/menu";

describe("Tabs keyboard contract", () => {
  function setup() {
    const onValueChange = vi.fn();
    function Harness() {
      const [value, setValue] = useState("one");
      return (
        <Tabs
          ariaLabel="Sections"
          value={value}
          onValueChange={(next) => {
            onValueChange(next);
            setValue(next);
          }}
          items={[
            { id: "one", label: "One" },
            { id: "two", label: "Two" },
            { id: "three", label: "Three" },
            { id: "disabled", label: "Disabled", disabled: true },
          ]}
        />
      );
    }
    render(<Harness />);
    return { onValueChange };
  }

  it("is a tablist with roving tabindex", () => {
    setup();
    expect(screen.getByRole("tablist", { name: "Sections" })).toBeInTheDocument();
    const tabs = screen.getAllByRole("tab");
    expect(tabs[0]).toHaveAttribute("tabindex", "0");
    expect(tabs[1]).toHaveAttribute("tabindex", "-1");
    expect(tabs[0]).toHaveAttribute("aria-selected", "true");
  });

  it("moves selection with ArrowRight and wraps, skipping disabled tabs", async () => {
    const user = userEvent.setup();
    const { onValueChange } = setup();
    const tabs = screen.getAllByRole("tab");

    tabs[0]?.focus();
    await user.keyboard("{ArrowRight}");
    expect(onValueChange).toHaveBeenLastCalledWith("two");

    await user.keyboard("{ArrowRight}");
    expect(onValueChange).toHaveBeenLastCalledWith("three");

    // Disabled is skipped, so the next right lands back on "one".
    await user.keyboard("{ArrowRight}");
    expect(onValueChange).toHaveBeenLastCalledWith("one");
  });

  it("supports Home and End", async () => {
    const user = userEvent.setup();
    const { onValueChange } = setup();
    screen.getAllByRole("tab")[0]?.focus();

    await user.keyboard("{End}");
    expect(onValueChange).toHaveBeenLastCalledWith("three");

    await user.keyboard("{Home}");
    expect(onValueChange).toHaveBeenLastCalledWith("one");
  });
});

describe("Menu keyboard contract", () => {
  it("opens from ArrowDown, focuses the first item, moves with arrows and closes on Escape", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(
      <Menu
        ariaLabel="Actions"
        triggerLabel="Actions"
        trigger={<span>Actions</span>}
        items={[
          { id: "first", label: "First", onSelect },
          { id: "second", label: "Second", onSelect },
        ]}
      />,
    );

    const trigger = screen.getByRole("button", { name: /Actions/ });
    trigger.focus();
    await user.keyboard("{ArrowDown}");

    expect(trigger).toHaveAttribute("aria-expanded", "true");
    const items = screen.getAllByRole("menuitem");
    expect(items).toHaveLength(2);
    expect(document.activeElement).toBe(items[0]);

    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(items[1]);

    await user.keyboard("{ArrowUp}");
    expect(document.activeElement).toBe(items[0]);

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(document.activeElement).toBe(trigger);
  });
});
