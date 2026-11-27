/**
 * AURELITH glyph components.
 *
 * GENERATED from brand-assets/glyphs/manifest.json — do not edit by hand.
 * Regenerate from the glyph SVGs; the manifest is the single source of truth.
 *
 * Contract:
 *  - 24x24 grid, 20-unit live area, 1.5 stroke, round caps and joins.
 *  - Ink is `currentColor`; set the CSS `color` on an ancestor to tint.
 *  - `size` is restricted in practice to 16 | 20 | 24 (12 only for dense table chrome).
 *  - A glyph is decorative unless `title` is provided; with `title` it becomes
 *    role="img" with an accessible name, otherwise it is aria-hidden.
 *  - No third-party dependencies; only the `react` types are imported.
 */
import type { SVGProps } from "react";

export type GlyphProps = SVGProps<SVGSVGElement> & { size?: number; title?: string };


/** Cloud Inference */
export function CloudInferenceGlyph({ size = 24, title, ...rest }: GlyphProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={title ? "img" : undefined}
      aria-hidden={title ? undefined : true}
      {...rest}
    >
      {title ? <title>{title}</title> : null}
      <path d="M 7.6 18.5 A 4.6 4.6 0 0 1 8 9.3 A 5.6 5.6 0 0 1 18.8 10.9 A 3.8 3.8 0 0 1 18.2 18.5 Z" />
      <circle cx={13.2} cy={13.6} r={2.2} />
    </svg>
  );
}


/** Context */
export function ContextGlyph({ size = 24, title, ...rest }: GlyphProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={title ? "img" : undefined}
      aria-hidden={title ? undefined : true}
      {...rest}
    >
      {title ? <title>{title}</title> : null}
      <path d="M 8 3.5 H 4 V 20.5 H 8" />
      <path d="M 16 3.5 H 20 V 20.5 H 16" />
      <path d="M 9 9 H 15" />
      <path d="M 9 12 H 15" />
      <path d="M 9 15 H 13" />
    </svg>
  );
}


/** Hybrid Execution */
export function HybridExecutionGlyph({ size = 24, title, ...rest }: GlyphProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={title ? "img" : undefined}
      aria-hidden={title ? undefined : true}
      {...rest}
    >
      {title ? <title>{title}</title> : null}
      <rect x={3} y={6.5} width={7} height={11} rx={1.8} />
      <rect x={14} y={6.5} width={7} height={11} rx={1.8} />
      <path d="M 10 10 L 14 12 L 10 14" />
      <path d="M 14 10 L 10 12 L 14 14" />
    </svg>
  );
}


/** Local Inference */
export function LocalInferenceGlyph({ size = 24, title, ...rest }: GlyphProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={title ? "img" : undefined}
      aria-hidden={title ? undefined : true}
      {...rest}
    >
      {title ? <title>{title}</title> : null}
      <rect x={3} y={4.5} width={18} height={12} rx={2} />
      <path d="M 8.5 20.5 H 15.5" />
      <circle cx={12} cy={10.5} r={2.6} />
    </svg>
  );
}


/** Memory */
export function MemoryGlyph({ size = 24, title, ...rest }: GlyphProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={title ? "img" : undefined}
      aria-hidden={title ? undefined : true}
      {...rest}
    >
      {title ? <title>{title}</title> : null}
      <rect x={6.5} y={6.5} width={11} height={11} rx={2} />
      <rect x={10} y={10} width={4} height={4} rx={0.6} />
      <path d="M 9.5 6.5 V 3.5" />
      <path d="M 14.5 6.5 V 3.5" />
      <path d="M 9.5 20.5 V 17.5" />
      <path d="M 14.5 20.5 V 17.5" />
      <path d="M 6.5 9.5 H 3.5" />
      <path d="M 6.5 14.5 H 3.5" />
      <path d="M 20.5 9.5 H 17.5" />
      <path d="M 20.5 14.5 H 17.5" />
    </svg>
  );
}


/** Model */
export function ModelGlyph({ size = 24, title, ...rest }: GlyphProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={title ? "img" : undefined}
      aria-hidden={title ? undefined : true}
      {...rest}
    >
      {title ? <title>{title}</title> : null}
      <path d="M 12 3 L 20.5 7.6 L 12 12.2 L 3.5 7.6 Z" />
      <path d="M 3.5 12.4 L 12 17 L 20.5 12.4" />
      <path d="M 3.5 16.6 L 12 21.2 L 20.5 16.6" />
    </svg>
  );
}


/** Nucleus */
export function NucleusGlyph({ size = 24, title, ...rest }: GlyphProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={title ? "img" : undefined}
      aria-hidden={title ? undefined : true}
      {...rest}
    >
      {title ? <title>{title}</title> : null}
      <circle cx={12} cy={12} r={7.5} />
      <circle cx={12} cy={12} r={2.5} />
      <circle cx={17.3} cy={6.7} r={1.1} />
    </svg>
  );
}


/** Reasoning */
export function ReasoningGlyph({ size = 24, title, ...rest }: GlyphProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={title ? "img" : undefined}
      aria-hidden={title ? undefined : true}
      {...rest}
    >
      {title ? <title>{title}</title> : null}
      <circle cx={5} cy={12} r={2} />
      <circle cx={19} cy={5.5} r={2} />
      <circle cx={19} cy={18.5} r={2} />
      <path d="M 7 12 H 12" />
      <path d="M 12 12 L 17.2 6.6" />
      <path d="M 12 12 L 17.2 17.4" />
    </svg>
  );
}


/** Approval */
export function ApprovalGlyph({ size = 24, title, ...rest }: GlyphProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={title ? "img" : undefined}
      aria-hidden={title ? undefined : true}
      {...rest}
    >
      {title ? <title>{title}</title> : null}
      <circle cx={12} cy={12} r={8.5} />
      <path d="M 8 12.2 L 11 15.2 L 16.2 9.6" />
    </svg>
  );
}


/** Executor */
export function ExecutorGlyph({ size = 24, title, ...rest }: GlyphProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={title ? "img" : undefined}
      aria-hidden={title ? undefined : true}
      {...rest}
    >
      {title ? <title>{title}</title> : null}
      <rect x={3} y={4} width={18} height={16} rx={2} />
      <path d="M 6.5 9 L 10.5 12 L 6.5 15" />
      <path d="M 12.5 15 H 17.5" />
    </svg>
  );
}


/** Orchestrator */
export function OrchestratorGlyph({ size = 24, title, ...rest }: GlyphProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={title ? "img" : undefined}
      aria-hidden={title ? undefined : true}
      {...rest}
    >
      {title ? <title>{title}</title> : null}
      <circle cx={12} cy={12} r={2.5} />
      <circle cx={5} cy={5.5} r={2} />
      <circle cx={19} cy={5.5} r={2} />
      <circle cx={12} cy={20} r={2} />
      <path d="M 10.2 10.2 L 6.4 7" />
      <path d="M 13.8 10.2 L 17.6 7" />
      <path d="M 12 14.5 V 18" />
    </svg>
  );
}


/** Planner */
export function PlannerGlyph({ size = 24, title, ...rest }: GlyphProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={title ? "img" : undefined}
      aria-hidden={title ? undefined : true}
      {...rest}
    >
      {title ? <title>{title}</title> : null}
      <rect x={3} y={5} width={18} height={16} rx={2} />
      <path d="M 3 10 H 21" />
      <path d="M 7.5 3 V 7" />
      <path d="M 16.5 3 V 7" />
      <path d="M 7.5 14.5 H 10.5" />
      <path d="M 7.5 17.5 H 10.5" />
      <path d="M 14 14 H 17" />
    </svg>
  );
}


/** Research */
export function ResearchGlyph({ size = 24, title, ...rest }: GlyphProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={title ? "img" : undefined}
      aria-hidden={title ? undefined : true}
      {...rest}
    >
      {title ? <title>{title}</title> : null}
      <circle cx={10.5} cy={10.5} r={6} />
      <path d="M 15 15 L 20.5 20.5" />
      <path d="M 8 9 H 13" />
      <path d="M 8 12.5 H 11.5" />
    </svg>
  );
}


/** Verifier */
export function VerifierGlyph({ size = 24, title, ...rest }: GlyphProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={title ? "img" : undefined}
      aria-hidden={title ? undefined : true}
      {...rest}
    >
      {title ? <title>{title}</title> : null}
      <path d="M 12 2.8 L 14.6 5.6 L 18.4 5.6 V 9.4 L 21.2 12 L 18.4 14.6 V 18.4 H 14.6 L 12 21.2 L 9.4 18.4 H 5.6 V 14.6 L 2.8 12 L 5.6 9.4 V 5.6 H 9.4 Z" />
      <path d="M 8.8 12.2 L 11 14.4 L 15.4 9.8" />
    </svg>
  );
}


/** Workflow */
export function WorkflowGlyph({ size = 24, title, ...rest }: GlyphProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={title ? "img" : undefined}
      aria-hidden={title ? undefined : true}
      {...rest}
    >
      {title ? <title>{title}</title> : null}
      <rect x={3} y={3.5} width={6} height={5} rx={1.5} />
      <rect x={15} y={9.5} width={6} height={5} rx={1.5} />
      <rect x={3} y={15.5} width={6} height={5} rx={1.5} />
      <path d="M 9 6 H 12 V 12 H 15" />
      <path d="M 9 18 H 12 V 12" />
    </svg>
  );
}


/** Consent */
export function ConsentGlyph({ size = 24, title, ...rest }: GlyphProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={title ? "img" : undefined}
      aria-hidden={title ? undefined : true}
      {...rest}
    >
      {title ? <title>{title}</title> : null}
      <path d="M 4 4.5 H 20 V 16 H 12.5 L 7.5 20 V 16 H 4 Z" />
      <path d="M 8.8 10.2 L 11 12.4 L 15.4 7.8" />
    </svg>
  );
}


/** Encryption */
export function EncryptionGlyph({ size = 24, title, ...rest }: GlyphProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={title ? "img" : undefined}
      aria-hidden={title ? undefined : true}
      {...rest}
    >
      {title ? <title>{title}</title> : null}
      <circle cx={12} cy={6.6} r={3.2} />
      <path d="M 12 9.8 V 20" />
      <path d="M 12 14.2 H 16.2" />
      <path d="M 12 17.2 H 15" />
    </svg>
  );
}


/** Lock */
export function LockGlyph({ size = 24, title, ...rest }: GlyphProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={title ? "img" : undefined}
      aria-hidden={title ? undefined : true}
      {...rest}
    >
      {title ? <title>{title}</title> : null}
      <rect x={4.5} y={10} width={15} height={10.5} rx={2.5} />
      <path d="M 8 10 V 7.5 A 4 4 0 0 1 16 7.5 V 10" />
      <circle cx={12} cy={15.2} r={1.2} />
    </svg>
  );
}


/** Permission */
export function PermissionGlyph({ size = 24, title, ...rest }: GlyphProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={title ? "img" : undefined}
      aria-hidden={title ? undefined : true}
      {...rest}
    >
      {title ? <title>{title}</title> : null}
      <circle cx={9.5} cy={8.5} r={3.4} />
      <path d="M 3.5 19.5 C 3.5 15.8 6.2 13.4 9.5 13.4 C 10.9 13.4 12.2 13.8 13.2 14.6" />
      <path d="M 14.2 17.8 L 16.2 19.8 L 20.5 15.4" />
    </svg>
  );
}


/** Restricted Access */
export function RestrictedAccessGlyph({ size = 24, title, ...rest }: GlyphProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={title ? "img" : undefined}
      aria-hidden={title ? undefined : true}
      {...rest}
    >
      {title ? <title>{title}</title> : null}
      <circle cx={12} cy={12} r={8.5} />
      <path d="M 6 18 L 18 6" />
    </svg>
  );
}


/** Secure Storage */
export function SecureStorageGlyph({ size = 24, title, ...rest }: GlyphProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={title ? "img" : undefined}
      aria-hidden={title ? undefined : true}
      {...rest}
    >
      {title ? <title>{title}</title> : null}
      <ellipse cx={11} cy={5.8} rx={6.5} ry={2.6} />
      <path d="M 4.5 5.8 V 13.6 C 4.5 15.1 7.4 16.3 11 16.3" />
      <path d="M 17.5 5.8 V 9" />
      <rect x={13.5} y={13.8} width={7} height={6.2} rx={1.5} />
      <path d="M 15.2 13.8 V 12.6 A 1.8 1.8 0 0 1 18.8 12.6 V 13.8" />
    </svg>
  );
}


/** Shield */
export function ShieldGlyph({ size = 24, title, ...rest }: GlyphProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={title ? "img" : undefined}
      aria-hidden={title ? undefined : true}
      {...rest}
    >
      {title ? <title>{title}</title> : null}
      <path d="M 12 2.8 L 20 6 V 12 C 20 17 16.5 20.2 12 21.2 C 7.5 20.2 4 17 4 12 V 6 Z" />
    </svg>
  );
}


/** API */
export function ApiGlyph({ size = 24, title, ...rest }: GlyphProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={title ? "img" : undefined}
      aria-hidden={title ? undefined : true}
      {...rest}
    >
      {title ? <title>{title}</title> : null}
      <path d="M 8.8 4 C 6.6 4 7 7 7 8.5 C 7 10.6 4.4 10.4 4.4 12 C 4.4 13.6 7 13.4 7 15.5 C 7 17 6.6 20 8.8 20" />
      <path d="M 15.2 4 C 17.4 4 17 7 17 8.5 C 17 10.6 19.6 10.4 19.6 12 C 19.6 13.6 17 13.4 17 15.5 C 17 17 17.4 20 15.2 20" />
    </svg>
  );
}


/** Connectivity */
export function ConnectivityGlyph({ size = 24, title, ...rest }: GlyphProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={title ? "img" : undefined}
      aria-hidden={title ? undefined : true}
      {...rest}
    >
      {title ? <title>{title}</title> : null}
      <path d="M 3.5 9.4 A 12 12 0 0 1 20.5 9.4" />
      <path d="M 6.8 12.8 A 7.4 7.4 0 0 1 17.2 12.8" />
      <path d="M 9.8 16 A 3.4 3.4 0 0 1 14.2 16" />
      <circle cx={12} cy={19} r={1.2} />
    </svg>
  );
}


/** Database */
export function DatabaseGlyph({ size = 24, title, ...rest }: GlyphProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={title ? "img" : undefined}
      aria-hidden={title ? undefined : true}
      {...rest}
    >
      {title ? <title>{title}</title> : null}
      <ellipse cx={12} cy={5.6} rx={7.5} ry={2.8} />
      <path d="M 4.5 5.6 V 18.4 C 4.5 19.9 7.9 21.1 12 21.1 C 16.1 21.1 19.5 19.9 19.5 18.4 V 5.6" />
      <path d="M 4.5 12 C 4.5 13.5 7.9 14.7 12 14.7 C 16.1 14.7 19.5 13.5 19.5 12" />
    </svg>
  );
}


/** Integration */
export function IntegrationGlyph({ size = 24, title, ...rest }: GlyphProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={title ? "img" : undefined}
      aria-hidden={title ? undefined : true}
      {...rest}
    >
      {title ? <title>{title}</title> : null}
      <path d="M 9.2 14.8 L 14.8 9.2" />
      <path d="M 12.6 6.4 L 14.4 4.6 A 3.7 3.7 0 0 1 19.4 9.6 L 17.6 11.4" />
      <path d="M 11.4 17.6 L 9.6 19.4 A 3.7 3.7 0 0 1 4.6 14.4 L 6.4 12.6" />
    </svg>
  );
}


/** Monitoring */
export function MonitoringGlyph({ size = 24, title, ...rest }: GlyphProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={title ? "img" : undefined}
      aria-hidden={title ? undefined : true}
      {...rest}
    >
      {title ? <title>{title}</title> : null}
      <rect x={3} y={4.5} width={18} height={15} rx={2} />
      <path d="M 6.5 12.5 H 9.5 L 11.5 8.5 L 14 16 L 15.8 12.5 H 18" />
    </svg>
  );
}


/** Synchronization */
export function SynchronizationGlyph({ size = 24, title, ...rest }: GlyphProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={title ? "img" : undefined}
      aria-hidden={title ? undefined : true}
      {...rest}
    >
      {title ? <title>{title}</title> : null}
      <path d="M 3.5 8.5 H 19.5" />
      <path d="M 16 5 L 19.5 8.5 L 16 12" />
      <path d="M 20.5 15.5 H 4.5" />
      <path d="M 8 12 L 4.5 15.5 L 8 19" />
    </svg>
  );
}


/** Webhook */
export function WebhookGlyph({ size = 24, title, ...rest }: GlyphProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={title ? "img" : undefined}
      aria-hidden={title ? undefined : true}
      {...rest}
    >
      {title ? <title>{title}</title> : null}
      <circle cx={6} cy={6} r={2.4} />
      <circle cx={18.5} cy={11} r={2.4} />
      <circle cx={7} cy={18.5} r={2.4} />
      <path d="M 8.2 7.3 L 16.3 10" />
      <path d="M 16.7 13 L 9 17" />
      <path d="M 6.6 8.4 V 16.1" />
    </svg>
  );
}


/** Entitlement */
export function EntitlementGlyph({ size = 24, title, ...rest }: GlyphProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={title ? "img" : undefined}
      aria-hidden={title ? undefined : true}
      {...rest}
    >
      {title ? <title>{title}</title> : null}
      <circle cx={12} cy={12} r={8.5} />
      <circle cx={12} cy={10.4} r={2} />
      <path d="M 12 12.4 V 16.4" />
    </svg>
  );
}


/** EVM */
export function EvmGlyph({ size = 24, title, ...rest }: GlyphProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={title ? "img" : undefined}
      aria-hidden={title ? undefined : true}
      {...rest}
    >
      {title ? <title>{title}</title> : null}
      <path d="M 12 2.8 L 19 11.8 L 12 16 L 5 11.8 Z" />
      <path d="M 5 13.6 L 12 21.2 L 19 13.6" />
    </svg>
  );
}


/** Invoice */
export function InvoiceGlyph({ size = 24, title, ...rest }: GlyphProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={title ? "img" : undefined}
      aria-hidden={title ? undefined : true}
      {...rest}
    >
      {title ? <title>{title}</title> : null}
      <path d="M 5.5 3 H 13.5 L 18.5 8 V 20.8 H 5.5 Z" />
      <path d="M 13.5 3 V 8 H 18.5" />
      <path d="M 8.5 12 H 15.5" />
      <path d="M 8.5 15.5 H 15.5" />
      <path d="M 8.5 18.5 H 12.5" />
    </svg>
  );
}


/** Payment */
export function PaymentGlyph({ size = 24, title, ...rest }: GlyphProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={title ? "img" : undefined}
      aria-hidden={title ? undefined : true}
      {...rest}
    >
      {title ? <title>{title}</title> : null}
      <rect x={3} y={5.5} width={18} height={13} rx={2.5} />
      <path d="M 3 10 H 21" />
      <path d="M 6.5 14.5 H 10" />
    </svg>
  );
}


/** Solana */
export function SolanaGlyph({ size = 24, title, ...rest }: GlyphProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={title ? "img" : undefined}
      aria-hidden={title ? undefined : true}
      {...rest}
    >
      {title ? <title>{title}</title> : null}
      <path d="M 9 5.5 L 19 5.5 L 16.4 9 L 6.4 9 Z" />
      <path d="M 6.4 10.2 L 16.4 10.2 L 19 13.7 L 9 13.7 Z" />
      <path d="M 9 14.9 L 19 14.9 L 16.4 18.4 L 6.4 18.4 Z" />
    </svg>
  );
}


/** Subscription */
export function SubscriptionGlyph({ size = 24, title, ...rest }: GlyphProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={title ? "img" : undefined}
      aria-hidden={title ? undefined : true}
      {...rest}
    >
      {title ? <title>{title}</title> : null}
      <path d="M 4 12 A 8 8 0 0 1 18.6 7.2" />
      <path d="M 19.2 3.4 V 7.4 H 15.2" />
      <path d="M 20 12 A 8 8 0 0 1 5.4 16.8" />
      <path d="M 4.8 20.6 V 16.6 H 8.8" />
    </svg>
  );
}


/** Wallet */
export function WalletGlyph({ size = 24, title, ...rest }: GlyphProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={title ? "img" : undefined}
      aria-hidden={title ? undefined : true}
      {...rest}
    >
      {title ? <title>{title}</title> : null}
      <path d="M 3.5 8 A 2.5 2.5 0 0 1 6 5.5 H 16.5 V 8" />
      <rect x={3.5} y={8} width={17} height={11.5} rx={2.5} />
      <circle cx={16.2} cy={13.8} r={1.3} />
    </svg>
  );
}


/** Bell */
export function BellGlyph({ size = 24, title, ...rest }: GlyphProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={title ? "img" : undefined}
      aria-hidden={title ? undefined : true}
      {...rest}
    >
      {title ? <title>{title}</title> : null}
      <path d="M 6 16.2 V 10.8 A 6 6 0 0 1 18 10.8 V 16.2 L 19.8 18.4 H 4.2 Z" />
      <path d="M 10 18.4 A 2.2 2.2 0 0 0 14 18.4" />
    </svg>
  );
}


/** Check */
export function CheckGlyph({ size = 24, title, ...rest }: GlyphProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={title ? "img" : undefined}
      aria-hidden={title ? undefined : true}
      {...rest}
    >
      {title ? <title>{title}</title> : null}
      <path d="M 4.5 12.5 L 9.5 17.5 L 19.5 6.5" />
    </svg>
  );
}


/** Chevron */
export function ChevronGlyph({ size = 24, title, ...rest }: GlyphProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={title ? "img" : undefined}
      aria-hidden={title ? undefined : true}
      {...rest}
    >
      {title ? <title>{title}</title> : null}
      <path d="M 9.5 5 L 16.5 12 L 9.5 19" />
    </svg>
  );
}


/** Close */
export function CloseGlyph({ size = 24, title, ...rest }: GlyphProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={title ? "img" : undefined}
      aria-hidden={title ? undefined : true}
      {...rest}
    >
      {title ? <title>{title}</title> : null}
      <path d="M 6 6 L 18 18" />
      <path d="M 18 6 L 6 18" />
    </svg>
  );
}


/** Download */
export function DownloadGlyph({ size = 24, title, ...rest }: GlyphProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={title ? "img" : undefined}
      aria-hidden={title ? undefined : true}
      {...rest}
    >
      {title ? <title>{title}</title> : null}
      <path d="M 12 3.8 V 16.2" />
      <path d="M 7.5 11.7 L 12 16.2 L 16.5 11.7" />
      <path d="M 4 15.4 V 18.9 A 1.6 1.6 0 0 0 5.6 20.5 H 18.4 A 1.6 1.6 0 0 0 20 18.9 V 15.4" />
    </svg>
  );
}


/** Filter */
export function FilterGlyph({ size = 24, title, ...rest }: GlyphProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={title ? "img" : undefined}
      aria-hidden={title ? undefined : true}
      {...rest}
    >
      {title ? <title>{title}</title> : null}
      <path d="M 3.5 5 H 20.5 L 14 12.6 V 20 L 10 17.4 V 12.6 Z" />
    </svg>
  );
}


/** Menu */
export function MenuGlyph({ size = 24, title, ...rest }: GlyphProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={title ? "img" : undefined}
      aria-hidden={title ? undefined : true}
      {...rest}
    >
      {title ? <title>{title}</title> : null}
      <path d="M 4 7 H 20" />
      <path d="M 4 12 H 20" />
      <path d="M 4 17 H 20" />
    </svg>
  );
}


/** Pause */
export function PauseGlyph({ size = 24, title, ...rest }: GlyphProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={title ? "img" : undefined}
      aria-hidden={title ? undefined : true}
      {...rest}
    >
      {title ? <title>{title}</title> : null}
      <path d="M 9 4.5 V 19.5" />
      <path d="M 15 4.5 V 19.5" />
    </svg>
  );
}


/** Play */
export function PlayGlyph({ size = 24, title, ...rest }: GlyphProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={title ? "img" : undefined}
      aria-hidden={title ? undefined : true}
      {...rest}
    >
      {title ? <title>{title}</title> : null}
      <path d="M 8 4.5 L 19 12 L 8 19.5 Z" />
    </svg>
  );
}


/** Plus */
export function PlusGlyph({ size = 24, title, ...rest }: GlyphProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={title ? "img" : undefined}
      aria-hidden={title ? undefined : true}
      {...rest}
    >
      {title ? <title>{title}</title> : null}
      <path d="M 12 4.5 V 19.5" />
      <path d="M 4.5 12 H 19.5" />
    </svg>
  );
}


/** Search */
export function SearchGlyph({ size = 24, title, ...rest }: GlyphProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={title ? "img" : undefined}
      aria-hidden={title ? undefined : true}
      {...rest}
    >
      {title ? <title>{title}</title> : null}
      <circle cx={10.5} cy={10.5} r={6} />
      <path d="M 15 15 L 20.5 20.5" />
    </svg>
  );
}


/** Settings */
export function SettingsGlyph({ size = 24, title, ...rest }: GlyphProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={title ? "img" : undefined}
      aria-hidden={title ? undefined : true}
      {...rest}
    >
      {title ? <title>{title}</title> : null}
      <path d="M 3.5 7 H 20.5" />
      <circle cx={9} cy={7} r={2.1} />
      <path d="M 3.5 12.5 H 20.5" />
      <circle cx={15} cy={12.5} r={2.1} />
      <path d="M 3.5 18 H 20.5" />
      <circle cx={10.5} cy={18} r={2.1} />
    </svg>
  );
}


/** Sort */
export function SortGlyph({ size = 24, title, ...rest }: GlyphProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={title ? "img" : undefined}
      aria-hidden={title ? undefined : true}
      {...rest}
    >
      {title ? <title>{title}</title> : null}
      <path d="M 7 4.5 V 19.5" />
      <path d="M 4 16.5 L 7 19.5 L 10 16.5" />
      <path d="M 17 19.5 V 4.5" />
      <path d="M 14 7.5 L 17 4.5 L 20 7.5" />
    </svg>
  );
}


/** Upload */
export function UploadGlyph({ size = 24, title, ...rest }: GlyphProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      role={title ? "img" : undefined}
      aria-hidden={title ? undefined : true}
      {...rest}
    >
      {title ? <title>{title}</title> : null}
      <path d="M 12 16.2 V 3.8" />
      <path d="M 7.5 8.3 L 12 3.8 L 16.5 8.3" />
      <path d="M 4 15.4 V 18.9 A 1.6 1.6 0 0 0 5.6 20.5 H 18.4 A 1.6 1.6 0 0 0 20 18.9 V 15.4" />
    </svg>
  );
}


/** Glyph registry, keyed by glyph name, in manifest order. */
export const GLYPHS = {
  "cloud-inference": CloudInferenceGlyph,
  context: ContextGlyph,
  "hybrid-execution": HybridExecutionGlyph,
  "local-inference": LocalInferenceGlyph,
  memory: MemoryGlyph,
  model: ModelGlyph,
  nucleus: NucleusGlyph,
  reasoning: ReasoningGlyph,
  approval: ApprovalGlyph,
  executor: ExecutorGlyph,
  orchestrator: OrchestratorGlyph,
  planner: PlannerGlyph,
  research: ResearchGlyph,
  verifier: VerifierGlyph,
  workflow: WorkflowGlyph,
  consent: ConsentGlyph,
  encryption: EncryptionGlyph,
  lock: LockGlyph,
  permission: PermissionGlyph,
  "restricted-access": RestrictedAccessGlyph,
  "secure-storage": SecureStorageGlyph,
  shield: ShieldGlyph,
  api: ApiGlyph,
  connectivity: ConnectivityGlyph,
  database: DatabaseGlyph,
  integration: IntegrationGlyph,
  monitoring: MonitoringGlyph,
  synchronization: SynchronizationGlyph,
  webhook: WebhookGlyph,
  entitlement: EntitlementGlyph,
  evm: EvmGlyph,
  invoice: InvoiceGlyph,
  payment: PaymentGlyph,
  solana: SolanaGlyph,
  subscription: SubscriptionGlyph,
  wallet: WalletGlyph,
  bell: BellGlyph,
  check: CheckGlyph,
  chevron: ChevronGlyph,
  close: CloseGlyph,
  download: DownloadGlyph,
  filter: FilterGlyph,
  menu: MenuGlyph,
  pause: PauseGlyph,
  play: PlayGlyph,
  plus: PlusGlyph,
  search: SearchGlyph,
  settings: SettingsGlyph,
  sort: SortGlyph,
  upload: UploadGlyph,
} as const;

export type GlyphName = keyof typeof GLYPHS;
