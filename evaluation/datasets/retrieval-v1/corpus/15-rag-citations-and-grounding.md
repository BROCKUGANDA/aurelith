# RAG citations and grounding

A grounded answer cites. An answer with no supporting chunk says so. There is no
third option where the answer sounds confident and the sources are decorative.

## Citation shape

A citation carries the chunk id, the document id, a page number when the source
was paged, the character span within the chunk, and the retrieval score. The span
is what makes a citation verifiable: a reviewer can highlight the exact sentence
the answer leaned on.

## Grounding states

Every answered message records `grounded`, `ungrounded`, or `not-applicable`.
`grounded` requires at least one resolved citation. `ungrounded` means retrieval
returned nothing above the relevance floor and the answer was produced without
sources; the UI shows that state explicitly. `not-applicable` covers messages
that never used retrieval, such as a pure transformation request.

## Dead citations are dropped

A citation that does not resolve to a chunk the caller may read is removed before
rendering. Showing a dead link is worse than showing fewer sources, because it
implies evidence that the reader cannot check.

## Authorization precedes ranking

Retrieval filters by permission before truncating to the token budget. Doing it
the other way round turns a denial into a silent relevance bias: the answer
quietly loses the documents the user was not allowed to see, and nobody can tell
whether the answer is thin because the corpus is thin or because access was
filtered.

## Egress policy

A collection can be marked local-only, meaning its chunks must not be sent to a
cloud model. Retrieval returns those chunks flagged, and the inference boundary
refuses to include them in a cloud prompt. The flag is enforced at the boundary,
not trusted from the caller.

## What grounding does not prove

Grounding proves the cited text exists and was shown to the model. It does not
prove the model used it correctly. That is why the citation is a link, not a
certificate.

## When retrieval returns nothing

An empty retrieval result is a valid answer, not a failure. The assistant says no
sources were found and either answers from general capability — clearly marked
ungrounded — or declines. The failure mode to avoid is a confident answer that
silently borrowed from the model's training data while the UI still shows the
knowledge panel, which implies the corpus supported a claim it never contained.
