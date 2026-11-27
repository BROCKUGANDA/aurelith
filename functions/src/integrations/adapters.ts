/**
 * Provider adapters (Slack, GitHub, generic HTTP, outbound webhook).
 *
 * Every adapter takes an injected `fetch` so tests exercise the real request
 * building without network access. Errors map onto the taxonomy; 10 s timeouts.
 */
import { computeStripeSignature } from "../payments/fiat/stripe";
import { WEBHOOK_RETRY_MINUTES } from "./events";
export { WEBHOOK_RETRY_MINUTES } from "./events";
import { assertSafeHttpUrl, HTTP_MAX_REDIRECTS, type HostResolver } from "../workflows/http";
import { AurelithError } from "../lib/errors";
import {
  mapProviderStatus,
  type AdapterContext,
  type ConnectResult,
  type HealthResult,
  type ProviderAdapter,
  type ProviderId,
} from "./types";

export const PROVIDER_TIMEOUT_MS = 10_000;

async function safeProviderFetch(
  url: string,
  init: RequestInit,
  fetchImpl: typeof fetch | undefined,
  allowlist: readonly string[],
  timeoutMs = PROVIDER_TIMEOUT_MS,
  resolve?: HostResolver,
): Promise<Response> {
  const doFetch = fetchImpl ?? fetch;
  let current = await assertSafeHttpUrl({
    url,
    allowlist,
    ...(resolve === undefined ? {} : { resolve }),
  });

  for (let hop = 0; hop <= HTTP_MAX_REDIRECTS; hop += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await doFetch(current.url.toString(), {
        ...init,
        redirect: "manual",
        signal: controller.signal,
      });
      if (response.status < 300 || response.status >= 400) return response;

      const location = response.headers.get("location");
      await response.body?.cancel();
      if (location === null) {
        throw new AurelithError("INTEGRATION_UNAVAILABLE", undefined, { reason: "redirect_without_location" });
      }
      if (hop === HTTP_MAX_REDIRECTS) {
        throw new AurelithError("INTEGRATION_UNAVAILABLE", undefined, { reason: "too_many_redirects" });
      }
      current = await assertSafeHttpUrl({
        url: new URL(location, current.url).toString(),
        allowlist,
        ...(resolve === undefined ? {} : { resolve }),
      });
    } finally {
      clearTimeout(timer);
    }
  }
  throw new AurelithError("INTEGRATION_UNAVAILABLE", undefined, { reason: "too_many_redirects" });
}

async function providerFetch(
  url: string,
  init: RequestInit,
  fetchImpl: typeof fetch | undefined,
  timeoutMs = PROVIDER_TIMEOUT_MS,
  allowlist: readonly string[] = [new URL(url).hostname],
): Promise<Response> {
  try {
    const response = await safeProviderFetch(url, init, fetchImpl, allowlist, timeoutMs);
    if (!response.ok) {
      const mapped = mapProviderStatus(response.status, "integration");
      throw new AurelithError(mapped.code, undefined, {
        reason: `provider_http_${response.status}`,
        diagnostics: { status: response.status },
      });
    }
    return response;
  } catch (error) {
    if (error instanceof AurelithError) throw error;
    throw new AurelithError(
      "INTEGRATION_UNAVAILABLE",
      undefined,
      { reason: "provider_transport_error" },
      error,
    );
  }
}

async function readJson(response: Response): Promise<Record<string, unknown>> {
  try {
    const parsed: unknown = await response.json();
    return typeof parsed === "object" && parsed !== null ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

export class SlackAdapter implements ProviderAdapter {
  readonly id = "slack" as const;
  readonly oauth = true;
  readonly capabilities = ["chat.postMessage"] as const;

  authorizeUrl(params: { state: string; redirectUri: string; clientId: string; scopes?: readonly string[] }): string {
    const scopes = params.scopes ?? ["chat:write", "team:read"];
    const query = new URLSearchParams({
      client_id: params.clientId,
      scope: scopes.join(","),
      redirect_uri: params.redirectUri,
      state: params.state,
    });
    return `https://slack.com/oauth/v2/authorize?${query.toString()}`;
  }

  async exchangeCode(params: {
    code: string;
    redirectUri: string;
    clientId: string;
    clientSecret: string;
    fetchImpl?: typeof fetch;
  }): Promise<ConnectResult> {
    const response = await providerFetch(
      "https://slack.com/api/oauth.v2.access",
      {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: params.clientId,
          client_secret: params.clientSecret,
          code: params.code,
          redirect_uri: params.redirectUri,
        }).toString(),
      },
      params.fetchImpl,
    );
    const body = await readJson(response);
    const token = typeof body["access_token"] === "string" ? body["access_token"] : undefined;
    const team = body["team"];
    const teamId =
      typeof team === "object" && team !== null && typeof (team as Record<string, unknown>)["id"] === "string"
        ? ((team as Record<string, unknown>)["id"] as string)
        : undefined;
    if (body["ok"] !== true || token === undefined) {
      throw new AurelithError("INTEGRATION_AUTH_FAILED", undefined, { reason: "slack_oauth_rejected" });
    }
    return {
      token,
      identityRef: `slack:${teamId ?? "unknown"}`,
      ...(teamId === undefined ? {} : { providerRef: teamId }),
    };
  }

  async healthCheck(context: AdapterContext): Promise<HealthResult> {
    if (context.secret === null) return { ok: false, errorCode: "INTEGRATION_AUTH_FAILED" };
    try {
      const response = await providerFetch(
        "https://slack.com/api/auth.test",
        { method: "POST", headers: { authorization: `Bearer ${context.secret}` } },
        context.fetchImpl,
      );
      const body = await readJson(response);
      return body["ok"] === true ? { ok: true } : { ok: false, errorCode: "INTEGRATION_AUTH_FAILED" };
    } catch (error) {
      return {
        ok: false,
        errorCode: error instanceof AurelithError ? error.code : "INTEGRATION_UNAVAILABLE",
      };
    }
  }

  async revoke(context: AdapterContext): Promise<void> {
    if (context.secret === null) return;
    // Slack may refuse (non-rotatable tokens); the local secret is deleted by the
    // caller regardless, so a refusal is logged and the disconnect continues.
    await providerFetch(
      "https://slack.com/api/auth.revoke",
      { method: "POST", headers: { authorization: `Bearer ${context.secret}` } },
      context.fetchImpl,
    ).catch(() => undefined);
  }
}

export class GitHubAdapter implements ProviderAdapter {
  readonly id = "github" as const;
  readonly oauth = true;
  readonly capabilities = ["repo.read"] as const;

  authorizeUrl(params: { state: string; redirectUri: string; clientId: string; scopes?: readonly string[] }): string {
    const scopes = params.scopes ?? ["read:user"];
    const query = new URLSearchParams({
      client_id: params.clientId,
      redirect_uri: params.redirectUri,
      state: params.state,
      scope: scopes.join(" "),
    });
    return `https://github.com/login/oauth/authorize?${query.toString()}`;
  }

  async exchangeCode(params: {
    code: string;
    redirectUri: string;
    clientId: string;
    clientSecret: string;
    fetchImpl?: typeof fetch;
  }): Promise<ConnectResult> {
    const response = await providerFetch(
      "https://github.com/login/oauth/access_token",
      {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({
          client_id: params.clientId,
          client_secret: params.clientSecret,
          code: params.code,
          redirect_uri: params.redirectUri,
        }),
      },
      params.fetchImpl,
    );
    const body = await readJson(response);
    const token = typeof body["access_token"] === "string" ? body["access_token"] : undefined;
    if (token === undefined) {
      throw new AurelithError("INTEGRATION_AUTH_FAILED", undefined, { reason: "github_oauth_rejected" });
    }
    // Identity binding: GET /user with the fresh token.
    const userResponse = await providerFetch(
      "https://api.github.com/user",
      { headers: { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "user-agent": "aurelith" } },
      params.fetchImpl,
    );
    const user = await readJson(userResponse);
    const login = typeof user["login"] === "string" ? user["login"] : undefined;
    if (login === undefined) {
      throw new AurelithError("INTEGRATION_AUTH_FAILED", undefined, { reason: "github_identity_missing" });
    }
    return { token, identityRef: `github:${login}`, providerRef: login };
  }

  async healthCheck(context: AdapterContext): Promise<HealthResult> {
    if (context.secret === null) return { ok: false, errorCode: "INTEGRATION_AUTH_FAILED" };
    try {
      await providerFetch(
        "https://api.github.com/user",
        {
          headers: {
            authorization: `Bearer ${context.secret}`,
            accept: "application/vnd.github+json",
            "user-agent": "aurelith",
          },
        },
        context.fetchImpl,
      );
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        errorCode: error instanceof AurelithError ? error.code : "INTEGRATION_UNAVAILABLE",
      };
    }
  }

  async revoke(): Promise<void> {
    // Provider-side app token revocation needs the client credentials and the
    // token itself; the caller destroys the Secret Manager version regardless.
  }
}

export class HttpIntegrationAdapter implements ProviderAdapter {
  readonly id = "http" as const;
  readonly oauth = false;
  readonly capabilities = ["request"] as const;

  authorizeUrl(): string | null {
    return null;
  }

  async exchangeCode(): Promise<ConnectResult> {
    throw new AurelithError("INTEGRATION_UNAVAILABLE", "Not an OAuth provider.", {
      reason: "not_oauth",
    });
  }

  async healthCheck(context: AdapterContext): Promise<HealthResult> {
    if (context.secret === null) return { ok: false, errorCode: "INTEGRATION_AUTH_FAILED" };
    const baseUrl = typeof context.integration.config["baseUrl"] === "string"
      ? context.integration.config["baseUrl"]
      : undefined;
    if (baseUrl === undefined) return { ok: false, errorCode: "INTEGRATION_UNAVAILABLE" };
     try {
       const headerName = context.integration.config["headerName"] === "x-api-key" ? "x-api-key" : "authorization";
       const value = headerName === "authorization" ? `Bearer ${context.secret}` : context.secret;
       await providerFetch(
        baseUrl,
         { method: "GET", headers: { [headerName]: value } },
         context.fetchImpl,
        PROVIDER_TIMEOUT_MS,
        context.integration.allowedHosts,
       );
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        errorCode: error instanceof AurelithError ? error.code : "INTEGRATION_UNAVAILABLE",
      };
    }
  }

  async revoke(): Promise<void> {
    // Nothing provider-side: deleting the secret is the revocation.
  }
}

export function signWebhookPayload(secret: string, timestampSeconds: number, body: string): string {
  return `t=${timestampSeconds},v1=${computeStripeSignature(secret, timestampSeconds, body)}`;
}

export class WebhookOutAdapter implements ProviderAdapter {
  readonly id = "webhook_out" as const;
  readonly oauth = false;
  readonly capabilities = ["post"] as const;

  authorizeUrl(): string | null {
    return null;
  }

  async exchangeCode(): Promise<ConnectResult> {
    throw new AurelithError("INTEGRATION_UNAVAILABLE", "Not an OAuth provider.", {
      reason: "not_oauth",
    });
  }

  async healthCheck(context: AdapterContext): Promise<HealthResult> {
    const url = typeof context.integration.config["url"] === "string"
      ? context.integration.config["url"]
      : undefined;
    if (url === undefined) return { ok: false, errorCode: "INTEGRATION_UNAVAILABLE" };
     try {
      await assertSafeHttpUrl({ url, allowlist: context.integration.allowedHosts });
       return context.secret === null
        ? { ok: false, errorCode: "INTEGRATION_AUTH_FAILED" }
        : { ok: true };
    } catch (error) {
      return {
        ok: false,
        errorCode: error instanceof AurelithError ? error.code : "INTEGRATION_UNAVAILABLE",
      };
    }
  }

  async revoke(): Promise<void> {
    // Deleting the signing secret disables future deliveries.
  }
}

export interface WebhookDeliveryAttempt {
  readonly attempt: number;
  readonly delayMinutes: number;
  readonly status: number | null;
  readonly ok: boolean;
  readonly errorCode?: string;
}

export interface SignedWebhookAttempt {
  readonly ok: boolean;
  readonly status: number | null;
  readonly errorCode?: string;
}

/** One signed POST attempt, used by the delivery worker. */
export async function postSignedWebhook(params: {
  url: string;
  allowlist: readonly string[];
  secret: string;
  body: string;
  nowMs: number;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  resolve?: HostResolver;
}): Promise<SignedWebhookAttempt> {
  try {
    const timestamp = Math.floor(params.nowMs / 1000);
    const response = await safeProviderFetch(
      params.url,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-aurelith-signature": signWebhookPayload(params.secret, timestamp, params.body),
        },
        body: params.body,
      },
      params.fetchImpl,
      params.allowlist,
      params.timeoutMs ?? PROVIDER_TIMEOUT_MS,
      params.resolve,
    );
    return response.ok
      ? { ok: true, status: response.status }
      : { ok: false, status: response.status, errorCode: `http_${response.status}` };
  } catch (error) {
    return {
      ok: false,
      status: null,
      errorCode: error instanceof AurelithError ? error.code : "INTEGRATION_UNAVAILABLE",
    };
  }
}

/** Delivers with the documented retry schedule; returns the full attempt log. */
export async function deliverWebhook(params: {
  url: string;
  allowlist: readonly string[];
  secret: string;
  payload: unknown;
  fetchImpl?: typeof fetch;
  nowMs: number;
  sleep?: (ms: number) => Promise<void>;
  resolve?: HostResolver;
}): Promise<readonly WebhookDeliveryAttempt[]> {
  const body = JSON.stringify(params.payload);
  const attempts: WebhookDeliveryAttempt[] = [];
  for (const [index, delayMinutes] of WEBHOOK_RETRY_MINUTES.entries()) {
    if (index > 0 && params.sleep !== undefined) await params.sleep(delayMinutes * 60_000);
    const timestamp = Math.floor((params.nowMs + delayMinutes * 60_000) / 1000);
    const result = await postSignedWebhook({
      url: params.url,
      allowlist: params.allowlist,
      secret: params.secret,
      body,
      nowMs: timestamp * 1000,
      ...(params.fetchImpl === undefined ? {} : { fetchImpl: params.fetchImpl }),
      ...(params.resolve === undefined ? {} : { resolve: params.resolve }),
    });
    attempts.push({
      attempt: index + 1,
      delayMinutes,
      status: result.status,
      ok: result.ok,
      ...(result.errorCode === undefined ? {} : { errorCode: result.errorCode }),
    });
    if (result.ok) break;
  }
  return attempts;
}

export const ADAPTERS: Readonly<Record<ProviderId, ProviderAdapter>> = {
  slack: new SlackAdapter(),
  github: new GitHubAdapter(),
  http: new HttpIntegrationAdapter(),
  webhook_out: new WebhookOutAdapter(),
};

export function getAdapter(providerId: ProviderId): ProviderAdapter {
  return ADAPTERS[providerId];
}
