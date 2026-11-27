/**
 * Subscription plan changes.
 *
 * Upgrades are immediate and record a proration figure (integer minor units);
 * downgrades always take effect at period end, because taking capability away
 * mid-period is not a refund. Authorization: the organization owner, or a
 * platform admin acting with an audit trail.
 */

import { z } from "zod";
import { Collections, getDb } from "../lib/firebase";
import { defineCallable } from "../lib/callable";
import { appendAuditEvent } from "../lib/audit";
import { AurelithError } from "../lib/errors";
import { documentIdSchema } from "../lib/validation";
import { hasAnyRole } from "../lib/authz";
import { readSubscription } from "./lifecycle";
import { computeProration } from "./proration";
import { grantPlanEntitlements, revokeSupersededPlanEntitlements } from "./entitlements-sync";
import { resolvePlan } from "./plans";
import { readNumber, readString } from "../lib/values";

const DAY_MS = 24 * 60 * 60 * 1000;

const changeSchema = z
  .object({
    orgId: documentIdSchema(),
    planId: z.string().trim().min(2).max(40),
    immediate: z.boolean().default(false),
    /**
     * Required for an immediate UPGRADE: the settled payment intent that paid
     * for it. Verified server-side inside the plan-change transaction.
     */
    paymentEvidence: z.object({ intentId: documentIdSchema() }).strict().optional(),
  })
  .strict();

export const changeSubscription = defineCallable(
  { timeoutSeconds: 30, consumeAppCheckToken: true },
  changeSchema,
  async ({ caller, data, correlationId, ip, nowMs }) => {
    const isOwner = hasAnyRole(caller, data.orgId, ["org.owner"]);
    if (!isOwner && !caller.platformAdmin) {
      throw new AurelithError("AUTH_DENIED", undefined, {
        reason: "owner_or_platform_admin_required",
      });
    }

    const db = getDb();
    const ref = db.collection(Collections.subscriptions).doc(data.orgId);
    const snap = await ref.get();
    if (!snap.exists) {
      throw new AurelithError("DOCUMENT_INVALID", "Subscription not found.", {
        reason: "subscription_missing",
      });
    }
    const subscription = readSubscription(data.orgId, snap.data() ?? {});
    if (subscription.planKey === undefined) {
      throw new AurelithError("DOCUMENT_INVALID", "Subscription has no plan.", {
        reason: "subscription_plan_missing",
      });
    }
    const currentPlan = resolvePlan(subscription.planKey);
    const targetPlan = resolvePlan(data.planId);
    if (currentPlan.planId === targetPlan.planId) {
      throw new AurelithError("DOCUMENT_INVALID", "Already on that plan.", {
        reason: "same_plan",
      });
    }

    const now = new Date(nowMs);
    const periodStartMs = subscription.periodStartMs ?? nowMs;
    const periodEndMs =
      subscription.periodEndMs ?? nowMs + currentPlan.intervalDays * DAY_MS;
    const isUpgrade = targetPlan.amountMinor > currentPlan.amountMinor;
    const actorRoleIds = caller.memberships.get(data.orgId)?.roleIds ?? ["platform_admin"];

    if (isUpgrade) {
      const proration = computeProration({
        fromPriceMinor: currentPlan.amountMinor,
        toPriceMinor: targetPlan.amountMinor,
        periodStartMs,
        periodEndMs,
        nowMs,
      });

      // An immediate upgrade is a paid action: it moves the subscription to a
      // more expensive plan and grants that plan's capabilities. Without
      // settlement evidence this callable would be a free upgrade.
      const evidence = data.paymentEvidence;
      if (evidence === undefined) {
        throw new AurelithError("PAYMENT_VERIFICATION_FAILED", "An upgrade requires a settled payment intent.", {
          reason: "payment_evidence_required",
          diagnostics: { planId: targetPlan.planId, prorationMinor: proration.prorationMinor },
        });
      }

      const intentRef = db.collection(Collections.paymentIntents).doc(evidence.intentId);
      const applied = await db.runTransaction(async (tx) => {
        const subSnap = await tx.get(ref);
        const intentSnap = await tx.get(intentRef);
        const storedPlanId = readString(subSnap.get("planKey"));
        const storedProration = subSnap.get("proration");
        const storedIntentId =
          typeof storedProration === "object" && storedProration !== null
            ? readString((storedProration as Record<string, unknown>)["intentId"])
            : undefined;
        // Idempotent retry of the same upgrade: state already reflects it.
        if (storedPlanId === targetPlan.planId && storedIntentId === evidence.intentId) {
          return { replayed: true };
        }

        if (!intentSnap.exists) {
          throw new AurelithError("PAYMENT_VERIFICATION_FAILED", "Payment intent not found.", {
            reason: "payment_intent_missing",
            diagnostics: { intentId: evidence.intentId },
          });
        }
         const intentOrgId = readString(intentSnap.get("orgId"));
         const intentStatus = readString(intentSnap.get("status"));
         const intentPlanId = readString(intentSnap.get("planId"));
        const intentPurpose = readString(intentSnap.get("purpose"));
        const consumedBy = readString(intentSnap.get("planChangeConsumedBy"));
         const intentCurrency = readString(intentSnap.get("currency"));
         const intentAmountMinor = readNumber(intentSnap.get("amountMinor"));

        if (intentOrgId !== data.orgId) {
          throw new AurelithError("PAYMENT_VERIFICATION_FAILED", "Payment intent belongs to another organization.", {
            reason: "payment_intent_org_mismatch",
          });
        }
        if (intentStatus !== "SETTLED") {
          throw new AurelithError("PAYMENT_VERIFICATION_FAILED", "Payment intent is not settled.", {
            reason: "payment_intent_not_settled",
            diagnostics: { status: intentStatus ?? "unknown" },
          });
        }
        if (intentPurpose !== "plan_change" || consumedBy !== undefined) {
          throw new AurelithError("PAYMENT_VERIFICATION_FAILED", "Payment evidence is not valid for a plan change.", {
            reason: "payment_intent_purpose_or_consumed",
            diagnostics: { intentPurpose: intentPurpose ?? "unknown", consumedBy: consumedBy ?? "none" },
          });
        }
        if (intentPlanId !== targetPlan.planId) {
          throw new AurelithError("PAYMENT_VERIFICATION_FAILED", "Payment intent is for a different plan.", {
            reason: "payment_plan_mismatch",
          });
        }
        if (
          intentCurrency === undefined ||
          intentCurrency.toUpperCase() !== targetPlan.currency.toUpperCase()
        ) {
          throw new AurelithError("PAYMENT_VERIFICATION_FAILED", "Payment intent currency does not match the plan.", {
            reason: "payment_currency_mismatch",
          });
        }
        if (intentAmountMinor === undefined || intentAmountMinor < proration.prorationMinor) {
          throw new AurelithError("PAYMENT_VERIFICATION_FAILED", "Settled payment does not cover the proration.", {
            reason: "payment_underpaid",
            diagnostics: {
              paidMinor: intentAmountMinor ?? 0,
              requiredMinor: proration.prorationMinor,
            },
          });
        }

        tx.set(
          ref,
          {
            planKey: targetPlan.planId,
            pendingChange: null,
            proration: {
              fromPlanKey: currentPlan.planId,
              toPlanKey: targetPlan.planId,
              fromPriceMinor: currentPlan.amountMinor,
              toPriceMinor: targetPlan.amountMinor,
              prorationMinor: proration.prorationMinor,
              remainingBasisPoints: proration.remainingBasisPoints,
              periodStartMs,
              periodEndMs,
              computedAtMs: nowMs,
              currency: targetPlan.currency,
              intentId: evidence.intentId,
            },
            updatedAt: now,
          },
          { merge: true },
        );
        tx.update(intentRef, {
          planChangeConsumedBy: data.orgId,
          consumedAtMs: nowMs,
          updatedAt: now,
        });
        return { replayed: false };
      });

      const granted = await grantPlanEntitlements({
        orgId: data.orgId,
        planId: targetPlan.planId,
        nowMs,
        source: "plan_change",
      });
      // A higher plan's documents must not stay active after moving again.
      const superseded = await revokeSupersededPlanEntitlements({
        orgId: data.orgId,
        keepPlanId: targetPlan.planId,
        nowMs,
        reason: "plan_superseded",
      });

      if (!applied.replayed) {
        await appendAuditEvent({
          orgId: data.orgId,
          actor: { uid: caller.uid, type: caller.platformAdmin ? "platform_admin" : "user", roleIds: actorRoleIds },
          action: "subscription.upgraded",
          targetPath: `${Collections.subscriptions}/${data.orgId}`,
          targetId: data.orgId,
          before: { planKey: currentPlan.planId },
          after: {
            planKey: targetPlan.planId,
            prorationMinor: proration.prorationMinor,
            entitlements: granted.granted.length,
            paymentIntentId: evidence.intentId,
          },
          correlationId,
          ...(ip === undefined ? {} : { ip }),
        });
      }

      return {
        orgId: data.orgId,
        status: subscription.status,
        planKey: targetPlan.planId,
        immediate: true,
        prorationMinor: proration.prorationMinor,
        currency: targetPlan.currency,
        effectiveAtMs: nowMs,
        entitlementsGranted: granted.granted.length,
        entitlementsRevoked: superseded.revoked.length,
      };
    }

    // Downgrade: always scheduled for the period end, even if immediate was asked.
    await ref.set(
      {
        pendingChange: {
          planKey: targetPlan.planId,
          effectiveAt: new Date(periodEndMs),
          effectiveAtMs: periodEndMs,
          requestedAt: now,
          requestedBy: caller.uid,
        },
        updatedAt: now,
      },
      { merge: true },
    );

    await appendAuditEvent({
      orgId: data.orgId,
      actor: { uid: caller.uid, type: caller.platformAdmin ? "platform_admin" : "user", roleIds: actorRoleIds },
      action: "subscription.downgrade_scheduled",
      targetPath: `${Collections.subscriptions}/${data.orgId}`,
      targetId: data.orgId,
      after: { fromPlanKey: currentPlan.planId, toPlanKey: targetPlan.planId, effectiveAtMs: periodEndMs },
      correlationId,
      ...(ip === undefined ? {} : { ip }),
    });

    return {
      orgId: data.orgId,
      status: subscription.status,
      planKey: currentPlan.planId,
      immediate: false,
      pendingPlanKey: targetPlan.planId,
      effectiveAtMs: periodEndMs,
      prorationMinor: 0,
      reason: data.immediate ? "downgrade_scheduled" : "scheduled",
    };
  },
);
