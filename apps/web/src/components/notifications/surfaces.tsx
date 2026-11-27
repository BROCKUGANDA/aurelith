"use client";

import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { BellGlyph, CheckGlyph } from "@/components/glyphs";
import { PageHeader } from "@/components/shell/page-header";
import { WorkspaceRequired } from "@/components/shell/workspace-required";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Toggle } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/field";
import { EmptyState, ErrorState } from "@/components/ui/empty-state";
import { Skeleton } from "@/components/ui/skeleton";
import { NotificationRow } from "@/components/notifications/notification-row";
import { toAurelithError } from "@/lib/domain/errors";
import { getFirestoreDb } from "@/lib/firebase/firestore";
import { doc, getDoc } from "firebase/firestore";
import { useNotifications, useOrgContext } from "@/lib/data/hooks";
import {
  markAllNotificationsRead,
  markNotificationRead,
  saveNotificationPrefs,
  type CloudNotificationRecord,
} from "@/lib/data/repositories/notifications";
import { toast } from "@/stores/toast-store";
import { useAuthStore } from "@/stores/auth-store";

export function NotificationsInbox() {
  const { context, error } = useOrgContext();
  const notifications = useNotifications(context);
  const queryClient = useQueryClient();
  const [pendingId, setPendingId] = useState<string | null>(null);

  if (context === null) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader title="Notifications" description="In-app notifications for your account." />
        {error === null ? <WorkspaceRequired feature="Notifications" /> : <ErrorState error={error} />}
      </div>
    );
  }

  const unread = (notifications.data ?? []).filter((item) => item.readAt === null);

  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: ["org", context.orgId, "notifications"] });
  };

  const markOne = async (item: CloudNotificationRecord) => {
    setPendingId(item.id);
    try {
      await markNotificationRead(item.id);
      await refresh();
    } catch (cause) {
      const normalized = toAurelithError(cause);
      toast.error(normalized.definition.title, normalized.definition.recovery);
    } finally {
      setPendingId(null);
    }
  };

  const markAll = async () => {
    try {
      await markAllNotificationsRead(unread.map((item) => item.id));
      await refresh();
    } catch (cause) {
      const normalized = toAurelithError(cause);
      toast.error(normalized.definition.title, normalized.definition.recovery);
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Notifications"
        description={`${context.orgName} · in-app is the only guaranteed channel; email is best-effort and recorded per message.`}
        actions={
          <Button
            size="sm"
            variant="secondary"
            disabled={unread.length === 0}
            onClick={() => void markAll()}
            leadingIcon={<CheckGlyph size={16} />}
          >
            Mark all read ({unread.length})
          </Button>
        }
      />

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
          description="Billing, agent and security events appear here. Nothing is generated client-side."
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
    </div>
  );
}

type PrefCategory = "billing" | "agents" | "security" | "product" | "default";
const PREF_CATEGORIES: readonly PrefCategory[] = ["billing", "agents", "security", "product", "default"];

interface StoredPrefEntry {
  readonly inApp?: boolean;
  readonly email?: boolean;
  readonly push?: boolean;
  readonly digest?: boolean;
  readonly quietHours?: { readonly startHour: number; readonly endHour: number };
}

interface PrefsDoc {
  readonly notificationPrefs?: Record<string, StoredPrefEntry> | undefined;
  readonly notifications?: { readonly email?: boolean; readonly push?: boolean } | undefined;
}

interface EditablePrefs {
  readonly inApp: boolean;
  readonly email: boolean;
  readonly push: boolean;
  readonly digest: boolean;
  readonly quietStart: string;
  readonly quietEnd: string;
  readonly quietEnabled: boolean;
}

const DEFAULT_PREFS: EditablePrefs = {
  inApp: true,
  email: false,
  push: false,
  digest: false,
  quietStart: "22:00",
  quietEnd: "07:00",
  quietEnabled: false,
};

function hourString(hour: number): string {
  return `${String(Math.max(0, Math.min(23, hour))).padStart(2, "0")}:00`;
}

function toEditable(entry: StoredPrefEntry | undefined, category: PrefCategory): EditablePrefs {
  const base = entry === undefined ? DEFAULT_PREFS : {
    ...DEFAULT_PREFS,
    inApp: entry.inApp ?? true,
    email: entry.email ?? false,
    push: entry.push ?? false,
    digest: entry.digest ?? false,
    quietEnabled: entry.quietHours !== undefined,
    quietStart: entry.quietHours === undefined ? DEFAULT_PREFS.quietStart : hourString(entry.quietHours.startHour),
    quietEnd: entry.quietHours === undefined ? DEFAULT_PREFS.quietEnd : hourString(entry.quietHours.endHour),
  };
  // Security in-app is forced by the server; the UI shows it as locked, not off.
  return category === "security" ? { ...base, inApp: true } : base;
}

function PrefChannelToggle({
  label,
  description,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  description: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <Toggle
      checked={checked}
      disabled={disabled ?? false}
      onCheckedChange={onChange}
      label={label}
      description={description}
    />
  );
}

function PrefsEditor({
  uid,
  stored,
}: {
  uid: string;
  stored: Record<string, StoredPrefEntry>;
}) {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<Record<PrefCategory, EditablePrefs>>(() => {
    const initial = {} as Record<PrefCategory, EditablePrefs>;
    for (const category of PREF_CATEGORIES) initial[category] = toEditable(stored[category], category);
    return initial;
  });
  const [savingCategory, setSavingCategory] = useState<PrefCategory | null>(null);
  const [securityForced, setSecurityForced] = useState(false);

  const patch = (category: PrefCategory, patchValue: Partial<EditablePrefs>) => {
    setDraft((current) => ({ ...current, [category]: { ...current[category], ...patchValue } }));
  };

  const save = async (category: PrefCategory) => {
    const entry = draft[category];
    setSavingCategory(category);
    setSecurityForced(false);
    try {
      const response = await saveNotificationPrefs({
        [category]: {
          inApp: entry.inApp,
          email: entry.email,
          push: entry.push,
          digest: entry.digest,
          ...(entry.quietEnabled ? { quietHours: { start: entry.quietStart, end: entry.quietEnd } } : {}),
        },
      });
      if (response.securityForced === true) {
        setSecurityForced(true);
        patch(category, { inApp: true });
      }
      await queryClient.invalidateQueries({ queryKey: ["user", uid, "notificationPrefs"] });
      toast.success("Preferences saved", `${category} delivery settings updated server-side.`);
    } catch (cause) {
      const normalized = toAurelithError(cause);
      toast.error(normalized.definition.title, normalized.definition.recovery);
    } finally {
      setSavingCategory(null);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      {securityForced ? (
        <p className="rounded-sm border border-[var(--color-state-warning-border)] bg-[var(--color-state-warning-surface)] p-2.5 text-caption text-ink">
          Security in-app delivery was forced back on by the server (<code className="font-mono">securityForced</code>).
          A security alert that can be silenced is not an alert; the switch reflects the stored value, not your click.
        </p>
      ) : null}

      {PREF_CATEGORIES.map((category) => {
        const entry = draft[category];
        const locked = category === "security";
        return (
          <Card key={category}>
            <CardHeader>
              <CardTitle as="h2" className="capitalize">
                {category}
              </CardTitle>
              <CardDescription>
                {locked
                  ? "Security alerts are always delivered in-app; email and push follow the channels below."
                  : "In-app is on by default; email and push are off by default. Quiet hours apply to email and push only, in UTC."}
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              <PrefChannelToggle
                label="In-app"
                description={locked ? "Locked on by the server (security_always_in_app)." : "Always delivered while the session is active."}
                checked={locked ? true : entry.inApp}
                disabled={locked}
                onChange={(next) => patch(category, { inApp: next })}
              />
              <PrefChannelToggle
                label="Email"
                description="Best-effort SMTP; delivery problems are recorded on each notification."
                checked={entry.email}
                onChange={(next) => patch(category, { email: next })}
              />
              <PrefChannelToggle
                label="Push"
                description="No push transport exists yet: the preference is stored and evaluated, nothing is delivered."
                checked={entry.push}
                onChange={(next) => patch(category, { push: next })}
              />
              <PrefChannelToggle
                label="Digest"
                description="Stored as a preference; no digest job batches or sends one yet."
                checked={entry.digest}
                onChange={(next) => patch(category, { digest: next })}
              />
              <PrefChannelToggle
                label="Quiet hours"
                description="Suppresses email and push inside the window (UTC). In-app is never suppressed."
                checked={entry.quietEnabled}
                onChange={(next) => patch(category, { quietEnabled: next })}
              />
              {!entry.quietEnabled ? null : (
                <div className="grid gap-2 sm:grid-cols-2">
                  <Input
                    label="Quiet start (UTC)"
                    type="time"
                    value={entry.quietStart}
                    onChange={(event) => patch(category, { quietStart: event.currentTarget.value })}
                  />
                  <Input
                    label="Quiet end (UTC)"
                    type="time"
                    value={entry.quietEnd}
                    onChange={(event) => patch(category, { quietEnd: event.currentTarget.value })}
                  />
                </div>
              )}
              <div>
                <Button
                  size="sm"
                  loading={savingCategory === category}
                  onClick={() => void save(category)}
                  disabled={entry.quietEnabled && (!/^\d{2}:\d{2}$/.test(entry.quietStart) || !/^\d{2}:\d{2}$/.test(entry.quietEnd))}
                >
                  Save {category}
                </Button>
              </div>
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}

export function NotificationPreferences() {
  const { context, error } = useOrgContext();
  const uid = useAuthStore((state) => state.user?.uid ?? "");

  const prefs = useQuery({
    queryKey: ["user", uid, "notificationPrefs"],
    enabled: uid.length > 0,
    queryFn: async (): Promise<PrefsDoc> => {
      const snapshot = await getDoc(doc(getFirestoreDb(), "users", uid));
      if (!snapshot.exists()) return {};
      const data = snapshot.data();
      const rawPrefs = data["notificationPrefs"];
      const legacy = data["notifications"];
      return {
        notificationPrefs:
          typeof rawPrefs === "object" && rawPrefs !== null
            ? (rawPrefs as Record<string, StoredPrefEntry>)
            : undefined,
        notifications:
          typeof legacy === "object" && legacy !== null
            ? (legacy as { email?: boolean; push?: boolean })
            : undefined,
      };
    },
  });

  if (context === null) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader title="Notification preferences" description="Per-category delivery settings." />
        {error === null ? <WorkspaceRequired feature="Notification preferences" /> : <ErrorState error={error} />}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Notification preferences"
        description="Per-category channels are written through setUserPreferences, which deep-merges and forces security in-app on."
      />
      {prefs.isLoading ? (
        <Skeleton className="h-40" />
      ) : prefs.error !== null ? (
        <ErrorState error={toAurelithError(prefs.error)} />
      ) : (
        <>
          <PrefsEditor uid={uid} stored={prefs.data?.notificationPrefs ?? {}} />
          <p className="text-[11px] text-ink-muted">
            Stored preferences are readable and writable by your own account (rules allow the
            <code className="mx-1 font-mono">notificationPrefs</code> field with shape validation). Security in-app
            cannot be disabled; the server returns <code className="font-mono">securityForced: true</code> when a client
            attempts it.
          </p>
        </>
      )}
    </div>
  );
}

/** Bell + unread count for the topbar. Returns null when there is no workspace. */
export function NotificationBell() {
  const { context } = useOrgContext();
  const notifications = useNotifications(context);
  const unread = (notifications.data ?? []).filter((item) => item.readAt === null).length;
  if (context === null) return null;

  return (
    <a
      href="/app/notifications"
      className="relative inline-flex size-9 items-center justify-center rounded-md text-ink-muted transition-colors duration-fast hover:bg-surface-secondary hover:text-ink"
      aria-label={unread === 0 ? "Notifications" : `Notifications, ${unread} unread`}
    >
      <BellGlyph size={18} />
      {unread === 0 ? null : (
        <span className="absolute -top-0.5 -right-0.5 flex min-w-4 items-center justify-center rounded-full bg-accent px-1 font-mono text-[10px] leading-4 text-accent-fg">
          {unread > 9 ? "9+" : unread}
        </span>
      )}
    </a>
  );
}
