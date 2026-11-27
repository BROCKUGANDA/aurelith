"use client";
import { RouteError } from "@/components/ui/route-state";
export default function Error({ error, reset }: { error: unknown; reset: () => void }) {
  return <RouteError error={error} reset={reset} />;
}
