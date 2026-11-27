"use client";

import { ErrorState } from "@/components/ui/empty-state";
import { AurelithError } from "@/lib/domain/errors";

export function CatalogueErrorDemo() {
  return <ErrorState error={new AurelithError("MODEL_UNAVAILABLE")} compact />;
}
