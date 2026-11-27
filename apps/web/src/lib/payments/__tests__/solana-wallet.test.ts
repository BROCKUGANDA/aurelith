// @vitest-environment node
import { describe, expect, it } from "vitest";
import { Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import type { Transaction } from "@solana/web3.js";
import {
  assertSolanaCluster,
  buildSolanaTransfer,
  connectSolanaWallet,
  sendSolanaTransfer,
  type SolanaConnectionLike,
  type SolanaProvider,
  type SolanaWallet,
} from "@/lib/payments/solana-wallet";

const USDC_MINT = new PublicKey("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v");
const GENESIS = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d";
const TOKEN_PROGRAM_ID = new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");

function fakeConnection(options: {
  readonly genesisHash?: string;
  readonly accountExists?: boolean;
  readonly blockhash?: string;
} = {}) {
  const calls: string[] = [];
  const connection: SolanaConnectionLike = {
    getAccountInfo: async () => {
      calls.push("getAccountInfo");
      return options.accountExists === true ? { lamports: 1 } : null;
    },
    getGenesisHash: async () => {
      calls.push("getGenesisHash");
      return options.genesisHash ?? GENESIS;
    },
    getLatestBlockhash: async () => {
      calls.push("getLatestBlockhash");
      return { blockhash: options.blockhash ?? "11111111111111111111111111111111", lastValidBlockHeight: 1 };
    },
  };
  return { connection, calls };
}

function fakeProvider(publicKey: PublicKey) {
  const signed: Transaction[] = [];
  const provider: SolanaProvider = {
    connect: async () => ({ publicKey: { toString: () => publicKey.toBase58() } }),
    signAndSendTransaction: async (transaction) => {
      signed.push(transaction);
      return { signature: "5".repeat(64) };
    },
  };
  return { provider, signed };
}

describe("Solana transfer construction", () => {
  it("builds a native SystemProgram transfer", async () => {
    const { connection, calls } = fakeConnection();
    const payer = Keypair.generate().publicKey;
    const recipient = Keypair.generate().publicKey;

    const built = await buildSolanaTransfer({
      connection,
      payer: payer.toBase58(),
      recipient: recipient.toBase58(),
      atomicAmount: 1_000_000_000n,
      mint: null,
      decimals: null,
    });

    expect(built.kind).toBe("native");
    expect(built.transaction.instructions).toHaveLength(1);
    expect(built.transaction.instructions[0]?.programId.equals(SystemProgram.programId)).toBe(true);
    expect(calls).toEqual([]); // no account lookup needed for native
  });

  it("builds SPL: creates a missing recipient ATA, then transfers the intent's atomic amount", async () => {
    const { connection } = fakeConnection({ accountExists: false });
    const payer = Keypair.generate().publicKey;
    const recipient = Keypair.generate().publicKey;

    const built = await buildSolanaTransfer({
      connection,
      payer: payer.toBase58(),
      recipient: recipient.toBase58(),
      atomicAmount: 29_000_000n,
      mint: USDC_MINT.toBase58(),
      decimals: 6,
    });

    expect(built.kind).toBe("spl");
    expect(built.destinationAta).not.toBeNull();
    expect(built.transaction.instructions).toHaveLength(2);

    const transfer = built.transaction.instructions[1];
    expect(transfer?.programId.equals(TOKEN_PROGRAM_ID)).toBe(true);
    const data = transfer?.data ?? new Uint8Array();
    expect(data[0]).toBe(3); // spl-token TokenInstruction.Transfer discriminator
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    expect(view.getBigUint64(1, true)).toBe(29_000_000n);

    // Instruction account order is [source, destination, owner]: keys[1] is the
    // deterministic ATA for the intent's mint + recipient.
    expect(transfer?.keys[1]?.pubkey.toBase58()).toBe(built.destinationAta);
  });

  it("skips ATA creation when the account already exists", async () => {
    const { connection, calls } = fakeConnection({ accountExists: true });
    const built = await buildSolanaTransfer({
      connection,
      payer: Keypair.generate().publicKey.toBase58(),
      recipient: Keypair.generate().publicKey.toBase58(),
      atomicAmount: 1n,
      mint: USDC_MINT.toBase58(),
      decimals: 6,
    });
    expect(calls).toEqual(["getAccountInfo"]);
    expect(built.transaction.instructions).toHaveLength(1);
  });

  it("refuses SPL without decimals from the intent", async () => {
    const { connection } = fakeConnection();
    await expect(
      buildSolanaTransfer({
        connection,
        payer: Keypair.generate().publicKey.toBase58(),
        recipient: Keypair.generate().publicKey.toBase58(),
        atomicAmount: 1n,
        mint: USDC_MINT.toBase58(),
        decimals: null,
      }),
    ).rejects.toMatchObject({ code: "INTERNAL_ERROR" });
  });
});

describe("cluster guard runs before any signing", () => {
  it("refuses a mismatched genesis hash with zero sign calls", async () => {
    const { connection, calls } = fakeConnection({ genesisHash: "DifferentClusterGenesis1111111111111111111111" });
    const payer = Keypair.generate();
    const { provider, signed } = fakeProvider(payer.publicKey);

    await expect(
      sendSolanaTransfer({
        connection,
        wallet: { provider, publicKey: payer.publicKey.toBase58(), providerName: "Fake" },
        payer: payer.publicKey.toBase58(),
        recipient: Keypair.generate().publicKey.toBase58(),
        atomicAmount: 1n,
        mint: null,
        decimals: null,
        expectedGenesisHash: GENESIS,
      }),
    ).rejects.toMatchObject({ code: "PAYMENT_NETWORK_MISMATCH" });

    expect(signed).toHaveLength(0);
    expect(calls).toEqual(["getGenesisHash"]);
    expect(calls).not.toContain("getLatestBlockhash");
  });

  it("signs on the matching cluster and sets blockhash + fee payer", async () => {
    const { connection } = fakeConnection({ genesisHash: GENESIS, blockhash: "11111111111111111111111111111111" });
    const payer = Keypair.generate();
    const { provider, signed } = fakeProvider(payer.publicKey);
    const wallet: SolanaWallet = { provider, publicKey: payer.publicKey.toBase58(), providerName: "Fake" };

    const result = await sendSolanaTransfer({
      connection,
      wallet,
      payer: payer.publicKey.toBase58(),
      recipient: Keypair.generate().publicKey.toBase58(),
      atomicAmount: 5n,
      mint: null,
      decimals: null,
      expectedGenesisHash: GENESIS,
    });

    expect(result.signature).toBe("5".repeat(64));
    expect(signed).toHaveLength(1);
    expect(signed[0]?.recentBlockhash).toBe("11111111111111111111111111111111");
    expect(signed[0]?.feePayer?.toBase58()).toBe(payer.publicKey.toBase58());
  });

  it("maps an unreachable RPC to NETWORK_UNAVAILABLE", async () => {
    await expect(
      assertSolanaCluster({
        connection: {
          getGenesisHash: async () => {
            throw new Error("fetch failed");
          },
        },
        expectedGenesisHash: GENESIS,
      }),
    ).rejects.toMatchObject({ code: "NETWORK_UNAVAILABLE" });
  });
});

describe("wallet discovery", () => {
  it("reports INTEGRATION_UNAVAILABLE with the detected list when nothing is injected", async () => {
    const scope = globalThis as unknown as Record<string, unknown>;
    scope["phantom"] = undefined;
    scope["solflare"] = undefined;
    scope["backpack"] = undefined;

    await expect(connectSolanaWallet()).rejects.toMatchObject({ code: "INTEGRATION_UNAVAILABLE" });
  });

  it("connects through an injected Phantom-shaped provider", async () => {
    const payer = Keypair.generate();
    const { provider } = fakeProvider(payer.publicKey);
    const scope = globalThis as unknown as Record<string, unknown>;
    scope["phantom"] = { solana: provider };

    const wallet = await connectSolanaWallet();
    expect(wallet.providerName).toBe("Phantom");
    expect(wallet.publicKey).toBe(payer.publicKey.toBase58());

    scope["phantom"] = undefined;
  });
});
