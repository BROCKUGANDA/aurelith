/** Injected wallet globals. Declared as unknown; the adapters narrow at runtime. */
declare global {
  interface Window {
    ethereum?: unknown;
    phantom?: { solana?: unknown };
    solflare?: unknown;
    backpack?: unknown;
  }
}

export {};
