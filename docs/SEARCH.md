# AURELITH — Unified search

**Snapshot 2026-11-26, turn 14.** Everything below is read from `functions/src/search/rank.ts` and
`functions/src/search/callables.ts` and checked against `functions/test/unit/search-rank.test.ts`,
`functions/test/integration/search.integration.test.ts` and `functions/test-results/{unit,integration}.log`.
There is no search index and no search collection: every request scans Firestore.

| Source | What it provides |
|---|---|
| `functions/src/search/callables.ts` | `searchOrg`, the scan bounds, the per-kind loaders, the permission filters |
| `functions/src/search/rank.ts` | `SEARCH_KINDS`, `scoreCandidate`, `buildSnippet`, `rankCandidates`, `APP_PATHS` |
| `functions/src/knowledge/bm25.ts` | `tokenize` — imported, never forked (a fork would make search and retrieval segment differently) |
| `firestore.rules` | `match /collections/{collectionId}` and `shareAccess()` — the only read path rules can enforce directly |

---

## 1. Surface

`searchOrg` — `onCall`, `timeoutSeconds: 30`, verified ID token required. App Check is enforced whenever
the deployment enables it (`enforceAppCheck` is global), but the callable does **not** consume a one-time
App Check token (`consumeAppCheckToken` is unset, which defaults to `false` in `lib/callable.ts`).

| Input field | Type | Constraint |
|---|---|---|
| `orgId` | string | `documentIdSchema()` |
| `query` | string | trimmed, **2–200 chars** |
| `filters.kinds` | array | 1..6 of `SEARCH_KINDS`, optional (default: all six) |
| `filters.collectionId` | string | optional; applied to `documents` only, as `where("collectionId","==",…)` — a single field (the v1 `collectionIds` array has no writer; see `docs/DATABASE.md` §3.7) |
| `filters.projectId` | string | optional; applied to every kind except `collections` |
| `filters.updatedAfter` | int ms | optional; `updatedAt >= value` |
| `cursor` | string | optional; `/^[0-9]{1,16}$/`, a millisecond timestamp |
| `limit` | int | 1..25, default **25** |

The object is `.strict()`: an unknown key is a schema rejection, not a silently ignored filter.

Constants (`callables.ts`): `PER_KIND_LIMIT = 400`, `TOTAL_SCAN_CAP = 2_000`,
`KIND_CANDIDATE_LIMIT = 20_000`, `MAX_RESULTS = 25`.

Output:

```
{ query, hits: [{kind, id, title, snippet, score, updatedAtMs, path}],
  scanned, truncated, nextCursor?, kinds }
```

---

## 2. Kinds and the text they search

| Kind | Firestore collection | Title fields (first non-empty) | Body fields (joined with `\n`) |
|---|---|---|---|
| `conversations` | `conversations` | `title`, `name`, `filename`, `fileName` | `text`, `content`, `description`, `summary`, `objective`, `instructions` |
| `documents` | `documents` | same | same |
| `tasks` | `tasks` | same | same |
| `agents` | `agents` | same | same |
| `workflows` | `workflows` | same | same |
| `collections` | `collections` | same | same |

- `titleOf` slices to **300** chars; a candidate with no title field is titled `(untitled)`.
- `textOf` concatenates matching fields until the accumulated size reaches **20 000** chars, then slices
  to 20 000. This is the whole body the scorer ever sees.
- **Chunk text is not searched.** `knowledge_chunks` is not a kind; a document is found by its stored
  `text`/`description`, not by its extracted or chunked content.

---

## 3. Tokenizer

`tokenize(text)` from `functions/src/knowledge/bm25.ts`:

```ts
text.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .split(/[^a-z0-9]+/).filter((token) => token.length >= 2)
```

Lowercase, diacritics folded, split on any non-alphanumeric run, tokens shorter than 2 chars dropped. **No
stemming and no stopword list** — `the` is a token. The query is tokenized with the same function and
de-duplicated (`new Set`), so a repeated word cannot double its weight.

---

## 4. Ranking formula

For a candidate and a query:

1. `terms = unique(tokenize(query))`; `last = terms[terms.length - 1]`.
2. `termScore(count) = count === 0 ? 0 : 1 + Math.log(count)` — natural log of the term frequency.
3. For each term: `score += 3 × termScore(titleCount)` **+** `1 × termScore(bodyCount)`.
4. **Prefix pass, last token only:** for every title token `t` with `t !== last && t.startsWith(last)` and
   `last.length >= 2`, add `3 × 0.5 × termScore(count(t))`; for every body token meeting the same test, add
   `1 × 0.5 × termScore(count(t))`.

So the effective weights are: title exact **3**, body exact **1**, title prefix **1.5**, body prefix
**0.5**. Prefix matching applies to the token the user is still typing and to nothing else — `report qu`
boosts `quarterly`, but `qu report` does not.

`TITLE_WEIGHT = 3`, `BODY_WEIGHT = 1`, `PREFIX_FACTOR = 0.5` are exported and asserted by the test suite.

### 4.1 Ordering

`rankCandidates`:

1. drop every candidate with `score === 0`,
2. sort by **score descending**, then **kind ascending** (`localeCompare`), then **id ascending**
   (`localeCompare`),
3. slice to `limit`.

`updatedAtMs` is returned to the caller but **does not participate in the ordering**. Two hits with equal
scores are ordered by their kind name and then their document id — deterministic, and deliberately not
"most recent first". The test `breaks ties deterministically by kind then id` pins it.

An empty-term query (`query` of only 1-char tokens, or only punctuation) throws
`DOCUMENT_INVALID / empty_query` rather than returning noise.

---

## 5. Worked example (values reproduced from the shipped scorer)

Query `report qu`. `terms = ["report", "qu"]`, `last = "qu"` (length 2, so the prefix pass is active).

**Hit A** — title `Quarterly report`, body `Quarterly revenue report attached.`

| Contribution | Counts | Score |
|---|---|---|
| `report` in title | 1 | `3 × (1 + ln 1) = 3` |
| `report` in body | 1 | `1 × (1 + ln 1) = 1` |
| `qu` in title | 0 | `0` |
| `qu` in body | 0 | `0` |
| prefix `qu` → `quarterly` in title | 1 | `3 × 0.5 × 1 = 1.5` |
| prefix `qu` → `quarterly` in body | 1 | `1 × 0.5 × 1 = 0.5` |
| **total** | | **6** |

**Hit B** — title `Weekly summary`, body `The report covers quorum.`

| Contribution | Counts | Score |
|---|---|---|
| `report` in title | 0 | `0` |
| `report` in body | 1 | `1` |
| prefix `qu` → `quorum` in body | 1 | `0.5` |
| **total** | | **1.5** |

A ranks first. Note what did **not** happen: `quarterly` does not match the *exact* term `quarter`, and
`covers` does not match `report` — there is no stemming and no fuzzy edit distance. Note also that Hit B's
`the` is a token, and would contribute if it were in the query.

These two numbers (6 and 1.5) were produced by calling `scoreCandidate` from
`functions/src/search/rank.ts` in this turn, not derived by hand alone.

---

## 6. Snippet construction

`buildSnippet(text, terms, limit = 200)`:

1. Empty text → `""`.
2. Terms are filtered to non-empty and sorted **longest first**; the first term that occurs anywhere in
   `text.toLowerCase()` wins (`indexOf`, not word-boundary aware).
3. No match, or a match at position 0 → window starts at 0.
4. Otherwise start = `max(0, matchIndex − 60)` — 60 characters of lead context, so the window is *centred*
   rather than always beginning at the match.
5. `hasPrefix = start > 0`; `hasSuffix = start + (limit − prefix) < text.length`; `budget = limit − 1 per
   ellipsis`. Ellipses are therefore **inside** the 200-character budget.
6. The slice never splits a surrogate pair (`safeSlice` steps off a low surrogate at the left edge and a
   high surrogate at the right).
7. The body is `trim()`-ed; if that empties it, the result is `""`.
8. Result: `…body…` with an ellipsis only on the side that was actually cut.

Observed shapes (measured this turn):

| Text | Terms | Result |
|---|---|---|
| `Quarterly revenue report attached.` (33 chars) | `["report","qu"]` | the whole text, **no** ellipses |
| `"a"×200 + " needle " + "z"×100` (308 chars) | `["needle"]` | starts `…aaa…`, ends `zzz`, length **168** |

The 168 is not a bug: the match is at index 201, the window starts at 141, `start + 199` is past the end of
the 308-char text, so there is no trailing ellipsis and no padding — a snippet is ≤ 200 characters, never
padded to 200.

Snippets are plain text. **There is no highlight markup**: no `<mark>`, no offsets, no HTML. The client
receives a string.

---

## 7. Permissions

`requireMember(caller, orgId)` first — a non-member is refused before any read. `admin` is
`roleIds ∩ ADMIN_ROLE_KEYS` (`org.owner`, `org.admin`).

| Kind | Member | Admin |
|---|---|---|
| `conversations`, `tasks`, `documents` | all org documents | same |
| `documents` | `status` `deleted` and `quarantined` are **always** skipped, for everyone | same |
| `agents` | `status` must be `active` (absent status defaults to `active`) | also sees `draft`, `disabled`, `deprecated` |
| `workflows` | `status` must be `published` (absent status defaults to `draft`, so an unstatused workflow is invisible to members) | also sees drafts and `disabled` |
| `collections` | creator (`createdBy`, else `ownerUid`), **or** an explicit grant | all org collections |

### 7.1 Collection grants — who can enforce what

The share map is keyed `user_<uid>` or `team_<teamId>` (`docs/DATABASE.md` §3.6). Two different readers
enforce it:

| Grant | Enforced by | Mechanism |
|---|---|---|
| `user_<uid>` | **security rules** and the callable | `shareAccess(data, uid())` in `firestore.rules` does a single-key lookup and returns the access level |
| `team_<teamId>` | **the callable only** | rules cannot enumerate the teams a caller belongs to, so `searchOrg` queries `teams where memberUids array-contains uid` (limit 100) and then checks `shares["team_<teamId>"]` |

Consequence, stated plainly: a team-shared collection is **not** readable by its members through a direct
client `getDoc` — the rules have no way to see the team. It is reachable through `searchOrg` (and any other
callable that resolves teams), and that asymmetry is a documented limit, not an oversight.

`hasCollectionGrant` also reads three legacy shapes defensively — `shares.__teams`, `shares.teams` (a map of
team id → grant) and a sibling `teamShares` map — so a collection shared before the X2 reshape keeps
working. New writes only produce `user_<uid>` / `team_<teamId>`.

Only `id`, `title`, a ≤200-char snippet, `score`, `updatedAtMs` and a path leave the callable. No body text,
no `shares`, no config.

---

## 8. Bounds, truncation and pagination

| Bound | Value | Behaviour |
|---|---|---|
| `KIND_CANDIDATE_LIMIT` | 20 000 | `count()` > limit → `DOCUMENT_TOO_LARGE` / `search_kind_too_large`, with `{kind, count}` and a message telling the user to add a project, collection or date filter |
| `PER_KIND_LIMIT` | 400 | at most 400 documents read per kind, ordered `updatedAt desc` |
| `TOTAL_SCAN_CAP` | 2 000 | reads stop once `scanned` reaches the cap; `truncated: true` |
| `MAX_RESULTS` | 25 | hits returned |
| `cursor` | ms | `updatedAt < cursor`; `nextCursor` is the **oldest** `updatedAtMs` actually read |

Three honest properties of this pagination:

1. **`count()` runs per kind before the read**, so the 20 000 check is exact for the filtered query — but it
   is an extra aggregation read on every search, per kind.
2. **A kind can be truncated without the page saying which one.** `truncated` is a single boolean; a caller
   cannot tell whether documents, workflows, or both were cut.
3. **Same-millisecond documents are skipped, not repeated.** `nextCursor` is the oldest read millisecond and
   the next page uses `updatedAt < cursor`, so a document updated in exactly that millisecond never appears
   on either page. Documented in the file header; the alternative (a composite cursor) is not implemented.

Kinds are loaded **sequentially** in the `kinds` order (`SEARCH_KINDS` order unless filtered), so the
per-kind `count()` and the 400-doc read are serial. There is no cross-kind parallelism and no early exit
when the top 25 is already settled.

---

## 9. Deep links

`APP_PATHS` in `rank.ts`, with `encodeURIComponent(id)`:

| Kind | Path |
|---|---|
| `conversations` | `/app/conversations/:id` |
| `documents` | `/app/documents/:id` |
| `tasks` | `/app/tasks/:id` |
| `agents` | `/app/agents/:id` |
| `workflows` | `/app/workflows/:id` |
| `collections` | `/app/collections/:id` |

---

## 10. Tests that assert this document

| Test | File | Assertions |
|---|---|---|
| `search ranking > weights titles 3× body and uses the shared BM25 tokenizer` | `functions/test/unit/search-rank.test.ts` | exact weight ratio, tokenizer identity |
| `search ranking > matches the last token as a prefix but not earlier ones` | same | the last-token-only rule |
| `search ranking > breaks ties deterministically by kind then id` | same | ordering |
| `search ranking > returns no hit for a term that appears nowhere` | same | `score > 0` filter |
| `snippet windows > centres the match and never exceeds 200 characters at edges` | same | window and budget |
| `snippet windows > never splits a surrogate pair` | same | `safeSlice` |
| `snippet windows > falls back to a leading window when nothing matches` | same | no-match window |
| `searchOrg > returns ranked hits across at least three kinds with bounded snippets` | `functions/test/integration/search.integration.test.ts` | end-to-end against the emulator |
| `searchOrg > shows a collection only through a share/team grant (hidden for members, visible to admins)` | same | the grant model in §7.1 |
| `searchOrg > does not expose drafts to members but does to admins` | same | status filters |
| `searchOrg > applies kind filters and refuses non-members` | same | filters + `requireMember` |

Artifacts: `functions/test-results/unit.log` (30 files / **440 tests**), `search-rank.test.ts` 7 cases;
`functions/test-results/integration.log` (11 files / **129 tests**), `search.integration.test.ts` 4 cases.
Both logs end with `# exit: 0`.

---

## 11. Honest gaps

| Gap | Reality |
|---|---|
| **Lexical only** | no embedding, no vector search, no reranker. `knowledge.semantic_search` exists as an entitlement key and is not exercised by this callable |
| **No `knowledge_chunks` search** | a document is matched on its own stored `text`/`description`, capped at 20 000 chars; its chunks and extracted page text are invisible to search |
| **`collectionId` filter is only as good as the data** | it matches the single `collectionId` field; a document filed any other way simply never matches |
| **Org-wide document visibility** | `documents` and `conversations` have no per-document ACL in this callable: any active member can find any org document that is not `deleted`/`quarantined` |
| **Team shares are callable-served only** | rules cannot enumerate team membership; a team-shared collection is invisible to a direct client read (§7.1) |
| **No highlight markup** | snippets are plain strings with no match offsets; the web surface renders them as text (React escaping), never HTML |
| **No cross-org search** | `orgId` is required and the query is always `where("orgId","==",orgId)`; there is no global search for platform admins |
| **Ordering ignores recency** | `updatedAtMs` is returned but not used to rank or break ties |
| **Truncation is coarse** | one boolean, no per-kind detail; `nextCursor` can skip same-millisecond documents |
| **No stemming / synonyms / spelling tolerance** | `quarter` does not match `quarterly`; `covers` does not match `report` |
| **Cost grows with the org** | every query runs one `count()` and up to 400 document reads per kind, serially; nothing is cached |
| **No UI-to-callable test** | the surface (`apps/web/src/components/search/search-surface.tsx`, route `/app/search`) is covered by `apps/web/src/lib/data/__tests__/admin-search.test.ts` for keyboard movement, routing and error copy — not for `searchOrg` itself |
