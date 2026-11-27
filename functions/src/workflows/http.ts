/**
 * Outbound HTTP for `integration.http`, with SSRF defences.
 *
 * Policy:
 *   - https only, port 443, no embedded credentials, no fragments;
 *   - the host must match the integration document's allowlist (exact host or
 *     `.suffix` entry);
 *   - DNS is resolved and EVERY address must be public: loopback, private,
 *     link-local, CGNAT, multicast, documentation, and cloud-metadata addresses
 *     (169.254.169.254, fd00:ec2::254) are rejected — including IPv4-mapped IPv6;
 *   - redirects are followed at most twice, and each hop is re-validated against
 *     the same allowlist and IP rules;
 *   - 15 s timeout and a 2 MiB response cap; the body is never logged.
 *
 * The resolver is injectable so the SSRF matrix is unit-testable without DNS.
 */

import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";
import { AurelithError, redactForLog } from "../lib/errors";

export const HTTP_TIMEOUT_MS = 15_000;
export const HTTP_MAX_BYTES = 2 * 1024 * 1024;
export const HTTP_MAX_REDIRECTS = 2;

export type HostResolver = (hostname: string) => Promise<readonly string[]>;

export const defaultResolver: HostResolver = async (hostname) => {
  const results = await dnsLookup(hostname, { all: true, verbatim: true });
  return results.map((entry) => entry.address);
};

function ipv4IsPrivate(address: string): boolean {
  const parts = address.split(".").map((part) => Number(part));
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return true; // unparseable → treat as unsafe
  }
  const [a = 0, b = 0] = parts;
  if (a === 0) return true; // "this" network
  if (a === 10) return true; // 10/8
  if (a === 127) return true; // loopback
  if (a === 169 && b === 254) return true; // link-local + cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16/12
  if (a === 192 && b === 168) return true; // 192.168/16
  if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64/10
  if (a === 192 && b === 0 && parts[2] === 0) return true; // 192.0.0/24
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a >= 224) return true; // multicast + reserved + broadcast
  return false;
}

function ipv6IsPrivate(address: string): boolean {
  const normalized = address.toLowerCase().split("%")[0] ?? "";
  // IPv4-mapped with a dotted tail ("::ffff:127.0.0.1") is a v4 address.
  const dotted = /^::(?:ffff:)?(\d{1,3}(?:\.\d{1,3}){3})$/.exec(normalized);
  if (dotted !== null) return ipv4IsPrivate(dotted[1] ?? "0.0.0.0");
  if (normalized === "::" || normalized === "::1") return true;
  if (normalized.startsWith("fe80")) return true; // link-local
  if (normalized.startsWith("fc") || normalized.startsWith("fd")) return true; // unique local
  if (normalized.startsWith("ff")) return true; // multicast
  if (normalized.startsWith("64:ff9b")) return true; // NAT64 well-known
  if (normalized.startsWith("2001:db8")) return true; // documentation
  if (normalized === "fd00:ec2::254") return true; // AWS metadata (v6)
  // IPv4-mapped (::ffff:a.b.c.d) and IPv4-compatible (::a.b.c.d)
  const mapped = /^::(?:ffff:)?([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(normalized);
  if (mapped !== null) {
    const high = Number.parseInt(mapped[1] ?? "0", 16);
    const low = Number.parseInt(mapped[2] ?? "0", 16);
    const ipv4 = `${(high >> 8) & 0xff}.${high & 0xff}.${(low >> 8) & 0xff}.${low & 0xff}`;
    return ipv4IsPrivate(ipv4);
  }
  return false;
}

export function isPrivateAddress(address: string): boolean {
  const version = isIP(address);
  if (version === 4) return ipv4IsPrivate(address);
  if (version === 6) return ipv6IsPrivate(address);
  return true; // not an IP → unsafe
}

export function hostAllowed(hostname: string, allowlist: readonly string[]): boolean {
  const host = hostname.toLowerCase();
  return allowlist.some((entry) => {
    const allowed = entry.trim().toLowerCase();
    if (allowed === "") return false;
    if (allowed.startsWith("*.")) {
      const suffix = allowed.slice(1); // ".example.com"
      return host.endsWith(suffix) && host.length > suffix.length;
    }
    if (allowed.startsWith(".")) return host.endsWith(allowed) && host.length > allowed.length;
    return host === allowed;
  });
}

export interface SafeUrlResult {
  readonly url: URL;
  readonly addresses: readonly string[];
}

export async function assertSafeHttpUrl(params: {
  readonly url: string;
  readonly allowlist: readonly string[];
  readonly resolve?: HostResolver;
}): Promise<SafeUrlResult> {
  let parsed: URL;
  try {
    parsed = new URL(params.url);
  } catch {
    throw new AurelithError("WORKFLOW_INVALID", "Invalid URL.", { reason: "invalid_url" });
  }

  if (parsed.protocol !== "https:") {
    throw new AurelithError("WORKFLOW_INVALID", "Only https is allowed.", {
      reason: "https_required",
    });
  }
  if (parsed.port !== "" && parsed.port !== "443") {
    throw new AurelithError("WORKFLOW_INVALID", "Only port 443 is allowed.", {
      reason: "port_not_allowed",
    });
  }
  if (parsed.username !== "" || parsed.password !== "") {
    throw new AurelithError("WORKFLOW_INVALID", "URLs may not embed credentials.", {
      reason: "credentials_in_url",
    });
  }
  if (parsed.hash !== "") {
    throw new AurelithError("WORKFLOW_INVALID", "URL fragments are not allowed.", {
      reason: "fragment_not_allowed",
    });
  }
  const hostname = parsed.hostname;
  const literalVersion = isIP(hostname);
  if (literalVersion !== 0) {
    // IP literals bypass DNS, so they must pass the IP rules directly.
    if (isPrivateAddress(hostname)) {
      throw new AurelithError("WORKFLOW_INVALID", "Private or reserved address.", {
        reason: "ssrf_private_address",
        diagnostics: { address: hostname },
      });
    }
    if (!hostAllowed(hostname, params.allowlist)) {
      throw new AurelithError("WORKFLOW_INVALID", "Host is not allowlisted.", {
        reason: "host_not_allowlisted",
        diagnostics: { host: hostname },
      });
    }
    return { url: parsed, addresses: [hostname] };
  }

  if (!hostAllowed(hostname, params.allowlist)) {
    throw new AurelithError("WORKFLOW_INVALID", "Host is not allowlisted.", {
      reason: "host_not_allowlisted",
      diagnostics: { host: hostname },
    });
  }

  const resolve = params.resolve ?? defaultResolver;
  let addresses: readonly string[];
  try {
    addresses = await resolve(hostname);
  } catch {
    throw new AurelithError("NETWORK_UNAVAILABLE", undefined, { reason: "dns_lookup_failed" });
  }
  if (addresses.length === 0) {
    throw new AurelithError("NETWORK_UNAVAILABLE", undefined, { reason: "dns_no_records" });
  }
  for (const address of addresses) {
    if (isPrivateAddress(address)) {
      // DNS rebinding / metadata pivot: refuse the whole request.
      throw new AurelithError("WORKFLOW_INVALID", "Host resolves to a private address.", {
        reason: "ssrf_private_resolution",
        diagnostics: { host: hostname },
      });
    }
  }
  return { url: parsed, addresses };
}

export interface HttpNodeConfig {
  readonly method: "GET" | "POST";
  readonly url: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly body?: string;
}

export interface HttpNodeResult {
  readonly status: number;
  readonly bytes: number;
  readonly contentType: string | null;
  readonly bodySummary: string;
  readonly bodyText: string;
}

/** Performs the request with the policy above applied to every hop. */
export async function performIntegrationHttp(params: {
  readonly config: HttpNodeConfig;
  readonly allowlist: readonly string[];
  readonly resolve?: HostResolver;
  readonly fetchImpl?: typeof fetch;
  readonly timeoutMs?: number;
  readonly maxBytes?: number;
}): Promise<HttpNodeResult> {
  const fetchImpl = params.fetchImpl ?? fetch;
  const timeoutMs = params.timeoutMs ?? HTTP_TIMEOUT_MS;
  const maxBytes = params.maxBytes ?? HTTP_MAX_BYTES;

  let current = await assertSafeHttpUrl({
    url: params.config.url,
    allowlist: params.allowlist,
    ...(params.resolve === undefined ? {} : { resolve: params.resolve }),
  });

  for (let hop = 0; hop <= HTTP_MAX_REDIRECTS; hop += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(current.url.toString(), {
        method: params.config.method,
        redirect: "manual",
        headers: {
          ...(params.config.headers ?? {}),
          ...(params.config.body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(params.config.body === undefined ? {} : { body: params.config.body }),
        signal: controller.signal,
      });

      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get("location");
        if (location === null) {
          throw new AurelithError("INTEGRATION_UNAVAILABLE", undefined, {
            reason: "redirect_without_location",
          });
        }
        if (hop === HTTP_MAX_REDIRECTS) {
          throw new AurelithError("INTEGRATION_UNAVAILABLE", undefined, {
            reason: "too_many_redirects",
          });
        }
        // Re-validate the hop: allowlist + private-IP rules apply again.
        current = await assertSafeHttpUrl({
          url: new URL(location, current.url).toString(),
          allowlist: params.allowlist,
          ...(params.resolve === undefined ? {} : { resolve: params.resolve }),
        });
        continue;
      }

      const text = await response.text();
      const bytes = Buffer.byteLength(text, "utf8");
      if (bytes > maxBytes) {
        throw new AurelithError("DOCUMENT_TOO_LARGE", undefined, {
          reason: "http_response_too_large",
          diagnostics: { bytes, limit: maxBytes },
        });
      }
      return {
        status: response.status,
        bytes,
        contentType: response.headers.get("content-type"),
        // Never log or persist the body itself.
        bodySummary: `${bytes} bytes, ${response.headers.get("content-type") ?? "unknown type"}`,
        bodyText: text,
      };
    } catch (error) {
      if (error instanceof AurelithError) throw error;
      throw new AurelithError(
        "NETWORK_UNAVAILABLE",
        undefined,
        {
          reason: "http_request_failed",
          diagnostics: {
            detail: error instanceof Error ? redactForLog(error.message, 80) : "unknown",
          },
        },
        error,
      );
    } finally {
      clearTimeout(timer);
    }
  }
  throw new AurelithError("INTEGRATION_UNAVAILABLE", undefined, { reason: "too_many_redirects" });
}
