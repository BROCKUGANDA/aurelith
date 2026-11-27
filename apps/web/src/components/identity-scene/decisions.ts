/**
 * Render-loop decisions for the identity scene.
 *
 * Kept pure so the three inputs that stop animation — reduced motion, a hidden
 * tab and a missing WebGL context — are testable without a browser.
 */
export interface AnimationDecisionInput {
  /** `prefers-reduced-motion` or `html[data-motion="reduced"]`, as the app resolves it. */
  readonly reducedMotion: boolean;
  /** `document.visibilityState === "hidden"`. */
  readonly documentHidden: boolean;
  /** A WebGL context could be created on this device. */
  readonly webglAvailable: boolean;
}

export function shouldMountCanvas(input: AnimationDecisionInput): boolean {
  return input.webglAvailable;
}

export function shouldAnimate(input: AnimationDecisionInput): boolean {
  if (!input.webglAvailable) return false;
  if (input.reducedMotion) return false;
  if (input.documentHidden) return false;
  return true;
}

/** `always` runs the loop; `demand` renders one frame per invalidate. */
export function frameLoop(input: AnimationDecisionInput): "always" | "demand" {
  return shouldAnimate(input) ? "always" : "demand";
}

export const REDUCED_MOTION_NOTE =
  "Reduced motion is on, so the scene is static: one frame is rendered and no animation loop runs.";
export const HIDDEN_TAB_NOTE = "The tab is hidden, so the render loop is paused until it is visible again.";
export const NO_WEBGL_NOTE =
  "WebGL is unavailable in this browser, so the identity scene is shown as a static emblem instead of a 3D canvas.";
