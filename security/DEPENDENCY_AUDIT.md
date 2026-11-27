# AURELITH — Dependency & Supply-Chain Audit

**Snapshot 2026-11-27.** Re-run the commands before quoting advisory counts.

## Current result

| Tree | Command | High | Critical | Moderate |
|---|---|---:|---:|---:|
| web workspace | `pnpm audit --audit-level=high` | 0 | 0 | 4 |
| Functions | `npm audit --audit-level=high` | 0 | 0 | 21 |

## Remediations completed

- Upgraded Functions Vitest to `5.1.2`, removing the critical Tinypool/mocker advisories.
- Pinned `@grpc/grpc-js` to `1.14.7` in both trees.
- Pinned `stream-json` to `3.9.0` for Functions.
- Removed `@solana/spl-token` and its unpatched `bigint-buffer` dependency from the web client.
- Replaced SPL helper calls with equivalent native Solana `TransactionInstruction` construction for ATA creation and token transfer; all 9 wallet tests pass.
- Kept `exceljs` instead of the vulnerable `xlsx` package.

## Remaining moderate advisories

The remaining findings are transitive through Firebase Admin/Functions, Firebase Tools, Solana web3 and legacy Google Cloud libraries. The audit tool's suggested fixes include major rewrites or downgrades, so they were not applied blindly.

| Package/group | Reachability | Decision |
|---|---|---|
| `@opentelemetry/core`, `glob`, `minimatch` | Firebase Tools / local emulator and deploy path | defer until a compatible Firebase Tools/Admin upgrade is validated |
| `uuid`, `gaxios`, `google-gax`, `retry-request`, `teeny-request` | Admin SDK and provider clients | defer to a coordinated Firebase Admin/Functions upgrade |
| `jayson`, `stream-json`, `uuid` via Solana web3 | server transaction inspection and client RPC | defer to a coordinated Solana web3 major upgrade |
| `exceljs` transitive `uuid` | server-side XLSX parsing with strict size/type limits | monitor; replace parser if a compatible patch appears |

## Reproduction

```bash
pnpm audit --audit-level=high
cd functions && npm audit --audit-level=high
```

No claim is made that the remaining transitive code is unreachable in every configuration. The current evidence is limited to severity, dependency path and the application's input/runtime boundaries.
