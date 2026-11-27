"use client";

import { useState } from "react";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { BellGlyph, MonitoringGlyph, ShieldGlyph } from "@/components/glyphs";
import { NotificationRow } from "@/components/notifications/notification-row";
import { PageHeader } from "@/components/shell/page-header";
import { WorkspaceRequired } from "@/components/shell/workspace-required";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState, ErrorState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { toAurelithError, type AurelithError } from "@/lib/domain/errors";
import { useNotifications, useOrgContext } from "@/lib/data/hooks";
import { queryKeys } from "@/lib/data/query-keys";
import { listOrgActivity, type ActivityRow } from "@/lib/data/organization-repo";
import { markNotificationRead, type CloudNotificationRecord } from "@/lib/data/repositories/notifications";
import { formatRelativeTime } from "@/lib/utils/date";
import { toast } from "@/stores/toast-store";
import { useAuthStore } from "@/stores/auth-store";

/**
 * Activity = the personal notification feed plus, for org admins, recent audit
 * rows from `listOrgActivity`. Both feeds are server data; nothing is seeded or
 * synthesised when empty.
 */
export function ActivitySurface() {
  const { context, error } = useOrgContext();
  const notifications = useNotifications(context);
  const uid = useAuthStore((state) => state.user?.uid ?? "");
  const queryClient = useQueryClient();
  const [pendingId, setPendingId] = useState<string | null>(null);

  const orgActivity = useQuery<readonly ActivityRow[], AurelithError>({
    queryKey: context === null ? ["org", "none", "activity"] : queryKeys.activity(context.orgId),
    enabled: context !== null && context.isAdmin,
    retry: false,
    queryFn: async () => {
      if (context === null) throw new Error("org context missing");
      return listOrgActivity(context.orgId, 50);
    },
  });

  if (context === null) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader
          title="Activity"
          description="Your notifications and organization audit activity."
        />
        {error === null ? <WorkspaceRequired feature="Activity" /> : <ErrorState error={error} />}
      </div>
    );
  }

  const unread = (notifications.data ?? []).filter((item) => item.readAt === null);

  const markOne = async (item: CloudNotificationRecord) => {
    setPendingId(item.id);
    try {
      await markNotificationRead(item.id);
      await queryClient.invalidateQueries({ queryKey: queryKeys.notifications(context.orgId, uid) });
    } catch (cause) {
      const normalized = toAurelithError(cause);
      toast.error(normalized.definition.title, normalized.definition.recovery);
    } finally {
      setPendingId(null);
    }
  };

  return (
    <div className="flex flex-col gap-8">
      <PageHeader
        title="Activity"
        description={`${context.orgName} · your notifications, plus organization audit activity for admins. Both feeds are server records; an empty feed means no events, not a placeholder.`}
        actions={
          <Badge tone={unread.length === 0 ? "outline" : "accent"} size="sm">
            {unread.length} unread
          </Badge>
        }
      />

      <section aria-labelledby="personal-activity" className="flex flex-col gap-3">
        <div className="flex flex-col gap-1">
          <h2 id="personal-activity" className="text-section text-ink">
            Your notifications
          </h2>
          <p className="max-w-2xl text-body text-ink-muted">
            Billing, agent, approval and security events addressed to your account. Security notices
            cannot be dismissed without reading them.
          </p>
        </div>

        {notifications.isLoading ? (
          <div className="flex flex-col gap-2">
            <Skeleton className="h-16" />
            <Skeleton className="h-16" />
          </div>
        ) : notifications.error !== null ? (
          <ErrorState error={notifications.error} />
        ) : (notifications.data ?? []).length === 0 ? (
          <EmptyState
            icon={<BellGlyph size={20} />}
            title="No notifications"
            description="Nothing has been addressed to your account in this workspace yet."
          />
        ) : (
          <ul className="flex flex-col gap-2">
            {(notifications.data ?? []).map((item) => (
              <NotificationRow
                key={item.id}
                item={item}
                pending={pendingId === item.id}
                onMarkRead={(entry) => void markOne(entry)}
              />
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="org-activity" className="flex flex-col gap-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex flex-col gap-1">
            <h2 id="org-activity" className="text-section text-ink">
              Organization activity
            </h2>
            <p className="max-w-2xl text-body text-ink-muted">
              Recent audit events for {context.orgName}. Rows carry the actor, action, target type and
              time — never before/after snapshots or document content.
            </p>
          </div>
          {context.isAdmin ? (
            <Link
              href="/app/organization/audit"
              className="text-caption text-accent-ink underline underline-offset-4"
            >
              Open audit filters and pagination
            </Link>
          ) : null}
        </div>

        {!context.isAdmin ? (
          <Card>
            <CardHeader>
              <span className="mb-1 flex size-9 items-center justify-center rounded-md border border-line bg-surface-secondary text-ink-muted">
                <ShieldGlyph size={18} />
              </span>
              <CardTitle>Organization activity is admin-only</CardTitle>
              <CardDescription>
                <code className="font-mono">listOrgActivity</code> requires an org owner or admin role
                and the organization.audit entitlement. Your roles in this workspace:{" "}
                {context.roleIds.join(", ") || "none"}.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <p className="text-caption text-ink-muted">
                Ask an owner to grant the audit role, or read your personal feed above — it is the
                same data you are allowed to see.
              </p>
            </CardContent>
          </Card>
        ) : orgActivity.isLoading ? (
          <div className="flex flex-col gap-2">
            <Skeleton className="h-12" />
            <Skeleton className="h-12" />
            <Skeleton className="h-12" />
          </div>
        ) : orgActivity.error !== null ? (
          orgActivity.error.code === "ENTITLEMENT_DENIED" ? (
            <Card>
              <CardHeader>
                <CardTitle>Audit history is not in this plan</CardTitle>
                <CardDescription>
                  The workspace is missing the organization.audit entitlement, so the audit feed is
                  refused by the server rather than rendered empty.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <Link href="/pricing" className="text-caption text-accent-ink underline underline-offset-4">
                  Compare plans
                </Link>
              </CardContent>
            </Card>
          ) : (
            <ErrorState error={orgActivity.error} />
          )
        ) : (orgActivity.data ?? []).length === 0 ? (
          <EmptyState
            icon={<MonitoringGlyph size={20} />}
            title="No audit events yet"
            description="Audit rows appear when a member changes something in this workspace. Nothing is backfilled or simulated."
          />
        ) : (
          <ul className="flex flex-col gap-2">
            {(orgActivity.data ?? []).map((row) => (
              <li
                key={row.eventId}
                className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-line bg-surface-elevated p-3"
              >
                <div className="flex min-w-0 flex-col gap-0.5">
                  <span className="font-mono text-caption text-ink">{row.action}</span>
                  <span className="text-[11px] text-ink-muted">
                    {row.actorType === "user" ? "member" : row.actorType}
                    {row.actorUid === null ? "" : ` · ${row.actorUid.slice(0, 12)}`} ·{" "}
                    {row.targetType || "unknown target"}
                  </span>
                </div>
                <span className="text-[11px] text-ink-muted">
                  {row.occurredAtIso === null ? "unknown time" : formatRelativeTime(row.occurredAtIso)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
