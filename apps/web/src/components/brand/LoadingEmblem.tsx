import { cn } from "@/lib/utils/cn";
import styles from "./LoadingEmblem.module.css";

export interface LoadingEmblemProps {
  /** Rendered size in pixels. Brand minimum is 16. */
  size?: number;
  /** Accessible label; omit only when an adjacent live region already announces work. */
  label?: string;
  className?: string;
  /**
   * Id prefix for the documented hooks (`-orbit-set`, `-orbit-local`, `-nucleus`).
   * Defaults to the brand asset's own prefix; change it if two emblems must
   * coexist in one document with external CSS targeting the ids.
   */
  idPrefix?: string;
}

/**
 * The only permitted animated mark (brand-assets §6 / §9).
 *
 * Animation is CSS-only, honours `prefers-reduced-motion` and the app's
 * `data-motion="reduced"` override, and shows no fabricated percentage. Use it
 * only for work in progress whose duration is unknown.
 */
export function LoadingEmblem({
  size = 48,
  label,
  className,
  idPrefix = "aurelith",
}: LoadingEmblemProps) {
  return (
    <svg
      viewBox="0 0 128 128"
      width={size}
      height={size}
      className={cn(styles.root, className)}
      {...(label === undefined
        ? { "aria-hidden": true }
        : { role: "img", "aria-label": `${label} — loading` })}
    >
      <g transform="translate(32 32)">
        <g id={`${idPrefix}-orbit-set`} className={styles.orbitSet}>
          <g id={`${idPrefix}-orbit-local`}>
            <path
              className={styles.orbitPath}
              d="M 32 11 A 21 21 0 0 0 13.81 42.5"
              fill="none"
              stroke="#55E6E0"
              strokeWidth={5}
              strokeLinecap="butt"
            />
          </g>
          <g id={`${idPrefix}-orbit-cloud`} className={styles.cloud}>
            <path
              className={styles.orbitPath}
              d="M 32 11 A 21 21 0 0 1 50.19 42.5"
              fill="none"
              stroke="#528CFF"
              strokeWidth={5}
              strokeLinecap="butt"
            />
          </g>
          <g id={`${idPrefix}-orbit-hybrid`} className={styles.hybrid}>
            <path
              className={styles.orbitPath}
              d="M 50.19 42.5 A 21 21 0 0 1 13.81 42.5"
              fill="none"
              stroke="#A68AFF"
              strokeWidth={5}
              strokeLinecap="butt"
            />
          </g>
        </g>

        <g id={`${idPrefix}-nucleus`} className={styles.nucleus}>
          <circle cx={32} cy={32} r={7} fill="#F2F5FA" />
        </g>
      </g>
    </svg>
  );
}
