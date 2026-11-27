"use client";

import { useState, type ReactNode } from "react";
import { cn } from "@/lib/utils/cn";
import { triggerHaptic } from "@/lib/design/haptics";
import type { AurelithError } from "@/lib/domain/errors";
import { Button } from "./button";

export interface EmptyStateProps {
  icon?: ReactNode;
  title: string;
  description: string;
  action?: ReactNode;
  className?: string;
  compact?: boolean;
}

export function EmptyState({
  icon,
  title,
  description,
  action,
  className,
  compact = false,
}: EmptyStateProps) {
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center text-center",
        compact ? "gap-2 py-8" : "gap-3 py-14",
        className,
      )}
    >
      {icon === undefined ? null : (
        <span
          aria-hidden="true"
          className="mb-1 flex size-11 items-center justify-center rounded-md border border-line bg-surface-secondary text-ink-muted [&>svg]:size-5"
        >
          {icon}
        </span>
      )}
      <h3 className="text-heading text-ink">{title}</h3>
      <p className="max-w-md text-body text-ink-muted">{description}</p>
      {action === undefined ? null : <div className="mt-2">{action}</div>}
    </div>
  );
}

export interface ErrorStateProps {
  error: AurelithError;
  onRetry?: () => void | Promise<unknown>;
  className?: string;
  compact?: boolean;
}

/**
 * Renders the taxonomy entry: what happened, what to do, and whether retrying is
 * meaningful. The code is shown because operators quote it in support tickets.
 */
export function ErrorState({ error, onRetry, className, compact = false }: ErrorStateProps) {
  const retryable = error.retryable;
  const [retrying, setRetrying] = useState(false);

  const retry = async () => {
    if (!onRetry || retrying) return;
    triggerHaptic("warning");
    setRetrying(true);
    try {
      await onRetry();
    } finally {
      setRetrying(false);
    }
  };

  return (
    <div
      role="alert"
      className={cn(
        "flex flex-col gap-3 rounded-md border border-[var(--color-state-error-border)] bg-[var(--color-state-error-surface)]",
        compact ? "p-3" : "p-4",
        className,
      )}
    >
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-body font-semibold text-ink">{error.definition.title}</h3>
        <code className="rounded-xs border border-line bg-surface-secondary px-1.5 py-0.5 font-mono text-[11px] text-ink-muted">
          {error.code}
        </code>
      </div>
      <p className="text-body text-ink-secondary">{error.definition.explanation}</p>
      <p className="text-caption text-ink-muted">
        <span className="font-medium text-ink-secondary">Next step: </span>
        {error.definition.recovery}
      </p>
      {retryable && onRetry !== undefined ? (
        <div>
          <Button size="sm" variant="secondary" loading={retrying} onClick={retry}>
            Retry
          </Button>
        </div>
      ) : null}
    </div>
  );
}
