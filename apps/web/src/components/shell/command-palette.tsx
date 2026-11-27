"use client";

/*
 * Opening the palette issues a real IndexedDB read and exposes its loading/error
 * state. React Compiler is not enabled, so flagging that external request inside
 * the subscription effect is correct here; deriving it would require Suspense.
 */
/* eslint-disable react-hooks/set-state-in-effect */

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import { useRouter } from "next/navigation";
import { CornerDownLeft } from "lucide-react";
import { Dialog } from "@/components/ui/dialog";
import { SearchInput } from "@/components/ui/field";
import { Kbd } from "@/components/ui/breadcrumbs";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/progress";
import { toAurelithError, type AurelithError } from "@/lib/domain/errors";
import { listAgents, listConversations, listWorkflows } from "@/lib/db/repositories";
import { cn } from "@/lib/utils/cn";
import { useActiveWorkspace } from "@/stores/shell-store";
import { useOrgContext } from "@/lib/data/hooks";
import { searchOrg, kindRoute, nextSearchIndex, searchErrorCopy, type SearchHit } from "@/lib/data/admin-repo";
import { ALL_NAV } from "./nav-items";

interface PaletteEntry {
  readonly id: string;
  readonly group: "Navigate" | "Conversations" | "Agents" | "Workflows";
  readonly label: string;
  readonly description: string;
  readonly href: string;
}

export interface CommandPaletteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/**
 * Search over local records and navigation. Results come from IndexedDB, so the
 * palette is useful with no network and no backend.
 */
export function CommandPalette({ open, onOpenChange }: CommandPaletteProps) {
  const router = useRouter();
  const workspace = useActiveWorkspace();
  const [query, setQuery] = useState("");
  const [entries, setEntries] = useState<PaletteEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<AurelithError | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const [mode, setMode] = useState<"commands" | "search">("commands");
  const [orgQuery, setOrgQuery] = useState("");
  const [hits, setHits] = useState<readonly SearchHit[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searched, setSearched] = useState(false);
  const [hitIndex, setHitIndex] = useState(-1);
  const { context } = useOrgContext();

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    // Opening the palette starts a real IndexedDB read; these flags describe that
    // external request (React Compiler is not enabled).
    setLoading(true);
    setLoadError(null);

    const navigationEntries: PaletteEntry[] = ALL_NAV.map((item) => ({
      id: `nav:${item.href}`,
      group: "Navigate",
      label: item.label,
      description: item.description,
      href: item.href,
    }));

    void Promise.all([
      listConversations(workspace.id),
      listAgents(workspace.id),
      listWorkflows(workspace.id),
    ])
      .then(([conversations, agents, workflows]) => {
        if (cancelled) return;
        setEntries([
          ...navigationEntries,
          ...conversations.map<PaletteEntry>((conversation) => ({
            id: `conversation:${conversation.id}`,
            group: "Conversations",
            label: conversation.title,
            description: `${conversation.model} · ${conversation.messageCount} messages`,
            href: `/app/intelligence?conversation=${conversation.id}`,
          })),
          ...agents.map<PaletteEntry>((agent) => ({
            id: `agent:${agent.id}`,
            group: "Agents",
            label: agent.name,
            description: `${agent.role} · ${agent.status}`,
            href: "/app/agents",
          })),
          ...workflows.map<PaletteEntry>((workflow) => ({
            id: `workflow:${workflow.id}`,
            group: "Workflows",
            label: workflow.name,
            description: `${workflow.stepCount} steps · ${workflow.status}`,
            href: "/app/workflows",
          })),
        ]);
      })
      .catch((error: unknown) => {
        if (!cancelled) setLoadError(toAurelithError(error, { context: { operation: "palette" } }));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, workspace.id]);

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (needle.length === 0) return entries;
    return entries.filter((entry) =>
      `${entry.label} ${entry.description} ${entry.group}`.toLowerCase().includes(needle),
    );
  }, [entries, query]);

  // Clamp instead of resetting through an effect: the list can shrink under the cursor.
  const cursor = filtered.length === 0 ? 0 : Math.min(activeIndex, filtered.length - 1);

  const runSearch = async (): Promise<void> => {
    if (context === null || orgQuery.trim().length < 2) return;
    setSearching(true);
    setSearchError(null);
    setSearched(true);
    try {
      const response = await searchOrg({ orgId: context.orgId, query: orgQuery.trim() });
      setHits(response.hits);
      setHitIndex(response.hits.length === 0 ? -1 : 0);
    } catch (caught) {
      setHits([]);
      setHitIndex(-1);
      setSearchError(searchErrorCopy(toAurelithError(caught, { context: { operation: "searchOrg" } })));
    } finally {
      setSearching(false);
    }
  };

  const navigateHit = (hit: SearchHit | undefined) => {
    if (hit === undefined) return;
    onOpenChange(false);
    router.push(kindRoute(hit));
  };

  const navigate = (entry: PaletteEntry | undefined) => {
    if (entry === undefined) return;
    onOpenChange(false);
    router.push(entry.href);
  };

  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (mode === "search") setHitIndex((index) => nextSearchIndex(index, hits.length, 1));
      else setActiveIndex((index) =>
        filtered.length === 0 ? 0 : (Math.min(index, filtered.length - 1) + 1) % filtered.length,
      );
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      if (mode === "search") setHitIndex((index) => nextSearchIndex(index, hits.length, -1));
      else setActiveIndex((index) =>
        filtered.length === 0
          ? 0
          : (Math.min(index, filtered.length - 1) - 1 + filtered.length) % filtered.length,
      );
    } else if (event.key === "Enter") {
      event.preventDefault();
      if (mode === "commands") {
        navigate(filtered[cursor]);
      } else if (!searched || hits.length === 0) {
        void runSearch();
      } else {
        navigateHit(hits[hitIndex]);
      }
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          setQuery("");
          setOrgQuery("");
          setHits([]);
          setHitIndex(-1);
          setActiveIndex(0);
          setSearched(false);
          setSearchError(null);
          setMode("commands");
        }
        onOpenChange(next);
      }}
      title="Search AURELITH"
      description="Conversations, agents, workflows and navigation. Results come from this device."
      size="lg"
      initialFocusRef={searchRef}
    >
      <div className="flex flex-col gap-3" onKeyDown={handleKeyDown}>
        <div role="group" aria-label="Palette mode" className="flex gap-1 rounded-md border border-line p-1">
          <button type="button" aria-pressed={mode === "commands"} onClick={() => setMode("commands")}
            className={cn("rounded-sm px-3 py-1 text-caption", mode === "commands" ? "bg-accent-selected text-ink" : "text-ink-muted")}>
            Commands
          </button>
          <button type="button" aria-pressed={mode === "search"} onClick={() => setMode("search")}
            className={cn("rounded-sm px-3 py-1 text-caption", mode === "search" ? "bg-accent-selected text-ink" : "text-ink-muted")}>
            Search
          </button>
        </div>
        {mode === "search" ? (
          <div className="flex flex-col gap-3">
            <SearchInput ref={searchRef} value={orgQuery}
              onChange={(event) => { setOrgQuery(event.currentTarget.value); setSearched(false); setHitIndex(-1); }}
              onClear={() => { setOrgQuery(""); setHits([]); setSearched(false); setHitIndex(-1); }}
              placeholder="Search the workspace, then press Enter…" aria-label="Search workspace records" />
            <Button type="button" size="sm" onClick={() => void runSearch()} loading={searching} disabled={orgQuery.trim().length < 2}>Search</Button>
            {searching ? (
              <div className="flex items-center gap-2 py-4 text-caption text-ink-muted">
                <Spinner size="sm" label="Searching" /> Searching the workspace…
              </div>
            ) : null}
            {searchError === null ? null : (
              <p role="alert" className="rounded-sm border border-line bg-surface-secondary p-2 text-caption text-danger">{searchError}</p>
            )}
            {!searching && searchError === null && !searched ? (
              <p className="px-2 py-4 text-center text-caption text-ink-muted">Search runs when you press Enter; typing alone sends no query.</p>
            ) : null}
            {!searching && searchError === null && searched && hits.length === 0 ? (
              <p className="px-2 py-4 text-center text-caption text-ink-muted">No readable document matched those terms. Nothing is shown for documents you cannot read—this is an empty result, not a permission error.</p>
            ) : null}
            <ul role="listbox" aria-label="Workspace search results" className="flex max-h-72 flex-col gap-0.5 overflow-y-auto">
              {hits.map((hit, index) => (
                <li key={`${hit.kind}:${hit.id}`}>
                  <button type="button" role="option" aria-selected={index === hitIndex}
                    onMouseEnter={() => setHitIndex(index)} onClick={() => navigateHit(hit)}
                    className={cn("flex w-full flex-col gap-0.5 rounded-sm px-2 py-2 text-left",
                      index === hitIndex ? "bg-accent-selected text-ink" : "text-ink-secondary hover:bg-surface-secondary")}>
                    <span className="text-caption text-ink-muted">{hit.kind}</span>
                    <span className="truncate text-body">{hit.title}</span>
                    <span className="truncate text-caption text-ink-muted">{hit.snippet}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : (
          <SearchInput
            ref={searchRef}
            value={query}
          onChange={(event) => {
            setQuery(event.currentTarget.value);
            setActiveIndex(0);
          }}
          onClear={() => setQuery("")}
          placeholder="Search local records…"
          aria-label="Search"
        />
        )}

        {loading ? (
          <div className="flex items-center gap-2 py-6 text-caption text-ink-muted">
            <Spinner size="sm" label="Loading records" />
            Reading local records…
          </div>
        ) : null}

        {loadError === null ? null : (
          <p role="alert" className="rounded-sm border border-line bg-surface-secondary p-2 text-caption text-danger">
            Local records could not be read ({loadError.code}). {loadError.definition.recovery}
          </p>
        )}

        <ul role="listbox" aria-label="Search results" className="flex max-h-80 flex-col gap-0.5 overflow-y-auto">
          {filtered.length === 0 && !loading ? (
            <li className="px-2 py-6 text-center text-caption text-ink-muted">
              No local record matches “{query}”.
            </li>
          ) : null}
          {filtered.map((entry, index) => {
            const previous = index > 0 ? filtered[index - 1] : undefined;
            const showGroup = previous === undefined || previous.group !== entry.group;
            return (
              <li key={entry.id}>
                {showGroup ? (
                  <p className="px-2 pt-2 pb-1 text-[11px] font-medium tracking-wide text-ink-muted uppercase">
                    {entry.group}
                  </p>
                ) : null}
                <button
                  type="button"
                  role="option"
                  aria-selected={index === cursor}
                  onMouseEnter={() => setActiveIndex(index)}
                  onClick={() => navigate(entry)}
                  className={cn(
                    "flex w-full items-center justify-between gap-3 rounded-sm px-2 py-2 text-left transition-colors duration-fast",
                    index === cursor ? "bg-accent-selected text-ink" : "text-ink-secondary hover:bg-surface-secondary",
                  )}
                >
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate text-body">{entry.label}</span>
                    <span className="truncate text-caption text-ink-muted">{entry.description}</span>
                  </span>
                  {index === cursor ? (
                    <span className="flex shrink-0 items-center gap-1 text-caption text-ink-muted">
                      <Kbd>↵</Kbd>
                    </span>
                  ) : null}
                </button>
              </li>
            );
          })}
        </ul>

        <div className="flex items-center justify-between border-t border-line-subtle pt-2 text-[11px] text-ink-muted">
          <span className="flex items-center gap-1">
            <CornerDownLeft aria-hidden="true" className="size-3" /> open
          </span>
          <span className="flex items-center gap-2">
            <span className="flex items-center gap-1">
              <Kbd>↑</Kbd>
              <Kbd>↓</Kbd> move
            </span>
            <span className="flex items-center gap-1">
              <Kbd>Esc</Kbd> close
            </span>
          </span>
        </div>
        <div className="flex items-center justify-between border-t border-line-subtle pt-2 text-[11px] text-ink-muted">
          <span>↑/↓ move · Enter open · Esc close</span>
          <span>Commands | Search</span>
        </div>
      </div>
    </Dialog>
  );
}
