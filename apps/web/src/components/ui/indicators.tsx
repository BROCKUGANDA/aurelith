"use client";

import type { ComponentType, SVGProps } from "react";
import {
  CloudInferenceGlyph,
  ExecutorGlyph,
  HybridExecutionGlyph,
  LocalInferenceGlyph,
  RestrictedAccessGlyph,
} from "@/components/glyphs";
import type { ExecutionMode } from "@/lib/domain/schemas";
import type { Availability } from "@/lib/inference/types";
import { cn } from "@/lib/utils/cn";
import { Tooltip } from "./tooltip";

export type ExecutionState = "local" | "cloud" | "hybrid" | "unavailable";

export interface ResolvedExecution {
  readonly state: ExecutionState;
  readonly label: string;
  readonly detail: string;
}

type GlyphIcon = ComponentType<SVGProps<SVGSVGElement> & { size?: number; title?: string }>;

/**
 * Pure state resolution shared by the indicator and the router badge. Nothing is
 * assumed: when availability has not been measured, the detail says so and the
 * requested mode is shown, not a capability claim.
 */
export function resolveExecutionState(
  mode: ExecutionMode,
  availability?: { local: Availability; cloud: Availability },
): ResolvedExecution {
  if (availability === undefined) {
    if (mode === "local") {
      return { state: "local", label: "Local", detail: "Local availability has not been checked yet." };
    }
    if (mode === "cloud") {
      return { state: "cloud", label: "Cloud", detail: "Cloud availability has not been checked yet." };
    }
    return {
      state: "hybrid",
      label: "Hybrid",
      detail: "Hybrid requested: local is preferred when a runtime is present, otherwise cloud.",
    };
  }

  const { local, cloud } = availability;

  if (mode === "local") {
    return local.available
      ? { state: "local", label: "Local", detail: local.reason }
      : { state: "unavailable", label: "Local unavailable", detail: local.reason };
  }

  if (mode === "cloud") {
    return cloud.available
      ? { state: "cloud", label: "Cloud", detail: cloud.reason }
      : { state: "unavailable", label: "Cloud unavailable", detail: cloud.reason };
  }

  if (local.available && cloud.available) {
    return {
      state: "hybrid",
      label: "Hybrid",
      detail: `Local runtime present and cloud configured. Local: ${local.reason}`,
    };
  }
  if (cloud.available) {
    return {
      state: "cloud",
      label: "Hybrid → cloud",
      detail: `Local is not available (${local.reason}). Requests route to cloud.`,
    };
  }
  if (local.available) {
    return {
      state: "local",
      label: "Hybrid → local",
      detail: `Cloud is not available (${cloud.reason}). Requests route locally.`,
    };
  }
  return {
    state: "unavailable",
    label: "Hybrid unavailable",
    detail: `Neither backend is available. Local: ${local.reason} Cloud: ${cloud.reason}`,
  };
}

const STATE_STYLES: Readonly<Record<ExecutionState, { text: string; bg: string; border: string }>> = {
  local: {
    text: "text-[var(--color-intelligence-local)]",
    bg: "bg-surface-secondary",
    border: "border-[var(--color-intelligence-local-border)]",
  },
  cloud: {
    text: "text-[var(--color-intelligence-cloud)]",
    bg: "bg-surface-secondary",
    border: "border-[var(--color-intelligence-cloud-border)]",
  },
  hybrid: {
    text: "text-[var(--color-intelligence-hybrid)]",
    bg: "bg-surface-secondary",
    border: "border-[var(--color-intelligence-hybrid-border)]",
  },
  unavailable: {
    text: "text-[var(--color-intelligence-unavailable)]",
    bg: "bg-surface-secondary",
    border: "border-[var(--color-intelligence-unavailable-border)]",
  },
};

const STATE_ICONS: Readonly<Record<ExecutionState, GlyphIcon>> = {
  local: LocalInferenceGlyph,
  cloud: CloudInferenceGlyph,
  hybrid: HybridExecutionGlyph,
  unavailable: RestrictedAccessGlyph,
};

export interface ExecutionIndicatorProps {
  mode: ExecutionMode;
  availability?: { local: Availability; cloud: Availability };
  size?: "sm" | "md";
  className?: string;
  showLabel?: boolean;
}

export function ExecutionIndicator({
  mode,
  availability,
  size = "md",
  className,
  showLabel = true,
}: ExecutionIndicatorProps) {
  const resolved = resolveExecutionState(mode, availability);
  const styles = STATE_STYLES[resolved.state];
  const Icon = STATE_ICONS[resolved.state];

  const chip = (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border font-medium",
        styles.border,
        styles.bg,
        styles.text,
        size === "sm" ? "h-5 px-2 text-[11px]" : "h-6 px-2.5 text-caption",
        className,
      )}
      aria-label={`Execution mode: ${resolved.label}. ${resolved.detail}`}
    >
      <Icon size={size === "sm" ? 12 : 14} />
      {showLabel ? resolved.label : null}
    </span>
  );

  return <Tooltip content={resolved.detail}>{chip}</Tooltip>;
}

export const AGENT_STATUSES = ["idle", "running", "waiting", "failed", "paused"] as const;
export type AgentRunStatus = (typeof AGENT_STATUSES)[number];

const AGENT_DOT: Readonly<Record<AgentRunStatus, string>> = {
  idle: "var(--color-text-muted)",
  running: "var(--color-state-success)",
  waiting: "var(--color-state-warning)",
  failed: "var(--color-state-error)",
  paused: "var(--color-intelligence-unavailable)",
};

export interface AgentIndicatorProps {
  status: AgentRunStatus;
  name?: string;
  detail?: string;
  className?: string;
}

export function AgentIndicator({ status, name, detail, className }: AgentIndicatorProps) {
  const label = name === undefined ? status : `${name} — ${status}`;

  return (
    <Tooltip content={detail ?? `Agent status: ${status}`}>
      <span
        className={cn(
          "inline-flex items-center gap-1.5 rounded-full border border-line bg-surface-secondary px-2 py-0.5 text-caption text-ink-secondary",
          className,
        )}
        aria-label={label}
      >
        <span
          aria-hidden="true"
          className={cn("size-1.5 rounded-full", status === "running" && "animate-pulse-soft")}
          style={{ backgroundColor: AGENT_DOT[status] }}
        />
        <ExecutorGlyph size={12} className="text-ink-muted" />
        <span className="capitalize">{status}</span>
      </span>
    </Tooltip>
  );
}
