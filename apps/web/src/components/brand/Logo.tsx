import type { SVGProps } from "react";
import { cn } from "@/lib/utils/cn";
import {
  EMBLEM_ARCS,
  EMBLEM_INK,
  EMBLEM_NUCLEUS,
  HORIZONTAL_VIEWBOX,
  HORIZONTAL_WORDMARK_TRANSFORM,
  STACKED_EMBLEM_TRANSFORM,
  STACKED_VIEWBOX,
  STACKED_WORDMARK_TRANSFORM,
  SYMBOL_VIEWBOX,
  WORDMARK_PATHS,
  WORDMARK_STROKE_WIDTH,
} from "./svg-source";

export type LogoVariant = "horizontal" | "stacked" | "symbol" | "mono";

export interface LogoProps extends Omit<SVGProps<SVGSVGElement>, "children" | "viewBox"> {
  variant?: LogoVariant;
  /** Rendered height in pixels. Width follows the master's aspect ratio. */
  height?: number;
  /** Accessible name. Omit for decorative placements (header art, watermarks). */
  label?: string;
}

/**
 * Inline, server-safe AURELITH lockup.
 *
 * - `horizontal` / `stacked` / `symbol` use the authored brand colours.
 * - `mono` is single-ink and inherits `currentColor`, for dynamic surfaces.
 *
 * The mark is never animated here: animation is confined to `LoadingEmblem`,
 * per brand-assets §6.
 */
export function Logo({
  variant = "horizontal",
  height = 32,
  label,
  className,
  ...rest
}: LogoProps) {
  const nextLabel = label ?? "AURELITH";
  const accessibility = {
    role: "img" as const,
    "aria-label": nextLabel,
  };
  const decorative = label === undefined;

  if (variant === "symbol") {
    return (
      <svg
        viewBox={SYMBOL_VIEWBOX}
        width={height}
        height={height}
        className={cn("shrink-0", className)}
        {...(decorative ? { "aria-hidden": true } : accessibility)}
        {...rest}
      >
        <g fill="none" strokeWidth={5} strokeLinecap="butt">
          {EMBLEM_ARCS.map((arc) => (
            <path key={arc.d} d={arc.d} stroke={arc.stroke} />
          ))}
        </g>
        <circle
          cx={EMBLEM_NUCLEUS.cx}
          cy={EMBLEM_NUCLEUS.cy}
          r={EMBLEM_NUCLEUS.r}
          fill={EMBLEM_INK}
        />
      </svg>
    );
  }

  if (variant === "stacked") {
    const width = Math.round((height * 200) / 140);
    return (
      <svg
        viewBox={STACKED_VIEWBOX}
        width={width}
        height={height}
        className={cn("shrink-0", className)}
        {...(decorative ? { "aria-hidden": true } : accessibility)}
        {...rest}
      >
        <g transform={STACKED_EMBLEM_TRANSFORM}>
          <g fill="none" strokeWidth={5} strokeLinecap="butt">
            {EMBLEM_ARCS.map((arc) => (
              <path key={arc.d} d={arc.d} stroke={arc.stroke} />
            ))}
          </g>
          <circle
            cx={EMBLEM_NUCLEUS.cx}
            cy={EMBLEM_NUCLEUS.cy}
            r={EMBLEM_NUCLEUS.r}
            fill={EMBLEM_INK}
          />
        </g>
        <Wordmark transform={STACKED_WORDMARK_TRANSFORM} ink={EMBLEM_INK} />
      </svg>
    );
  }

  const mono = variant === "mono";
  const width = Math.round((height * 216) / 64);

  return (
    <svg
      viewBox={HORIZONTAL_VIEWBOX}
      width={width}
      height={height}
      className={cn("shrink-0", className)}
      {...(decorative ? { "aria-hidden": true } : accessibility)}
      {...rest}
    >
      <g
        fill="none"
        strokeWidth={5}
        strokeLinecap="butt"
        {...(mono ? { stroke: "currentColor" } : {})}
      >
        {EMBLEM_ARCS.map((arc) => (
          <path key={arc.d} d={arc.d} stroke={mono ? "currentColor" : arc.stroke} />
        ))}
      </g>
      <circle
        cx={EMBLEM_NUCLEUS.cx}
        cy={EMBLEM_NUCLEUS.cy}
        r={EMBLEM_NUCLEUS.r}
        fill={mono ? "currentColor" : EMBLEM_INK}
      />
      <Wordmark
        transform={HORIZONTAL_WORDMARK_TRANSFORM}
        ink={mono ? "currentColor" : EMBLEM_INK}
      />
    </svg>
  );
}

function Wordmark({ transform, ink }: { transform: string; ink: string }) {
  return (
    <g
      transform={transform}
      fill="none"
      stroke={ink}
      strokeWidth={WORDMARK_STROKE_WIDTH}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {WORDMARK_PATHS.map((path) => (
        <path
          key={path.d}
          d={path.d}
          {...(path.transform === undefined ? {} : { transform: path.transform })}
        />
      ))}
    </g>
  );
}
