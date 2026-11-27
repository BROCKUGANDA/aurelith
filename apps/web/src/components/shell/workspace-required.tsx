import type { ReactNode } from "react";
import Link from "next/link";
import { LockGlyph, NucleusGlyph } from "@/components/glyphs";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

/**
 * Shown when a surface needs a real workspace. Everything here is server-backed,
 * so local demo mode cannot stand in for it — saying so is the honest state.
 */
export function WorkspaceRequired({
  feature,
  children,
}: {
  feature: string;
  children?: ReactNode;
}) {
  return (
    <Card>
      <CardHeader>
        <span className="mb-1 flex size-9 items-center justify-center rounded-md border border-line bg-surface-secondary text-ink-muted">
          <LockGlyph size={18} />
        </span>
        <CardTitle>{feature} requires a workspace</CardTitle>
        <CardDescription>
          This surface reads and writes Firestore with your organization membership. It is not
          available in local demo mode, and nothing here is simulated to look connected.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <ul className="flex flex-col gap-1.5 text-caption text-ink-secondary">
          <li>· Configure Firebase and sign in with an account that has an active membership.</li>
          <li>· Writes are authorized by firestore.rules; the UI only mirrors those rules.</li>
          <li>· Cloud inference, uploads and runs are server-metered and server-authorized.</li>
        </ul>
        <div className="flex flex-wrap items-center gap-2">
          <Link
            href="/auth/sign-in"
            className="inline-flex h-9 items-center gap-2 rounded-sm bg-accent px-3 text-label font-medium text-accent-fg hover:bg-accent-hover"
          >
            <NucleusGlyph size={14} />
            Sign in
          </Link>
          <Link
            href="/docs#configuration"
            className="text-caption text-accent-ink underline underline-offset-4"
          >
            Configuration guide
          </Link>
          <Badge tone="outline" size="sm">
            Local demo mode
          </Badge>
        </div>
        {children}
      </CardContent>
    </Card>
  );
}
