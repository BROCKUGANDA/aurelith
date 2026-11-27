"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { signOut } from "firebase/auth";
import {
  LockGlyph,
  MenuGlyph,
  PermissionGlyph,
  SearchGlyph,
} from "@/components/glyphs";
import { IconButton } from "@/components/ui/icon-button";
import { Menu } from "@/components/ui/menu";
import { Badge } from "@/components/ui/badge";
import { Kbd } from "@/components/ui/breadcrumbs";
import { getFirebaseAuth } from "@/lib/firebase/client";
import { isFirebaseConfigured } from "@/lib/firebase/config";
import type { AvailabilitySnapshot } from "@/lib/inference/hybrid-client";
import { useMounted } from "@/lib/hooks/use-mounted";
import { useAuthStore } from "@/stores/auth-store";
import { toast } from "@/stores/toast-store";
import { cn } from "@/lib/utils/cn";
import { NotificationBell } from "@/components/notifications/surfaces";
import { ExecutionModeMenu } from "./execution-mode-menu";
import { ThemeSwitcher } from "./theme-switcher";
import { WorkspaceSwitcher } from "./workspace-switcher";

export interface TopbarProps {
  onOpenMobileNav: () => void;
  onOpenSearch: () => void;
  availability: AvailabilitySnapshot | null;
}

function AccountMenu() {
  const router = useRouter();
  const mounted = useMounted();
  const status = useAuthStore((state) => state.status);
  const user = useAuthStore((state) => state.user);

  if (!mounted) {
    return (
      <div
        aria-hidden="true"
        className="size-9 rounded-full border border-line bg-surface-secondary"
      />
    );
  }

  if (status === "signed-in" && user !== null) {
    const initials = (user.displayName ?? user.email ?? "U")
      .split(/\s+/)
      .map((part) => part[0] ?? "")
      .join("")
      .slice(0, 2)
      .toUpperCase();

    return (
      <Menu
        ariaLabel="Account"
        triggerLabel="Account menu"
        align="end"
        className="w-auto"
        showChevron={false}
        trigger={
          <span className="flex size-8 items-center justify-center rounded-full border border-line bg-surface-elevated font-mono text-[11px] text-ink">
            {initials}
          </span>
        }
        items={[
          {
            id: "email",
            label: user.email ?? user.uid,
            description: user.emailVerified ? "Email verified" : "Email not verified",
            icon: <PermissionGlyph size={16} />,
            onSelect: () => undefined,
          },
          {
            id: "sign-out",
            label: "Sign out",
            description: "Ends the Firebase session on this device",
            icon: <LockGlyph size={16} />,
            onSelect: () => {
              void signOut(getFirebaseAuth())
                .then(() => toast.success("Signed out"))
                .catch(() => toast.error("Sign-out failed", "The session may already be invalid."));
            },
          },
        ]}
      />
    );
  }

  if (status === "unconfigured") {
    return (
      <Badge tone="outline" size="sm" className="hidden sm:inline-flex">
        Local mode
      </Badge>
    );
  }

  return (
    <Menu
      ariaLabel="Account"
      triggerLabel="Account menu"
      align="end"
      className="w-auto"
      showChevron={false}
      trigger={
        <span className="flex size-8 items-center justify-center rounded-full border border-line bg-surface-elevated">
          <PermissionGlyph size={16} className="text-ink-muted" />
        </span>
      }
      items={[
        {
          id: "sign-in",
          label: "Sign in",
          description: isFirebaseConfigured
            ? "Email and password, or Google"
            : "Firebase is not configured for this build",
          icon: <PermissionGlyph size={16} />,
          disabled: !isFirebaseConfigured,
          onSelect: () => router.push("/auth/sign-in"),
        },
      ]}
    />
  );
}

export function Topbar({ onOpenMobileNav, onOpenSearch, availability }: TopbarProps) {
  return (
    <header className="sticky top-0 z-[var(--z-sticky)] flex h-[var(--topbar-height)] shrink-0 items-center gap-2 border-b border-line-subtle bg-surface/85 px-3 backdrop-blur-md sm:px-4">
      <IconButton
        label="Open navigation"
        icon={<MenuGlyph size={18} />}
        onClick={onOpenMobileNav}
        className="lg:hidden"
      />

      <div className="hidden w-60 shrink-0 lg:block">
        <WorkspaceSwitcher />
      </div>

      <button
        type="button"
        data-command-palette-trigger
        onClick={onOpenSearch}
        className={cn(
          "flex h-9 min-w-0 items-center gap-2 rounded-md border border-line bg-surface-secondary px-2.5 text-caption text-ink-muted transition-colors duration-fast",
          "hover:border-line-strong hover:text-ink-secondary",
        )}
      >
        <SearchGlyph size={14} className="shrink-0" />
        <span className="sr-only">Open search: </span>
        <span className="hidden truncate sm:inline">Search workspace</span>
        <Kbd className="ml-2 hidden sm:inline-flex">⌘K</Kbd>
      </button>

      <div className="ml-auto flex items-center gap-1.5">
        <ExecutionModeMenu {...(availability === null ? {} : { availability })} />
        <ThemeSwitcher compact />
        <NotificationBell />
        <Link
          href="/docs"
          className="hidden rounded-sm px-2 py-1 text-caption text-ink-muted underline-offset-4 transition-colors duration-fast hover:text-ink hover:underline md:inline"
        >
          Docs
        </Link>
        <AccountMenu />
      </div>
    </header>
  );
}
