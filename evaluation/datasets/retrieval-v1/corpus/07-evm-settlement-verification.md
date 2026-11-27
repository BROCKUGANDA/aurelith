# EVM settlement verification

EVM payments are verified by reading a mined transaction, never by trusting a
client claim. The read is done by a dedicated adapter and the judgement by a
pure validator.

## The observation

`observeEvmTransfer` creates a viem public client against the server-side RPC for
the intent's chain, with a fifteen second timeout and a single retry. It first
reads the chain id; a mismatch between the RPC's chain and the intent's chain id
is reported as `PAYMENT_NETWORK_MISMATCH` with both values, because the useful
fact is not "wrong" but "wrong network, here are the two ids".

It then fetches the receipt. For a token payment it parses ERC-20 `Transfer`
logs and sums the transfers addressed to the intent's recipient; for a native
payment it reads the transaction value. Confirmations are computed as
`latestBlock − minedBlock + 1`.

## The judgement

`validateEvmSettlement` compares the observation to the intent and the policy.
It requires the exact recipient, the exact token, and an amount at least equal to
the expected atomic units. Overpayment is accepted without inventing a refund,
because the ledger records what moved and a partial refund is a business
decision, not a validator decision.

Confirmations below the policy threshold produce `PAYMENT_PENDING` with a reason
that includes both the observed and required counts. That is not an error state:
the transaction exists and will settle when it matures.

## Replay resistance

The ledger document id is a function of the chain id and the transaction hash.
Two verifications of the same transaction therefore collide on one document, and
the second returns the first settlement instead of granting twice. A hash that
exists on a different chain produces a different id, so cross-chain collisions
are impossible by construction.

## What is not verified

There is no nonce tracking, no mempool observation, and no EIP-712 signature
path. Verification reads a mined transaction; it does not accept a promise to
send one. ERC-721 and ERC-1155 transfers are not supported — only ERC-20 and
native value.

## Gas and fee direction

Fees are not part of settlement. The intent records the amount that must arrive at
the treasury address; the gas the buyer paid is their own cost and is not
deducted from the amount. That keeps the comparison exact and avoids a class of
bug where a fee estimate changes between quote and confirmation. A buyer who
underpays because they chose the wrong amount is caught by the amount check, not
by a fee reconciliation.
