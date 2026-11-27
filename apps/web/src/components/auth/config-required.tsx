import Link from "next/link";
import { ShieldGlyph } from "@/components/glyphs";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { MISSING_FIREBASE_ENV_KEYS } from "@/lib/firebase/config";

/**
 * Truthful configuration state: lists the exact absent variables and what is
 * therefore impossible. No form is rendered, so no path can imply a working
 * credential flow.
 */
export function ConfigRequired({ purpose }: { purpose: string }) {
  return (
    <Card>
      <CardHeader>
        <Badge tone="warning" size="sm" className="w-fit">
          Configuration required
        </Badge>
        <CardTitle className="mt-2">Firebase is not configured</CardTitle>
        <CardDescription>
          {purpose} is disabled because the Firebase web configuration is absent. The workspace still
          runs in local demo mode; nothing here simulates an authenticated session.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <p className="text-caption text-ink-muted">
          Missing values ({MISSING_FIREBASE_ENV_KEYS.length}):
        </p>
        <ul className="flex flex-col gap-1 font-mono text-caption text-ink-secondary">
          {MISSING_FIREBASE_ENV_KEYS.map((key) => (
            <li key={key}>• {key}</li>
          ))}
        </ul>
        <div className="flex items-start gap-2 rounded-sm border border-line bg-surface-secondary p-2.5 text-caption text-ink-muted">
          <ShieldGlyph size={14} className="mt-0.5 shrink-0" />
          <p>
            Copy <code className="font-mono">.env.example</code> to{" "}
            <code className="font-mono">apps/web/.env.local</code>, fill the values, and restart the
            dev server.{" "}
            <Link
              href="/docs#configuration"
              className="text-accent-ink underline underline-offset-4 hover:text-accent-ink"
            >
              Configuration guide
            </Link>
          </p>
        </div>
      </CardContent>
    </Card>
  );
}
