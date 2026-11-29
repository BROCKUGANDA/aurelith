/**
 * Shared organization-member read.
 *
 * Used by the `listMembers` callable and by the `org.members.list` tool, so the
 * pagination, ordering and invite-email masking rules exist once.
 */

import { Collections, getDb } from "./firebase";
import { readMillis, readString } from "./values";

export interface OrgMemberRow {
  readonly memberId: string;
  readonly uid: string | null;
  readonly email: string | null;
  readonly roleIds: readonly string[];
  readonly status: string;
  readonly invitationExpiresAtMs: number | null;
}

export interface OrgMembersPage {
  readonly orgId: string;
  readonly members: readonly OrgMemberRow[];
  readonly nextCursor: string | null;
}

export async function queryOrgMembers(params: {
  readonly orgId: string;
  readonly status?: string;
  readonly pageSize: number;
  readonly cursor?: string;
  /** Only org admins may see pending-invite email addresses. */
  readonly includeInviteEmails: boolean;
}): Promise<OrgMembersPage> {
  const db = getDb();
  const base = db.collection(Collections.memberships(params.orgId));

  let query = base.orderBy("__name__").limit(params.pageSize + 1);
  if (params.status !== undefined) {
    query = base
      .where("status", "==", params.status)
      .orderBy("__name__")
      .limit(params.pageSize + 1);
  }
  if (params.cursor !== undefined) {
    query = query.startAfter(params.cursor);
  }

  const snap = await query.get();
  const docs = snap.docs.slice(0, params.pageSize);
  const members = docs.map((doc): OrgMemberRow => {
    const raw = doc.data();
    const status = readString(raw["status"]) ?? "unknown";
    const email = readString(raw["email"]);
    return {
      memberId: doc.id,
      uid: readString(raw["uid"]) ?? null,
      email:
        email !== undefined && (params.includeInviteEmails || status === "active")
          ? email
          : null,
      roleIds: Array.isArray(raw["roleIds"])
        ? raw["roleIds"].filter((entry): entry is string => typeof entry === "string")
        : [],
      status,
      invitationExpiresAtMs: readMillis(raw["expiresAt"]) ?? null,
    };
  });

  return {
    orgId: params.orgId,
    members,
    nextCursor: snap.docs.length > params.pageSize ? (docs.at(-1)?.id ?? null) : null,
  };
}
