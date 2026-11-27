#!/usr/bin/env node
/**
 * AURELITH retrieval evaluation harness — corpus v1, lexical only.
 *
 * Runs the **production** chunker and the **production** BM25 ranker, imported
 * directly from `functions/src/**` and executed via Node's type stripping (see
 * `lib/loader.mjs`). Nothing is reimplemented, nothing is copied, and
 * `functions/` is never written to.
 *
 *   node --experimental-strip-types --import ./lib/register.mjs runner.mjs
 *
 * Flags
 *   --out <dir>            output directory for results (default: results/)
 *   --verify-determinism   run twice in-process and fail if the two outputs differ
 *   --update-baseline      freeze the current metrics into baseline.json (deliberate act)
 *   --check                compare against baseline.json; exit 1 on regression or drift
 *   --json                 print the summary JSON to stdout instead of the Markdown report
 *
 * Guarantees
 *   - Deterministic: identical inputs produce byte-identical JSON (no timestamps in
 *     the payload; the filename carries the time). Ties are broken by chunk id,
 *     which the BM25 implementation already does.
 *   - No network, no model, no file outside `evaluation/` is written.
 */

import { readFileSync, readdirSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, dirname, basename } from "node:path";
import { fileURLToPath } from "node:url";

import { chunkDocument, chunkDocumentId, DEFAULT_MAX_CHARS, DEFAULT_MIN_CHARS, DEFAULT_OVERLAP_CHARS } from "../functions/src/knowledge/chunk.ts";
import { bm25Rank, tokenize } from "../functions/src/knowledge/bm25.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const DATASET = join(HERE, "datasets", "retrieval-v1");
const CORPUS = join(DATASET, "corpus");
const QUERIES = join(DATASET, "queries.jsonl");

/** BM25 parameters as the production ranker defaults them. */
const BM25 = { k1: 1.5, b: 0.75, headingBoost: 2 };
/**
 * Score floor used only to decide "did an unanswerable query return something".
 * Pre-registered: chosen before the first run, a round number, never fitted to
 * these queries. Raw BM25 scores are corpus-dependent, so this constant is
 * comparable only to runs on this corpus.
 */
const SCORE_FLOOR = 1.0;
const K = 5;

const argv = process.argv.slice(2);
const flag = (name) => argv.includes(name);
const valueOf = (name, fallback) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : fallback;
};

const sha256 = (s) => createHash("sha256").update(s).digest("hex");

// ---------------------------------------------------------------- build
function loadCorpus() {
  const files = readdirSync(CORPUS).filter((f) => f.endsWith(".md")).sort();
  const documents = files.map((file) => {
    const documentId = basename(file, ".md");
    const text = readFileSync(join(CORPUS, file), "utf8");
    return { documentId, file, text };
  });
  return documents;
}

function buildIndex(documents) {
  /** @type {{id:string,documentId:string,index:number,text:string,headingText:string}[]} */
  const chunks = [];
  for (const doc of documents) {
    const produced = chunkDocument([{ text: doc.text }], doc.documentId);
    for (const c of produced) {
      chunks.push({
        id: chunkDocumentId(doc.documentId, c.index),
        documentId: doc.documentId,
        index: c.index,
        text: c.text,
        headingText: (c.headingPath ?? []).join(" "),
      });
    }
  }
  return chunks;
}

function loadQueries() {
  return readFileSync(QUERIES, "utf8")
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line));
}

// ---------------------------------------------------------------- metrics
/** binary-gain nDCG@k; ideal DCG uses min(|relevant|, k) positions. */
function ndcgAtK(rankedIds, relevantSet, k) {
  let dcg = 0;
  for (let i = 0; i < Math.min(rankedIds.length, k); i += 1) {
    if (relevantSet.has(rankedIds[i])) dcg += 1 / Math.log2(i + 2);
  }
  const ideal = Math.min(relevantSet.size, k);
  let idcg = 0;
  for (let i = 0; i < ideal; i += 1) idcg += 1 / Math.log2(i + 2);
  return idcg === 0 ? 0 : dcg / idcg;
}

const mean = (xs) => (xs.length === 0 ? 0 : xs.reduce((a, b) => a + b, 0) / xs.length);
const round = (x) => Math.round(x * 10000) / 10000;

// ---------------------------------------------------------------- run
function runOnce() {
  const documents = loadCorpus();
  const chunks = buildIndex(documents);
  const queries = loadQueries();

  const ranked = new Map();
  for (const q of queries) {
    ranked.set(q.queryId, bm25Rank(chunks, q.query, BM25).slice(0, 20));
  }

  const answerable = queries.filter((q) => q.relevantChunkIds.length > 0);
  const unanswerable = queries.filter((q) => q.relevantChunkIds.length === 0);

  const perQuery = [];
  for (const q of queries) {
    const hits = ranked.get(q.queryId) ?? [];
    const ids = hits.map((h) => h.id);
    const relevant = new Set(q.relevantChunkIds);
    const top = ids.slice(0, K);
    const isAnswerable = relevant.size > 0;
    const firstHit = ids.findIndex((id) => relevant.has(id));
    const topScore = hits.length > 0 ? hits[0].score : 0;
    perQuery.push({
      queryId: q.queryId,
      type: q.type,
      query: q.query,
      relevantChunkIds: q.relevantChunkIds,
      returned: hits.map((h) => ({ id: h.id, score: round(h.score) })),
      rankOfFirstRelevant: firstHit === -1 ? null : firstHit + 1,
      recallAt1: relevant.has(ids[0]) ? 1 : 0,
      recallAt3: top.slice(0, 3).some((id) => relevant.has(id)) ? 1 : 0,
      recallAt5: top.some((id) => relevant.has(id)) ? 1 : 0,
      mrr: firstHit === -1 ? 0 : 1 / (firstHit + 1),
      ndcg5: ndcgAtK(ids, relevant, K),
      topScore: round(topScore),
      falsePositive: !isAnswerable && topScore >= SCORE_FLOOR,
      answerable: isAnswerable,
    });
  }

  const answered = perQuery.filter((p) => p.answerable);
  const metrics = {
    queries: perQuery.length,
    answerable: answered.length,
    unanswerable: perQuery.length - answered.length,
    recallAt1: round(mean(answered.map((p) => p.recallAt1))),
    recallAt3: round(mean(answered.map((p) => p.recallAt3))),
    recallAt5: round(mean(answered.map((p) => p.recallAt5))),
    mrr: round(mean(answered.map((p) => p.mrr))),
    ndcg5: round(mean(answered.map((p) => p.ndcg5))),
    falsePositiveRate: round(
      perQuery.filter((p) => !p.answerable).length === 0
        ? 0
        : perQuery.filter((p) => p.falsePositive).length / perQuery.filter((p) => !p.answerable).length,
    ),
  };

  const byType = {};
  for (const type of [...new Set(perQuery.map((p) => p.type))].sort()) {
    const group = perQuery.filter((p) => p.type === type && p.answerable);
    if (group.length === 0) continue;
    byType[type] = {
      count: group.length,
      recallAt5: round(mean(group.map((p) => p.recallAt5))),
      mrr: round(mean(group.map((p) => p.mrr))),
      ndcg5: round(mean(group.map((p) => p.ndcg5))),
    };
  }

  // Diagnostics (not metrics; never used to choose the floor retroactively).
  const scoresFor = (predicate) =>
    perQuery.filter(predicate).map((p) => p.topScore).sort((a, b) => a - b);
  const unanswerableScores = scoresFor((p) => !p.answerable);
  const answerableScores = scoresFor((p) => p.answerable);
  const median = (xs) => (xs.length === 0 ? 0 : xs[Math.floor(xs.length / 2)]);
  const diagnostics = {
    unanswerableTopScore: {
      min: unanswerableScores[0] ?? 0,
      median: round(median(unanswerableScores)),
      max: unanswerableScores[unanswerableScores.length - 1] ?? 0,
    },
    answerableTopScore: {
      min: answerableScores[0] ?? 0,
      median: round(median(answerableScores)),
      max: answerableScores[answerableScores.length - 1] ?? 0,
    },
    /**
     * Sensitivity of the unanswerable decision to the floor. Reported so a reader
     * can see that the floor, not the ranking, is what needs to change; no value
     * here is adopted as the operating threshold.
     */
    floorSensitivity: [1, 2, 3, 4, 6].map((floor) => ({
      floor,
      unanswerableAboveFloor: perQuery.filter((p) => !p.answerable && p.topScore >= floor).length,
      unanswerableTotal: perQuery.filter((p) => !p.answerable).length,
      answerableBelowFloor: perQuery.filter((p) => p.answerable && p.topScore < floor).length,
      answerableTotal: perQuery.filter((p) => p.answerable).length,
    })),
  };

  const corpusHash = sha256(documents.map((d) => `${d.file}\n${sha256(d.text)}`).join("\n"));
  const queriesHash = sha256(readFileSync(QUERIES, "utf8"));

  return {
    dataset: "retrieval-v1",
    kind: "lexical-only",
    corpus: { documents: documents.length, chunks: chunks.length, sha256: corpusHash },
    queries: { count: queries.length, sha256: queriesHash },
    chunker: { minChars: DEFAULT_MIN_CHARS, maxChars: DEFAULT_MAX_CHARS, overlapChars: DEFAULT_OVERLAP_CHARS },
    bm25: BM25,
    scoreFloor: SCORE_FLOOR,
    metrics,
    diagnostics,
    byType,
    perQuery,
  };
}

// ---------------------------------------------------------------- report
function toMarkdown(result) {
  const m = result.metrics;
  const pct = (x) => (x * 100).toFixed(1) + "%";
  const lines = [];
  lines.push(`# Retrieval evaluation — ${result.dataset}`);
  lines.push("");
  lines.push("**Lexical only** (BM25, production defaults). No embeddings, no reranker, authored corpus.");
  lines.push("");
  lines.push("| Metric | Value |");
  lines.push("|---|---|");
  lines.push(`| Documents | ${result.corpus.documents} |`);
  lines.push(`| Chunks | ${result.corpus.chunks} |`);
  lines.push(`| Queries (answerable / unanswerable) | ${m.queries} (${m.answerable} / ${m.unanswerable}) |`);
  lines.push(`| Recall@1 | ${pct(m.recallAt1)} |`);
  lines.push(`| Recall@3 | ${pct(m.recallAt3)} |`);
  lines.push(`| Recall@5 | ${pct(m.recallAt5)} |`);
  lines.push(`| MRR | ${m.mrr.toFixed(4)} |`);
  lines.push(`| nDCG@5 | ${m.ndcg5.toFixed(4)} |`);
  lines.push(`| Unanswerable false-positive rate (score ≥ ${result.scoreFloor}) | ${pct(m.falsePositiveRate)} |`);
  lines.push("");
  lines.push(`Corpus sha256 \`${result.corpus.sha256.slice(0, 16)}…\` · queries sha256 \`${result.queries.sha256.slice(0, 16)}…\``);
  lines.push("");
  lines.push("## By query type");
  lines.push("");
  lines.push("| Type | Count | Recall@5 | MRR | nDCG@5 |");
  lines.push("|---|---|---|---|---|");
  for (const [type, v] of Object.entries(result.byType)) {
    lines.push(`| ${type} | ${v.count} | ${pct(v.recallAt5)} | ${v.mrr.toFixed(4)} | ${v.ndcg5.toFixed(4)} |`);
  }
  lines.push("");
  lines.push("## Worst 10 answerable queries");
  lines.push("");
  lines.push("| Query | Type | First relevant rank | nDCG@5 | Why it is hard |");
  lines.push("|---|---|---|---|---|");
  const worst = result.perQuery
    .filter((p) => p.answerable)
    .slice()
    .sort((a, b) => a.ndcg5 - b.ndcg5 || (b.rankOfFirstRelevant ?? 99) - (a.rankOfFirstRelevant ?? 99) || a.queryId.localeCompare(b.queryId))
    .slice(0, 10);
  for (const p of worst) {
    const rank = p.rankOfFirstRelevant === null ? "miss" : String(p.rankOfFirstRelevant);
    lines.push(`| \`${p.queryId}\` ${p.query.replace(/\|/g, "\\|")} | ${p.type} | ${rank} | ${p.ndcg5.toFixed(3)} | top: \`${p.returned[0]?.id ?? "—"}\` |`);
  }
  lines.push("");
  lines.push("## Unanswerable queries");
  lines.push("");
  lines.push("| Query | Top score | False positive |");
  lines.push("|---|---|---|");
  for (const p of result.perQuery.filter((x) => !x.answerable)) {
    lines.push(`| \`${p.queryId}\` ${p.query.replace(/\|/g, "\\|")} | ${p.topScore} | ${p.falsePositive ? "**yes**" : "no"} |`);
  }
  lines.push("");
  return lines.join("\n");
}

// ---------------------------------------------------------------- main
function stamp() {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

function writeResults(result) {
  const outDir = valueOf("--out", join(HERE, "results"));
  mkdirSync(outDir, { recursive: true });
  const base = join(outDir, stamp());
  const json = JSON.stringify(result, null, 2) + "\n";
  writeFileSync(base + ".json", json, "utf8");
  writeFileSync(base + ".md", toMarkdown(result), "utf8");
  return { base, json };
}

if (flag("--verify-determinism")) {
  const first = JSON.stringify(runOnce(), null, 2);
  const second = JSON.stringify(runOnce(), null, 2);
  if (first !== second) {
    console.error("determinism: FAILED — two in-process runs produced different output");
    process.exit(1);
  }
  console.log(`determinism: ok — two runs, ${first.length} bytes, sha256 ${sha256(first).slice(0, 16)}…`);
}

const result = runOnce();

if (flag("--update-baseline")) {
  const baseline = {
    dataset: result.dataset,
    kind: result.kind,
    frozenAt: new Date().toISOString(),
    corpusSha256: result.corpus.sha256,
    queriesSha256: result.queries.sha256,
    metrics: result.metrics,
    note: "Frozen baseline. Re-freezing requires a commit that explains why the corpus, queries or implementation changed.",
  };
  writeFileSync(join(HERE, "baseline.json"), JSON.stringify(baseline, null, 2) + "\n", "utf8");
  console.log("baseline: frozen into evaluation/baseline.json");
}

if (flag("--check")) {
  const path = join(HERE, "baseline.json");
  if (!existsSync(path)) {
    console.error("check: no baseline.json — run with --update-baseline once, deliberately.");
    process.exit(1);
  }
  const baseline = JSON.parse(readFileSync(path, "utf8"));
  const problems = [];
  if (baseline.corpusSha256 !== result.corpus.sha256) problems.push("corpus hash changed — the dataset moved under the baseline");
  if (baseline.queriesSha256 !== result.queries.sha256) problems.push("queries hash changed — labels changed under the baseline");
  const drop = baseline.metrics.recallAt5 - result.metrics.recallAt5;
  if (drop > 0.02 + 1e-9) {
    problems.push(
      `recall@5 regressed by ${(drop * 100).toFixed(1)} points (baseline ${(baseline.metrics.recallAt5 * 100).toFixed(1)}%, now ${(result.metrics.recallAt5 * 100).toFixed(1)}%) — the review blocker threshold is 2 points`,
    );
  }
  if (problems.length) {
    for (const p of problems) console.error("check: " + p);
    process.exit(1);
  }
  console.log(
    `check: ok — recall@5 ${(result.metrics.recallAt5 * 100).toFixed(1)}% vs baseline ${(baseline.metrics.recallAt5 * 100).toFixed(1)}%`,
  );
}

const writesResults = !flag("--check") && !flag("--verify-determinism");
if (flag("--json")) {
  process.stdout.write(JSON.stringify(result, null, 2) + "\n");
} else if (writesResults) {
  const { base } = writeResults(result);
  console.log(toMarkdown(result));
  console.log(`written: ${base}.json`);
  console.log(`written: ${base}.md`);
} else {
  console.log(`(no files written — ${flag("--check") ? "--check" : "--verify-determinism"} is read-only)`);
}
