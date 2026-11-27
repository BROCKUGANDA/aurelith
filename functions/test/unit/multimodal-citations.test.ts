import { describe, expect, it } from "vitest";
import { timestampCitations } from "../../src/modules/media";

describe("media timestamp citations", () => {
  it("keeps frame and transcript timestamps in seconds and milliseconds", () => {
    expect(timestampCitations([
      { startMs: 0, endMs: 4200, text: "Opening" },
      { startMs: 4200, endMs: 9000, text: "Closing" },
    ])).toEqual([
      { timestampMs: 0, endMs: 4200, label: "0:00" },
      { timestampMs: 4200, endMs: 9000, label: "0:04" },
    ]);
  });
});
