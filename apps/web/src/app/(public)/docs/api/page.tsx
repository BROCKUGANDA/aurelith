import type { Metadata } from "next";
import Link from "next/link";
import { CodeBlock } from "@/components/ui/code-block";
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
  title: "API reference",
  description:
    "The AURELITH callable surface: transport, authorization, the error envelope, rate-limit tiers, and the callable names implemented in functions/src.",
};

const CLIENT_EXAMPLE = `import { callFunction } from "@/lib/firebase/functions";

// One transport. Server taxonomy codes are preserved end-to-end.
const decision = await callFunction<
  { executionId: string; mode: "hybrid"; modelId: string; estimatedTokens: number },
  { executionId: string; allowed: boolean; reservedTokens: number; remaining: number | null }
>("beginInferenceExecution", {
  executionId: "x_01J8Z3K4",
  mode: "hybrid",
  modelId: "gemini-3.8-flash",
  estimatedTokens: 8000,
});`;

const ERROR_ENVELOPE = `{
  "code": "ENTITLEMENT_DENIED",
  "message": "The cloud entitlement is not active for this organisation.",
  "recovery": "upgrade_plan",
  "retryable": false,
  "correlationId": "tr_01J8Z3K4"
}`;

export default function ApiDocsPage() {
  return (
    <main id="main" tabIndex={-1}>
      <PageIntro
        eyebrow="Documentation"
        title="API reference"
        lead="Every operation is a Firebase callable behind one wrapper: authentication, App Check, input parsing, correlation ids, rate limits and error translation happen above the handler. Two inbound webhooks are the only HTTP endpoints."
      >
        <p className="text-caption text-ink-muted">
          <Link href="/docs" className="text-accent-ink underline underline-offset-4">
            Documentation index
          </Link>
        </p>
      </PageIntro>

      <ContentSection
        id="transport"
        title="Transport"
        description="Callables are invoked with the Firebase client SDK; the web app wraps it once."
      >
        <CodeBlock language="ts" filename="src/lib/firebase/functions.ts" code={CLIENT_EXAMPLE} />
        <div className="mt-4">
          <Prose>
            <p>
              The REST contract table in <code className="font-mono text-caption">docs/API_CONTRACTS.md</code>{" "}
              describes a future HTTP façade. It is not deployed: there are no{" "}
              <code className="font-mono text-caption">/api/v1</code> routes in this repository. The
              authoritative surface is the callables below.
            </p>
            <p>
              HTTP endpoints exist only where a provider must call in:{" "}
              <code className="font-mono text-caption">fiatWebhook</code> (payment provider) and{" "}
              <code className="font-mono text-caption">workflowWebhook</code> (inbound workflow trigger).
              Both verify a shared secret before doing anything.
            </p>
          </Prose>
        </div>
      </ContentSection>

      <ContentSection
        id="authz"
        title="Authorization model"
        bordered
        description="Resolved from the caller's verified token and memberships, never from request fields."
      >
        <PointList
          points={[
            {
              term: "Authentication",
              detail:
                "A verified ID token is required unless the callable is explicitly unauthenticated (the SSO entry points).",
            },
            {
              term: "Tenant authorization",
              detail:
                "An orgId in the request is checked against the caller's memberships and required role set on every call.",
            },
            {
              term: "Entitlements",
              detail:
                "Gated operations check the organisation's active entitlements in the same request; absence returns ENTITLEMENT_DENIED with the missing key.",
            },
            {
              term: "App Check",
              detail:
                "When enforcement is on, a valid App Check token is required; 46 callables additionally consume a single-use token.",
            },
          ]}
        />
      </ContentSection>

      <ContentSection
        id="errors"
        title="Errors"
        description="Handlers fail only through the taxonomy. The client keeps the server's code."
      >
        <CodeBlock language="json" filename="WireError" code={ERROR_ENVELOPE} />
        <div className="mt-4">
          <Prose>
            <p>
              Codes are stable surface: they are persisted in audit events and compared by telemetry.
              The web app publishes the same taxonomy in{" "}
              <code className="font-mono text-caption">src/lib/domain/errors.ts</code>, with explanation and
              recovery text for each code.
            </p>
          </Prose>
        </div>
      </ContentSection>

      <ContentSection
        id="callables"
        title="Callables by module"
        bordered
        description="Names exactly as exported from functions/src/index.ts. Selected callables grouped by module — scheduled triggers and Firestore/Storage event handlers are separate exports and are not listed here."
      >
        <DataTable
          caption="Callable names by module"
          columns={["Module", "Callables"]}
          rows={[
            ["Identity", "bootstrapUserProfile, setUserPreferences"],
            [
              "Organizations",
              "createOrganization, inviteMember, acceptInvitation, setMemberRoles, removeMember, transferOwnership, createTeam, listMembers, resendInvitation, cancelInvitation, requestOrgDeletion, cancelOrgDeletion, updateTeam, deleteTeam, addTeamMembers, removeTeamMembers",
            ],
            ["Roles", "createCustomRole, updateCustomRole, deleteCustomRole"],
            ["Entitlements", "checkEntitlement, grantEntitlement, revokeEntitlement"],
            ["Usage", "recordUsageEvent, getUsageSummary"],
            ["Inference", "beginInferenceExecution, completeInferenceExecution"],
            ["Agents", "assertAgentRunAllowed, startAgentRun, approveAgentRunStep, cancelAgentRun"],
            [
              "Workflows",
              "validateWorkflow, publishWorkflow, startWorkflowRun, approveWorkflowStep, cancelWorkflowRun",
            ],
            ["Knowledge", "retrieveKnowledge"],
            ["Search", "searchOrg"],
            [
              "Integrations",
              "listIntegrations, beginIntegrationConnect, completeIntegrationCallback, disconnectIntegration, testIntegration, listIntegrationHealth, checkIntegrationHealth",
            ],
            ["Payments", "createPaymentIntent, verifyEvmPayment, verifySolanaPayment"],
            ["Billing", "changeSubscription"],
            [
              "SSO",
              "configureSso, beginSsoLogin, completeSsoCallback, checkPasswordAuthAllowed",
            ],
            ["Domain claims", "claimDomain, verifyDomainClaim, removeDomainClaim"],
            ["Projects", "createProject, updateProject, archiveProject, addProjectMembers, removeProjectMembers, transferProjectOwnership"],
            ["Collections", "shareCollection, revokeShare, listOrgActivity"],
            ["Privacy", "requestAccountExport, exportOrgData, requestAccountDeletion, setLegalHold"],
            ["Notifications", "registerDeviceToken, removeDeviceToken"],
            ["Voice", "setVoiceConsent, transcribeAudio, synthesizeSpeech, listVoices"],
            ["Admin", "listTenants, getTenantDetail, suspendTenant, reinstateTenant, listUsers, setUserStatus, listIncidents, getStatusSummary, getClientConfig, setFeatureFlag"],
          ]}
        />
      </ContentSection>

      <ContentSection
        id="limits"
        title="Rate limits"
        description="One transaction charges a per-user and a per-organisation bucket; refusal is RATE_LIMITED, never fail-open."
      >
        <DataTable
          caption="Rate-limit tiers"
          columns={["Tier", "Per user", "Per org"]}
          rows={[
            ["callable.read", "60/min", "600/min"],
            ["callable.write", "20/min", "200/min"],
            ["inference.begin", "30/min, 300/hour", "300/min, 3000/hour"],
            ["search", "30/min", "300/min"],
            ["workflow.start", "10/min", "100/min"],
            ["payment.intent", "5/min", "50/min"],
            ["integration.connect", "5/hour", "50/hour"],
            ["upload.sign", "20/min", "200/min"],
          ]}
        />
      </ContentSection>

      <ContentSection id="idempotency" title="Idempotency" bordered>
        <Prose>
          <p>
            Operations that move money or budget take a client-chosen identifier:{" "}
            <code className="font-mono text-caption">beginInferenceExecution</code> keys on{" "}
            <code className="font-mono text-caption">executionId</code> and returns{" "}
            <code className="font-mono text-caption">alreadyStarted</code> on a retry; payment settlement derives
            a deterministic ledger id per intent and transaction. Stateless reads need none;{" "}
            <code className="font-mono text-caption">startAgentRun</code> and{" "}
            <code className="font-mono text-caption">startWorkflowRun</code> create a new run per call by design.
          </p>
        </Prose>
      </ContentSection>

      <RelatedLinks
        links={[
          { href: "/docs/agents", label: "Agent guide" },
          { href: "/docs/integrations", label: "Integration guide" },
          { href: "/architecture", label: "Architecture" },
        ]}
      />

      <ClosingCta
        title="Read a module contract"
        body="The agent and integration guides drill into the two surfaces with the most moving parts."
        secondary={{ href: "/docs/getting-started", label: "Getting started" }}
      />
    </main>
  );
}
