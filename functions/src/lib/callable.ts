/**
 * Callable wrapper: one place where auth, App Check, correlation ids, input
 * parsing and error translation happen. Handlers below it receive a fully
 * resolved `CallContext` and can only fail through the error taxonomy.
 */

import {
  onCall,
  HttpsError,
  type CallableFunction,
  type CallableRequest,
} from "firebase-functions/v2/https";
import type { z } from "zod";
import { FUNCTIONS_REGION } from "../config";
import { loadConfig } from "../config";
import { assertAppCheck, resolveCaller, type Caller } from "./authz";
import { createFirestoreAuthzSource } from "./authz-firestore";
import type { AuthzDataSource } from "./authz";
import {
  AurelithError,
  ConfigurationError,
  newCorrelationId,
  redactForLog,
  toAurelithError,
  type WireError,
} from "./errors";
import { parseWithSchema } from "./validation";
import { assertOrganizationMfa } from "./mfa";

export interface CallContext<T> {
  readonly caller: Caller;
  readonly data: T;
  readonly correlationId: string;
  readonly ip: string | undefined;
  readonly appCheckAppId: string | undefined;
  /** Injected so handlers stay testable and one request reads one snapshot set. */
  readonly authz: AuthzDataSource;
  readonly nowMs: number;
}

export interface CallableConfig {
  /** When true, module-level toast: caller must hold platformAdmin. */
  readonly platformAdminOnly?: boolean;
  /** Consume the App Check token once (high-value operations). */
  readonly consumeAppCheckToken?: boolean;
  readonly timeoutSeconds?: number;
  readonly memory?: "256MiB" | "512MiB" | "1GiB" | "2GiB";
  /**
   * Explicitly allow a missing Firebase auth context (SSO login endpoints). The
   * handler receives an anonymous caller with no memberships; authorization must
   * come from the flow's own state and verification, never from this caller.
   */
  readonly allowUnauthenticated?: boolean;
  /**
   * Account-recovery callables only (cancel a pending deletion): resolve a
   * `pendingDeletion` profile instead of blocking it. Never set this on a
   * callable that reads or writes tenant data.
   */
  readonly allowPendingDeletion?: boolean;
}

/**
 * App Check enforcement, resolved from the validated config — the same value
 * that gates boot in `config.ts` (production defaults to enforced and refuses
 * `AURELITH_ENFORCE_APP_CHECK="false"`).
 *
 * Resolution order:
 *   1. `loadConfig().enforceAppCheck` (validated, memoized, single source);
 *   2. if the config cannot be read, `AURELITH_ENV === "production"` ⇒ enforced
 *      (fail closed, logged) and every other environment ⇒ not enforced.
 *
 * Raw `AURELITH_ENFORCE_APP_CHECK` is never read here, so deployment cannot
 * diverge from the documented/validated default.
 */
export function resolveAppCheckEnforcement(): boolean {
  try {
    return loadConfig().enforceAppCheck;
  } catch (error) {
    const production = process.env["AURELITH_ENV"] === "production";
    if (production) {
      console.error(
        JSON.stringify({
          severity: "ERROR",
          message: "app_check_enforcement_fail_closed",
          reason: "config_unavailable",
          enforced: true,
          error: error instanceof Error ? error.message : typeof error,
        }),
      );
    }
    return production;
  }
}

function allowedOrigins(): string[] | undefined {
  const raw = process.env["AURELITH_ALLOWED_ORIGINS"];
  if (raw === undefined || raw.trim() === "") return undefined;
  return raw
    .split(",")
    .map((origin) => origin.trim())
    .filter((origin) => origin.length > 0);
}

const CORRELATION_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;

function resolveCorrelationId(request: CallableRequest<unknown>): string {
  const header = request.rawRequest.header("x-correlation-id");
  if (typeof header === "string" && CORRELATION_PATTERN.test(header)) return header;
  return newCorrelationId();
}

function callerIp(request: CallableRequest<unknown>): string | undefined {
  const forwarded = request.rawRequest.header("x-forwarded-for");
  if (typeof forwarded === "string" && forwarded.trim() !== "") {
    const first = forwarded.split(",")[0];
    return first?.trim();
  }
  return request.rawRequest.ip ?? undefined;
}

function claimsFromRequest(request: CallableRequest<unknown>): {
  uid: string;
  email?: string;
  emailVerified?: boolean;
  platformAdmin?: boolean;
  mfa?: boolean;
  authTime?: number;
} {
  const auth = request.auth;
  if (auth === undefined) {
    throw new AurelithError("AUTH_REQUIRED");
  }
  const token = auth.token;
  const claims: Record<string, unknown> = Object.fromEntries(Object.entries(token));

  const email = claims["email"];
  const emailVerified = claims["email_verified"];
  const platformAdmin = claims["platformAdmin"];
  const authTime = claims["auth_time"];
  const firebaseClaims = claims["firebase"];
  const secondFactor =
    typeof firebaseClaims === "object" &&
    firebaseClaims !== null &&
    "sign_in_second_factor" in firebaseClaims
      ? firebaseClaims.sign_in_second_factor
      : undefined;

  return {
    uid: auth.uid,
    ...(typeof email === "string" ? { email } : {}),
    ...(typeof emailVerified === "boolean" ? { emailVerified } : {}),
    // Only the literal boolean `true` counts; strings/1 are ignored.
    ...(platformAdmin === true ? { platformAdmin: true } : {}),
    ...(typeof secondFactor === "string" ? { mfa: true } : {}),
    ...(typeof authTime === "number" ? { authTime: authTime * 1000 } : {}),
  };
}

function toHttpsError(error: unknown, correlationId: string): HttpsError {
  if (error instanceof ConfigurationError) {
    // Server-side misconfiguration: the caller must not see the variable name.
    console.error(
      JSON.stringify({
        severity: "ERROR",
        message: "configuration_error",
        variable: error.variable,
        reason: error.reason,
        correlationId,
      }),
    );
    const wire: WireError = {
      code: "INTERNAL_ERROR",
      message: "Server is not configured for this operation.",
      recovery: "contact_support",
      retryable: false,
      correlationId,
    };
    return new HttpsError("internal", wire.message, wire);
  }

  const normalized = toAurelithError(error);
  const wire = normalized.toWire(correlationId);
  if (normalized.code === "INTERNAL_ERROR") {
    console.error(
      JSON.stringify({
        severity: "ERROR",
        message: "unhandled_error",
        correlationId,
        error:
          normalized.cause instanceof Error
            ? {
                name: normalized.cause.name,
                message: redactForLog(normalized.cause.message),
              }
            : { name: typeof normalized.cause },
      }),
    );
  }
  // gRPC status subset accepted by HttpsError.
  return new HttpsError(normalized.grpcStatus, wire.message, wire);
}

/** Concrete, named contract for every exported callable in this package. */
export type AurelithCallable = CallableFunction<unknown, Promise<unknown>, unknown>;

export function defineCallable<TSchema extends z.ZodTypeAny, TResult>(
  config: CallableConfig,
  schema: TSchema,
  handler: (context: CallContext<z.infer<TSchema>>) => Promise<TResult>,
): AurelithCallable {
  const appCheckEnforced = resolveAppCheckEnforcement();
  const options = {
    region: FUNCTIONS_REGION,
    enforceAppCheck: appCheckEnforced,
    consumeAppCheckToken: config.consumeAppCheckToken ?? false,
    cors: allowedOrigins(),
    ...(config.timeoutSeconds === undefined ? {} : { timeoutSeconds: config.timeoutSeconds }),
    ...(config.memory === undefined ? {} : { memory: config.memory }),
  };

  return onCall<unknown, Promise<unknown>, unknown>(
    options,
    async (request: CallableRequest<unknown>): Promise<unknown> => {
    const correlationId = resolveCorrelationId(request);
    try {
      const authz = createFirestoreAuthzSource();
      const anonymous = request.auth === undefined && config.allowUnauthenticated === true;
      const caller = anonymous
        ? {
            uid: "anonymous",
            emailVerified: false,
            platformAdmin: false,
            mfa: false,
            memberships: new Map(),
            roles: new Map(),
            permissions: new Map(),
          }
        : await resolveCaller(claimsFromRequest(request), authz, {
            allowPendingDeletion: config.allowPendingDeletion === true,
          });

      // Defence in depth: the onCall option is the platform gate; re-resolve the
      // validated value per request so config injected after module import still
      // applies and a tightened value can never be bypassed.
      assertAppCheck(request.app, resolveAppCheckEnforcement());

      if (config.platformAdminOnly === true) {
        if (!caller.platformAdmin) {
          throw new AurelithError("AUTH_DENIED", undefined, { reason: "platform_admin_required" });
        }
      }

      const data = parseWithSchema(schema, request.data, "input");
      const nowMs = Date.now();
      if (!anonymous && typeof data === "object" && data !== null && "orgId" in data &&
           typeof data.orgId === "string") {
        await assertOrganizationMfa(caller, data.orgId, nowMs);
      }

      return await handler({
        caller,
        data,
        correlationId,
        ip: callerIp(request),
        appCheckAppId: request.app?.appId,
        authz,
        nowMs,
      });
    } catch (error) {
      throw toHttpsError(error, correlationId);
    }
  });
}

/** Exposed for tests: same translation path the runtime uses. */
export function translateForTest(error: unknown, correlationId = "test-correlation-id"): HttpsError {
  return toHttpsError(error, correlationId);
}
