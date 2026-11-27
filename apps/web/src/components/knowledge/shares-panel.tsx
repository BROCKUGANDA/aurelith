"use client";

/**
 * Collection sharing.
 *
 * Storage shape and read enforcement are documented in docs/DATABASE.md §3.11:
 * direct user grants are rule-enforced (`shares.user_<uid>`), team grants are
 * resolved at read time and served by callables (`search`/`list`), because rules
 * cannot iterate team membership. This panel writes through `shareCollection`
 * and `revokeShare` only — clients can never write `shares`.
 */

import { useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  ErrorState,
  Skeleton,
} from "@/components/ui";
import { toAurelithError } from "@/lib/domain/errors";
import { useOrgContext } from "@/lib/data/hooks";
import { queryKeys } from "@/lib/data/query-keys";
import {
  ADMIN_BACKEND_CONFIGURED,
  listMemberPage,
  listTeams,
  readCollectionShares,
  revokeShare,
  shareCollection,
  type ShareAccess,
} from "@/lib/data/organization-repo";

const muted = "text-body-sm text-ink-muted";

export function CollectionSharesPanel({ collectionId }: { readonly collectionId: string }) {
  const { context, error } = useOrgContext();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [targetKind, setTargetKind] = useState<"user" | "team">("user");
  const [targetId, setTargetId] = useState("");
  const [access, setAccess] = useState<ShareAccess>("view");

  const enabled = context !== null && ADMIN_BACKEND_CONFIGURED;
  const shares = useQuery({
    queryKey: queryKeys.shares(context?.orgId ?? "none", collectionId),
    queryFn: () => readCollectionShares(collectionId),
    enabled,
    staleTime: 10_000,
  });
  const members = useQuery({
    queryKey: ["org-admin", context?.orgId ?? "none", "members-all"],
    queryFn: () => listMemberPage({ orgId: context!.orgId, pageSize: 100 }),
    enabled,
  });
  const teams = useQuery({
    queryKey: ["org-admin", context?.orgId ?? "none", "teams"],
    queryFn: () => listTeams(context!.orgId),
    enabled,
  });

  if (context === null) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Sharing</CardTitle>
          <CardDescription>Direct and team grants for this collection.</CardDescription>
        </CardHeader>
        <CardContent>
          {error === null ? <Skeleton className="h-20 w-full" /> : <ErrorState error={error} />}
        </CardContent>
      </Card>
    );
  }
  if (!ADMIN_BACKEND_CONFIGURED) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Sharing needs a backend</CardTitle>
          <CardDescription>
            No Firebase project is configured, so `shareCollection` and `revokeShare` cannot run.
            Shares are not emulated locally.
          </CardDescription>
        </CardHeader>
      </Card>
    );
  }

  const isAdmin = context.isAdmin;
  const direct = (shares.data?.shares ?? []).filter((entry) => entry.kind === "user");
  const teamShares = (shares.data?.shares ?? []).filter((entry) => entry.kind === "team");
  const identityOfUser = (uid: string): string =>
    (members.data?.members ?? []).find((member) => member.uid === uid)?.email ?? uid;
  const nameOfTeam = (teamId: string): string =>
    (teams.data ?? []).find((team) => team.teamId === teamId)?.name ?? teamId;

  const run = async (task: () => Promise<string>): Promise<void> => {
    setBusy(true);
    setMessage(null);
    try {
      const text = await task();
      setMessage(text);
      await queryClient.invalidateQueries({ queryKey: queryKeys.shares(context.orgId, collectionId) });
    } catch (caught) {
      const normalized = toAurelithError(caught, { context: { operation: "shareCollection" } });
      setMessage(`${normalized.definition.explanation} ${normalized.recovery}`.trim());
    } finally {
      setBusy(false);
    }
  };

  const shareList = (rows: readonly { key: string; targetId: string; access: ShareAccess }[], kind: "user" | "team"): ReactNode => {
    if (shares.isLoading) return <Skeleton className="h-16 w-full" />;
    if (rows.length === 0) {
      return <p className={muted}>No {kind === "user" ? "direct user" : "team"} grants.</p>;
    }
    return (
      <ul className="flex flex-col gap-2">
        {rows.map((row) => (
          <li key={row.key} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-line p-2 text-body-sm">
            <span>{kind === "user" ? identityOfUser(row.targetId) : nameOfTeam(row.targetId)}</span>
            <span className="flex items-center gap-2">
              <Badge tone={row.access === "edit" ? "warning" : "outline"}>{row.access}</Badge>
              <Button
                size="sm"
                variant="ghost"
                disabled={!isAdmin}
                loading={busy}
                onClick={() =>
                  void run(async () => {
                    await revokeShare({ collectionId, target: { kind, id: row.targetId } });
                    return `Revoked the ${kind} grant for ${kind === "user" ? identityOfUser(row.targetId) : nameOfTeam(row.targetId)}.`;
                  })
                }
              >
                Revoke
              </Button>
            </span>
          </li>
        ))}
      </ul>
    );
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Sharing</CardTitle>
        <CardDescription>
          Direct user grants are enforced by Firestore rules on the collection document. Team grants
          cannot be expressed in rules, so team-granted reads go through the callables (search/list)
          and are resolved against current team membership at read time.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {shares.isError ? <ErrorState error={toAurelithError(shares.error, { context: { operation: "shares" } })} /> : null}

        <section className="flex flex-col gap-2" aria-labelledby="direct-shares-heading">
          <h3 id="direct-shares-heading" className="text-body-sm font-semibold text-ink-secondary">
            Direct user shares
          </h3>
          {shareList(direct, "user")}
        </section>

        <section className="flex flex-col gap-2" aria-labelledby="team-shares-heading">
          <h3 id="team-shares-heading" className="text-body-sm font-semibold text-ink-secondary">
            Team shares
          </h3>
          {shareList(teamShares, "team")}
        </section>

        <div className="flex flex-col gap-2 rounded-md border border-line p-3">
          <p className="text-body-sm font-medium text-ink-secondary">Add a grant</p>
          <div className="flex flex-wrap items-end gap-2">
            <label className="flex flex-col gap-1 text-body-sm">
              <span className="text-ink-muted">Target type</span>
              <select
                value={targetKind}
                onChange={(event) => {
                  setTargetKind(event.target.value === "team" ? "team" : "user");
                  setTargetId("");
                }}
                className="h-9 rounded-md border border-line bg-input px-2 text-body-sm"
              >
                <option value="user">User</option>
                <option value="team">Team</option>
              </select>
            </label>
            <label className="flex min-w-48 flex-col gap-1 text-body-sm">
              <span className="text-ink-muted">{targetKind === "user" ? "Member" : "Team"}</span>
              <select
                value={targetId}
                onChange={(event) => setTargetId(event.target.value)}
                className="h-9 rounded-md border border-line bg-input px-2 text-body-sm"
              >
                <option value="">Select…</option>
                {targetKind === "user"
                  ? (members.data?.members ?? [])
                      .filter((member) => member.status === "active" && member.uid !== null)
                      .map((member) => (
                        <option key={member.uid ?? member.memberId} value={member.uid ?? ""}>
                          {member.email ?? member.uid}
                        </option>
                      ))
                  : (teams.data ?? []).map((team) => (
                      <option key={team.teamId} value={team.teamId}>
                        {team.name}
                      </option>
                    ))}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-body-sm">
              <span className="text-ink-muted">Access</span>
              <select
                value={access}
                onChange={(event) => setAccess(event.target.value === "edit" ? "edit" : "view")}
                className="h-9 rounded-md border border-line bg-input px-2 text-body-sm"
              >
                <option value="view">view</option>
                <option value="edit">edit</option>
              </select>
            </label>
            <Button
              size="sm"
              disabled={!isAdmin || targetId === "" || busy}
              loading={busy}
              onClick={() =>
                void run(async () => {
                  await shareCollection({
                    collectionId,
                    target: { kind: targetKind, id: targetId },
                    access,
                  });
                  return `Granted ${access} to ${targetKind === "user" ? identityOfUser(targetId) : nameOfTeam(targetId)}.`;
                })
              }
            >
              Grant
            </Button>
          </div>
          <p className={muted}>
            Only owners and admins may grant or revoke. Cross-organization targets are refused by the
            server; nothing is silently dropped.
          </p>
        </div>

        {message === null ? null : (
          <p role="status" className="rounded-md border border-line bg-surface-secondary p-2 text-body-sm">
            {message}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
