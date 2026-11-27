"use client";

import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";
import { ChevronGlyph } from "@/components/glyphs";
import { cn } from "@/lib/utils/cn";
import { useDismiss } from "@/lib/hooks/use-dismiss";

export interface MenuItemDefinition {
  readonly id: string;
  readonly label: ReactNode;
  readonly description?: string;
  readonly icon?: ReactNode;
  readonly onSelect: () => void;
  readonly disabled?: boolean;
  readonly danger?: boolean;
  readonly checked?: boolean;
}

export interface MenuProps {
  /** Rendered inside the trigger button. */
  trigger: ReactNode;
  /** Accessible name for the trigger when the content is icon-only. */
  triggerLabel?: string;
  items: readonly MenuItemDefinition[];
  ariaLabel: string;
  align?: "start" | "end";
  className?: string;
  panelClassName?: string;
  showChevron?: boolean;
}

export function Menu({
  trigger,
  triggerLabel,
  items,
  ariaLabel,
  align = "start",
  className,
  panelClassName,
  showChevron = true,
}: MenuProps) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  const close = () => {
    setOpen(false);
    triggerRef.current?.focus();
  };

  useDismiss({ active: open, onDismiss: close, ref: containerRef });

  // Keyboard-first: opening moves focus into the menu so arrows work immediately.
  useEffect(() => {
    if (!open) return;
    const first = listRef.current?.querySelector<HTMLButtonElement>(
      '[role="menuitem"], [role="menuitemcheckbox"]',
    );
    first?.focus();
  }, [open]);

  const focusItem = (direction: 1 | -1, from: number) => {
    const buttons = listRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]');
    if (buttons === undefined || buttons.length === 0) return;
    let next = from;
    for (let step = 0; step < buttons.length; step += 1) {
      next = (next + direction + buttons.length) % buttons.length;
      const candidate = buttons[next];
      if (candidate !== undefined && !candidate.disabled) {
        candidate.focus();
        return;
      }
    }
  };

  const handleListKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const buttons = Array.from(
      listRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [],
    );
    const currentIndex = buttons.findIndex((button) => button === document.activeElement);

    if (event.key === "ArrowDown") {
      event.preventDefault();
      focusItem(1, currentIndex);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      focusItem(-1, currentIndex === -1 ? 0 : currentIndex);
    } else if (event.key === "Home") {
      event.preventDefault();
      focusItem(1, -1);
    } else if (event.key === "End") {
      event.preventDefault();
      focusItem(-1, 0);
    }
  };

  return (
    <div ref={containerRef} className={cn("relative", className)}>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            setOpen(true);
          }
        }}
        className="inline-flex h-10 w-full items-center justify-between gap-2 rounded-md border border-transparent px-2.5 text-label font-medium text-ink-secondary transition-colors duration-fast hover:border-line hover:bg-surface-secondary hover:text-ink"
      >
        <span className="flex min-w-0 items-center gap-2 truncate">
          {triggerLabel === undefined ? null : <span className="sr-only">{triggerLabel}: </span>}
          {trigger}
        </span>
        {showChevron ? (
          <ChevronGlyph
            size={16}
            className={cn(
              "shrink-0 text-ink-muted transition-transform duration-fast",
              open ? "rotate-[270deg]" : "rotate-90",
            )}
          />
        ) : null}
      </button>

      {open ? (
        <div
          ref={listRef}
          role="menu"
          aria-label={ariaLabel}
          onKeyDown={handleListKeyDown}
          className={cn(
            "absolute z-[var(--z-popover)] mt-1.5 min-w-full overflow-hidden rounded-md border border-line bg-surface-elevated p-1 shadow-lg",
            align === "end" ? "right-0" : "left-0",
            panelClassName,
          )}
        >
          {items.map((item) => (
            <button
              key={item.id}
              type="button"
              role={item.checked === undefined ? "menuitem" : "menuitemcheckbox"}
              disabled={item.disabled ?? false}
              aria-checked={item.checked}
              onClick={() => {
                item.onSelect();
                close();
              }}
              className={cn(
                "flex w-full items-start gap-2.5 rounded-sm px-2.5 py-2 text-left text-body transition-colors duration-fast",
                item.danger === true
                  ? "text-danger hover:bg-danger/10"
                  : "text-ink hover:bg-surface-secondary",
                item.disabled === true && "cursor-not-allowed opacity-50",
              )}
            >
              {item.icon === undefined ? null : (
                <span className="mt-0.5 shrink-0 text-ink-muted">{item.icon}</span>
              )}
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="truncate">{item.label}</span>
                {item.description === undefined ? null : (
                  <span className="text-caption text-ink-muted">{item.description}</span>
                )}
              </span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
