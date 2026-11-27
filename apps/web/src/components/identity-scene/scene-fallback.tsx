"use client";

import { LoadingEmblem } from "@/components/brand/LoadingEmblem";

/**
 * Static stand-in for the 3D scene: the brand emblem plus the reason. Used when
 * WebGL is unavailable, when the scene throws, and as the Suspense fallback body.
 */
export function SceneFallback({ note }: { readonly note: string }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 p-4 text-center">
      <LoadingEmblem size={64} label="Identity scene" />
      <p className="max-w-sm text-caption text-ink-muted">{note}</p>
    </div>
  );
}
