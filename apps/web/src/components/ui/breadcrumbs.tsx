import Link from "next/link";
import { ChevronGlyph } from "@/components/glyphs";
import { cn } from "@/lib/utils/cn";

export interface BreadcrumbItem {
  readonly label: string;
  readonly href?: string;
}

export interface BreadcrumbsProps {
  items: readonly BreadcrumbItem[];
  className?: string;
}

export function Breadcrumbs({ items, className }: BreadcrumbsProps) {
  return (
    <nav aria-label="Breadcrumb" className={cn("min-w-0", className)}>
      <ol className="flex flex-wrap items-center gap-1 text-caption text-ink-muted">
        {items.map((item, index) => {
          const isLast = index === items.length - 1;
          return (
            <li key={`${item.label}-${index}`} className="flex items-center gap-1">
              {index > 0 ? (
                <ChevronGlyph size={12} className="text-ink-muted/60" />
              ) : null}
              {isLast || item.href === undefined ? (
                <span aria-current={isLast ? "page" : undefined} className="truncate text-ink-secondary">
                  {item.label}
                </span>
              ) : (
                <Link
                  href={item.href}
                  className="truncate underline-offset-4 transition-colors duration-fast hover:text-ink hover:underline"
                >
                  {item.label}
                </Link>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

export interface KbdProps {
  children: string;
  className?: string;
}

export function Kbd({ children, className }: KbdProps) {
  return (
    <kbd
      className={cn(
        "inline-flex h-5 min-w-5 items-center justify-center rounded-xs border border-line bg-surface-secondary px-1 font-mono text-[11px] leading-none text-ink-secondary",
        className,
      )}
    >
      {children}
    </kbd>
  );
}
