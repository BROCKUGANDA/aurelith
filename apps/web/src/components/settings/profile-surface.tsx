"use client";
/* eslint-disable react-hooks/set-state-in-effect -- the form is seeded once from the loaded profile document and the browser time-zone list; neither value exists during render. */

import { useEffect, useState } from "react";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SettingsGlyph } from "@/components/glyphs";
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
import { readProfileFields, saveProfile } from "@/lib/data/repositories/profile";
import { useModelProfiles } from "@/lib/models/use-model-profiles";
import { describeProfileSinks, planProfilePersistence, toDraft, type ProfileDraft } from "@/lib/settings/profile";
import { useAuthStore } from "@/stores/auth-store";

const TIME_ZONE_FALLBACK = ["UTC", "Europe/London", "Europe/Berlin", "America/New_York", "Asia/Dubai", "Asia/Singapore"];

function supportedTimeZones(): readonly string[] {
  try {
    if (typeof Intl.supportedValuesOf !== "function") return TIME_ZONE_FALLBACK;
    const zones = Intl.supportedValuesOf("timeZone");
    return zones.length > 0 ? zones : TIME_ZONE_FALLBACK;
  } catch {
    return TIME_ZONE_FALLBACK;
  }
}

export function ProfileSettingsSurface() {
  const { context, error } = useOrgContext();
  const uid = useAuthStore((state) => state.user?.uid ?? "");
  const queryClient = useQueryClient();
  const models = useModelProfiles();
  const [draft, setDraft] = useState<ProfileDraft | null>(null);
  const [current, setCurrent] = useState<ProfileDraft | null>(null);
  const [zones, setZones] = useState<readonly string[]>(TIME_ZONE_FALLBACK);

  const profile = useQuery({
    queryKey: ["user", uid, "profileFields"],
    enabled: uid.length > 0,
    queryFn: () => readProfileFields(uid),
  });

  useEffect(() => {
    setZones(supportedTimeZones());
  }, []);

  useEffect(() => {
    if (profile.data === undefined) return;
    const next = toDraft(profile.data);
    setCurrent(next);
    setDraft((existing) => existing ?? next);
  }, [profile.data]);

  const save = useMutation({
    mutationFn: async (values: ProfileDraft) => {
      if (current === null) throw new Error("profile not loaded");
      return saveProfile(uid, current, values);
    },
    onSuccess: async (plan) => {
      if (plan.errors.length > 0) return;
      toast.success("Profile saved", "Display name and preferences were written to their own sinks.");
      setCurrent(draft);
      await queryClient.invalidateQueries({ queryKey: ["user", uid, "profileFields"] });
    },
    onError: (cause: unknown) => {
      const normalized = toAurelithError(cause, { context: { operation: "profile.save" } });
      toast.error(normalized.definition.title, normalized.definition.recovery);
    },
  });

  if (context === null) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader title="Profile" description="Your display name, locale, time zone and default model." />
        {error === null ? <WorkspaceRequired feature="Profile settings" /> : <ErrorState error={error} />}
      </div>
    );
  }

  const modelOptions = (models.data?.profiles ?? []).map((entry) => ({
    value: entry.id,
    label: `${entry.id}${entry.available ? "" : " (unavailable)"}`,
  }));
  const plan = draft === null || current === null ? null : planProfilePersistence(current, draft);
  const zoneOptions = draft === null ? [] : [...new Set([draft.timeZone, ...zones])].filter((zone) => zone.length > 0);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Profile"
        description={`${context.orgName} · each field is written to a different sink. The table below says which, so nothing here is silently local.`}
        actions={
          <Badge tone="outline" size="sm">
            uid {uid.slice(0, 12)}
          </Badge>
        }
      />

      {profile.isLoading || draft === null ? (
        <Skeleton className="h-64" />
      ) : profile.error !== null ? (
        <ErrorState error={toAurelithError(profile.error, { context: { operation: "profile.read" } })} />
      ) : (
        <Card>
          <CardHeader>
            <span className="mb-1 flex size-9 items-center justify-center rounded-md border border-line bg-surface-secondary text-ink-muted">
              <SettingsGlyph size={18} />
            </span>
            <CardTitle>Server-persisted fields</CardTitle>
            <CardDescription>
              Display name is not in the <code className="font-mono">setUserPreferences</code> allowlist;
              it is written directly to <code className="font-mono">users/{uid}</code>, which the rules
              permit for the owner. The other three go through the callable.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            <Input
              label="Display name"
              value={draft.displayName}
              onChange={(event) => setDraft({ ...draft, displayName: event.target.value })}
              hint="1–120 characters. Written to users/{uid}.displayName."
            />
            <Input
              label="Locale (BCP-47)"
              value={draft.locale}
              onChange={(event) => setDraft({ ...draft, locale: event.target.value })}
              hint="Sent as setUserPreferences.locale; the server validates the BCP-47 shape."
            />
            <Select
              label="Time zone (IANA)"
              value={draft.timeZone}
              onChange={(event) => setDraft({ ...draft, timeZone: event.target.value })}
              options={zoneOptions.map((zone) => ({ value: zone, label: zone }))}
              hint="Sent as setUserPreferences.timeZone."
            />
            <Select
              label="Default model"
              value={modelOptions.some((option) => option.value === draft.defaultModelProfileId) ? draft.defaultModelProfileId : ""}
              onChange={(event) => setDraft({ ...draft, defaultModelProfileId: event.target.value })}
              options={[{ value: "", label: "Not set" }, ...modelOptions]}
              hint="Sent as setUserPreferences.defaultModelProfileId. Only registry ids are offered."
            />

            {plan === null ? null : plan.errors.length > 0 ? (
              <ul role="alert" className="flex flex-col gap-1 text-caption text-danger">
                {plan.errors.map((message) => (
                  <li key={message}>{message}</li>
                ))}
              </ul>
            ) : null}

            <div className="flex flex-wrap items-center gap-2">
              <Button
                loading={save.isPending}
                disabled={plan === null || plan.errors.length > 0}
                onClick={() => {
                  if (draft !== null) save.mutate(draft);
                }}
              >
                Save profile
              </Button>
              <Button
                variant="ghost"
                onClick={() => {
                  if (current !== null) setDraft(current);
                }}
              >
                Reset changes
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Which sink each field uses</CardTitle>
          <CardDescription>Read from the callable schema and the Firestore rules, not assumed.</CardDescription>
        </CardHeader>
        <CardContent>
          <dl className="flex flex-col gap-2 text-caption">
            {describeProfileSinks().map((entry) => (
              <div key={entry.field} className="flex flex-col gap-0.5 sm:flex-row sm:gap-2">
                <dt className="min-w-32 text-ink">{entry.field}</dt>
                <dd className="font-mono text-ink-muted">{entry.sink}</dd>
              </div>
            ))}
          </dl>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Local-only settings</CardTitle>
          <CardDescription>Not sent by this page, and not server-persisted.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-1.5 text-caption text-ink-muted">
          <p>· Theme, accent and motion live in this browser (localStorage key `aurelith.theme.v1`).</p>
          <p>· Execution policy preview and analytics opt-out from onboarding are local draft data.</p>
          <p>
            · Change appearance in <Link href="/app/settings/themes" className="text-accent-ink underline underline-offset-4">Themes</Link>{" "}
            and consent in <Link href="/app/settings/privacy" className="text-accent-ink underline underline-offset-4">Privacy</Link>.
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
