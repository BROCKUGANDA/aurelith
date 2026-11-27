"use client";

import { useState } from "react";
import Link from "next/link";
import { PageHeader } from "@/components/shell/page-header";
import { WorkspaceRequired } from "@/components/shell/workspace-required";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ErrorState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { useOrgContext } from "@/lib/data/hooks";
import { compareSelectionError, comparisonRows, type ModelProfile } from "@/lib/models/registry";
import { useModelProfiles } from "@/lib/models/use-model-profiles";

/**
 * Side-by-side comparison of declared attributes only. There is no benchmark,
 * throughput, latency or price row — the registry declares none, and inventing
 * one would make this page a spec sheet for something that was never measured.
 */
export function ModelCompareSurface() {
  const { context, error } = useOrgContext();
  const models = useModelProfiles();
  const [selectedIds, setSelectedIds] = useState<readonly string[]>([]);

  if (context === null) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader title="Compare models" description="Declared attributes side by side." />
        {error === null ? <WorkspaceRequired feature="Model comparison" /> : <ErrorState error={error} />}
      </div>
    );
  }

  const profiles = models.data?.profiles ?? [];
  const selected: readonly ModelProfile[] = selectedIds
    .map((id) => profiles.find((profile) => profile.id === id))
    .filter((profile): profile is ModelProfile => profile !== undefined);
  const selectionError = compareSelectionError(selected);
  const rows = selected.length === 0 ? [] : comparisonRows(selected);

  const toggle = (id: string) => {
    setSelectedIds((current) =>
      current.includes(id)
        ? current.filter((entry) => entry !== id)
        : current.length >= 4
          ? current
          : [...current, id],
    );
  };

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Compare models"
        description={`${context.orgName} · select 2–4 profiles. Every cell is a declared attribute; “not declared” means the registry has no value, not that the value is zero.`}
        breadcrumbs={[{ label: "Models", href: "/app/models" }, { label: "Compare" }]}
        actions={
          <Link href="/app/models/registry">
            <Button size="sm" variant="secondary">
              Full registry
            </Button>
          </Link>
        }
      />

      <Card>
        <CardHeader>
          <CardTitle>Selection</CardTitle>
          <CardDescription>
            Up to four profiles. Selection stays on this page; it is not stored.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          {models.isLoading ? (
            <Skeleton className="h-24" />
          ) : models.error !== null ? (
            <ErrorState error={models.error} />
          ) : profiles.length === 0 ? (
            <p className="text-caption text-ink-muted">
              The registry returned no profiles, so there is nothing to compare.
            </p>
          ) : (
            <fieldset className="flex flex-col gap-2">
              <legend className="text-label font-medium text-ink-secondary">Models</legend>
              <ul className="grid gap-2 sm:grid-cols-2">
                {profiles.map((profile) => {
                  const checked = selectedIds.includes(profile.id);
                  const atLimit = !checked && selectedIds.length >= 4;
                  return (
                    <li key={profile.id}>
                      <label className="flex items-start gap-2 rounded-md border border-line bg-surface p-2.5 text-caption">
                        <input
                          type="checkbox"
                          className="mt-0.5"
                          checked={checked}
                          disabled={atLimit}
                          onChange={() => toggle(profile.id)}
                        />
                        <span className="flex flex-col gap-0.5">
                          <span className="font-mono text-ink">{profile.id}</span>
                          <span className="text-ink-muted">
                            {profile.provider} · {profile.executionEnvironment} ·{" "}
                            {profile.available ? "available" : `unavailable (${profile.unavailableReason ?? "not stated"})`}
                          </span>
                        </span>
                      </label>
                    </li>
                  );
                })}
              </ul>
              {selectionError === null ? null : (
                <p className="text-caption text-ink-muted">{selectionError}</p>
              )}
            </fieldset>
          )}
        </CardContent>
      </Card>

      {rows.length === 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>Nothing selected yet</CardTitle>
            <CardDescription>
              Pick two or more models above to see their declared attributes side by side.
            </CardDescription>
          </CardHeader>
        </Card>
      ) : (
        <div className="w-full overflow-x-auto rounded-md border border-line">
          <table className="w-full min-w-[36rem] border-collapse text-left text-body">
            <caption className="sr-only">Declared attributes for the selected models</caption>
            <thead className="border-b border-line bg-surface-secondary/60">
              <tr>
                <th scope="col" className="px-3 py-2.5 text-label font-medium text-ink-muted">
                  Attribute
                </th>
                {selected.map((profile) => (
                  <th key={profile.id} scope="col" className="px-3 py-2.5 text-label font-medium text-ink-secondary">
                    {profile.id}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-line-subtle">
              {rows.map((row) => (
                <tr key={row.label}>
                  <th scope="row" className="px-3 py-2.5 text-label font-normal text-ink-secondary">
                    {row.label}
                  </th>
                  {selected.map((profile) => (
                    <td key={`${row.label}-${profile.id}`} className="px-3 py-2.5 text-caption text-ink-muted">
                      {row.values[profile.id] ?? "not declared"}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <Badge tone="outline" size="sm">
          declared attributes only
        </Badge>
        <Badge tone="outline" size="sm">
          no benchmarks
        </Badge>
        <Badge tone="outline" size="sm">
          no live probing
        </Badge>
      </div>
      <p className="text-caption text-ink-muted">
        This comparison never renders a latency, throughput, price or benchmark figure: the registry
        declares none, and this page does not measure anything. Where a profile has no value for an
        attribute, the cell reads “not declared”.
      </p>
    </div>
  );
}
