import { SkeletonText } from "./skeleton";
import { ErrorState } from "./empty-state";
import { toAurelithError } from "@/lib/domain/errors";

export function RouteLoading() {
  return (
    <div
      role="status"
      aria-label="Loading page"
      className="mx-auto flex w-full max-w-[var(--layout-content)] flex-col gap-6 px-4 py-8 sm:px-6"
    >
      <span className="sr-only">Loading page</span>
      <div
        className="h-9 w-64 animate-pulse rounded-sm bg-surface-secondary motion-reduce:animate-none"
        aria-hidden="true"
      />
      <div
        className="h-4 w-full max-w-xl animate-pulse rounded-sm bg-surface-secondary motion-reduce:animate-none"
        aria-hidden="true"
      />
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4" aria-hidden="true">
        {Array.from({ length: 4 }, (_, index) => (
          <div key={index} className="h-28 rounded-lg border border-line bg-surface-elevated" />
        ))}
      </div>
      <div className="rounded-lg border border-line bg-surface-elevated p-4">
        <SkeletonText lines={5} />
      </div>
    </div>
  );
}

export function RouteError({
  error,
  reset,
}: {
  readonly error: unknown;
  readonly reset: () => void;
}) {
  const normalized = toAurelithError(error);
  const digest =
    error instanceof Error && "digest" in error && typeof error.digest === "string"
      ? error.digest
      : null;
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 px-4 py-12 sm:px-6">
      <ErrorState error={normalized} onRetry={reset} />
      {digest ? <p className="font-mono text-caption text-ink-muted">Reference: {digest}</p> : null}
    </div>
  );
}
