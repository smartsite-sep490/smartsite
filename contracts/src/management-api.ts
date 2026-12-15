import type { WorkerSiteZoneAssignmentStatus } from './identity-access-api.js';
export type * from './worker-documents-api.js';
export type * from './attendance-reports-api.js';

export type UserRole =
  | 'ADMIN'
  | 'SITE_MANAGER'
  | 'CONTRACTOR_REPRESENTATIVE'
  | 'SAFETY_OFFICER'
  | 'SECURITY_OFFICER'
  | 'WORKER';
export type ProvisionableUserRole =
  | 'ADMIN'
  | 'SITE_MANAGER'
  | 'CONTRACTOR_REPRESENTATIVE'
  | 'SAFETY_OFFICER'
  | 'SECURITY_OFFICER'
  | 'WORKER';
export type AuthClientType = 'WEB' | 'MOBILE';

export * from './observation-identity-management.js';
export { isPastWorkDate, isShiftEnded, isShiftStarted } from './scheduling-date.js';
export { scheduledShiftWindow } from './scheduled-shift.js';

export interface ProvisionableRoleAssignment {
  role: ProvisionableUserRole;
  siteId: string | null;
}

export interface RoleAssignmentResponse {
  role: UserRole;
  siteId: string | null;
}

export interface AccountResponse {
  email?: string | null;
  emailVerifiedAt?: string | null;
  id: string;
  username: string;
  displayName: string;
  roleAssignments: RoleAssignmentResponse[];
  isActive: boolean;
  mustChangePassword: boolean;
}

export interface LoginResponse {
  accessToken: string;
  tokenType: 'Bearer';
  accessTokenExpiresAt: string;
  refreshToken?: string;
  refreshTokenExpiresAt: string;
  user: AccountResponse;
}

export interface Page<T> {
  items: T[];
  total: number;
}

export interface SiteResponse {
  id: string;
  code: string;
  name: string;
  createdAt: string;
}

export interface CameraResponse {
  type: 'GATE' | 'ZONE';
  gateId: string | null;
  id: string;
  siteId: string;
  externalId: string;
  code: string;
  name: string;
  status: 'ACTIVE' | 'INACTIVE';
  configurationVersion: number;
  createdAt: string;
}

export interface ZoneResponse {
  id: string;
  siteId: string;
  code: string;
  name: string;
  type: 'STANDARD' | 'RESTRICTED' | 'HAZARDOUS';
  restrictionPolicy: 'NONE' | 'PROHIBITED_FOR_ALL' | 'AUTHORIZATION_REQUIRED';
  requiredPpe: string[];
  configurationLocked: boolean;
  createdAt: string;
}

export interface RegionResponse {
  geometryConfirmation?: import('./camera-region-geometry-confirmation.js').RegionGeometryConfirmation;
  id: string;
  cameraId: string;
  zoneId: string;
  polygon: unknown;
  coordinateSpace: 'NORMALIZED_0_1';
  version: number;
  isActive: boolean;
  createdAt: string;
}

export interface RegionMutationResponse {
  region: RegionResponse;
  configurationVersion: number;
}

export type SafetyAlertType = 'PPE_VIOLATION' | 'RESTRICTED_ZONE_INTRUSION';

export type SafetyAlertStatus =
  'PENDING_REVIEW' | 'NEEDS_MORE_EVIDENCE' | 'CONFIRMED' | 'DISMISSED' | 'CLOSED';

export interface SafetyAlertResponse {
  incidentId?: string | null;
  id: string;
  siteId: string;
  zoneId: string | null;
  candidateWorkerId: string | null;
  alertType: SafetyAlertType;
  candidateSubtype: string;
  status: SafetyAlertStatus;
  firstDetectedAt: string;
  lastDetectedAt: string;
  detectionCount: number;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export type SafetyAlertReviewTargetStatus = 'CONFIRMED' | 'DISMISSED';

export interface SafetyAlertReviewResponse {
  id: string;
  alertId: string;
  siteId: string;
  actorUserId: string;
  fromStatus: SafetyAlertStatus;
  toStatus: SafetyAlertStatus;
  reason: string;
  alertRevision: number;
  createdAt: string;
}

export interface SafetyAlertDetectionResponse {
  eventId: string;
  cameraExternalId: string;
  capturedAt: string;
  processingStatus:
    'PROCESSED' | 'SKIPPED_CLOCK_SKEW' | 'SKIPPED_NO_CANDIDATE' | 'SKIPPED_UNKNOWN_CAMERA';
  evidence: SafetyAlertEvidenceResponse[];
}

export interface SafetyAlertEvidenceResponse {
  index: number;
  kind: 'FRAME' | 'CROP' | 'SNAPSHOT';
  trackId?: number;
  available: boolean;
}

export interface SafetyAlertDetailResponse extends SafetyAlertResponse {
  detectionsTotal: number;
  detections: SafetyAlertDetectionResponse[];
  reviewsTotal: number;
  reviews: SafetyAlertReviewResponse[];
}

export interface SafetyAlertReviewMutationResponse {
  alert: SafetyAlertResponse;
  review: SafetyAlertReviewResponse;
  replayed: boolean;
}

export interface WorkerResponse {
  id: string;
  siteId: string;
  contractorId: string | null;
  userId: string | null;
  externalId: string;
  displayName: string;
  isActive: boolean;
  /** Current document eligibility, separate from manual suspension. */
  documentStatus?: import('./worker-documents-api.js').WorkerComplianceStatus;
  createdAt: string;
}

export const WORKER_DEFAULT_TEMPORARY_PASSWORD = '12345678';

export interface CreateContractorWorkerAccountCommand {
  /** Mobile requires an email; omitted only by legacy clients. */
  email?: string;
  language?: 'vi' | 'en';
  siteId: string;
  nationalId: string;
  phoneNumber: string;
  gender: 'MALE' | 'FEMALE' | 'OTHER';
  address: string;
  /** Omit to let the Backend generate a Worker code. Accepted for legacy clients. */
  externalId?: string;
  displayName: string;
  username: string;
  /** Omit to use 12345678. Legacy clients may supply a password meeting the account policy. */
  temporaryPassword?: string;
}

export interface ContractorWorkerAccountResponse {
  emailDelivery?: 'QUEUED';
  worker: WorkerResponse;
  account: AccountResponse;
}

export interface ContractorWorkerAccountOptionsResponse {
  contractors: Array<{ id: string; name: string }>;
}

export interface WorkerProfileSnapshot {
  externalId: string;
  displayName: string;
  isActive: boolean;
}

export interface UpdateContractorWorkerCommand extends WorkerProfileSnapshot {
  expectedSnapshot: WorkerProfileSnapshot;
}

export interface ContractorParticipationResponse {
  id: string;
  contractorId: string;
  siteId: string;
  validFrom: string;
  validUntil: string | null;
  isActive: boolean;
  createdAt: string;
}

export interface ContractorRepresentativeGrantResponse {
  id: string;
  userId: string;
  contractorId: string;
  createdAt: string;
}

export interface WorkerSiteZoneAssignmentResponse {
  siteContractorId?: string | null;
  version?: number;
  reviewedAt?: string | null;
  reviewNote?: string | null;
  id: string;
  workerId: string;
  siteId: string;
  zoneIds: string[];
  status: WorkerSiteZoneAssignmentStatus;
  validFrom: string;
  validUntil: string | null;
  requestedByUserId: string;
  safetyReviewedByUserId: string | null;
  siteManagerDecidedByUserId: string | null;
  createdAt: string;
}

export type FaceEnrollmentSessionStatus =
  'PENDING' | 'COLLECTING' | 'COMPLETED' | 'FAILED' | 'CANCELLED';

export type SafetyFacePurpose = 'SAFETY_MF05' | 'SAFETY_MF06';

export interface FaceEnrollmentSessionResponse {
  consentToken?: string;
  consentedAt?: string | null;
  id: string;
  workerId: string;
  consentVersion: string;
  status: FaceEnrollmentSessionStatus;
  acceptedSampleCount: number;
  startedAt: string;
  completedAt: string | null;
  createdAt: string;
}

export type EnrollmentCaptureTarget = 'front' | 'left' | 'right';
export interface FaceEnrollmentQualityResponse {
  status: 'ACCEPTED' | 'QUALITY_FAILED';
  reasonCode: string;
}

/** Own Worker status only. Never includes templates, samples or consent metadata. */
export interface WorkerFaceStatusResponse {
  status: 'NOT_ENROLLED' | 'ACTIVE' | 'REVOKED' | 'NEEDS_REENROLL' | 'DELETED';
}

export interface FaceProfileResponse {
  id: string;
  workerId: string;
  userId?: string | null;
  modelVersion: string;
  status: 'ACTIVE' | 'REVOKED' | 'NEEDS_REENROLL' | 'DELETED';
  consentMethod?: string;
  deletedAt?: string | null;
  consentVersion: string;
  consentedAt: string;
  createdAt: string;
  revokedAt: string | null;
}

export type ZoneAccessEffect = 'ALLOW' | 'DENY';

export interface ZoneAccessGrantResponse {
  id: string;
  siteId: string;
  zoneId: string;
  workerId: string;
  effect: ZoneAccessEffect;
  validFrom: string;
  validUntil: string | null;
  revokedAt: string | null;
  createdAt: string;
}

export type ZoneEntryDecisionStatus = 'ALLOWED' | 'DENIED' | 'UNAVAILABLE';

export interface ZoneEntryDecisionResponse {
  id: string;
  eventId: string;
  siteId: string;
  zoneId: string;
  workerId: string | null;
  candidateWorkerId: string | null;
  trackId: number;
  status: ZoneEntryDecisionStatus;
  reasonCode: string;
  evaluatedAt: string;
  createdAt: string;
}

export interface RenameSiteProfileCommand {
  name: string;
  expectedName: string;
}
export interface SiteProfileNameResponse {
  id: string;
  name: string;
}
export interface CreateContractorRepresentativeCommand {
  contractorName: string;
  username: string;
  displayName: string;
  temporaryPassword: string;
  validFrom: string;
  validUntil: string | null;
}

export interface ContractorResponse {
  id: string;
  siteId: string;
  code: string;
  name: string;
  isActive: boolean;
  createdAt: string;
}

export interface ContractorRepresentativeAssignmentResponse {
  id: string;
  siteId: string;
  contractorId: string;
  userId: string;
  createdAt: string;
}

export interface ShiftResponse {
  id: string;
  siteId: string;
  name: string;
  startsAt: string;
  endsAt: string;
  timezone: string;
  breakStartsAt?: string | null;
  breakEndsAt?: string | null;
  allowedExitMinutes?: number;
  maxExitCount?: number;
  createdAt: string;
  /** Absent on older servers; null means available for new assignments. */
  archivedAt?: string | null;
}

export interface ContractorShiftAssignmentResponse {
  id: string;
  siteId: string;
  shiftId: string;
  contractorId: string;
  createdAt: string;
}

export interface ScheduleVersionResponse {
  id: string;
  siteId: string;
  version: number;
  effectiveFrom: string;
  effectiveUntil: string | null;
  createdAt: string;
}

export interface WorkerScheduleResponse {
  id: string;
  siteId: string;
  scheduleVersionId: string;
  workerId: string;
  shiftId: string;
  workDate: string;
  isActive: boolean;
  /** Approved leave covers the entire assigned shift. Additive for older clients. */
  approvedFullShiftLeave?: boolean;
  createdAt: string;
}

export interface EligibleShiftResponse {
  id: string;
  name: string;
  startsAt: string;
  endsAt: string;
  timezone: string;
}

export interface EligibleShiftListResponse {
  items: EligibleShiftResponse[];
  total: number;
}

export interface SwapCandidateShiftResponse {
  id: string;
  name: string;
  startsAt: string;
  endsAt: string;
  timezone: string;
}

export interface SwapCandidateResponse {
  candidateWorkerId: string;
  candidateWorkerDisplayName: string;
  candidateWorkerScheduleId: string;
  workDate: string;
  currentShift: SwapCandidateShiftResponse;
}

export interface SwapCandidateListResponse {
  items: SwapCandidateResponse[];
  total: number;
}

export type SchedulingRequestStatus =
  | 'DRAFT'
  | 'PENDING_COWORKER'
  | 'PENDING_MANAGER'
  | 'APPROVED'
  | 'APPLIED'
  | 'REJECTED'
  | 'CONFLICTED'
  | 'CANCELLED'
  | 'EXPIRED';

export type SchedulingNotificationEvent =
  | 'CHANGE_REQUESTED'
  | 'SWAP_REQUESTED'
  | 'SWAP_CONFIRMED'
  | 'SWAP_DECLINED'
  | 'REQUEST_APPLIED'
  | 'REQUEST_REJECTED'
  | 'REQUEST_CONFLICTED';

export type ScheduleAssignmentNotificationEvent = 'SCHEDULE_CHANGED' | 'SCHEDULE_CANCELLED';

export interface SchedulingNotificationTarget {
  siteId: string;
  requestType: 'CHANGE' | 'SWAP';
  requestId: string;
  tab: 'schedule' | 'review';
  view: 'requests' | 'coworker' | 'pending' | 'history';
}

export interface SafetyNotificationTarget {
  siteId: string;
  incidentId: string;
  actionId: string;
  tab: 'incidents';
}
export type PpeAlertNotificationEvent = 'PPE_ALERT_CREATED';

export interface SafetyAlertNotificationTarget {
  siteId: string;
  alertId: string;
  tab: 'alerts';
}

export interface PpeAlertNotificationMetadata {
  cameraId: string;
  cameraName: string;
  zoneId: string | null;
  zoneName: string | null;
  candidateSubtype:
    | 'PPE_HARD_HAT_MISSING'
    | 'PPE_SAFETY_VEST_MISSING'
    | 'PPE_GLOVES_MISSING'
    | 'PPE_BOOTS_MISSING'
    | 'PPE_GOGGLES_MISSING';
}

export interface UserNotificationResponse {
  /** Optional presentation context; never used by clients to authorize actions. */
  recipientRole?: 'WORKER' | 'CONTRACTOR_REPRESENTATIVE' | 'SITE_MANAGER' | 'SAFETY_OFFICER';
  workerName?: string;
  processingStatus?:
    'ACTION_REQUIRED' | 'WAITING_WORKER' | 'PENDING_REVIEW' | 'NEEDS_RESUBMISSION' | 'RESOLVED';
  id: string;
  event:
    | import('./worker-documents-api.js').WorkerDocumentNotificationEvent
    | SchedulingNotificationEvent
    | ScheduleAssignmentNotificationEvent
    | import('./safety-checklist-api.js').ChecklistNotificationEvent
    | 'SAFETY_HANDOVER'
    | PpeAlertNotificationEvent
    | import('./attendance-api.js').AttendanceNotificationEvent;
  siteId: string;
  siteName: string;
  title: string;
  message: string;
  workDate?: string;
  fromShiftName?: string;
  toShiftName?: string;
  safetyAlert?: PpeAlertNotificationMetadata;
  createdAt: string;
  readAt: string | null;
  target:
    | { siteId: string; workerId: string; tab: 'documents' }
    | SchedulingNotificationTarget
    | { siteId: string; checklistId: string; tab: 'checklists' }
    | SafetyNotificationTarget
    | SafetyAlertNotificationTarget
    | { siteId: string; workDate: string; tab: 'schedule' }
    | {
        siteId: string;
        dayId: string;
        tab: 'attendance';
        requestId?: string;
        requestType?: 'TIME';
      };
}

export interface UserNotificationListResponse {
  items: UserNotificationResponse[];
  total: number;
  unreadCount: number;
}

export interface NotificationReadResponse {
  id: string;
  readAt: string;
}

export interface NotificationDeleteReadResponse {
  deleted: number;
}

export interface NotificationDeleteResponse {
  id: string;
}

export interface ShiftChangeRequestResponse {
  /** Scheduled work date (YYYY-MM-DD), separate from request creation time. */
  workDate?: string | null;
  id: string;
  siteId: string;
  workerId: string;
  workerScheduleId: string;
  fromShiftId: string;
  toShiftId: string;
  expectedScheduleVersionId: string;
  status: SchedulingRequestStatus;
  requestedByUserId: string;
  reason: string;
  reviewedByUserId: string | null;
  reviewedAt: string | null;
  reviewReason: string | null;
  appliedAt: string | null;
  createdAt: string;
}

export interface ShiftSwapRequestResponse {
  /** Current active team names; null means no active team in this scope. */
  requesterTeamName?: string | null;
  coworkerTeamName?: string | null;
  /** Scheduled dates (YYYY-MM-DD); additive for older clients. */
  requesterWorkDate?: string | null;
  coworkerWorkDate?: string | null;
  id: string;
  siteId: string;
  requesterWorkerId: string;
  requesterWorkerScheduleId: string;
  coworkerWorkerId: string;
  coworkerWorkerScheduleId: string;
  requesterShiftId: string;
  coworkerShiftId: string;
  expectedScheduleVersionId: string;
  status: SchedulingRequestStatus;
  requestedByUserId: string;
  reason: string;
  coworkerConfirmedAt: string | null;
  reviewedByUserId: string | null;
  reviewedAt: string | null;
  reviewReason: string | null;
  appliedAt: string | null;
  createdAt: string;
}

export interface AbsenceRequestResponse {
  id: string;
  siteId: string;
  workerId: string;
  workerScheduleId: string;
  shiftId: string;
  expectedScheduleVersionId: string;
  replacementWorkerId: string | null;
  requestedByUserId: string;
  reason: string;
  status: SchedulingRequestStatus;
  isUnderstaffed: boolean;
  reviewedByUserId: string | null;
  reviewedAt: string | null;
  createdAt: string;
  noticeType?: 'PLANNED' | 'EMERGENCY' | null;
  shortNotice?: boolean | null;
}

export type ShiftRequestResponse =
  | (ShiftChangeRequestResponse & { requestType: 'CHANGE' })
  | (ShiftSwapRequestResponse & { requestType: 'SWAP' });

export interface ShiftRequestListOptions {
  view: 'WORKER' | 'INCOMING' | 'REVIEW' | 'HISTORY';
  requestType?: 'ALL' | 'CHANGE' | 'SWAP';
  search?: string;
  offset?: number;
  limit?: number;
}

export interface ShiftRequestListResponse extends Page<ShiftRequestResponse> {
  pendingCount: number;
  incomingCount: number;
  pendingScheduleIds: string[];
}
