import Link from "next/link";
import { Compass } from "lucide-react";
import { Logo } from "@/components/brand/Logo";

export default function NotFound() {
  return (
    <div className="flex min-h-dvh flex-col items-center justify-center gap-4 p-6 text-center">
      <Logo variant="symbol" height={40} />
      <p className="font-mono text-caption text-ink-muted">404</p>
      <h1 className="text-title text-ink">This surface does not exist</h1>
      <p className="max-w-md text-body text-ink-muted">
        The path may have moved, or it belongs to a capability that is not part of this phase.
      </p>
      <div className="flex flex-wrap items-center justify-center gap-2">
        <Link
          href="/app"
          className="inline-flex h-10 items-center gap-2 rounded-md bg-accent px-4 text-label font-medium text-accent-fg hover:bg-accent-hover"
        >
          <Compass aria-hidden="true" className="size-4" />
          Open workspace
        </Link>
        <Link
          href="/"
          className="inline-flex h-10 items-center rounded-md border border-line bg-surface-secondary px-4 text-label text-ink hover:bg-surface-elevated"
        >
          Back to home
        </Link>
      </div>
    </div>
  );
}
