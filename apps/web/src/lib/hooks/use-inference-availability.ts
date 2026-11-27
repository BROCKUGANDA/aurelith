"use client";

import { useEffect, useState } from "react";
import { hybridInferenceClient } from "@/lib/inference/hybrid-client";
import type { AvailabilitySnapshot } from "@/lib/inference/hybrid-client";

/**
 * Real availability of local and cloud inference. Re-measured when the browser
 * regains or loses connectivity. Returns `null` until the first measurement, so
 * the UI never claims availability it has not checked.
 */
export function useInferenceAvailability(): AvailabilitySnapshot | null {
  const [snapshot, setSnapshot] = useState<AvailabilitySnapshot | null>(null);

  useEffect(() => {
    let cancelled = false;

    const measure = () => {
      void hybridInferenceClient.availability().then((result) => {
        if (!cancelled) setSnapshot(result);
      });
    };

    measure();
    window.addEventListener("online", measure);
    window.addEventListener("offline", measure);

    return () => {
      cancelled = true;
      window.removeEventListener("online", measure);
      window.removeEventListener("offline", measure);
    };
  }, []);

  return snapshot;
}
