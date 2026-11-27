"use client";

import dynamic from "next/dynamic";
import { ErrorBoundary } from "react-error-boundary";
import { useReducedMotion } from "@/lib/hooks/use-reduced-motion";

const IntelligenceOrb = dynamic(
  () => import("./intelligence-orb").then((module) => module.IntelligenceOrb),
  {
    ssr: false,
    loading: () => <OrbFallback />,
  },
);

function OrbFallback() {
  return (
    <div
      aria-hidden="true"
      className="h-full w-full rounded-full opacity-70 blur-2xl"
      style={{
        background:
          "radial-gradient(circle at 35% 35%, rgba(85,230,224,.55), transparent 55%), radial-gradient(circle at 65% 65%, rgba(166,138,255,.5), transparent 58%)",
      }}
    />
  );
}

/**
 * Keeps WebGL out of the server bundle and out of the critical path: the hero
 * renders a gradient immediately, then upgrades to the 3D object on the client.
 */
export function OrbMount() {
  const reducedMotion = useReducedMotion();

  return (
    <div
      className="relative h-[300px] w-full sm:h-[380px] lg:h-[440px]"
      data-motion-mode={reducedMotion ? "static" : "animated"}
    >
      {reducedMotion ? (
        // No Canvas at all under reduced motion: nothing rotates or pulses.
        <OrbFallback />
      ) : (
        <ErrorBoundary fallback={<OrbFallback />}>
          <IntelligenceOrb />
        </ErrorBoundary>
      )}
    </div>
  );
}
