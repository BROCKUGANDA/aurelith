import { describe, expect, it } from "vitest";
import { crc32, createStoredZip } from "../../src/privacy/zip";
import {
  AUDIT_RETENTION_DAYS,
  DEFAULT_ORG_RETENTION_DAYS,
  isExpired,
  normaliseRetentionDays,
} from "../../src/privacy/purge";
import { ACCOUNT_DELETION_GRACE_DAYS, deletionTombstone, isDeletionDue } from "../../src/privacy/deletion";
import { ExportCollector, MAX_EXPORT_BYTES, MAX_EXPORT_RECORDS_TOTAL } from "../../src/privacy/export";
import { METRICS_SCAN_LIMIT, percentile, periodRange } from "../../src/admin/metrics";

const DAY = 24 * 60 * 60 * 1000;

describe("zip writer", () => {
  it("computes CRC-32 for the reference vector", () => {
    expect(crc32(Buffer.from("123456789", "utf8"))).toBe(0xcbf43926);
    expect(crc32(Buffer.from("", "utf8"))).toBe(0);
  });

  it("emits a well-formed archive with EOCD and central directory", () => {
    const zip = createStoredZip([
      { name: "a.jsonl", data: Buffer.from('{"a":1}\n', "utf8") },
      { name: "manifest.json", data: Buffer.from("{}", "utf8") },
    ]);
    expect(zip.readUInt32LE(0)).toBe(0x04034b50);
    // EOCD is the last 22 bytes.
    expect(zip.readUInt32LE(zip.length - 22)).toBe(0x06054b50);
    // Entry count.
    expect(zip.readUInt16LE(zip.length - 14)).toBe(2);
    // Central directory signature appears somewhere before EOCD.
    expect(zip.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]))).toBeGreaterThan(0);
  });

  it("is deterministic across runs", () => {
    const entries = [{ name: "x.txt", data: Buffer.from("same") }];
    expect(createStoredZip(entries).equals(createStoredZip(entries))).toBe(true);
  });

  it("refuses nothing silently: names are preserved verbatim (UTF-8 flag set)", () => {
    const zip = createStoredZip([{ name: "ünïcode.jsonl", data: Buffer.from("{}") }]);
    expect(zip.readUInt16LE(6) & 0x0800).toBe(0x0800);
    expect(zip.includes(Buffer.from("ünïcode.jsonl", "utf8"))).toBe(true);
  });
});

describe("export caps", () => {
  it("documents the caps", () => {
    expect(MAX_EXPORT_RECORDS_TOTAL).toBe(5_000);
    expect(MAX_EXPORT_BYTES).toBe(20 * 1024 * 1024);
  });

  it("refuses the record cap", () => {
    const collector = new ExportCollector();
    const records = Array.from({ length: MAX_EXPORT_RECORDS_TOTAL + 1 }, (_, index) => ({ index }));
    expect(() => collector.add("big.jsonl", records)).toThrow(
      expect.objectContaining({ code: "DOCUMENT_TOO_LARGE" }),
    );
  });

  it("refuses the byte cap", () => {
    const collector = new ExportCollector();
    const big = "x".repeat(1024 * 1024);
    let thrown: unknown;
    try {
      for (let index = 0; index < 25; index += 1) collector.add(`f${index}.jsonl`, [{ big }]);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toMatchObject({ code: "DOCUMENT_TOO_LARGE" });
  });

  it("accepts a bundle under both caps", () => {
    const collector = new ExportCollector();
    collector.add("a.jsonl", [{ a: 1 }]);
    expect(collector.result({ scope: "account" }).files).toHaveLength(1);
  });
});

describe("retention math", () => {
  const created = 1_700_000_000_000;

  it("expires exactly at the boundary (inclusive)", () => {
    expect(isExpired(created, 30, created + 30 * DAY)).toBe(true);
    expect(isExpired(created, 30, created + 30 * DAY - 1)).toBe(false);
  });

  it("clamps stored retention into 7..365", () => {
    expect(normaliseRetentionDays(0)).toBe(7);
    expect(normaliseRetentionDays(10_000)).toBe(365);
    expect(normaliseRetentionDays(undefined)).toBe(DEFAULT_ORG_RETENTION_DAYS);
    expect(normaliseRetentionDays(45)).toBe(45);
  });

  it("keeps audit for the documented window", () => {
    expect(AUDIT_RETENTION_DAYS).toBe(400);
    expect(isExpired(created, AUDIT_RETENTION_DAYS, created + 399 * DAY)).toBe(false);
    expect(isExpired(created, AUDIT_RETENTION_DAYS, created + 400 * DAY)).toBe(true);
  });
});

describe("deletion grace + tombstone", () => {
  const requested = 1_700_000_000_000;

  it("blocks deletion inside grace and allows it at the boundary", () => {
    expect(ACCOUNT_DELETION_GRACE_DAYS).toBe(30);
    expect(isDeletionDue(requested, requested + 29 * DAY)).toBe(false);
    expect(isDeletionDue(requested, requested + 30 * DAY)).toBe(true);
  });

  it("tombstones carry no PII", () => {
    const tombstone = deletionTombstone("user@example.com", requested, { documents: 3 });
    const serialised = JSON.stringify(tombstone);
    expect(serialised).not.toContain("user@example.com");
    expect(serialised).not.toContain("uid\":\"");
    expect(tombstone["uidHash"]).toMatch(/^[0-9a-f]{32}$/);
    expect(tombstone["counts"]).toEqual({ documents: 3 });
  });
});

describe("platform metrics helpers", () => {
  it("returns null percentiles for no samples", () => {
    expect(percentile([], 0.5)).toBeNull();
    expect(percentile([], 0.95)).toBeNull();
  });

  it("uses nearest-rank percentiles", () => {
    const samples = Array.from({ length: 100 }, (_, index) => index + 1);
    expect(percentile(samples, 0.5)).toBe(50);
    expect(percentile(samples, 0.95)).toBe(95);
    expect(percentile([7], 0.95)).toBe(7);
  });

  it("bounds scans", () => {
    expect(METRICS_SCAN_LIMIT).toBe(2_000);
  });

  it("computes UTC period ranges", () => {
    expect(periodRange("2026-02")).toEqual({
      startMs: Date.UTC(2026, 1, 1),
      endMs: Date.UTC(2026, 2, 1),
    });
    expect(periodRange("2026-12").endMs).toBe(Date.UTC(2027, 0, 1));
  });
});
