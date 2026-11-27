"use client";

import { useEffect, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { CircleAlert, Info, TriangleAlert } from "lucide-react";
import { CheckGlyph, CloseGlyph } from "@/components/glyphs";
import { cn } from "@/lib/utils/cn";
import { useMounted } from "@/lib/hooks/use-mounted";
import { useToastStore, type ToastRecord, type ToastVariant } from "@/stores/toast-store";
import type { Notification } from "@/lib/domain/schemas";
import { formatRelativeTime } from "@/lib/utils/date";
import { IconButton } from "./icon-button";

const VARIANT_ICONS: Readonly<Record<ToastVariant, ReactNode>> = {
  info: <Info aria-hidden="true" className="size-4 text-[var(--color-state-information)]" />,
  success: <CheckGlyph size={16} className="text-[var(--color-state-success)]" />,
  warning: <TriangleAlert aria-hidden="true" className="size-4 text-[var(--color-state-warning)]" />,
  error: <CircleAlert aria-hidden="true" className="size-4 text-[var(--color-state-error)]" />,
};

const VARIANT_BORDER: Readonly<Record<ToastVariant, string>> = {
  info: "border-[var(--color-state-information-border)]",
  success: "border-[var(--color-state-success-border)]",
  warning: "border-[var(--color-state-warning-border)]",
  error: "border-[var(--color-state-error-border)]",
};

function ToastItem({ toast }: { toast: ToastRecord }) {
  const dismiss = useToastStore((state) => state.dismiss);

  useEffect(() => {
    if (toast.durationMs <= 0) return;
    const timer = setTimeout(() => dismiss(toast.id), toast.durationMs);
    return () => clearTimeout(timer);
  }, [dismiss, toast.durationMs, toast.id]);

  return (
    <div
      className={cn(
        "pointer-events-auto flex w-full items-start gap-3 rounded-md border bg-surface-elevated p-3 shadow-lg",
        VARIANT_BORDER[toast.variant],
      )}
    >
      <span className="mt-0.5 shrink-0">{VARIANT_ICONS[toast.variant]}</span>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <p className="text-body font-medium text-ink">{toast.title}</p>
        {toast.description === undefined ? null : (
          <p className="text-caption text-ink-muted">{toast.description}</p>
        )}
        {toast.action === undefined ? null : (
          <div className="pt-1">
            {toast.action.href === undefined ? (
              <button
                type="button"
                onClick={() => {
                  toast.action?.onClick?.();
                  dismiss(toast.id);
                }}
                className="text-caption font-medium text-accent-ink underline-offset-4 hover:underline"
              >
                {toast.action.label}
              </button>
            ) : (
              <a
                href={toast.action.href}
                className="text-caption font-medium text-accent-ink underline-offset-4 hover:underline"
              >
                {toast.action.label}
              </a>
            )}
          </div>
        )}
      </div>
      <IconButton
        label="Dismiss notification"
        size="sm"
        icon={<CloseGlyph size={16} />}
        onClick={() => dismiss(toast.id)}
      />
    </div>
  );
}

/**
 * Two live regions, because urgency differs: failures are announced
 * assertively (role="alert" semantics) while informational and success toasts
 * stay polite so they never interrupt a screen-reader user mid-sentence.
 */
function ToastViewport() {
  const toasts = useToastStore((state) => state.toasts);
  const mounted = useMounted();

  if (!mounted) return null;

  const assertive = toasts.filter((toast) => toast.variant === "error");
  const polite = toasts.filter((toast) => toast.variant !== "error");

  return createPortal(
    <div className="pointer-events-none fixed inset-x-3 bottom-3 z-[var(--z-toast)] flex flex-col items-end gap-2 sm:inset-x-auto sm:right-4 sm:bottom-4 sm:w-96">
      <div
        aria-live="assertive"
        aria-atomic="false"
        role="alert"
        className="pointer-events-none flex w-full flex-col items-end gap-2"
      >
        {assertive.map((toast) => (
          <ToastItem key={toast.id} toast={toast} />
        ))}
      </div>
      <div
        aria-live="polite"
        aria-atomic="false"
        role="status"
        className="pointer-events-none flex w-full flex-col items-end gap-2"
      >
        {polite.map((toast) => (
          <ToastItem key={toast.id} toast={toast} />
        ))}
      </div>
    </div>,
    document.body,
  );
}

export function ToastProvider({ children }: { children: ReactNode }) {
  return (
    <>
      {children}
      <ToastViewport />
    </>
  );
}

export interface NotificationItemProps {
  notification: Notification;
  onMarkRead?: (id: string) => void;
  className?: string;
}

/** Persistent notification row (distinct from transient toasts). */
export function NotificationItem({ notification, onMarkRead, className }: NotificationItemProps) {
  const kindToVariant: Record<Notification["kind"], ToastVariant> = {
    info: "info",
    success: "success",
    warning: "warning",
    error: "error",
    security: "warning",
    billing: "info",
    agent: "info",
  };

  return (
    <div
      className={cn(
        "flex items-start gap-3 rounded-md border border-line bg-surface-elevated p-3",
        notification.read ? "opacity-70" : "",
        className,
      )}
    >
      <span className="mt-0.5 shrink-0">{VARIANT_ICONS[kindToVariant[notification.kind]]}</span>
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <p className="text-body font-medium text-ink">{notification.title}</p>
        <p className="text-caption text-ink-muted">{notification.body}</p>
        <p className="text-[11px] text-ink-muted">{formatRelativeTime(notification.createdAt)}</p>
      </div>
      {notification.read || onMarkRead === undefined ? null : (
        <button
          type="button"
          onClick={() => onMarkRead(notification.id)}
          className="shrink-0 text-caption text-accent-ink underline-offset-4 hover:underline"
        >
          Mark read
        </button>
      )}
    </div>
  );
}
