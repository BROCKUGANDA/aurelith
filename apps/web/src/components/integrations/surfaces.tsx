"use client";

/**
 * Integration surfaces, backed only by the seven deployed callables.
 *
 * Honesty rules baked in:
 *  - an OAuth connect is *pending* until `listIntegrations` shows a connected
 *    record; nothing is marked connected locally;
 *  - `listIntegrations` omits `events`/`allowedHosts` (sanitise), so the detail
 *    page says so instead of inventing them;
 *  - disconnect states the provider's revoke semantics per connector.
 */

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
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
import { useOrgContext } from "@/lib/data/hooks";
import { queryKeys } from "@/lib/data/query-keys";
import {
  ADMIN_BACKEND_CONFIGURED,
  beginIntegrationConnect,
  completeIntegration,
  disconnectIntegration,
  listIntegrationHealth,
  listIntegrations,
  testIntegration,
  type BeginConnectResult,
  type HealthOutcome,
  type IntegrationProvider,
  type IntegrationRecord,
} from "@/lib/data/organization-repo";
import { PROVIDER_CATALOG, circuitLabel, providerEntry } from "@/lib/integrations/catalog";
import { formatRelativeTime, formatTimestamp } from "@/lib/utils/date";
import { toast } from "@/stores/toast-store";

const container = "flex flex-col gap-6";
const muted = "text-body-sm text-ink-muted";

function BackendNotice({ operation }: { operation: string }): ReactNode {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Integrations need a backend</CardTitle>
        <CardDescription>
          No Firebase project is configured, so <code>{operation}</code> cannot run. Local demo mode
          does not fake a connected provider: a connection that does not exist is shown as
          unavailable, not as connected.
        </CardDescription>
      </CardHeader>
    </Card>
  );
}

function AsError({ error, operation }: { error: unknown; operation: string }): ReactNode {
  const normalized = toAurelithError(error, { context: { operation } });
  return <ErrorState error={normalized} />;
}

function useIntegrations() {
  const { context, error } = useOrgContext();
  const enabled = context !== null && ADMIN_BACKEND_CONFIGURED;
  const query = useQuery({
    queryKey: queryKeys.integrations(context?.orgId ?? "none"),
    queryFn: () => listIntegrations(context!.orgId),
    enabled,
    staleTime: 15_000,
  });
  return { context, error, query };
}

// -------------------------------------------------------------------- catalog

export function IntegrationsCatalog() {
  return (
    <div className={container}>
      <PageHeader
        title="Integration catalog"
        description="Four connectors exist in the backend. Each line says what leaves the workspace."
      />
      <div className="grid gap-4 md:grid-cols-2">
        {PROVIDER_CATALOG.map((entry) => (
          <Card key={entry.providerId}>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                {entry.name}
                <Badge tone="outline">{entry.oauth ? "OAuth" : "Secret"}</Badge>
              </CardTitle>
              <CardDescription>Capabilities: {entry.capabilities.join(", ")}</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-3 text-body-sm">
              <p>
                <strong className="text-ink-secondary">Required scopes:</strong>{" "}
                {entry.scopes.length === 0 ? "none (secret-based)" : entry.scopes.join(", ")}
              </p>
              <p>
                <strong className="text-ink-secondary">What leaves the workspace:</strong>{" "}
                {entry.dataLeaves}
              </p>
              <p className="text-ink-muted">{entry.configNote}</p>
              <p className="text-ink-muted">{entry.rotationNote}</p>
            </CardContent>
          </Card>
        ))}
      </div>
      <div>
        <Link
          href="/app/integrations"
          className="inline-flex h-10 items-center rounded-md border border-line bg-surface-secondary px-4 text-body-sm font-medium text-ink-primary hover:bg-surface-elevated focus-visible:outline-2"
        >
          Go to connections
        </Link>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ connections

export function IntegrationsPage() {
  const { context, error, query } = useIntegrations();
  const queryClient = useQueryClient();
  const [provider, setProvider] = useState<IntegrationProvider>("slack");
  const [begin, setBegin] = useState<BeginConnectResult | null>(null);
  const [pendingProvider, setPendingProvider] = useState<IntegrationProvider | null>(null);
  const [pendingBaseline, setPendingBaseline] = useState<readonly string[]>([]);
  const [pollElapsedMs, setPollElapsedMs] = useState(0);
  const [message, setMessage] = useState<{ readonly kind: "ok" | "error"; readonly text: string } | null>(null);
  const [secretConfig, setSecretConfig] = useState("{}");
  const [secretValue, setSecretValue] = useState("");
  const [busy, setBusy] = useState(false);
  const pollRef = useRef<number | null>(null);

  const health = useQuery({
    queryKey: queryKeys.integrationsHealth(context?.orgId ?? "none"),
    queryFn: () => listIntegrationHealth(context!.orgId),
    enabled: context !== null && ADMIN_BACKEND_CONFIGURED,
    refetchInterval: 60_000,
  });

  useEffect(() => {
    return () => {
      if (pollRef.current !== null) window.clearInterval(pollRef.current);
    };
  }, []);

  const stopPolling = (): void => {
    if (pollRef.current !== null) {
      window.clearInterval(pollRef.current);
      pollRef.current = null;
    }
    setPendingProvider(null);
  };

  useEffect(() => {
    if (pendingProvider === null || context === null) return;
    let elapsed = 0;
    pollRef.current = window.setInterval(() => {
      elapsed += 3_000;
      setPollElapsedMs(elapsed);
      if (elapsed > 120_000) {
        stopPolling();
        setMessage({
          kind: "error",
          text: "No connected record appeared within two minutes. The provider callback may not have reached the backend; nothing was recorded as connected.",
        });
        return;
      }
      void listIntegrations(context.orgId)
        .then((records) => {
          const match = records.find(
            (record) =>
              record.provider === pendingProvider &&
              record.status === "connected" &&
              !pendingBaseline.includes(record.integrationId),
          );
          if (match !== undefined) {
            stopPolling();
            setMessage({
              kind: "ok",
              text: `Connected as ${match.identityRef ?? match.providerRef ?? match.integrationId}. The record came from listIntegrations, not from this page.`,
            });
            void queryClient.invalidateQueries({ queryKey: queryKeys.integrations(context.orgId) });
          }
        })
        .catch(() => undefined);
    }, 3_000);
    return () => {
      if (pollRef.current !== null) {
        window.clearInterval(pollRef.current);
        pollRef.current = null;
      }
    };
  }, [pendingProvider, context, pendingBaseline, queryClient]);

  const startConnect = async (): Promise<void> => {
    if (context === null) return;
    setBusy(true);
    setMessage(null);
    setBegin(null);
    try {
      const baseline = (query.data ?? []).map((record) => record.integrationId);
      setPendingBaseline(baseline);
      setPollElapsedMs(0);
      const result = await beginIntegrationConnect(
        context.orgId,
        provider,
        `${window.location.origin}/app/integrations/callback`,
      );
      setBegin(result);
      setPendingProvider(provider);
      if (result.mode === "oauth" && result.authorizeUrl !== null) {
        window.localStorage.setItem(
          `aurelith.integration.state.${result.state}`,
          JSON.stringify({ providerId: provider }),
        );
        window.open(result.authorizeUrl, "_blank", "noopener,noreferrer");
        setMessage({
          kind: "ok",
          text: "Authorization opened in a new tab. Finish there; this page is polling listIntegrations for the connected record.",
        });
      } else {
        setMessage({
          kind: "ok",
          text: "Secret mode started. Paste the provider secrets below and complete the connection. The state expires in ten minutes.",
        });
      }
    } catch (caught) {
      const normalized = toAurelithError(caught, { context: { operation: "beginIntegrationConnect" } });
      setMessage({ kind: "error", text: `${normalized.definition.explanation} ${normalized.recovery}`.trim() });
      stopPolling();
    } finally {
      setBusy(false);
    }
  };

  const completeSecret = async (): Promise<void> => {
    if (context === null || begin === null) return;
    setBusy(true);
    try {
      let config: unknown;
      try {
        config = JSON.parse(secretConfig);
      } catch {
        throw new Error("config must be valid JSON");
      }
      if (typeof config !== "object" || config === null || Array.isArray(config)) {
        throw new Error("config must be a JSON object");
      }
      const result = await completeIntegration({
        orgId: context.orgId,
        providerId: provider,
        state: begin.state,
        config: config as Record<string, unknown>,
        secret: secretValue,
      });
      setMessage({
        kind: "ok",
        text: `Connection stored${result.integrationId === null ? "" : ` (${result.integrationId})`}. The secret went to Secret Manager; only hasSecret:true is readable.`,
      });
      setSecretValue("");
      setBegin(null);
      await queryClient.invalidateQueries({ queryKey: queryKeys.integrations(context.orgId) });
    } catch (caught) {
      const normalized = toAurelithError(caught, { context: { operation: "completeIntegrationCallback" } });
      setMessage({ kind: "error", text: `${normalized.definition.explanation} ${normalized.recovery}`.trim() });
    } finally {
      setBusy(false);
    }
  };

  if (context === null) {
    return (
      <div className={container}>
        <PageHeader title="Integrations" description="Connections and health." />
        {error === null ? <Skeleton className="h-48 w-full" /> : <AsError error={error} operation="integrations" />}
      </div>
    );
  }
  if (!ADMIN_BACKEND_CONFIGURED) return <BackendNotice operation="listIntegrations" />;

  const entry = providerEntry(provider);
  const records = query.data ?? [];

  return (
    <div className={container}>
      <PageHeader title="Integrations" description="Connect, test, inspect breaker state and disconnect." />
      <div className="flex flex-wrap gap-2">
        <Link href="/app/integrations/catalog" className="inline-flex h-9 items-center rounded-md border border-line bg-surface-secondary px-3 text-body-sm text-ink-primary hover:bg-surface-elevated">
          Catalog
        </Link>
        <Link href="/app/integrations#health" className="inline-flex h-9 items-center rounded-md border border-line bg-surface-secondary px-3 text-body-sm text-ink-primary hover:bg-surface-elevated">
          Health
        </Link>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Connect a provider</CardTitle>
          <CardDescription>
            {entry === null
              ? "Choose a connector."
              : `${entry.name}: ${entry.dataLeaves}`}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <label className="flex flex-col gap-1 text-body-sm">
            <span className="text-ink-secondary">Provider</span>
            <select
              value={provider}
              onChange={(event) => setProvider(event.target.value as IntegrationProvider)}
              className="h-10 rounded-md border border-line bg-input px-3 text-body-sm text-ink-primary"
            >
              {PROVIDER_CATALOG.map((catalogEntry) => (
                <option key={catalogEntry.providerId} value={catalogEntry.providerId}>
                  {catalogEntry.name}{catalogEntry.oauth ? " (OAuth)" : " (secret)"}
                </option>
              ))}
            </select>
          </label>
          <Button onClick={() => void startConnect()} loading={busy}>
            Begin connection
          </Button>
          {pendingProvider === null ? null : (
            <div role="status" className="rounded-md border border-line bg-surface-secondary p-3 text-body-sm">
              Waiting for the {pendingProvider} connection to appear in listIntegrations (
              {Math.round(pollElapsedMs / 1000)}s). <button type="button" className="underline" onClick={stopPolling}>Stop</button>
            </div>
          )}
          {begin !== null && begin.mode === "secret" ? (
            <div className="flex flex-col gap-3 rounded-md border border-line p-3">
              <p className={muted}>
                Secret mode does not open a provider tab. Config must match the provider schema exactly
                (strict): <code>{provider === "http" ? '{"baseUrl":"https://…","headerName":"authorization"}' : '{"url":"https://…"}'}</code>
              </p>
              <label className="flex flex-col gap-1 text-body-sm">
                <span className="text-ink-secondary">Config (JSON)</span>
                <textarea
                  value={secretConfig}
                  onChange={(event) => setSecretConfig(event.target.value)}
                  rows={3}
                  className="w-full rounded-md border border-line bg-input p-2 font-mono text-caption text-ink-primary"
                  aria-label="Provider config JSON"
                />
              </label>
              <Input
                label="Secret"
                type="password"
                value={secretValue}
                onChange={(event) => setSecretValue(event.target.value)}
                hint="Sent once to completeIntegrationCallback; stored in Secret Manager, never returned."
              />
              <Button onClick={() => void completeSecret()} loading={busy} disabled={secretValue.length < 8}>
                Complete connection
              </Button>
            </div>
          ) : null}
          {message === null ? null : (
            <p role={message.kind === "error" ? "alert" : "status"} className={message.kind === "error" ? "text-body-sm text-danger" : "text-body-sm text-ink-secondary"}>
              {message.text}
            </p>
          )}
        </CardContent>
      </Card>

      {query.isLoading ? <Skeleton className="h-40 w-full" /> : null}
      {query.isError ? <AsError error={query.error} operation="listIntegrations" /> : null}
      {query.data !== undefined && records.length === 0 ? (
        <EmptyState title="No connections yet" description="Begin one above. A pending OAuth attempt is not shown as connected until the backend records it." />
      ) : null}

      <ul className="grid gap-3 md:grid-cols-2">
        {records.map((record) => (
          <li key={record.integrationId}>
            <IntegrationCard record={record} />
          </li>
        ))}
      </ul>

      <section id="health" className="flex flex-col gap-3" aria-labelledby="health-heading">
        <h2 id="health-heading" className="text-section-heading font-semibold text-ink-primary">
          Health
        </h2>
        <p className={muted}>
          The hourly <code>checkIntegrationHealth</code> job and the manual test share the same breaker.
          Open means calls are skipped until the cooldown; half-open allows one probe; closed allows
          calls. An operator action is: wait for open, then run Test; if half-open fails, disconnect and
          reconnect after fixing credentials.
        </p>
        {health.isLoading ? <Skeleton className="h-32 w-full" /> : null}
        {health.isError ? <AsError error={health.error} operation="listIntegrationHealth" /> : null}
        {health.data !== undefined && health.data.length === 0 ? (
          <p className={muted}>No health records exist because no connection exists.</p>
        ) : null}
        <ul className="flex flex-col gap-2">
          {(health.data ?? []).map((row) => (
            <li key={row.integrationId} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-line p-3 text-body-sm">
              <span className="font-medium text-ink-primary">{providerEntry(row.provider)?.name ?? row.provider}</span>
              <span className="text-ink-muted">{row.status}</span>
              <Badge tone={row.circuit === "open" ? "danger" : row.circuit === "closed" ? "success" : "warning"}>
                {circuitLabel(row.circuit)}
              </Badge>
              <span className="text-caption text-ink-muted">
                {row.lastCheckAtMs === null ? "never checked" : `last check ${formatRelativeTime(new Date(row.lastCheckAtMs).toISOString())}`}
                {row.lastErrorCode === null ? "" : ` · ${row.lastErrorCode}`}
              </span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

function IntegrationCard({ record }: { record: IntegrationRecord }) {
  const entry = providerEntry(record.provider);
  const configHosts = useMemo(() => {
    const hosts: string[] = [];
    for (const key of ["baseUrl", "url"]) {
      const value = record.config[key];
      if (typeof value === "string") {
        try {
          hosts.push(new URL(value).host);
        } catch {
          hosts.push(value);
        }
      }
    }
    return hosts;
  }, [record.config]);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-body">
          {entry?.name ?? record.provider}
          <Badge tone={record.status === "connected" ? "success" : record.status === "degraded" ? "warning" : "neutral"}>
            {record.status}
          </Badge>
        </CardTitle>
        <CardDescription>{record.identityRef ?? record.providerRef ?? "no bound identity"}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-2 text-body-sm">
        {configHosts.length === 0 ? null : (
          <p><span className="text-ink-muted">Allowed host(s):</span> {configHosts.join(", ")}</p>
        )}
        <p className="text-caption text-ink-muted">
          Subscribed events are not returned by <code>listIntegrations</code> (the sanitiser omits
          <code> events</code> and <code>allowedHosts</code>), so they are not shown here.
        </p>
        <div className="flex flex-wrap gap-2">
          <Link
            href={`/app/integrations/${encodeURIComponent(record.integrationId)}`}
            className="inline-flex h-8 items-center rounded-md border border-line bg-surface-secondary px-3 text-body-sm text-ink-primary hover:bg-surface-elevated"
          >
            Details
          </Link>
        </div>
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------------- detail

export function IntegrationDetail({ integrationId }: { readonly integrationId: string }) {
  const { context, error, query } = useIntegrations();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [outcome, setOutcome] = useState<HealthOutcome | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);

  if (context === null) {
    return (
      <div className={container}>
        <PageHeader title="Integration" description="Connection detail." />
        {error === null ? <Skeleton className="h-48 w-full" /> : <AsError error={error} operation="integration" />}
      </div>
    );
  }
  if (!ADMIN_BACKEND_CONFIGURED) return <BackendNotice operation="listIntegrations" />;

  const record = (query.data ?? []).find((entry) => entry.integrationId === integrationId);
  const entry = record === undefined ? null : providerEntry(record.provider);

  const runTest = async (): Promise<void> => {
    setBusy("test");
    setMessage(null);
    try {
      const result = await testIntegration(context.orgId, integrationId);
      setOutcome(result);
      await queryClient.invalidateQueries({ queryKey: queryKeys.integrations(context.orgId) });
    } catch (caught) {
      const normalized = toAurelithError(caught, { context: { operation: "testIntegration" } });
      setMessage(`${normalized.definition.explanation} ${normalized.recovery}`.trim());
    } finally {
      setBusy(null);
    }
  };

  const runDisconnect = async (): Promise<void> => {
    setBusy("disconnect");
    setMessage(null);
    try {
      const result = await disconnectIntegration({ orgId: context.orgId, integrationId, reason: reason.trim() });
      const text = result.revoked
        ? "Disconnected: the provider reported the revoke and the stored secret version was destroyed."
        : `Disconnected locally: secretDeleted=${result.secretDeleted}. The provider did not confirm a revoke (GitHub and secret-mode connectors have no revoke endpoint).`;
      setMessage(text);
      toast.success("Disconnected", text);
      setConfirmDisconnect(false);
      await queryClient.invalidateQueries({ queryKey: queryKeys.integrations(context.orgId) });
    } catch (caught) {
      const normalized = toAurelithError(caught, { context: { operation: "disconnectIntegration" } });
      setMessage(`${normalized.definition.explanation} ${normalized.recovery}`.trim());
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className={container}>
      <PageHeader
        title={entry === null ? "Integration" : entry.name}
        description={integrationId}
      />
      {query.isLoading ? <Skeleton className="h-48 w-full" /> : null}
      {query.isError ? <AsError error={query.error} operation="listIntegrations" /> : null}
      {record === undefined && !query.isLoading ? (
        <EmptyState
          title="Connection not found"
          description="listIntegrations is the only read path; a record that is not in it cannot be shown. It may belong to another organization, which is reported identically."
        />
      ) : null}

      {record === undefined ? null : (
        <>
          <Card>
            <CardHeader>
              <CardTitle>Status</CardTitle>
              <CardDescription>
                {record.status} · identity {record.identityRef ?? "unbound"} · secret{" "}
                {record.hasSecret ? "present" : "absent"}
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-2 text-body-sm">
              <p>
                Last health check:{" "}
                {record.lastCheckAtMs === null ? "never" : formatTimestamp(new Date(record.lastCheckAtMs).toISOString())}
                {record.lastErrorCode === null ? "" : ` · last error ${record.lastErrorCode}`}
              </p>
              <p>
                Consecutive failures: {record.consecutiveFailures}
                {record.circuitOpenUntilMs === null
                  ? " · breaker closed"
                  : ` · breaker open until ${formatTimestamp(new Date(record.circuitOpenUntilMs).toISOString())}`}
              </p>
              <p className="text-caption text-ink-muted">
                Allowed hosts and subscribed events are not returned by <code>listIntegrations</code>{" "}
                (sanitise drops them). Hosts below are derived from the stored config, not from the
                enforcement list.
              </p>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Test the connection</CardTitle>
              <CardDescription>
                Runs the same <code>runHealthCheck</code> as the hourly job: provider call, breaker
                update, audit event on entering failure.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-2">
              <Button onClick={() => void runTest()} loading={busy === "test"}>
                Run health check
              </Button>
              {outcome === null ? null : (
                <div role="status" className="rounded-md border border-line bg-surface-secondary p-3 text-body-sm">
                  {outcome.skipped
                    ? `Skipped: the breaker is open${outcome.circuitOpenUntilMs === null ? "" : ` until ${formatTimestamp(new Date(outcome.circuitOpenUntilMs).toISOString())}`}. No provider call was made.`
                    : outcome.ok
                      ? "The provider answered successfully; the breaker records a success."
                      : `Failed${outcome.errorCode === null ? "" : ` with ${outcome.errorCode}`}. Consecutive failures: ${outcome.consecutiveFailures ?? "unknown"}.`}
                </div>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>Rotation and disconnect</CardTitle>
              <CardDescription>{entry?.rotationNote ?? "Rotation is disconnect + reconnect."}</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              <p className={muted}>
                There is no rotate-secret callable: rotation is disconnect + reconnect, which destroys
                the Secret Manager version and stores a new one.
              </p>
              {confirmDisconnect ? (
                <>
                  <Input
                    label="Reason (recorded on the connection and in audit)"
                    value={reason}
                    onChange={(event) => setReason(event.target.value)}
                    minLength={3}
                    maxLength={500}
                  />
                  <div className="flex flex-wrap gap-2">
                    <Button
                      variant="destructive"
                      loading={busy === "disconnect"}
                      disabled={reason.trim().length < 3}
                      onClick={() => void runDisconnect()}
                    >
                      Confirm disconnect
                    </Button>
                    <Button variant="ghost" onClick={() => setConfirmDisconnect(false)}>
                      Cancel
                    </Button>
                  </div>
                </>
              ) : (
                <Button variant="destructive" onClick={() => setConfirmDisconnect(true)}>
                  Disconnect
                </Button>
              )}
              {message === null ? null : (
                <p role="status" className="text-body-sm text-ink-secondary">{message}</p>
              )}
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
