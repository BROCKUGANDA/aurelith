"use client";

import { useState } from "react";
import { multiFactor, TotpMultiFactorGenerator, type MultiFactorUser, type TotpSecret } from "firebase/auth";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/field";
import { getFirebaseAuth } from "@/lib/firebase/client";

function currentFactorUser(): MultiFactorUser {
  const user = getFirebaseAuth().currentUser;
  if (user === null) throw new Error("Sign in again before managing multi-factor authentication.");
  return multiFactor(user);
}

export function MfaEnrollment() {
  const [secret, setSecret] = useState<TotpSecret | null>(null);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [, refresh] = useState(0);
  const auth = getFirebaseAuth();
  const currentUser = auth.currentUser;
  const factorUser = currentUser === null ? null : multiFactor(currentUser);
  const factors = factorUser?.enrolledFactors ?? [];

  const setup = async () => {
    setBusy(true); setError(null); setMessage(null);
    try {
      const session = await currentFactorUser().getSession();
      setSecret(await TotpMultiFactorGenerator.generateSecret(session));
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not start authenticator setup."); }
    finally { setBusy(false); }
  };

  const enroll = async () => {
    if (secret === null || !/^\d{6}$/.test(code)) return;
    setBusy(true); setError(null);
    try {
      const assertion = TotpMultiFactorGenerator.assertionForEnrollment(secret, code);
      await currentFactorUser().enroll(assertion, "Authenticator app");
      await getFirebaseAuth().currentUser?.reload();
      await getFirebaseAuth().currentUser?.getIdToken(true);
      setSecret(null); setCode(""); setMessage("Authenticator enrolled. Sign in again to obtain an MFA-backed token."); refresh((value) => value + 1);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Verification failed; no factor was enrolled."); }
    finally { setBusy(false); }
  };

  const unenroll = async (factor: (typeof factors)[number]) => {
    setBusy(true); setError(null);
    try {
      await currentFactorUser().unenroll(factor);
      await getFirebaseAuth().currentUser?.getIdToken(true);
      setMessage("Factor removed. Sign in again before using sensitive operations."); refresh((value) => value + 1);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not remove the factor."); }
    finally { setBusy(false); }
  };

  return (
    <Card>
      <CardHeader><CardTitle>Authenticator app (TOTP)</CardTitle><CardDescription>Firebase verifies the one-time code before enrollment. Setup keys and verification codes are never sent to an AURELITH callable.</CardDescription></CardHeader>
      <CardContent className="flex flex-col gap-3">
        {factors.map((factor) => <div key={factor.uid} className="flex items-center justify-between gap-3 rounded-md border border-line p-3"><span>{factor.displayName ?? "Authenticator"}<span className="block text-caption text-ink-muted">{factor.factorId}</span></span><Button size="sm" variant="destructive" loading={busy} onClick={() => void unenroll(factor)}>Remove factor</Button></div>)}
        {secret === null ? <Button loading={busy} onClick={() => void setup()} disabled={factors.length > 0}>Set up authenticator</Button> : (
          <div className="flex flex-col gap-3 rounded-md border border-line bg-surface-secondary p-3">
            <p className="text-body-sm">Add a time-based account in your authenticator app and enter the setup key manually.</p>
            <Input label="Manual setup key" value={secret.secretKey} readOnly autoComplete="off" />
            <Input label="Verification code" inputMode="numeric" autoComplete="one-time-code" value={code} maxLength={6} onChange={(event) => setCode(event.target.value.replace(/\D/g, ""))} />
            <Button loading={busy} disabled={!/^\d{6}$/.test(code)} onClick={() => void enroll()}>Verify and enroll</Button>
          </div>
        )}
        {message === null ? null : <p role="status" className="text-caption text-success">{message}</p>}
        {error === null ? null : <p role="alert" className="text-caption text-danger">{error}</p>}
      </CardContent>
    </Card>
  );
}
