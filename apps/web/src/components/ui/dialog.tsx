"use client";

import { useEffect, useId, useRef, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { CloseGlyph } from "@/components/glyphs";
import { cn } from "@/lib/utils/cn";
import { useDismiss } from "@/lib/hooks/use-dismiss";
import { useFocusTrap } from "@/lib/hooks/use-focus-trap";
import { useMounted } from "@/lib/hooks/use-mounted";
import { IconButton } from "./icon-button";

export type DialogSize = "sm" | "md" | "lg" | "xl";

const SIZE_CLASSES: Readonly<Record<DialogSize, string>> = {
  sm: "sm:max-w-[380px]",
  md: "sm:max-w-[520px]",
  lg: "sm:max-w-[720px]",
  xl: "sm:max-w-[960px]",
};

export interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  children?: ReactNode;
  footer?: ReactNode;
  size?: DialogSize;
  /** When false, Escape and backdrop clicks are ignored (explicit decision). */
  dismissible?: boolean;
  /** Overrides the default initial focus (the close button). */
  initialFocusRef?: RefObject<HTMLElement | null>;
}

export function Dialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
  size = "md",
  dismissible = true,
  initialFocusRef,
}: DialogProps) {
  const titleId = useId();
  const descriptionId = useId();
  const panelRef = useRef<HTMLDivElement | null>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const mounted = useMounted();

  useFocusTrap(panelRef, open, initialFocusRef ?? closeRef);
  useDismiss({
    active: open && dismissible,
    onDismiss: () => onOpenChange(false),
    ref: panelRef,
    closeOnOutsideClick: true,
    closeOnEscape: true,
  });

  useEffect(() => {
    if (!open) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, [open]);

  if (!open || !mounted) return null;

  return createPortal(
    <div className="fixed inset-0 z-[var(--z-modal)] flex items-end justify-center sm:items-center sm:p-6">
      <div aria-hidden="true" className="absolute inset-0 bg-[var(--color-dialog-backdrop)]" />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description === undefined ? undefined : descriptionId}
        tabIndex={-1}
        className={cn(
          "relative flex max-h-[92dvh] w-full flex-col overflow-hidden rounded-t-2xl border border-line bg-surface-elevated shadow-xl outline-none sm:rounded-xl",
          SIZE_CLASSES[size],
        )}
      >
        <div className="flex items-start justify-between gap-4 border-b border-line-subtle px-5 py-4">
          <div className="flex flex-col gap-1">
            <h2 id={titleId} className="text-heading text-ink">
              {title}
            </h2>
            {description === undefined ? null : (
              <p id={descriptionId} className="text-body text-ink-muted">
                {description}
              </p>
            )}
          </div>
          {dismissible ? (
            <IconButton
              ref={closeRef}
              label="Close dialog"
              size="sm"
              icon={<CloseGlyph size={16} />}
              onClick={() => onOpenChange(false)}
            />
          ) : null}
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4">{children}</div>

        {footer === undefined ? null : (
          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line-subtle bg-surface-secondary/60 px-5 py-3">
            {footer}
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}

export type DrawerSide = "left" | "right";

export interface DrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  side?: DrawerSide;
  children: ReactNode;
  footer?: ReactNode;
  widthClassName?: string;
}

export function Drawer({
  open,
  onOpenChange,
  title,
  description,
  side = "right",
  children,
  footer,
  widthClassName = "sm:max-w-md",
}: DrawerProps) {
  const titleId = useId();
  const descriptionId = useId();
  const panelRef = useRef<HTMLDivElement | null>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const mounted = useMounted();

  useFocusTrap(panelRef, open, closeRef);
  useDismiss({
    active: open,
    onDismiss: () => onOpenChange(false),
    ref: panelRef,
  });

  useEffect(() => {
    if (!open) return;
    const previous = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previous;
    };
  }, [open]);

  if (!open || !mounted) return null;

  return createPortal(
    <div className="fixed inset-0 z-[var(--z-modal)]">
      <div aria-hidden="true" className="absolute inset-0 bg-[var(--color-dialog-backdrop)]" />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description === undefined ? undefined : descriptionId}
        tabIndex={-1}
        className={cn(
          "absolute inset-y-0 flex w-full flex-col border-line bg-surface-elevated shadow-xl outline-none",
          side === "left" ? "left-0 border-r" : "right-0 border-l",
          widthClassName,
        )}
      >
        <div className="flex items-start justify-between gap-4 border-b border-line-subtle px-5 py-4">
          <div className="flex flex-col gap-1">
            <h2 id={titleId} className="text-heading text-ink">
              {title}
            </h2>
            {description === undefined ? null : (
              <p id={descriptionId} className="text-caption text-ink-muted">
                {description}
              </p>
            )}
          </div>
          <IconButton
            ref={closeRef}
            label="Close panel"
            size="sm"
            icon={<CloseGlyph size={16} />}
            onClick={() => onOpenChange(false)}
          />
        </div>
        <div className="flex-1 overflow-y-auto px-5 py-4">{children}</div>
        {footer === undefined ? null : (
          <div className="border-t border-line-subtle px-5 py-3">{footer}</div>
        )}
      </div>
    </div>,
    document.body,
  );
}
