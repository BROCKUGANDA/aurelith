# AURELITH — Evaluation

**Snapshot 2026-11-26, turn 9.** Scope: retrieval quality, lexical baseline. This is
the first place in the repository where a product-quality number is **measured**
rather than asserted, and it exists because BM25 is deterministic — the measurement
is reproducible today, with no model in the loop.

Artifact of record: `evaluation/results/2026-11-26T09-50-36-730Z.json` (byte-identical to
`…T09-50-38-207Z.json`, which proves determinism).

---

## 1. Methodology

### 1.1 Dataset versioning

A dataset is a directory under `evaluation/datasets/<name>/` containing a corpus and
a label file. Changing either changes the dataset's hash, and a hash change
invalidates the frozen baseline on purpose:

| Artifact | Field | Meaning |
|---|---|---|
| corpus | `corpus.sha256` | hash over `(filename, content-hash)` for every document |
| labels | `queries.sha256` | hash of `queries.jsonl` |

A result JSON carries both hashes, so a number can be proved to belong to a
specific corpus and label set. `npm run eval:check` refuses to compare across a
hash change rather than silently reporting an improvement produced by an easier
dataset.

`retrieval-v1` is the only dataset. It is **authored**, not collected: 25 documents
of 303–411 words in the product's own vocabulary, chosen to cover hybrid routing,
entitlements, quota reservation, payment settlement on three rails, tenant
isolation, rules, agent runs, tool authorisation, chunking, grounding, ingestion,
SSO/MFA, retention, audit chain, rate limits, offline sync, error taxonomy,
metering, workflow idempotency and backup. 78 chunks at the production chunker's
default bounds.

### 1.2 Labelling rules

1. **A label points at a chunk that contains the answer**, not at a chunk that is
   merely on the same topic. A reader must be able to answer the query from the
   labelled chunk alone.
2. **Multiple labels are allowed** when the answer genuinely spans chunks (the
   two-hop queries do this deliberately).
3. **Relevance is binary.** No graded judgements: a chunk either supports the
   answer or it does not. Graded labels would need a second annotator to be
   meaningful and this is a single-author corpus.
4. **Unanswerable queries carry `relevantChunkIds: []`.** They exist to measure
   false positives, and they must be answerable from *nothing* in the corpus — not
   merely hard.
5. **Label edits are declared.** A label may be corrected when the labelled chunk
   demonstrably does not contain the answer; the harness's sanity check flags
   labels with zero lexical overlap for exactly this reason. A label may **not** be
   moved because the ranker missed it — that is tuning.
6. **The query mix is fixed in advance:** 10 exact-term, 9 paraphrase, 5 two-hop,
   4 heading-only, 4 acronym, 3 negation, 5 unanswerable.

### 1.3 Metric definitions

With `R(q)` the labelled chunk set for query `q`, `r_k(q)` the top-k returned ids:

$$\mathrm{Recall@}k=\frac{1}{|Q_a|}\sum_{q\in Q_a}\mathbb{1}\big[R(q)\cap r_k(q)\neq\varnothing\big]$$

$$\mathrm{MRR}=\frac{1}{|Q_a|}\sum_{q\in Q_a}\frac{1}{\mathrm{rank}_q},\quad \mathrm{rank}_q=\min\{i: r_i(q)\in R(q)\}$$

$$\mathrm{nDCG@}5=\frac{1}{|Q_a|}\sum_{q\in Q_a}\frac{\mathrm{DCG@}5(q)}{\mathrm{IDCG@}5(q)},\quad \mathrm{DCG@}5=\sum_{i=1}^{5}\frac{\mathbb{1}[r_i\in R]}{\log_2(i+1)}$$

$$\mathrm{FPR}=\frac{1}{|Q_u|}\sum_{q\in Q_u}\mathbb{1}\big[\mathrm{score}(r_1(q))\ge \tau\big],\quad \tau=1.0$$

`Q_a` is the 35 answerable queries, `Q_u` the 5 unanswerable ones. Answerable-only
metrics exclude `Q_u` because there is nothing to recall.

**On τ.** The floor is pre-registered at `1.0` in `runner.mjs` and was chosen
before the first run. It is *not* tuned. Raw BM25 scores are corpus-dependent, so τ
is comparable only to runs on this corpus — which is part of why the measured
false-positive rate below is a finding rather than a passing grade.

### 1.4 Determinism

Chunking and BM25 are pure functions. The harness sorts corpus files, sorts labels
by input order, and the ranker breaks score ties by chunk id. The result payload
contains no timestamps; the filename carries the time. Verified three ways:

| Check | How | Result |
|---|---|---|
| In-process | `npm run eval:verify` runs the pipeline twice and compares strings | identical, 84 100 bytes |
| Cross-process | two separate `node` invocations, `diff` the JSON | identical, `sha256 2eabbaff…` |
| Committed artifacts | both files retained in `evaluation/results/` | identical |

### 1.5 Controlled benchmark vs production telemetry

These are different instruments and must not be mixed in one claim.

| | Controlled benchmark (this document) | Production telemetry |
|---|---|---|
| Input | fixed authored corpus, fixed labels | whatever users upload and ask |
| Question | "did the ranker improve?" | "is retrieval healthy right now?" |
| Owners | engineering | operations |
| Comparability | across releases, on this corpus | across time, per tenant |
| Failure mode | overfitting to 40 labels | alert fatigue |
| Exists today? | **yes** | **no** — there is no retrieval telemetry in production yet |

A benchmark number may never be presented as a product metric, and a production
dashboard may never be used to claim an algorithmic improvement.

---

## 2. First real baseline

**Baseline, corpus v1, lexical only.** Full detail:
`evaluation/results/2026-11-26T09-50-36-730Z.json` · 25 documents · 78 chunks ·
40 queries (35 answerable / 5 unanswerable) · BM25 `k1=1.5, b=0.75, headingBoost=2`.

| Metric | Value |
|---|---|
| Recall@1 | **74.3 %** |
| Recall@3 | **88.6 %** |
| **Recall@5** | **94.3 %** |
| MRR | **0.821** |
| nDCG@5 | **0.806** |
| Unanswerable false-positive rate (τ = 1.0) | **100 %** (5 of 5) |

| Query type | n | Recall@5 | MRR | nDCG@5 |
|---|---|---|---|---|
| acronym | 4 | 100 % | 1.000 | 1.000 |
| exact-term | 10 | 90 % | 0.839 | 0.804 |
| heading-only | 4 | 100 % | 1.000 | 1.000 |
| negation | 3 | 100 % | 0.611 | 0.710 |
| paraphrase | 9 | 88.9 % | 0.611 | 0.574 |
| two-hop | 5 | 100 % | 1.000 | 0.975 |

### 2.1 What the numbers say

- **Ranking is decent; the paraphrase/negation tail is where it hurts.** MRR 0.611
  for both types means the right chunk is often found but rarely first. That is a
  ranking problem, not a recall problem — which is exactly what a reranker or a
  semantic index would address, and exactly what BM25 alone cannot.
- **The false-positive rate is the interesting failure.** All five unanswerable
  queries scored above τ. The diagnostics explain why: unanswerable top scores
  span **5.96–8.54**, answerable top scores span **6.35–22.57**. The two
  distributions overlap almost completely at the bottom, so **no absolute BM25
  score separates them**: raising the floor to 6 still admits 4 of 5 unanswerable
  queries while removing zero answerable ones. `docs/PRD.md` AC-E3 ("no chunk
  above the relevance floor") therefore cannot be implemented with a raw absolute
  threshold. The mechanism has to be relative (margin over the best non-matching
  term, per-query normalised score) or post-retrieval (citation sufficiency check
  at generation time). The baseline proves the floor is the wrong instrument
  rather than guessing that it might be.
- **Heading-only queries score 100 %.** The 2× heading boost is doing what it was
  designed to do, and it is worth keeping.
- **One label was wrong and was corrected before freezing** (`q31`, SPL/decimals
  text is in chunk 1 not chunk 0). It was found by a mechanical zero-overlap
  check, not by inspecting a bad score — the distinction matters.

### 2.2 What these numbers are not

Lexical only — no embeddings, no reranker, no cross-encoder. Authored corpus, not
user data. Retrieval only, not answer quality. Not latency. Not comparable to any
published benchmark, and not comparable to another corpus's score floor.

### 2.3 Did the query set leak into any choice? (disclosure)

Direct answer: **the operating threshold did not, one label did, and two artefacts were added afterwards for explanation only.** Item by item:

| Choice | Made when | Used these 40 queries? | Disclosure |
|---|---|---|---|
| `SCORE_FLOOR = 1.0` | while authoring the runner, **before the first run** | no — a round number chosen a priori | Pre-registered. It turned out to be useless (5/5 false positives), which is a result, not a tuning opportunity. |
| `K = 5` | task specification | no | Fixed by the deliverable, not by results. |
| `≥ 2 points` regression gate | before freezing | no — derived from dataset arithmetic (one query = 2.86 points at n=35) | A threshold tied to resolution, not to observed variance. |
| chunk bounds / BM25 `k1,b,boost` | production defaults | no | Untouched; changing them would invalidate every label. |
| `floorSensitivity` diagnostic (floors 1–6) | **after** seeing the 100 % FP rate | yes — the floors were chosen to explain the result | Analysis, not selection: no floor was adopted, and the table exists to show *why* no floor works. Reported here rather than hidden. |
| label fix `q31` (08:0 → 08:1) | **after** the first run showed a miss | yes — but justified mechanically: the labelled chunk shared **zero** tokens with the query | The harness now runs a zero-overlap check over every label; the fix would have been found without looking at any score. Disclosed because it was made after a score existed. |

What was **not** done: no query was added, removed, reworded, or relabelled to improve a metric; the corpus was not edited after the first run; the floor was not lowered or raised; no per-type threshold was introduced.

The residual risk is stated plainly: with 35 answerable queries, one label is worth 2.86 points of recall@5, so the difference between 94.3 % and 91.4 % is a single labelling judgement. That is why the gate is 2 points and why the corpus needs to grow before the number is quoted with confidence intervals.

---

## 3. Regression protocol

The frozen baseline lives in `evaluation/baseline.json` (metrics + both hashes).
`npm run eval:check` enforces it, and the CI `evaluation` job runs exactly that.

| Change to | Required action |
|---|---|
| `functions/src/knowledge/chunk.ts` | re-run; compare to baseline; a **drop > 2 points in recall@5 is a review blocker** |
| `functions/src/knowledge/bm25.ts` | same, plus a note on which query types moved |
| corpus or labels | the hash check fails by design — re-freeze the baseline deliberately, in a commit that explains why the dataset changed |
| `SCORE_FLOOR` | must be stated in the commit with the split it was chosen on; both before/after numbers reported |

Why 2 points: at 35 answerable queries, one query is worth 2.86 points of
recall@5. A threshold tighter than one query would flag noise; looser than two
would miss a real single-query regression. **2 points is one query's worth of
signal, which is the finest resolution this dataset can honestly support.** A
larger dataset would justify a sharper threshold — that is a reason to grow the
corpus, not to tighten the gate.

The gate fails on:
1. corpus or label hash drift (dataset moved under the baseline),
2. recall@5 below `baseline − 0.02`,
3. any error (the harness is deterministic, so an error is a real failure).

It does **not** fail on MRR or nDCG@5 movement. Those are reported and reviewed,
but at this corpus size they are too noisy to gate on — a rule that fails on noise
gets disabled, and a disabled gate protects nothing.

---

## 4. Planned

| Evaluation | Blocked on | What it would measure |
|---|---|---|
| **Semantic retrieval** | `AURELITH_EMBEDDING_PROVIDER=vertex` and the embedding path in `functions/src/knowledge/embed.ts` | paraphrase recall that lexical matching cannot reach; the current 88.9 % is a ceiling for BM25, not a target |
| **Hybrid (lexical + vector)** | the same, plus the fusion weights | whether fusion beats both arms on this corpus |
| **Reranker** | a reranker adapter | the MRR gap (0.611 on paraphrase/negation) is the case for it; today that is a hypothesis, not evidence |
| **Answer quality** | a live model (blocked: no provider credentials) | groundedness, citation precision, refusal behaviour on unanswerable queries — the thing the FP rate is a proxy for |
| **Latency** | a device matrix | per-query retrieval cost at 1k / 100k chunks; meaningless at 78 |
| **Production telemetry** | retrieval events in production | real query distribution, zero-result rate, click-through on citations |

Until a semantic path exists, this harness measures **one arm of a two-arm
system**. Treat 94.3 % recall@5 as "BM25 is fine on authored text", not as "RAG
works".

---

## 5. Reproducing

```bash
cd evaluation
npm run eval          # writes results/<UTC>.{json,md}
npm run eval:verify   # determinism
npm run eval:check    # regression gate against baseline.json
```

`node --experimental-strip-types` is required (Node ≥ 22.6). The harness imports
`functions/src/knowledge/{chunk,bm25}.ts` directly through `evaluation/lib/loader.mjs`
and never writes to `functions/`.
