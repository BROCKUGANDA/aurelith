"use client";

import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import { cn } from "@/lib/utils/cn";
import type { ButtonVariant } from "./button";

export type IconButtonSize = "sm" | "md" | "lg";

const VARIANT_CLASSES: Readonly<Record<ButtonVariant, string>> = {
  primary: "bg-accent text-accent-fg hover:bg-accent-hover active:bg-accent-active",
  secondary: "border border-line bg-surface-secondary text-ink hover:bg-surface-elevated",
  ghost: "text-ink-secondary hover:bg-surface-secondary hover:text-ink",
  destructive: "bg-danger text-danger-fg hover:bg-danger-hover",
  link: "text-accent-ink hover:text-accent-ink",
};

const SIZE_CLASSES: Readonly<Record<IconButtonSize, string>> = {
  sm: "size-8 rounded-sm [&>svg]:size-4",
  md: "size-10 rounded-md [&>svg]:size-[18px]",
  lg: "size-12 rounded-lg [&>svg]:size-5",
};

export interface IconButtonProps
  extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "children" | "aria-label"> {
  /** Required: an icon-only control has no text, so the label is the name. */
  label: string;
  icon: ReactNode;
  variant?: ButtonVariant;
  size?: IconButtonSize;
}

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(
  { label, icon, variant = "ghost", size = "md", className, type = "button", ...rest },
  ref,
) {
  return (
    <button
      {...rest}
      ref={ref}
      type={type}
      aria-label={label}
      title={rest.title ?? label}
      className={cn(
        "inline-flex shrink-0 items-center justify-center transition-colors duration-fast disabled:cursor-not-allowed disabled:opacity-50",
        VARIANT_CLASSES[variant],
        SIZE_CLASSES[size],
        className,
      )}
    >
      {icon}
    </button>
  );
});
