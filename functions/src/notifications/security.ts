/**
 * Security notifications from user-document changes.
 *
 * Contract §3.1 has no security-event collection, so the observable signals are
 * the `mfa.*` and `devices[]` fields. This trigger diffs them and notifies the
 * user; the notification id is keyed on the write timestamp so one document
 * update yields at most one alert.
 */

import { onDocumentUpdated } from "firebase-functions/v2/firestore";
import { newCorrelationId } from "../lib/errors";
import { readMillis } from "../lib/values";
import { FUNCTIONS_REGION } from "../config";
import { notifyUser } from "./create";
import type { SecurityAlertData } from "./templates";

function enrolled(data: Record<string, unknown> | undefined): boolean {
  const mfa = data?.["mfa"];
  return typeof mfa === "object" && mfa !== null && (mfa as Record<string, unknown>)["enrolled"] === true;
}

function devices(data: Record<string, unknown> | undefined): readonly unknown[] {
  const value = data?.["devices"];
  return Array.isArray(value) ? value : [];
}

/** Devices that own a stable identity; token-only churn is not a device event. */
function trustedDeviceIds(data: Record<string, unknown> | undefined): Set<string> {
  const ids = new Set<string>();
  for (const entry of devices(data)) {
    if (typeof entry !== "object" || entry === null) continue;
    const id = (entry as Record<string, unknown>)["deviceId"];
    if (typeof id === "string" && id.trim() !== "") ids.add(id);
  }
  return ids;
}

/**
 * Pure: only a genuinely new trusted device (new `deviceId`) raises an alert.
 * Registering/refreshing an FCM token never does (B3).
 */
export function securityDeviceChange(
  before: Record<string, unknown> | undefined,
  after: Record<string, unknown> | undefined,
  atMs: number,
): SecurityAlertData | undefined {
  const beforeIds = trustedDeviceIds(before);
  const newDevice = devices(after).find((entry) => {
    if (typeof entry !== "object" || entry === null) return false;
    const id = (entry as Record<string, unknown>)["deviceId"];
    return typeof id === "string" && id.trim() !== "" && !beforeIds.has(id);
  });
  if (newDevice === undefined) return undefined;
  const name =
    typeof (newDevice as Record<string, unknown>)["name"] === "string"
      ? ((newDevice as Record<string, unknown>)["name"] as string)
      : undefined;
  return { event: "new_device", atMs, ...(name === undefined ? {} : { deviceName: name }) };
}

export const onUserSecurityChanged = onDocumentUpdated(
  { document: "users/{uid}", region: FUNCTIONS_REGION, timeoutSeconds: 60, retry: false },
  async (event) => {
    const uid = event.params.uid;
    const before = event.data?.before.data();
    const after = event.data?.after.data();
    if (after === undefined) return;

    const correlationId = newCorrelationId();
    const atMs = readMillis(after["updatedAt"]) ?? Date.now();
    const epoch = readMillis(after["updatedAt"]) ?? atMs;

    const mfaBefore = enrolled(before);
    const mfaAfter = enrolled(after);
    let data: SecurityAlertData | undefined;
    if (mfaBefore !== mfaAfter) {
      data = { event: mfaAfter ? "mfa_enrolled" : "mfa_changed", atMs };
    } else {
      data = securityDeviceChange(before, after, atMs);
    }
    if (data === undefined) return;

    await notifyUser({
      uid,
      kind: "security_alert",
      data,
      idempotencyKey: `security:${uid}:${epoch}:${data.event}`,
      nowMs: atMs,
      correlationId,
    });
  },
);
