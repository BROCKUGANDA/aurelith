"use client";

/** Typed transport for the server-owned, versioned organization policy. */
import { z } from "zod";
import { callFunction } from "@/lib/firebase/functions";
import { AurelithError } from "@/lib/domain/errors";

const policySchema = z.object({
  schemaVersion: z.literal(1),
  enabled: z.boolean(),
  requireMfa: z.boolean().optional(),
  allowedModes: z.array(z.enum(["local", "cloud", "hybrid"])).min(1).max(3),
  allowedProviders: z.array(z.enum(["local", "firebase-ai-logic"])).min(1).max(2),
  allowedModels: z.array(z.string().trim().min(1).max(128)).max(200),
  dataResidency: z.enum(["any", "local", "us", "eu"]),
  retentionDays: z.number().int().min(7).max(365),
}).strict();
export type OrganizationPolicy = z.infer<typeof policySchema>;

const recordSchema = z.object({
  orgId: z.string(),
  schemaVersion: z.number(),
  version: z.number().int().nonnegative(),
  policy: policySchema,
  publishedVersion: z.number().int().nonnegative().nullable(),
  publishedPolicy: policySchema.nullable(),
  updatedAtMs: z.number(),
  publishedAtMs: z.number().nullable(),
}).passthrough();
export type OrganizationPolicyRecord = z.infer<typeof recordSchema>;
const writeResultSchema = z.object({
  orgId: z.string(), version: z.number().int().positive(), policy: policySchema,
  publishedVersion: z.number().int().positive().nullable(),
}).passthrough();
export type PolicyWriteResult = z.infer<typeof writeResultSchema>;

function parse<T>(schema: z.ZodType<T>, value: unknown, operation: string): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new AurelithError("INTERNAL_ERROR", { context: { reason: "policy_response_shape", operation } });
  }
  return result.data;
}

export async function getOrganizationPolicy(orgId: string): Promise<OrganizationPolicyRecord> {
  return parse(recordSchema, await callFunction("getOrganizationPolicy", { orgId }), "getOrganizationPolicy");
}

export async function writeOrganizationPolicy(input: {
  readonly orgId: string;
  readonly expectedVersion: number;
  readonly policy: OrganizationPolicy;
}): Promise<PolicyWriteResult> {
  return parse(writeResultSchema, await callFunction("writeOrganizationPolicy", input), "writeOrganizationPolicy");
}

export async function publishOrganizationPolicy(input: {
  readonly orgId: string;
  readonly expectedVersion: number;
}): Promise<PolicyWriteResult> {
  return parse(writeResultSchema, await callFunction("publishOrganizationPolicy", input), "publishOrganizationPolicy");
}
