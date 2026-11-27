"use client";

import { BellGlyph, ShieldGlyph } from "@/components/glyphs";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { formatRelativeTime } from "@/lib/utils/date";
import { cn } from "@/lib/utils/cn";
import type { CloudNotificationRecord } from "@/lib/data/repositories/notifications";

export const SECURITY_NOTIFICATION_KIND = "security_alert";

const KIND_LABEL: Readonly<Record<string, string>> = {
  payment_succeeded: "Payment confirmed",
  payment_failed: "Payment failed",
  subscription_suspended: "Subscription suspended",
  approval_requested: "Approval requested",
  agent_run_failed: "Agent run failed",
  security_alert: "Security notice",
};

export interface NotificationRowProps {
  readonly item: CloudNotificationRecord;
  readonly pending: boolean;
  readonly onMarkRead: (item: CloudNotificationRecord) => void;
}

/**
 * One notification row, shared by the inbox and the activity feed so the two
 * cannot drift on read state, security styling or copy.
 */
export function NotificationRow({ item, pending, onMarkRead }: NotificationRowProps) {
  const isSecurity = item.kind === SECURITY_NOTIFICATION_KIND;
  const unread = item.readAt === null;
  return (
    <li
      className={cn(
        "rounded-md border p-3",
        isSecurity
          ? "border-[var(--color-state-warning-border)] bg-[var(--color-state-warning-surface)]"
          : "border-line bg-surface-elevated",
        unread && "shadow-xs",
      )}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="flex items-center gap-2 text-body font-medium text-ink">
            {isSecurity ? <ShieldGlyph size={14} /> : <BellGlyph size={14} />}
            {item.title}
            {unread ? (
              <Badge tone="accent" size="sm">
                unread
              </Badge>
            ) : null}
          </span>
          <span className="text-[11px] text-ink-muted">
            {KIND_LABEL[item.kind] ?? item.kind} ·{" "}
            {item.createdAt === null ? "unknown time" : formatRelativeTime(item.createdAt)}
          </span>
        </div>
        {unread ? (
          <Button size="sm" variant="ghost" loading={pending} onClick={() => onMarkRead(item)}>
            Mark read
          </Button>
        ) : (
          <span className="text-[11px] text-ink-muted">read</span>
        )}
      </div>
      <p className="mt-2 text-caption whitespace-pre-wrap text-ink-secondary">{item.body}</p>
      {isSecurity ? (
        <p className="mt-2 text-[11px] text-ink-muted">
          Security notices are always delivered in-app regardless of preferences, and this inbox has no
          dismiss action: the only way to clear one is to read it.
        </p>
      ) : null}
    </li>
  );
}
