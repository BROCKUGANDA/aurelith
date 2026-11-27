"use client";

import Link from "next/link";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ModelGlyph } from "@/components/glyphs";
import { PageHeader } from "@/components/shell/page-header";
import { WorkspaceRequired } from "@/components/shell/workspace-required";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ErrorState } from "@/components/ui/empty-state";
import { Select } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/stores/toast-store";
import { toAurelithError } from "@/lib/domain/errors";
import { useOrgContext } from "@/lib/data/hooks";
import { groupProfilesByProvider, type ModelProfilesSnapshot } from "@/lib/models/registry";
import { setDefaultModelProfileId } from "@/lib/models/preferences";
import { useDefaultModelProfileId, useModelProfiles } from "@/lib/models/use-model-profiles";

function RegistrySummary({ snapshot }: { readonly snapshot: ModelProfilesSnapshot }) {
  const groups = groupProfilesByProvider(snapshot.profiles);
  const available = snapshot.profiles.filter((profile) => profile.available).length;
  return (
    <dl className="grid gap-3 text-caption sm:grid-cols-3">
      <div>
        <dt className="text-ink-muted">Profiles declared</dt>
        <dd className="text-body text-ink">{snapshot.profiles.length}</dd>
      </div>
      <div>
        <dt className="text-ink-muted">Available here</dt>
        <dd className="text-body text-ink">{available}</dd>
      </div>
      <div>
        <dt className="text-ink-muted">Providers</dt>
        <dd className="text-body text-ink">{groups.map((group) => group.provider).join(", ") || "none"}</dd>
      </div>
    </dl>
  );
}

export function ModelsSurface() {
  const { context, error } = useOrgContext();
  const models = useModelProfiles();
  const preference = useDefaultModelProfileId();
  const queryClient = useQueryClient();

  const save = useMutation({
    mutationFn: (modelId: string) => setDefaultModelProfileId(modelId),
    onSuccess: async () => {
      toast.success("Default model saved", "setUserPreferences accepted defaultModelProfileId.");
      await queryClient.invalidateQueries({ queryKey: ["user"] });
    },
    onError: (cause: unknown) => {
      const normalized = toAurelithError(cause, { context: { operation: "models.default" } });
      toast.error(normalized.definition.title, normalized.definition.recovery);
    },
  });

  if (context === null) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader title="Models" description="The model registry this deployment can route to." />
        {error === null ? <WorkspaceRequired feature="The model registry" /> : <ErrorState error={error} />}
      </div>
    );
  }

  const profiles = models.data?.profiles ?? [];
  const options = profiles.map((profile) => ({
    value: profile.id,
    label: `${profile.id} · ${profile.provider}${profile.available ? "" : " (unavailable)"}`,
  }));
  const current = preference.data ?? "";

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Models"
        description={`${context.orgName} · the registry is a static snapshot from the server. It declares attributes; it does not probe providers or measure latency.`}
        actions={
          <div className="flex flex-wrap gap-2">
            <Link href="/app/models/registry">
              <Button size="sm" variant="secondary">
                Full registry
              </Button>
            </Link>
            <Link href="/app/models/compare">
              <Button size="sm">Compare models</Button>
            </Link>
          </div>
        }
      />

      <Card>
        <CardHeader>
          <span className="mb-1 flex size-9 items-center justify-center rounded-md border border-line bg-surface-secondary text-ink-muted">
            <ModelGlyph size={18} />
          </span>
          <CardTitle>Registry summary</CardTitle>
          <CardDescription>
            “Available” means this deployment can route to the profile today. Everything else is
            listed with the reason it cannot be used.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {models.isLoading ? (
            <Skeleton className="h-16" />
          ) : models.error !== null ? (
            <ErrorState error={models.error} />
          ) : models.data === undefined ? null : (
            <RegistrySummary snapshot={models.data} />
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Default model preference</CardTitle>
          <CardDescription>
            Stored on your own user document as{" "}
            <code className="font-mono">defaultModelProfileId</code>. It is written through{" "}
            <code className="font-mono">setUserPreferences</code>, whose allowlist accepts this field;
            it is a preference, not an entitlement.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {preference.isLoading ? (
            <Skeleton className="h-10" />
          ) : preference.error !== null ? (
            <ErrorState error={preference.error} compact />
          ) : (
            <>
              <p className="text-caption text-ink-muted">
                Current value:{" "}
                <span className="font-mono text-ink-secondary">{current.length === 0 ? "not set" : current}</span>
              </p>
              <Select
                label="Default model"
                value={options.some((option) => option.value === current) ? current : ""}
                onChange={(event) => {
                  const value = event.target.value;
                  if (value.length > 0) save.mutate(value);
                }}
                options={[{ value: "", label: "Not set" }, ...options]}
                hint="Only profiles from this registry are offered. The server accepts a string; this page never sends one it did not list."
                disabled={save.isPending || options.length === 0}
              />
              {save.isPending ? <p className="text-caption text-ink-muted">Saving…</p> : null}
            </>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>What this page does not do</CardTitle>
          <CardDescription>The registry is declaration-only.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-1.5 text-caption text-ink-muted">
          <p>· No live availability probe: the snapshot is static until the server redeploys.</p>
          <p>· No benchmark, throughput or latency figures: none are declared, so none are shown.</p>
          <p>
            · Changing the default does not re-route existing conversations; it is the preference a
            new execution reads, and the router still decides per request.
          </p>
          <p>
            · Unavailable profiles stay listed with{" "}
            <code className="font-mono">unavailableReason</code> so the gap is visible.
          </p>
        </CardContent>
      </Card>

      <div className="flex flex-wrap gap-2">
        <Badge tone="outline" size="sm">
          static snapshot
        </Badge>
        <Badge tone="outline" size="sm">
          declared attributes only
        </Badge>
      </div>
    </div>
  );
}
