import { describe, expect, it } from "vitest";
import {
  frameLoop,
  shouldAnimate,
  shouldMountCanvas,
} from "@/components/identity-scene/decisions";

const BASE = { reducedMotion: false, documentHidden: false, webglAvailable: true };

describe("scene animation decisions", () => {
  it("animates when motion is allowed, the tab is visible and WebGL exists", () => {
    expect(shouldAnimate(BASE)).toBe(true);
    expect(frameLoop(BASE)).toBe("always");
  });

  it("renders a single frame under reduced motion", () => {
    const decision = { ...BASE, reducedMotion: true };
    expect(shouldAnimate(decision)).toBe(false);
    expect(frameLoop(decision)).toBe("demand");
    expect(shouldMountCanvas(decision)).toBe(true);
  });

  it("pauses the loop while the tab is hidden", () => {
    const decision = { ...BASE, documentHidden: true };
    expect(shouldAnimate(decision)).toBe(false);
    expect(frameLoop(decision)).toBe("demand");
  });

  it("does not mount a canvas without WebGL, whatever the other flags say", () => {
    expect(shouldMountCanvas({ ...BASE, webglAvailable: false })).toBe(false);
    expect(shouldAnimate({ ...BASE, webglAvailable: false })).toBe(false);
    expect(frameLoop({ ...BASE, webglAvailable: false })).toBe("demand");
  });
});
