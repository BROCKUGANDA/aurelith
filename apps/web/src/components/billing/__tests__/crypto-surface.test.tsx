import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { CryptoCheckout } from "../crypto-surface";
import type * as EvmWalletModule from "@/lib/payments/evm-wallet";
import type * as SolanaWalletModule from "@/lib/payments/solana-wallet";

const mocks = vi.hoisted(() => ({
  createIntent: vi.fn(),
  connectEvm: vi.fn(),
  sendEvm: vi.fn(),
  paymentsAcceptNew: vi.fn(),
}));

vi.mock("@/lib/data/hooks", () => ({
  useOrgContext: () => ({
    context: { orgId: "org-a", orgName: "Example", isAdmin: true, roleIds: ["org.admin"] },
    error: null,
  }),
}));
vi.mock("@tanstack/react-query", () => ({ useQueryClient: () => ({}) }));
vi.mock("@/lib/data/cache-invalidation", () => ({ invalidateBillingAfterSettlement: vi.fn() }));
vi.mock("@/lib/data/repositories/billing", () => ({
  createPaymentIntent: mocks.createIntent,
  verifyEvmPayment: vi.fn(),
  verifySolanaPayment: vi.fn(),
}));
vi.mock("@/lib/config/remote-config", () => ({
  useRemoteConfigSnapshot: () => ({ paymentsAcceptNew: mocks.paymentsAcceptNew() }),
}));
vi.mock("@/lib/payments/evm-wallet", async (importOriginal) => ({
  ...await importOriginal<typeof EvmWalletModule>(),
  detectEvmProvider: () => ({}),
  connectEvmWallet: mocks.connectEvm,
  sendEvmTransfer: mocks.sendEvm,
}));
vi.mock("@/lib/payments/solana-wallet", async (importOriginal) => ({
  ...await importOriginal<typeof SolanaWalletModule>(),
  detectSolanaWallet: () => null,
  detectedSolanaWalletNames: () => [],
}));

describe("CryptoCheckout intent expiry", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(Date, "now").mockReturnValue(1_700_000_000_000);
    mocks.paymentsAcceptNew.mockReturnValue(true);
    mocks.connectEvm.mockResolvedValue({ address: `0x${"1".repeat(40)}`, chainId: 1 });
    mocks.sendEvm.mockResolvedValue(`0x${"2".repeat(64)}`);
    mocks.createIntent.mockResolvedValue({
      intentId: "intent-a",
      status: "PENDING",
      planId: "starter",
      amountMinor: 2900,
      currency: "USD",
      network: "evm",
      chainId: 1,
      genesisHash: null,
      asset: "ETH",
      tokenAddress: null,
      assetDecimals: 18,
      recipient: `0x${"3".repeat(40)}`,
      expiresAtMs: Date.now() - 1,
    });
  });

  it("disables wallet payment and never signs an expired intent", async () => {
    render(<CryptoCheckout />);
    fireEvent.click(screen.getByRole("button", { name: "Create payment intent" }));
    fireEvent.click(await screen.findByRole("button", { name: "Connect wallet" }));

    const send = await screen.findByRole("button", { name: "Send payment" });
    expect(send).toBeDisabled();
    fireEvent.click(send);
    expect(mocks.sendEvm).not.toHaveBeenCalled();
  });

  it("disables intent creation while the payments freeze is active", () => {
    mocks.paymentsAcceptNew.mockReturnValue(false);
    render(<CryptoCheckout />);
    expect(screen.getByRole("button", { name: "Create payment intent" })).toBeDisabled();
    expect(mocks.createIntent).not.toHaveBeenCalled();
  });
});
