import { describe, expect, it } from "vitest";
import { describeProfileSinks, planProfilePersistence, toDraft } from "@/lib/settings/profile";

const CURRENT = {
  displayName: "Ada",
  locale: "en",
  timeZone: "Europe/London",
  defaultModelProfileId: "gemini-2.5-flash",
};

describe("profile persistence mapping", () => {
  it("sends displayName to Firestore and the rest to the callable", () => {
    const plan = planProfilePersistence(CURRENT, {
      displayName: "Ada Lovelace",
      locale: "en-GB",
      timeZone: "Europe/Berlin",
      defaultModelProfileId: "gemini-2.0-flash",
    });
    expect(plan.errors).toEqual([]);
    expect(plan.displayName).toBe("Ada Lovelace");
    expect(plan.preferences).toEqual({
      locale: "en-GB",
      timeZone: "Europe/Berlin",
      defaultModelProfileId: "gemini-2.0-flash",
    });
  });

  it("omits unchanged fields so a save never rewrites the whole profile", () => {
    const plan = planProfilePersistence(CURRENT, { ...CURRENT, locale: "fr-FR" });
    expect(plan.displayName).toBeNull();
    expect(plan.preferences).toEqual({ locale: "fr-FR" });
  });

  it("reports a display name that is empty or too long", () => {
    expect(planProfilePersistence(CURRENT, { ...CURRENT, displayName: "  " }).errors).toContain(
      "Display name must be 1–120 characters.",
    );
    expect(
      planProfilePersistence(CURRENT, { ...CURRENT, displayName: "x".repeat(121) }).errors,
    ).toContain("Display name must be 1–120 characters.");
  });

  it("rejects a malformed locale and an empty time zone before any write", () => {
    const plan = planProfilePersistence(CURRENT, { ...CURRENT, locale: "english!", timeZone: " " });
    expect(plan.errors).toContain("Locale must be a BCP-47 tag such as en or en-GB.");
    expect(plan.errors).toContain("Time zone must be a non-empty IANA name.");
  });

  it("declares which sink each field uses", () => {
    const sinks = describeProfileSinks();
    expect(sinks.map((entry) => entry.field)).toEqual(["display name", "locale", "time zone", "default model"]);
    expect(sinks[0]?.sink).toContain("direct Firestore update");
    expect(sinks[1]?.sink).toContain("setUserPreferences");
  });

  it("maps a missing profile document to empty fields, not defaults", () => {
    expect(toDraft(null)).toEqual({
      displayName: "",
      locale: "",
      timeZone: "",
      defaultModelProfileId: "",
    });
  });
});
