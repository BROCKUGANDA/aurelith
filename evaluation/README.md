# `evaluation/` — retrieval quality harness

Measures the **retrieval** half of RAG with the production code, on an authored
corpus, deterministically. It answers one question: *given a labelled query, does
the ranker put a relevant chunk in the top five?*

```bash
cd evaluation
npm run eval            # run, write results/<UTC>.json + .md, print the report
npm run eval:json       # same, but print the machine-readable result to stdout
npm run eval:verify     # determinism check: two in-process runs must be identical
npm run eval:check      # compare against baseline.json; non-zero on regression or drift
npm run typecheck       # tsc over the imported production sources (noEmit)
```

No install step. No dependencies. Node ≥ 22.6 (type stripping); the harness has
also been run on Node 26.

## What it actually measures

| Stage | Implementation | Source |
|---|---|---|
| Chunking | the production chunker, default bounds (min 800 / max 1200 chars, 120 overlap) | `functions/src/knowledge/chunk.ts` |
| Ranking | the production BM25 (`k1 = 1.5`, `b = 0.75`, heading boost 2×) | `functions/src/knowledge/bm25.ts` |
| Corpus | 25 authored documents, 78 chunks | `datasets/retrieval-v1/corpus/*.md` |
| Labels | 40 queries (35 answerable, 5 deliberately unanswerable) | `datasets/retrieval-v1/queries.jsonl` |

The two production modules are imported **unmodified** through `lib/loader.mjs`,
an ESM hook that resolves the project's extensionless CommonJS-style imports to
`.ts`. Nothing is copied into this package, so a change to the chunker or the
ranker is measured the next time the harness runs. `functions/` is never written.

## The numbers

| Metric | Definition |
|---|---|
| **Recall@k** | fraction of answerable queries whose top *k* contains at least one labelled chunk |
| **MRR** | mean of `1 / rank` of the first labelled chunk; 0 if it is not returned |
| **nDCG@5** | binary-gain nDCG at 5, ideal DCG over `min(labelled, 5)` positions |
| **Unanswerable FP rate** | fraction of unanswerable queries whose top hit scores at or above the pre-registered floor (currently `1.0`) |

Answerable-only metrics exclude the five unanswerable queries, which have no
relevant chunk and therefore no recall to measure. They are scored separately —
otherwise a system that answers nothing would look perfect.

## What these numbers do NOT mean

- **Lexical only.** There are no embeddings, no semantic search, no reranker and no
  cross-encoder. This measures BM25 in isolation. A paraphrase that shares no
  token with the source chunk cannot be retrieved, by construction.
- **Not production data.** The corpus is authored by the team, in the product's own
  vocabulary. Real user documents are longer, messier, and multilingual; expect
  the numbers to fall on real corpora.
- **Not answer quality.** Retrieval is necessary, not sufficient. A model can be
  handed the right chunk and still answer badly; this harness cannot see that.
- **Not latency.** BM25 over 78 chunks is sub-millisecond and says nothing about
  the cost of embedding 100k chunks.
- **Not comparable across corpora.** Raw BM25 scores depend on corpus size and
  term distribution. Recall@5 is comparable; the *score floor* is not.

## The threshold rule (normative)

**Thresholds may not be tuned on this query set without recording it.** The score
floor is pre-registered (`SCORE_FLOOR = 1.0` in `runner.mjs`) and was chosen before
the first run. If a future run adopts a different floor, the change must appear in
the commit message with the split it was chosen on — and the evaluation numbers
before and after must both be reported. Picking a floor by looking at these 40
queries and then quoting the improved result is how a benchmark becomes a
marketing artefact.

The same rule applies to chunk bounds, BM25 parameters and label edits. A label
fix is allowed when the labelled chunk demonstrably does not contain the answer
(the harness's label sanity check flags zero-overlap labels); a label fix made
because the ranker missed is not a fix, it is tuning.

## Determinism

Same inputs ⇒ byte-identical output. The JSON payload contains **no timestamps**;
the filename carries the time. Ties are broken by chunk id, and the BM25
implementation already does that. `npm run eval:verify` runs the pipeline twice in
one process and fails on any difference; CI additionally runs the process twice
and diffs the two files.

`results/<UTC>.json` carries a `corpus.sha256` and `queries.sha256`, so a result
can be proved to belong to a specific dataset.

## Layout

```
datasets/retrieval-v1/
  corpus/*.md            25 documents (303-411 words each)
  queries.jsonl          40 labelled queries: {queryId, type, query, relevantChunkIds, notes}
baseline.json            frozen metrics + dataset hashes (the regression reference)
results/<UTC>.json       full per-query detail + diagnostics
results/<UTC>.md         the human report
runner.mjs               the harness
lib/loader.mjs           extensionless-TS resolution hook
lib/register.mjs         registers the hook
```

`typecheck` compiles only the three production files this harness imports, with
`noEmit`. It is a canary for "the production modules still typecheck in a clean
config", not a second build.
