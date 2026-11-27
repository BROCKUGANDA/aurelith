"use client";
/* eslint-disable react-hooks/set-state-in-effect -- capability, preview flag and document visibility are browser facts read after mount; none exists during render. */
import { useEffect, useState, useSyncExternalStore } from "react";
import dynamic from "next/dynamic";
import { ErrorBoundary } from "react-error-boundary";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { LoadingEmblem } from "@/components/brand/LoadingEmblem";
import { useReducedMotion } from "@/lib/hooks/use-reduced-motion";
import type { ExecutionMode } from "@/lib/domain/schemas";
import {
  HIDDEN_TAB_NOTE,
  NO_WEBGL_NOTE,
  REDUCED_MOTION_NOTE,
  frameLoop,
  shouldAnimate,
  shouldMountCanvas,
} from "./decisions";
import {
  PREVIEW_CYCLE,
  deriveSceneVisual,
  type ExecutionSummary,
  type SceneVisualState,
} from "./mapping";
import { SceneFallback } from "./scene-fallback";
import { isDocumentHidden, isWebGLAvailable, subscribeVisibility } from "./webgl";

/** three.js is loaded only when the panel actually mounts a canvas. */
const SceneCanvas = dynamic(() => import("./identity-scene"), {
  ssr: false,
  loading: () => <LoadingEmblem size={64} label="Loading identity scene" />,
});

export interface IdentityPanelProps {
  /** The user's requested routing mode from the execution store. */
  readonly mode: ExecutionMode;
  /** Newest local execution record, or null when none has run. */
  readonly lastExecution: ExecutionSummary | null;
}

/**
 * Compact dashboard panel around the 3D scene. The textual execution indicator
 * above it stays authoritative; this panel never replaces it.
 */
export function IdentityPanel({ mode, lastExecution }: IdentityPanelProps) {
  const reducedMotion = useReducedMotion();
  const documentHidden = useSyncExternalStore(subscribeVisibility, isDocumentHidden, () => false);
  const [webglAvailable, setWebglAvailable] = useState<boolean | null>(null);
  const [preview, setPreview] = useState(false);
  const [previewState, setPreviewState] = useState<SceneVisualState>("resting");
  const [acknowledgedFailureId, setAcknowledgedFailureId] = useState<string | null>(null);

  useEffect(() => {
    setWebglAvailable(isWebGLAvailable());
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    setPreview(params.get("scene") === "preview");
  }, []);

  useEffect(() => {
    if (!preview) return;
    let index = 0;
    const timer = window.setInterval(() => {
      index = (index + 1) % PREVIEW_CYCLE.length;
      setPreviewState(PREVIEW_CYCLE[index] ?? "resting");
    }, 2_500);
    return () => window.clearInterval(timer);
  }, [preview]);

  const decision = {
    reducedMotion,
    documentHidden,
    webglAvailable: webglAvailable === true,
  };
  const animate = shouldAnimate(decision);
  const mountCanvas = shouldMountCanvas(decision) && webglAvailable !== null;
  const visual = deriveSceneVisual({
    mode,
    lastExecution,
    acknowledgedFailureId,
    previewState: preview ? previewState : null,
  });
  const staticNote =
    webglAvailable === false
      ? NO_WEBGL_NOTE
      : reducedMotion
        ? REDUCED_MOTION_NOTE
        : documentHidden
          ? HIDDEN_TAB_NOTE
          : null;
  const ariaLabel = preview
    ? `Preview: ${visual.ariaLabel} Preview mode cycles states for visual QA and is not your execution state.`
    : visual.ariaLabel;
  const failureUnacknowledged =
    visual.state === "failure" && lastExecution !== null && !preview;

  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <CardTitle>Identity</CardTitle>
          <CardDescription>
            A visual of the routing state. The textual indicator above remains authoritative.
          </CardDescription>
        </div>
        {preview ? (
          <span className="rounded-sm border border-[var(--color-state-warning-border)] bg-[var(--color-state-warning-surface)] px-2 py-1 text-[11px] text-ink-secondary">
            Preview mode — visual QA only, not your execution state
          </span>
        ) : null}
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <div
          role="img"
          aria-label={ariaLabel}
          className="relative h-56 w-full overflow-hidden rounded-md border border-line-subtle bg-surface-secondary/40"
        >
          {webglAvailable === null ? (
            <div className="flex h-full items-center justify-center">
              <LoadingEmblem size={56} label="Checking scene capability" />
            </div>
          ) : mountCanvas ? (
            <ErrorBoundary
              fallback={
                <SceneFallback note="The 3D scene failed to render; the emblem is shown instead. Execution state is still available above." />
              }
              onError={(error) => {
                console.warn("[aurelith] identity scene failed", error);
              }}
            >
              <SceneCanvas visual={visual} animate={animate && frameLoop(decision) === "always"} />
            </ErrorBoundary>
          ) : (
            <SceneFallback note={staticNote ?? NO_WEBGL_NOTE} />
          )}
        </div>

        <p className="text-caption text-ink-secondary" aria-live="polite">
          {visual.state === "resting"
            ? "Resting: no execution is being visualised."
            : visual.state === "active"
              ? "Active: the requested route is lit; hybrid shows a transfer pulse between rings."
              : visual.state === "success"
                ? "Succeeded: the scene holds a steady resting state until the next run."
                : "Failed: the failing segment is red and stopped pulsing."}
          {staticNote === null ? "" : ` ${staticNote}`}
        </p>

        <div className="flex flex-wrap items-center gap-2">
          {failureUnacknowledged ? (
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                if (lastExecution !== null) setAcknowledgedFailureId(lastExecution.id);
              }}
            >
              Acknowledge failure
            </Button>
          ) : null}
          <details className="text-caption text-ink-muted">
            <summary className="cursor-pointer text-accent-ink">About the visual</summary>
            <p className="mt-1">
              Cyan is the on-device ring, ion blue is cloud, amethyst is hybrid, and a red segment marks
              the path that failed.
            </p>
          </details>
        </div>
      </CardContent>
    </Card>
  );
}
