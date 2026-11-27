import { describe, expect, it } from "vitest";
import { mapThemeToScenePalette } from "../scene-palette";

describe("theme to scene palette mapping", () => {
  it("maps local intelligence and text tokens into semantic scene roles", () => {
    expect(
      mapThemeToScenePalette({
        "--color-intelligence-local": "#11aa11",
        "--color-intelligence-cloud": "#22bb22",
        "--color-intelligence-hybrid": "#33cc33",
        "--color-state-error": "#dd0000",
        "--color-text-secondary": "#abcdef",
        "--color-border-strong": "#445566",
      }),
    ).toEqual({
      local: "#11aa11",
      cloud: "#22bb22",
      hybrid: "#33cc33",
      danger: "#dd0000",
      nucleus: "#abcdef",
      line: "#445566",
    });
  });

  it("fills only missing tokens from the approved fallback palette", () => {
    expect(mapThemeToScenePalette({ "--color-intelligence-local": "#123456" })).toMatchObject({
      local: "#123456",
      cloud: "#7aa7ff",
      danger: "#ff6b6b",
    });
  });
});
