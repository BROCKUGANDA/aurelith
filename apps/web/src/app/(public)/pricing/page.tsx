import Link from "next/link";
import type { Metadata } from "next";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  CANONICAL_ENTITLEMENT_KEYS,
  FREE_TIER_ENTITLEMENTS,
  PLAN_LIST,
  formatMinor,
  groupEntitlementKeys,
  type CanonicalEntitlementKey,
} from "@/lib/billing/plan-catalog";

export const metadata: Metadata = {
  title: "Pricing",
  description:
    "AURELITH plans: Starter, Pro and Enterprise. Prices and entitlement keys are published as data from the canonical plan catalog, not marketing copy.",
};

const FREE_TIER = new Map(FREE_TIER_ENTITLEMENTS.map((entry) => [entry.key, entry.quotaRemaining]));
const UNITS = new Intl.NumberFormat("en-US");

/** Keys a plan adds beyond the plan before it — the honest way to say "everything in X". */
function addedKeys(index: number): readonly CanonicalEntitlementKey[] {
  const plan = PLAN_LIST[index];
  const previous = PLAN_LIST[index - 1];
  if (plan === undefined) return [];
  if (previous === undefined) return plan.entitlementKeys;
  return plan.entitlementKeys.filter((key) => !previous.entitlementKeys.includes(key));
}

export default function PricingPage() {
  return (
    <main id="main" tabIndex={-1}>
      <section className="mx-auto w-full max-w-[var(--layout-content)] px-4 pt-14 pb-10 sm:px-6">
        <div className="flex max-w-2xl flex-col gap-3">
          <Badge tone="accent" size="sm" className="w-fit">
            Pricing
          </Badge>
          <h1 className="text-title text-ink">Plans that state their limits</h1>
          <p className="text-body text-ink-muted">
            Every row below is a canonical entitlement key from the plan catalog. Enforcement is
            implemented per key — a listed key is a capability the product names, not a promise that
            every surface gates on it today. Where a capability is not in your plan, the product says
            so instead of failing silently.
          </p>
        </div>

        <div className="mt-8 grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {PLAN_LIST.map((plan, index) => {
            const isEnterprise = plan.planId === "enterprise";
            return (
              <Card
                key={plan.planId}
                variant={plan.planId === "pro" ? "gradient" : "elevated"}
                className="flex flex-col"
              >
                <CardHeader>
                  <div className="flex items-center justify-between gap-2">
                    <CardTitle>{plan.displayName}</CardTitle>
                    {plan.planId === "pro" ? (
                      <Badge tone="accent" size="sm">
                        Most capable self-serve
                      </Badge>
                    ) : null}
                  </div>
                  <p className="text-caption text-ink-muted">
                    Plan id <code className="font-mono">{plan.planId}</code>
                  </p>
                </CardHeader>
                <CardContent className="flex flex-1 flex-col gap-4">
                  <p className="font-mono text-numeric tabular-nums text-ink">
                    {formatMinor(plan.amountMinor, plan.currency)}
                    <span className="ml-1 font-sans text-caption font-normal text-ink-muted">
                      / {plan.intervalDays} days
                    </span>
                  </p>

                  <p className="text-caption text-ink-muted">
                    {plan.entitlementKeys.length} of {CANONICAL_ENTITLEMENT_KEYS.length} entitlement
                    keys
                    {plan.quota === undefined
                      ? null
                      : ` · ${UNITS.format(plan.quota.units)} cloud units per period`}
                    .
                  </p>

                  <div className="flex flex-col gap-1.5">
                    <p className="text-label font-medium text-ink-secondary">
                      {index === 0 ? "Includes" : "Adds to the plan below"}
                    </p>
                    <ul className="flex flex-col gap-1">
                      {addedKeys(index).map((key) => (
                        <li key={key} className="flex items-start gap-1.5 text-caption text-ink-secondary">
                          <span aria-hidden="true" className="mt-1.5 size-1.5 shrink-0 rounded-full bg-accent" />
                          <span className="font-mono">{key}</span>
                        </li>
                      ))}
                    </ul>
                  </div>

                  <div className="mt-auto pt-2">
                    {isEnterprise ? (
                      <Link
                        href="/contact"
                        className="inline-flex h-9 w-full items-center justify-center rounded-sm border border-line bg-surface-secondary text-label font-medium text-ink transition-colors duration-fast hover:bg-surface-elevated"
                      >
                        Contact about a contract
                      </Link>
                    ) : (
                      <Link
                        href="/app/billing/plans"
                        className="inline-flex h-9 w-full items-center justify-center rounded-sm bg-accent text-label font-medium text-accent-fg transition-colors duration-fast hover:bg-accent-hover"
                      >
                        Open plan selection
                      </Link>
                    )}
                    <p className="mt-2 text-[11px] text-ink-muted">
                      Card checkout is not connected in this deployment. Plan changes and crypto
                      settlement are implemented server-side; no payment provider account is
                      configured.
                    </p>
                  </div>
                </CardContent>
              </Card>
            );
          })}
        </div>
      </section>

      <section aria-labelledby="matrix" className="mx-auto w-full max-w-[var(--layout-content)] px-4 pb-16 sm:px-6">
        <h2 id="matrix" className="text-section text-ink">
          Entitlement matrix
        </h2>
        <p className="mt-1 max-w-2xl text-body text-ink-muted">
          “Free tier” is the set the product grants without a subscription, with the quota it carries.
          Plan quotas are the cloud-unit allowance declared in the catalog for{" "}
          <code className="font-mono text-caption">intelligence.cloud</code>.
        </p>

        <div className="mt-5 w-full overflow-x-auto rounded-md border border-line">
          <table className="w-full min-w-[52rem] border-collapse text-left text-body">
            <caption className="sr-only">Plan entitlement comparison</caption>
            <thead className="border-b border-line bg-surface-secondary/60">
              <tr>
                <th scope="col" className="px-3 py-2.5 text-label font-medium text-ink-muted">
                  Entitlement key
                </th>
                <th scope="col" className="px-3 py-2.5 text-label font-medium text-ink-secondary">
                  Free tier
                </th>
                {PLAN_LIST.map((plan) => (
                  <th
                    key={plan.planId}
                    scope="col"
                    className="px-3 py-2.5 text-label font-medium text-ink-secondary"
                  >
                    {plan.displayName}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-line-subtle">
              {groupEntitlementKeys().map((group) => (
                <FragmentGroup
                  key={group.domain}
                  domain={group.domain}
                  keys={group.keys}
                  columnCount={2 + PLAN_LIST.length}
                />
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </main>
  );
}

/** Domain heading row followed by one row per canonical key. */
function FragmentGroup({
  domain,
  keys,
  columnCount,
}: {
  readonly domain: string;
  readonly keys: readonly CanonicalEntitlementKey[];
  readonly columnCount: number;
}) {
  return (
    <>
      <tr className="bg-surface-secondary/40">
        <th scope="colgroup" colSpan={columnCount} className="px-3 py-2 text-label text-ink-secondary">
          {domain}
        </th>
      </tr>
      {keys.map((key) => {
        const freeQuota = FREE_TIER.get(key);
        return (
          <tr key={key} className="hover:bg-surface-secondary/40">
            <th scope="row" className="px-3 py-2.5 font-mono text-caption font-normal text-ink-secondary">
              {key}
            </th>
            <td className="px-3 py-2.5 text-caption text-ink-muted">
              {freeQuota === undefined ? "—" : UNITS.format(freeQuota)}
            </td>
            {PLAN_LIST.map((plan) => (
              <td key={plan.planId} className="px-3 py-2.5 text-caption text-ink-muted">
                {plan.entitlementKeys.includes(key) ? "Included" : "—"}
              </td>
            ))}
          </tr>
        );
      })}
    </>
  );
}
