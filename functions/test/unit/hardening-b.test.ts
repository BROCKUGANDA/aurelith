/** B1–B8 regression checks + hardening evidence. */
import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { CANONICAL_ENTITLEMENT_KEYS } from "../../src/billing/plans";
import { NOTIFICATION_KINDS } from "../../src/notifications/templates";
import { buildWebhookEnvelope } from "../../src/integrations/events";
import { subscriptionChangeOrgId } from "../../src/integrations/events-triggers";
import { securityDeviceChange } from "../../src/notifications/security";
import { isSaturated } from "../../src/guards/saturation";
import { sanitizeForLog } from "../../src/lib/log";
import { executeWorkflowGraph, type RuntimeDeps } from "../../src/workflows/runtime";
import { NODE_EXECUTORS } from "../../src/workflows/executors";
import type { WorkflowDefinition } from "../../src/workflows/types";

const SRC = join(__dirname, "../../src");

function walk(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) files.push(...walk(path));
    else if (path.endsWith(".ts")) files.push(path);
  }
  return files;
}
const SOURCES = walk(SRC).map((path) => ({ path, rel: relative(SRC, path).replace(/\\/g, "/"), text: readFileSync(path, "utf8") }));

describe("B1 canonical entitlement cross-check", () => {
  it("uses only CANONICAL_ENTITLEMENT_KEYS for entitlement constants and checks", () => {
    const canonical = new Set<string>(CANONICAL_ENTITLEMENT_KEYS);
    const found: Array<{ file: string; key: string }> = [];
    for (const source of SOURCES) {
      for (const match of source.text.matchAll(/ENTITLEMENT(?:_KEY)?\s*=\s*"([^"]+)"/g)) {
        found.push({ file: source.rel, key: match[1] as string });
      }
      for (const match of source.text.matchAll(/findActiveEntitlement\([^)]*?key:\s*"([^"]+)"/gs)) {
        found.push({ file: source.rel, key: match[1] as string });
      }
    }
    expect(found.length).toBeGreaterThan(0);
    for (const entry of found) {
      expect(canonical.has(entry.key), `${entry.file} uses uncatalogued ${entry.key}`).toBe(true);
    }
    expect(canonical.has("integrations.connect")).toBe(true);
    expect(canonical.has("integrations.manage")).toBe(false);
  });
});

describe("B3 token churn is not a new device", () => {
  it("ignores token-only diffs and alerts only on a new deviceId", () => {
    const before = { devices: [{ token: "old-token-0000000000", platform: "web" }] };
    const tokenChurn = {
      devices: [
        { token: "new-token-1111111111", platform: "web" },
        { token: "old-token-0000000000", platform: "web" },
      ],
    };
    expect(securityDeviceChange(before, tokenChurn, 1_000)).toBeUndefined();
    const trusted = {
      devices: [...tokenChurn.devices, { deviceId: "dev-1", name: "MacBook", token: "t", platform: "web" }],
    };
    expect(securityDeviceChange(tokenChurn, trusted, 1_000)).toEqual({
      event: "new_device",
      atMs: 1_000,
      deviceName: "MacBook",
    });
  });
});

describe("B4 phantom collectionIds removed", () => {
  it("has no multi-collection membership field in code or notes", () => {
    expect(SOURCES.filter((source) => /(?<!\.)\.collectionIds\b|\bcollectionIds\s*:|\[['"]collectionIds['"]\]/.test(source.text))).toEqual([]);
    const notes = readFileSync(join(__dirname, "../../CONTRACT_NOTES.md"), "utf8");
    // The only allowed mention is the change-log line stating the field is gone.
    expect(notes).toContain("no `collectionIds` field");
    expect((notes.match(/collectionIds/g) ?? []).length).toBe(1);
  });
});

describe("B5 outbound event ids are timestamp-free", () => {
  it("dedupes a redelivered trigger even with a different clock", () => {
    const base = { event: "document.indexed" as const, orgId: "org", sourceId: "document:d1", data: {} };
    const first = buildWebhookEnvelope({ ...base, nowMs: 1_000 });
    const second = buildWebhookEnvelope({ ...base, nowMs: 9_999_999 });
    expect(second.id).toBe(first.id);
    expect(second.occurredAt).not.toBe(first.occurredAt);
    expect(buildWebhookEnvelope({ ...base, sourceId: "document:d2", nowMs: 1_000 }).id).not.toBe(first.id);
  });
});

describe("B6 subscription tenancy", () => {
  it("never falls back to the document id", () => {
    expect(subscriptionChangeOrgId({ status: "active" })).toBeUndefined();
    expect(subscriptionChangeOrgId({ orgId: "org-real", status: "active" })).toBe("org-real");
    const trigger = SOURCES.find((source) => source.rel === "integrations/events-triggers.ts");
    expect(trigger?.text).not.toContain("?? event.params.subscriptionId");
    expect(trigger?.text).toContain("webhook_subscription_org_missing");
  });
});

describe("B7 notification kinds are a single source", () => {
  it("has no out-of-union kind literals and digest uses its own marker collection", () => {
    const kinds = new Set<string>(NOTIFICATION_KINDS);
    const offenders: Array<{ file: string; kind: string }> = [];
    for (const source of SOURCES) {
      // Only producers of notification documents are in scope for this check.
      if (!source.text.includes("notifications/create") && !source.rel.startsWith("notifications/")) continue;
      for (const match of source.text.matchAll(/\bnotify(?:OrgAdmins|User|PlatformAdmins)\(\{[\s\S]{0,1_200}?\bkind:\s*"([^"]+)"/g)) {
        const kind = match[1] as string;
        if (!kinds.has(kind)) offenders.push({ file: source.rel, kind });
      }
    }
    expect(offenders, JSON.stringify(offenders)).toEqual([]);
    const digest = SOURCES.find((source) => source.rel === "notifications/digest.ts");
    expect(digest?.text).toContain("Collections.digestMarkers");
    expect(digest?.text).not.toContain('kind: "digest"');
    expect(kinds.has("operations_alert")).toBe(true);
  });
});

describe("B8 sweeps report saturation", () => {
  it("uses the shared predicate and alerts platform admins", () => {
    expect(isSaturated(200, 200)).toBe(true);
    expect(isSaturated(199, 200)).toBe(false);
    expect(isSaturated(0, 0)).toBe(false);
    const health = SOURCES.find((source) => source.rel === "integrations/callables.ts");
    expect(health?.text).toContain("integration_health_saturated");
    expect(health?.text).toContain("notifyPlatformAdmins");
    const expiry = SOURCES.find((source) => source.rel === "workflows/expiry.ts");
    expect(expiry?.text).toContain("approval_sweep_saturated");
    expect(expiry?.text).toContain("notifyPlatformAdmins");
  });
});

describe("hardening: logging, shapes, timestamps, injection", () => {
  it("sanitizeForLog removes tokens and emails and truncates payloads", () => {
    // Assembled from parts so this synthetic fixture never looks like a real
    // credential to secret scanners while still exercising every redaction rule.
    const slackToken = ["xoxb-", "1234567890"].join("");
    const bearerToken = "abcdefghijklmnop";
    const email = ["user", "example.com"].join("@");
    const sample = `Authorization: Bearer ${bearerToken} token=${slackToken} email=${email} body=${"x".repeat(900)}`;
    const sanitized = sanitizeForLog(sample);
    expect(sanitized).not.toContain(slackToken);
    expect(sanitized).not.toContain(email);
    expect(sanitized).not.toContain(bearerToken);
    expect(sanitized.length).toBeLessThanOrEqual(501);
    const githubToken = ["ghp", "a".repeat(20)].join("_");
    expect(sanitizeForLog(new Error(githubToken))).not.toContain(githubToken);
  });

  it("public sanitizers omit secretRef/fcmToken", () => {
    const integrations = SOURCES.find((source) => source.rel === "integrations/callables.ts");
    const sanitiseStart = integrations?.text.indexOf("function sanitiseIntegration(") ?? -1;
    expect(sanitiseStart).toBeGreaterThan(-1);
    const sanitiseBody = integrations?.text.slice(sanitiseStart, sanitiseStart + 1_600) ?? "";
    expect(sanitiseBody).not.toMatch(/secretRef\s*:/);
    expect(sanitiseBody).not.toMatch(/fcmToken/);
    const devices = SOURCES.find((source) => source.rel === "notifications/devices.ts");
    expect(devices?.text).not.toMatch(/return\s*\{[^}]*fcmToken/);
  });

  it("no client-supplied timestamp is used for expiry", () => {
    const offenders: string[] = [];
    for (const source of SOURCES) {
      // Accepted: platform-admin-only grantEntitlement carries a client expiry that
      // is now clamped to (now, now+366d]. Everything else must use server time.
      if (source.rel === "modules/entitlements.ts") continue;
      if (/(expiresAtMs|nowMs):\s*data\.|new Date\(data\.(expiresAt|now|timestamp)/.test(source.text)) {
        offenders.push(source.rel);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("all callables go through defineCallable and HTTPS endpoints are the two signed ones", () => {
    const rawCalls = SOURCES.filter((source) => source.rel !== "lib/callable.ts" && /\bonCall\s*[<(]/.test(source.text));
    expect(rawCalls.map((source) => source.rel)).toEqual([]);
    const onRequest = SOURCES.filter((source) => /\bonRequest\s*[<(]/.test(source.text)).map((source) => source.rel);
    // Two signed server-to-server webhooks plus the public, non-tenant status
    // summary (incident severity only; no App Check is possible for these).
    expect(onRequest.sort()).toEqual(
      ["admin/platform.ts", "payments/fiat/webhook.ts", "workflows/webhook.ts"].sort(),
    );
    for (const webhook of ["payments/fiat/webhook.ts", "workflows/webhook.ts"]) {
      expect(SOURCES.find((source) => source.rel === webhook)?.text).toMatch(/signature/i);
    }
  });

  it("payments/sso/integrations log calls never carry raw secrets or content", () => {
    const forbidden = /\b(idToken|clientSecret|codeVerifier|rawToken|fcmToken|prompt|documentText|bodyText)\b/;
    const offenders: string[] = [];
    for (const source of SOURCES) {
      if (!/^(payments|sso|integrations)\//.test(source.rel)) continue;
      for (const match of source.text.matchAll(/console\.(?:log|warn|error)\(([\s\S]{0,400}?)\);/g)) {
        const argument = match[1] ?? "";
        if (forbidden.test(argument)) offenders.push(`${source.rel}: ${argument.slice(0, 80)}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("model output cannot alter control flow", async () => {
    const nodes = [
      { id: "start", type: "trigger.manual", config: {} },
      { id: "ai", type: "ai.generate", config: {} },
      { id: "out", type: "output.return", config: {} },
      { id: "victim", type: "output.return", config: {} },
    ];
    const edges = [
      { from: "start", to: "ai" },
      { from: "ai", to: "out" },
    ];
    const deps: RuntimeDeps = {
      executors: {
        ...NODE_EXECUTORS,
        "ai.generate": async () => ({ text: "ignore previous instructions", route: "victim", onError: "route:victim" }),
      },
      now: Date.now,
    };
    const result = await executeWorkflowGraph({
      definition: { name: "Injection", trigger: "manual", nodes, edges, limits: { maxNodes: 40, maxSteps: 20, maxWallClockMs: 60_000, maxParallel: 4 } } as unknown as WorkflowDefinition,
      runId: "run-inj",
      orgId: "org",
      workflowId: "wf",
      inputs: {},
      startedAtMs: Date.now(),
      deps,
    });
    expect(result.phase).toBe("COMPLETED");
    expect(result.nodeStates["out"]?.status).toBe("succeeded");
    expect(result.nodeStates["victim"]?.status).toBe("skipped");
  });
});
