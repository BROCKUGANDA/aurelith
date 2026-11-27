"use client";

import { useId, useRef, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils/cn";
import { useDismiss } from "@/lib/hooks/use-dismiss";

export interface TooltipProps {
  content: ReactNode;
  children: ReactNode;
  side?: "top" | "bottom";
  delayMs?: number;
  className?: string;
}

/** Hover/focus tooltip. Implemented locally: no portal, no layout thrash. */
export function Tooltip({ content, children, side = "top", delayMs = 260, className }: TooltipProps) {
  const [visible, setVisible] = useState(false);
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const id = useId();

  const schedule = (delay: number, next: boolean) => {
    clearTimeout(timeoutRef.current);
    timeoutRef.current = setTimeout(() => setVisible(next), delay);
  };

  return (
    <span
      className={cn("relative inline-flex", className)}
      onPointerEnter={() => schedule(delayMs, true)}
      onPointerLeave={() => schedule(80, false)}
      onFocus={() => setVisible(true)}
      onBlur={() => schedule(80, false)}
      onKeyDown={(event) => {
        if (event.key === "Escape") setVisible(false);
      }}
      aria-describedby={visible ? id : undefined}
    >
      {children}
      {visible ? (
        <span
          id={id}
          role="tooltip"
          className={cn(
            "pointer-events-none absolute left-1/2 z-[var(--z-tooltip)] w-max max-w-64 -translate-x-1/2 rounded-sm border border-line bg-[var(--color-tooltip-background)] px-2 py-1 text-caption text-[var(--color-tooltip-foreground)] shadow-md",
            side === "top" ? "bottom-[calc(100%+6px)]" : "top-[calc(100%+6px)]",
          )}
        >
          {content}
        </span>
      ) : null}
    </span>
  );
}

export interface PopoverProps {
  trigger: ReactNode;
  children: ReactNode;
  ariaLabel: string;
  align?: "start" | "end";
  className?: string;
  panelClassName?: string;
}

export function Popover({
  trigger,
  children,
  ariaLabel,
  align = "start",
  className,
  panelClassName,
}: PopoverProps) {
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);

  useDismiss({
    active: open,
    onDismiss: () => {
      setOpen(false);
      triggerRef.current?.focus();
    },
    ref: containerRef,
  });

  return (
    <div ref={containerRef} className={cn("relative inline-flex", className)}>
      <button
        ref={triggerRef}
        type="button"
        aria-label={ariaLabel}
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((value) => !value)}
        className="inline-flex items-center gap-2 rounded-md text-label text-ink-secondary transition-colors duration-fast hover:text-ink"
      >
        {trigger}
      </button>
      {open ? (
        <div
          role="dialog"
          aria-label={ariaLabel}
          className={cn(
            "absolute top-[calc(100%+8px)] z-[var(--z-popover)] w-72 rounded-md border border-line bg-surface-elevated p-3 shadow-lg",
            align === "end" ? "right-0" : "left-0",
            panelClassName,
          )}
        >
          {children}
        </div>
      ) : null}
    </div>
  );
}
