import type { ReactNode } from "react";
import Link from "next/link";
import { ArrowRight } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";

/**
 * Shared blocks for public marketing and documentation pages.
 *
 * Every page renders through these so spacing, heading order and link styling
 * stay one system; content stays page-local data, never duplicated markup.
 */

export interface PageIntroProps {
  readonly eyebrow: string;
  readonly title: string;
  readonly lead: string;
  readonly children?: ReactNode;
}

/** Page hero: badge eyebrow, single h1, lead paragraph, optional actions. */
export function PageIntro({ eyebrow, title, lead, children }: PageIntroProps) {
  return (
    <section className="mx-auto w-full max-w-[var(--layout-content)] px-4 pt-14 pb-8 sm:px-6">
      <div className="flex max-w-3xl flex-col gap-4">
        <Badge tone="accent" size="sm" className="w-fit">
          {eyebrow}
        </Badge>
        <h1 className="text-title text-ink">{title}</h1>
        <p className="text-body text-ink-muted sm:text-[17px]">{lead}</p>
        {children}
      </div>
    </section>
  );
}

export interface ContentSectionProps {
  readonly id: string;
  readonly title: string;
  readonly description?: string;
  readonly children: ReactNode;
  readonly bordered?: boolean;
}

/** Numbered-flow-free section with a stable id for in-page anchors. */
export function ContentSection({ id, title, description, children, bordered = false }: ContentSectionProps) {
  return (
    <section
      id={id}
      aria-labelledby={`${id}-heading`}
      className={
        bordered
          ? "border-y border-line-subtle bg-surface-secondary/30"
          : undefined
      }
    >
      <div className="mx-auto w-full max-w-[var(--layout-content)] px-4 py-10 sm:px-6">
        <div className="flex max-w-3xl flex-col gap-2">
          <h2 id={`${id}-heading`} className="text-section text-ink">
            {title}
          </h2>
          {description === undefined ? null : (
            <p className="text-body text-ink-muted">{description}</p>
          )}
        </div>
        <div className="mt-6">{children}</div>
      </div>
    </section>
  );
}

/** Paragraph stack constrained to a readable measure. */
export function Prose({ children }: { readonly children: ReactNode }) {
  return <div className="flex max-w-3xl flex-col gap-3 text-body text-ink-muted">{children}</div>;
}

/** Bulleted points that state mechanisms, never marketing adjectives. */
export function PointList({ points }: { readonly points: readonly { term: string; detail: string }[] }) {
  return (
    <dl className="grid gap-3 sm:grid-cols-2">
      {points.map((point) => (
        <div key={point.term} className="rounded-md border border-line bg-surface p-4">
          <dt className="text-label font-medium text-ink">{point.term}</dt>
          <dd className="mt-1 text-caption text-ink-muted">{point.detail}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Card grid for capability tiles; each item links somewhere real. */
export function LinkCards({
  items,
}: {
  readonly items: readonly { href: string; title: string; body: string }[];
}) {
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {items.map((item) => (
        <Link key={item.href} href={item.href} className="block rounded-md">
          <Card variant="interactive" className="h-full">
            <CardHeader>
              <CardTitle className="text-body">{item.title}</CardTitle>
            </CardHeader>
            <CardContent>
              <p className="text-caption text-ink-muted">{item.body}</p>
              <span className="mt-3 inline-flex items-center gap-1 text-caption font-medium text-accent-ink">
                Read more <ArrowRight aria-hidden="true" className="size-3" />
              </span>
            </CardContent>
          </Card>
        </Link>
      ))}
    </div>
  );
}

/** Plain table used for contract-shaped data (fields, limits, codes). */
export function DataTable({
  caption,
  columns,
  rows,
}: {
  readonly caption: string;
  readonly columns: readonly string[];
  readonly rows: readonly (readonly string[])[];
}) {
  return (
    <div className="w-full overflow-x-auto rounded-md border border-line">
      <table className="w-full min-w-[42rem] border-collapse text-left text-body">
        <caption className="sr-only">{caption}</caption>
        <thead className="border-b border-line bg-surface-secondary/60">
          <tr>
            {columns.map((column) => (
              <th key={column} scope="col" className="px-3 py-2.5 text-label font-medium text-ink-muted">
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-line-subtle">
          {rows.map((row) => (
            <tr key={row[0]} className="align-top">
              {row.map((cell, index) =>
                index === 0 ? (
                  <th key={cell} scope="row" className="px-3 py-2.5 text-label font-normal text-ink-secondary">
                    {cell}
                  </th>
                ) : (
                  <td key={`${row[0]}-${index}`} className="px-3 py-2.5 text-caption text-ink-muted">
                    {cell}
                  </td>
                ),
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export interface RelatedLink {
  readonly href: string;
  readonly label: string;
}

/** Footer-local navigation between related public pages. */
export function RelatedLinks({ links }: { readonly links: readonly RelatedLink[] }) {
  return (
    <nav aria-label="Related pages" className="mx-auto w-full max-w-[var(--layout-content)] px-4 py-8 sm:px-6">
      <h2 className="text-label font-medium text-ink-secondary">Related</h2>
      <ul className="mt-2 flex flex-wrap gap-x-6 gap-y-2">
        {links.map((link) => (
          <li key={link.href}>
            <Link
              href={link.href}
              className="inline-flex items-center gap-1 text-caption text-ink-muted underline-offset-4 hover:text-ink hover:underline"
            >
              {link.label}
              <ArrowRight aria-hidden="true" className="size-3" />
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** Closing call to action, honest about what opening the workspace does. */
export function ClosingCta({
  title,
  body,
  primary = { href: "/app", label: "Open the workspace" },
  secondary = { href: "/docs/getting-started", label: "Getting started" },
}: {
  readonly title: string;
  readonly body: string;
  readonly primary?: RelatedLink;
  readonly secondary?: RelatedLink;
}) {
  return (
    <section className="mx-auto w-full max-w-[var(--layout-content)] px-4 py-14 sm:px-6">
      <div className="relative overflow-hidden rounded-2xl border border-line bg-surface-elevated p-8 sm:p-12">
        <h2 className="relative text-title text-ink">{title}</h2>
        <p className="relative mt-3 max-w-xl text-body text-ink-muted">{body}</p>
        <div className="relative mt-6 flex flex-wrap items-center gap-2">
          <Link
            href={primary.href}
            className="inline-flex h-11 items-center rounded-md bg-accent px-5 text-label font-medium text-accent-fg transition-colors duration-fast hover:bg-accent-hover"
          >
            {primary.label}
          </Link>
          <Link
            href={secondary.href}
            className="inline-flex h-11 items-center rounded-md border border-line bg-surface-secondary px-5 text-label font-medium text-ink transition-colors duration-fast hover:bg-surface-elevated"
          >
            {secondary.label}
          </Link>
        </div>
      </div>
    </section>
  );
}
