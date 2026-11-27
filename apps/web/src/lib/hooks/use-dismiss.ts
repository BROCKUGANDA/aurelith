"use client";

import { useEffect, type RefObject } from "react";

interface DismissOptions {
  active: boolean;
  onDismiss: () => void;
  ref: RefObject<HTMLElement | null>;
  closeOnOutsideClick?: boolean;
  closeOnEscape?: boolean;
}

/**
 * Overlay dismissal contract shared by menu, popover, dialog and drawer:
 * pointer-down outside the panel, or Escape, closes it.
 */
export function useDismiss({
  active,
  onDismiss,
  ref,
  closeOnOutsideClick = true,
  closeOnEscape = true,
}: DismissOptions): void {
  useEffect(() => {
    if (!active) return;

    const handlePointerDown = (event: PointerEvent) => {
      const node = ref.current;
      if (node !== null && event.target instanceof Node && node.contains(event.target)) return;
      onDismiss();
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      onDismiss();
    };

    if (closeOnOutsideClick) {
      document.addEventListener("pointerdown", handlePointerDown, true);
    }
    if (closeOnEscape) {
      document.addEventListener("keydown", handleKeyDown, true);
    }

    return () => {
      document.removeEventListener("pointerdown", handlePointerDown, true);
      document.removeEventListener("keydown", handleKeyDown, true);
    };
  }, [active, closeOnEscape, closeOnOutsideClick, onDismiss, ref]);
}
