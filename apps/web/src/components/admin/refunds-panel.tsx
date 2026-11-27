"use client";

import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { callFunction } from "@/lib/firebase/functions";

export interface AdminRefundRequest {
  readonly requestId: string;
  readonly kind: "fiat" | "crypto" | "unknown";
  readonly orgId: string | null;
  readonly paymentId: string | null;
  readonly amountMinor: number | null;
  readonly currency: string | null;
  readonly reason: string | null;
  readonly destination: string | null;
  readonly status: string;
  readonly requestedBy: string | null;
  readonly decidedBy: string | null;
  readonly decision: "approve" | "deny" | null;
  readonly note: string | null;
  readonly providerRefundId: string | null;
  readonly createdAtMs: number | null;
  readonly updatedAtMs: number | null;
  readonly decidedAtMs: number | null;
}

interface RefundPage {
  readonly requests: readonly AdminRefundRequest[];
  readonly nextCursor: string | null;
}

interface ListRefundInput {
  readonly kind?: "fiat" | "crypto";
  readonly status?: string;
  readonly limit: number;
  readonly cursor?: string;
}

const REFUND_STATUSES = ["requested", "processing", "denied", "submitted", "approved_for_treasury", "pending", "succeeded", "failed", "canceled"] as const;

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : "The refund operation could not be completed.";
}

function statusText(request: AdminRefundRequest): string {
  switch (request.status) {
    case "requested":
      return "Awaiting a platform decision.";
    case "processing":
      return "Fiat provider request is processing; completion is not confirmed.";
    case "approved_for_treasury":
      return "Authorized for treasury execution. No on-chain transfer is claimed.";
    case "denied":
      return "Denied by a platform administrator.";
    case "succeeded":
      return "The refund is marked succeeded.";
    case "failed":
      return "The refund is marked failed; no successful refund is claimed.";
    case "submitted":
    case "pending":
      return "Submitted to the provider; completion is not confirmed.";
    case "canceled":
      return "The refund is marked canceled.";
    default:
      return `Status: ${request.status}.`;
  }
}

function amountText(request: AdminRefundRequest): string {
  if (request.amountMinor === null) return "Amount unavailable";
  return `${request.currency ?? "Currency unknown"} ${(request.amountMinor / 100).toFixed(2)}`;
}

export function RefundsPanel() {
  const queryClient = useQueryClient();
  const [kind, setKind] = useState<"" | "fiat" | "crypto">("");
  const [status, setStatus] = useState("");
  const [cursor, setCursor] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const refunds = useQuery({
    queryKey: ["admin", "refunds", kind, status, cursor],
    queryFn: async (): Promise<RefundPage> => {
      const input: ListRefundInput = {
        limit: 25,
        ...(kind === "" ? {} : { kind }),
        ...(status === "" ? {} : { status }),
        ...(cursor === null ? {} : { cursor }),
      };
      return callFunction<ListRefundInput, RefundPage>("listRefundRequests", input);
    },
  });
  const requests = refunds.data?.requests ?? [];
  const nextCursor = refunds.data?.nextCursor ?? null;
  const loading = refunds.isFetching;
  const error = refunds.isError ? errorText(refunds.error) : null;

  const decide = async (request: AdminRefundRequest, decision: "approve" | "deny"): Promise<void> => {
    const operation = `${request.requestId}:${decision}`;
    setBusy(operation);
    setNotice(null);
    const payload = { orgId: request.orgId, requestId: request.requestId, decision };
    try {
      if (request.orgId === null) throw new Error("This request has no valid organization and cannot be decided.");
      if (request.kind === "fiat") {
        const result = await callFunction<typeof payload, { status: string }>("approveFiatRefund", payload);
        setNotice({ tone: "ok", text: `Fiat refund decision recorded. Provider status: ${result.status}.` });
      } else if (request.kind === "crypto") {
        const result = await callFunction<typeof payload, { status: string }>("approveCryptoRefund", payload);
        setNotice({
          tone: "ok",
          text: result.status === "approved_for_treasury"
            ? "Treasury execution authorized. No on-chain transfer is claimed."
            : `Crypto refund decision recorded: ${result.status}.`,
        });
      } else {
        throw new Error("This request has an unknown kind and cannot be decided.");
      }
      await queryClient.invalidateQueries({ queryKey: ["admin", "refunds"] });
    } catch (caught) {
      setNotice({ tone: "error", text: errorText(caught) });
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="flex flex-col gap-4" aria-labelledby="refunds-heading">
      <div>
        <h2 id="refunds-heading" className="text-lg font-semibold text-ink">Refund requests</h2>
        <p className="text-body-sm text-ink-muted">Platform decisions are recorded by the server. Crypto approval authorizes treasury execution only.</p>
      </div>

      <div className="flex flex-wrap gap-3">
        <label className="flex flex-col gap-1 text-body-sm">
          <span className="text-ink-muted">Kind</span>
          <select value={kind} onChange={(event) => { setKind(event.target.value as "" | "fiat" | "crypto"); setCursor(null); }} className="h-9 rounded-md border border-line bg-input px-2">
            <option value="">All kinds</option>
            <option value="fiat">Fiat</option>
            <option value="crypto">Crypto</option>
          </select>
        </label>
        <label className="flex flex-col gap-1 text-body-sm">
          <span className="text-ink-muted">Status</span>
          <select value={status} onChange={(event) => { setStatus(event.target.value); setCursor(null); }} className="h-9 rounded-md border border-line bg-input px-2">
            <option value="">All statuses</option>
            {REFUND_STATUSES.map((value) => <option key={value} value={value}>{value}</option>)}
          </select>
        </label>
      </div>

      {loading ? <p role="status" className="rounded-md border border-line bg-surface-secondary p-4 text-body-sm">Loading refund requests…</p> : null}
      {error !== null ? (
        <div role="alert" className="rounded-md border border-danger bg-surface-secondary p-4">
          <p className="text-body-sm">{error}</p>
          <Button className="mt-2" size="sm" variant="secondary" onClick={() => void refunds.refetch()}>Retry</Button>
        </div>
      ) : null}
      {notice !== null ? (
        <p role={notice.tone === "error" ? "alert" : "status"} className="rounded-md border border-line bg-surface-secondary p-3 text-body-sm">{notice.text}</p>
      ) : null}
      {!loading && error === null && refunds.isSuccess && requests.length === 0 ? (
        <div className="rounded-md border border-line bg-surface-secondary p-6 text-center">
          <p className="font-medium text-ink">No refund requests</p>
          <p className="mt-1 text-body-sm text-ink-muted">No request matches the selected filters.</p>
        </div>
      ) : null}

      <ul className="flex flex-col gap-3">
        {requests.map((request) => {
          const pending = request.status === "requested" && (request.kind === "fiat" || request.kind === "crypto");
          return (
            <li key={request.requestId} className="rounded-md border border-line bg-surface p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="font-medium text-ink">{request.requestId}</p>
                  <p className="text-body-sm text-ink-muted">{request.kind} · {request.orgId ?? "Organization unknown"} · {amountText(request)}</p>
                </div>
                <span className="rounded-sm border border-line px-2 py-1 text-label text-ink-secondary">{request.status}</span>
              </div>
              <p className="mt-3 text-body-sm text-ink">{statusText(request)}</p>
              <p className="mt-1 text-body-sm text-ink-muted">Reason: {request.reason ?? "Not provided"}</p>
              {request.kind === "crypto" && request.destination !== null ? <p className="mt-1 break-all text-body-sm text-ink-muted">Destination: {request.destination}</p> : null}
              {pending ? (
                <div className="mt-3 flex gap-2">
                  <Button
                    size="sm"
                    loading={busy === `${request.requestId}:approve`}
                    disabled={busy !== null}
                    aria-label={`Approve ${request.kind} refund`}
                    onClick={() => void decide(request, "approve")}
                  >
                    Approve
                  </Button>
                  <Button
                    size="sm"
                    variant="destructive"
                    loading={busy === `${request.requestId}:deny`}
                    disabled={busy !== null}
                    aria-label={`Deny ${request.kind} refund`}
                    onClick={() => void decide(request, "deny")}
                  >
                    Deny
                  </Button>
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>

      {nextCursor !== null && !loading && error === null ? (
        <Button variant="secondary" className="self-start" onClick={() => setCursor(nextCursor)}>Next page</Button>
      ) : null}
    </section>
  );
}
