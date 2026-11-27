import { describe, expect, it } from "vitest";
import {
  ACCOUNT_DELETION_GRACE_DAYS,
  EXPORT_RETENTION_MS,
  EXPORT_URL_TTL_MS,
  deletionScheduledAtMs,
  formatDeletionDate,
} from "@/lib/settings/data";

const NOW = Date.UTC(2026, 10, 26, 9, 0, 0);

describe("account deletion scheduling", () => {
  it("schedules the hard delete 30 days out", () => {
    expect(ACCOUNT_DELETION_GRACE_DAYS).toBe(30);
    expect(deletionScheduledAtMs(NOW)).toBe(NOW + 30 * 24 * 60 * 60 * 1000);
  });

  it("formats the exact UTC date the job runs", () => {
    expect(formatDeletionDate(NOW)).toBe("2026-12-26");
  });

  it("crosses a year boundary correctly", () => {
    const endOfYear = Date.UTC(2026, 11, 20, 0, 0, 0);
    expect(formatDeletionDate(endOfYear)).toBe("2027-01-19");
  });
});

describe("export constants mirror the server", () => {
  it("uses a 15-minute signed URL and 24-hour retention", () => {
    expect(EXPORT_URL_TTL_MS).toBe(15 * 60 * 1000);
    expect(EXPORT_RETENTION_MS).toBe(24 * 60 * 60 * 1000);
  });
});
