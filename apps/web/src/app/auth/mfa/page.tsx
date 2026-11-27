"use client";

import Link from "next/link";
import { ConsentGlyph, LockGlyph } from "@/components/glyphs";
import { Badge } from "@/components/ui/badge";
import { AuthCard } from "@/components/auth/auth-card";
import { ConfigRequired } from "@/components/auth/config-required";
import { isFirebaseConfigured } from "@/lib/firebase/config";
import { useAuth } from "@/lib/hooks/use-auth";
import { MfaEnrollment } from "./mfa-enrollment";

export default function MfaPage() {
  const { user, claims } = useAuth();
  if (!isFirebaseConfigured) return <ConfigRequired purpose="Multi-factor authentication" />;

  return (
    <AuthCard title="Second factor" description="Enroll and manage an authenticator app with Firebase Authentication." footer={<Link href="/app" className="text-accent-ink underline-offset-4 hover:underline">Back to workspace</Link>}>
      <div className="flex items-center justify-between gap-3 rounded-md border border-line bg-surface-secondary p-3">
        <span className="flex items-center gap-2 text-body text-ink"><LockGlyph size={16} className="text-ink-muted" />Current token</span>
        <Badge tone={claims?.mfa === true ? "success" : "warning"} size="sm">{claims?.mfa === true ? "MFA verified" : "Password-only"}</Badge>
      </div>
      {user === null ? <p role="alert" className="text-body-sm">Sign in again to manage multi-factor authentication.</p> : <MfaEnrollment />}
      <p className="flex items-start gap-2 text-caption text-ink-muted"><ConsentGlyph size={16} className="mt-0.5 shrink-0" />Enrollment updates Firebase Auth directly. Server operations that require a fresh second factor validate the verified ID token&apos;s <code>firebase.sign_in_second_factor</code> and <code>auth_time</code> claims; the client cannot assert MFA on the server&apos;s behalf.</p>
    </AuthCard>
  );
}
