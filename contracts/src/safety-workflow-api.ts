/** MF08 business commands. IDs/actors are scoped and validated by the Backend. */
export type IncidentStatus =
  'OPEN' | 'ASSIGNED' | 'IN_PROGRESS' | 'VERIFIED' | 'CLOSED' | 'REOPENED';
export type IncidentSeverity = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
export type CorrectiveActionStatus =
  'ASSIGNED' | 'IN_PROGRESS' | 'SUBMITTED' | 'VERIFIED' | 'CLOSED';
export type SubmissionStatus = 'PENDING' | 'APPROVED' | 'REJECTED';
export interface VersionCommand {
  commandId: string;
  expectedVersion: number;
}
export interface ActionInput {
  assignedTo: string;
  description: string;
  dueAt?: string | null;
}
export interface CreateIncidentCommand {
  /** Explicit human confirmation, committed only with the initial handover. */
  pendingReviews?: { alertId: string; expectedRevision: number }[];
  initialAction?: ActionInput;
  sourceChecklistResultId?: string | null;
  contractorId?: string | null;
  workerIds?: string[];
  responsibilityReason?: string;
  commandId: string;
  title: string;
  description: string;
  severity: IncidentSeverity;
  occurredAt?: string;
  zoneId?: string | null;
  alertIds: string[];
}
export interface LinkIncidentAlertsCommand extends VersionCommand {
  alertIds: string[];
}
export interface ConfirmIncidentResponsibilityCommand extends ReasonCommand {
  contractorId: string;
  workerIds: string[];
}
export interface CorrectIncidentResponsibilityCommand
  extends ConfirmIncidentResponsibilityCommand, ActionInput {}
export interface TransferCorrectiveActionCommand extends ReasonCommand {
  assignedTo: string;
}
export interface SafetyContractorResponse {
  id: string;
  name: string;
}
export interface IncidentWorkerResponse {
  id: string;
  displayName: string;
  externalId: string;
}
export interface AssignCorrectiveActionCommand extends VersionCommand, ActionInput {}
export interface SubmitSafetyResultCommand extends VersionCommand {
  resultDescription: string;
}
export interface ReviewSubmissionCommand extends VersionCommand {
  submissionId: string;
  decision: 'APPROVED' | 'REJECTED';
  reason: string;
}
export interface ReasonCommand extends VersionCommand {
  reason: string;
}
export interface ReopenIncidentCommand extends ReasonCommand, ActionInput {}
export interface SafetyAssigneeResponse {
  id: string;
  displayName: string;
}
export interface SafetyAuditResponse {
  actorName?: string | null;
  id: string;
  actorId: string;
  action: string;
  resourceType: 'INCIDENT' | 'SAFETY_TASK' | 'CHECKLIST';
  resourceId: string;
  reason: string | null;
  changes: Record<string, unknown>;
  occurredAt: string;
}
export interface SafetyEvidenceResponse {
  id: string;
  mediaType: 'image/jpeg';
  size: number;
}
export interface CorrectiveActionSubmissionResponse {
  submittedByName?: string | null;
  reviewedByName?: string | null;
  id: string;
  correctiveActionId: string;
  submittedBy: string;
  resultDescription: string;
  submittedAt: string;
  status: SubmissionStatus;
  evidence: SafetyEvidenceResponse | null;
  reviewedBy: string | null;
  reviewedAt: string | null;
  reviewNote: string | null;
}
export interface CorrectiveActionResponse {
  assignedToName?: string | null;
  assignedByName?: string | null;
  supersededAt?: string | null;
  supersededBy?: string | null;
  supersededReason?: string | null;
  id: string;
  incidentId: string;
  assignedTo: string;
  assignedBy: string;
  description: string;
  dueAt: string | null;
  status: CorrectiveActionStatus;
  version: number;
  createdAt: string;
  updatedAt: string;
  submissions: CorrectiveActionSubmissionResponse[];
}
export interface IncidentResponse {
  sourceChecklistResultId?: string | null;
  reportedByName?: string | null;
  contractorName?: string | null;
  zoneName?: string | null;
  responsibilityConfirmedByName?: string | null;
  closedByName?: string | null;
  contractorId: string | null;
  responsibilityReason: string | null;
  responsibilityConfirmedBy: string | null;
  responsibilityConfirmedAt: string | null;
  id: string;
  siteId: string;
  zoneId: string | null;
  title: string;
  description: string;
  severity: IncidentSeverity;
  status: IncidentStatus;
  occurredAt: string;
  reportedBy: string;
  closedBy: string | null;
  closedAt: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
}
export interface IncidentDetailResponse extends IncidentResponse {
  initialEvidence?: SafetyEvidenceResponse | null;
  sourceChecklist?: {
    assignmentId: string;
    description: string;
    itemText: string;
    note: string;
  } | null;
  workers?: IncidentWorkerResponse[];
  workerIds: string[];
  alerts: import('./management-api.js').SafetyAlertResponse[];
  actions: CorrectiveActionResponse[];
  audit: SafetyAuditResponse[];
}
export interface WorkflowMutationResponse<T> {
  resource: T;
  replayed: boolean;
}
