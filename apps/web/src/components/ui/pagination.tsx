"use client";

import { ChevronGlyph } from "@/components/glyphs";
import { cn } from "@/lib/utils/cn";
import { Button } from "./button";

export interface PaginationProps {
  page: number;
  pageCount: number;
  onPageChange: (page: number) => void;
  /** Total rows, rendered as "Showing X–Y of Z". */
  totalItems?: number;
  pageSize?: number;
  className?: string;
}

function pageWindow(page: number, pageCount: number): number[] {
  const size = 5;
  const start = Math.max(1, Math.min(page - 2, pageCount - size + 1));
  const end = Math.min(pageCount, start + size - 1);
  return Array.from({ length: Math.max(0, end - start + 1) }, (_, index) => start + index);
}

export function Pagination({
  page,
  pageCount,
  onPageChange,
  totalItems,
  pageSize = 20,
  className,
}: PaginationProps) {
  if (pageCount <= 1) return null;

  const pages = pageWindow(page, pageCount);
  const from = totalItems === undefined ? null : (page - 1) * pageSize + 1;
  const to = totalItems === undefined ? null : Math.min(page * pageSize, totalItems);

  return (
    <nav
      aria-label="Pagination"
      className={cn("flex flex-wrap items-center justify-between gap-3", className)}
    >
      {totalItems === undefined ? (
        <span className="text-caption text-ink-muted">
          Page {page} of {pageCount}
        </span>
      ) : (
        <span className="text-caption text-ink-muted">
          Showing {from}–{to} of {totalItems}
        </span>
      )}

      <div className="flex items-center gap-1">
        <Button
          variant="secondary"
          size="sm"
          aria-label="Previous page"
          disabled={page <= 1}
          onClick={() => onPageChange(page - 1)}
          leadingIcon={<ChevronGlyph size={16} className="rotate-180" />}
        >
          Previous
        </Button>
        <ul className="hidden items-center gap-0.5 sm:flex">
          {pages.map((candidate) => (
            <li key={candidate}>
              <button
                type="button"
                aria-label={`Page ${candidate}`}
                aria-current={candidate === page ? "page" : undefined}
                onClick={() => onPageChange(candidate)}
                className={cn(
                  "inline-flex size-8 items-center justify-center rounded-sm font-mono text-caption tabular-nums transition-colors duration-fast",
                  candidate === page
                    ? "bg-accent text-accent-fg"
                    : "text-ink-muted hover:bg-surface-secondary hover:text-ink",
                )}
              >
                {candidate}
              </button>
            </li>
          ))}
        </ul>
        <Button
          variant="secondary"
          size="sm"
          aria-label="Next page"
          disabled={page >= pageCount}
          onClick={() => onPageChange(page + 1)}
          trailingIcon={<ChevronGlyph size={16} />}
        >
          Next
        </Button>
      </div>
    </nav>
  );
}
