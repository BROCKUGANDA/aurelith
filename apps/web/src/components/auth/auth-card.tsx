import type { ReactNode } from "react";
import Link from "next/link";
import { Logo } from "@/components/brand/Logo";
import { EndorsementLockup } from "@/components/brand/EndorsementLockup";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { cn } from "@/lib/utils/cn";

export function AuthShell({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="flex items-center justify-between gap-3 border-b border-line-subtle px-4 py-3 sm:px-6">
        <Link href="/" aria-label="AURELITH home" className="flex items-center gap-3">
          <Logo variant="horizontal" height={26} />
        </Link>
        <Link
          href="/app"
          className="text-caption text-ink-muted underline-offset-4 hover:text-ink hover:underline"
        >
          Continue to workspace
        </Link>
      </header>

      <main id="main" tabIndex={-1} className="flex flex-1 flex-col items-center justify-center gap-6 p-4 outline-none sm:p-6">
        <div className="w-full max-w-md">{children}</div>
        <EndorsementLockup height={24} className="opacity-80" />
      </main>
    </div>
  );
}

export interface AuthCardProps {
  title: string;
  description: string;
  children: ReactNode;
  footer?: ReactNode;
  className?: string;
}

export function AuthCard({ title, description, children, footer, className }: AuthCardProps) {
  return (
    <Card className={cn("w-full", className)}>
      <CardHeader>
        <CardTitle as="h1">{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">{children}</CardContent>
      {footer === undefined ? null : (
        <div className="border-t border-line-subtle px-4 py-3 text-caption text-ink-muted">
          {footer}
        </div>
      )}
    </Card>
  );
}

export function Divider({ label }: { label: string }) {
  return (
    <div className="flex items-center gap-3" aria-hidden="true">
      <span className="h-px flex-1 bg-line-subtle" />
      <span className="text-[11px] tracking-wide text-ink-muted uppercase">{label}</span>
      <span className="h-px flex-1 bg-line-subtle" />
    </div>
  );
}
