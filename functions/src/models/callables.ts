/**
 * `listModelProfiles` — the registry as the client sees it.
 *
 * Membership-gated (any active member may read the catalogue), rate-limited on
 * the read tier. The response is a pure snapshot: no provider call, no probing.
 */

import { z } from "zod";
import { defineCallable } from "../lib/callable";
import { requireMember } from "../lib/authz";
import { documentIdSchema } from "../lib/validation";
import { consumeRateLimit } from "../guards/rate-limit";
import { modelProfilesSnapshot, type ModelProfilesSnapshot } from "./registry";

const listSchema = z.object({ orgId: documentIdSchema() }).strict();

export const listModelProfiles = defineCallable(
  { timeoutSeconds: 30, memory: "256MiB" },
  listSchema,
  async ({ caller, data, nowMs }): Promise<ModelProfilesSnapshot> => {
    requireMember(caller, data.orgId);
    await consumeRateLimit({
      tier: "callable.read",
      uid: caller.uid,
      orgId: data.orgId,
      nowMs,
    });
    return modelProfilesSnapshot(nowMs);
  },
);
