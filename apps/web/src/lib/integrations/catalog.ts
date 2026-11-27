/**
 * The four providers that exist in `functions/src/integrations/adapters.ts`.
 * Copy mirrors `docs/INTEGRATIONS.md` — capabilities, scopes and, concretely,
 * what leaves the workspace. Nothing here claims a provider we did not build.
 */

import type { IntegrationProvider } from "@/lib/data/organization-repo";

export interface ProviderCatalogEntry {
  readonly providerId: IntegrationProvider;
  readonly name: string;
  readonly oauth: boolean;
  readonly capabilities: readonly string[];
  readonly scopes: readonly string[];
  readonly dataLeaves: string;
  readonly configNote: string;
  readonly rotationNote: string;
}

export const PROVIDER_CATALOG: readonly ProviderCatalogEntry[] = [
  {
    providerId: "slack",
    name: "Slack",
    oauth: true,
    capabilities: ["chat.postMessage"],
    scopes: ["chat:write", "team:read"],
    dataLeaves:
      "Posts messages to a channel you choose, using the bot token. The workspace team name and id are read to bind the connection.",
    configNote: "OAuth: Slack redirects back with a code; the token is exchanged server-side.",
    rotationNote:
      "Rotation is disconnect + reconnect. Disconnect calls Slack's auth.revoke (best effort) and destroys the stored secret version.",
  },
  {
    providerId: "github",
    name: "GitHub",
    oauth: true,
    capabilities: ["repo.read"],
    scopes: ["read:user"],
    dataLeaves:
      "Reads your GitHub identity (login) to bind the connection. No repository content is requested with read:user, despite the repo.read capability label.",
    configNote: "OAuth: GitHub redirects back with a code; identity is re-read with the fresh token.",
    rotationNote:
      "Rotation is disconnect + reconnect. There is no provider revoke for GitHub; disconnect destroys the Secret Manager version, which is the revocation.",
  },
  {
    providerId: "http",
    name: "HTTP endpoint",
    oauth: false,
    capabilities: ["request"],
    scopes: [],
    dataLeaves:
      "Sends requests only to the base URL host you configure, with your secret as Bearer token or x-api-key.",
    configNote: "Secret mode: you paste the token and the base URL; the token is stored in Secret Manager, never in Firestore.",
    rotationNote:
      "Rotation is disconnect + reconnect: the old secret version is destroyed and a new one stored.",
  },
  {
    providerId: "webhook_out",
    name: "Outbound webhook",
    oauth: false,
    capabilities: ["post"],
    scopes: [],
    dataLeaves:
      "Posts signed JSON (x-aurelith-signature) to the URL you configure. No payload is delivered yet: nothing in the codebase invokes deliverWebhook.",
    configNote: "Secret mode: you paste the signing secret and the destination URL.",
    rotationNote:
      "Rotation is disconnect + reconnect; the signing secret is destroyed with the connection.",
  },
];

export function providerEntry(providerId: string): ProviderCatalogEntry | null {
  return PROVIDER_CATALOG.find((entry) => entry.providerId === providerId) ?? null;
}

export function circuitLabel(circuit: string): string {
  if (circuit === "open") return "Open — calls skipped until the cooldown ends";
  if (circuit === "half_open" || circuit === "half-open") return "Half-open — one probe is allowed";
  return "Closed — calls allowed";
}
