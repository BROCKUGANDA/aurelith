"use client";

import Link from "next/link";
import { ModelGlyph } from "@/components/glyphs";
import { PageHeader } from "@/components/shell/page-header";
import { WorkspaceRequired } from "@/components/shell/workspace-required";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ErrorState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { useOrgContext } from "@/lib/data/hooks";
import { NOT_DECLARED, groupProfilesByProvider } from "@/lib/models/registry";
import { useModelProfiles } from "@/lib/models/use-model-profiles";

/**
 * The full registry, grouped by provider. Every value is a declared attribute
 * from `listModelProfiles`; the page adds no measurement of its own.
 */
export function ModelRegistrySurface() {
  const { context, error } = useOrgContext();
  const models = useModelProfiles();

  if (context === null) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader title="Model registry" description="Every profile this deployment declares." />
        {error === null ? <WorkspaceRequired feature="The model registry" /> : <ErrorState error={error} />}
      </div>
    );
  }

  const groups = models.data === undefined ? [] : groupProfilesByProvider(models.data.profiles);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Model registry"
        description={`${context.orgName} · grouped by provider. This is a static snapshot: no row is probed, benchmarked or priced by this page.`}
        breadcrumbs={[{ label: "Models", href: "/app/models" }, { label: "Registry" }]}
        actions={
          <Link href="/app/models/compare">
            <Button size="sm" variant="secondary">
              Compare
            </Button>
          </Link>
        }
      />

      {models.isLoading ? (
        <div className="flex flex-col gap-2">
          <Skeleton className="h-32" />
          <Skeleton className="h-32" />
        </div>
      ) : models.error !== null ? (
        <ErrorState error={models.error} />
      ) : groups.length === 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>No profiles declared</CardTitle>
            <CardDescription>
              The registry returned an empty list. Nothing is substituted from the client bundle.
            </CardDescription>
          </CardHeader>
        </Card>
      ) : (
        groups.map((group) => (
          <Card key={group.provider}>
            <CardHeader>
              <span className="mb-1 flex size-9 items-center justify-center rounded-md border border-line bg-surface-secondary text-ink-muted">
                <ModelGlyph size={18} />
              </span>
              <CardTitle>{group.provider}</CardTitle>
              <CardDescription>
                {group.profiles.length} profile{group.profiles.length === 1 ? "" : "s"} declared for
                this provider.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <div className="w-full overflow-x-auto rounded-md border border-line">
                <table className="w-full min-w-[48rem] border-collapse text-left text-body">
                  <caption className="sr-only">Profiles for {group.provider}</caption>
                  <thead className="border-b border-line bg-surface-secondary/60">
                    <tr>
                      {[
                        "Id",
                        "Modalities",
                        "Context limit",
                        "Capabilities",
                        "Environment",
                        "Cost class",
                        "Status",
                      ].map((column) => (
                        <th key={column} scope="col" className="px-3 py-2.5 text-label font-medium text-ink-muted">
                          {column}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line-subtle">
                    {group.profiles.map((profile) => (
                      <tr key={profile.id} className="align-top">
                        <th scope="row" className="px-3 py-2.5 font-mono text-caption font-normal text-ink-secondary">
                          {profile.id}
                        </th>
                        <td className="px-3 py-2.5 text-caption text-ink-muted">
                          {profile.modalities.join(", ") || NOT_DECLARED}
                        </td>
                        <td className="px-3 py-2.5 font-mono text-caption text-ink-muted">
                          {profile.contextLimitTokens === null
                            ? NOT_DECLARED
                            : `${new Intl.NumberFormat("en-US").format(profile.contextLimitTokens)} tokens`}
                        </td>
                        <td className="px-3 py-2.5 text-caption text-ink-muted">
                          {profile.capabilities.join(", ") || NOT_DECLARED}
                        </td>
                        <td className="px-3 py-2.5 text-caption text-ink-muted">
                          {profile.executionEnvironment}
                        </td>
                        <td className="px-3 py-2.5 text-caption text-ink-muted">{profile.costClass}</td>
                        <td className="px-3 py-2.5 text-caption text-ink-muted">
                          <span className="flex flex-wrap items-center gap-1.5">
                            <Badge tone={profile.available ? "success" : "warning"} size="sm">
                              {profile.available ? "available" : "unavailable"}
                            </Badge>
                            {profile.deprecated ? (
                              <Badge tone="neutral" size="sm">
                                deprecated
                              </Badge>
                            ) : null}
                          </span>
                          {profile.available ? null : (
                            <span className="mt-1 block font-mono text-[11px] text-ink-muted">
                              reason: {profile.unavailableReason ?? "not stated"}
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </CardContent>
          </Card>
        ))
      )}

      <p className="text-caption text-ink-muted">
        “Unavailable” reasons are rendered exactly as the registry returns them (
        <code className="font-mono">unavailableReason</code>), including{" "}
        <code className="font-mono">model_retired</code>,{" "}
        <code className="font-mono">provider_not_wired</code> and{" "}
        <code className="font-mono">on_device_runtime_not_shipped</code>. A missing reason is shown as
        “not stated”, never inferred.
      </p>
    </div>
  );
}
