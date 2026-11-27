"use client";

/**
 * Platform administration console.
 *
 * Distinct from /app: the gate is the `platformAdmin` claim, and a non-admin
 * sees a hard 403 page rendered in place — no redirect, because a redirect that
 * bounces a curious user back can leak that the area exists. The banner is
 * always visible when the console is open, so no screenshot can be confused
 * with a tenant surface.
 */

import { useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { PageHeader } from "@/components/shell/page-header";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  EmptyState,
  ErrorState,
  Skeleton,
} from "@/components/ui";
import { Input } from "@/components/ui/field";
import { toAurelithError } from "@/lib/domain/errors";
import { useAuthStore } from "@/stores/auth-store";
import { toast } from "@/stores/toast-store";
import {
  adminGate,
  REINSTATE_EFFECT,
  SUSPEND_EFFECT,
  USER_STATUS_EFFECT,
  type TenantRow,
  type UserRow,
  currentMonth,
  getPlatformMetrics,
  getTenantDetail,
  listTenants,
  listUsers,
  metricText,
  reinstateTenant,
  setUserStatus,
  suspendTenant,
} from "@/lib/data/admin-repo";

const shellLink =
  "flex h-9 items-center rounded-md px-3 text-body-sm text-ink-secondary hover:bg-surface-secondary hover:text-ink-primary focus-visible:outline-2";

const ADMIN_NAV = [
  ["/admin", "Overview"],
  ["/admin/tenants", "Tenants"],
  ["/admin/users", "Users"],
  ["/admin/models", "Models"],
  ["/admin/providers", "Providers"],
  ["/admin/integrations", "Integrations"],
  ["/admin/agents", "Agents"],
  ["/admin/workflows", "Workflows"],
  ["/admin/subscriptions", "Subscriptions"],
  ["/admin/entitlements", "Entitlements"],
  ["/admin/payments", "Payments"],
  ["/admin/usage", "Usage"],
  ["/admin/security", "Security"],
  ["/admin/audit", "Audit"],
  ["/admin/operations", "Operations"],
  ["/admin/incidents", "Incidents"],
  ["/admin/configuration", "Configuration"],
] as const;

export function AdminShell({ children }: { readonly children: ReactNode }) {
  const status = useAuthStore((state) => state.status);
  const claims = useAuthStore((state) => state.claims);
  const gate = adminGate(claims, status === "signed-in");

  if (gate !== "allowed") {
    return <AdminDenied signedOut={gate === "signed-out"} />;
  }

  return (
    <div className="min-h-dvh bg-background-primary">
      <div
        role="note"
        aria-label="Platform administration banner"
        className="border-b border-[var(--color-state-warning-border)] bg-[var(--color-state-warning-surface)] px-4 py-2 text-caption font-medium text-[var(--color-state-warning-foreground)]"
      >
        Platform administration — every action is audited and requires a reason. You are not viewing a
        tenant workspace.
      </div>
      <div className="mx-auto flex w-full max-w-7xl gap-6 px-4 py-6">
        <nav aria-label="Platform administration" className="hidden w-52 shrink-0 flex-col gap-1 md:flex">
          <p className="px-3 pb-2 text-caption font-semibold uppercase tracking-wide text-ink-muted">
            Platform
          </p>
          {ADMIN_NAV.map(([href, label]) => (
            <Link key={href} href={href} className={shellLink}>{label}</Link>
          ))}
          <Link href="/app" className={`${shellLink} mt-4`}>← Back to workspace</Link>
        </nav>
        <main id="main" className="min-w-0 flex-1">
          {children}
        </main>
      </div>
    </div>
  );
}

export function AdminDenied({ signedOut }: { readonly signedOut: boolean }) {
  return (
    <div className="mx-auto flex min-h-dvh max-w-xl flex-col justify-center gap-4 px-4">
      <PageHeader
        title={signedOut ? "Sign in required" : "Access denied"}
        description="This area is restricted to platform administrators."
      />
      <ErrorState
        error={toAurelithError(new Error("platform admin required"), {
          context: { operation: "admin.gate" },
        })}
      />
      <p className="text-body-sm text-ink-muted">
        {signedOut
          ? "Sign in with an account that holds the platformAdmin claim."
          : "The platformAdmin claim is granted by an operator, not by this application. No tenant data is reachable from here without it."}
      </p>
      <div>
        <Link href="/app" className="text-body-sm underline underline-offset-2">
          Back to the workspace
        </Link>
      </div>
    </div>
  );
}

function AdminError({ error, operation }: { error: unknown; operation: string }): ReactNode {
  return <ErrorState error={toAurelithError(error, { context: { operation } })} />;
}

// ------------------------------------------------------------------ overview

export function AdminOverview() {
  const [period, setPeriod] = useState(currentMonth());
  const metrics = useQuery({
    queryKey: ["admin", "metrics", period],
    queryFn: () => getPlatformMetrics(period),
    staleTime: 60_000,
  });

  const m = metrics.data;
  const requests = useMemo(() => Object.entries(m?.requests ?? {}), [m]);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Platform overview"
        description="Aggregated only from stored documents. A metric without data reads “no data”, never 0."
      />
      <div className="flex flex-wrap items-end gap-3">
        <Input
          label="Period (YYYY-MM)"
          value={period}
          onChange={(event) => setPeriod(event.target.value)}
          pattern="[0-9]{4}-(0[1-9]|1[0-2])"
          containerClassName="w-44"
        />
        <Button variant="secondary" onClick={() => void metrics.refetch()} loading={metrics.isFetching}>
          Refresh
        </Button>
      </div>

      {metrics.isLoading ? <Skeleton className="h-64 w-full" /> : null}
      {metrics.isError ? <AdminError error={metrics.error} operation="getPlatformMetrics" /> : null}

      {m !== undefined ? (
        <>
          {m.truncated ? (
            <div role="status" className="rounded-md border border-[var(--color-state-warning-border)] bg-[var(--color-state-warning-surface)] p-3 text-body-sm">
              <strong>Truncated scan.</strong> At least one source hit the 2,000-document scan bound, so
              these figures are a floor, not a complete total for the period. Narrow the period to reduce
              the scan.
            </div>
          ) : null}
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <MetricCard label="Active organizations" value={m.activeOrgs} />
            <MetricCard label="Active users" value={m.activeUsers} />
            <MetricCard label="Tokens billed" value={m.tokensBilled} />
            <MetricCard label="Settled transactions" value={m.revenueSettled} />
            <MetricCard label="p50 latency (ms)" value={m.latency.p50} />
            <MetricCard label="p95 latency (ms)" value={m.latency.p95} />
            <MetricCard
              label="Error rate"
              value={m.reliability.errorRate === null ? null : Math.round(m.reliability.errorRate * 10_000) / 100}
              suffix={m.reliability.errorRate === null ? undefined : "%"}
            />
            <MetricCard label="Latency samples" value={m.latency.samples} />
          </div>

          <Card>
            <CardHeader>
              <CardTitle>Requests</CardTitle>
              <CardDescription>Inference, usage events, workflow runs, agent runs.</CardDescription>
            </CardHeader>
            <CardContent>
              <ul className="grid gap-2 sm:grid-cols-2">
                {requests.map(([key, value]) => (
                  <li key={key} className="flex justify-between border-b border-line-subtle py-1 text-body-sm">
                    <span className="text-ink-muted">{key}</span>
                    <span className="text-numeric">{metricText(value)}</span>
                  </li>
                ))}
              </ul>
            </CardContent>
          </Card>

          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle>Errors by code</CardTitle>
                <CardDescription>Null means no executions were scanned, not zero errors.</CardDescription>
              </CardHeader>
              <CardContent>
                {m.reliability.errorCodes === null ? (
                  <p className="text-body-sm text-ink-muted">no data</p>
                ) : (
                  <ul className="flex flex-col gap-1 text-body-sm">
                    {Object.entries(m.reliability.errorCodes).map(([code, count]) => (
                      <li key={code} className="flex justify-between">
                        <code>{code}</code>
                        <span className="text-numeric">{count}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle>Settled revenue (minor units)</CardTitle>
                <CardDescription>Grouped by chain and currency; minor units are never reformatted into fiat.</CardDescription>
              </CardHeader>
              <CardContent>
                {m.revenueByChainCurrency === null ? (
                  <p className="text-body-sm text-ink-muted">no data</p>
                ) : (
                  <ul className="flex flex-col gap-1 text-body-sm">
                    {Object.entries(m.revenueByChainCurrency).map(([key, value]) => (
                      <li key={key} className="flex justify-between">
                        <span className="text-ink-muted">{key}</span>
                        <span className="text-numeric">{value}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </CardContent>
            </Card>
          </div>
        </>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>Other consoles</CardTitle>
          <CardDescription>Where the remaining platform operations live.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-2 text-body-sm text-ink-secondary">
          <p>
            <Link href="/admin/incidents" className="underline underline-offset-2">Incidents</Link> — open,
            update and resolve incidents; the public projection preview sits beside the editor.
          </p>
          <p>
            <Link href="/admin/configuration" className="underline underline-offset-2">Configuration</Link> —
            public client config, typed feature flags and model-provider references.
          </p>
          <p>
            <strong>Payments and per-tenant usage browsers</strong> — <code>getPlatformMetrics</code> returns
            period aggregates (revenue by chain/currency, usage totals), not per-payment or per-tenant rows.
            Browsing them needs a server callable that does not exist; none is invented here.
          </p>
        </CardContent>
      </Card>
    </div>
  );
}

function MetricCard({ label, value, suffix }: { label: string; value: number | null; suffix?: string | undefined }) {
  return (
    <Card>
      <CardContent className="flex flex-col gap-1">
        <p className="text-caption text-ink-muted">{label}</p>
        <p className={value === null ? "text-body text-ink-muted" : "text-numeric text-ink-primary"}>
          {metricText(value)}
          {value !== null && suffix !== undefined ? suffix : ""}
        </p>
      </CardContent>
    </Card>
  );
}

// ------------------------------------------------------------------- tenants

export function AdminTenants() {
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("");
  const tenants = useQuery({
    queryKey: ["admin", "tenants", { query, status }],
    queryFn: () => listTenants({ query, status }),
    staleTime: 15_000,
  });
  const [extraTenants, setExtraTenants] = useState<readonly TenantRow[]>([]);
  const [tenantCursor, setTenantCursor] = useState<string | null>(null);
  const [pageBusy, setPageBusy] = useState(false);
  const tenantRows = [...(tenants.data?.tenants ?? []), ...extraTenants];
  const tenantNextCursor = extraTenants.length === 0 ? (tenants.data?.nextCursor ?? null) : tenantCursor;
  const loadTenants = async (): Promise<void> => {
    if (tenantNextCursor === null) return;
    setPageBusy(true);
    try {
      const page = await listTenants({ query, status, cursor: tenantNextCursor });
      setExtraTenants((current) => [...current, ...page.tenants]);
      setTenantCursor(page.nextCursor);
    } finally {
      setPageBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="Tenants" description="Organizations, plan and suspension state." />
      <div className="flex flex-wrap items-end gap-3">
        <Input
          label="Search name or slug"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setExtraTenants([]);
            setTenantCursor(null);
          }}
          containerClassName="w-64"
        />
        <label className="flex flex-col gap-1 text-body-sm">
          <span className="text-ink-secondary">Status</span>
          <select
            value={status}
            onChange={(event) => {
              setStatus(event.target.value);
              setExtraTenants([]);
              setTenantCursor(null);
            }}
            className="h-10 rounded-md border border-line bg-input px-3 text-body-sm"
          >
            <option value="">All</option>
            <option value="active">Active</option>
            <option value="suspended">Suspended</option>
            <option value="pendingDeletion">Pending deletion</option>
          </select>
        </label>
      </div>
      {tenants.isLoading ? <Skeleton className="h-64 w-full" /> : null}
      {tenants.isError ? <AdminError error={tenants.error} operation="listTenants" /> : null}
      {tenants.data !== undefined && tenantRows.length === 0 ? (
        <EmptyState title="No tenants in this view" description="A search that matches no name or slug returns none; it does not fall back to every tenant." />
      ) : null}
      <ul className="flex flex-col gap-3">
        {tenantRows.map((tenant) => (
          <li key={tenant.orgId}>
            <Card>
              <CardHeader className="flex flex-row items-start justify-between gap-3">
                <div>
                  <CardTitle className="text-body">{tenant.name || tenant.orgId}</CardTitle>
                  <CardDescription>
                    <code>{tenant.slug || "no slug"}</code> · plan {tenant.plan} ·{" "}
                    {tenant.memberCount === null ? "member count no data" : `${tenant.memberCount} members`} ·{" "}
                    {tenant.periodUsageTotal === null ? "usage no data" : `${tenant.periodUsageTotal} units this period`}
                  </CardDescription>
                </div>
                <Badge tone={tenant.status === "active" ? "success" : tenant.status === "suspended" ? "danger" : "warning"}>
                  {tenant.status}
                </Badge>
              </CardHeader>
              <CardContent>
                <Link href={`/admin/tenants/${encodeURIComponent(tenant.orgId)}`} className="text-body-sm underline underline-offset-2">
                  Open tenant
                </Link>
              </CardContent>
            </Card>
          </li>
        ))}
      </ul>
      {tenantNextCursor === null ? null : (
        <Button variant="secondary" onClick={() => void loadTenants()} loading={pageBusy}>
          Load more tenants
        </Button>
      )}
      <p className="text-caption text-ink-muted">
        The cursor is the server&apos;s opaque document id; it is never re-derived from the rows.
      </p>
    </div>
  );
}

export function AdminTenantDetail({ orgId }: { readonly orgId: string }) {
  const queryClient = useQueryClient();
  const detail = useQuery({
    queryKey: ["admin", "tenant", orgId],
    queryFn: () => getTenantDetail(orgId),
    staleTime: 15_000,
  });
  const [reason, setReason] = useState("");
  const [typedSlug, setTypedSlug] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const org = detail.data?.org ?? {};
  const slug = typeof org["slug"] === "string" ? org["slug"] : "";
  const status = typeof org["status"] === "string" ? org["status"] : "unknown";

  const run = async (operation: "suspend" | "reinstate"): Promise<void> => {
    setBusy(operation);
    setMessage(null);
    try {
      if (operation === "suspend") await suspendTenant(orgId, reason.trim());
      else await reinstateTenant(orgId, reason.trim());
      setMessage(`Server confirmed ${operation}. It is recorded in the platform audit trail.`);
      toast.success("Server confirmed", `${operation} applied to ${slug || orgId}.`);
      setReason("");
      setTypedSlug("");
      await queryClient.invalidateQueries({ queryKey: ["admin"] });
    } catch (caught) {
      const normalized = toAurelithError(caught, { context: { operation: `${operation}Tenant` } });
      setMessage(`${normalized.definition.explanation} ${normalized.recovery}`.trim());
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title={typeof org["name"] === "string" && org["name"] !== "" ? (org["name"] as string) : orgId}
        description={`Tenant detail · ${status} · ${slug || "no slug"}`}
      />
      {detail.isLoading ? <Skeleton className="h-64 w-full" /> : null}
      {detail.isError ? <AdminError error={detail.error} operation="getTenantDetail" /> : null}

      {detail.data !== undefined ? (
        <>
          <Card>
            <CardHeader><CardTitle>Organization</CardTitle></CardHeader>
            <CardContent>
              <dl className="grid gap-2 text-body-sm sm:grid-cols-2">
                {Object.entries(org).map(([key, value]) => (
                  <div key={key}>
                    <dt className="text-caption text-ink-muted">{key}</dt>
                    <dd className="break-all">{value === null ? "no data" : String(value)}</dd>
                  </div>
                ))}
              </dl>
            </CardContent>
          </Card>

          <TenantSections raw={detail.data.raw} />

          <Card>
            <CardHeader>
              <CardTitle>{status === "suspended" ? "Reinstate tenant" : "Suspend tenant"}</CardTitle>
              <CardDescription>{status === "suspended" ? REINSTATE_EFFECT : SUSPEND_EFFECT}</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              <Input
                label="Reason (recorded in the platform audit trail)"
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                minLength={3}
                maxLength={500}
              />
              <Input
                label={`Type the slug “${slug}” to confirm`}
                value={typedSlug}
                onChange={(event) => setTypedSlug(event.target.value)}
                autoComplete="off"
              />
              <div className="flex flex-wrap gap-2">
                <Button
                  variant={status === "suspended" ? "primary" : "destructive"}
                  loading={busy !== null}
                  disabled={reason.trim().length < 3 || slug === "" || typedSlug !== slug}
                  onClick={() => void run(status === "suspended" ? "reinstate" : "suspend")}
                >
                  {status === "suspended" ? "Reinstate tenant" : "Suspend tenant"}
                </Button>
              </div>
              {slug === "" ? (
                <p role="alert" className="text-caption text-danger">
                  The tenant has no slug, so the typed confirmation cannot be satisfied. Fix the slug
                  through the platform migration path; this console will not accept a weaker confirm.
                </p>
              ) : null}
              {message === null ? null : (
                <p role="status" className="rounded-md border border-line bg-surface-secondary p-2 text-body-sm">
                  {message}
                </p>
              )}
            </CardContent>
          </Card>
        </>
      ) : null}
    </div>
  );
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}
function asRows(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is Record<string, unknown> => typeof entry === "object" && entry !== null)
    : [];
}
function textOf(value: unknown): string {
  return value === null || value === undefined ? "no data" : String(value);
}

function Section({ title, description, empty, emptyCopy, children }: {
  title: string;
  description: string;
  empty: boolean;
  emptyCopy: string;
  children: ReactNode;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent className="text-body-sm">
        {empty ? <p className="text-ink-muted">{emptyCopy}</p> : children}
      </CardContent>
    </Card>
  );
}

/** Every section getTenantDetail returns, rendered from its actual shape. */
function TenantSections({ raw }: { readonly raw: Readonly<Record<string, unknown>> }) {
  const subscription = asRecord(raw["subscription"]);
  const entitlements = asRows(raw["entitlements"]);
  const membersByRole = asRecord(raw["membersByRole"]);
  const usage = asRecord(raw["usage"]);
  const usageMetrics = asRecord(usage?.["metrics"]);
  const integrations = asRows(raw["integrations"]);
  const audit = asRows(raw["recentAudit"]);

  return (
    <>
      <Section
        title="Subscription"
        description="Subscription document for this org, or none."
        empty={subscription === null}
        emptyCopy="No subscription document exists for this tenant; it is on the free plan with no billing state."
      >
        {subscription === null ? null : (
          <dl className="grid gap-2 sm:grid-cols-2">
            <div><dt className="text-caption text-ink-muted">Plan key</dt><dd>{textOf(subscription["planKey"])}</dd></div>
            <div><dt className="text-caption text-ink-muted">Status</dt><dd>{textOf(subscription["status"])}</dd></div>
            <div><dt className="text-caption text-ink-muted">Period end</dt><dd>{subscription["currentPeriodEndMs"] === null ? "no data" : new Date(Number(subscription["currentPeriodEndMs"])).toISOString()}</dd></div>
            <div><dt className="text-caption text-ink-muted">Cancel at period end</dt><dd>{subscription["cancelAtPeriodEnd"] === true ? "yes" : "no"}</dd></div>
          </dl>
        )}
      </Section>

      <Section
        title="Entitlements"
        description="Organization-scoped entitlement documents (limit 50)."
        empty={entitlements.length === 0}
        emptyCopy="No org-scoped entitlement documents exist. The caller should not read this as “no access”: free-tier grants may come from the plan."
      >
        <ul className="flex flex-col gap-1">
          {entitlements.map((row, index) => (
            <li key={`${textOf(row["key"])}-${index}`} className="flex flex-wrap justify-between gap-2 border-b border-line-subtle py-1">
              <span><code>{textOf(row["key"])}</code></span>
              <span className="text-ink-muted">
                {textOf(row["status"])} · quota {textOf(row["quotaRemaining"])}
                {row["expiresAtMs"] === null ? "" : ` · expires ${new Date(Number(row["expiresAtMs"])).toISOString()}`}
              </span>
            </li>
          ))}
        </ul>
      </Section>

      <Section
        title="Members by role"
        description={`Active memberships only; total active members: ${textOf(raw["memberCount"])}.`}
        empty={Object.keys(membersByRole ?? {}).length === 0}
        emptyCopy="No active memberships hold a role. A tenant with zero active members cannot be administered by its own users."
      >
        <dl className="grid gap-2 sm:grid-cols-2">
          {Object.entries(membersByRole ?? {}).map(([role, count]) => (
            <div key={role} className="flex justify-between border-b border-line-subtle py-1">
              <dt className="text-ink-muted">{role}</dt>
              <dd className="text-numeric">{String(count)}</dd>
            </div>
          ))}
        </dl>
      </Section>

      <Section
        title="Usage"
        description={`Current period ${textOf(usage?.["period"])} · aggregate counters from the ledger.`}
        empty={usage === null || Object.keys(usageMetrics ?? {}).length === 0}
        emptyCopy="No usage counters exist for this period. That is “no data”, not a zero-consumption claim."
      >
        <p className="mb-2">Total: <span className="text-numeric">{textOf(usage?.["total"])}</span></p>
        <ul className="flex flex-col gap-1">
          {Object.entries(usageMetrics ?? {}).map(([key, value]) => (
            <li key={key} className="flex justify-between border-b border-line-subtle py-1">
              <span className="text-ink-muted">{key}</span>
              <span className="text-numeric">{String(value)}</span>
            </li>
          ))}
        </ul>
      </Section>

      <Section
        title="Integrations"
        description="Connections belonging to this org (limit 50)."
        empty={integrations.length === 0}
        emptyCopy="This tenant has no integration connections."
      >
        <ul className="flex flex-col gap-1">
          {integrations.map((row) => (
            <li key={textOf(row["integrationId"])} className="flex flex-wrap justify-between gap-2 border-b border-line-subtle py-1">
              <span><code>{textOf(row["integrationId"])}</code></span>
              <span className="text-ink-muted">{textOf(row["kind"])} · {textOf(row["status"])}</span>
            </li>
          ))}
        </ul>
      </Section>

      <Section
        title="Recent audit"
        description="Latest 10 events, sanitised: action, actor, target path, time. No payloads."
        empty={audit.length === 0}
        emptyCopy="No audit events exist for this tenant."
      >
        <ul className="flex flex-col gap-1">
          {audit.map((row) => (
            <li key={textOf(row["eventId"])} className="flex flex-wrap justify-between gap-2 border-b border-line-subtle py-1">
              <span><code>{textOf(row["action"])}</code> · {textOf(row["actorUid"])}</span>
              <span className="text-ink-muted">{textOf(row["occurredAtIso"])}</span>
            </li>
          ))}
        </ul>
      </Section>

      <p className="text-caption text-ink-muted">
        No legal-hold flag is part of getTenantDetail&apos;s projection. Legal holds are read by the privacy
        module&apos;s platform operations, not by this callable, so this console does not invent one.
      </p>
    </>
  );
}

// --------------------------------------------------------------------- users
export function AdminUsers() {
  const queryClient = useQueryClient();
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("");
  const users = useQuery({
    queryKey: ["admin", "users", { query, status }],
    queryFn: () => listUsers({ query, status }),
    staleTime: 15_000,
  });
  const [extraUsers, setExtraUsers] = useState<readonly UserRow[]>([]);
  const [userCursor, setUserCursor] = useState<string | null>(null);
  const [pageBusy, setPageBusy] = useState(false);
  const userRows = [...(users.data?.users ?? []), ...extraUsers];
  const userNextCursor = extraUsers.length === 0 ? (users.data?.nextCursor ?? null) : userCursor;
  const loadUsers = async (): Promise<void> => {
    if (userNextCursor === null) return;
    setPageBusy(true);
    try {
      const page = await listUsers({ query, status, cursor: userNextCursor });
      setExtraUsers((current) => [...current, ...page.users]);
      setUserCursor(page.nextCursor);
    } finally {
      setPageBusy(false);
    }
  };
  const [busyUid, setBusyUid] = useState<string | null>(null);
  const [reason, setReason] = useState<Record<string, string>>({});
  const [nextStatus, setNextStatus] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<string | null>(null);

  const run = async (uid: string): Promise<void> => {
    const target = (nextStatus[uid] ?? "suspended") as "active" | "suspended" | "pendingDeletion";
    const why = (reason[uid] ?? "").trim();
    setBusyUid(uid);
    setMessage(null);
    try {
      await setUserStatus({ uid, status: target, reason: why });
      setMessage(`Server confirmed ${uid} → ${target}. ${USER_STATUS_EFFECT[target] ?? ""}`);
      await queryClient.invalidateQueries({ queryKey: ["admin", "users"] });
    } catch (caught) {
      const normalized = toAurelithError(caught, { context: { operation: "setUserStatus" } });
      setMessage(`${normalized.definition.explanation} ${normalized.recovery}`.trim());
    } finally {
      setBusyUid(null);
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="Users" description="Profile status is the authoritative block; token revocation rides on top." />
      <div className="flex flex-wrap items-end gap-3">
        <Input label="Search email or uid" value={query} onChange={(event) => { setQuery(event.target.value); setExtraUsers([]); setUserCursor(null); }} containerClassName="w-64" />
        <label className="flex flex-col gap-1 text-body-sm">
          <span className="text-ink-secondary">Status</span>
          <select value={status} onChange={(event) => { setStatus(event.target.value); setExtraUsers([]); setUserCursor(null); }} className="h-10 rounded-md border border-line bg-input px-3 text-body-sm">
            <option value="">All</option>
            <option value="active">Active</option>
            <option value="suspended">Suspended</option>
            <option value="pendingDeletion">Pending deletion</option>
          </select>
        </label>
      </div>
      <p className="text-body-sm text-ink-muted">
        There is no <code>setLegalHold</code> callable among the admin callables in this deployment, so no
        legal-hold toggle is shown. Holds are platform operations in the privacy module, not a console
        switch.
      </p>
      {message === null ? null : (
        <p role="status" className="rounded-md border border-line bg-surface-secondary p-2 text-body-sm">{message}</p>
      )}
      {users.isLoading ? <Skeleton className="h-64 w-full" /> : null}
      {users.isError ? <AdminError error={users.error} operation="listUsers" /> : null}
      {users.data !== undefined && userRows.length === 0 ? (
        <EmptyState title="No users in this view" description="A search that matches nothing returns nothing." />
      ) : null}
      <ul className="flex flex-col gap-3">
        {userRows.map((user) => {
          const selected = nextStatus[user.uid] ?? user.status;
          return (
            <li key={user.uid}>
              <Card>
                <CardHeader className="flex flex-row items-start justify-between gap-3">
                  <div>
                    <CardTitle className="text-body">{user.email ?? user.uid}</CardTitle>
                    <CardDescription>
                      {user.uid.slice(0, 10)}… · MFA {user.mfaEnrolled ? "enrolled" : "not enrolled"}
                    </CardDescription>
                  </div>
                  <Badge tone={user.status === "active" ? "success" : user.status === "suspended" ? "danger" : "warning"}>
                    {user.status}
                  </Badge>
                </CardHeader>
                <CardContent className="flex flex-col gap-2">
                  <div className="flex flex-wrap items-end gap-2">
                    <label className="flex flex-col gap-1 text-body-sm">
                      <span className="text-ink-muted">New status</span>
                      <select
                        value={selected}
                        onChange={(event) => setNextStatus((current) => ({ ...current, [user.uid]: event.target.value }))}
                        className="h-9 rounded-md border border-line bg-input px-2 text-body-sm"
                      >
                        <option value="active">active</option>
                        <option value="suspended">suspended</option>
                        <option value="pendingDeletion">pendingDeletion</option>
                      </select>
                    </label>
                    <Input
                      label="Reason"
                      value={reason[user.uid] ?? ""}
                      onChange={(event) => setReason((current) => ({ ...current, [user.uid]: event.target.value }))}
                      containerClassName="min-w-64 flex-1"
                      minLength={3}
                      maxLength={500}
                    />
                    <Button
                      size="sm"
                      variant="destructive"
                      disabled={selected === user.status || (reason[user.uid] ?? "").trim().length < 3}
                      loading={busyUid === user.uid}
                      onClick={() => void run(user.uid)}
                    >
                      Apply status
                    </Button>
                  </div>
                  <p className="text-caption text-ink-muted">{USER_STATUS_EFFECT[selected] ?? "No documented effect for this state."}</p>
                </CardContent>
              </Card>
            </li>
          );
        })}
      </ul>
      {userNextCursor === null ? null : (
        <Button variant="secondary" onClick={() => void loadUsers()} loading={pageBusy}>
          Load more users
        </Button>
      )}
      <p className="text-body-sm text-ink-muted">
        Reason is mandatory by contract (3–500 chars). Success is announced only after the callable
        returns; there is no optimistic status change.
      </p>
    </div>
  );
}
