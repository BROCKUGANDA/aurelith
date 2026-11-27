/**
 * OAuth state: single-use, 10-minute TTL, bound to uid + orgId + provider.
 * Only a hash is stored; the raw state never touches disk.
 */
import { Collections, getDb } from "../lib/firebase";
import { sha256Hex } from "../lib/audit";
import { AurelithError } from "../lib/errors";
import { readMillis, readString } from "../lib/values";
import { randomBytes } from "node:crypto";

export const STATE_TTL_MS = 10 * 60 * 1000;

export interface OAuthStateRecord {
  readonly stateId: string;
  readonly uid: string;
  readonly orgId: string;
  readonly providerId: string;
  readonly redirectUri: string;
  readonly expiresAtMs: number;
  readonly usedAtMs: number | null;
}

export function stateDocumentId(state: string): string {
  return `st_${sha256Hex(state).slice(0, 32)}`;
}

export function isStateUsable(record: OAuthStateRecord, nowMs: number): boolean {
  return record.usedAtMs === null && nowMs <= record.expiresAtMs;
}

export async function createOAuthState(params: {
  uid: string;
  orgId: string;
  providerId: string;
  redirectUri: string;
  nowMs: number;
}): Promise<{ state: string; stateId: string; expiresAtMs: number }> {
  const state = randomBytes(24).toString("hex");
  const stateId = stateDocumentId(state);
  const expiresAtMs = params.nowMs + STATE_TTL_MS;
  await getDb().collection(Collections.integrationStates).doc(stateId).create({
    stateId,
    uid: params.uid,
    orgId: params.orgId,
    providerId: params.providerId,
    redirectUri: params.redirectUri,
    stateHash: sha256Hex(state),
    expiresAtMs,
    usedAtMs: null,
    createdAtMs: params.nowMs,
  });
  return { state, stateId, expiresAtMs };
}

/**
 * Consumes the state exactly once. Throws AUTH_DENIED for missing, expired,
 * replayed or mismatched states — never returns a partial record.
 */
export async function consumeOAuthState(params: {
  state: string;
  uid: string;
  orgId: string;
  providerId: string;
  nowMs: number;
}): Promise<OAuthStateRecord> {
  const db = getDb();
  const ref = db.collection(Collections.integrationStates).doc(stateDocumentId(params.state));
  return db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists) {
      throw new AurelithError("AUTH_DENIED", "Unknown OAuth state.", { reason: "state_unknown" });
    }
    const record: OAuthStateRecord = {
      stateId: snap.id,
      uid: readString(snap.get("uid")) ?? "",
      orgId: readString(snap.get("orgId")) ?? "",
      providerId: readString(snap.get("providerId")) ?? "",
      redirectUri: readString(snap.get("redirectUri")) ?? "",
      expiresAtMs: readMillis(snap.get("expiresAtMs")) ?? 0,
      usedAtMs: readMillis(snap.get("usedAtMs")) ?? null,
    };
    if (record.usedAtMs !== null) {
      throw new AurelithError("AUTH_DENIED", "OAuth state already used.", { reason: "state_replayed" });
    }
    if (params.nowMs > record.expiresAtMs) {
      throw new AurelithError("AUTH_DENIED", "OAuth state expired.", { reason: "state_expired" });
    }
    if (record.uid !== params.uid || record.orgId !== params.orgId || record.providerId !== params.providerId) {
      throw new AurelithError("AUTH_DENIED", undefined, { reason: "state_mismatch" });
    }
    tx.update(ref, { usedAtMs: params.nowMs });
    return record;
  });
}
