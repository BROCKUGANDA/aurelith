import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { summarizeSample, type SampleSummary } from "./statistics";

export interface MeasuredEvaluation {
  readonly dataset: string;
  readonly kind: string;
  readonly corpus: { readonly documents: number; readonly chunks: number; readonly sha256: string };
  readonly queries: { readonly count: number; readonly sha256: string };
  readonly metrics: Record<string, number>;
  readonly byType: Readonly<
    Record<
      string,
      {
        readonly count: number;
        readonly recallAt5: number;
        readonly mrr: number;
        readonly ndcg5: number;
      }
    >
  >;
  readonly perQuery: readonly {
    readonly queryId: string;
    readonly type: string;
    readonly answerable: boolean;
    readonly recallAt5: number;
    readonly mrr: number;
    readonly ndcg5: number;
    readonly topScore: number;
    readonly falsePositive: boolean;
  }[];
}

const number = new Intl.NumberFormat("en-US", { maximumFractionDigits: 4 });
const percent = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 1 });

function format(value: number | null, asPercent = false): string {
  if (value === null) return "Not available";
  return asPercent ? percent.format(value) : number.format(value);
}

function interval(summary: SampleSummary, asPercent = false): string {
  const range = summary.meanConfidenceInterval;
  return range === null
    ? "Not valid (n < 2)"
    : `${format(range[0], asPercent)} – ${format(range[1], asPercent)}`;
}

function DistributionCard({
  title,
  description,
  values,
  asPercent = false,
}: {
  readonly title: string;
  readonly description: string;
  readonly values: readonly number[];
  readonly asPercent?: boolean;
}) {
  const summary = summarizeSample(values);
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent>
        <dl className="grid grid-cols-2 gap-4 text-label sm:grid-cols-3">
          {[
            ["Sample size", String(summary.sampleSize)],
            ["Mean", format(summary.mean, asPercent)],
            ["Median", format(summary.median, asPercent)],
            ["p95", format(summary.p95, asPercent)],
            ["p99", format(summary.p99, asPercent)],
          ].map(([label, value]) => (
            <div key={label} className="rounded-sm bg-surface-secondary p-3">
              <dt className="text-ink-muted">{label}</dt>
              <dd className="mt-1 font-mono text-heading text-ink">{value}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-4 text-caption text-ink-secondary">
          Mean 95% CI: <span className="font-mono text-ink">{interval(summary, asPercent)}</span>
        </p>
      </CardContent>
    </Card>
  );
}

/** Pure rendering of the committed measured result; no synthetic values. */
export function EvaluationDashboard({ result }: { readonly result: MeasuredEvaluation }) {
  const answerable = result.perQuery.filter((query) => query.answerable);
  const misses = answerable.filter((query) => query.recallAt5 === 0);
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-title text-ink">Scientific evaluation</h1>
          <p className="mt-2 max-w-3xl text-body text-ink-secondary">
            Measured retrieval quality on the committed authored corpus. These results describe
            lexical BM25 retrieval, not production traffic, answer quality or latency.
          </p>
        </div>
        <Badge tone="accent">{result.kind}</Badge>
      </div>

      <section
        aria-labelledby="dataset-heading"
        className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4"
      >
        {[
          ["Dataset", result.dataset],
          ["Corpus", `${result.corpus.documents} documents / ${result.corpus.chunks} chunks`],
          ["Queries", `${result.queries.count} total / ${answerable.length} answerable`],
          ["Recall@5", format(result.metrics.recallAt5 ?? null, true)],
        ].map(([label, value]) => (
          <Card key={label}>
            <CardContent className="pt-6">
              <p
                id={label === "Dataset" ? "dataset-heading" : undefined}
                className="text-caption text-ink-muted"
              >
                {label}
              </p>
              <p className="mt-2 text-heading font-semibold text-ink">{value}</p>
            </CardContent>
          </Card>
        ))}
      </section>

      <section aria-labelledby="distributions-heading">
        <h2 id="distributions-heading" className="mb-3 text-section text-ink">
          Query-level distributions
        </h2>
        <div className="grid gap-4 lg:grid-cols-2">
          <DistributionCard
            title="Recall@5"
            description="Binary hit in the top five; answerable queries only."
            values={answerable.map((query) => query.recallAt5)}
            asPercent
          />
          <DistributionCard
            title="MRR"
            description="Reciprocal rank of the first relevant chunk; answerable queries only."
            values={answerable.map((query) => query.mrr)}
          />
          <DistributionCard
            title="nDCG@5"
            description="Binary-gain normalized discounted cumulative gain."
            values={answerable.map((query) => query.ndcg5)}
          />
          <DistributionCard
            title="Top BM25 score"
            description="Corpus-dependent diagnostic score; not comparable across corpora."
            values={result.perQuery.map((query) => query.topScore)}
          />
        </div>
      </section>

      <Card>
        <CardHeader>
          <CardTitle>Measured quality by query type</CardTitle>
          <CardDescription>
            Each row carries its own denominator; small groups are not population estimates.
          </CardDescription>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <table className="w-full text-left text-label">
            <thead className="text-ink-muted">
              <tr>
                <th className="py-2 pr-4">Type</th>
                <th className="py-2 pr-4">n</th>
                <th className="py-2 pr-4">Recall@5</th>
                <th className="py-2 pr-4">MRR</th>
                <th className="py-2">nDCG@5</th>
              </tr>
            </thead>
            <tbody>
              {Object.entries(result.byType).map(([type, values]) => (
                <tr key={type} className="border-t border-line-subtle">
                  <th className="py-3 pr-4 font-medium text-ink">{type}</th>
                  <td className="py-3 pr-4 font-mono">{values.count}</td>
                  <td className="py-3 pr-4 font-mono">{percent.format(values.recallAt5)}</td>
                  <td className="py-3 pr-4 font-mono">{number.format(values.mrr)}</td>
                  <td className="py-3 font-mono">{number.format(values.ndcg5)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Failures are part of the result</CardTitle>
          <CardDescription>
            {misses.length} of {answerable.length} answerable queries missed recall@5. Unanswerable
            false-positive rate is {format(result.metrics.falsePositiveRate ?? null, true)} at the
            pre-registered score floor.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {misses.length === 0 ? (
            <p className="text-body text-ink-secondary">No recall@5 misses in this run.</p>
          ) : (
            <ul className="flex flex-wrap gap-2">
              {misses.map((query) => (
                <li key={query.queryId}>
                  <Badge tone="danger">
                    {query.queryId} · {query.type}
                  </Badge>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <aside className="rounded-md border border-line bg-surface-secondary p-4 text-caption text-ink-secondary">
        <h2 className="font-semibold text-ink">Method and validity</h2>
        <p className="mt-2">
          Mean confidence intervals are deterministic 95% percentile bootstrap intervals (2,000
          resamples). They are shown only when n ≥ 2 and assume independent, representative query
          sampling. This small authored dataset does not establish that assumption, so intervals
          quantify sampling variability—not product guarantees. p95/p99 use nearest-rank and are
          descriptive, not latency SLOs.
        </p>
        <p className="mt-2 font-mono break-all">Corpus SHA-256: {result.corpus.sha256}</p>
        <p className="mt-1 font-mono break-all">Queries SHA-256: {result.queries.sha256}</p>
      </aside>
    </div>
  );
}
