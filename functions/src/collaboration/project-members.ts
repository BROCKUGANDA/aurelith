import { z } from "zod";
import { defineCallable } from "../lib/callable";
import { getDb } from "../lib/firebase";
import { documentIdSchema } from "../lib/validation";
import { requireMember } from "../lib/authz";
import { AurelithError } from "../lib/errors";

/** Project membership is projected from the canonical memberUids array, never a stale subcollection. */
export const listProjectMembers = defineCallable(
  { timeoutSeconds: 30 },
  z.object({ projectId: documentIdSchema() }).strict(),
  async ({ caller, data }) => {
    const snap = await getDb().collection("projects").doc(data.projectId).get();
    if (!snap.exists) throw new AurelithError("DOCUMENT_INVALID", "Project not found.", { reason: "project_missing" });
    const orgId = snap.get("orgId");
    if (typeof orgId !== "string") throw new AurelithError("INTERNAL_ERROR", undefined, { reason: "project_malformed" });
    requireMember(caller, orgId);
    const uids = Array.isArray(snap.get("memberUids"))
      ? (snap.get("memberUids") as unknown[]).filter((uid): uid is string => typeof uid === "string")
      : [];
    const memberships = await Promise.all(uids.map(async (uid) => {
      const member = await getDb().collection("organizations").doc(orgId).collection("memberships").doc(uid).get();
      return { uid, roleIds: Array.isArray(member.get("roleIds")) ? member.get("roleIds") as string[] : [], status: member.get("status") ?? null };
    }));
    return { members: memberships };
  },
);
