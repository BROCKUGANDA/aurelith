import { describe, expect, it } from "vitest";
import {
  DUNNING_OFFSETS_DAYS,
  GRACE_PERIOD_DAYS,
  MAX_DUNNING_STEP,
  PERSISTED,
  SUBSCRIPTION_STATES,
  SUBSCRIPTION_TRANSITIONS,
  assertSubscriptionTransition,
  canTransitionSubscription,
  dunningStepFor,
  evaluateGrace,
  isTerminalSubscriptionState,
  nextDunningDelayMs,
  type SubscriptionState,
} from "../../src/billing/subscription-state";

const DAY = 24 * 60 * 60 * 1000;
const NOW = 1_800_000_000_000;

describe("persisted projection", () => {
  it("covers every state exactly once", () => {
    expect(Object.keys(PERSISTED).sort()).toEqual([...SUBSCRIPTION_STATES].sort());
    for (const state of SUBSCRIPTION_STATES) {
      expect(PERSISTED[state].status).toBe(state);
      expect(PERSISTED[state].meaning.length).toBeGreaterThan(0);
    }
  });

  it("keeps access through grace and drops it on suspension", () => {
    expect(PERSISTED.trialing.entitlementsActive).toBe(true);
    expect(PERSISTED.active.entitlementsActive).toBe(true);
    expect(PERSISTED.past_due.entitlementsActive).toBe(true);
    expect(PERSISTED.suspended.entitlementsActive).toBe(false);
    expect(PERSISTED.canceled.entitlementsActive).toBe(false);
    expect(PERSISTED.expired.entitlementsActive).toBe(false);
  });

  it("emits notifications only on the states that need one", () => {
    const notifying = SUBSCRIPTION_STATES.filter((state) => PERSISTED[state].notify !== undefined);
    expect(notifying.sort()).toEqual(["past_due", "suspended"]);
  });
});

describe("subscription transitions", () => {
  it("allows the documented lifecycle", () => {
    const path: SubscriptionState[] = ["trialing", "active", "past_due", "suspended", "canceled"];
    for (let index = 1; index < path.length; index += 1) {
      expect(canTransitionSubscription(path[index - 1] as SubscriptionState, path[index] as SubscriptionState)).toBe(
        true,
      );
    }
  });

  it("allows recovery from past_due and suspended", () => {
    expect(canTransitionSubscription("past_due", "active")).toBe(true);
    expect(canTransitionSubscription("suspended", "active")).toBe(true);
  });

  it("allows renewal as a self-edge on active", () => {
    expect(canTransitionSubscription("active", "active")).toBe(true);
  });

  it("refuses every illegal edge", () => {
    const illegal: Array<[SubscriptionState, SubscriptionState]> = [
      ["active", "suspended"],
      ["active", "expired"],
      ["trialing", "suspended"],
      ["past_due", "trialing"],
      ["canceled", "active"],
      ["expired", "active"],
      ["suspended", "past_due"],
    ];
    for (const [from, to] of illegal) {
      expect(canTransitionSubscription(from, to), `${from} -> ${to}`).toBe(false);
      expect(() => assertSubscriptionTransition(from, to)).toThrow(
        expect.objectContaining({ code: "SYNC_CONFLICT" }),
      );
    }
  });

  it("treats canceled and expired as terminal", () => {
    for (const state of SUBSCRIPTION_STATES) {
      expect(isTerminalSubscriptionState(state)).toBe(state === "canceled" || state === "expired");
    }
    expect(SUBSCRIPTION_TRANSITIONS.canceled).toEqual([]);
    expect(SUBSCRIPTION_TRANSITIONS.expired).toEqual([]);
  });
});

describe("grace window", () => {
  const periodEnd = NOW;

  it("does nothing before the period ends", () => {
    expect(
      evaluateGrace({ state: "active", periodEndMs: periodEnd, nowMs: periodEnd - DAY }),
    ).toEqual({ action: "none", reason: "period_not_ended" });
  });

  it("enters past_due on the first unpaid tick", () => {
    expect(evaluateGrace({ state: "active", periodEndMs: periodEnd, nowMs: periodEnd + 1 })).toEqual({
      action: "past_due",
      reason: "period_ended_unpaid",
    });
  });

  it("waits inside the grace window once past due", () => {
    expect(
      evaluateGrace({
        state: "past_due",
        periodEndMs: periodEnd,
        dunningStartedAtMs: periodEnd + 1,
        nowMs: periodEnd + GRACE_PERIOD_DAYS * DAY - 1,
      }),
    ).toEqual({ action: "none", reason: "within_grace" });
  });

  it("suspends when grace has elapsed", () => {
    const verdict = evaluateGrace({
      state: "past_due",
      periodEndMs: periodEnd,
      dunningStartedAtMs: periodEnd,
      nowMs: periodEnd + GRACE_PERIOD_DAYS * DAY,
    });
    expect(verdict).toMatchObject({ action: "suspend", reason: "grace_expired" });
  });

  it("measures grace from the first failure, not a later webhook", () => {
    const lateFailure = periodEnd + 5 * DAY;
    // 6 days after the period end but only 1 day into dunning: still inside grace.
    expect(
      evaluateGrace({
        state: "past_due",
        periodEndMs: periodEnd,
        dunningStartedAtMs: lateFailure,
        nowMs: lateFailure + DAY,
      }).action,
    ).toBe("none");
  });

  it("never resurrects terminal subscriptions", () => {
    for (const state of ["canceled", "expired"] as const) {
      expect(evaluateGrace({ state, periodEndMs: periodEnd, nowMs: periodEnd + 30 * DAY })).toEqual({
        action: "none",
        reason: "terminal",
      });
    }
  });

  it("supports a custom grace period", () => {
    expect(
      evaluateGrace({
        state: "past_due",
        periodEndMs: periodEnd,
        dunningStartedAtMs: periodEnd,
        nowMs: periodEnd + 2 * DAY,
        graceDays: 1,
      }).action,
    ).toBe("suspend");
  });
});

describe("dunning schedule", () => {
  it("documents day 0, 3, 7", () => {
    expect([...DUNNING_OFFSETS_DAYS]).toEqual([0, 3, 7]);
    expect(GRACE_PERIOD_DAYS).toBe(7);
  });

  it("maps failure counts onto steps and caps at the last", () => {
    expect(dunningStepFor(1)).toBe(0);
    expect(dunningStepFor(2)).toBe(1);
    expect(dunningStepFor(3)).toBe(2);
    expect(dunningStepFor(10)).toBe(MAX_DUNNING_STEP);
    expect(dunningStepFor(0)).toBe(0);
  });

  it("returns the delay to the next step, null after the last", () => {
    expect(nextDunningDelayMs(0)).toBe(3 * DAY);
    expect(nextDunningDelayMs(1)).toBe(4 * DAY);
    expect(nextDunningDelayMs(2)).toBeNull();
    expect(nextDunningDelayMs(5)).toBeNull();
  });
});
