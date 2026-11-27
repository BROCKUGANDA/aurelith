import { Loader2 } from "lucide-react";
import { cn } from "@/lib/utils/cn";

export type ProgressTone = "accent" | "success" | "warning" | "danger";

const TONE_COLORS: Readonly<Record<ProgressTone, string>> = {
  accent: "var(--color-action-primary)",
  success: "var(--color-state-success)",
  warning: "var(--color-state-warning)",
  danger: "var(--color-state-error)",
};

export interface ProgressProps {
  label: string;
  /** Omit (or pass null) for an indeterminate bar. */
  value?: number | null;
  max?: number;
  tone?: ProgressTone;
  showValue?: boolean;
  className?: string;
  size?: "sm" | "md";
}

export function Progress({
  label,
  value,
  max = 100,
  tone = "accent",
  showValue = false,
  className,
  size = "md",
}: ProgressProps) {
  const indeterminate = value === undefined || value === null;
  const safeMax = max <= 0 ? 100 : max;
  const clamped = indeterminate ? 0 : Math.min(Math.max(value, 0), safeMax);
  const percentage = indeterminate ? 0 : Math.round((clamped / safeMax) * 100);

  return (
    <div className={cn("flex w-full flex-col gap-1.5", className)}>
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-caption text-ink-muted">{label}</span>
        {showValue && !indeterminate ? (
          <span className="font-mono text-caption tabular-nums text-ink-secondary">
            {percentage}%
          </span>
        ) : null}
      </div>
      <div
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={safeMax}
        aria-valuenow={indeterminate ? undefined : clamped}
        aria-valuetext={indeterminate ? "In progress" : `${percentage}%`}
        className={cn(
          "relative w-full overflow-hidden rounded-full bg-surface-secondary",
          size === "sm" ? "h-1" : "h-1.5",
        )}
      >
        {indeterminate ? (
          <span className="absolute inset-y-0 w-1/3 animate-shimmer rounded-full" style={{ backgroundColor: TONE_COLORS[tone] }} />
        ) : (
          <span
            className="block h-full rounded-full transition-[width] duration-standard ease-standard"
            style={{ width: `${percentage}%`, backgroundColor: TONE_COLORS[tone] }}
          />
        )}
      </div>
    </div>
  );
}

export interface SpinnerProps {
  label?: string;
  size?: "sm" | "md" | "lg";
  className?: string;
}

const SPINNER_SIZES: Readonly<Record<NonNullable<SpinnerProps["size"]>, string>> = {
  sm: "size-3.5",
  md: "size-5",
  lg: "size-8",
};

export function Spinner({ label = "Loading", size = "md", className }: SpinnerProps) {
  return (
    <span role="status" aria-label={label} className={cn("inline-flex", className)}>
      <Loader2 aria-hidden="true" className={cn("animate-spin text-ink-muted", SPINNER_SIZES[size])} />
      <span className="sr-only">{label}</span>
    </span>
  );
}
