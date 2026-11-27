"use client";

/** Admin policy editor. Saving never changes the enforced, published snapshot. */
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/field";
import {
  getOrganizationPolicy,
  publishOrganizationPolicy,
  writeOrganizationPolicy,
  type OrganizationPolicy,
  type OrganizationPolicyRecord,
} from "@/lib/data/policy-repo";

const MODES = ["local", "cloud", "hybrid"] as const;
const PROVIDERS = ["local", "firebase-ai-logic"] as const;
type SaveResult = { version: number; publishedVersion: number | null; policy: OrganizationPolicy };

export function PolicyEditor({ orgId }: { readonly orgId: string }) {
  const query = useQuery({
    queryKey: ["org-admin", orgId, "policy"],
    queryFn: () => getOrganizationPolicy(orgId),
  });
  return (
    <Card>
      <CardHeader>
        <CardTitle>Execution policy</CardTitle>
        <CardDescription>Controls inference mode, providers, models, residency and retention. Drafts are inert until published.</CardDescription>
      </CardHeader>
      <CardContent>
        {query.isLoading ? <p role="status">Loading execution policy…</p> : null}
        {query.isError ? <p role="alert">Execution policy could not be loaded.</p> : null}
        {query.data === undefined ? null : (
          <PolicyForm key={`${query.data.version}:${query.data.publishedVersion ?? "none"}`} orgId={orgId} record={query.data} />
        )}
      </CardContent>
    </Card>
  );
}

function PolicyForm({ orgId, record }: { readonly orgId: string; readonly record: OrganizationPolicyRecord }) {
  const client = useQueryClient();
  const [draft, setDraft] = useState<OrganizationPolicy>(record.policy);
  const [version, setVersion] = useState(record.version);
  const [publishedVersion, setPublishedVersion] = useState<number | null>(record.publishedVersion);
  const [busy, setBusy] = useState<"save" | "publish" | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const dirty = JSON.stringify(draft) !== JSON.stringify(record.policy);

  function apply(result: SaveResult): void {
    setDraft(result.policy);
    setVersion(result.version);
    setPublishedVersion(result.publishedVersion);
    client.setQueryData<OrganizationPolicyRecord>(["org-admin", orgId, "policy"], (current) => current === undefined ? current : { ...current, ...result });
  }

  async function save(): Promise<void> {
    setBusy("save"); setError(null); setMessage(null);
    try {
      apply(await writeOrganizationPolicy({ orgId, expectedVersion: version, policy: draft }));
      setMessage("Draft saved. Inference still uses the last published version.");
    } catch {
      setError("The draft could not be saved. Reload the policy to resolve a stale version or validation error.");
    } finally { setBusy(null); }
  }

  async function publish(): Promise<void> {
    if (dirty) return;
    setBusy("publish"); setError(null); setMessage(null);
    try {
      apply(await publishOrganizationPolicy({ orgId, expectedVersion: version }));
      setMessage("Policy published. New inference requests now use this version.");
    } catch {
      setError("The policy could not be published. Reload the policy and try again.");
    } finally { setBusy(null); }
  }

  function toggle(key: "allowedModes" | "allowedProviders", value: string, checked: boolean): void {
    setDraft((current) => {
      const values = current[key] as readonly string[];
      const next = checked ? [...new Set([...values, value])] : values.filter((entry) => entry !== value);
      return { ...current, [key]: next };
    });
  }

  return (
    <form className="flex flex-col gap-4" onSubmit={(event) => { event.preventDefault(); void save(); }}>
      <p className="text-caption text-ink-muted">Draft version {version} · Published version {publishedVersion ?? "none"}</p>
      <label className="flex items-center gap-2 text-body-sm">
        <input type="checkbox" checked={draft.enabled} onChange={(event) => setDraft({ ...draft, enabled: event.target.checked })} />
        Enable organization policy enforcement
      </label>
      <label className="flex items-center gap-2 text-body-sm">
        <input
          type="checkbox"
          checked={draft.requireMfa === true}
          onChange={(event) => setDraft({ ...draft, requireMfa: event.target.checked })}
        />
        Require a recent second-factor sign-in for organization content and callables
      </label>
      <fieldset className="flex flex-wrap gap-4">
        <legend className="text-label font-medium text-ink-secondary">Allowed execution modes</legend>
        {MODES.map((mode) => <label key={mode} className="flex items-center gap-2 text-body-sm"><input type="checkbox" checked={draft.allowedModes.includes(mode)} onChange={(event) => toggle("allowedModes", mode, event.target.checked)} />{mode}</label>)}
      </fieldset>
      <fieldset className="flex flex-wrap gap-4">
        <legend className="text-label font-medium text-ink-secondary">Allowed model providers</legend>
        {PROVIDERS.map((provider) => <label key={provider} className="flex items-center gap-2 text-body-sm"><input type="checkbox" checked={draft.allowedProviders.includes(provider)} onChange={(event) => toggle("allowedProviders", provider, event.target.checked)} />{provider}</label>)}
      </fieldset>
      <Input label="Allowed models" value={draft.allowedModels.join(", ")} onChange={(event) => setDraft({ ...draft, allowedModels: event.target.value.split(",").map((entry) => entry.trim()).filter(Boolean) })} hint="Comma-separated exact model IDs, provider:* wildcards, or *." required />
      <label className="flex flex-col gap-1.5 text-label font-medium text-ink-secondary">
        Data residency
        <select className="h-10 rounded-md border border-line bg-input px-3 text-body" value={draft.dataResidency} onChange={(event) => setDraft({ ...draft, dataResidency: event.target.value as OrganizationPolicy["dataResidency"] })}>
          {["any", "local", "us", "eu"].map((value) => <option key={value} value={value}>{value}</option>)}
        </select>
      </label>
      <Input label="Retention days" type="number" min={7} max={365} required value={draft.retentionDays} onChange={(event) => setDraft({ ...draft, retentionDays: Number(event.target.value) })} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" loading={busy === "save"} disabled={busy !== null}>Save draft</Button>
        <Button type="button" size="sm" variant="secondary" loading={busy === "publish"} disabled={busy !== null || dirty} onClick={() => void publish()}>Publish draft</Button>
      </div>
      {message === null ? null : <p role="status" className="text-caption text-success">{message}</p>}
      {error === null ? null : <p role="alert" className="text-caption text-danger">{error}</p>}
    </form>
  );
}
