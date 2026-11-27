import { format, formatDistanceToNowStrict, isThisYear, parseISO } from "date-fns";

export function nowIso(): string {
  return new Date().toISOString();
}

export function formatTimestamp(iso: string): string {
  const date = parseISO(iso);
  return isThisYear(date) ? format(date, "d MMM, HH:mm") : format(date, "d MMM yyyy, HH:mm");
}

export function formatDateOnly(iso: string): string {
  return format(parseISO(iso), "d MMM yyyy");
}

export function formatRelativeTime(iso: string, now: number = Date.now()): string {
  const date = parseISO(iso);
  if (Math.abs(now - date.getTime()) < 45_000) return "just now";
  return formatDistanceToNowStrict(date, { addSuffix: true });
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"] as const;
  let value = bytes / 1024;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  const unit = units[unitIndex] ?? "KB";
  return `${value.toFixed(value >= 10 ? 0 : 1)} ${unit}`;
}

export function formatNumber(value: number): string {
  return new Intl.NumberFormat("en-US").format(value);
}
