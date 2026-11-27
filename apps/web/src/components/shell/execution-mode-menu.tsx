"use client";

import {
  CloudInferenceGlyph,
  HybridExecutionGlyph,
  LocalInferenceGlyph,
} from "@/components/glyphs";
import { Menu } from "@/components/ui/menu";
import { ExecutionIndicator } from "@/components/ui/indicators";
import type { ExecutionMode } from "@/lib/domain/schemas";
import { useMounted } from "@/lib/hooks/use-mounted";
import { useExecutionStore } from "@/stores/execution-store";
import { usePrivacyStore } from "@/stores/privacy-store";

const MODE_LABELS: Readonly<Record<ExecutionMode, string>> = {
  local: "Local only",
  cloud: "Cloud only",
  hybrid: "Hybrid",
};

const MODE_DESCRIPTIONS: Readonly<Record<ExecutionMode, string>> = {
  local: "Never leaves this device. Requires the browser's on-device model.",
  cloud: "Firebase AI Logic (Gemini). Requires Firebase configuration.",
  hybrid: "Local when capable and permitted, otherwise cloud.",
};

export interface ExecutionModeMenuProps {
  availability?: Parameters<typeof ExecutionIndicator>[0]["availability"];
}

/**
 * Switches the execution preference. Options are never hidden to make the
 * product look capable: an unavailable mode remains selectable, and the
 * indicator then reports exactly why it cannot serve a request.
 */
export function ExecutionModeMenu({ availability }: ExecutionModeMenuProps) {
  const mounted = useMounted();
  const mode = useExecutionStore((state) => state.mode);
  const setMode = useExecutionStore((state) => state.setMode);
  const localOnly = usePrivacyStore((state) => state.localOnly);

  const effectiveMode: ExecutionMode = mounted ? mode : "hybrid";

  return (
    <Menu
      ariaLabel="Execution mode"
      triggerLabel={`Execution mode: ${MODE_LABELS[effectiveMode]}`}
      align="end"
      className="w-auto"
      panelClassName="w-80"
      showChevron={false}
      trigger={
        <ExecutionIndicator
          mode={effectiveMode}
          {...(availability === undefined ? {} : { availability })}
          size="sm"
        />
      }
      items={(["hybrid", "cloud", "local"] as const).map((candidate) => {
        const blockedByPolicy = localOnly && candidate !== "local";
        return {
          id: candidate,
          label: MODE_LABELS[candidate],
          description: blockedByPolicy
            ? "Disabled by your local-only privacy setting."
            : MODE_DESCRIPTIONS[candidate],
          checked: candidate === effectiveMode,
          disabled: blockedByPolicy,
          icon:
            candidate === "local" ? (
              <LocalInferenceGlyph size={16} />
            ) : candidate === "cloud" ? (
              <CloudInferenceGlyph size={16} />
            ) : (
              <HybridExecutionGlyph size={16} />
            ),
          onSelect: () => setMode(candidate),
        };
      })}
    />
  );
}
