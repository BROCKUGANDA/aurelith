"use client";

import { useState } from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ShieldGlyph } from "@/components/glyphs";
import { PageHeader } from "@/components/shell/page-header";
import { WorkspaceRequired } from "@/components/shell/workspace-required";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ErrorState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/field";
import { Select } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/stores/toast-store";
import { toAurelithError } from "@/lib/domain/errors";
import { useOrgContext } from "@/lib/data/hooks";
import {
  MAX_DEVICES_PER_USER,
  maskToken,
  readDevices,
  registerDevice,
  removeDevice,
  type DeviceRecord,
} from "@/lib/data/repositories/devices";
import { formatRelativeTime } from "@/lib/utils/date";
import { useAuthStore } from "@/stores/auth-store";
import { enableBrowserPush, stopForegroundPush } from "./browser-push";

const PLATFORMS: readonly DeviceRecord["platform"][] = ["web", "ios", "android"];

export function SecuritySettingsSurface() {
  const { context, error } = useOrgContext();
  const uid = useAuthStore((state) => state.user?.uid ?? "");
  const user = useAuthStore((state) => state.user);
  const claims = useAuthStore((state) => state.claims);
  const queryClient = useQueryClient();
  const [token, setToken] = useState("");
  const [platform, setPlatform] = useState<DeviceRecord["platform"]>("web");
  const [lastRegistered, setLastRegistered] = useState<string | null>(null);
  const [pushConsent, setPushConsent] = useState(false);
  const [browserPushPending, setBrowserPushPending] = useState(false);

  const devices = useQuery({
    queryKey: ["user", uid, "devices"],
    enabled: uid.length > 0,
    queryFn: () => readDevices(uid),
  });

  const register = useMutation({
    mutationFn: () => registerDevice(token, platform),
    onSuccess: async (result) => {
      if (!result.registered) {
        toast.error("Not registered", `The server refused: ${result.reason ?? "unknown reason"}.`);
        return;
      }
      setToken("");
      setLastRegistered(
        `Registered. ${result.deviceCount ?? "?"} of ${result.maxDevices ?? MAX_DEVICES_PER_USER} device slots used.`,
      );
      await queryClient.invalidateQueries({ queryKey: ["user", uid, "devices"] });
    },
    onError: (cause: unknown) => {
      const normalized = toAurelithError(cause, { context: { operation: "devices.register" } });
      toast.error(normalized.definition.title, normalized.definition.recovery);
    },
  });

  const remove = useMutation({
    mutationFn: (value: string) => removeDevice(value),
    onSuccess: async (result) => {
      if (!result.removed) {
        toast.info("Token already absent", "The server had no matching device token.");
      }
      await queryClient.invalidateQueries({ queryKey: ["user", uid, "devices"] });
    },
    onError: (cause: unknown) => {
      const normalized = toAurelithError(cause, { context: { operation: "devices.remove" } });
      toast.error(normalized.definition.title, normalized.definition.recovery);
    },
  });

  if (context === null) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader title="Security" description="Session, device tokens and account actions." />
        {error === null ? <WorkspaceRequired feature="Security settings" /> : <ErrorState error={error} />}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Security"
        description={`${context.orgName} · session facts come from the verified token; device tokens are read from your own user document.`}
        actions={
          <Badge tone={claims?.mfa === true ? "success" : "warning"} size="sm">
            {claims?.mfa === true ? "MFA enrolled" : "MFA not enrolled"}
          </Badge>
        }
      />

      <Card>
        <CardHeader>
          <span className="mb-1 flex size-9 items-center justify-center rounded-md border border-line bg-surface-secondary text-ink-muted">
            <ShieldGlyph size={18} />
          </span>
          <CardTitle>Session</CardTitle>
          <CardDescription>Read from Firebase Authentication&apos;s current user and claims.</CardDescription>
        </CardHeader>
        <CardContent>
          <dl className="grid gap-3 text-caption sm:grid-cols-2">
            <div>
              <dt className="text-ink-muted">Signed in as</dt>
              <dd className="font-mono text-ink-secondary">{user?.email ?? "no email on this account"}</dd>
            </div>
            <div>
              <dt className="text-ink-muted">Provider</dt>
              <dd className="font-mono text-ink-secondary">{claims?.signInProvider ?? "not reported"}</dd>
            </div>
            <div>
              <dt className="text-ink-muted">Email verified</dt>
              <dd className="text-ink-secondary">{user?.emailVerified === true ? "yes" : "no"}</dd>
            </div>
            <div>
              <dt className="text-ink-muted">MFA</dt>
              <dd className="text-ink-secondary">
                {claims?.mfa === true
                  ? "enrolled"
                  : "not enrolled — set up an authenticator on the MFA page"}
              </dd>
            </div>
          </dl>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Device tokens</CardTitle>
          <CardDescription>
            `registerDeviceToken` keeps the {MAX_DEVICES_PER_USER} most recently seen tokens and evicts the
            oldest silently. There is no over-cap error to show — the callable returns the current count
            instead.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <div className="flex flex-col gap-3 rounded-md border border-line bg-surface-secondary/40 p-3">
            <label className="flex items-start gap-2 text-body-sm">
              <input type="checkbox" className="mt-1" checked={pushConsent} onChange={(event) => {
                setPushConsent(event.target.checked);
                if (!event.target.checked) { stopForegroundPush(); setToken(""); }
              }} />
              <span>I consent to browser push notifications<span className="block text-caption text-ink-muted">Consent is required before permission prompts, service-worker registration or FCM token acquisition. Foreground messages open as browser notifications.</span></span>
            </label>
            <Button size="sm" variant="secondary" loading={browserPushPending} disabled={!pushConsent || uid === ""} onClick={() => {
              setBrowserPushPending(true);
              void enableBrowserPush(pushConsent)
                .then(async (browserToken) => {
                  setToken(browserToken);
                  const result = await registerDevice(browserToken, "web");
                  if (!result.registered) toast.error("Not registered", result.reason ?? "The server refused this device.");
                  else setLastRegistered("This browser is registered for push notifications.");
                  await queryClient.invalidateQueries({ queryKey: ["user", uid, "devices"] });
                })
                .catch((cause: unknown) => {
                  const normalized = toAurelithError(cause, { context: { operation: "devices.browser_push" } });
                  toast.error("Push setup failed", normalized.definition.explanation);
                })
                .finally(() => setBrowserPushPending(false));
            }}>Enable this browser</Button>
          </div>
          {devices.isLoading ? (
            <Skeleton className="h-16" />
          ) : devices.error !== null ? (
            <ErrorState error={toAurelithError(devices.error, { context: { operation: "devices.read" } })} />
          ) : (devices.data ?? []).length === 0 ? (
            <p className="text-caption text-ink-muted">
              No device tokens are registered for this account. Push delivery is therefore impossible
              until one is added.
            </p>
          ) : (
            <ul className="flex flex-col gap-2">
              {(devices.data ?? []).map((device) => (
                <li
                  key={device.token}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-line bg-surface p-2.5"
                >
                  <span className="flex flex-col gap-0.5">
                    <span className="font-mono text-caption text-ink">{maskToken(device.token)}</span>
                    <span className="text-[11px] text-ink-muted">
                      {device.platform} · last seen{" "}
                      {device.lastSeenAtMs === 0
                        ? "not reported"
                        : formatRelativeTime(new Date(device.lastSeenAtMs).toISOString())}
                    </span>
                  </span>
                  <Button
                    size="sm"
                    variant="ghost"
                    loading={remove.isPending && remove.variables === device.token}
                    onClick={() => remove.mutate(device.token)}
                  >
                    Remove
                  </Button>
                </li>
              ))}
            </ul>
          )}

          <form
            className="flex flex-col gap-3 rounded-md border border-line bg-surface-secondary/40 p-3"
            onSubmit={(event) => {
              event.preventDefault();
              if (token.trim().length >= 20) register.mutate();
            }}
          >
            <Input
              label="FCM registration token"
              value={token}
              onChange={(event) => setToken(event.target.value)}
              hint="At least 20 characters. Use Enable this browser after consent, or paste a token from your native push service."
            />
            <Select
              label="Platform"
              value={platform}
              onChange={(event) => {
                const value = event.target.value;
                if (value === "web" || value === "ios" || value === "android") setPlatform(value);
              }}
              options={PLATFORMS.map((value) => ({ value, label: value }))}
            />
            <div className="flex flex-wrap items-center gap-2">
              <Button type="submit" size="sm" loading={register.isPending} disabled={token.trim().length < 20}>
                Register token
              </Button>
              {lastRegistered === null ? null : (
                <span className="text-caption text-ink-muted">{lastRegistered}</span>
              )}
            </div>
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Sign out everywhere</CardTitle>
          <CardDescription>
            Not supported by this server. There is no standalone revoke-all-sessions callable:
            <code className="font-mono"> revokeRefreshTokens</code> is invoked only inside{" "}
            <code className="font-mono">requestAccountDeletion</code> (and by a platform admin action).
            Signing out here ends this browser session only.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap gap-3 text-caption">
          <Link href="/app/settings/data" className="text-accent-ink underline underline-offset-4">
            Account export and deletion
          </Link>
          <Link href="/app/settings/profile" className="text-accent-ink underline underline-offset-4">
            Profile settings
          </Link>
        </CardContent>
      </Card>
    </div>
  );
}
