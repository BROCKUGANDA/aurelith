"use client";

/* eslint-disable react-hooks/set-state-in-effect -- search lifecycle: debounce,
 * ranked fetch, and result replacement are driven by the query, and the only
 * external subscription is the callable response. */

/**
 * Unified search. The snippet is rendered as text (React escapes it), never
 * injected as HTML. Ranking is hidden by default; the score is shown only when
 * the operator asks why a row ranked where it did.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { PageHeader } from "@/components/shell/page-header";
import { Badge, Button, Card, CardContent, CardHeader, CardTitle, EmptyState, Skeleton } from "@/components/ui";
import { Input } from "@/components/ui/field";
import { toAurelithError } from "@/lib/domain/errors";
import { useOrgContext } from "@/lib/data/hooks";
import {
  SEARCH_KINDS,
  kindRoute,
  nextSearchIndex,
  searchErrorCopy,
  searchOrg,
  type SearchHit,
  type SearchKind,
} from "@/lib/data/admin-repo";
import { formatRelativeTime } from "@/lib/utils/date";

const RECENT_KEY = "aurelith.search.recent";

function readRecent(): readonly string[] {
  try {
    const raw = window.localStorage.getItem(RECENT_KEY);
    const parsed: unknown = raw === null ? [] : JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === "string").slice(0, 8) : [];
  } catch {
    return [];
  }
}

export function SearchSurface() {
  const { context } = useOrgContext();
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [debounced, setDebounced] = useState("");
  const [kinds, setKinds] = useState<readonly SearchKind[]>([]);
  const [hits, setHits] = useState<readonly SearchHit[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [scanned, setScanned] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showScores, setShowScores] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [recent, setRecent] = useState<readonly string[]>([]);
  const requestId = useRef(0);

  useEffect(() => {
    setRecent(readRecent());
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(query.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [query]);

  useEffect(() => {
    if (context === null || debounced.length < 2) return;
    const id = ++requestId.current;
    setLoading(true);
    setError(null);
    void searchOrg({ orgId: context.orgId, query: debounced, kinds, limit: 25 })
      .then((response) => {
        if (id !== requestId.current) return;
        setHits(response.hits);
        setCursor(response.nextCursor);
        setTruncated(response.truncated);
        setScanned(response.scanned);
        setActiveIndex(response.hits.length === 0 ? -1 : 0);
        const stored = [debounced, ...readRecent().filter((entry) => entry !== debounced)].slice(0, 8);
        window.localStorage.setItem(RECENT_KEY, JSON.stringify(stored));
        setRecent(stored);
      })
      .catch((caught: unknown) => {
        if (id !== requestId.current) return;
        setHits([]);
        setCursor(null);
        setError(searchErrorCopy(toAurelithError(caught, { context: { operation: "searchOrg" } })));
      })
      .finally(() => {
        if (id === requestId.current) setLoading(false);
      });
  }, [context, debounced, kinds]);

  const loadMore = async (): Promise<void> => {
    if (context === null || cursor === null) return;
    setLoadingMore(true);
    try {
      const response = await searchOrg({
        orgId: context.orgId,
        query: debounced,
        kinds,
        cursor,
        limit: 25,
      });
      setHits((current) => [...current, ...response.hits]);
      setCursor(response.nextCursor);
      setTruncated(response.truncated);
    } catch (caught) {
      setError(searchErrorCopy(toAurelithError(caught, { context: { operation: "searchOrg" } })));
    } finally {
      setLoadingMore(false);
    }
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLInputElement>): void => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveIndex((current) => nextSearchIndex(current, hits.length, 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex((current) => nextSearchIndex(current, hits.length, -1));
    } else if (event.key === "Enter") {
      const hit = hits[activeIndex];
      if (hit !== undefined) {
        event.preventDefault();
        router.push(kindRoute(hit));
      }
    } else if (event.key === "Escape") {
      event.preventDefault();
      setQuery("");
      setHits([]);
      setCursor(null);
      setActiveIndex(-1);
    }
  };

  const groups = useMemo(() => {
    const map = new Map<string, SearchHit[]>();
    for (const hit of hits) {
      const list = map.get(hit.kind) ?? [];
      list.push(hit);
      map.set(hit.kind, list);
    }
    return [...map.entries()];
  }, [hits]);

  if (context === null) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader title="Search" description="Across the workspace you can access." />
        <EmptyState
          title="Sign in to search"
          description="Search runs against your organization with your own permissions; there is no shared index to query while signed out."
        />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Search"
        description="Ranked over the documents your membership can read. Snippets are plain text."
      />
      <Input
        label="Search the workspace"
        placeholder="Try a document title, task, agent…"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={onKeyDown}
        autoFocus
        aria-controls="search-results"
        aria-activedescendant={activeIndex >= 0 ? `search-hit-${activeIndex}` : undefined}
        hint="↑/↓ move, Enter opens, Esc clears. Ranking scores are hidden unless you ask why."
      />

      <fieldset className="flex flex-col gap-2">
        <legend className="text-label font-medium text-ink-secondary">Kinds</legend>
        <div className="flex flex-wrap gap-2">
          {SEARCH_KINDS.map((kind) => {
            const selected = kinds.includes(kind);
            return (
              <label key={kind} className="flex items-center gap-1.5 rounded-md border border-line px-2 py-1 text-caption">
                <input
                  type="checkbox"
                  checked={selected}
                  onChange={() =>
                    setKinds((current) =>
                      current.includes(kind)
                        ? current.filter((entry) => entry !== kind)
                        : [...current, kind],
                    )
                  }
                />
                {kind}
              </label>
            );
          })}
        </div>
      </fieldset>

      <div className="flex flex-wrap items-center gap-3">
        <Button variant="secondary" size="sm" onClick={() => setShowScores((value) => !value)} aria-pressed={showScores}>
          {showScores ? "Hide why this ranked" : "Why this ranked"}
        </Button>
        {scanned === null ? null : (
          <p className="text-caption text-ink-muted">{scanned} candidates scanned; results cap at 25 per page.</p>
        )}
      </div>

      {truncated ? (
        <div role="status" className="rounded-md border border-[var(--color-state-warning-border)] bg-[var(--color-state-warning-surface)] p-3 text-body-sm">
          <strong>Candidate set truncated.</strong> Narrow the kinds, or add a project/collection filter,
          before trusting completeness.
        </div>
      ) : null}

      {loading ? <Skeleton className="h-48 w-full" /> : null}

      {error === null ? null : (
        <p role="alert" className="rounded-md border border-[var(--color-state-error-border)] p-3 text-body-sm">
          {error}
        </p>
      )}

      {!loading && error === null && debounced.length > 0 && debounced.length < 2 ? (
        <p className="text-body-sm text-ink-muted">Type at least two characters; one letter is too broad to rank.</p>
      ) : null}

      {!loading && error === null && debounced.length >= 2 && hits.length === 0 ? (
        <EmptyState
          title="No matches"
          description="No readable document matched those terms. This is an empty result, not a permission error: without a matching grant or membership, a document inside another workspace is never scanned."
        />
      ) : null}

      <div id="search-results" className="flex flex-col gap-6">
        {groups.map(([kind, kindHits]) => (
          <section key={kind} className="flex flex-col gap-2" aria-labelledby={`search-kind-${kind}`}>
            <h2 id={`search-kind-${kind}`} className="text-section-heading font-semibold text-ink-primary">
              {kind}
            </h2>
            <ul className="flex flex-col gap-2">
              {kindHits.map((hit) => {
                const index = hits.indexOf(hit);
                const active = index === activeIndex;
                return (
                  <li key={`${hit.kind}:${hit.id}`}>
                    <Card className={active ? "border-line-focus" : ""}>
                      <CardHeader className="flex flex-row items-start justify-between gap-3">
                        <CardTitle className="text-body">
                          <a
                            id={`search-hit-${index}`}
                            href={kindRoute(hit)}
                            className="underline-offset-2 hover:underline"
                            onMouseEnter={() => setActiveIndex(index)}
                          >
                            {hit.title}
                          </a>
                        </CardTitle>
                        <Badge tone="outline">{kind}</Badge>
                      </CardHeader>
                      <CardContent className="flex flex-col gap-2">
                        {/* Plain text: React escapes the server snippet. */}
                        <p className="text-body-sm text-ink-secondary">{hit.snippet}</p>
                        {showScores ? (
                          <p className="text-caption text-ink-muted">
                            score {hit.score.toFixed(3)} · updated{" "}
                            {formatRelativeTime(new Date(hit.updatedAtMs).toISOString())}
                          </p>
                        ) : null}
                      </CardContent>
                    </Card>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>

      {cursor === null ? null : (
        <Button variant="secondary" onClick={() => void loadMore()} loading={loadingMore}>
          Load more results
        </Button>
      )}

      {recent.length === 0 ? null : (
        <section aria-labelledby="recent-searches" className="flex flex-col gap-2">
          <h2 id="recent-searches" className="text-body-sm font-semibold text-ink-secondary">Recent searches</h2>
          <div className="flex flex-wrap gap-2">
            {recent.map((entry) => (
              <button
                key={entry}
                type="button"
                onClick={() => setQuery(entry)}
                className="rounded-md border border-line px-2 py-1 text-caption text-ink-secondary hover:border-line-strong"
              >
                {entry}
              </button>
            ))}
          </div>
          <p className="text-caption text-ink-muted">
            Stored in this browser only; never sent back as telemetry.
          </p>
        </section>
      )}
    </div>
  );
}
