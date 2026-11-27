"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Logo } from "@/components/brand/Logo";
import { ChevronGlyph } from "@/components/glyphs";
import { IconButton } from "@/components/ui/icon-button";
import { cn } from "@/lib/utils/cn";
import { PRIMARY_NAV, SETTINGS_NAV, type NavItem } from "./nav-items";

export interface SidebarProps {
  collapsed: boolean;
  onToggle: () => void;
  onNavigate?: () => void;
  className?: string;
  /** Drawer instances render full-width and hide the collapse control. */
  variant?: "rail" | "drawer";
}

function isActive(pathname: string, href: string): boolean {
  if (href === "/app") return pathname === "/app";
  return pathname === href || pathname.startsWith(`${href}/`);
}

function NavLink({
  item,
  active,
  collapsed,
  onNavigate,
}: {
  item: NavItem;
  active: boolean;
  collapsed: boolean;
  onNavigate?: (() => void) | undefined;
}) {
  const Icon = item.icon;

  return (
    <Link
      href={item.href}
      {...(onNavigate === undefined ? {} : { onClick: onNavigate })}
      aria-current={active ? "page" : undefined}
      title={collapsed ? item.label : undefined}
      className={cn(
        "group relative flex items-center gap-2.5 rounded-md px-2.5 py-2 text-label transition-colors duration-fast",
        active
          ? "bg-accent-selected text-ink"
          : "text-ink-muted hover:bg-surface-secondary hover:text-ink-secondary",
        collapsed && "justify-center px-0",
      )}
    >
      {active ? (
        <span
          aria-hidden="true"
          className="absolute top-1/2 left-0 h-4 w-0.5 -translate-y-1/2 rounded-full bg-accent"
        />
      ) : null}
      <Icon
        size={18}
        className={cn("shrink-0", active ? "text-accent-ink" : "text-ink-muted")}
      />
      {collapsed ? (
        <span className="sr-only">{item.label}</span>
      ) : (
        <span className="truncate">{item.label}</span>
      )}
    </Link>
  );
}

export function Sidebar({
  collapsed,
  onToggle,
  onNavigate,
  className,
  variant = "rail",
}: SidebarProps) {
  const pathname = usePathname();
  const isCollapsed = variant === "drawer" ? false : collapsed;

  return (
    <aside
      aria-label="Primary"
      className={cn(
        "flex flex-col border-r border-line-subtle bg-surface-secondary/50",
        isCollapsed ? "w-[var(--sidebar-width-collapsed)]" : "w-[var(--sidebar-width)]",
        variant === "rail" && "hidden transition-[width] duration-deliberate ease-standard lg:flex",
        className,
      )}
    >
      <div
        className={cn(
          "flex h-[var(--topbar-height)] items-center border-b border-line-subtle px-3",
          isCollapsed ? "justify-center" : "justify-between",
        )}
      >
        <Link
          href="/"
          aria-label="AURELITH home"
          className="flex items-center rounded-sm focus-visible:outline-offset-4"
        >
          {isCollapsed ? (
            <Logo variant="symbol" height={26} />
          ) : (
            <Logo variant="horizontal" height={26} />
          )}
        </Link>
      </div>

      <nav aria-label="Workspace" className="flex flex-1 flex-col gap-1 overflow-y-auto p-2">
        <p
          className={cn(
            "px-2 pt-2 pb-1 text-[10px] font-medium tracking-[0.14em] text-ink-muted uppercase",
            isCollapsed && "sr-only",
          )}
        >
          Workspace
        </p>
        {PRIMARY_NAV.map((item) => (
          <NavLink
            key={item.href}
            item={item}
            active={isActive(pathname, item.href)}
            collapsed={isCollapsed}
            onNavigate={onNavigate}
          />
        ))}

        <p
          className={cn(
            "px-2 pt-4 pb-1 text-[10px] font-medium tracking-[0.14em] text-ink-muted uppercase",
            isCollapsed && "sr-only",
          )}
        >
          Settings
        </p>
        {SETTINGS_NAV.map((item) => (
          <NavLink
            key={item.href}
            item={item}
            active={isActive(pathname, item.href)}
            collapsed={isCollapsed}
            onNavigate={onNavigate}
          />
        ))}
      </nav>

      {variant === "rail" ? (
        <div className="border-t border-line-subtle p-2">
          <IconButton
            label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            icon={
              <ChevronGlyph
                size={16}
                className={collapsed ? "rotate-180" : undefined}
              />
            }
            onClick={onToggle}
            variant="ghost"
            size="sm"
            className={cn("w-full", !collapsed && "justify-start px-2")}
          />
        </div>
      ) : (
        <div className="border-t border-line-subtle px-4 py-3">
          <p className="text-[11px] text-ink-muted">Local-first · v0.1.0</p>
        </div>
      )}
    </aside>
  );
}
