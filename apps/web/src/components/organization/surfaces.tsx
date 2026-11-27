"use client";

/**
 * Organization administration surfaces.
 *
 * Reads: org document, custom roles, teams (rules allow member read) and the
 * paginated `listMembers` / `listOrgActivity` / `getUsageSummary` callables.
 * Writes: callables only, except `retentionDays`, which rules allow an org admin
 * to update directly and is written through `updateRetentionDays`.
 */

import { useMemo, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { PageHeader } from "@/components/shell/page-header";
import { Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, EmptyState, ErrorState, Skeleton } from "@/components/ui";
import { Input } from "@/components/ui/field";
import { toAurelithError } from "@/lib/domain/errors";
import { useOrgContext } from "@/lib/data/hooks";
import { useAuth } from "@/lib/hooks/use-auth";
import { invalidateOrgAfterMembershipChange } from "@/lib/data/cache-invalidation";
import {
  ADMIN_BACKEND_CONFIGURED,
  addTeamMembers,
  createCustomRole,
  updateCustomRole,
  deleteCustomRole,
  createTeam,
  currentPeriod,
  deleteTeam,
  describeMemberError,
  fetchOrg,
  fetchUsageSummary,
  inviteMember,
  listCustomRoles,
  listMemberPage,
  listOrgActivity,
  listTeams,
  removeMember,
  removeTeamMembers,
  setMemberRoles,
  transferOwnership,
  updateRetentionDays,
  updateTeam,
  type ActivityRow,
  type MemberRow,
  type OrgRecord,
  type TeamRecord,
} from "@/lib/data/organization-repo";
import {
  DEFAULT_RETENTION_DAYS,
  KNOWN_PERMISSIONS,
  ORG_ROLE_KEYS,
  SYSTEM_ROLES,
  lastOwnerBlocker,
  memberActions,
  permissionUnion,
  retentionEffect,
  roleDisplayName,
  seatState,
  type MemberLike,
} from "@/lib/organization/model";
import { formatRelativeTime, formatTimestamp } from "@/lib/utils/date";
import { toast } from "@/stores/toast-store";
import { SsoSettings } from "./sso-settings";
import { PolicyEditor } from "./policy-editor";

const container = "flex flex-col gap-6";
const muted = "text-body-sm text-ink-muted";

function BackendNotice({ operation }: { operation: string }): ReactNode {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Administration needs a backend</CardTitle>
        <CardDescription>
          The workspace is running without a Firebase project, so <code>{operation}</code> cannot
          answer. This is the local demo mode: no local substitute is shown because local data is not
          organization data and pretending otherwise would hide a broken deployment.
        </CardDescription>
      </CardHeader>
    </Card>
  );
}

function OrgError({ error, operation }: { error: unknown; operation: string }): ReactNode {
  return <ErrorState error={toAurelithError(error, { context: { operation } })} />;
}

function orgQueryEnabled(context: ReturnType<typeof useOrgContext>["context"]): boolean {
  return context !== null && ADMIN_BACKEND_CONFIGURED;
}

function useOrgRecord(context: ReturnType<typeof useOrgContext>["context"]) {
  return useQuery({
    queryKey: ["org-admin", context?.orgId ?? "none", "record"],
    queryFn: () => fetchOrg(context!.orgId),
    enabled: orgQueryEnabled(context),
    staleTime: 60_000,
  });
}

function asMemberLike(member: MemberRow): MemberLike {
  return { uid: member.uid, roleIds: member.roleIds, status: member.status };
}

// ------------------------------------------------------------------ overview

export function OrganizationOverview() {
  const { context, error } = useOrgContext();
  const queryClient = useQueryClient();
  const org = useOrgRecord(context);
  const period = currentPeriod();
  const usage = useQuery({
    queryKey: ["org-admin", context?.orgId ?? "none", "usage", period],
    queryFn: () => fetchUsageSummary(context!.orgId, period),
    enabled: orgQueryEnabled(context),
  });
  const members = useQuery({
    queryKey: ["org-admin", context?.orgId ?? "none", "members-preview"],
    queryFn: () => listMemberPage({ orgId: context!.orgId, pageSize: 100 }),
    enabled: orgQueryEnabled(context),
  });

  if (context === null) {
    return (
      <div className={container}>
        <PageHeader title="Organization" description="Workspace administration." />
        {error === null ? (
          <Skeleton className="h-40 w-full" />
        ) : (
          <OrgError error={error} operation="organizations.overview" />
        )}
      </div>
    );
  }
  if (!ADMIN_BACKEND_CONFIGURED) return <BackendNotice operation="getUsageSummary" />;

  const record: OrgRecord | undefined = org.data;
  const seats = record === undefined ? null : seatState(record.memberCount, record.seatLimit);
  const counts = new Map<string, number>();
  for (const member of members.data?.members ?? []) {
    counts.set(member.status, (counts.get(member.status) ?? 0) + 1);
  }

  return (
    <div className={container}>
      <PageHeader
        title="Organization"
        description="Identity, plan, seats and policy for this workspace."
      />
      {org.isError ? <OrgError error={org.error} operation="organizations.overview" /> : null}
      {record === undefined ? (
        <Skeleton className="h-48 w-full" />
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          <Card>
            <CardHeader>
              <CardTitle>{record.name}</CardTitle>
              <CardDescription>
                Slug <code>{record.slug}</code> · plan <strong>{record.plan}</strong> · status{" "}
                <strong>{record.status}</strong>
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              <p className={muted}>
                The slug is immutable: it appears in signed tenant paths and invitation keys. Renaming
                the display name does not change it; changing the slug is a platform migration, not a
                workspace setting.
              </p>
              {seats === null ? null : (
                <div className="flex flex-col gap-1.5">
                  <p className="text-body-sm font-medium text-ink-secondary">{seats.label}</p>
                  <div
                    role="progressbar"
                    aria-valuemin={0}
                    aria-valuemax={seats.limit}
                    aria-valuenow={seats.used}
                    aria-label="Seat usage"
                    className="h-2 w-full overflow-hidden rounded-full bg-surface-secondary"
                  >
                    <div
                      className={seats.atLimit ? "h-full bg-danger" : "h-full bg-action"}
                      style={{
                        width: `${seats.limit === 0 ? 0 : Math.min(100, Math.round((seats.used / seats.limit) * 100))}%`,
                      }}
                    />
                  </div>
                  <p className={muted}>
                    {seats.atLimit
                      ? "No seats remain: an invitation will be refused by the server until a seat is freed or the plan is raised."
                      : `${seats.remaining} seat${seats.remaining === 1 ? "" : "s"} remain.`}
                  </p>
                </div>
              )}
              <dl className="grid grid-cols-2 gap-2 text-body-sm sm:grid-cols-3">
                {["active", "invited", "suspended", "removed"].map((status) => (
                  <div key={status} className="rounded-md border border-line bg-surface-secondary p-2">
                    <dt className="text-caption capitalize text-ink-muted">{status}</dt>
                    <dd className="text-numeric font-semibold text-ink-primary">{counts.get(status) ?? 0}</dd>
                  </div>
                ))}
              </dl>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle>This period&apos;s usage</CardTitle>
              <CardDescription>{period} · aggregate counters, not a per-event feed.</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-2">
              {usage.isLoading ? <Skeleton className="h-24 w-full" /> : null}
              {usage.isError ? <OrgError error={usage.error} operation="getUsageSummary" /> : null}
              {usage.data !== undefined ? (
                usage.data.total === 0 ? (
                  <p className={muted}>
                    No usage recorded for this period yet. The ledger reports counters; a fresh
                    workspace honestly has none.
                  </p>
                ) : (
                  <>
                    <p className="text-body-sm text-ink-secondary">
                      <strong className="text-numeric text-ink-primary">{usage.data.total}</strong>{" "}
                      total units this period.
                    </p>
                    <ul className="flex flex-col gap-1 text-body-sm">
                      {Object.entries(usage.data.metrics)
                        .sort(([left], [right]) => left.localeCompare(right))
                        .map(([key, value]) => (
                          <li key={key} className="flex justify-between gap-4 border-b border-line-subtle py-1">
                            <span className="text-ink-muted">{key}</span>
                            <span className="text-numeric text-ink-primary">{value}</span>
                          </li>
                        ))}
                    </ul>
                  </>
                )
              ) : null}
              {usage.data?.usageUpdatedAtMs === null || usage.data === undefined ? null : (
                <p className="text-caption text-ink-muted">
                  Ledger updated {formatRelativeTime(new Date(usage.data.usageUpdatedAtMs).toISOString())}.
                </p>
              )}
            </CardContent>
          </Card>
        </div>
      )}

      {record?.pendingDeletion === true ? (
        <Card className="border-[var(--color-state-warning-border)]">
          <CardHeader>
            <CardTitle>Deletion requested</CardTitle>
            <CardDescription>
              This organization is marked <code>pendingDeletion</code>
              {record.deletionScheduledAtMs === null
                ? "."
                : `; the grace window ends ${formatTimestamp(new Date(record.deletionScheduledAtMs).toISOString())}.`}
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-2">
            <p className={muted}>
              The countdown is informational. There is no <code>cancelOrgDeletion</code> callable in
              this deployment, so this page does not offer a button that cannot work.
            </p>
            <Button variant="secondary" disabled title="cancelOrgDeletion is not deployed">
              Cancel deletion (unavailable)
            </Button>
          </CardContent>
        </Card>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" onClick={() => void queryClient.invalidateQueries({ queryKey: ["org-admin", context.orgId] })}>
          Refresh
        </Button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------- members

export function OrganizationMembers() {
  const { context, error } = useOrgContext();
  const queryClient = useQueryClient();
  const { refreshSession } = useAuth();
  const [extraRows, setExtraRows] = useState<readonly MemberRow[]>([]);
  const [manualCursor, setManualCursor] = useState<string | null>(null);
  const [statusFilter, setStatusFilter] = useState<string>("");
  const [busy, setBusy] = useState<string | null>(null);
  const [actionMessage, setActionMessage] = useState<{ readonly kind: "ok" | "error"; readonly text: string } | null>(null);

  const firstPage = useQuery({
    queryKey: ["org-admin", context?.orgId ?? "none", "members", statusFilter],
    queryFn: () =>
      listMemberPage({
        orgId: context!.orgId,
        pageSize: 25,
        ...(statusFilter === "" ? {} : { status: statusFilter }),
      }),
    enabled: orgQueryEnabled(context),
  });

  const customRoles = useQuery({
    queryKey: ["org-admin", context?.orgId ?? "none", "custom-roles"],
    queryFn: () => listCustomRoles(context!.orgId),
    enabled: orgQueryEnabled(context),
  });

  const entries = [...(firstPage.data?.members ?? []), ...extraRows];
  const cursor =
    extraRows.length === 0 ? (firstPage.data?.nextCursor ?? null) : manualCursor;

  const loadMore = async (): Promise<void> => {
    if (context === null || cursor === null) return;
    setBusy("more");
    try {
      const page = await listMemberPage({
        orgId: context.orgId,
        pageSize: 25,
        cursor,
        ...(statusFilter === "" ? {} : { status: statusFilter }),
      });
      setExtraRows((current) => [...current, ...page.members]);
      setManualCursor(page.nextCursor);
    } catch (caught) {
      const normalized = toAurelithError(caught, { context: { operation: "listMembers" } });
      setActionMessage({ kind: "error", text: normalized.definition.explanation });
    } finally {
      setBusy(null);
    }
  };

  const runMutation = async (operation: string, task: () => Promise<string>): Promise<void> => {
    setBusy(operation);
    setActionMessage(null);
    try {
      const text = await task();
      setActionMessage({ kind: "ok", text });
      toast.success("Done", text);
      // Role/membership mutations can change the caller's own claims (including
      // self-demotion and removal). `refreshSession` re-reads the token; without
      // it the sidebar keeps the old role until a full reload.
      await refreshSession();
      await invalidateOrgAfterMembershipChange(queryClient, context?.orgId ?? "none");
      setExtraRows([]);
      setManualCursor(null);
    } catch (caught) {
      const normalized = toAurelithError(caught, { context: { operation } });
      const text = describeMemberError(normalized, normalized.definition.explanation);
      setActionMessage({ kind: "error", text });
      toast.error("Refused", text);
    } finally {
      setBusy(null);
    }
  };

  const members = entries.map(asMemberLike);
  const actorRoleIds = context?.roleIds ?? [];

  if (context === null) {
    return (
      <div className={container}>
        <PageHeader title="Members" description="People and pending invitations." />
        {error === null ? <Skeleton className="h-64 w-full" /> : <OrgError error={error} operation="members" />}
      </div>
    );
  }
  if (!ADMIN_BACKEND_CONFIGURED) return <BackendNotice operation="listMembers" />;

  return (
    <div className={container}>
      <PageHeader title="Members" description="Invite, change roles, remove and transfer ownership." />

      <InviteForm
        contextOrgId={context.orgId}
        busy={busy === "invite"}
        onInvite={(email, roleIds) =>
          runMutation("inviteMember", async () => {
            const result = await inviteMember({ orgId: context.orgId, email, roleIds });
            return result.invitationId === null
              ? `Invitation recorded for ${email}.`
              : `Invitation recorded for ${email} (id ${result.invitationId}).`;
          })
        }
      />

      {actionMessage === null ? null : (
        <div
          role={actionMessage.kind === "error" ? "alert" : "status"}
          className={
            actionMessage.kind === "error"
              ? "rounded-md border border-[var(--color-state-error-border)] bg-[var(--color-state-error-surface)] p-3 text-body-sm"
              : "rounded-md border border-line bg-surface-secondary p-3 text-body-sm"
          }
        >
          {actionMessage.text}
        </div>
      )}

      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1 text-body-sm">
          <span className="text-ink-secondary">Status filter</span>
          <select
            value={statusFilter}
            onChange={(event) => {
              setStatusFilter(event.target.value);
              setExtraRows([]);
              setManualCursor(null);
            }}
            className="h-10 rounded-md border border-line bg-input px-3 text-body-sm text-ink-primary"
          >
            <option value="">All</option>
            <option value="active">Active</option>
            <option value="invited">Invited</option>
            <option value="suspended">Suspended</option>
            <option value="removed">Removed</option>
          </select>
        </label>
        <p className={muted}>Loading 25 at a time from the paginated callable.</p>
      </div>

      {firstPage.isError ? <OrgError error={firstPage.error} operation="listMembers" /> : null}

      {entries.length === 0 && !firstPage.isLoading ? (
        <EmptyState
          title="No members in this view"
          description="An invitation is a pending membership; it appears here as invited until accepted."
        />
      ) : null}

      <ul className="flex flex-col gap-3">
        {entries.map((member) => (
          <MemberRowCard
            key={member.memberId}
            member={member}
            members={members}
            actorUid={context.actorUid}
            actorRoleIds={actorRoleIds}
            customRoles={customRoles.data ?? []}
            orgId={context.orgId}
            orgSlug={orgSlugFromCache(queryClient, context.orgId)}
            busy={busy}
            onRun={runMutation}
          />
        ))}
      </ul>

      {cursor === null ? null : (
        <Button variant="secondary" onClick={() => void loadMore()} loading={busy === "more"}>
          Load more members
        </Button>
      )}
    </div>
  );
}

// Slug is needed for the typed transfer confirmation; read from the cached org query.
function orgSlugFromCache(queryClient: ReturnType<typeof useQueryClient>, orgId: string): string {
  const cached = queryClient.getQueryData<OrgRecord>(["org-admin", orgId, "record"]);
  return cached?.slug ?? "";
}

function InviteForm(props: {
  readonly contextOrgId: string;
  readonly busy: boolean;
  readonly onInvite: (email: string, roleIds: readonly string[]) => Promise<void>;
}) {
  const [email, setEmail] = useState("");
  const [roles, setRoles] = useState<readonly string[]>(["org.member"]);
  const toggle = (key: string): void => {
    setRoles((current) =>
      current.includes(key) ? current.filter((entry) => entry !== key) : [...current, key],
    );
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle>Invite a member</CardTitle>
        <CardDescription>
          The invitation is recorded by the callable; no email is claimed to have been sent by this
          page.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void props.onInvite(email.trim(), roles);
          }}
        >
          <Input
            label="Email"
            type="email"
            required
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            hint="Pending-invite addresses are visible only to owners and admins."
          />
          <fieldset className="flex flex-col gap-2">
            <legend className="text-label font-medium text-ink-secondary">Roles</legend>
            <div className="grid gap-2 sm:grid-cols-2">
              {ORG_ROLE_KEYS.map((key) => (
                <label key={key} className="flex items-start gap-2 text-body-sm">
                  <input
                    type="checkbox"
                    className="mt-1"
                    checked={roles.includes(key)}
                    onChange={() => toggle(key)}
                  />
                  <span>
                    <span className="font-medium text-ink-primary">{SYSTEM_ROLES[key].name}</span>
                    <span className="block text-caption text-ink-muted">{SYSTEM_ROLES[key].description}</span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
          <p className={muted}>
            Project restriction is not part of the invitation contract: membership is
            organization-wide, and project assignment happens after the invitation is accepted.
          </p>
          <Button type="submit" loading={props.busy} disabled={email.trim() === "" || roles.length === 0}>
            Record invitation
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

function MemberRowCard(props: {
  readonly member: MemberRow;
  readonly members: readonly MemberLike[];
  readonly actorUid: string;
  readonly actorRoleIds: readonly string[];
  readonly customRoles: readonly { readonly roleId: string; readonly name: string; readonly permissions: readonly string[] }[];
  readonly orgId: string;
  readonly orgSlug: string;
  readonly busy: string | null;
  readonly onRun: (operation: string, task: () => Promise<string>) => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [nextRoles, setNextRoles] = useState<readonly string[]>(props.member.roleIds);
  const [removeArmed, setRemoveArmed] = useState(false);
  const [transferArmed, setTransferArmed] = useState(false);
  const [typedSlug, setTypedSlug] = useState("");
  const identity = props.member.email ?? props.member.uid ?? props.member.memberId;
  const union = permissionUnion(props.member.roleIds, props.customRoles);
  const actions = memberActions({
    actorRoleIds: props.actorRoleIds,
    actorUid: props.actorUid,
    member: asMemberLike(props.member),
    members: props.members,
  });
  const demoteBlocker =
    props.member.uid === null
      ? null
      : lastOwnerBlocker(props.members, props.member.uid, nextRoles);
  const removeBlocker =
    props.member.uid === null
      ? null
      : lastOwnerBlocker(props.members, props.member.uid, "remove");

  return (
    <li>
      <Card>
        <CardHeader className="flex flex-row items-start justify-between gap-3">
          <div>
            <CardTitle className="text-body">{identity}</CardTitle>
            <CardDescription>
              {props.member.status === "invited"
                ? `Invited · expires ${props.member.invitationExpiresAtMs === null ? "unknown" : formatTimestamp(new Date(props.member.invitationExpiresAtMs).toISOString())}`
                : props.member.status}
              {props.member.uid === null ? " · no uid yet" : ` · ${props.member.uid.slice(0, 8)}…`}
            </CardDescription>
          </div>
          <Badge tone={props.member.status === "active" ? "success" : props.member.status === "invited" ? "info" : "neutral"}>
            {props.member.status}
          </Badge>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <div className="flex flex-wrap gap-1.5">
            {props.member.roleIds.map((roleId) => (
              <Badge key={roleId} tone="outline">
                {roleDisplayName(roleId)}
              </Badge>
            ))}
          </div>
          <p className={muted}>
            Effective permissions:{" "}
            {union.wildcard
              ? "every permission (owner wildcard)"
              : union.permissions.length === 0
                ? "none — an unknown or empty role set grants nothing"
                : union.permissions.join(", ")}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="secondary"
              size="sm"
              disabled={!actions[0]!.enabled}
              onClick={() => setEditing((value) => !value)}
            >
              Change roles
            </Button>
            <Button
              variant="destructive"
              size="sm"
              disabled={!actions[1]!.enabled}
              onClick={() => setRemoveArmed(true)}
            >
              Remove
            </Button>
            <Button
              variant="ghost"
              size="sm"
              disabled={!actions[2]!.enabled}
              onClick={() => setTransferArmed(true)}
            >
              Transfer ownership
            </Button>
          </div>
          {actions.some((action) => !action.enabled && action.reason !== null) ? (
            <ul className="flex flex-col gap-1 text-caption text-ink-muted">
              {actions
                .filter((action) => !action.enabled && action.reason !== null)
                .map((action) => (
                  <li key={action.id}>
                    {action.label} disabled: {action.reason}
                  </li>
                ))}
            </ul>
          ) : null}

          {editing ? (
            <div className="flex flex-col gap-2 rounded-md border border-line p-3">
              <p className="text-body-sm font-medium text-ink-secondary">New role set</p>
              <div className="grid gap-1.5 sm:grid-cols-2">
                {ORG_ROLE_KEYS.map((key) => (
                  <label key={key} className="flex items-center gap-2 text-body-sm">
                    <input
                      type="checkbox"
                      checked={nextRoles.includes(key)}
                      onChange={() =>
                        setNextRoles((current) =>
                          current.includes(key)
                            ? current.filter((entry) => entry !== key)
                            : [...current, key],
                        )
                      }
                    />
                    {SYSTEM_ROLES[key].name}
                  </label>
                ))}
              </div>
              {demoteBlocker === null ? null : (
                <p role="alert" className="text-caption text-danger">
                  {demoteBlocker} The server refuses this with a typed error; the save stays disabled
                  here for the same reason.
                </p>
              )}
              <Button
                size="sm"
                disabled={demoteBlocker !== null || nextRoles.length === 0}
                loading={props.busy === "setMemberRoles"}
                onClick={() =>
                  void props.onRun("setMemberRoles", async () => {
                    await setMemberRoles({
                      orgId: props.orgId,
                      memberUid: props.member.uid ?? props.member.memberId,
                      roleIds: nextRoles,
                    });
                    setEditing(false);
                    return `Roles updated for ${identity}.`;
                  })
                }
              >
                Save roles
              </Button>
            </div>
          ) : null}

          {removeArmed ? (
            <div className="flex flex-col gap-2 rounded-md border border-[var(--color-state-error-border)] p-3">
              <p className="text-body-sm">
                Remove {identity} from the organization? Their projects keep their assignments, but
                access through this membership ends immediately.
              </p>
              {removeBlocker === null ? null : (
                <p role="alert" className="text-caption text-danger">
                  {removeBlocker}
                </p>
              )}
              <div className="flex gap-2">
                <Button
                  variant="destructive"
                  size="sm"
                  disabled={removeBlocker !== null}
                  loading={props.busy === "removeMember"}
                  onClick={() =>
                    void props.onRun("removeMember", async () => {
                      await removeMember(props.orgId, props.member.uid ?? props.member.memberId);
                      setRemoveArmed(false);
                      return `Removed ${identity}.`;
                    })
                  }
                >
                  Yes, remove
                </Button>
                <Button variant="ghost" size="sm" onClick={() => setRemoveArmed(false)}>
                  Keep member
                </Button>
              </div>
            </div>
          ) : null}

          {transferArmed ? (
            <div className="flex flex-col gap-2 rounded-md border border-line p-3">
              <p className="text-body-sm">
                Transfer ownership to {identity}. This is a second confident step: type the
                organization slug <code>{props.orgSlug === "" ? "(loading)" : props.orgSlug}</code> to
                enable the call.
              </p>
              <Input
                label="Organization slug"
                value={typedSlug}
                onChange={(event) => setTypedSlug(event.target.value)}
                autoComplete="off"
              />
              <div className="flex gap-2">
                <Button
                  variant="destructive"
                  size="sm"
                  disabled={typedSlug !== props.orgSlug || props.orgSlug === ""}
                  loading={props.busy === "transferOwnership"}
                  onClick={() =>
                    void props.onRun("transferOwnership", async () => {
                      await transferOwnership(props.orgId, props.member.uid ?? props.member.memberId);
                      setTransferArmed(false);
                      setTypedSlug("");
                      return `Ownership transferred to ${identity}.`;
                    })
                  }
                >
                  Transfer ownership
                </Button>
                <Button variant="ghost" size="sm" onClick={() => setTransferArmed(false)}>
                  Cancel
                </Button>
              </div>
            </div>
          ) : null}
        </CardContent>
      </Card>
    </li>
  );
}

// --------------------------------------------------------------------- roles

export function OrganizationRoles() {
  const { context, error } = useOrgContext();
  const customRoles = useQuery({
    queryKey: ["org-admin", context?.orgId ?? "none", "custom-roles"],
    queryFn: () => listCustomRoles(context!.orgId),
    enabled: orgQueryEnabled(context),
  });

  if (context === null) {
    return (
      <div className={container}>
        <PageHeader title="Roles" description="System roles and custom roles." />
        {error === null ? <Skeleton className="h-40 w-full" /> : <OrgError error={error} operation="roles" />}
      </div>
    );
  }

  return (
    <div className={container}>
      <PageHeader
        title="Roles"
        description="System roles are code and read-only. Custom roles are managed by authorized callables."
      />
      <Card>
        <CardHeader>
          <CardTitle>System roles</CardTitle>
          <CardDescription>
            Defined in <code>functions/src/lib/authz.ts</code>. A privilege change is a code change and
            a deployment, not a UI toggle.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ul className="grid gap-3 md:grid-cols-2">
            {ORG_ROLE_KEYS.map((key) => {
              const role = SYSTEM_ROLES[key];
              return (
                <li key={key} className="rounded-md border border-line bg-surface-secondary p-3">
                  <p className="text-body-sm font-semibold text-ink-primary">
                    {role.name} <code className="text-caption text-ink-muted">{key}</code>
                  </p>
                  <p className="text-caption text-ink-muted">{role.description}</p>
                  <p className="mt-2 text-caption text-ink-secondary">
                    {role.permissions.includes("*")
                      ? "Every permission"
                      : role.permissions.join(", ")}
                  </p>
                </li>
              );
            })}
          </ul>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Custom roles</CardTitle>
          <CardDescription>
            Permission selections are sent as <code>permissionKeys</code>. The server validates the
            permission catalogue and refuses deletion while a membership still references a role.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <CustomRoleEditor orgId={context.orgId} roles={customRoles.data ?? []} />
        </CardContent>
      </Card>
    </div>
  );
}

function CustomRoleEditor({ orgId, roles }: { readonly orgId: string; readonly roles: readonly { roleId: string; name: string; permissions: readonly string[] }[] }) {
  const queryClient = useQueryClient();
  const [key, setKey] = useState("");
  const [name, setName] = useState("");
  const [permissions, setPermissions] = useState<readonly string[]>(["usage.read"]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["org-admin", orgId, "custom-roles"] });
  const toggle = (value: string, selected: readonly string[], set: (next: readonly string[]) => void) =>
    set(selected.includes(value) ? selected.filter((entry) => entry !== value) : [...selected, value]);

  return (
    <div className="flex flex-col gap-4">
      {roles.length === 0 ? <p className={muted}>No custom roles exist in this organization.</p> : null}
      <ul className="flex flex-col gap-2">
        {roles.map((role) => (
          <CustomRoleRow key={role.roleId} orgId={orgId} role={role} onChanged={refresh} />
        ))}
      </ul>
      <form className="flex flex-col gap-3 rounded-md border border-line p-3" onSubmit={(event) => {
        event.preventDefault();
        setBusy(true); setError(null);
        void createCustomRole({ orgId, key, name, permissionKeys: permissions })
          .then(() => { setKey(""); setName(""); return refresh(); })
          .catch((cause: unknown) => setError(toAurelithError(cause, { context: { operation: "createCustomRole" } }).definition.explanation))
          .finally(() => setBusy(false));
      }}>
        <p className="text-body-sm font-medium text-ink-secondary">Create custom role</p>
        <Input label="Role key" required value={key} onChange={(event) => setKey(event.target.value)} placeholder="custom.auditor" pattern="custom\.[a-z0-9][a-z0-9._-]*" />
        <Input label="Role name" required minLength={2} maxLength={80} value={name} onChange={(event) => setName(event.target.value)} />
        <PermissionPicker selected={permissions} onToggle={(value) => toggle(value, permissions, setPermissions)} />
        {error === null ? null : <p role="alert" className="text-caption text-danger">{error}</p>}
        <Button type="submit" size="sm" loading={busy} disabled={key.length < 8 || name.trim().length < 2 || permissions.length === 0}>Create custom role</Button>
      </form>
    </div>
  );
}

function PermissionPicker({ selected, onToggle }: { readonly selected: readonly string[]; readonly onToggle: (key: string) => void }) {
  return (
    <fieldset className="grid gap-2 sm:grid-cols-2">
      <legend className="mb-2 text-label font-medium text-ink-secondary">Permissions</legend>
      {KNOWN_PERMISSIONS.map((key) => (
        <label key={key} className="flex items-center gap-2 text-body-sm">
          <input type="checkbox" checked={selected.includes(key)} onChange={() => onToggle(key)} />
          {key}
        </label>
      ))}
    </fieldset>
  );
}

function CustomRoleRow({ orgId, role, onChanged }: {
  readonly orgId: string;
  readonly role: { roleId: string; name: string; permissions: readonly string[] };
  readonly onChanged: () => Promise<unknown>;
}) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(role.name);
  const [permissions, setPermissions] = useState<readonly string[]>(role.permissions);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = (task: () => Promise<void>) => {
    setBusy(true); setError(null);
    void task().then(onChanged).catch((cause: unknown) => setError(toAurelithError(cause).definition.explanation)).finally(() => setBusy(false));
  };
  return (
    <li className="flex flex-col gap-2 rounded-md border border-line p-3">
      <p className="text-body-sm font-medium text-ink-primary">{role.name} <code className="text-caption text-ink-muted">{role.roleId}</code></p>
      <p className="text-caption text-ink-secondary">{role.permissions.length === 0 ? "No permissions" : role.permissions.join(", ")}</p>
      <div className="flex gap-2">
        <Button size="sm" variant="secondary" onClick={() => setEditing((value) => !value)}>Edit role</Button>
        <Button size="sm" variant="destructive" loading={busy} onClick={() => run(() => deleteCustomRole(orgId, role.roleId))}>Delete role</Button>
      </div>
      {editing ? (
        <div className="flex flex-col gap-3">
          <Input label="Edit role name" value={name} minLength={2} maxLength={80} onChange={(event) => setName(event.target.value)} />
          <PermissionPicker selected={permissions} onToggle={(key) => setPermissions((current) => current.includes(key) ? current.filter((entry) => entry !== key) : [...current, key])} />
          <Button size="sm" loading={busy} disabled={name.trim().length < 2 || permissions.length === 0} onClick={() => run(async () => { await updateCustomRole({ orgId, roleId: role.roleId, name, permissionKeys: permissions }); setEditing(false); })}>Save custom role</Button>
        </div>
      ) : null}
      {error === null ? null : <p role="alert" className="text-caption text-danger">{error}</p>}
    </li>
  );
}

// --------------------------------------------------------------------- teams

export function OrganizationTeams() {
  const { context, error } = useOrgContext();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ readonly kind: "ok" | "error"; readonly text: string } | null>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [selectedMembers, setSelectedMembers] = useState<Readonly<Record<string, readonly string[]>>>({});

  const teams = useQuery({
    queryKey: ["org-admin", context?.orgId ?? "none", "teams"],
    queryFn: () => listTeams(context!.orgId),
    enabled: orgQueryEnabled(context),
  });
  const members = useQuery({
    queryKey: ["org-admin", context?.orgId ?? "none", "members-all"],
    queryFn: () => listMemberPage({ orgId: context!.orgId, pageSize: 100 }),
    enabled: orgQueryEnabled(context),
  });

  const activeMembers = (members.data?.members ?? []).filter((member) => member.status === "active");

  const run = async (operation: string, task: () => Promise<string>): Promise<void> => {
    setBusy(operation);
    setMessage(null);
    try {
      const text = await task();
      setMessage({ kind: "ok", text });
      await queryClient.invalidateQueries({ queryKey: ["org-admin", context?.orgId ?? "none", "teams"] });
    } catch (caught) {
      const normalized = toAurelithError(caught, { context: { operation } });
      setMessage({ kind: "error", text: describeMemberError(normalized, normalized.definition.explanation) });
    } finally {
      setBusy(null);
    }
  };

  if (context === null) {
    return (
      <div className={container}>
        <PageHeader title="Teams" description="Grouping for project access." />
        {error === null ? <Skeleton className="h-40 w-full" /> : <OrgError error={error} operation="teams" />}
      </div>
    );
  }
  if (!ADMIN_BACKEND_CONFIGURED) return <BackendNotice operation="createTeam" />;

  const isAdmin = context.isAdmin;

  return (
    <div className={container}>
      <PageHeader
        title="Teams"
        description="Teams group people for project access. Team membership does not grant permissions or roles."
      />
      <p className={muted}>
        Explicitly: adding someone to a team changes no membership, no role and no permission union.
        Team grants in collection shares are resolved against current membership at read time; a team
        share is visibility, not privilege.
      </p>

      {message === null ? null : (
        <div role={message.kind === "error" ? "alert" : "status"} className={message.kind === "error" ? "rounded-md border border-[var(--color-state-error-border)] p-3 text-body-sm" : "rounded-md border border-line bg-surface-secondary p-3 text-body-sm"}>
          {message.text}
        </div>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Create a team</CardTitle>
          <CardDescription>Org admins only; the callable enforces it.</CardDescription>
        </CardHeader>
        <CardContent>
          <form
            className="flex flex-col gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              void run("createTeam", async () => {
                await createTeam({
                  orgId: context.orgId,
                  name: name.trim(),
                  ...(description.trim() === "" ? {} : { description: description.trim() }),
                });
                setName("");
                setDescription("");
                return `Team "${name.trim()}" created.`;
              });
            }}
          >
            <Input label="Name" required value={name} onChange={(event) => setName(event.target.value)} minLength={2} maxLength={80} />
            <Input label="Description (optional)" value={description} onChange={(event) => setDescription(event.target.value)} maxLength={500} />
            <Button type="submit" loading={busy === "createTeam"} disabled={!isAdmin || name.trim().length < 2}>
              Create team
            </Button>
            {isAdmin ? null : <p className={muted}>Only owners and admins can create teams.</p>}
          </form>
        </CardContent>
      </Card>

      {teams.isLoading ? <Skeleton className="h-32 w-full" /> : null}
      {teams.isError ? <OrgError error={teams.error} operation="teams.list" /> : null}
      {teams.data !== undefined && teams.data.length === 0 ? (
        <EmptyState title="No teams yet" description="Create one above; team membership is independent of roles." />
      ) : null}

      <ul className="flex flex-col gap-3">
        {(teams.data ?? []).map((team) => (
          <TeamCard
            key={team.teamId}
            team={team}
            activeMembers={activeMembers}
            selected={selectedMembers[team.teamId] ?? []}
            onSelect={(uids) =>
              setSelectedMembers((current) => ({ ...current, [team.teamId]: uids }))
            }
            isAdmin={isAdmin}
            busy={busy}
            onRun={run}
            orgId={context.orgId}
          />
        ))}
      </ul>
    </div>
  );
}

function TeamCard(props: {
  readonly team: TeamRecord;
  readonly activeMembers: readonly MemberRow[];
  readonly selected: readonly string[];
  readonly onSelect: (uids: readonly string[]) => void;
  readonly isAdmin: boolean;
  readonly busy: string | null;
  readonly onRun: (operation: string, task: () => Promise<string>) => Promise<void>;
  readonly orgId: string;
}) {
  const [name, setName] = useState(props.team.name);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const identityOf = (uid: string): string =>
    props.activeMembers.find((member) => member.uid === uid)?.email ?? uid.slice(0, 8);

  return (
    <li>
      <Card>
        <CardHeader>
          <CardTitle className="text-body">{props.team.name}</CardTitle>
          <CardDescription>
            {props.team.description ?? "No description"} · {props.team.memberUids.length} member
            {props.team.memberUids.length === 1 ? "" : "s"}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <ul className="flex flex-wrap gap-1.5">
            {props.team.memberUids.length === 0 ? (
              <li className={muted}>No members.</li>
            ) : (
              props.team.memberUids.map((uid) => (
                <li key={uid} className="flex items-center gap-1 rounded-md border border-line px-2 py-1 text-caption">
                  {identityOf(uid)}
                  <button
                    type="button"
                    className="text-danger underline-offset-2 hover:underline disabled:opacity-50"
                    disabled={!props.isAdmin || props.busy !== null}
                    aria-label={`Remove ${identityOf(uid)} from ${props.team.name}`}
                    onClick={() =>
                      void props.onRun("removeTeamMembers", async () => {
                        await removeTeamMembers(props.orgId, props.team.teamId, [uid]);
                        return `Removed ${identityOf(uid)} from ${props.team.name}.`;
                      })
                    }
                  >
                    remove
                  </button>
                </li>
              ))
            )}
          </ul>

          <div className="flex flex-col gap-2 rounded-md border border-line p-3">
            <p className="text-body-sm font-medium text-ink-secondary">Add members</p>
            <select
              multiple
              size={Math.min(6, Math.max(2, props.activeMembers.length))}
              value={[...props.selected]}
              onChange={(event) =>
                props.onSelect(Array.from(event.target.selectedOptions, (option) => option.value))
              }
              className="rounded-md border border-line bg-input px-2 py-1 text-body-sm"
              aria-label={`Select members to add to ${props.team.name}`}
            >
              {props.activeMembers.map((member) => (
                <option key={member.uid ?? member.memberId} value={member.uid ?? ""} disabled={(member.uid ?? "") === ""}>
                  {member.email ?? member.uid ?? member.memberId}
                </option>
              ))}
            </select>
            <Button
              size="sm"
              variant="secondary"
              disabled={!props.isAdmin || props.selected.length === 0 || props.busy !== null}
              loading={props.busy === "addTeamMembers"}
              onClick={() =>
                void props.onRun("addTeamMembers", async () => {
                  await addTeamMembers(props.orgId, props.team.teamId, props.selected);
                  props.onSelect([]);
                  return `Added ${props.selected.length} member(s) to ${props.team.name}.`;
                })
              }
            >
              Add selected
            </Button>
          </div>

          <div className="flex flex-wrap items-end gap-2">
            <Input
              label="Rename team"
              value={name}
              onChange={(event) => setName(event.target.value)}
              containerClassName="min-w-48 flex-1"
              disabled={!props.isAdmin}
            />
            <Button
              size="sm"
              variant="secondary"
              disabled={!props.isAdmin || name.trim().length < 2 || name === props.team.name}
              loading={props.busy === "updateTeam"}
              onClick={() =>
                void props.onRun("updateTeam", async () => {
                  await updateTeam({ orgId: props.orgId, teamId: props.team.teamId, name: name.trim() });
                  return `Renamed team to ${name.trim()}.`;
                })
              }
            >
              Save name
            </Button>
            {confirmDelete ? (
              <>
                <Button
                  size="sm"
                  variant="destructive"
                  loading={props.busy === "deleteTeam"}
                  onClick={() =>
                    void props.onRun("deleteTeam", async () => {
                      await deleteTeam(props.orgId, props.team.teamId);
                      return `Deleted team ${props.team.name}.`;
                    })
                  }
                >
                  Confirm delete
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(false)}>
                  Cancel
                </Button>
              </>
            ) : (
              <Button size="sm" variant="ghost" disabled={!props.isAdmin} onClick={() => setConfirmDelete(true)}>
                Delete team
              </Button>
            )}
          </div>
          {props.isAdmin ? null : <p className={muted}>Team changes require the owner or admin role.</p>}
        </CardContent>
      </Card>
    </li>
  );
}

// ------------------------------------------------------------------ policies

export function OrganizationPolicies() {
  const { context, error } = useOrgContext();
  const org = useOrgRecord(context);
  const queryClient = useQueryClient();
  const [retention, setRetention] = useState<number | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  if (context === null) {
    return (
      <div className={container}>
        <PageHeader title="Policies" description="Retention and residency." />
        {error === null ? <Skeleton className="h-40 w-full" /> : <OrgError error={error} operation="policies" />}
      </div>
    );
  }
  if (!ADMIN_BACKEND_CONFIGURED) return <BackendNotice operation="organizations.retention" />;

  const days = retention ?? org.data?.retentionDays ?? DEFAULT_RETENTION_DAYS;
  return (
    <div className={container}>
      <PageHeader title="Policies" description="What is kept, for how long, and what is not enforced." />

      <Card>
        <CardHeader>
          <CardTitle>Retention</CardTitle>
          <CardDescription>
            Stored as <code>retentionDays</code> on the organization document; rules allow an org
            admin to write this single field.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <label htmlFor="retention-days" className="flex flex-col gap-1 text-body-sm">
            <span className="text-ink-secondary">Retention window: {days} days</span>
            <input
              id="retention-days"
              type="range"
              min={7}
              max={365}
              step={1}
              value={days}
              onChange={(event) => {
                setRetention(Number(event.target.value));
                setSaved(false);
              }}
              className="w-full"
              aria-describedby="retention-effect"
            />
          </label>
          <p id="retention-effect" className={muted}>
            {retentionEffect(days)}
          </p>
          <div className="flex items-center gap-2">
            <Button
              loading={saving}
              disabled={org.data === undefined || days === org.data.retentionDays}
              onClick={() => {
                if (context === null) return;
                setSaving(true);
                setSaveError(null);
                void updateRetentionDays(context.orgId, days)
                  .then(async () => {
                    setSaved(true);
                    await queryClient.invalidateQueries({ queryKey: ["org-admin", context.orgId, "record"] });
                  })
                  .catch((caught: unknown) => {
                    const normalized = toAurelithError(caught, { context: { operation: "retention.update" } });
                    setSaveError(normalized.definition.explanation);
                  })
                  .finally(() => setSaving(false));
              }}
            >
              Save retention
            </Button>
            {saved ? <span role="status" className="text-caption text-success">Saved.</span> : null}
          </div>
          {saveError === null ? null : <p role="alert" className="text-caption text-danger">{saveError}</p>}
        </CardContent>
      </Card>

      <PolicyEditor orgId={context.orgId} />

      <SsoSettings orgId={context.orgId} />

      <Card>
        <CardHeader>
          <CardTitle>Data residency</CardTitle>
          <CardDescription>Legacy organization setting. Inference residency is enforced by the published execution policy above.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-2">
          <p className="text-body-sm text-ink-secondary">
            Stored value: <code>{org.data?.dataResidency ?? "not set"}</code>
          </p>
          <p className={muted}>
            No routing, replication or storage placement reads this field today. It is recorded
            intent, not a guarantee; claiming otherwise would misrepresent where data lives.
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Policy document</CardTitle>
          <CardDescription>Read-only summary as stored.</CardDescription>
        </CardHeader>
        <CardContent>
          <dl className="grid gap-2 text-body-sm sm:grid-cols-2">
            <div>
              <dt className="text-caption text-ink-muted">Retention days</dt>
              <dd className="text-numeric">{org.data?.retentionDays ?? "unknown"}</dd>
            </div>
            <div>
              <dt className="text-caption text-ink-muted">SSO enforced</dt>
              <dd>{org.data?.ssoEnforced === true ? "yes" : "no"}</dd>
            </div>
            <div>
              <dt className="text-caption text-ink-muted">Data residency</dt>
              <dd>{org.data?.dataResidency ?? "not set"}</dd>
            </div>
            <div>
              <dt className="text-caption text-ink-muted">Default policy document</dt>
              <dd><code>organizations/{context.orgId}</code></dd>
            </div>
          </dl>
        </CardContent>
      </Card>
    </div>
  );
}

// --------------------------------------------------------------------- audit

export function OrganizationAudit() {
  const { context, error } = useOrgContext();
  const [actionFilter, setActionFilter] = useState("");
  const [actorFilter, setActorFilter] = useState("");
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");

  const activity = useQuery({
    queryKey: ["org-admin", context?.orgId ?? "none", "activity"],
    queryFn: () => listOrgActivity(context!.orgId, 100),
    enabled: orgQueryEnabled(context),
  });

  const rows: readonly ActivityRow[] = useMemo(() => {
    return (activity.data ?? []).filter((row) => {
      if (actionFilter !== "" && !row.action.toLowerCase().includes(actionFilter.toLowerCase())) return false;
      if (actorFilter !== "" && (row.actorUid ?? "").toLowerCase() !== actorFilter.toLowerCase()) return false;
      if (fromDate !== "" && (row.occurredAtIso === null || row.occurredAtIso < fromDate)) return false;
      if (toDate !== "" && (row.occurredAtIso === null || row.occurredAtIso > `${toDate}T23:59:59.999Z`)) return false;
      return true;
    });
  }, [activity.data, actionFilter, actorFilter, fromDate, toDate]);

  if (context === null) {
    return (
      <div className={container}>
        <PageHeader title="Audit" description="Sanitised organization activity." />
        {error === null ? <Skeleton className="h-40 w-full" /> : <OrgError error={error} operation="audit" />}
      </div>
    );
  }
  if (!ADMIN_BACKEND_CONFIGURED) return <BackendNotice operation="listOrgActivity" />;

  return (
    <div className={container}>
      <PageHeader title="Audit" description="The latest 100 sanitised activity rows." />
      <p className={muted}>
        The callable returns only <code>eventId</code>, actor, action, target type and time. Before/after
        payloads are never exposed to the client, so there is nothing to redact on this page. The
        callable accepts only a limit — the filters below run client-side over the fetched window, and
        older events are not searched.
      </p>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Input label="Action contains" value={actionFilter} onChange={(event) => setActionFilter(event.target.value)} placeholder="member.roles" />
        <Input label="Actor uid" value={actorFilter} onChange={(event) => setActorFilter(event.target.value)} placeholder="uid" />
        <Input label="From date" type="date" value={fromDate} onChange={(event) => setFromDate(event.target.value)} />
        <Input label="To date" type="date" value={toDate} onChange={(event) => setToDate(event.target.value)} />
      </div>

      {activity.isLoading ? <Skeleton className="h-48 w-full" /> : null}
      {activity.isError ? <OrgError error={activity.error} operation="listOrgActivity" /> : null}
      {activity.data !== undefined && rows.length === 0 ? (
        <EmptyState
          title="No activity in this view"
          description={activity.data.length === 0 ? "No audit events exist for this organization yet." : "The client-side filters exclude every fetched row; widen them or clear the dates."}
        />
      ) : null}

      {rows.length === 0 ? null : (
        <div className="overflow-x-auto rounded-md border border-line">
          <table className="w-full min-w-[40rem] border-collapse text-left text-body-sm">
            <caption className="sr-only">Organization audit activity</caption>
            <thead className="bg-surface-secondary text-caption text-ink-muted">
              <tr>
                <th scope="col" className="px-3 py-2 font-medium">When</th>
                <th scope="col" className="px-3 py-2 font-medium">Actor</th>
                <th scope="col" className="px-3 py-2 font-medium">Action</th>
                <th scope="col" className="px-3 py-2 font-medium">Target</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.eventId} className="border-t border-line-subtle">
                  <td className="px-3 py-2 text-ink-muted">{row.occurredAtIso === null ? "unknown" : formatTimestamp(row.occurredAtIso)}</td>
                  <td className="px-3 py-2">{row.actorUid ?? "system"}{row.actorType === "system" ? " (system)" : ""}</td>
                  <td className="px-3 py-2"><code>{row.action}</code></td>
                  <td className="px-3 py-2 text-ink-muted">{row.targetType}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

// -------------------------------------------------------------------- danger

export function OrganizationDanger() {
  const { context, error } = useOrgContext();
  const org = useOrgRecord(context);

  if (context === null) {
    return (
      <div className={container}>
        <PageHeader title="Danger zone" description="Irreversible actions." />
        {error === null ? <Skeleton className="h-40 w-full" /> : <OrgError error={error} operation="danger" />}
      </div>
    );
  }

  return (
    <div className={container}>
      <PageHeader title="Danger zone" description="Deletion and legal hold — what exists, and what does not." />

      <Card>
        <CardHeader>
          <CardTitle>Organization deletion</CardTitle>
          <CardDescription>
            {org.data?.pendingDeletion === true
              ? `Requested${org.data.deletionScheduledAtMs === null ? "" : `; grace window ends ${formatTimestamp(new Date(org.data.deletionScheduledAtMs).toISOString())}`}.`
              : "Not requested."}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <p className={muted}>
            <strong>This deployment has no organization deletion callables.</strong>{" "}
            <code>functions/src</code> exports <code>requestAccountDeletion</code> (for a user) but no{" "}
            <code>requestOrgDeletion</code> or <code>cancelOrgDeletion</code>. Organization deletion is
            currently a platform operation, so this page deliberately shows no destructive control that
            could not work. The status above is read from the organization document only.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button variant="destructive" disabled title="No requestOrgDeletion callable is deployed">
              Request deletion (unavailable)
            </Button>
            <Button variant="secondary" disabled title="No cancelOrgDeletion callable is deployed">
              Cancel deletion (unavailable)
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Legal hold</CardTitle>
          <CardDescription>Platform-admin visibility only.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-2">
          <p className={muted}>
            Legal holds live in <code>legal_holds</code> and are read by the platform administrator
            operations in <code>functions/src/privacy/legal-hold.ts</code>. No workspace-admin callable
            returns them, and Firestore rules do not expose the collection. If a hold blocks a purge, the
            platform admin sees it; workspace admins see this explanation rather than a fabricated
            &ldquo;no holds&rdquo; statement.
          </p>
          <Badge tone="outline">Not exposed to workspace admins</Badge>
        </CardContent>
      </Card>
    </div>
  );
}
