/* eslint-disable react-hooks/set-state-in-effect -- one-shot OAuth completion:
 * the effect sets status from the server response and from preflight checks; it
 * runs once per callback URL, not per render, and there is no external system to
 * subscribe to. */
"use client";

/**
 * OAuth redirect landing.
 *
 * The provider returns here with `code` + `state`. `beginIntegrationConnect`
 * stashed `{providerId}` in localStorage keyed by the state (the state document
 * itself is server-only), so this page can call `completeIntegrationCallback`
 * with the exact provider and the state it minted. The result shown is the
 * callable's response, never an optimistic flag.
 */

import { Suspense, useEffect, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { PageHeader } from "@/components/shell/page-header";
import { Card, CardContent, CardDescription, CardHeader, CardTitle, Skeleton } from "@/components/ui";
import { toAurelithError } from "@/lib/domain/errors";
import { useOrgContext } from "@/lib/data/hooks";
import {
  ADMIN_BACKEND_CONFIGURED,
  completeIntegration,
  type IntegrationProvider,
} from "@/lib/data/organization-repo";

const STASH_PREFIX = "aurelith.integration.state.";

function CallbackInner() {
  const params = useSearchParams();
  const { context } = useOrgContext();
  const [status, setStatus] = useState<"working" | "done" | "error">("working");
  const [detail, setDetail] = useState<string>("Completing the connection…");

  useEffect(() => {
    if (!ADMIN_BACKEND_CONFIGURED) {
      setStatus("error");
      setDetail("No Firebase project is configured; the callback cannot be completed.");
      return;
    }
    if (context === null) return;
    const code = params.get("code");
    const state = params.get("state");
    if (code === null || state === null) {
      setStatus("error");
      setDetail(
        "This URL is missing `code` or `state`. It is only meaningful as a provider redirect target.",
      );
      return;
    }
    const stashKey = `${STASH_PREFIX}${state}`;
    const stashed = window.localStorage.getItem(stashKey);
    window.localStorage.removeItem(stashKey);
    if (stashed === null) {
      setStatus("error");
      setDetail(
        "No stored provider for this state in this browser. Start the connection from Integrations in this browser so the state/provider pair is known; nothing was completed.",
      );
      return;
    }
    let providerId: IntegrationProvider | null = null;
    try {
      const parsed: unknown = JSON.parse(stashed);
      if (
        typeof parsed === "object" &&
        parsed !== null &&
        ["slack", "github", "http", "webhook_out"].includes(String(Reflect.get(parsed, "providerId")))
      ) {
        providerId = Reflect.get(parsed, "providerId") as IntegrationProvider;
      }
    } catch {
      providerId = null;
    }
    if (providerId === null) {
      setStatus("error");
      setDetail("The stored provider id is not one of the four connectors; nothing was completed.");
      return;
    }
    void completeIntegration({
      orgId: context.orgId,
      providerId,
      state,
      code,
      config: {},
    })
      .then((result) => {
        setStatus("done");
        setDetail(
          `Connected${result.integrationId === null ? "" : ` as ${result.integrationId}`}. The server recorded the secret and the bound identity.`,
        );
      })
      .catch((caught: unknown) => {
        const normalized = toAurelithError(caught, { context: { operation: "completeIntegrationCallback" } });
        setStatus("error");
        setDetail(`${normalized.definition.explanation} ${normalized.recovery}`.trim());
      });
  }, [context, params]);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader title="Finish connection" description="Provider redirect callback." />
      <Card>
        <CardHeader>
          <CardTitle>
            {status === "working" ? "Completing" : status === "done" ? "Connected" : "Not completed"}
          </CardTitle>
          <CardDescription>
            The provider code is exchanged server-side; the token goes to Secret Manager and only
            <code> hasSecret</code> is readable afterwards.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <p role={status === "error" ? "alert" : "status"} className="text-body-sm">
            {detail}
          </p>
          <Link href="/app/integrations" className="text-body-sm underline underline-offset-2">
            Back to connections
          </Link>
        </CardContent>
      </Card>
    </div>
  );
}

export default function IntegrationCallbackPage() {
  return (
    <Suspense fallback={<Skeleton className="h-40 w-full" />}>
      <CallbackInner />
    </Suspense>
  );
}
