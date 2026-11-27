/**
 * AURELITH Cloud Functions entrypoint.
 *
 * Deployment surface (all callables pinned to one region; the webhook is the
 * only HTTPS endpoint):
 *   identity        bootstrapUserProfile, setUserPreferences
 *   organizations   createOrganization, inviteMember, acceptInvitation,
 *                   setMemberRoles, removeMember, transferOwnership,
 *                   createTeam, listMembers
 *   entitlements    checkEntitlement, grantEntitlement, revokeEntitlement
 *   usage           recordUsageEvent, getUsageSummary
 *   payments        createPaymentIntent, verifyEvmPayment, verifySolanaPayment,
 *                   fiatWebhook (onRequest)
 *   orchestration   startAgentRun, approveAgentRunStep, cancelAgentRun
 *   knowledge       onDocumentObjectFinalized, onDocumentKnowledgeCleanup,
 *                   retrieveKnowledge
 *   commerce        changeSubscription, renewSubscriptionsDaily,
 *                   onUserSecurityChanged
 *   workflows       validateWorkflow, publishWorkflow, startWorkflowRun,
 *                   approveWorkflowStep, cancelWorkflowRun,
 *                   runScheduledWorkflows, workflowWebhook
 *   admin           listTenants, getTenantDetail, suspendTenant, reinstateTenant,
 *                   listUsers, setUserStatus, configureModelProviders,
 *                   createIncident, updateIncident, listIncidents,
 *                   getStatusSummary (public), getPlatformMetrics,
 *                   setFeatureFlag, getClientConfig
 *   collaboration   updateTeam, deleteTeam, addTeamMembers, removeTeamMembers,
 *                   createProject, updateProject, archiveProject,
 *                   addProjectMembers, removeProjectMembers,
 *                   transferProjectOwnership, shareCollection, revokeShare,
 *                   listOrgActivity
 *   privacy         requestAccountExport, exportOrgData,
 *                   requestAccountDeletion, cancelAccountDeletion,
 *                   revokeSessions, deleteAccountData,
 *                   purgeExpiredData, onAccountExportRequested,
 *                   setLegalHold, deleteOrgData
 *   inference       beginInferenceExecution, completeInferenceExecution
 *   reconcile       reconcileStaleReservations (every 15 min)
 *   analytics       getOrgAnalytics, exportOrgAudit
 */

import { setGlobalOptions } from "firebase-functions/v2";
import { FUNCTIONS_REGION } from "./config";

setGlobalOptions({
  region: FUNCTIONS_REGION,
  maxInstances: 100,
  concurrency: 40,
});

export { bootstrapUserProfile, setUserPreferences } from "./modules/identity";
export {
  createOrganization,
  inviteMember,
  acceptInvitation,
  setMemberRoles,
  removeMember,
  transferOwnership,
  createTeam,
  listMembers,
} from "./modules/organizations";
export {
  checkEntitlement,
  grantEntitlement,
  revokeEntitlement,
} from "./modules/entitlements";
export { recordUsageEvent, getUsageSummary } from "./modules/usage";
export {
  createPaymentIntent,
  verifyEvmPayment,
  verifySolanaPayment,
} from "./payments/index";
export { fiatWebhook } from "./payments/fiat/webhook";
export { assertMfaForOperation, getMfaEnrollmentStatus } from "./modules/mfa";
export { createAgentDraft } from "./modules/agent-definitions";
export { createWorkflowDraft } from "./modules/workflow-definitions";
export {
  getOrganizationPolicy,
  writeOrganizationPolicy,
  publishOrganizationPolicy,
} from "./modules/policies";
export {
  startAgentRun,
  approveAgentRunStep,
  cancelAgentRun,
} from "./modules/agent-runs";
export {
  onDocumentObjectFinalized,
  onDocumentKnowledgeCleanup,
} from "./knowledge/ingest";
export { retrieveKnowledge } from "./knowledge/retrieve";
export { reconcileKnowledgeUpload } from "./knowledge/reconcile-callable";
export { searchOrg } from "./search/callables";
export { registerDeviceToken, removeDeviceToken } from "./notifications/devices";
export { sendDigestWeekly } from "./notifications/digest";
export { unsubscribeNotificationDigest } from "./notifications/unsubscribe";
export { expireWorkflowApprovals } from "./workflows/expiry";
export { processWebhookDeliveries } from "./integrations/deliveries";
export { detectAbuseHourly } from "./guards/abuse";
export {
  requestOrgDeletion,
  cancelOrgDeletion,
  resendInvitation,
  cancelInvitation,
} from "./modules/organizations";
export { createCustomRole, updateCustomRole, deleteCustomRole } from "./modules/roles";
export {
  configureSso,
  getSsoConfiguration,
  beginSsoLogin,
  completeSsoCallback,
  checkPasswordAuthAllowed,
} from "./sso/callables";
export { claimDomain, verifyDomainClaim, removeDomainClaim } from "./domains/claims";
export {
  onWebhookDocumentIndexed,
  onWebhookWorkflowRunFinished,
  onWebhookAgentRunFailed,
  onWebhookPaymentSettled,
  onWebhookSubscriptionChanged,
} from "./integrations/events-triggers";
export { changeSubscription } from "./billing/change-plan";
export {
  createStripeCheckoutSession,
  createStripePortalSession,
  requestRefund,
  listRefundRequests,
  approveFiatRefund,
  requestCryptoRefund,
  approveCryptoRefund,
  generateInvoiceReceipt,
  reconcileCommerceHourly,
} from "./modules/commerce";
export { renewSubscriptionsDaily } from "./billing/renewals";
export { onUserSecurityChanged } from "./notifications/security";
export {
  validateWorkflow,
  publishWorkflow,
  startWorkflowRun,
  approveWorkflowStep,
  cancelWorkflowRun,
} from "./workflows/callables";
export { runScheduledWorkflows } from "./workflows/schedule";
export {
  listIntegrations,
  beginIntegrationConnect,
  completeIntegrationCallback,
  disconnectIntegration,
  testIntegration,
  listIntegrationHealth,
  checkIntegrationHealth,
} from "./integrations/callables";
export { workflowWebhook } from "./workflows/webhook";
export {
  listTenants,
  getTenantDetail,
  suspendTenant,
  reinstateTenant,
} from "./admin/tenants";
export { listUsers, setUserStatus } from "./admin/users";
export {
  configureModelProviders,
  setFeatureFlag,
  getClientConfig,
  createIncident,
  updateIncident,
  listIncidents,
  getStatusSummary,
} from "./admin/platform";
export { getPlatformMetrics } from "./admin/metrics";
 export {
   requestAccountExport,
   exportOrgData,
   onAccountExportRequested,
  onOrgExportRequested,
 } from "./privacy/export";
export { requestAccountDeletion, cancelAccountDeletion, deleteAccountData } from "./privacy/deletion";
export { revokeSessions } from "./modules/sessions";
export { purgeExpiredData } from "./privacy/purge";
export { setLegalHold } from "./privacy/legal-hold";
export { deleteOrgData } from "./privacy/org-deletion";
export {
  updateTeam,
  deleteTeam,
  addTeamMembers,
  removeTeamMembers,
} from "./collaboration/teams";
export {
  createProject,
  updateProject,
  archiveProject,
  addProjectMembers,
  removeProjectMembers,
  transferProjectOwnership,
} from "./collaboration/projects";
export {
  shareCollection,
  revokeShare,
  listOrgActivity,
} from "./collaboration/shares";
export {
  createTask,
  updateTask,
  transitionTask,
  addTaskDependency,
  addTaskComment,
  createTaskMilestone,
  attachTaskFile,
} from "./collaboration/tasks";
export { listProjectMembers } from "./collaboration/project-members";
export {
  beginInferenceExecution,
  completeInferenceExecution,
} from "./modules/inference";
export { reconcileStaleReservations } from "./modules/inference-reconcile";
export { commitConversationMutationCallable as commitConversationMutation } from "./modules/conversations";
export {
  setVoiceConsent,
  transcribeAudio,
  synthesizeSpeech,
  listVoices,
} from "./voice/callables";
export { onImageObjectFinalized, onVideoObjectFinalized } from "./multimodal/ingest";
export { attachVideoFrames } from "./multimodal/frames";
export { ingestAudioKnowledge } from "./multimodal/audio";
export { describeImage } from "./multimodal/describe";
export { listModelProfiles } from "./models/callables";
export { getOrgAnalytics, exportOrgAudit } from "./analytics/callables";
