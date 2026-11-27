"use client";

import { Suspense, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfigRequired } from "@/components/auth/config-required";
import { callFunction } from "@/lib/firebase/functions";
import { isFirebaseConfigured } from "@/lib/firebase/config";
import { toAurelithError } from "@/lib/domain/errors";

function UnsubscribeForm() {
  const params = useSearchParams();
  const token = params.get("token") ?? "";
  const [pending, setPending] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!isFirebaseConfigured) return <ConfigRequired purpose="Digest unsubscribe" />;

  const submit = async () => {
    setPending(true);
    setError(null);
    try {
      await callFunction<{ token: string }, { unsubscribed: boolean }>(
        "unsubscribeNotificationDigest",
        { token },
      );
      setDone(true);
    } catch (cause) {
      const normalized = toAurelithError(cause);
      setError(normalized.definition.explanation);
    } finally {
      setPending(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle as="h1">Digest email preferences</CardTitle>
        <CardDescription>
          This disables digest email for every notification category. Mandatory security in-app alerts are unchanged.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {done ? <p role="status">Digest email is disabled for this account.</p> : null}
        {error === null ? null : <p role="alert">{error}</p>}
        {done ? null : (
          <Button loading={pending} disabled={token.length === 0} onClick={() => void submit()}>
            Unsubscribe from digest email
          </Button>
        )}
        <Link href="/app/settings/notifications" className="text-accent-ink underline-offset-4 hover:underline">
          Manage all notification preferences
        </Link>
      </CardContent>
    </Card>
  );
}

export default function UnsubscribePage() {
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-lg items-center px-4 py-16">
      <Suspense fallback={<p>Loading unsubscribe request…</p>}>
        <UnsubscribeForm />
      </Suspense>
    </main>
  );
}
