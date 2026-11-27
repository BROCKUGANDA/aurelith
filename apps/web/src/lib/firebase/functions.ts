import { getFunctions, httpsCallable, type Functions } from "firebase/functions";
import { z } from "zod";
import { AurelithError, isAurelithError, isErrorCode, toAurelithError } from "@/lib/domain/errors";
import { getFirebaseApp } from "./client";
import { isFirebaseConfigured, functionsRegion } from "./config";

let functionsClient: Functions | null = null;

export function getFunctionsClient(): Functions {
  if (!isFirebaseConfigured) {
    throw new AurelithError("INTERNAL_ERROR", {
      context: { reason: "firebase_not_configured", surface: "functions" },
    });
  }
  functionsClient ??= getFunctions(getFirebaseApp(), functionsRegion);
  return functionsClient;
}

/** The backend ships `WireError` in `HttpsError.details` (functions/src/lib/errors.ts). */
const wireErrorSchema = z.object({
  code: z.string().max(64),
  message: z.string().max(500).optional(),
  recovery: z.string().max(64).optional(),
  retryable: z.boolean().optional(),
  correlationId: z.string().max(128).optional(),
});

type WireErrorDetails = z.infer<typeof wireErrorSchema>;

function readWireError(error: unknown): WireErrorDetails | null {
  if (typeof error !== "object" || error === null) return null;
  const parsed = wireErrorSchema.safeParse(Reflect.get(error, "details"));
  return parsed.success ? parsed.data : null;
}

/**
 * Single callable transport. Server taxonomy codes are preserved end-to-end so
 * the UI renders the same explanation and recovery the backend decided on.
 */
export async function callFunction<Request, Response>(
  name: string,
  data: Request,
): Promise<Response> {
  const callable = httpsCallable<Request, Response>(getFunctionsClient(), name);

  try {
    const result = await callable(data);
    return result.data;
  } catch (error) {
    if (isAurelithError(error)) throw error;

    const wire = readWireError(error);
    const wireCode = typeof wire?.code === "string" ? wire.code : null;
    if (wireCode !== null && isErrorCode(wireCode)) {
      throw new AurelithError(wireCode, {
        cause: error,
        context: {
          operation: name,
          serverMessage: typeof wire?.message === "string" ? wire.message : null,
          correlationId: typeof wire?.correlationId === "string" ? wire.correlationId : null,
        },
        ...(typeof wire?.correlationId === "string"
          ? { correlationId: wire.correlationId }
          : {}),
      });
    }

    throw toAurelithError(error, { context: { operation: name } });
  }
}

export function resetFunctionsClient(): void {
  functionsClient = null;
}
