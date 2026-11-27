import { z } from "zod";
import { getAuth } from "firebase-admin/auth";
import { defineCallable } from "../lib/callable";
import { assertMfaEnforced, requireMfaAssertion } from "../lib/mfa";

const mfaGateSchema = z.object({ required: z.boolean().default(true) }).strict();

/**
 * Server enforcement seam for sensitive callables. Callers opt in by awaiting this
 * before their side effect; the exported guard also works without an extra request.
 * Export this function from functions/src/index.ts to expose the callable.
 */
export const assertMfaForOperation = defineCallable(
  { timeoutSeconds: 20, consumeAppCheckToken: true },
  mfaGateSchema,
  async ({ caller, data, nowMs }) => {
    const assertion = requireMfaAssertion(caller, nowMs);
    assertMfaEnforced(data.required, assertion);
    return { verified: assertion.verified, uid: caller.uid };
  },
);

/** Read authoritative enrollment from Firebase Auth for account/settings surfaces. */
export const getMfaEnrollmentStatus = defineCallable(
  { timeoutSeconds: 20 },
  z.object({}).strict(),
  async ({ caller }) => {
    const user = await getAuth().getUser(caller.uid);
    const factors = user.multiFactor?.enrolledFactors ?? [];
    return {
      enrolled: factors.length > 0,
      factors: factors.map((factor) => ({
        uid: factor.uid,
        factorId: factor.factorId,
        displayName: factor.displayName ?? null,
        enrollmentTime: factor.enrollmentTime ?? null,
      })),
    };
  },
);
