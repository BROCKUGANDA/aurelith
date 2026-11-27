"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useQueryClient } from "@tanstack/react-query";
import { CloudInferenceGlyph, PaymentGlyph, RestrictedAccessGlyph } from "@/components/glyphs";
import { PageHeader } from "@/components/shell/page-header";
import { WorkspaceRequired } from "@/components/shell/workspace-required";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/field";
import { Select } from "@/components/ui/select";
import { EmptyState, ErrorState } from "@/components/ui/empty-state";
import { Progress } from "@/components/ui/progress";
import { AurelithError, toAurelithError } from "@/lib/domain/errors";
import { useOrgContext } from "@/lib/data/hooks";
import { invalidateBillingAfterSettlement } from "@/lib/data/cache-invalidation";
import { createPaymentIntent, verifyEvmPayment, verifySolanaPayment } from "@/lib/data/repositories/billing";
import { PLAN_LIST, formatMinor, planById } from "@/lib/billing/plan-catalog";
import { assertWalletNetwork, type PaymentPhase } from "@/lib/billing/contract";
import {
  connectEvmWallet,
  detectEvmProvider,
  requireIntentChainId,
  sendEvmTransfer,
  tokenAtomicAmount,
  type EvmWallet,
} from "@/lib/payments/evm-wallet";
import {
  connectSolanaWallet,
  createSolanaConnection,
  detectSolanaWallet,
  detectedSolanaWalletNames,
  sendSolanaTransfer,
  SOLANA_COMMITMENT,
  type SolanaWallet,
} from "@/lib/payments/solana-wallet";
import { formatTimestamp } from "@/lib/utils/date";
import type { PaymentIntentResponse } from "@/lib/billing/contract";
import { useRemoteConfigSnapshot } from "@/lib/config/remote-config";

const DEFAULT_CHAIN_ID = 1;
const POLL_ATTEMPTS = 12;

function countdown(expiresAtMs: number, nowMs: number): string {
  const remaining = Math.max(0, expiresAtMs - nowMs);
  const minutes = Math.floor(remaining / 60_000);
  const seconds = Math.floor((remaining % 60_000) / 1000);
  return `${minutes}m ${String(seconds).padStart(2, "0")}s`;
}

function intentHasExpired(intent: PaymentIntentResponse, nowMs: number): boolean {
  return !Number.isFinite(intent.expiresAtMs) || intent.expiresAtMs <= nowMs;
}

export function CryptoCheckout() {
  const { context, error: contextError } = useOrgContext();
  const queryClient = useQueryClient();
  const remoteConfig = useRemoteConfigSnapshot();
  const [planId, setPlanId] = useState<string>(PLAN_LIST[0]?.planId ?? "starter");
  const [asset, setAsset] = useState("NATIVE");
  const [network, setNetwork] = useState<"evm" | "solana">("evm");
  const [intent, setIntent] = useState<PaymentIntentResponse | null>(null);
  const [intentError, setIntentError] = useState<AurelithError | null>(null);
  const [wallet, setWallet] = useState<EvmWallet | null>(null);
  const [solanaWallet, setSolanaWallet] = useState<SolanaWallet | null>(null);
  const [solanaSignature, setSolanaSignature] = useState<string | null>(null);
  const [walletError, setWalletError] = useState<AurelithError | null>(null);
  const [txHash, setTxHash] = useState<string | null>(null);
  const [phase, setPhase] = useState<PaymentPhase>("idle");
  const [verifyError, setVerifyError] = useState<AurelithError | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [creating, setCreating] = useState(false);
  const [sending, setSending] = useState(false);
  const settledRef = useRef(false);

  const evmDetected = useMemo(() => detectEvmProvider() !== null, []);
  const solanaDetected = useMemo(() => detectedSolanaWalletNames(), []);
  const solanaAvailable = useMemo(() => detectSolanaWallet() !== null, []);
  const plan = planById(planId);
  const intentExpired = intent !== null && intentHasExpired(intent, nowMs);

  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (txHash === null || intent === null || settledRef.current) return;
    let cancelled = false;
    let attemptIndex = 0;

    const run = async () => {
      attemptIndex += 1;
      setAttempt(attemptIndex);
      try {
        const settlement = await verifyEvmPayment({ intentId: intent.intentId, txHash });
        if (cancelled) return;
        settledRef.current = true;
        setPhase("settled");
        setVerifyError(null);
        setAttempt(settlement.entitlementKeys.length);
        if (context !== null) {
          await invalidateBillingAfterSettlement(queryClient, context.orgId);
        }
      } catch (error) {
        if (cancelled) return;
        const normalized = toAurelithError(error);
        setVerifyError(normalized);
        if (normalized.code === "PAYMENT_NETWORK_MISMATCH") {
          setPhase("mismatch");
          settledRef.current = true;
          return;
        }
        if (
          normalized.code === "PAYMENT_VERIFICATION_FAILED" ||
          normalized.code === "PAYMENT_REJECTED"
        ) {
          setPhase("failed");
          settledRef.current = true;
          return;
        }
        setPhase("pending");
        if (attemptIndex >= POLL_ATTEMPTS) return;
        setTimeout(() => {
          if (!cancelled) void run();
        }, 4_000);
      }
    };

    void run();
    return () => {
      cancelled = true;
    };
  }, [txHash, intent, context, queryClient]);

  useEffect(() => {
    if (solanaSignature === null || intent === null || settledRef.current) return;
    let cancelled = false;
    let attemptIndex = 0;

    const run = async () => {
      attemptIndex += 1;
      setAttempt(attemptIndex);
      try {
        const settlement = await verifySolanaPayment({ intentId: intent.intentId, signature: solanaSignature });
        if (cancelled) return;
        settledRef.current = true;
        setPhase("settled");
        setVerifyError(null);
        setAttempt(settlement.entitlementKeys.length);
        if (context !== null) {
          await invalidateBillingAfterSettlement(queryClient, context.orgId);
        }
      } catch (error) {
        if (cancelled) return;
        const normalized = toAurelithError(error);
        setVerifyError(normalized);
        if (normalized.code === "PAYMENT_NETWORK_MISMATCH") {
          setPhase("mismatch");
          settledRef.current = true;
          return;
        }
        setPhase("pending");
        if (attemptIndex >= POLL_ATTEMPTS) return;
        setTimeout(() => {
          if (!cancelled) void run();
        }, 4_000);
      }
    };

    void run();
    return () => {
      cancelled = true;
    };
  }, [solanaSignature, intent, context, queryClient]);

  if (context === null) {
    return (
      <div className="flex flex-col gap-6">
        <PageHeader title="Crypto payment" description="On-chain settlement, verified by the server." />
        {contextError === null ? (
          <WorkspaceRequired feature="Crypto payments" />
        ) : (
          <ErrorState error={contextError} />
        )}
      </div>
    );
  }
  const ctx = context;

  const startIntent = async () => {
    if (!remoteConfig.paymentsAcceptNew) {
      setIntentError(new AurelithError("PAYMENT_REJECTED", { context: { reason: "payments_accept_new_disabled" } }));
      setPhase("failed");
      return;
    }
    setIntentError(null);
    setWalletError(null);
    setTxHash(null);
    setVerifyError(null);
    settledRef.current = false;
    if (plan === null) {
      setIntentError(
        new AurelithError("PAYMENT_REJECTED", {
          context: { reason: "unknown_plan", planId },
        }),
      );
      setPhase("failed");
      return;
    }
    setPhase("creating_intent");
    setCreating(true);

    try {
      const response =
        network === "solana"
          ? await (async () => {
              const connection = await createSolanaConnection();
              const genesisHash = await connection.getGenesisHash();
              if (asset.trim().length < 32 || asset.trim().length > 44) {
                throw new AurelithError("DOCUMENT_INVALID", {
                  context: { reason: "solana_mint_required", asset: asset.trim().length },
                });
              }
              return createPaymentIntent({
                network: "solana",
                orgId: ctx.orgId,
                planId,
                amountMinor: plan.amountMinor,
                currency: plan.currency,
                genesisHash,
                asset: asset.trim(),
              });
            })()
          : await createPaymentIntent({
              network: "evm",
              orgId: ctx.orgId,
              planId,
              amountMinor: plan.amountMinor,
              currency: plan.currency,
              chainId: DEFAULT_CHAIN_ID,
              asset,
            });
      setIntent(response);
      setPhase("awaiting_wallet");
    } catch (error) {
      const normalized = toAurelithError(error);
      setIntentError(normalized);
      setPhase(normalized.code === "INTEGRATION_UNAVAILABLE" ? "unavailable" : "failed");
    } finally {
      setCreating(false);
    }
  };

  const connect = async () => {
    setWalletError(null);
    if (network === "solana") {
      try {
        const connected = await connectSolanaWallet();
        setSolanaWallet(connected);
      } catch (cause) {
        setWalletError(toAurelithError(cause));
      }
      return;
    }
    try {
      const connected = await connectEvmWallet();
      if (intent === null) {
        setWallet(connected);
        return;
      }
      const guard = assertWalletNetwork({
        expectedChainId: requireIntentChainId(intent.chainId),
        walletChainId: connected.chainId,
      });
      if (!guard.ok) {
        setWallet(connected);
        setWalletError(
          new AurelithError(
            guard.reason === "chain_mismatch" ? "PAYMENT_NETWORK_MISMATCH" : "INTEGRATION_UNAVAILABLE",
            { context: { reason: guard.reason, detail: guard.detail } },
          ),
        );
        return;
      }
      setWallet(connected);
    } catch (error) {
      setWalletError(toAurelithError(error));
    }
  };

  const send = async () => {
    if (intent === null) return;
    if (intentHasExpired(intent, Date.now())) {
      setWalletError(new AurelithError("PAYMENT_REJECTED", { context: { reason: "intent_expired" } }));
      setPhase("failed");
      return;
    }
    setWalletError(null);
    setVerifyError(null);

    if (network === "solana") {
      if (solanaWallet === null) return;
      if (intent.recipient === null || intent.assetDecimals === null || intent.genesisHash === null) {
        setWalletError(new AurelithError("INTERNAL_ERROR", { context: { reason: "intent_incomplete" } }));
        return;
      }
      setSending(true);
      setPhase("pending");
      try {
        const connection = await createSolanaConnection();
        const atomic = tokenAtomicAmount(intent.amountMinor, intent.assetDecimals);
        const sent = await sendSolanaTransfer({
          connection,
          wallet: solanaWallet,
          payer: solanaWallet.publicKey,
          recipient: intent.recipient,
          atomicAmount: atomic,
          mint: intent.tokenAddress,
          decimals: intent.assetDecimals,
          expectedGenesisHash: intent.genesisHash,
        });
        setSolanaSignature(sent.signature);
      } catch (cause) {
        const normalized = toAurelithError(cause);
        setPhase(normalized.code === "PAYMENT_NETWORK_MISMATCH" ? "mismatch" : "failed");
        setWalletError(normalized);
      } finally {
        setSending(false);
      }
      return;
    }

    if (wallet === null) return;

    if (intent.chainId === null) {
      setWalletError(
        new AurelithError("PAYMENT_REJECTED", {
          context: { reason: "intent_missing_chain_id" },
        }),
      );
      setPhase("failed");
      return;
    }

    const guard = assertWalletNetwork({
      expectedChainId: intent.chainId,
      walletChainId: wallet.chainId,
    });
    if (!guard.ok) {
      setWalletError(
        new AurelithError("PAYMENT_NETWORK_MISMATCH", {
          context: { reason: guard.reason, detail: guard.detail },
        }),
      );
      return;
    }
    if (intent.recipient === null || intent.assetDecimals === null) {
      setWalletError(
        new AurelithError("INTERNAL_ERROR", { context: { reason: "intent_incomplete" } }),
      );
      return;
    }

    setSending(true);
    setPhase("pending");
    try {
      const atomic = tokenAtomicAmount(intent.amountMinor, intent.assetDecimals);
      const hash = await sendEvmTransfer({
        wallet,
        expectedChainId: requireIntentChainId(intent.chainId),
        recipient: intent.recipient,
        tokenAddress: intent.tokenAddress,
        atomicAmount: atomic,
      });
      setTxHash(hash);
    } catch (error) {
      const normalized = toAurelithError(error);
      if (normalized.code === "PAYMENT_NETWORK_MISMATCH") setPhase("mismatch");
      else setPhase("failed");
      setWalletError(normalized);
      setSending(false);
      return;
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        title="Crypto payment"
        description="The server issues the amount, token and recipient; the wallet only signs. Settlement is confirmed on-chain, never assumed."
        actions={
          <Badge tone={ctx.isAdmin ? "accent" : "neutral"} size="sm">
            {ctx.isAdmin ? "admin" : "read-only"}
          </Badge>
        }
      />

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>1. Choose a plan</CardTitle>
            <CardDescription>Price and period come from the server catalog.</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <Select
              label="Plan"
              value={planId}
              onChange={(event) => setPlanId(event.currentTarget.value)}
              options={PLAN_LIST.map((entry) => ({
                value: entry.planId,
                label: `${entry.displayName} — ${formatMinor(entry.amountMinor, entry.currency)} / ${entry.intervalDays} days`,
              }))}
            />
            {plan === null ? (
              <p role="alert" className="rounded-md border border-[var(--color-state-error-border)] p-2 text-caption">
                Unknown plan <code className="font-mono">{planId}</code>. The server catalog has no
                such id; payment cannot start. Reload to fetch the current plan list.
              </p>
            ) : null}
            <div className="flex flex-wrap items-center gap-2">
              <SegmentedNetwork value={network} onChange={setNetwork} />
              <Input
                label="Asset"
                value={asset}
                onChange={(event) => setAsset(event.currentTarget.value)}
                hint="NATIVE or a token symbol from the server chain config."
                containerClassName="w-40"
              />
            </div>
            <Button
              size="sm"
              loading={creating}
              disabled={!ctx.isAdmin || !remoteConfig.paymentsAcceptNew || (network === "solana" && !solanaAvailable) || plan === null}
              onClick={() => void startIntent()}
            >
              Create payment intent
            </Button>
            {!ctx.isAdmin ? (
              <p className="text-caption text-ink-muted">
                Creating an intent is admin-only server-side; this button is disabled for your role.
              </p>
            ) : null}
            {!remoteConfig.paymentsAcceptNew ? (
              <p role="status" className="text-caption text-ink-muted">New payments are temporarily disabled.</p>
            ) : null}
            {network === "solana" ? (
              <p className="rounded-sm border border-line bg-surface-secondary p-2 text-caption text-ink-secondary">
                Solana intents require an SPL mint (native SOL is rejected by the intent callable because
                the cluster token registry has no native entry). Paste the mint address above. Detected
                wallets: {solanaDetected.length === 0 ? "none" : solanaDetected.join(", ")}. The cluster is
                read from NEXT_PUBLIC_SOLANA_RPC_URL and checked against the intent before signing.
              </p>
            ) : null}
            {intentError === null ? null : <ErrorState error={intentError} />}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>2. Pay the exact intent</CardTitle>
            <CardDescription>
              The wallet must be on the intent&apos;s chain before a transaction is built.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            {intent === null ? (
              <EmptyState
                compact
                icon={<PaymentGlyph size={20} />}
                title="No intent yet"
                description="Create an intent to see the exact amount, token, recipient and expiry. The server returns PENDING — money has not moved."
              />
            ) : (
              <>
                <dl className="grid gap-2 text-caption sm:grid-cols-2">
                  {[
                    ["Amount", formatMinor(intent.amountMinor, intent.currency)],
                    ["Asset", intent.asset],
                    ["Network", intent.network],
                    ["Chain id", intent.chainId === null ? "—" : String(intent.chainId)],
                    ["Recipient", intent.recipient ?? "—"],
                    ["Intended expiry", formatTimestamp(new Date(intent.expiresAtMs).toISOString())],
                  ].map(([label, value]) => (
                    <div key={label} className="rounded-sm border border-line p-2">
                      <dt className="text-[10px] tracking-wide text-ink-muted uppercase">{label}</dt>
                      <dd className="font-mono text-[11px] break-all text-ink">{value}</dd>
                    </div>
                  ))}
                </dl>
                <p className="flex items-center gap-2 text-caption text-ink-muted">
                  <CloudInferenceGlyph size={14} />
                  Expires in {countdown(intent.expiresAtMs, nowMs)} · status {intent.status}
                </p>
                {intentExpired ? (
                  <p role="alert" className="rounded-sm border border-[var(--color-state-error-border)] bg-[var(--color-state-error-surface)] p-2 text-caption text-ink">
                    This payment intent has expired. Create a new intent before signing.
                  </p>
                ) : null}

                {network === "solana" ? (
                  !solanaAvailable ? (
                    <p className="flex items-start gap-2 rounded-sm border border-[var(--color-state-error-border)] bg-[var(--color-state-error-surface)] p-2 text-caption text-ink">
                      <RestrictedAccessGlyph size={14} className="mt-0.5 shrink-0" />
                      No injected Solana wallet detected. Expected one of: Phantom, Solflare, Backpack.
                      Nothing is sent and no custodial fallback exists.
                    </p>
                  ) : (
                    <div className="flex flex-wrap items-center gap-2">
                      <Button size="sm" variant="secondary" onClick={() => void connect()}>
                        {solanaWallet === null
                          ? "Connect Solana wallet"
                          : `${solanaWallet.providerName} ${solanaWallet.publicKey.slice(0, 4)}…${solanaWallet.publicKey.slice(-4)}`}
                      </Button>
                      <Button
                        size="sm"
                        loading={sending}
                        disabled={intentExpired || solanaWallet === null || solanaSignature !== null || intent.recipient === null}
                        onClick={() => void send()}
                      >
                        Send payment
                      </Button>
                    </div>
                  )
                ) : !evmDetected ? (
                  <p className="flex items-start gap-2 rounded-sm border border-[var(--color-state-error-border)] bg-[var(--color-state-error-surface)] p-2 text-caption text-ink">
                    <RestrictedAccessGlyph size={14} className="mt-0.5 shrink-0" />
                    No injected EVM wallet detected (window.ethereum). Install a wallet extension; this
                    page will not fall back to a custodial path.
                  </p>
                ) : (
                  <div className="flex flex-wrap items-center gap-2">
                    <Button size="sm" variant="secondary" onClick={() => void connect()}>
                      {wallet === null ? "Connect wallet" : `Connected ${wallet.address.slice(0, 6)}…${wallet.address.slice(-4)} (chain ${wallet.chainId})`}
                    </Button>
                    <Button
                      size="sm"
                      loading={sending}
                      disabled={intentExpired || wallet === null || txHash !== null || intent.recipient === null}
                      onClick={() => void send()}
                    >
                      Send payment
                    </Button>
                  </div>
                )}

                {walletError === null ? null : <ErrorState error={walletError} />}
                {verifyError === null ? null : <ErrorState error={verifyError} />}

                {solanaSignature === null ? null : (
                  <div className="rounded-sm border border-line bg-surface-secondary p-2 text-caption">
                    <p className="font-mono text-[11px] break-all text-ink">sig {solanaSignature}</p>
                    <p className="mt-1 text-ink-secondary">
                      {phase === "settled"
                        ? `Settlement confirmed by the server at commitment ${SOLANA_COMMITMENT}.`
                        : phase === "pending"
                          ? `Submitted, not confirmed. Checking attempt ${attempt} of ${POLL_ATTEMPTS}. Pending is not success.`
                          : "The server has not confirmed this payment. No entitlement was granted."}
                    </p>
                  </div>
                )}

                {txHash === null ? null : (
                  <div className="rounded-sm border border-line bg-surface-secondary p-2 text-caption">
                    <p className="font-mono text-[11px] break-all text-ink">tx {txHash}</p>
                    <p className="mt-1 text-ink-secondary">
                      {phase === "settled"
                        ? "Settlement confirmed by the server. Entitlements were granted by the payment callable."
                        : phase === "pending"
                          ? `Submitted, not confirmed. Checking attempt ${attempt} of ${POLL_ATTEMPTS}. Pending is not success.`
                          : phase === "mismatch"
                            ? "The server rejected this payment for a network mismatch. No entitlement was granted."
                            : "The server has not confirmed this payment. No entitlement was granted."}
                    </p>
                    {phase === "settled" ? (
                      <Link href="/app/billing" className="mt-1 inline-block text-accent-ink underline underline-offset-4">
                        Back to billing
                      </Link>
                    ) : null}
                  </div>
                )}

                {phase === "settled" ? (
                  <Progress label="Settlement" value={100} />
                ) : phase === "pending" ? (
                  <Progress label="Awaiting confirmation" value={null} />
                ) : null}
              </>
            )}
          </CardContent>
        </Card>
      </div>

      <p className="text-[11px] text-ink-muted">
        This page never displays a success state before <code className="font-mono">verifyEvmPayment</code>{" "}
        returns <code className="font-mono">SETTLED</code>. A pending intent stays pending, and every
        rejection shows the server&apos;s taxonomy code.
      </p>
    </div>
  );
}

function SegmentedNetwork({
  value,
  onChange,
}: {
  value: "evm" | "solana";
  onChange: (next: "evm" | "solana") => void;
}) {
  return (
    <div role="radiogroup" aria-label="Payment network" className="inline-flex rounded-md border border-line p-0.5">
      {(["evm", "solana"] as const).map((network) => (
        <button
          key={network}
          type="button"
          role="radio"
          aria-checked={value === network}
          onClick={() => onChange(network)}
          className={
            value === network
              ? "rounded-sm bg-surface-elevated px-2.5 py-1 text-caption text-ink"
              : "rounded-sm px-2.5 py-1 text-caption text-ink-muted"
          }
        >
          {network === "evm" ? "EVM" : "Solana"}
        </button>
      ))}
    </div>
  );
}
