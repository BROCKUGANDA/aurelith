"use client";

import { z } from "zod";
import { AurelithError, toAurelithError } from "@/lib/domain/errors";
import type { Result } from "@/lib/domain/schemas/common";
import { getOrgDocument } from "@/lib/data/firestore-io";
import {
  COLLECTION_EGRESS_POLICIES,
  type CollectionEgressPolicy,
  type RetrievalResponse,
  type RetrievalResult,
} from "@/lib/data/schemas";

/**
 * Collection egress enforcement for grounded answers.
 *
 * The retrieval callable's contract (docs/API_CONTRACTS.md §5.2) is that a
 * `local-only` collection's chunks are tagged and must never reach a cloud model,
 * enforced at the inference boundary. The callable currently returns neither
 * `collectionId` nor `egress` on a chunk, so the answer path resolves the policy
 * from the org-scoped collection documents and *fails closed*: a chunk whose
 * collection (or whose collection's policy) cannot be established produces a
 * refusal, never an optimistic `allow-cloud`.
 */

/** Retrieval result after its collection's policy has been established. */
export interface EnforcedRetrievalResult extends RetrievalResult {
  readonly collectionId: string;
  readonly egress: CollectionEgressPolicy;
}

export interface EnforcedRetrievalResponse extends Omit<RetrievalResponse, "results"> {
  readonly results: readonly EnforcedRetrievalResult[];
  /** Most restrictive policy across every collection contributing chunks. */
  readonly egress: CollectionEgressPolicy;
}

/** Injectable reads so the resolver is testable without Firestore. */
export interface EgressPolicySources {
  /** collectionId of an org document, or null when it does not exist. */
  collectionIdForDocument(orgId: string, documentId: string): Promise<string | null>;
  /** Stored egressPolicy of an org collection, or null when it does not exist. */
  egressPolicyForCollection(
    orgId: string,
    collectionId: string,
  ): Promise<CollectionEgressPolicy | null>;
}

/** Deliberately no default: a collection without the field is unresolvable. */
const documentCollectionSchema = z.object({ collectionId: z.string().min(1) });
const collectionEgressSchema = z.object({ egressPolicy: z.enum(COLLECTION_EGRESS_POLICIES) });

/** Rule-allowed org reads; `getOrgDocument` applies the tenant guard itself. */
export const firestoreEgressSources: EgressPolicySources = {
  async collectionIdForDocument(orgId, documentId) {
    const document = await getOrgDocument<{ collectionId: string }>({
      orgId,
      collectionPath: "documents",
      id: documentId,
      schema: documentCollectionSchema,
      schemaName: "documents.egress",
    });
    return document?.collectionId ?? null;
  },
  async egressPolicyForCollection(orgId, collectionId) {
    const collection = await getOrgDocument<{ egressPolicy: CollectionEgressPolicy }>({
      orgId,
      collectionPath: "collections",
      id: collectionId,
      schema: collectionEgressSchema,
      schemaName: "collections.egress",
    });
    return collection?.egressPolicy ?? null;
  },
};

/** Context reason carried by the refusal, readable by the UI. */
export const EGRESS_UNRESOLVED_REASON = "collection_egress_unresolved";

function unresolved(
  context: Record<string, string | number | null>,
  cause?: unknown,
): AurelithError {
  return new AurelithError("AUTH_DENIED", {
    context: { reason: EGRESS_UNRESOLVED_REASON, ...context },
    ...(cause === undefined ? {} : { cause }),
  });
}

function unique(values: readonly string[]): string[] {
  return [...new Set(values)];
}

/**
 * Annotates every chunk with the policy of the collection it came from and the
 * single policy the answer path must honour. Any unresolvable policy, unreadable
 * document or unreadable collection is a refusal (`AUTH_DENIED`), not a guess.
 */
export async function resolveRetrievalEgress(
  input: { readonly orgId: string; readonly response: RetrievalResponse },
  sources: EgressPolicySources = firestoreEgressSources,
): Promise<Result<EnforcedRetrievalResponse>> {
  const { orgId, response } = input;

  if (response.results.length === 0) {
    // No chunks means nothing to send anywhere; local-only is the safe default
    // if a future caller ignores that and asks anyway.
    return { ok: true, value: { ...response, results: [], egress: "local-only" } };
  }

  try {
    // 1. Every contributing document must map to one collection. The wire's
    // `collectionId`, when present, is a claim to verify — never the authority.
    const documentLookups = await Promise.all(
      unique(response.results.map((result) => result.documentId)).map(async (documentId) => {
        const collectionId = await sources.collectionIdForDocument(orgId, documentId);
        return { documentId, collectionId } as const;
      }),
    );
    const collectionIdByDocument = new Map<string, string>();
    for (const lookup of documentLookups) {
      if (lookup.collectionId === null) {
        return {
          ok: false,
          error: unresolved({ stage: "collection_id", documentId: lookup.documentId }),
        };
      }
      collectionIdByDocument.set(lookup.documentId, lookup.collectionId);
    }

    for (const result of response.results) {
      const stored = collectionIdByDocument.get(result.documentId);
      if (
        stored !== undefined &&
        result.collectionId !== undefined &&
        result.collectionId !== stored
      ) {
        return {
          ok: false,
          error: unresolved({
            stage: "collection_mismatch",
            documentId: result.documentId,
            collectionId: stored,
          }),
        };
      }
    }

    // 2. Every contributing collection must expose a policy.
    const collectionIds = unique([...collectionIdByDocument.values()]);

    const policyLookups = await Promise.all(
      collectionIds.map(async (collectionId) => {
        const policy = await sources.egressPolicyForCollection(orgId, collectionId);
        return { collectionId, policy } as const;
      }),
    );
    const policyByCollection = new Map<string, CollectionEgressPolicy>();
    for (const lookup of policyLookups) {
      if (lookup.policy === null) {
        return {
          ok: false,
          error: unresolved({ stage: "egress_policy", collectionId: lookup.collectionId }),
        };
      }
      policyByCollection.set(lookup.collectionId, lookup.policy);
    }

    // 3. Annotate. A chunk tag is authoritative but never more permissive than
    // the collection document; either saying `local-only` wins.
    const results: EnforcedRetrievalResult[] = [];
    for (const result of response.results) {
      const collectionId = collectionIdByDocument.get(result.documentId);
      if (collectionId === undefined) {
        return {
          ok: false,
          error: unresolved({ stage: "collection_id", documentId: result.documentId }),
        };
      }
      const policy = policyByCollection.get(collectionId);
      if (policy === undefined) {
        return { ok: false, error: unresolved({ stage: "egress_policy", collectionId }) };
      }
      results.push({
        ...result,
        collectionId,
        egress:
          policy === "local-only" || result.egress === "local-only" ? "local-only" : "allow-cloud",
      });
    }

    return {
      ok: true,
      value: {
        ...response,
        results,
        egress: results.some((result) => result.egress === "local-only")
          ? "local-only"
          : "allow-cloud",
      },
    };
  } catch (error) {
    return {
      ok: false,
      error: unresolved(
        { stage: "read" },
        toAurelithError(error, { context: { operation: "knowledge.egress" } }),
      ),
    };
  }
}
