/**
 * Subscription state machine (contract v1 §3.16 statuses).
 *
 *   trialing → active → past_due → suspended → canceled
 *
 * plus `canceled` directly from any non-terminal state, and `expired` as the
 * provider's own terminal value (kept because §3.16 lists it).
 *
 * `PERSISTED` is the normative projection of each state: what status string is
 * stored, whether paid entitlements remain active, and which notification (if
 * any) the transition emits. It is exhaustive — a new state cannot be added
 * without deciding all three.
 */

import { AurelithError } from "../lib/errors";

export const SUBSCRIPTION_STATES = [
  "trialing",
  "active",
  "past_due",
  "suspended",
  "canceled",
  "expired",
] as const;

export type SubscriptionState = (typeof SUBSCRIPTION_STATES)[number];

/** Days after period end before an unpaid subscription is suspended. */
export const GRACE_PERIOD_DAYS = 7;

/** Dunning cadence, in days after the first failure. */
export const DUNNING_OFFSETS_DAYS = [0, 3, 7] as const;
export const MAX_DUNNING_STEP = DUNNING_OFFSETS_DAYS.length - 1;

export interface PersistedState {
  /** Stored `subscriptions.status` (identical to the state name). */
  readonly status: SubscriptionState;
  /** Paid entitlements stay usable? */
  readonly entitlementsActive: boolean;
  /** Notification emitted on entry (template kind), if any. */
  readonly notify?: "payment_failed" | "subscription_suspended";
  /** Informational: what the customer experiences. */
  readonly meaning: string;
}

export const PERSISTED: Readonly<Record<SubscriptionState, PersistedState>> = {
  trialing: {
    status: "trialing",
    entitlementsActive: true,
    meaning: "Trial period; full access, no charge yet.",
  },
  active: {
    status: "active",
    entitlementsActive: true,
    meaning: "Paid and current.",
  },
  past_due: {
    status: "past_due",
    entitlementsActive: true,
    notify: "payment_failed",
    meaning: "Payment failed; inside the grace window, access retained.",
  },
  suspended: {
    status: "suspended",
    entitlementsActive: false,
    notify: "subscription_suspended",
    meaning: "Grace expired; paid features revoked, storage kept readable.",
  },
  canceled: {
    status: "canceled",
    entitlementsActive: false,
    meaning: "Ended; access stops at period end.",
  },
  expired: {
    status: "expired",
    entitlementsActive: false,
    meaning: "Lapsed without renewal.",
  },
};

export interface SubscriptionTransitionEdge {
  readonly to: SubscriptionState;
  readonly reason: string;
}

export const SUBSCRIPTION_TRANSITIONS: Readonly<
  Record<SubscriptionState, readonly SubscriptionTransitionEdge[]>
> = {
  trialing: [
    { to: "active", reason: "trial_converted" },
    { to: "past_due", reason: "trial_payment_failed" },
    { to: "canceled", reason: "canceled" },
  ],
  active: [
    { to: "active", reason: "renewed" },
    { to: "past_due", reason: "payment_failed" },
    { to: "canceled", reason: "canceled" },
  ],
  past_due: [
    { to: "active", reason: "payment_recovered" },
    { to: "past_due", reason: "dunning_step" },
    { to: "suspended", reason: "grace_expired" },
    { to: "canceled", reason: "canceled" },
  ],
  suspended: [
    { to: "active", reason: "payment_recovered" },
    { to: "canceled", reason: "canceled" },
    { to: "expired", reason: "lapsed" },
  ],
  canceled: [],
  expired: [],
};

export function isTerminalSubscriptionState(state: SubscriptionState): boolean {
  return SUBSCRIPTION_TRANSITIONS[state].length === 0;
}

export function canTransitionSubscription(
  from: SubscriptionState,
  to: SubscriptionState,
): boolean {
  return SUBSCRIPTION_TRANSITIONS[from].some((edge) => edge.to === to);
}

export class InvalidSubscriptionTransitionError extends AurelithError {
  readonly from: SubscriptionState;
  readonly to: SubscriptionState;

  constructor(from: SubscriptionState, to: SubscriptionState) {
    super("SYNC_CONFLICT", undefined, {
      reason: "illegal_subscription_transition",
      diagnostics: { from, to },
    });
    this.name = "InvalidSubscriptionTransitionError";
    this.from = from;
    this.to = to;
  }
}

export function assertSubscriptionTransition(
  from: SubscriptionState,
  to: SubscriptionState,
): SubscriptionState {
  if (!canTransitionSubscription(from, to)) {
    throw new InvalidSubscriptionTransitionError(from, to);
  }
  return to;
}

/** Dunning step index for a failure count (0-based, capped at the last step). */
export function dunningStepFor(failures: number): number {
  if (failures <= 0) return 0;
  return Math.min(failures - 1, MAX_DUNNING_STEP);
}

/** Milliseconds until the next dunning attempt, or null after the last step. */
export function nextDunningDelayMs(step: number): number | null {
  const next = DUNNING_OFFSETS_DAYS[step + 1];
  const current = DUNNING_OFFSETS_DAYS[step];
  if (next === undefined || current === undefined) return null;
  return (next - current) * 24 * 60 * 60 * 1000;
}

export type GraceDecision =
  | { readonly action: "none"; readonly reason: string }
  | { readonly action: "past_due"; readonly reason: string }
  | { readonly action: "suspend"; readonly reason: string; readonly overdueMs: number };

/**
 * Pure grace evaluation. `periodEndMs` is the end of the paid period; before it,
 * nothing is due. Inside the grace window the subscription is past due (access
 * kept); after it, suspend.
 */
export function evaluateGrace(params: {
  readonly state: SubscriptionState;
  readonly periodEndMs: number;
  /** When dunning began (set on the first past_due entry). */
  readonly dunningStartedAtMs?: number;
  readonly nowMs: number;
  readonly graceDays?: number;
}): GraceDecision {
  if (params.state === "canceled" || params.state === "expired") {
    return { action: "none", reason: "terminal" };
  }
  if (params.nowMs <= params.periodEndMs) {
    return { action: "none", reason: "period_not_ended" };
  }

  const graceMs = (params.graceDays ?? GRACE_PERIOD_DAYS) * 24 * 60 * 60 * 1000;

  if (params.state === "past_due") {
    // Grace is measured from the first failure, not from the period end, so a
    // late webhook cannot grant a fresh window.
    const graceStart = params.dunningStartedAtMs ?? params.periodEndMs;
    const overdueMs = params.nowMs - graceStart;
    if (overdueMs >= graceMs) {
      return { action: "suspend", reason: "grace_expired", overdueMs };
    }
    return { action: "none", reason: "within_grace" };
  }

  // active / trialing past period end and no payment: dunning starts now.
  return { action: "past_due", reason: "period_ended_unpaid" };
}
