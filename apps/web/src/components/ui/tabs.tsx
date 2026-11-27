"use client";

import { useId, useRef, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from "react";
import { cn } from "@/lib/utils/cn";

export interface TabItem {
  readonly id: string;
  readonly label: ReactNode;
  readonly icon?: ReactNode;
  readonly disabled?: boolean;
  readonly badge?: ReactNode;
}

export interface TabsProps {
  items: readonly TabItem[];
  value: string;
  onValueChange: (id: string) => void;
  ariaLabel: string;
  className?: string;
  panelId?: string;
}

/**
 * ARIA tabs with roving tabindex: Arrow keys move between tabs, Home/End jump to
 * the edges, and only the selected tab is in the tab order.
 */
export function Tabs({
  items,
  value,
  onValueChange,
  ariaLabel,
  className,
  panelId,
}: TabsProps) {
  const baseId = useId();
  const listRef = useRef<HTMLDivElement | null>(null);

  const focusTab = (index: number) => {
    const buttons = listRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]');
    buttons?.[index]?.focus();
  };

  const enabledIndices = items
    .map((item, index) => (item.disabled === true ? -1 : index))
    .filter((index) => index >= 0);

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const currentIndex = items.findIndex((item) => item.id === value);
    if (currentIndex === -1) return;

    const position = enabledIndices.indexOf(currentIndex);
    if (position === -1) return;

    let nextPosition = position;
    if (event.key === "ArrowRight") nextPosition = (position + 1) % enabledIndices.length;
    else if (event.key === "ArrowLeft")
      nextPosition = (position - 1 + enabledIndices.length) % enabledIndices.length;
    else if (event.key === "Home") nextPosition = 0;
    else if (event.key === "End") nextPosition = enabledIndices.length - 1;
    else return;

    event.preventDefault();
    const nextIndex = enabledIndices[nextPosition];
    if (nextIndex === undefined) return;
    const nextItem = items[nextIndex];
    if (nextItem === undefined) return;
    onValueChange(nextItem.id);
    focusTab(nextIndex);
  };

  return (
    <div
      ref={listRef}
      role="tablist"
      aria-label={ariaLabel}
      onKeyDown={handleKeyDown}
      className={cn(
        "flex items-center gap-1 overflow-x-auto border-b border-line-subtle hide-scrollbar",
        className,
      )}
    >
      {items.map((item) => {
        const selected = item.id === value;
        return (
          <button
            key={item.id}
            id={`${baseId}-tab-${item.id}`}
            type="button"
            role="tab"
            aria-selected={selected}
            aria-controls={panelId}
            tabIndex={selected ? 0 : -1}
            disabled={item.disabled ?? false}
            onClick={() => onValueChange(item.id)}
            className={cn(
              "inline-flex shrink-0 items-center gap-2 border-b-2 px-3 py-2.5 text-label font-medium transition-colors duration-fast",
              selected
                ? "border-accent text-ink"
                : "border-transparent text-ink-muted hover:border-line-strong hover:text-ink-secondary",
              item.disabled === true && "cursor-not-allowed opacity-50",
            )}
          >
            {item.icon}
            {item.label}
            {item.badge}
          </button>
        );
      })}
    </div>
  );
}
