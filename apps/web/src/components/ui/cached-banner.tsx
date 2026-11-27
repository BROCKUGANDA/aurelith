import { Badge } from "@/components/ui/badge";
import { formatRelativeTime } from "@/lib/utils/date";

/**
 * "Served from cache" banner for list surfaces. Renders only when a read fell
 * back to IndexedDB, and always states the payload age — cached data is never
 * presented as live.
 */
export function CachedBanner({
  fromCache,
  cachedAt,
}: {
  readonly fromCache: boolean;
  readonly cachedAt: string | null;
}) {
  if (!fromCache) return null;
  return (
    <p className="border-t border-line-subtle px-3 py-2 text-[11px] text-ink-muted">
      <Badge tone="warning" size="sm">
        cached
      </Badge>{" "}
      Firestore unreachable
      {cachedAt === null ? "" : ` · cached ${formatRelativeTime(cachedAt)}`}
    </p>
  );
}
