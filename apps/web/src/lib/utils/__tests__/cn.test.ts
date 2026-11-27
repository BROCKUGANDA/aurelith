import { describe, expect, it } from "vitest";
import { cn } from "@/lib/utils/cn";

describe("cn token merging", () => {
  it("keeps a text colour when a type-scale size is also present", () => {
    // Regression: tailwind-merge used to classify both as `text-*` and drop the
    // colour, making primary button labels body-coloured (1.39:1 under axe).
    expect(cn("text-accent-fg", "text-label")).toContain("text-accent-fg");
    expect(cn("text-label", "text-accent-fg")).toContain("text-label");
  });

  it("still resolves colour-vs-colour last-wins", () => {
    expect(cn("text-ink", "text-accent-fg")).toBe("text-accent-fg");
    expect(cn("bg-surface", "bg-accent")).toBe("bg-accent");
  });

  it("merges padding from the standard scale", () => {
    expect(cn("px-2", "px-4")).toBe("px-4");
  });
});
