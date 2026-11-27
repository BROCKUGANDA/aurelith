# Solana settlement verification

Solana settlement follows the same two-step shape as EVM: observe, then judge.
The differences are cluster identity, commitment, and the shape of a transfer.

## Cluster identity is a genesis hash

A Solana RPC URL is a nickname; the network identity is the genesis hash. The
intent stores the genesis hash it was created for, and the adapter compares the
RPC's genesis hash to it. A devnet URL pointed at a mainnet intent produces
`PAYMENT_NETWORK_MISMATCH` rather than a settlement against the wrong ledger.

## Commitment ladder

Solana exposes three commitment levels, ranked `processed < confirmed <
finalized`. The validator requires at least the policy's commitment. The intent
for money movement is normally `finalized`, because a confirmed transaction can
still be dropped in a fork. A commitment below policy produces `PAYMENT_PENDING`
with both levels named.

## Reading the transfer

The adapter fetches the transaction and inspects its instructions. A supported
payment is either a `transferChecked` SPL instruction to the intent's recipient
with the intent's mint, or a system transfer of native SOL — the latter is
declared in the type surface but not enabled for settlement. Memo matching uses
the reference the intent carries, so two identical amounts sent by different
buyers remain distinguishable.

## Atomic units

SPL amounts are integers denominated in the mint's decimals. Conversion from
minor currency units multiplies by ten to the power of decimals, and the result
must fit in an unsigned 64-bit integer. An amount that would overflow is refused
rather than truncated, because a truncated amount is an underpayment that looks
successful.

## Ledger identity

The ledger id is derived from the genesis hash and the signature. The same
signature observed twice resolves to the same ledger document, so the second
verification returns the first settlement. A signature from another cluster
resolves to a different id and cannot collide.

## Why memo matching matters

Two buyers can send the same amount to the same treasury at the same minute.
Without a per-intent reference, the only way to attribute a transfer is timing,
which is a guess. The intent therefore carries a reference value that the buyer
includes in the transfer, and matching is by reference first and amount second.
An unmatched transfer is left unclaimed rather than assigned to the nearest
plausible intent.
