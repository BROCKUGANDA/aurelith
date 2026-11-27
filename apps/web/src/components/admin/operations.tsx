"use client";

/**
 * Incidents and platform configuration.
 *
 * Incidents: timeline entries are append-only by contract — `updateIncident`
 * adds a message/status entry; the UI never edits or removes history.
 * Preview: the server's public projection is produced by `summariseIncidents`
 * and served over HTTP; this preview mirrors that pure function over the same
 * rows and says so, rather than presenting itself as the endpoint.
 */

import { useState, type ReactNode } from "react";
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
import {
  FLAG_KEY_PATTERN,
  INCIDENT_SEVERITIES,
  INCIDENT_STATUSES,
  MODEL_PROVIDERS,
  SECRET_REF_PATTERN,
  configureModelProviders,
  createIncident,
  getClientConfig,
  listIncidents,
  setFeatureFlag,
  summariseForPreview,
  updateIncident,
  type IncidentSeverity,
  type IncidentStatus,
  type ModelProviderId,
} from "@/lib/data/admin-repo";

const stack = "flex flex-col gap-6";
const muted = "text-body-sm text-ink-muted";

function AsError({ error, operation }: { error: unknown; operation: string }): ReactNode {
  return <ErrorState error={toAurelithError(error, { context: { operation } })} />;
}

function isHttpsUrl(value: string): boolean {
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

// ------------------------------------------------------------------ incidents

export function AdminIncidents() {
  const queryClient = useQueryClient();
  const [statusFilter, setStatusFilter] = useState("");
  const incidents = useQuery({
    queryKey: ["admin", "incidents", statusFilter],
    queryFn: () => listIncidents(statusFilter),
    staleTime: 15_000,
  });
  const [title, setTitle] = useState("");
  const [severity, setSeverity] = useState<IncidentSeverity>("minor");
  const [status, setStatus] = useState<IncidentStatus>("investigating");
  const [services, setServices] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [updateDraft, setUpdateDraft] = useState<Record<string, { status: string; message: string; postmortem: string }>>({});

  const preview = summariseForPreview(incidents.data ?? []);

  const run = async (operation: string, task: () => Promise<void>, okText: string): Promise<void> => {
    setBusy(operation);
    setNotice(null);
    try {
      await task();
      setNotice({ kind: "ok", text: `${okText} Server confirmed; the list below was refetched.` });
      await queryClient.invalidateQueries({ queryKey: ["admin", "incidents"] });
    } catch (caught) {
      const normalized = toAurelithError(caught, { context: { operation } });
      setNotice({ kind: "error", text: `${normalized.definition.explanation} ${normalized.recovery}`.trim() });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className={stack}>
      <PageHeader title="Incidents" description="Status page incidents and the exact public projection." />
      <div className="grid gap-4 lg:grid-cols-[1.6fr_1fr]">
        <Card>
          <CardHeader><CardTitle>Open an incident</CardTitle></CardHeader>
          <CardContent>
            <form
              className="flex flex-col gap-3"
              onSubmit={(event) => {
                event.preventDefault();
                const servicesList = services.split(",").map((entry) => entry.trim()).filter((entry) => entry !== "");
                void run(
                  "createIncident",
                  () => createIncident({ title: title.trim(), severity, status, affectedServices: servicesList, message: message.trim() }),
                  "Incident created.",
                );
              }}
            >
              <Input label="Title" required value={title} onChange={(event) => setTitle(event.target.value)} minLength={3} maxLength={160} />
              <div className="flex flex-wrap gap-3">
                <label className="flex flex-col gap-1 text-body-sm">
                  <span className="text-ink-muted">Severity</span>
                  <select value={severity} onChange={(event) => setSeverity(event.target.value as IncidentSeverity)} className="h-9 rounded-md border border-line bg-input px-2 text-body-sm">
                    {INCIDENT_SEVERITIES.map((value) => <option key={value} value={value}>{value}</option>)}
                  </select>
                </label>
                <label className="flex flex-col gap-1 text-body-sm">
                  <span className="text-ink-muted">Status</span>
                  <select value={status} onChange={(event) => setStatus(event.target.value as IncidentStatus)} className="h-9 rounded-md border border-line bg-input px-2 text-body-sm">
                    {INCIDENT_STATUSES.map((value) => <option key={value} value={value}>{value}</option>)}
                  </select>
                </label>
                <Input label="Affected services (comma separated, 1–10)" required value={services} onChange={(event) => setServices(event.target.value)} containerClassName="min-w-64 flex-1" />
              </div>
              <Input label="First timeline message" required value={message} onChange={(event) => setMessage(event.target.value)} maxLength={500} />
              <Button type="submit" loading={busy === "createIncident"} disabled={title.trim().length < 3 || services.trim() === "" || message.trim() === ""}>
                Create incident
              </Button>
            </form>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Public projection</CardTitle>
            <CardDescription>
              What users see, computed by the same pure rule as <code>summariseIncidents</code>. The HTTP{" "}
              <code>getStatusSummary</code> endpoint is authoritative; this preview mirrors it over the rows
              listed below.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-2 text-body-sm">
            <p>
              Overall status:{" "}
              <Badge tone={preview.status === "operational" ? "success" : preview.status === "minor" ? "warning" : "danger"}>
                {preview.status}
              </Badge>
            </p>
            <p>Active incidents: <span className="text-numeric">{preview.activeIncidents}</span></p>
            <p className="text-ink-muted">
              Affected services: {preview.affectedServices.length === 0 ? "none" : preview.affectedServices.join(", ")}
            </p>
            <p className="text-caption text-ink-muted">
              Titles, messages, timelines and identifiers are deliberately absent: the public banner never
              receives them.
            </p>
          </CardContent>
        </Card>
      </div>

      {notice === null ? null : (
        <p role={notice.kind === "error" ? "alert" : "status"} className="rounded-md border border-line bg-surface-secondary p-3 text-body-sm">
          {notice.text}
        </p>
      )}

      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-body-sm">
          <span className="text-ink-muted">Filter status</span>
          <select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)} className="h-9 rounded-md border border-line bg-input px-2 text-body-sm">
            <option value="">All</option>
            {INCIDENT_STATUSES.map((value) => <option key={value} value={value}>{value}</option>)}
          </select>
        </label>
      </div>

      {incidents.isLoading ? <Skeleton className="h-48 w-full" /> : null}
      {incidents.isError ? <AsError error={incidents.error} operation="listIncidents" /> : null}
      {incidents.data !== undefined && incidents.data.length === 0 ? (
        <EmptyState title="No incidents" description="No incident matches this filter. That is an operational state, not an error." />
      ) : null}

      <ul className="flex flex-col gap-3">
        {(incidents.data ?? []).map((incident) => {
          const draft = updateDraft[incident.incidentId] ?? { status: incident.status, message: "", postmortem: incident.postmortemUrl ?? "" };
          const setDraft = (patch: Partial<typeof draft>): void =>
            setUpdateDraft((current) => ({ ...current, [incident.incidentId]: { ...draft, ...patch } }));
          return (
            <li key={incident.incidentId}>
              <Card>
                <CardHeader className="flex flex-row items-start justify-between gap-3">
                  <div>
                    <CardTitle className="text-body">{incident.title}</CardTitle>
                    <CardDescription>
                      {incident.affectedServices.join(", ")} · {incident.timelineLength} timeline entr{incident.timelineLength === 1 ? "y" : "ies"} ·{" "}
                      {incident.updatedAtMs === null ? "unknown update" : new Date(incident.updatedAtMs).toISOString()}
                    </CardDescription>
                  </div>
                  <div className="flex gap-1.5">
                    <Badge tone="outline">{incident.severity}</Badge>
                    <Badge tone={incident.status === "resolved" ? "success" : "warning"}>{incident.status}</Badge>
                  </div>
                </CardHeader>
                <CardContent className="flex flex-col gap-2">
                  <p className={muted}>
                    Appending an update adds a timeline entry. Existing entries can never be edited or
                    deleted from this console.
                  </p>
                  <div className="flex flex-wrap items-end gap-2">
                    <label className="flex flex-col gap-1 text-body-sm">
                      <span className="text-ink-muted">New status</span>
                      <select value={draft.status} onChange={(event) => setDraft({ status: event.target.value })} className="h-8 rounded-md border border-line bg-input px-2 text-body-sm">
                        {INCIDENT_STATUSES.map((value) => <option key={value} value={value}>{value}</option>)}
                      </select>
                    </label>
                    <Input label="Timeline message" value={draft.message} onChange={(event) => setDraft({ message: event.target.value })} containerClassName="min-w-64 flex-1" maxLength={500} />
                  </div>
                  <Input
                    label="Postmortem URL (https only)"
                    value={draft.postmortem}
                    onChange={(event) => setDraft({ postmortem: event.target.value })}
                    hint="The server requires a valid URL; this form additionally refuses plain http."
                    {...(draft.postmortem !== "" && !isHttpsUrl(draft.postmortem) ? { error: "Must be an https URL." } : {})}
                  />
                  <div className="flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      loading={busy === `append:${incident.incidentId}`}
                      disabled={draft.message.trim() === "" || (draft.postmortem !== "" && !isHttpsUrl(draft.postmortem))}
                      onClick={() =>
                        void run(
                          `append:${incident.incidentId}`,
                          () =>
                            updateIncident({
                              incidentId: incident.incidentId,
                              status: draft.status as IncidentStatus,
                              message: draft.message.trim(),
                              ...(draft.postmortem === "" ? {} : { postmortemUrl: draft.postmortem }),
                            }),
                          "Timeline entry appended.",
                        )
                      }
                    >
                      Append update
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={draft.postmortem === "" || !isHttpsUrl(draft.postmortem)}
                      loading={busy === `postmortem:${incident.incidentId}`}
                      onClick={() =>
                        void run(
                          `postmortem:${incident.incidentId}`,
                          () => updateIncident({ incidentId: incident.incidentId, postmortemUrl: draft.postmortem }),
                          "Postmortem link saved.",
                        )
                      }
                    >
                      Save postmortem link
                    </Button>
                  </div>
                </CardContent>
              </Card>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

// -------------------------------------------------------------- configuration

export type AdminConfigurationFocus = "all" | "models" | "providers";

export function AdminConfiguration({ focus = "all" }: { readonly focus?: AdminConfigurationFocus }) {
  const queryClient = useQueryClient();
  const clientConfig = useQuery({
    queryKey: ["admin", "client-config"],
    queryFn: getClientConfig,
    staleTime: 30_000,
  });
  const [key, setKey] = useState("");
  const [type, setType] = useState<"boolean" | "number" | "string">("boolean");
  const [boolValue, setBoolValue] = useState(true);
  const [numberValue, setNumberValue] = useState(0);
  const [stringValue, setStringValue] = useState("");
  const [isPublic, setIsPublic] = useState(false);
  const [scope, setScope] = useState<"platform" | "org">("platform");
  const [orgId, setOrgId] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const [providers, setProviders] = useState(
    MODEL_PROVIDERS.map((provider) => ({ provider, modelId: "", secretRef: "", enabled: true })),
  );
  const [rawKeyAttempt, setRawKeyAttempt] = useState<string | null>(null);

  const keyValid = FLAG_KEY_PATTERN.test(key);
  const value = type === "boolean" ? boolValue : type === "number" ? numberValue : stringValue;
  const valueValid = type !== "string" || (stringValue.length > 0 && stringValue.length <= 200);

  const run = async (operation: string, task: () => Promise<void>, okText: string): Promise<void> => {
    setBusy(operation);
    setNotice(null);
    try {
      await task();
      setNotice({ kind: "ok", text: `${okText} Server confirmed.` });
      await queryClient.invalidateQueries({ queryKey: ["admin", "client-config"] });
    } catch (caught) {
      const normalized = toAurelithError(caught, { context: { operation } });
      setNotice({ kind: "error", text: `${normalized.definition.explanation} ${normalized.recovery}`.trim() });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className={stack}>
      <PageHeader
        title={focus === "models" ? "Models" : focus === "providers" ? "Providers" : "Configuration"}
        description={
          focus === "models"
            ? "Model registry and provider configuration."
            : focus === "providers"
              ? "Provider credentials, models and availability."
              : "Public flags, feature flags and model providers."
        }
      />

      {focus === "all" ? (
        <>
      <Card>
        <CardHeader>
          <CardTitle>Public client configuration</CardTitle>
          <CardDescription>Exactly what <code>getClientConfig</code> serves to the web app: public flags only.</CardDescription>
        </CardHeader>
        <CardContent>
          {clientConfig.isLoading ? <Skeleton className="h-16 w-full" /> : null}
          {clientConfig.isError ? <AsError error={clientConfig.error} operation="getClientConfig" /> : null}
          {clientConfig.data !== undefined ? (
            Object.keys(clientConfig.data.flags).length === 0 ? (
              <p className={muted}>No public flags are set. The client therefore receives an empty flag map.</p>
            ) : (
              <ul className="flex flex-col gap-1 text-body-sm">
                {Object.entries(clientConfig.data.flags).map(([flagKey, flagValue]) => (
                  <li key={flagKey} className="flex justify-between border-b border-line-subtle py-1">
                    <code>{flagKey}</code>
                    <span>{JSON.stringify(flagValue)}</span>
                  </li>
                ))}
                <li className="pt-2 text-caption text-ink-muted">Model provider env: {clientConfig.data.modelProvider}</li>
              </ul>
            )
          ) : null}
        </CardContent>
      </Card>

      {notice === null ? null : (
        <p role={notice.kind === "error" ? "alert" : "status"} className="rounded-md border border-line bg-surface-secondary p-3 text-body-sm">{notice.text}</p>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Feature flag</CardTitle>
          <CardDescription>
            Key must match <code>^[a-z][a-z0-9_.]{"{2,63}"}$</code>; value must be boolean, finite number or string ≤200
            chars, exactly as the server validates.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form
            className="flex flex-col gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              if (scope === "org" && orgId.trim() === "") return;
              void run(
                "setFeatureFlag",
                () =>
                  setFeatureFlag({
                    key,
                    value,
                    isPublic,
                    scope,
                    ...(scope === "org" ? { orgId: orgId.trim() } : {}),
                  }),
                `Flag ${key} written.`,
              );
            }}
          >
            <Input label="Key" required value={key} onChange={(event) => setKey(event.target.value)} {...(key !== "" && !keyValid ? { error: "Lowercase dotted key, 3–64 chars, starting with a letter." } : {})} />
            <div className="flex flex-wrap items-end gap-3">
              <label className="flex flex-col gap-1 text-body-sm">
                <span className="text-ink-muted">Type</span>
                <select value={type} onChange={(event) => setType(event.target.value as "boolean" | "number" | "string")} className="h-9 rounded-md border border-line bg-input px-2 text-body-sm">
                  <option value="boolean">boolean</option>
                  <option value="number">number</option>
                  <option value="string">string</option>
                </select>
              </label>
              {type === "boolean" ? (
                <label className="flex items-center gap-2 text-body-sm">
                  <input type="checkbox" checked={boolValue} onChange={(event) => setBoolValue(event.target.checked)} />
                  Value {boolValue ? "true" : "false"}
                </label>
              ) : type === "number" ? (
                <Input label="Value" type="number" value={numberValue} onChange={(event) => setNumberValue(Number(event.target.value))} />
              ) : (
                <Input label="Value" value={stringValue} onChange={(event) => setStringValue(event.target.value)} maxLength={200} containerClassName="min-w-64" />
              )}
              <label className="flex items-center gap-2 text-body-sm">
                <input type="checkbox" checked={isPublic} onChange={(event) => setIsPublic(event.target.checked)} />
                Public flag
              </label>
              <label className="flex flex-col gap-1 text-body-sm">
                <span className="text-ink-muted">Scope</span>
                <select value={scope} onChange={(event) => setScope(event.target.value === "org" ? "org" : "platform")} className="h-9 rounded-md border border-line bg-input px-2 text-body-sm">
                  <option value="platform">platform</option>
                  <option value="org">org</option>
                </select>
              </label>
              {scope === "org" ? <Input label="Organization id" required value={orgId} onChange={(event) => setOrgId(event.target.value)} /> : null}
            </div>
            <p className={muted}>
              Writing a flag is audited with the previous value and requires this explicit submit — there is
              no save-on-change.
            </p>
            <Button type="submit" loading={busy === "setFeatureFlag"} disabled={!keyValid || !valueValid || (scope === "org" && orgId.trim() === "")}>
              Write flag and confirm
            </Button>
          </form>
        </CardContent>
      </Card>

        </>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>Model providers</CardTitle>
          <CardDescription>
            Secret material is referenced by environment-variable name only. The server refuses any other
            credential-shaped key with <code>raw_secret_rejected</code>; this form refuses an obvious raw key
            before sending.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <ul className="flex flex-col gap-3">
            {providers.map((entry, index) => (
              <li key={entry.provider} className="flex flex-wrap items-end gap-2 rounded-md border border-line p-3">
                <span className="w-20 text-body-sm font-medium">{entry.provider}</span>
                <Input
                  label="Model id (optional)"
                  value={entry.modelId}
                  onChange={(event) =>
                    setProviders((current) => current.map((row, rowIndex) => (rowIndex === index ? { ...row, modelId: event.target.value } : row)))
                  }
                  containerClassName="min-w-48 flex-1"
                />
                <Input
                  label="secretRef (env var)"
                  value={entry.secretRef}
                  onChange={(event) => {
                    const next = event.target.value;
                    setProviders((current) => current.map((row, rowIndex) => (rowIndex === index ? { ...row, secretRef: next } : row)));
                    if (/^(xox[abp]-|gh[pousr]_|sk-|Bearer\s)/.test(next.trim())) setRawKeyAttempt(next);
                    else setRawKeyAttempt(null);
                  }}
                  {...(entry.secretRef !== "" && !SECRET_REF_PATTERN.test(entry.secretRef) ? { error: "Must be an env var name (e.g. AURELITH_VERTEX_SA)." } : {})}
                  containerClassName="min-w-56 flex-1"
                />
                <label className="flex items-center gap-2 text-body-sm">
                  <input
                    type="checkbox"
                    checked={entry.enabled}
                    onChange={(event) =>
                      setProviders((current) => current.map((row, rowIndex) => (rowIndex === index ? { ...row, enabled: event.target.checked } : row)))
                    }
                  />
                  enabled
                </label>
              </li>
            ))}
          </ul>
          {rawKeyAttempt === null ? null : (
            <p role="alert" className="text-caption text-danger">
              That looks like a raw credential. Refused: paste the environment variable name instead (for
              example AURELITH_OPENAI_KEY). A raw key must never be typed into a console form.
            </p>
          )}
          <Button
            variant="secondary"
            loading={busy === "configureModelProviders"}
            disabled={
              rawKeyAttempt !== null ||
              providers.some((entry) => entry.secretRef !== "" && !SECRET_REF_PATTERN.test(entry.secretRef))
            }
            onClick={() =>
              void run(
                "configureModelProviders",
                () =>
                  configureModelProviders({
                    providers: providers.map((entry) => ({
                      provider: entry.provider as ModelProviderId,
                      ...(entry.modelId === "" ? {} : { modelId: entry.modelId }),
                      ...(entry.secretRef === "" ? {} : { secretRef: entry.secretRef }),
                      enabled: entry.enabled,
                    })),
                  }),
                "Provider configuration written.",
              )
            }
          >
            Save provider configuration
          </Button>
          <p className={muted}>
            Only the platform scope is written here; an org-scoped provider profile needs the organization id
            and is not exposed as a console shortcut.
          </p>
        </CardContent>
      </Card>
    </div>
  );
}
