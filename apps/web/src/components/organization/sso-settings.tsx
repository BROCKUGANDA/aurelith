"use client";

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/field";
import { claimDomain, configureSso, getSsoConfiguration, removeDomainClaim, verifyDomainClaim, type DomainClaimInstructions } from "@/lib/data/organization-repo";
import { toAurelithError } from "@/lib/domain/errors";

const DOMAIN_PATTERN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/;

export function normaliseDomains(raw: string): string[] {
  return [...new Set(raw.split(",").map((entry) => entry.trim().toLowerCase()).filter((entry) => DOMAIN_PATTERN.test(entry)))];
}

export function canConfigureSso(domains: readonly string[], claims: Readonly<Record<string, unknown>>): boolean {
  return domains.length > 0 && domains.every((domain) => {
    const claim = claims[domain];
    if (typeof claim !== "object" || claim === null) return false;
    const value = claim as Record<string, unknown>;
    return value["verified"] === true && typeof value["verifiedAtMs"] === "number" && typeof value["tokenHash"] === "string" && /^[0-9a-f]{64}$/.test(value["tokenHash"]);
  });
}

export function SsoSettings({ orgId }: { readonly orgId: string }) {
  const configuration = useQuery({
    queryKey: ["org-admin", orgId, "sso-configuration"],
    queryFn: () => getSsoConfiguration(orgId),
    staleTime: 30_000,
  });
  const [domain, setDomain] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [instructions, setInstructions] = useState<DomainClaimInstructions | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = async (operation: string, task: () => Promise<unknown>, success: string) => {
    setBusy(true); setError(null); setMessage(null);
    try { await task(); setMessage(success); }
    catch (cause) { setError(toAurelithError(cause, { context: { operation } }).definition.explanation); }
    finally { setBusy(false); }
  };

  return (
    <Card>
      <CardHeader><CardTitle>Single sign-on</CardTitle><CardDescription>OIDC discovery is validated by configureSso. Only Secret Manager version references are accepted; client secrets never enter this form.</CardDescription></CardHeader>
      <CardContent className="flex flex-col gap-4">
        {configuration.isLoading ? <p role="status" className="text-caption text-ink-muted">Loading SSO configuration…</p> : null}
        {configuration.isError ? <p role="alert" className="text-caption text-danger">SSO configuration could not be loaded. Retry by reopening this page.</p> : null}
        {configuration.data?.configured === true ? (
          <p className="rounded-md border border-line bg-surface-secondary p-3 text-caption text-ink-secondary">
            SSO is configured{configuration.data.enforced ? " and enforced" : " but not enforced"}. The stored secret reference remains hidden; enter it again only when replacing the provider secret.
          </p>
        ) : null}
        <form className="flex flex-col gap-3 rounded-md border border-line p-3" onSubmit={(event) => { event.preventDefault(); void run("claimDomain", async () => { const result = await claimDomain(orgId, domain); setInstructions(result); }, "Domain claim created. Publish the proof below, then verify it."); }}>
          <p className="text-body-sm font-medium text-ink-secondary">Verify an email domain</p>
          <Input label="Company domain" required value={domain} onChange={(event) => setDomain(event.target.value)} placeholder="example.com" />
          <Button type="submit" size="sm" variant="secondary" loading={busy} disabled={!DOMAIN_PATTERN.test(domain.trim().toLowerCase())}>Create domain claim</Button>
          {message === null ? null : <p role="status" className="text-caption text-success">{message}</p>}
        </form>
        {instructions === null ? null : <div className="rounded-md border border-line bg-surface-secondary p-3 text-caption"><p>Publish one proof for {instructions.domain}:</p>{instructions.method === "dns_txt" ? <p>DNS TXT <code>{instructions.dnsRecordName}</code> = <code>{instructions.dnsRecordValue}</code></p> : <p>HTTPS <code>{instructions.httpsUrl}</code> = <code>{instructions.dnsRecordValue}</code></p>}</div>}
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" loading={busy} disabled={!DOMAIN_PATTERN.test(domain.trim().toLowerCase())} onClick={() => void run("verifyDomainClaim", () => verifyDomainClaim(orgId, domain), "Domain verification accepted.")}>Verify published proof</Button>
          <Button size="sm" variant="ghost" loading={busy} disabled={!DOMAIN_PATTERN.test(domain.trim().toLowerCase())} onClick={() => void run("removeDomainClaim", () => removeDomainClaim(orgId, domain), "Domain claim removed.")}>Remove claim</Button>
        </div>
        {configuration.data === undefined ? null : (
          <form key={configuration.dataUpdatedAt} className="flex flex-col gap-3 rounded-md border border-line p-3" onSubmit={(event) => {
            event.preventDefault();
            const form = new FormData(event.currentTarget);
            const issuer = String(form.get("issuer") ?? "").trim();
            const clientId = String(form.get("clientId") ?? "").trim();
            const secretRef = String(form.get("secretRef") ?? "").trim();
            const allowedDomains = normaliseDomains(String(form.get("allowedDomains") ?? ""));
            const enforced = form.get("enforced") === "on";
            void run("configureSso", () => configureSso({ orgId, issuer, clientId, secretRef, allowedDomains, enforced }), "SSO configuration saved. Password sign-in enforcement now follows this setting.");
          }}>
            <p className="text-body-sm font-medium text-ink-secondary">OIDC provider</p>
            <Input label="Issuer URL" name="issuer" type="url" required defaultValue={configuration.data.configured ? configuration.data.issuer : ""} placeholder="https://idp.example.com" />
            <Input label="Client ID" name="clientId" required defaultValue={configuration.data.configured ? configuration.data.clientId : ""} />
            <Input label="Client secret version reference" name="secretRef" required placeholder="projects/project/secrets/name/versions/1" />
            <Input label="Allowed verified domains" name="allowedDomains" required defaultValue={configuration.data.configured ? configuration.data.allowedDomains.join(", ") : ""} hint="Comma-separated. Each must already have a server-verified domain claim." />
            <label className="flex items-center gap-2 text-body-sm"><input name="enforced" type="checkbox" defaultChecked={configuration.data.configured ? configuration.data.enforced : false} />Enforce SSO for these domains</label>
            <Button type="submit" size="sm" loading={busy}>Save SSO configuration</Button>
          </form>
        )}
        {error === null ? null : <p role="alert" className="text-caption text-danger">{error}</p>}
      </CardContent>
    </Card>
  );
}
