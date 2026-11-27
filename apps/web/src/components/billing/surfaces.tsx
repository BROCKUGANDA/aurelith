"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { BarChart3, CreditCard, ReceiptText, Sparkles } from "lucide-react";
import {
  EntitlementGlyph,
  InvoiceGlyph,
  MonitoringGlyph,
  PaymentGlyph,
  SubscriptionGlyph,
} from "@/components/glyphs";
import { PageHeader } from "@/components/shell/page-header";
import { WorkspaceRequired } from "@/components/shell/workspace-required";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog } from "@/components/ui/dialog";
import { EmptyState, ErrorState } from "@/components/ui/empty-state";
import { Progress } from "@/components/ui/progress";
import { Select } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { TableBody, TableCell, TableHead, TableHeaderCell, TableRow, TableShell } from "@/components/ui/table";
import { toAurelithError } from "@/lib/domain/errors";
import { useOrgContext } from "@/lib/data/hooks";
import {
  useChangeSubscription,
  useEntitlementRecords,
  useInvoices,
  useReservedCounters,
  useSubscription,
  useUsageSummary,
} from "@/lib/data/billing-hooks";
import {
  PLAN_LIST,
  formatMinor,
  groupEntitlementKeys,
  planById,
  previewProration,
  type PlanDefinition,
} from "@/lib/billing/plan-catalog";
import {
  DUNNING_OFFSETS_DAYS,
  GRACE_PERIOD_DAYS,
  SUBSCRIPTION_STATE_VIEW,
  type SubscriptionRecord,
} from "@/lib/billing/contract";
import { formatTimestamp } from "@/lib/utils/date";
import { useToastStore } from "@/stores/toast-store";
import { cn } from "@/lib/utils/cn";
import { PortalAction, ReceiptAction, RefundRequestAction, CryptoRefundAction } from "./commerce-actions";

function useBillingContext() {
  return useOrgContext();
}

function planOf(planKey: string): PlanDefinition | null {
  return planById(planKey);
}

/* -------------------------------------------------------------------------- */
/* Subscription card                                                          */
/* -------------------------------------------------------------------------- */

function SubscriptionCard({
  subscription,
  plans,
}: {
  subscription: SubscriptionRecord & { id: string };
  plans: readonly PlanDefinition[];
}) {
  const view = SUBSCRIPTION_STATE_VIEW[subscription.status];
  const pendingPlan = subscription.pendingChange === null ? null : planOf(subscription.pendingChange.planKey);
  const dunning = subscription.dunning;

  return (
    <Card>
      <CardHeader className="flex-row items-start justify-between gap-3">
        <div>
          <CardTitle>Subscription</CardTitle>
          <CardDescription>
            Six-state lifecycle; the server owns every transition and entitlement grant.
          </CardDescription>
        </div>
        <Badge tone={view.tone} size="sm">
          {view.label}
        </Badge>
      </CardHeader>
      <CardContent className="flex flex-col gap-3 text-body">
        <p className="text-ink-secondary">{view.meaning}</p>

        <div className="grid gap-2 sm:grid-cols-2">
          <div className="rounded-sm border border-line p-2.5">
            <p className="text-[11px] tracking-wide text-ink-muted uppercase">Plan</p>
            <p className="text-body text-ink">
              {planOf(subscription.planKey)?.displayName ?? subscription.planKey}
            </p>
            <p className="text-caption text-ink-muted">
              {planOf(subscription.planKey) === null
                ? "Unknown plan key"
                : `${formatMinor(planOf(subscription.planKey)!.amountMinor, planOf(subscription.planKey)!.currency)} / ${planOf(subscription.planKey)!.intervalDays} days`}
            </p>
          </div>
          <div className="rounded-sm border border-line p-2.5">
            <p className="text-[11px] tracking-wide text-ink-muted uppercase">Current period ends</p>
            <p className="text-body text-ink">
              {subscription.currentPeriodEndMs === null
                ? "—"
                : formatTimestamp(new Date(subscription.currentPeriodEndMs).toISOString())}
            </p>
            <p className="text-caption text-ink-muted">
              {subscription.cancelAtPeriodEnd ? "Cancels at period end" : "Renews automatically"}
            </p>
          </div>
        </div>

        {!view.entitlementsActive ? (
          <p className="rounded-sm border border-[var(--color-state-error-border)] bg-[var(--color-state-error-surface)] p-2.5 text-caption text-ink">
            <strong className="font-medium">Paid entitlements are inactive.</strong> The server stopped
            granting paid capability for this status. Reads that are already stored remain readable.
          </p>
        ) : null}

        {subscription.status === "past_due" ? (
          <div className="rounded-sm border border-[var(--color-state-warning-border)] bg-[var(--color-state-warning-surface)] p-2.5 text-caption text-ink">
            <p className="font-medium">Dunning: attempt {dunning?.failureCount ?? 1}</p>
            <p className="mt-1">
              Retry schedule is {DUNNING_OFFSETS_DAYS.join(" / ")} days after the first failure.
              {dunning?.nextAttemptAtMs === null || dunning?.nextAttemptAtMs === undefined
                ? " No next attempt is scheduled."
                : ` Next attempt ${formatTimestamp(new Date(dunning.nextAttemptAtMs).toISOString())}.`}
            </p>
            <p className="mt-1">
              Suspension follows {GRACE_PERIOD_DAYS} days after the period ends. Paid features remain
              available until then.
            </p>
          </div>
        ) : null}

        {subscription.status === "suspended" ? (
          <div className="rounded-sm border border-[var(--color-state-error-border)] bg-[var(--color-state-error-surface)] p-2.5 text-caption text-ink">
            Suspended {subscription.suspendedAt === null ? "" : `on ${formatTimestamp(new Date(subscription.suspendedAt).toISOString())}`}.
            Paid features are revoked; storage stays readable. Settling the invoice restores access server-side.
          </div>
        ) : null}

        {pendingPlan === null ? null : (
          <div className="rounded-sm border border-line bg-surface-secondary p-2.5 text-caption">
            <p className="flex items-center gap-2 font-medium text-ink">
              <SubscriptionGlyph size={14} />
              Scheduled change: {pendingPlan.displayName}
            </p>
            <p className="mt-1 text-ink-secondary">
              Effective{" "}
              {subscription.pendingChange?.effectiveAtMs === undefined
                ? "at period end"
                : formatTimestamp(new Date(subscription.pendingChange.effectiveAtMs).toISOString())}
              . Downgrades always wait for period end; capability is not removed mid-period.
            </p>
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          <Link
            href="/app/billing/plans"
            className="inline-flex h-8 items-center gap-1.5 rounded-sm bg-accent px-3 text-label font-medium text-accent-fg hover:bg-accent-hover"
          >
            <Sparkles size={14} />
            Change plan
          </Link>
          <Link
            href="/app/billing/crypto"
            className="inline-flex h-8 items-center gap-1.5 rounded-sm border border-line bg-surface-secondary px-3 text-label text-ink hover:bg-surface-elevated"
          >
            <PaymentGlyph size={14} />
            Pay with crypto
          </Link>
          <span className="text-[11px] text-ink-muted">
            {plans.length} plans available · changes require the organization owner
          </span>
        </div>
      </CardContent>
    </Card>
  );
}

/* -------------------------------------------------------------------------- */
/* Overview                                                                   */
/* -------------------------------------------------------------------------- */

export function BillingOverview() {
  const { context, error } = useBillingContext();
  const subscription = useSubscription(context);
  const entitlements = useEntitlementRecords(context);

  if (context === null) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader title="Billing" description="Subscription, entitlements and usage for this workspace." />
        {error === null ? <WorkspaceRequired feature="Billing" /> : <ErrorState error={error} />}
      </div>
    );
  }
  const ctx = context;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Billing"
        description={`${ctx.orgName} · plan catalog and lifecycle are server-authoritative; this page displays them.`}
        actions={
          <Badge tone={ctx.isAdmin ? "accent" : "neutral"} size="sm">
            {ctx.isAdmin ? "admin" : "read-only"}
          </Badge>
        }
      />

      {subscription.isLoading ? (
        <Skeleton className="h-48" />
      ) : subscription.error !== null ? (
        <ErrorState error={subscription.error} />
      ) : subscription.data === null || subscription.data === undefined ? (
        <EmptyState
          icon={<SubscriptionGlyph size={20} />}
          title="No subscription record"
          description="A subscription is created when a plan is purchased. Without one, the free tier applies and no paid capability is granted."
        />
      ) : (
        <SubscriptionCard subscription={subscription.data} plans={PLAN_LIST} />
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader className="flex-row items-center justify-between">
            <div>
              <CardTitle>Entitlements</CardTitle>
              <CardDescription>Active grants from the server, grouped by domain.</CardDescription>
            </div>
            <EntitlementGlyph size={16} className="text-ink-muted" />
          </CardHeader>
          <CardContent>
            {entitlements.isLoading ? (
              <Skeleton className="h-16" />
            ) : entitlements.error !== null ? (
              <ErrorState error={entitlements.error} compact />
            ) : (
              <p className="text-caption text-ink-muted">
                {(entitlements.data ?? []).filter((item) => item.status === "active").length} active
                grant(s) of {groupEntitlementKeys().flatMap((group) => group.keys).length} canonical
                keys.{" "}
                <Link href="/app/entitlements" className="text-accent-ink underline underline-offset-4">
                  Inspect keys
                </Link>
              </p>
            )}
            <div className="mt-3 flex flex-wrap gap-2">
              <Link
                href="/app/usage"
                className="inline-flex h-8 items-center gap-1.5 rounded-sm border border-line bg-surface-secondary px-3 text-label text-ink hover:bg-surface-elevated"
              >
                <BarChart3 aria-hidden="true" size={14} />
                Usage
              </Link>
              <Link
                href="/app/billing/invoices"
                className="inline-flex h-8 items-center gap-1.5 rounded-sm border border-line bg-surface-secondary px-3 text-label text-ink hover:bg-surface-elevated"
              >
                <ReceiptText aria-hidden="true" size={14} />
                Invoices
              </Link>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Payment methods</CardTitle>
            <CardDescription>
              Card payments require a configured provider; crypto is available on the Enterprise plan.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-2">
            <Link
              href="/app/billing/payment-methods"
              className="inline-flex h-8 w-fit items-center gap-1.5 rounded-sm border border-line bg-surface-secondary px-3 text-label text-ink hover:bg-surface-elevated"
            >
              <CreditCard aria-hidden="true" size={14} />
              Payment methods
            </Link>
            <p className="text-[11px] text-ink-muted">
              The UI never stores card data and never marks a payment successful; the provider webhook
              and the payment callables decide.
            </p>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Plans + change dialog                                                      */
/* -------------------------------------------------------------------------- */

export function PlansSurface() {
  const { context, error } = useBillingContext();
  const subscription = useSubscription(context);
  const change = useChangeSubscription(context);
  const push = useToastStore((state) => state.push);
  const [target, setTarget] = useState<PlanDefinition | null>(null);
  const [result, setResult] = useState<string | null>(null);
  const [nowMs] = useState(() => Date.now());

  if (context === null) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader title="Plans" description="Plan catalog and permitted changes." />
        {error === null ? <WorkspaceRequired feature="Plans" /> : <ErrorState error={error} />}
      </div>
    );
  }
  const ctx = context;
  const current = subscription.data ?? null;
  const currentPlan = current === null ? null : planOf(current.planKey);
  const isOwner = ctx.roleIds.includes("org.owner");

  const proration =
    current !== null && currentPlan !== null && target !== null && target.amountMinor > currentPlan.amountMinor
      ? previewProration({
          fromPriceMinor: currentPlan.amountMinor,
          toPriceMinor: target.amountMinor,
          periodStartMs: current.currentPeriodStartMs ?? nowMs,
          periodEndMs: current.currentPeriodEndMs ?? nowMs + currentPlan.intervalDays * 24 * 60 * 60 * 1000,
          nowMs,
        })
      : null;

  const submit = async () => {
    if (target === null) return;
    try {
      const response = await change.mutateAsync({
        planId: target.planId,
        immediate: (proration?.prorationMinor ?? 0) > 0,
      });
      setResult(
        response.effectiveAtMs === undefined
          ? `${planOf(response.planKey)?.displayName ?? response.planKey} is now active.`
          : `Scheduled: ${response.pendingPlanKey ?? target.planId} takes effect ${formatTimestamp(new Date(response.effectiveAtMs).toISOString())}.`,
      );
      setTarget(null);
    } catch (cause) {
      const normalized = toAurelithError(cause);
      push({ title: normalized.definition.title, description: normalized.definition.recovery, variant: "error" });
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Plans"
        description="Prices come from the server catalog; proration is a display preview and the server recomputes it."
        actions={
          <Link
            href="/app/billing"
            className="inline-flex h-8 items-center gap-1.5 rounded-sm border border-line bg-surface-secondary px-3 text-label text-ink hover:bg-surface-elevated"
          >
            Billing
          </Link>
        }
      />

      {!isOwner ? (
        <p className="rounded-sm border border-line bg-surface-secondary p-2.5 text-caption text-ink-secondary">
          Read-only: only the organization owner (or a platform admin) can change the plan. Your roles:{" "}
          {ctx.roleIds.join(", ")}.
        </p>
      ) : null}

      {result === null ? null : (
        <p className="rounded-sm border border-[var(--color-state-success-border)] bg-[var(--color-state-success-surface)] p-2.5 text-caption text-ink">
          {result}
        </p>
      )}

      <div className="grid gap-3 md:grid-cols-3">
        {PLAN_LIST.map((plan) => {
          const isCurrent = current?.planKey === plan.planId;
          const isDowngrade = currentPlan !== null && plan.amountMinor < currentPlan.amountMinor;
          return (
            <Card key={plan.planId} variant={isCurrent ? "gradient" : "elevated"} className="flex flex-col">
              <CardHeader>
                <div className="flex items-center justify-between gap-2">
                  <CardTitle as="h2">{plan.displayName}</CardTitle>
                  {isCurrent ? (
                    <Badge tone="accent" size="sm">
                      current
                    </Badge>
                  ) : null}
                </div>
                <CardDescription>
                  {formatMinor(plan.amountMinor, plan.currency)} / {plan.intervalDays} days
                </CardDescription>
              </CardHeader>
              <CardContent className="flex flex-1 flex-col gap-2">
                <ul className="flex flex-col gap-1 text-caption text-ink-secondary">
                  <li>{plan.entitlementKeys.length} entitlement keys</li>
                  <li>
                    quota: {plan.quota === undefined ? "—" : `${plan.quota.units.toLocaleString()} ${plan.quota.key}`}
                  </li>
                </ul>
                <div className="mt-auto flex flex-wrap gap-1">
                  {plan.entitlementKeys.slice(0, 6).map((key) => (
                    <Badge key={key} tone="neutral" size="sm">
                      {key}
                    </Badge>
                  ))}
                  {plan.entitlementKeys.length > 6 ? (
                    <Badge tone="outline" size="sm">
                      +{plan.entitlementKeys.length - 6}
                    </Badge>
                  ) : null}
                </div>
                <Button
                  size="sm"
                  variant={isCurrent ? "secondary" : "primary"}
                  disabled={isCurrent || !isOwner}
                  onClick={() => setTarget(plan)}
                  className={cn(isCurrent && "opacity-70")}
                >
                  {isCurrent ? "Current plan" : isDowngrade ? "Schedule downgrade" : "Upgrade"}
                </Button>
              </CardContent>
            </Card>
          );
        })}
      </div>

      <Dialog
        open={target !== null}
        onOpenChange={(open) => {
          if (!open) setTarget(null);
        }}
        title={target === null ? "Change plan" : `Change to ${target.displayName}`}
        description="The confirmation states cost and effect; the server recomputes both."
        size="md"
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => setTarget(null)}>
              Cancel
            </Button>
             {proration === null ? (
               <Button size="sm" loading={change.isPending} onClick={() => void submit()}>Schedule downgrade</Button>
             ) : (
              <Button size="sm" disabled title="A verified plan-change payment is required before upgrade.">
                Upgrade payment required
              </Button>
             )}
          </>
        }
      >
        {target === null ? null : (
          <div className="flex flex-col gap-2 text-body">
            <p>
              From <strong>{currentPlan?.displayName ?? "current plan"}</strong> to{" "}
              <strong>{target.displayName}</strong> at {formatMinor(target.amountMinor, target.currency)} /{" "}
              {target.intervalDays} days.
            </p>
            {proration === null ? (
              <p className="rounded-sm border border-line bg-surface-secondary p-2 text-caption text-ink-secondary">
                Downgrades take effect at the end of the current period
                {current?.currentPeriodEndMs === null || current?.currentPeriodEndMs === undefined
                  ? "."
                  : ` (${formatTimestamp(new Date(current.currentPeriodEndMs).toISOString())}).`}{" "}
                Nothing is charged now and capability is not removed mid-period.
              </p>
            ) : (
               <p className="rounded-sm border border-[var(--color-state-warning-border)] bg-[var(--color-state-warning-surface)] p-2 text-caption text-ink-secondary">
                Upgrade is not activated until a verified plan-change payment covers the proration. Preview:{" "}
                 <strong>{formatMinor(proration.prorationMinor, target.currency)}</strong> charged for the
                 remaining {(proration.remainingBasisPoints / 100).toFixed(2)}% of the period. The server
                recomputes this figure and is authoritative. No second full-price subscription is created.
               </p>
            )}
            <p className="text-[11px] text-ink-muted">
              Plan changes require the organization owner; a platform admin may act with an audit trail.
            </p>
          </div>
        )}
      </Dialog>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Invoices                                                                   */
/* -------------------------------------------------------------------------- */

export function InvoicesSurface() {
  const { context, error } = useBillingContext();
  const invoices = useInvoices(context);

  if (context === null) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader title="Invoices" description="Invoices issued for this workspace." />
        {error === null ? <WorkspaceRequired feature="Invoices" /> : <ErrorState error={error} />}
      </div>
    );
  }
  if (!context.isAdmin) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader title="Invoices" description="Invoices are readable by organization admins only." />
        <p className="rounded-sm border border-line bg-surface-secondary p-2.5 text-caption text-ink-secondary">
          Your roles ({context.roleIds.join(", ")}) do not include invoice read access. Ask an admin for a
          copy; this page will not guess at the contents.
        </p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Invoices"
        description="Amounts are minor units from the provider webhook. A missing PDF is stated, not offered as a dead button."
        actions={<InvoiceGlyph size={18} className="text-ink-muted" />}
      />
      {invoices.isLoading ? (
        <Skeleton className="h-40" />
      ) : invoices.error !== null ? (
        <ErrorState error={invoices.error} />
      ) : (invoices.data ?? []).length === 0 ? (
        <EmptyState
          icon={<InvoiceGlyph size={20} />}
          title="No invoices"
          description="Invoices appear after the provider emits a paid or failed event. Nothing is synthesised."
        />
      ) : (
        <TableShell label="Invoices">
          <TableHead>
            <tr>
              <TableHeaderCell>Number</TableHeaderCell>
              <TableHeaderCell>Period</TableHeaderCell>
              <TableHeaderCell>Total</TableHeaderCell>
              <TableHeaderCell>Status</TableHeaderCell>
              <TableHeaderCell>Provider event</TableHeaderCell>
              <TableHeaderCell>Receipt</TableHeaderCell>
            </tr>
          </TableHead>
          <TableBody>
            {(invoices.data ?? []).map((invoice) => (
              <TableRow key={invoice.id}>
                <TableCell className="font-mono text-caption">{invoice.number}</TableCell>
                <TableCell className="text-caption">
                  {invoice.periodStartMs === null
                    ? "—"
                    : formatTimestamp(new Date(invoice.periodStartMs).toISOString())}
                </TableCell>
                <TableCell className="font-mono">
                  {formatMinor(invoice.totalMinor, invoice.currency)}
                  {invoice.taxMinor === 0 ? (
                    <span className="ml-1 text-[10px] text-ink-muted">tax 0</span>
                  ) : null}
                </TableCell>
                <TableCell>
                  <StatusBadge status={invoice.status} />
                </TableCell>
                <TableCell className="font-mono text-[11px] break-all">
                  {invoice.providerEventId ?? "—"}
                </TableCell>
                <TableCell><ReceiptAction orgId={context.orgId} invoiceId={invoice.id} /></TableCell>
              </TableRow>
            ))}
          </TableBody>
        </TableShell>
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Payment methods                                                            */
/* -------------------------------------------------------------------------- */

export function PaymentMethodsSurface() {
  const { context, error } = useBillingContext();
  if (context === null) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader title="Payment methods" description="Card and crypto payment options." />
        {error === null ? <WorkspaceRequired feature="Payment methods" /> : <ErrorState error={error} />}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Payment methods"
        description="Card data never touches this application; crypto payments are verified on-chain by the server."
      />
      <Card>
        <CardHeader className="flex-row items-center justify-between">
          <div>
            <CardTitle>Card payments</CardTitle>
            <CardDescription>
              Requires a configured provider (Stripe adapter). When absent the intent callable refuses
              with INTEGRATION_UNAVAILABLE rather than accepting money it cannot verify.
            </CardDescription>
          </div>
          <CreditCard aria-hidden="true" className="text-ink-muted" size={18} />
        </CardHeader>
        <CardContent className="flex flex-col gap-2 text-caption text-ink-secondary">
          <p>Hosted Stripe checkout and the customer portal keep card data off this application. If credentials are absent, the server refuses the request.</p>
          <PortalAction orgId={context.orgId} />
          <Link href="/app/billing/crypto" className="inline-flex w-fit items-center gap-1.5 text-accent-ink underline underline-offset-4">
            <PaymentGlyph size={14} />
            Pay with crypto instead
          </Link>
        </CardContent>
      </Card>
      <RefundRequestAction orgId={context.orgId} paymentId="" />
      <CryptoRefundAction orgId={context.orgId} />
      <Card>
        <CardHeader>
          <CardTitle>Crypto</CardTitle>
          <CardDescription>
            EVM (EIP-1193 wallets) and Solana (injected wallets). Amounts, recipients and tokens come from
            the server-issued intent.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Link
            href="/app/billing/crypto"
            className="inline-flex h-8 items-center gap-1.5 rounded-sm bg-accent px-3 text-label font-medium text-accent-fg hover:bg-accent-hover"
          >
            <PaymentGlyph size={14} />
            Open crypto checkout
          </Link>
        </CardContent>
      </Card>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Entitlements                                                               */
/* -------------------------------------------------------------------------- */

export function EntitlementsSurface() {
  const { context, error } = useBillingContext();
  const records = useEntitlementRecords(context);

  if (context === null) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader title="Entitlements" description="The 16 canonical capability keys." />
        {error === null ? <WorkspaceRequired feature="Entitlements" /> : <ErrorState error={error} />}
      </div>
    );
  }

  const byKey = new Map((records.data ?? []).map((record) => [record.key, record]));

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Entitlements"
        description="Server-decided grants. This page displays them; it cannot grant, extend or restore a key."
      />
      {records.isLoading ? (
        <Skeleton className="h-64" />
      ) : records.error !== null ? (
        <ErrorState error={records.error} />
      ) : (
        <div className="flex flex-col gap-4">
          {groupEntitlementKeys().map((group) => (
            <Card key={group.domain}>
              <CardHeader>
                <CardTitle as="h2">{group.domain}</CardTitle>
                <CardDescription>{group.keys.length} canonical key(s)</CardDescription>
              </CardHeader>
              <CardContent>
                <ul className="flex flex-col divide-y divide-line-subtle">
                  {group.keys.map((key) => {
                    const record = byKey.get(key);
                    const active = record?.status === "active" && record.revokedAtMs === null;
                    return (
                      <li key={key} className="flex flex-wrap items-center justify-between gap-2 py-2">
                        <span className="flex min-w-0 flex-col">
                          <span className="font-mono text-caption text-ink">{key}</span>
                          <span className="text-[11px] text-ink-muted">
                            {record === undefined
                              ? "no grant · free tier or plan does not include it"
                              : `${record.source} · ${record.status}${record.expiresAtMs === null ? "" : ` · expires ${formatTimestamp(new Date(record.expiresAtMs).toISOString())}`}`}
                          </span>
                        </span>
                        <span className="flex items-center gap-2">
                          {record?.quotaRemaining === null || record?.quotaRemaining === undefined ? null : (
                            <Badge tone="outline" size="sm">
                              quota {record.quotaRemaining.toLocaleString()}
                            </Badge>
                          )}
                          <Badge tone={active ? "success" : "neutral"} size="sm">
                            {active ? "active" : "not granted"}
                          </Badge>
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </CardContent>
            </Card>
          ))}
          <p className="text-[11px] text-ink-muted">
            Suspension revokes paid keys server-side; storage keys stay readable. A key missing here is
            missing because the server did not grant it — not because this page filtered it.
          </p>
        </div>
      )}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Usage                                                                      */
/* -------------------------------------------------------------------------- */

function recentPeriods(count: number): string[] {
  const periods: string[] = [];
  const now = new Date();
  for (let index = 0; index < count; index += 1) {
    const date = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - index, 1));
    periods.push(`${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, "0")}`);
  }
  return periods;
}

export function UsageSurface() {
  const { context, error } = useBillingContext();
  const [period, setPeriod] = useState(recentPeriods(1)[0] ?? "");
  const summary = useUsageSummary(context, period);
  const reserved = useReservedCounters(context, period);
  const entitlementRecords = useEntitlementRecords(context);

  const rows = useMemo(() => {
    const metrics = summary.data?.metrics ?? {};
    const reservedMetrics = reserved.data ?? {};
    const names = new Set<string>([
      ...Object.keys(metrics),
      ...Object.keys(reservedMetrics).map((key) => key.replace(/^reserved\./, "")),
    ]);
    return [...names].sort().map((metric) => {
      const committed = metrics[metric] ?? 0;
      const held = reservedMetrics[`reserved.${metric}`] ?? 0;
      return { metric, committed, held, total: committed + held };
    });
  }, [summary.data, reserved.data]);

  if (context === null) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader title="Usage" description="Committed and reserved usage by metric." />
        {error === null ? <WorkspaceRequired feature="Usage" /> : <ErrorState error={error} />}
      </div>
    );
  }

  const limits = new Map<string, number>();
  for (const record of entitlementRecords.data ?? []) {
    if (record.quotaRemaining !== null && record.quotaRemaining !== undefined) {
      limits.set(record.key, record.quotaRemaining);
    }
  }

  const max = Math.max(1, ...rows.map((row) => row.total));

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Usage"
        description="Committed counters are server-written; reserved holds are quota waiting to settle."
        actions={
          <Select
            aria-label="Billing period"
            value={period}
            onChange={(event) => setPeriod(event.currentTarget.value)}
            options={recentPeriods(6).map((value) => ({ value, label: value }))}
            containerClassName="w-40"
          />
        }
      />

      {summary.isLoading ? (
        <Skeleton className="h-40" />
      ) : summary.error !== null ? (
        <ErrorState error={summary.error} />
      ) : rows.length === 0 ? (
        <EmptyState
          icon={<MonitoringGlyph size={20} />}
          title="No usage recorded this period"
          description="Nothing has been metered for the selected period, or the counters were reconciled to zero."
        />
      ) : (
        <>
          <Card>
            <CardHeader>
              <CardTitle>Per-metric usage</CardTitle>
              <CardDescription>
                Committed and reserved are separate: a reservation is a hold, not a charge. Colour is never
                the only encoding — the table below carries every number.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-col gap-3">
              {rows.map((row) => (
                <div key={row.metric} className="flex flex-col gap-1">
                  <div className="flex items-center justify-between gap-3 text-caption">
                    <span className="font-mono text-ink">{row.metric}</span>
                    <span className="text-ink-muted">
                      {row.committed.toLocaleString()} committed · {row.held.toLocaleString()} reserved
                      {limits.has(row.metric) ? ` · limit ${limits.get(row.metric)?.toLocaleString()}` : ""}
                    </span>
                  </div>
                  <Progress
                    label={`${row.metric} usage`}
                    value={Math.round((row.total / max) * 100)}
                    showValue={false}
                    size="sm"
                  />
                </div>
              ))}
            </CardContent>
          </Card>

          <TableShell label="Usage by metric">
            <TableHead>
              <tr>
                <TableHeaderCell>Metric</TableHeaderCell>
                <TableHeaderCell>Committed</TableHeaderCell>
                <TableHeaderCell>Reserved</TableHeaderCell>
                <TableHeaderCell>Limit</TableHeaderCell>
                <TableHeaderCell>Over-reserved</TableHeaderCell>
              </tr>
            </TableHead>
            <TableBody>
              {rows.map((row) => {
                const limit = limits.get(row.metric);
                const overReserved = limit !== undefined && row.committed > limit;
                return (
                  <TableRow key={row.metric}>
                    <TableCell className="font-mono text-caption">{row.metric}</TableCell>
                    <TableCell className="font-mono">{row.committed.toLocaleString()}</TableCell>
                    <TableCell className="font-mono">{row.held.toLocaleString()}</TableCell>
                    <TableCell className="font-mono">{limit === undefined ? "—" : limit.toLocaleString()}</TableCell>
                    <TableCell>
                      {overReserved ? (
                        <Badge tone="warning" size="sm">
                          committed beyond quota
                        </Badge>
                      ) : (
                        <span className="text-caption text-ink-muted">no</span>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </TableShell>

          <p className="text-[11px] text-ink-muted">
            Client-authoritative metrics (page views, local runs) are self-reported by the browser and
            capped per period by the server. Cloud tokens, agent steps and storage are server-measured and
            cannot be written by a client.
          </p>
        </>
      )}
    </div>
  );
}
