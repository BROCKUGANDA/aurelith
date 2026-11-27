# Knowledge ingestion pipeline

Ingestion is a sequence of stages, each independently retryable, each observable.
A document that fails does not disappear; it becomes a failed document with the
failing stage named.

## Stages

Upload and validation, extraction, chunking, embedding, index write, and index
activation. Validation rejects a file whose magic bytes disagree with its
declared type, whose size exceeds the cap, or whose format is unsupported.
Extraction produces text plus page spans. Chunking produces chunks with heading
paths and coverage. Embedding produces vectors with a recorded embedder version.
The index write produces chunk documents; activation flips the collection's
active index.

## Quarantine first

An uploaded object lands in a quarantine prefix and is only promoted after
validation. A rejected file leaves nothing readable behind, so a mislabelled
archive cannot be fetched later by a client that guessed its path.

## Re-indexing

Changing the embedder produces a new index id. The old index keeps serving reads
until the new one is queryable, then it is retired. Chunks are immutable per
index, so a re-index writes new chunks rather than mutating old ones. This is
what makes "the answer changed after we upgraded the embedder" a diagnosable
event instead of a mystery.

## Failure classification

A failed stage records the stage name and a raw error for operators, and returns
a generic `DOCUMENT_PROCESSING_FAILED` to the user. Retry resumes from the failed
stage; the file is not re-uploaded. A retry that re-uploads turns a transient
parser failure into a bandwidth problem.

## What is not built

There is no OCR path, no table structure extraction, and no incremental
re-ingestion of a changed file. A document that changes is a new document with a
new checksum.

## Observability of a stage

Every stage transition writes a job document with the stage name, an attempt
counter, and a duration. An operator can therefore answer "where is this document
stuck" without reading logs, and a retry knows which stage to resume from without
re-parsing the file.

## Cost of re-embedding

Embedding is the expensive stage. A re-index therefore batches by collection and
records a progress checkpoint so that an interrupted job resumes rather than
restarts. The checkpoint is deliberately not stored in the application contract:
it must survive a rules deploy and must never be readable by a client.
