import type { Caller } from "../lib/authz";
import { Collections, getDb } from "../lib/firebase";

export interface KnowledgeAclRecord {
  readonly orgId?: string;
  readonly uploadedBy?: string;
  readonly shares?: Readonly<Record<string, unknown>>;
}

function isAdmin(caller: Caller, orgId: string): boolean {
  return caller.platformAdmin || caller.memberships.get(orgId)?.roleIds.some((role) =>
    role === "org.owner" || role === "org.admin") === true;
}

function grantAllows(shares: Readonly<Record<string, unknown>> | undefined, uid: string): boolean {
  if (shares === undefined) return false;
  const direct = shares[`user_${uid}`];
  if (typeof direct === "object" && direct !== null && "access" in direct) {
    const access = direct.access;
    if (access === "view" || access === "edit") return true;
  }
  return false;
}

async function teamGrantAllows(
  caller: Caller,
  orgId: string,
  shares: Readonly<Record<string, unknown>> | undefined,
  requiredAccess: "view" | "edit" = "view",
): Promise<boolean> {
  if (shares === undefined || isAdmin(caller, orgId)) return false;
  const teamIds = Object.entries(shares)
    .filter(([key, value]) => key.startsWith("team_") && typeof value === "object" && value !== null &&
      "access" in value && (value.access === "edit" || (requiredAccess === "view" && value.access === "view")))
    .map(([key]) => key.slice("team_".length));
  if (teamIds.length === 0) return false;
  const snaps = await getDb().getAll(...teamIds.map((id) =>
    getDb().collection(Collections.organizations).doc(orgId).collection("teams").doc(id)));
  return snaps.some((snap) => snap.exists && Array.isArray(snap.get("memberUids")) &&
    (snap.get("memberUids") as unknown[]).includes(caller.uid));
}

export async function canAccessKnowledgeCollection(
  caller: Caller,
  orgId: string,
  collectionId: string,
  collection: KnowledgeAclRecord | null,
  isTeamMember?: (teamId: string) => Promise<boolean>,
): Promise<boolean> {
  void collectionId;
  if (isAdmin(caller, orgId)) return true;
  if (collection === null || collection.orgId !== orgId) return false;
  if (grantAllows(collection.shares, caller.uid)) return true;
  if (isTeamMember !== undefined) {
    const teams = Object.entries(collection.shares ?? {}).filter(([key]) => key.startsWith("team_"));
    for (const [key] of teams) if (await isTeamMember(key.slice(5))) return true;
    return false;
  }
  return teamGrantAllows(caller, orgId, collection.shares);
}

export async function canEditKnowledgeCollection(
  caller: Caller,
  orgId: string,
  collectionId: string,
  collection: KnowledgeAclRecord | null,
  isTeamMember?: (teamId: string) => Promise<boolean>,
): Promise<boolean> {
  void collectionId;
  if (isAdmin(caller, orgId)) return true;
  if (collection === null || collection.orgId !== orgId) return false;
  const direct = collection.shares?.[`user_${caller.uid}`];
  if (typeof direct === "object" && direct !== null && "access" in direct && direct.access === "edit") return true;
  if (isTeamMember !== undefined) {
    for (const [key, value] of Object.entries(collection.shares ?? {})) {
      if (!key.startsWith("team_") || typeof value !== "object" || value === null ||
        !("access" in value) || value.access !== "edit") continue;
      if (await isTeamMember(key.slice(5))) return true;
    }
    return false;
  }
  return teamGrantAllows(caller, orgId, collection.shares, "edit");
}

export async function canAccessKnowledgeDocument(
  caller: Caller,
  orgId: string,
  documentId: string,
  document: KnowledgeAclRecord | null,
): Promise<boolean> {
  void documentId;
  if (isAdmin(caller, orgId)) return true;
  if (document === null || document.orgId !== orgId) return false;
  return document.uploadedBy === caller.uid || grantAllows(document.shares, caller.uid) ||
    await teamGrantAllows(caller, orgId, document.shares);
}
