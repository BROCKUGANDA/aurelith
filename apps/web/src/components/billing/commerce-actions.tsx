"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { callFunction } from "@/lib/firebase/functions";
import { AurelithError, toAurelithError } from "@/lib/domain/errors";
import { useToastStore } from "@/stores/toast-store";
import { downloadStructuredReceipt, type StructuredReceipt } from "@/lib/payments/receipt";
import { useRemoteConfigSnapshot } from "@/lib/config/remote-config";

const STRIPE_REDIRECT_ORIGINS = new Set([
  "https://checkout.stripe.com",
  "https://billing.stripe.com",
  "https://connect.stripe.com",
]);

export function resolveStripeRedirectUrl(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username !== "" || url.password !== "" || !STRIPE_REDIRECT_ORIGINS.has(url.origin)) return null;
    return url.toString();
  } catch {
    return null;
  }
}

function requireStripeRedirectUrl(value: string): string {
  const url = resolveStripeRedirectUrl(value);
  if (url === null) {
    throw new AurelithError("PAYMENT_REJECTED", { context: { reason: "stripe_redirect_rejected" } });
  }
  return url;
}

export function PortalAction({ orgId }: { orgId: string }) {
  const [pending, setPending] = useState(false);
  const toast = useToastStore((state) => state.push);
  async function open() {
    setPending(true);
    try {
      const result = await callFunction<unknown, { url: string }>("createStripePortalSession", { orgId, returnUrl: `${window.location.origin}/app/billing` });
      window.location.assign(requireStripeRedirectUrl(result.url));
    } catch (error) { const e = toAurelithError(error); toast({ title: e.definition.title, description: e.definition.recovery, variant: "error" }); }
    finally { setPending(false); }
  }
  return <Button variant="secondary" loading={pending} onClick={() => void open()}>Manage card billing</Button>;
}

export function RefundRequestAction({ orgId, paymentId: initialPaymentId = "" }: { orgId: string; paymentId?: string }) {
  const [paymentId, setPaymentId] = useState(initialPaymentId); const [amount, setAmount] = useState(""); const [reason, setReason] = useState(""); const [pending, setPending] = useState(false);
  const toast = useToastStore((state) => state.push);
  async function submit() {
    setPending(true);
    try {
      await callFunction("requestRefund", { orgId, paymentId, amountMinor: Math.round(Number(amount) * 100), reason });
      toast({ title: "Refund requested", description: "An administrator must approve it; no refund has been issued yet.", variant: "success" });
    } catch (error) { const e = toAurelithError(error); toast({ title: e.definition.title, description: e.definition.recovery, variant: "error" }); }
    finally { setPending(false); }
  }
  return <Card><CardHeader><CardTitle>Request a card refund</CardTitle></CardHeader><CardContent className="flex flex-col gap-2">
    <label>Stripe charge ID<input aria-label="Stripe charge ID" value={paymentId} onChange={(e) => setPaymentId(e.target.value)} /></label>
    <label>Amount (USD)<input aria-label="Refund amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></label>
    <label>Reason<textarea aria-label="Refund reason" value={reason} onChange={(e) => setReason(e.target.value)} /></label>
    <Button disabled={paymentId.trim().length < 3 || !Number.isFinite(Number(amount)) || Number(amount) <= 0 || reason.trim().length < 3} loading={pending} onClick={() => void submit()}>Submit request</Button>
    <p className="text-caption text-ink-muted">Requests are audited and require platform-admin approval. Submission does not mean a refund was paid.</p>
  </CardContent></Card>;
}

export function ReceiptAction({ orgId, invoiceId }: { orgId: string; invoiceId: string }) {
  const [pending, setPending] = useState(false);
  const toast = useToastStore((state) => state.push);
  async function download() {
    setPending(true);
    try { downloadStructuredReceipt(await callFunction<unknown, StructuredReceipt>("generateInvoiceReceipt", { orgId, invoiceId })); }
    catch (error) { const e = toAurelithError(error); toast({ title: e.definition.title, description: e.definition.recovery, variant: "error" }); }
    finally { setPending(false); }
  }
  return <Button variant="secondary" loading={pending} onClick={() => void download()}>Download receipt (JSON)</Button>;
}

export function CryptoRefundAction({ orgId }: { orgId: string }) {
  const [paymentId, setPaymentId] = useState(""); const [destination, setDestination] = useState(""); const [amount, setAmount] = useState(""); const [reason, setReason] = useState(""); const [pending, setPending] = useState(false);
  const toast = useToastStore((state) => state.push);
  async function submit() {
    setPending(true);
    try {
      await callFunction("requestCryptoRefund", { orgId, paymentId, destination, amountMinor: Math.round(Number(amount) * 100), currency: "USD", reason });
      toast({ title: "Crypto refund requested", description: "Treasury approval is required. No chain transfer has occurred.", variant: "success" });
    } catch (error) { const e = toAurelithError(error); toast({ title: e.definition.title, description: e.definition.recovery, variant: "error" }); }
    finally { setPending(false); }
  }
  return <Card><CardHeader><CardTitle>Request a crypto refund</CardTitle></CardHeader><CardContent className="flex flex-col gap-2">
    <label>Payment transaction ID<input aria-label="Crypto payment ID" value={paymentId} onChange={(e) => setPaymentId(e.target.value)} /></label>
    <label>Destination wallet<input aria-label="Refund destination" value={destination} onChange={(e) => setDestination(e.target.value)} /></label>
    <label>Amount (USD)<input aria-label="Crypto refund amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></label>
    <label>Reason<textarea aria-label="Crypto refund reason" value={reason} onChange={(e) => setReason(e.target.value)} /></label>
    <Button disabled={paymentId.length < 3 || destination.length < 20 || Number(amount) <= 0 || reason.length < 3} loading={pending} onClick={() => void submit()}>Request treasury review</Button>
  </CardContent></Card>;
}

export function CheckoutAction({ orgId, planId }: { orgId: string; planId: string }) {
  const [pending, setPending] = useState(false);
  const remoteConfig = useRemoteConfigSnapshot();
  const toast = useToastStore((state) => state.push);
  async function checkout() {
    if (!remoteConfig.paymentsAcceptNew) return;
    setPending(true);
    try {
      const result = await callFunction<unknown, { url: string }>("createStripeCheckoutSession", { orgId, planId, successUrl: `${window.location.origin}/app/billing?checkout=return`, cancelUrl: `${window.location.origin}/app/billing/plans?checkout=cancelled` });
      window.location.assign(requireStripeRedirectUrl(result.url));
    } catch (error) { const e = toAurelithError(error); toast({ title: e.definition.title, description: e.definition.recovery, variant: "error" }); }
    finally { setPending(false); }
  }
  return <Button loading={pending} disabled={!remoteConfig.paymentsAcceptNew} onClick={() => void checkout()}>{remoteConfig.paymentsAcceptNew ? "Pay securely with card" : "New payments are temporarily disabled"}</Button>;
}
