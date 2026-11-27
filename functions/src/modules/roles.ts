/**
 * Custom roles (`organizations/{orgId}/roles/{roleId}`).
 *
 * Only `custom.`-namespaced keys are writable; system roles and `org.*` keys are
 * immutable. Permission keys must exist in the `permissions` catalog. Deletion is
 * refused while any membership references the role, so no member is left with a
 * dangling key (typed error lists the members).
 */
import { z } from "zod";
import { Collections, getDb } from "../lib/firebase";
import { defineCallable } from "../lib/callable";
import { appendAuditEvent } from "../lib/audit";
import { AurelithError } from "../lib/errors";
import { documentIdSchema } from "../lib/validation";
import { ADMIN_ROLE_KEYS, isCustomRoleKey, requireAnyRole } from "../lib/authz";
import { readString } from "../lib/values";

export const CUSTOM_ROLE_NAMESPACE = "custom.";
/** Role document ids are role keys, which contain dots; documentIdSchema forbids them. */
const roleIdSchema = z.string().trim().regex(/^[A-Za-z0-9._-]{1,64}$/);
const customKeySchema = z.string().trim().min(8).max(64).regex(/^custom\.[a-z0-9][a-z0-9._-]*$/);

const createSchema = z
  .object({
    orgId: documentIdSchema(),
    key: customKeySchema,
    name: z.string().trim().min(2).max(80),
    permissionKeys: z.array(z.string().trim().min(1).max(80)).min(1).max(64),
  })
  .strict();

const updateSchema = z
  .object({
    orgId: documentIdSchema(),
    roleId: roleIdSchema,
    name: z.string().trim().min(2).max(80).optional(),
    permissionKeys: z.array(z.string().trim().min(1).max(80)).min(1).max(64).optional(),
  })
  .strict();

const deleteSchema = z.object({ orgId: documentIdSchema(), roleId: roleIdSchema }).strict();

async function catalogueKeys(): Promise<Set<string>> {
  const snap = await getDb().collection("permissions").limit(500).get();
  const keys = new Set<string>();
  for (const doc of snap.docs) {
    keys.add(doc.id);
    const key = readString(doc.get("key"));
    if (key !== undefined) keys.add(key);
    const permissionId = readString(doc.get("permissionId"));
    if (permissionId !== undefined) keys.add(permissionId);
  }
  return keys;
}

async function validatePermissions(permissionKeys: readonly string[]): Promise<readonly string[]> {
  const catalogue = await catalogueKeys();
  const unknown = permissionKeys.filter((key) => !catalogue.has(key));
  if (catalogue.size === 0) {
    throw new AurelithError("INTERNAL_ERROR", undefined, { reason: "permission_catalogue_empty" });
  }
  if (unknown.length > 0) {
    throw new AurelithError("DOCUMENT_INVALID", "Unknown permission keys.", {
      reason: "unknown_permissions",
      diagnostics: { unknown: unknown.slice(0, 10).join(",") },
    });
  }
  return [...new Set(permissionKeys)];
}

export const createCustomRole = defineCallable(
  { timeoutSeconds: 30 },
  createSchema,
  async ({ caller, data, correlationId, ip, nowMs }) => {
    const actor = requireAnyRole(caller, data.orgId, ADMIN_ROLE_KEYS);
    if (!isCustomRoleKey(data.key)) {
      throw new AurelithError("DOCUMENT_INVALID", "Role keys must use the custom. namespace.", {
        reason: "reserved_role_key",
      });
    }
    const permissionKeys = await validatePermissions(data.permissionKeys);
    const db = getDb();
    const ref = db.collection(Collections.roles(data.orgId)).doc(data.key);
    if ((await ref.get()).exists) {
      throw new AurelithError("DOCUMENT_INVALID", "A role with that key already exists.", {
        reason: "role_key_taken",
      });
    }
    const now = new Date(nowMs);
    const document = {
      roleId: ref.id,
      id: ref.id,
      key: data.key,
      name: data.name,
      permissionKeys,
      system: false as const,
      orgId: data.orgId,
      createdBy: caller.uid,
      createdAt: now,
      updatedAt: now,
    };
    await ref.create(document);
    await appendAuditEvent({
      orgId: data.orgId,
      actor: { uid: caller.uid, type: "user", roleIds: actor.roleIds },
      action: "organization.role.created",
      targetPath: `${Collections.roles(data.orgId)}/${ref.id}`,
      targetId: ref.id,
      after: { key: data.key, permissionKeys },
      correlationId,
      ...(ip === undefined ? {} : { ip }),
    });
    return { roleId: ref.id, key: data.key, name: data.name, permissionKeys, system: false };
  },
);

export const updateCustomRole = defineCallable(
  { timeoutSeconds: 30 },
  updateSchema,
  async ({ caller, data, correlationId, ip, nowMs }) => {
    const actor = requireAnyRole(caller, data.orgId, ADMIN_ROLE_KEYS);
    const ref = getDb().collection(Collections.roles(data.orgId)).doc(data.roleId);
    const snap = await ref.get();
    if (!snap.exists) {
      throw new AurelithError("DOCUMENT_INVALID", "Role not found.", { reason: "role_missing" });
    }
    if (snap.get("system") === true) {
      throw new AurelithError("AUTH_DENIED", "System roles are immutable.", { reason: "system_role_immutable" });
    }
    const permissionKeys =
      data.permissionKeys === undefined ? undefined : await validatePermissions(data.permissionKeys);
    const before = {
      name: readString(snap.get("name")) ?? null,
      permissionKeys: Array.isArray(snap.get("permissionKeys")) ? snap.get("permissionKeys") : [],
    };
    await ref.update({
      ...(data.name === undefined ? {} : { name: data.name }),
      ...(permissionKeys === undefined ? {} : { permissionKeys }),
      system: false,
      updatedAt: new Date(nowMs),
      updatedBy: caller.uid,
    });
    await appendAuditEvent({
      orgId: data.orgId,
      actor: { uid: caller.uid, type: "user", roleIds: actor.roleIds },
      action: "organization.role.updated",
      targetPath: `${Collections.roles(data.orgId)}/${data.roleId}`,
      targetId: data.roleId,
      before,
      after: { name: data.name ?? before.name, permissionKeys: permissionKeys ?? before.permissionKeys },
      correlationId,
      ...(ip === undefined ? {} : { ip }),
    });
    return { roleId: data.roleId, updated: true };
  },
);

export const deleteCustomRole = defineCallable(
  { timeoutSeconds: 30 },
  deleteSchema,
  async ({ caller, data, correlationId, ip }) => {
    const actor = requireAnyRole(caller, data.orgId, ADMIN_ROLE_KEYS);
    const db = getDb();
    const ref = db.collection(Collections.roles(data.orgId)).doc(data.roleId);
    const snap = await ref.get();
    if (!snap.exists) {
      throw new AurelithError("DOCUMENT_INVALID", "Role not found.", { reason: "role_missing" });
    }
    if (snap.get("system") === true) {
      throw new AurelithError("AUTH_DENIED", "System roles are immutable.", { reason: "system_role_immutable" });
    }
    const key = readString(snap.get("key"));
    if (key === undefined) {
      throw new AurelithError("INTERNAL_ERROR", undefined, { reason: "role_key_missing" });
    }
    const members = await db
      .collection(Collections.memberships(data.orgId))
      .where("roleIds", "array-contains", key)
      .limit(50)
      .get();
    if (!members.empty) {
      throw new AurelithError("DOCUMENT_INVALID", `Role ${key} is still assigned to members.`, {
        reason: "role_in_use",
        diagnostics: { memberIds: members.docs.map((doc) => doc.id).slice(0, 20).join(",") },
      });
    }
    await ref.delete();
    await appendAuditEvent({
      orgId: data.orgId,
      actor: { uid: caller.uid, type: "user", roleIds: actor.roleIds },
      action: "organization.role.deleted",
      targetPath: `${Collections.roles(data.orgId)}/${data.roleId}`,
      targetId: data.roleId,
      before: { key, name: readString(snap.get("name")) ?? null },
      correlationId,
      ...(ip === undefined ? {} : { ip }),
    });
    return { roleId: data.roleId, deleted: true };
  },
);
