import { cn } from "@/lib/utils/cn";
import { Logo } from "./Logo";

export interface EndorsementLockupProps {
  /** `dark` surfaces use the cloud-white lockup; `light` surfaces use the mono ink. */
  tone?: "dark" | "light";
  height?: number;
  className?: string;
  /** Parent line is dropped automatically below 240px of container width. */
  showParentLine?: boolean;
}

/**
 * Parent-brand lockup per brand-assets §7: AURELITH lockup, a 1px slate rule at
 * 40% opacity, then "An AI Azimara company". The parent line is live text — it
 * never inherits the AURELITH gradient and is never set in the wordmark face.
 */
export function EndorsementLockup({
  tone = "dark",
  height = 28,
  className,
  showParentLine = true,
}: EndorsementLockupProps) {
  const ink = tone === "dark" ? "text-[#F2F5FA]" : "text-ink";

  return (
    <div className={cn("@container inline-flex items-center", className)}>
      <Logo
        variant={tone === "dark" ? "horizontal" : "mono"}
        height={height}
        className={tone === "light" ? ink : undefined}
      />
      {showParentLine ? (
        <>
          <span
            aria-hidden="true"
            className="mx-3 h-[0.42em] w-px shrink-0 bg-[#94A3B8]/40"
            style={{ height: Math.max(8, Math.round(height * 0.28)) }}
          />
          <span
            className={cn(
              "hidden text-[#94A3B8] whitespace-nowrap @[15rem]:inline",
              tone === "light" && "text-ink-muted",
            )}
            style={{ fontSize: Math.max(10, Math.round(height * 0.32)) }}
          >
            An AI Azimara company
          </span>
        </>
      ) : null}
    </div>
  );
}
