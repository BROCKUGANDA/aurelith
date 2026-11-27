import type { Metadata } from "next";
import {
  ClosingCta,
  ContentSection,
  DataTable,
  PageIntro,
  PointList,
  Prose,
  RelatedLinks,
} from "@/components/marketing/page-parts";

export const metadata: Metadata = {
  title: "Knowledge",
  description:
    "AURELITH knowledge collections live on the device first, with server-side ingestion and retrieval that states when it degrades from semantic to lexical.",
};

export default function KnowledgePage() {
  return (
    <main id="main" tabIndex={-1}>
      <PageIntro
        eyebrow="Product · Knowledge"
        title="Documents you can still reach offline"
        lead="Collections and document metadata are stored in IndexedDB, so the workspace keeps working through network loss. When a deployment has the ingestion pipeline, documents are also parsed, chunked and embedded server-side."
      />

      <ContentSection
        id="pipeline"
        title="Ingestion, when the backend is present"
        description="Ingestion is a Storage trigger, not a polling loop: the pipeline starts when a document object is finalised in the bucket."
      >
        <PointList
          points={[
            {
              term: "Parse and chunk",
              detail:
                "Text is extracted and split into chunks with page and source metadata kept alongside each chunk.",
            },
            {
              term: "Embed, when a provider exists",
              detail:
                "Embeddings are produced by the configured provider. With no provider, the corpus is still indexed lexically.",
            },
            {
              term: "Index before it is searchable",
              detail:
                "A collection becomes retrievable after its index is ready; the ingestion state is visible rather than assumed.",
            },
          ]}
        />
      </ContentSection>

      <ContentSection
        id="retrieval"
        title="Retrieval says which mode it used"
        bordered
        description="retrieveKnowledge returns the ranking mode, a degraded flag and a reason. Lexical is a first-class result, not an error."
      >
        <DataTable
          caption="Retrieval modes"
          columns={["Mode", "When", "Reported"]}
          rows={[
            ["lexical", "No embeddings exist for the corpus, or semantic was not requested.", "mode: lexical, degraded: true, reason: embeddings_unavailable"],
            ["semantic", "Every candidate has an embedding.", "mode: semantic, degraded: false"],
            ["semantic (partial)", "Some candidates lack embeddings.", "mode: semantic, degraded: true, reason: partial_embeddings"],
          ]}
        />
        <div className="mt-4">
          <Prose>
            <p>
              The lexical baseline is BM25 over chunk text. Requesting semantic retrieval without
              embeddings raises an explicit error instead of returning silently weaker results.
            </p>
          </Prose>
        </div>
      </ContentSection>

      <ContentSection
        id="storage"
        title="Where the bytes go"
        description="Storage rules allow exactly seven prefixes. There is no public bucket and no anonymous read."
      >
        <DataTable
          caption="Storage prefixes and limits"
          columns={["Prefix", "Writer", "Limit"]}
          rows={[
            ["orgs/{orgId}/documents/{documentId}/{fileName}", "Contributor in the org", "50 MiB"],
            ["orgs/{orgId}/voice/{fileName}", "Contributor, audio only", "25 MiB"],
            ["orgs/{orgId}/images/{documentId}/{fileName}", "Contributor, png/jpeg/webp", "20 MiB"],
            ["orgs/{orgId}/videos/{documentId}/{fileName}", "Contributor, mp4/webm", "200 MiB"],
            ["orgs/{orgId}/collections/{collectionId}/{batch}", "Server only", "—"],
            ["users/{uid}/avatars/{fileName}", "Self, images", "2 MiB"],
            ["orgs/{orgId}/exports/{exportId}", "Server only", "—"],
          ]}
        />
      </ContentSection>

      <RelatedLinks
        links={[
          { href: "/product/intelligence", label: "Intelligence" },
          { href: "/docs/api", label: "Callable reference" },
          { href: "/security", label: "Security posture" },
        ]}
      />

      <ClosingCta
        title="Open a collection"
        body="The workspace shows collection state, including the case where a backend index does not exist yet."
        secondary={{ href: "/product/workflows", label: "Workflows next" }}
      />
    </main>
  );
}
