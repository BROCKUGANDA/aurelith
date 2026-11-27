"use client";

import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from "react";
import { Loader2 } from "lucide-react";
import { cn } from "@/lib/utils/cn";

export type ButtonVariant = "primary" | "secondary" | "ghost" | "destructive" | "link";
export type ButtonSize = "sm" | "md" | "lg";

const VARIANT_CLASSES: Readonly<Record<ButtonVariant, string>> = {
  primary:
    "bg-accent text-accent-fg shadow-xs hover:bg-accent-hover active:bg-accent-active disabled:bg-accent-muted disabled:text-ink-muted",
  secondary:
    "border border-line bg-surface-secondary text-ink hover:border-line-strong hover:bg-surface-elevated disabled:border-line-subtle disabled:text-ink-muted",
  ghost:
    "text-ink-secondary hover:bg-surface-secondary hover:text-ink active:bg-surface-elevated disabled:text-ink-muted",
  destructive:
    "bg-danger text-danger-fg hover:bg-danger-hover active:opacity-90 disabled:bg-danger/50 disabled:text-ink-muted",
  link: "h-auto px-0 text-accent-ink underline-offset-4 hover:text-accent-ink hover:underline disabled:text-ink-muted",
};

const SIZE_CLASSES: Readonly<Record<ButtonSize, string>> = {
  sm: "h-8 gap-1.5 rounded-sm px-3 text-label",
  md: "h-10 gap-2 rounded-md px-4 text-label",
  lg: "h-12 gap-2 rounded-lg px-6 text-body",
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** Shows a spinner, keeps the label, blocks activation. */
  loading?: boolean;
  leadingIcon?: ReactNode;
  trailingIcon?: ReactNode;
  fullWidth?: boolean;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant = "primary",
    size = "md",
    loading = false,
    leadingIcon,
    trailingIcon,
    fullWidth = false,
    className,
    children,
    disabled = false,
    type = "button",
    ...rest
  },
  ref,
) {
  return (
    <button
      {...rest}
      ref={ref}
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      data-loading={loading ? "true" : undefined}
      className={cn(
        "inline-flex select-none items-center justify-center font-medium whitespace-nowrap transition-colors duration-fast disabled:cursor-not-allowed",
        VARIANT_CLASSES[variant],
        SIZE_CLASSES[size],
        fullWidth && "w-full",
        className,
      )}
    >
      {loading ? (
        <Loader2 aria-hidden="true" className="size-4 shrink-0 animate-spin" />
      ) : (
        leadingIcon
      )}
      {children}
      {loading ? null : trailingIcon}
    </button>
  );
});
