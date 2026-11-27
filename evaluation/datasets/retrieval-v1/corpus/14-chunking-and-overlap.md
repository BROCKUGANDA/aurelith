# Chunking and overlap

Retrieval quality is bounded by chunking. A chunk that splits a definition from
its explanation produces two useless chunks; a chunk that merges three topics
produces one ambiguous one.

## Structure first

The chunker parses markdown headings and keeps a heading path with every chunk.
A chunk that begins under `## Quota reservation` carries that path, so a
retrieval hit can be presented as "section X of document Y" rather than as an
anonymous fragment. Heading text is also indexed with a boost, because a term in
a heading describes the whole section.

## Size bounds and overlap

Chunks target between eight hundred and twelve hundred characters, with a
minimum and maximum that the pipeline fixes. Consecutive chunks overlap by up to
one hundred and twenty characters, but only when the previous chunk is long
enough that the overlap cannot reproduce it wholesale. Without that guard, a
short document degenerates into near-duplicate chunks.

## Page boundaries are respected

A chunk never spans a page boundary in a paged document, because citations point
at pages. Merging across pages produces a citation that is wrong for half its
text, which is worse than a slightly smaller chunk.

## Coverage

The chunker reports a coverage ratio: the fraction of source characters that
appear in at least one chunk. A ratio below one means text was dropped, and the
ingestion pipeline treats that as a failed stage rather than a warning. Silent
text loss is indistinguishable from a document that never mentioned the fact.

## Determinism

Chunking is a pure function of the source text and the options. The same input
produces the same chunk boundaries, the same character offsets, and the same
ids, which is what makes a retrieval benchmark reproducible at all.

## Evaluation harness

Because chunk identity is deterministic, the retrieval benchmark can label a
query with specific chunk ids and compare ranking across implementations. A
change to the size bounds invalidates every label, which is why the harness
records the chunker hash next to every result file.

## Chunk size and answer quality

Smaller chunks improve precision and hurt recall: the sentence that answers a
question is found more often, but the context needed to interpret it is split
away. Larger chunks do the reverse. The pipeline fixes bounds rather than
exposing them per collection, because a per-collection knob invites tuning on
whatever sample the author happened to try, and that tuning does not survive
contact with real documents.
