/**
 * `describeImage` — ask a vision model about an already-ingested image.
 *
 * Preconditions, all enforced server-side:
 *   - caller is an active member of `orgId`;
 *   - the org holds an active `intelligence.multimodal` entitlement;
 *   - `documents/{documentId}` exists, belongs to `orgId`, is `kind:"image"`,
 *     and its `storagePath` sits under that org's images prefix;
 *   - the image is ≤ `VISION_INLINE_MAX_BYTES` (inline base64 request).
 *
 * The provider is a real Vertex multimodal call (20 s deadline) or `disabled`
 * (surfaced as `MODEL_UNAVAILABLE`, naming the env variable in server-side
 * diagnostics). There is no canned description anywhere.
 */

import { z } from "zod";
import { Collections, defaultBucketName, getAdminStorage, getDb } from "../lib/firebase";
import { defineCallable } from "../lib/callable";
import { createFirestoreAuthzSource } from "../lib/authz-firestore";
import { findActiveEntitlement, requireMember } from "../lib/authz";
import { AurelithError, ConfigurationError } from "../lib/errors";
import { documentIdSchema } from "../lib/validation";
import { readString } from "../lib/values";
import { consumeRateLimit } from "../guards/rate-limit";
import {
  VISION_MODEL_PROVIDER_ENV,
  assertInlineImageSize,
  getVisionModelProvider,
} from "./vision";

export const MULTIMODAL_ENTITLEMENT = "intelligence.multimodal";
export const IMAGE_PATH_PATTERN = /^orgs\/([^/]+)\/images\/([^/]+)\/([^/]+)$/;

export interface DescribeImageResult {
  readonly text: string;
  readonly modelId: string;
  readonly provider: "vertex" | "disabled";
  readonly latencyMs: number;
}

async function requireMultimodalEntitlement(orgId: string, nowMs: number): Promise<void> {
  const records = await createFirestoreAuthzSource().getEntitlementsForOrg(orgId);
  const entitlement = findActiveEntitlement(records, { key: MULTIMODAL_ENTITLEMENT }, nowMs);
  if (entitlement === undefined) {
    throw new AurelithError("ENTITLEMENT_DENIED", undefined, {
      reason: "missing_intelligence_multimodal",
      diagnostics: { key: MULTIMODAL_ENTITLEMENT },
    });
  }
}

const describeSchema = z
  .object({
    orgId: documentIdSchema(),
    documentId: documentIdSchema(),
    prompt: z.string().trim().min(1).max(2_000).optional(),
  })
  .strict();

export const describeImage = defineCallable(
  { timeoutSeconds: 30, memory: "512MiB" },
  describeSchema,
  async ({ caller, data, nowMs }): Promise<DescribeImageResult> => {
    requireMember(caller, data.orgId);
    await consumeRateLimit({
      tier: "callable.write",
      uid: caller.uid,
      orgId: data.orgId,
      nowMs,
    });
    await requireMultimodalEntitlement(data.orgId, nowMs);

    const snap = await getDb().collection(Collections.documents).doc(data.documentId).get();
    if (!snap.exists) {
      throw new AurelithError("DOCUMENT_INVALID", "Document was not found.", {
        reason: "document_not_found",
      });
    }
    const documentOrgId = readString(snap.get("orgId"));
    if (documentOrgId !== data.orgId) {
      throw new AurelithError("AUTH_DENIED", "Document belongs to another tenant.", {
        reason: "org_mismatch",
      });
    }
    if (readString(snap.get("kind")) !== "image") {
      throw new AurelithError("DOCUMENT_INVALID", "Document is not an image.", {
        reason: "not_an_image",
      });
    }
    const storagePath = readString(snap.get("storagePath"));
    const contentType = readString(snap.get("contentType"));
    if (storagePath === undefined || contentType === undefined) {
      throw new AurelithError("DOCUMENT_INVALID", "Image metadata is incomplete.", {
        reason: "image_metadata_incomplete",
      });
    }
    const pathMatch = IMAGE_PATH_PATTERN.exec(storagePath);
    if (pathMatch === null || pathMatch[1] !== data.orgId) {
      throw new AurelithError("AUTH_DENIED", "Image path belongs to another tenant.", {
        reason: "org_mismatch",
      });
    }

    const file = getAdminStorage().bucket(defaultBucketName()).file(storagePath);
    let sizeBytes: number;
    try {
      const [metadata] = await file.getMetadata();
      const rawSize = metadata.size;
      sizeBytes = typeof rawSize === "number" ? rawSize : Number(rawSize);
    } catch (error) {
      throw new AurelithError("STORAGE_UNAVAILABLE", "Image could not be read.", {
        reason: "image_metadata_failed",
      }, error);
    }
    assertInlineImageSize(sizeBytes);
    const [buffer] = await file.download();

    const provider = getVisionModelProvider();
    const startedAt = Date.now();
    let description;
    try {
      description = await provider.describe({
        buffer,
        contentType,
        ...(data.prompt === undefined ? {} : { prompt: data.prompt }),
      });
    } catch (error) {
      if (error instanceof ConfigurationError) {
        // Disabled provider: the caller asked for something the deployment
        // cannot produce. Name the variable server-side, not on the wire.
        throw new AurelithError(
          "MODEL_UNAVAILABLE",
          "Image description is not configured for this deployment.",
          {
            reason: "vision_model_disabled",
            diagnostics: { variable: error.variable || VISION_MODEL_PROVIDER_ENV },
          },
        );
      }
      throw error;
    }

    return {
      text: description.text,
      modelId: description.modelId,
      provider: description.provider,
      latencyMs: Math.max(0, Date.now() - startedAt),
    };
  },
);
