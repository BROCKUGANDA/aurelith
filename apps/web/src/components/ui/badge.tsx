"use client";

import type { ReactNode } from "react";
import { cn } from "@/lib/utils/cn";

export type BadgeTone =
  | "neutral"
  | "accent"
  | "success"
  | "warning"
  | "danger"
  | "info"
  | "outline";

export type BadgeSize = "sm" | "md";

const TONE_CLASSES: Readonly<Record<BadgeTone, string>> = {
  neutral: "border-line bg-surface-secondary text-ink-secondary",
  accent: "border-transparent bg-accent/12 text-accent-ink",
  success:
    "border-[var(--color-state-success-border)] bg-[var(--color-state-success-surface)] text-[var(--color-state-success-foreground)]",
  warning:
    "border-[var(--color-state-warning-border)] bg-[var(--color-state-warning-surface)] text-[var(--color-state-warning-foreground)]",
  danger:
    "border-[var(--color-state-error-border)] bg-[var(--color-state-error-surface)] text-[var(--color-state-error-foreground)]",
  info: "border-[var(--color-state-information-border)] bg-[var(--color-state-information-surface)] text-[var(--color-state-information-foreground)]",
  outline: "border-line-strong bg-transparent text-ink-secondary",
};

export interface BadgeProps {
  children: ReactNode;
  tone?: BadgeTone;
  size?: BadgeSize;
  icon?: ReactNode;
  className?: string;
}

export function Badge({ children, tone = "neutral", size = "md", icon, className }: BadgeProps) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full border font-medium whitespace-nowrap",
        size === "sm" ? "h-5 px-2 text-[11px]" : "h-6 px-2.5 text-caption",
        TONE_CLASSES[tone],
        className,
      )}
    >
      {icon}
      {children}
    </span>
  );
}

const STATUS_TONES: Readonly<Record<string, BadgeTone>> = {
  active: "success",
  ready: "success",
  succeeded: "success",
  complete: "success",
  confirmed: "success",
  finalized: "success",
  verified: "success",
  done: "success",
  paid: "success",
  draft: "neutral",
  archived: "neutral",
  paused: "warning",
  pending: "warning",
  queued: "warning",
  processing: "warning",
  running: "warning",
  streaming: "warning",
  past_due: "warning",
  trialing: "info",
  invited: "info",
  scheduled: "info",
  failed: "danger",
  error: "danger",
  cancelled: "danger",
  rejected: "danger",
  suspended: "danger",
  expired: "danger",
  mismatch: "danger",
  blocked: "danger",
};

const STATUS_LABELS: Readonly<Record<string, string>> = {
  past_due: "Past due",
  requires_payment: "Awaiting payment",
  processing: "Processing",
};

export interface StatusBadgeProps {
  status: string;
  label?: string;
  className?: string;
}

export function StatusBadge({ status, label, className }: StatusBadgeProps) {
  const tone = STATUS_TONES[status] ?? "neutral";
  const text = label ?? STATUS_LABELS[status] ?? status.replaceAll("_", " ");
  const dotColor =
    tone === "success"
      ? "var(--color-state-success)"
      : tone === "warning"
        ? "var(--color-state-warning)"
        : tone === "danger"
          ? "var(--color-state-error)"
          : tone === "info"
            ? "var(--color-state-information)"
            : "var(--color-text-muted)";

  return (
    <Badge
      tone={tone}
      className={cn("capitalize", className)}
      icon={
        <span
          aria-hidden="true"
          className="size-1.5 rounded-full"
          style={{ backgroundColor: dotColor }}
        />
      }
    >
      {text}
    </Badge>
  );
}
