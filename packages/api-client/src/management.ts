import type { NonWorkPassagesResponse } from '@smartsite/contracts';
import { validGate, parseGateSources, parsePublicGates } from './gate-response';
import type {
  GatePageResponse,
  GateResponse,
  CreateGateCommand,
  UpdateGateCommand,
  GateSourceResponse,
  PublicGateResponse,
} from '@smartsite/contracts';
import { parseCameraObservationZones } from '@smartsite/contracts/camera-observation-zones';
import {
  EPISODE_FINDING_INCIDENTS_ACCEPT_HEADER,
  parseTrackedEpisodeObservationQuery,
  parseTrackedEpisodeObservationPage,
  parseTrackedEpisodeDetail,
  parseTrackedEpisodeMediaSource,
  parseTrackedObservationIdentity,
  parseTrackedObservationIdentityCard,
  parseTrackedFaceSuggestion,
  type TrackedFaceSuggestion,
  type TrackedEpisodeDetail,
  type TrackedObservationIdentity,
  type TrackedObservationIdentityCard,
  type TrackedEpisodeObservationOptions,
  type TrackedEpisodeObservationPage,
  type TrackedEpisodeMediaSource,
  type TrackedEpisodeMediaRepresentation,
} from '@smartsite/contracts/tracked-episode-frames';
import type {
  CreateSafetyIdentificationRequest,
  ReassignSafetyIdentificationRequest,
  RespondSafetyIdentificationRequest,
  ReviewSafetyIdentificationRequest,
  SafetyIdentificationAssignee,
  SafetyIdentificationEvidencePreview,
  SafetyIdentificationHistoryPage,
  SafetyIdentificationMutation,
  SafetyIdentificationRequest,
  SafetyIdentificationRequestPage,
  SafetyIdentificationStatus,
  SafetyIdentificationVersionCommand,
  SafetyIdentificationRetrospectiveCommand,
  SafetyIdentificationRetrospectiveOptions,
  SafetyIdentificationRetrospectivePage,
} from '@smartsite/contracts/safety-identification';
import {
  trackedEpisodeMediaPath,
  readTrackedEpisodeMediaResponse,
  readSafetyEvidenceJpeg,
  type TrackedEpisodeMediaResult,
} from './tracked-episode-media-response';
import {
  parseCreateReferenceRegionCommand,
  parseCreatePolicyReferenceRegionCommand,
  parseUpdateReferenceRegionPolygonCommand,
  type CreateReferenceRegionCommand,
  type CreatePolicyReferenceRegionCommand,
  type UpdateReferenceRegionPolygonCommand,
} from '@smartsite/contracts/camera-region-reference';
import type { ReferenceRegionMutationResponse } from '@smartsite/contracts/camera-region-geometry-confirmation';
import { parseReferenceRegionMutation } from './reference-region-mutation';
import type { CameraApplicationStatus } from '@smartsite/contracts/camera-application-status';
import {
  MAX_CAMERA_APPLICATION_STATUS_RESPONSE_BYTES,
  parseScopedCameraApplicationStatus,
} from './camera-configuration-response';
import {
  parseSafetyEpisodeReadCommand,
  parseSafetyAlertInboxPage,
  parseSafetyFrameInboxPage,
  safetyInboxAlertStatuses,
  type SafetyAlertInboxPage,
  type SafetyFrameInboxOptions,
  type SafetyFrameInboxPage,
} from '@smartsite/contracts/safety-episodes';
import type {
  SafetyEpisode,
  SafetyEpisodePage,
  SafetyEpisodeListOptions,
  SafetyEpisodeInboxPage,
  SafetyEpisodeInboxOptions,
  SafetyEpisodeReadCommand,
  SafetyEpisodeReadResponse,
  SafetyEpisodeReviewCommand,
  SafetyEpisodeReviewResponse,
} from '@smartsite/contracts';
import type {
  CreateContractorRepresentativeCommand,
  RenameSiteProfileCommand,
  SiteProfileNameResponse,
} from '@smartsite/contracts/management';
import type {
  GrantTeamZoneCommand,
  TeamZoneSetupResponse,
  ManagerOverviewResponse,
  ManagerContractorDetailResponse,
  GlobalContractorSummary,
  ContractorParticipationListResponse,
  ScheduleAssignmentInput,
  ScheduleAssignmentPreview,
  ScheduleAssignmentBatchResponse,
  CreateScheduleAssignmentCommand,
  ChangeScheduleAssignmentCommand,
  ScheduleAssignmentChangeResponse,
  ContractorDashboardScope,
  ContractorDashboardResponse,
  ContractorTeamResponse,
  ContractorTeamWorkerResponse,
  ContractorTeamQuery,
  ContractorTeamWorkersQuery,
  CreateContractorTeamCommand,
  UpdateContractorTeamCommand,
  ArchiveContractorTeamCommand,
  AssignContractorTeamCommand,
  AttendanceDaysResponse,
  AttendanceReportQuery,
  AttendanceWorkersQuery,
  AttendanceSummaryResponse,
  AttendanceWorkersResponse,
  AttendanceExportResponse,
  AttendanceTimeRequestsQuery,
  AttendanceTimeRequestsResponse,
  WorkerRequestsQuery,
  WorkerRequestsResponse,
  AttendanceDayDetailResponse,
  AttendanceTimesheetResponse,
  AttendanceDaysQuery,
  AttendanceOverviewQuery,
  IgnoreDuplicateAttendanceCommand,
  AttendanceTimeRequestCommand,
  ReviewAttendanceDayCommand,
  ConfirmAttendanceAbsenceCommand,
  ConfirmAttendanceZoneHoursCommand,
  ConfirmIncidentResponsibilityCommand,
  CorrectIncidentResponsibilityCommand,
  TransferCorrectiveActionCommand,
  SafetyContractorResponse,
  IncidentWorkerResponse,
  IncidentResponse,
  IncidentDetailResponse,
  SafetyAssigneeResponse,
  WorkflowMutationResponse,
  CreateIncidentCommand,
  VersionCommand,
  ReasonCommand,
  LinkIncidentAlertsCommand,
  AssignCorrectiveActionCommand,
  SubmitSafetyResultCommand,
  ReviewSubmissionCommand,
  ReopenIncidentCommand,
} from '@smartsite/contracts';

import {
  parseObservationIdentityContextResponse,
  parseObservationIdentityDecisionPage,
  parseObservationIdentityMutationResponse,
  parseObservationIdentityWorkerPage,
  type ObservationIdentityContextResponse,
  type ObservationIdentityDecisionCommand,
  type ObservationIdentityMutationResponse,
  type ObservationIdentityWorkerResponse,
} from '@smartsite/contracts/management';
import type {
  CreateVisitCommand,
  VisitResponse,
  VisitListResponse,
  QrPassResponse,
  VisitorPassResponse,
  QrFallbackResponse,
  IssueWorkerQrCommand,
  WorkerQrVerificationCommand,
  VisitorGateCommand,
  WorkerQrVerificationResponse,
  VisitorGateEventResponse,
  VisitorQrPreviewResponse,
  ConfirmPassageCommand,
  GateEventResponse,
  AccessSetupResponse,
  GrantContractorZoneCommand,
  GrantContractorZoneDatesCommand,
  GrantWorkerZoneCommand,
  ManualWorkerVerificationCommand,
  AccessAttemptResponse,
  AttendanceOverviewResponse,
  AttendanceSessionResponse,
  RecordAttendanceCommand,
  RequestAttendanceCorrectionCommand,
  ReviewAttendanceCorrectionCommand,
  ReviewAttendanceTimeCommand,
  AccountResponse,
  ContractorWorkerAccountOptionsResponse,
  AuthClientType,
  CameraResponse,
  LoginResponse,
  Page,
  ProvisionableRoleAssignment,
  RegionMutationResponse,
  RegionResponse,
  SafetyAlertDetailResponse,
  SafetyAlertResponse,
  SafetyAlertReviewMutationResponse,
  SafetyAlertReviewTargetStatus,
  SafetyAlertStatus,
  SafetyAlertType,
  SiteResponse,
  ZoneResponse,
  WorkerResponse,
  UpdateContractorWorkerCommand,
  ContractorResponse,
  ContractorParticipationResponse,
  ContractorRepresentativeGrantResponse,
  WorkerSiteZoneAssignmentResponse,
  FaceEnrollmentSessionResponse,
  SafetyFacePurpose,
  FaceEnrollmentQualityResponse,
  FaceProfileResponse,
  WorkerFaceStatusResponse,
  ZoneAccessEffect,
  ZoneAccessGrantResponse,
  ZoneEntryDecisionResponse,
  ZoneEntryDecisionStatus,
  ContractorRepresentativeAssignmentResponse,
  ShiftResponse,
  ContractorShiftAssignmentResponse,
  ScheduleVersionResponse,
  WorkerScheduleResponse,
  EligibleShiftListResponse,
  SwapCandidateListResponse,
  ShiftChangeRequestResponse,
  ShiftSwapRequestResponse,
  AbsenceRequestResponse,
  SchedulingRequestStatus,
  ShiftRequestListOptions,
  ShiftRequestListResponse,
  UserNotificationListResponse,
  NotificationReadResponse,
  NotificationDeleteReadResponse,
  NotificationDeleteResponse,
  FaceGateVerificationResponse,
  GateFacePresenceResponse,
  GateAccessLogsQuery,
  GateAccessLogsResponse,
  EnrollmentCaptureTarget,
} from '@smartsite/contracts';
export type { SchedulingRequestStatus };

/** Native URI metadata, with a byte reader for Expo's multipart fetch encoder. */
export type NativeUploadFile = {
  uri: string;
  name: string;
  type: string;
  bytes?: () => Promise<Uint8Array>;
};
export type UploadFile = File | NativeUploadFile;
function appendFile(form: FormData, field: string, file: Blob | NativeUploadFile, name?: string) {
  if ('uri' in file) form.append(field, file as unknown as Blob);
  else if (name) form.append(field, file, name);
  else form.append(field, file);
}

import { ApiError, parseBackendErrorEnvelope, type RequestOptions } from './errors';
import {
  parseCameraPpePolicy,
  parseRegionPpePolicy,
  type RegionPpePolicy,
} from '@smartsite/contracts/camera-ppe-policy';
import {
  parseInitializeCameraPpePolicyCommand,
  parseCameraPpePolicyChangeCommand,
  parseRegionPpePolicyChangeCommand,
  type InitializeCameraPpePolicyCommand,
  type CameraPpePolicyChangeCommand,
  type RegionPpePolicyChangeCommand,
} from '@smartsite/contracts/camera-ppe-policy-command';

import {
  parseInitializeCameraPpePolicyCommandV21,
  parseCameraPpePolicyChangeCommandV21,
  parseRegionPpePolicyChangeCommandV21,
  type InitializeCameraPpePolicyCommandV21,
  type CameraPpePolicyChangeCommandV21,
  type RegionPpePolicyChangeCommandV21,
} from '@smartsite/contracts/camera-ppe-policy-command-v21';
import {
  parseCameraPpePolicyV21,
  parseRegionPpePolicyV21,
  type RegionPpePolicyV21,
} from '@smartsite/contracts/camera-ppe-policy-v21';
export interface SavedPpePolicyV21 extends Omit<SavedPpePolicy, 'policy'> {
  policy: RegionPpePolicyV21 | null;
}
export interface SavedPpePolicy {
  cameraId: string;
  regionId: string | null;
  configurationVersion: number;
  savedRevision: number | null;
  policy: RegionPpePolicy | null;
}

export interface PpePolicySaveReceipt {
  commandId: string;
  cameraId: string;
  configurationVersion: number;
  viewRevision: number;
  bundleSha256: string;
  replayed: boolean;
}

export type PageOptions = { offset?: number; limit?: number };
export type WorkerScheduleListOptions = PageOptions & {
  contractorId?: string;
  fromDate?: string;
  toDate?: string;
  workerId?: string;
  teamId?: string;
  shiftId?: string;
  status?: 'ALL' | 'ACTIVE' | 'INACTIVE';
  searchName?: string;
};
export type SafetyAlertListOptions = PageOptions & {
  zoneId?: string;
  cameraExternalId?: string;
  capturedFrom?: string;
  capturedUntil?: string;
  contextTeamId?: string;
  attentionOnly?: boolean;
  status?: SafetyAlertStatus;
  type?: SafetyAlertType;
};
export type ZoneEntryDecisionListOptions = PageOptions & {
  zoneId?: string;
  status?: ZoneEntryDecisionStatus;
};
type CameraMutation = { expectedConfigurationVersion: number };
const pathId = (id: string) => encodeURIComponent(id);
const MAX_TIMEOUT_MS = 2_147_483_647;
// Node clamps NaN, Infinity, negatives, and delays above 2^31-1 to 1ms.
const validTimeout = (timeoutMs: number) =>
  Number.isSafeInteger(timeoutMs) && timeoutMs >= 1 && timeoutMs <= MAX_TIMEOUT_MS;

export interface ManagementSession {
  getAccessToken(presentedToken: string): string;
  refreshAccessToken(failedToken: string): Promise<string>;
  onUnauthorized(failedToken: string): void;
  signal: AbortSignal;
}

function retryAfter(response: Response): number | undefined {
  const value = response.headers.get('Retry-After');
  if (!value) return undefined;
  const seconds = /^\d+$/.test(value)
    ? Number(value)
    : Math.ceil((Date.parse(value) - Date.now()) / 1000);
  return Number.isSafeInteger(seconds) && seconds > 0 && seconds <= 86400 ? seconds : undefined;
}

const DEFAULT_PREVIEW_CAMERA_CATALOG_TIMEOUT_MS = 8_000;

export class SmartSiteManagementClient {
  mobilePushSettings(token: string) {
    return this.request<import('@smartsite/contracts').MobilePushSettingsResponse>(
      'GET',
      '/me/push-devices',
      token,
    );
  }
  registerMobilePush(
    token: string,
    id: string,
    input: import('@smartsite/contracts').RegisterMobilePushCommand,
  ) {
    return this.request<{ id: string }>('PUT', `/me/push-devices/${pathId(id)}`, token, input);
  }
  removeMobilePush(
    token: string,
    id: string,
    input: import('@smartsite/contracts').RemoveMobilePushCommand,
  ) {
    return this.request<{ id: string }>('DELETE', `/me/push-devices/${pathId(id)}`, token, input);
  }
  requestPasswordReset(input: import('@smartsite/contracts').RequestPasswordResetCommand) {
    return this.request<import('@smartsite/contracts').AccountEmailChallengeResponse>(
      'POST',
      '/auth/password-reset/request',
      undefined,
      input,
      undefined,
      { timeoutMs: 15000 },
    );
  }
  confirmPasswordReset(input: import('@smartsite/contracts').ConfirmPasswordResetCommand) {
    return this.request<import('@smartsite/contracts').AccountEmailChallengeResponse>(
      'POST',
      '/auth/password-reset/confirm',
      undefined,
      input,
      undefined,
      { timeoutMs: 15000 },
    );
  }
  setAccountEmail(token: string, input: import('@smartsite/contracts').SetAccountEmailCommand) {
    return this.request<import('@smartsite/contracts').AccountEmailChallengeResponse>(
      'PUT',
      '/auth/email',
      token,
      input,
    );
  }
  resendEmailVerification(token: string, language: 'vi' | 'en') {
    return this.request<import('@smartsite/contracts').AccountEmailChallengeResponse>(
      'POST',
      '/auth/email/verification',
      token,
      { language },
    );
  }
  verifyAccountEmail(
    token: string,
    input: import('@smartsite/contracts').VerifyAccountEmailCommand,
  ) {
    return this.request<import('@smartsite/contracts').AccountEmailChallengeResponse>(
      'POST',
      '/auth/email/verify',
      token,
      input,
    );
  }
  contractorTeamAttendance(
    token: string,
    siteId: string,
    contractorId: string,
    teamId: string,
    query: import('@smartsite/contracts').ContractorTeamAttendanceQuery,
  ) {
    return this.request<import('@smartsite/contracts').ContractorTeamAttendanceResponse>(
      'GET',
      this.listPath(
        `/sites/${pathId(siteId)}/contractors/${pathId(contractorId)}/teams/${pathId(teamId)}/attendance`,
        { ...query },
      ),
      token,
    );
  }
  updateTeamZone(
    token: string,
    siteId: string,
    contractorId: string,
    teamId: string,
    id: string,
    input: GrantTeamZoneCommand,
  ) {
    return this.request<{ id: string }>(
      'PATCH',
      `/sites/${pathId(siteId)}/contractors/${pathId(contractorId)}/teams/${pathId(teamId)}/zones/${pathId(id)}`,
      token,
      input,
    );
  }
  teamZoneSetup(token: string, siteId: string, contractorId: string, teamId: string) {
    return this.request<TeamZoneSetupResponse>(
      'GET',
      `/sites/${pathId(siteId)}/contractors/${pathId(contractorId)}/teams/${pathId(teamId)}/zones`,
      token,
    );
  }
  grantTeamZone(
    token: string,
    siteId: string,
    contractorId: string,
    teamId: string,
    input: GrantTeamZoneCommand,
  ) {
    return this.request<{ id: string }>(
      'POST',
      `/sites/${pathId(siteId)}/contractors/${pathId(contractorId)}/teams/${pathId(teamId)}/zones`,
      token,
      input,
    );
  }
  revokeTeamZone(token: string, siteId: string, contractorId: string, teamId: string, id: string) {
    return this.request<{ id: string }>(
      'POST',
      `/sites/${pathId(siteId)}/contractors/${pathId(contractorId)}/teams/${pathId(teamId)}/zones/${pathId(id)}/revoke`,
      token,
    );
  }
  managerOverview(token: string, siteId: string, options?: PageOptions) {
    return this.request<ManagerOverviewResponse>(
      'GET',
      this.listPath(`/sites/${pathId(siteId)}/management/overview`, options),
      token,
    );
  }
  listGlobalContractors(token: string, options?: PageOptions) {
    return this.request<Page<GlobalContractorSummary>>(
      'GET',
      this.listPath('/contractors', options),
      token,
    );
  }
  listContractorParticipations(token: string, contractorId: string, options?: PageOptions) {
    return this.request<ContractorParticipationListResponse>(
      'GET',
      this.listPath(`/contractors/${pathId(contractorId)}/participations`, options),
      token,
    );
  }

  managerContractorDetail(
    token: string,
    siteId: string,
    contractorId: string,
    query: { date: string; timezone: string },
  ) {
    return this.request<ManagerContractorDetailResponse>(
      'GET',
      this.listPath(
        `/sites/${pathId(siteId)}/management/contractors/${pathId(contractorId)}`,
        query,
      ),
      token,
    );
  }
  myContractorTeam(token: string, siteId: string) {
    return this.request<ContractorTeamWorkerResponse>(
      'GET',
      `/sites/${pathId(siteId)}/my-team`,
      token,
    );
  }
  scheduleTeamAttendance(token: string, siteId: string, scheduleId: string) {
    return this.request<ScheduleTeamAttendanceResponse>(
      'GET',
      `/sites/${pathId(siteId)}/worker-schedules/${pathId(scheduleId)}/zone-attendance`,
      token,
    );
  }
  submitTeamAttendance(
    token: string,
    siteId: string,
    scheduleId: string,
    input: SubmitTeamAttendanceCommand,
  ) {
    return this.request<ScheduleTeamAttendanceResponse>(
      'PUT',
      `/sites/${pathId(siteId)}/worker-schedules/${pathId(scheduleId)}/zone-attendance`,
      token,
      input,
    );
  }
  setContractorTeamLeader(
    token: string,
    siteId: string,
    contractorId: string,
    teamId: string,
    input: SetTeamLeaderCommand,
  ) {
    return this.request<ContractorTeamResponse>(
      'PUT',
      `/sites/${pathId(siteId)}/contractors/${pathId(contractorId)}/teams/${pathId(teamId)}/leader`,
      token,
      input,
    );
  }
  contractorDashboardScopes(token: string) {
    return this.request<{ items: ContractorDashboardScope[] }>(
      'GET',
      '/contractor-dashboard/scopes',
      token,
    );
  }
  contractorDashboard(token: string, siteId: string, contractorId: string) {
    return this.request<ContractorDashboardResponse>(
      'GET',
      `/sites/${pathId(siteId)}/contractors/${pathId(contractorId)}/dashboard`,
      token,
    );
  }
  listContractorTeams(
    token: string,
    siteId: string,
    contractorId: string,
    options: ContractorTeamQuery = {},
  ) {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(options))
      if (value !== undefined) query.set(key, String(value));
    return this.request<Page<ContractorTeamResponse>>(
      'GET',
      `/sites/${pathId(siteId)}/contractors/${pathId(contractorId)}/teams?${query}`,
      token,
    );
  }
  contractorTeamDetail(token: string, siteId: string, contractorId: string, teamId: string) {
    return this.request<ContractorTeamResponse>(
      'GET',
      `/sites/${pathId(siteId)}/contractors/${pathId(contractorId)}/teams/${pathId(teamId)}`,
      token,
    );
  }
  createContractorTeam(
    token: string,
    siteId: string,
    contractorId: string,
    input: CreateContractorTeamCommand,
  ) {
    return this.request<ContractorTeamResponse>(
      'POST',
      `/sites/${pathId(siteId)}/contractors/${pathId(contractorId)}/teams`,
      token,
      input,
    );
  }
  updateContractorTeam(
    token: string,
    siteId: string,
    contractorId: string,
    teamId: string,
    input: UpdateContractorTeamCommand,
  ) {
    return this.request<ContractorTeamResponse>(
      'PATCH',
      `/sites/${pathId(siteId)}/contractors/${pathId(contractorId)}/teams/${pathId(teamId)}`,
      token,
      input,
    );
  }
  archiveContractorTeam(
    token: string,
    siteId: string,
    contractorId: string,
    teamId: string,
    input: ArchiveContractorTeamCommand,
  ) {
    return this.request<ContractorTeamResponse>(
      'POST',
      `/sites/${pathId(siteId)}/contractors/${pathId(contractorId)}/teams/${pathId(teamId)}/archive`,
      token,
      input,
    );
  }
  listContractorTeamWorkers(
    token: string,
    siteId: string,
    contractorId: string,
    options: ContractorTeamWorkersQuery = {},
  ) {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(options))
      if (value !== undefined) query.set(key, String(value));
    return this.request<Page<ContractorTeamWorkerResponse>>(
      'GET',
      `/sites/${pathId(siteId)}/contractors/${pathId(contractorId)}/team-workers?${query}`,
      token,
    );
  }
  assignContractorTeam(
    token: string,
    siteId: string,
    contractorId: string,
    workerId: string,
    input: AssignContractorTeamCommand,
  ) {
    return this.request<ContractorTeamWorkerResponse>(
      'PUT',
      `/sites/${pathId(siteId)}/contractors/${pathId(contractorId)}/team-workers/${pathId(workerId)}/team`,
      token,
      input,
    );
  }
  attendanceTimeRequests(token: string, siteId: string, options: AttendanceTimeRequestsQuery) {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(options))
      if (value !== undefined) query.set(key, String(value));
    return this.request<AttendanceTimeRequestsResponse>(
      'GET',
      `/sites/${pathId(siteId)}/attendance-time-requests?${query}`,
      token,
    );
  }
  myWorkerRequests(token: string, siteId: string, options: WorkerRequestsQuery = {}) {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(options))
      if (value !== undefined) query.set(key, String(value));
    return this.request<WorkerRequestsResponse>(
      'GET',
      `/sites/${pathId(siteId)}/my-requests?${query}`,
      token,
    );
  }
  ignoreDuplicateAttendance(
    token: string,
    siteId: string,
    sessionId: string,
    input: IgnoreDuplicateAttendanceCommand,
  ) {
    return this.request<{ id: string }>(
      'POST',
      `/sites/${pathId(siteId)}/attendance-sessions/${pathId(sessionId)}/ignore-duplicate`,
      token,
      input,
    );
  }
  attendanceOverview(token: string, siteId: string, options: AttendanceOverviewQuery = {}) {
    return this.request<AttendanceOverviewResponse>(
      'GET',
      `/sites/${pathId(siteId)}/attendance${options.dayId ? `?dayId=${encodeURIComponent(options.dayId)}` : ''}`,
      token,
    );
  }
  attendanceDays(token: string, siteId: string, options: AttendanceDaysQuery = {}) {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(options))
      if (value !== undefined) query.set(key, String(value));
    return this.request<AttendanceDaysResponse>(
      'GET',
      `/sites/${pathId(siteId)}/attendance-days?${query}`,
      token,
    );
  }
  attendanceSummary(token: string, siteId: string, options: AttendanceReportQuery) {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(options))
      if (value !== undefined) query.set(key, String(value));
    return this.request<AttendanceSummaryResponse>(
      'GET',
      `/sites/${pathId(siteId)}/attendance-summary?${query}`,
      token,
    );
  }
  attendanceExport(
    token: string,
    siteId: string,
    filters: AttendanceReportQuery,
    options?: RequestOptions,
  ): Promise<AttendanceExportResponse> {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(filters))
      if (value !== undefined) query.set(key, String(value));
    return this.request<AttendanceExportResponse>(
      'GET',
      `/sites/${pathId(siteId)}/attendance-export?${query}`,
      token,
      undefined,
      undefined,
      options,
    );
  }
  attendanceWorkers(token: string, siteId: string, options: AttendanceWorkersQuery) {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(options))
      if (value !== undefined) query.set(key, String(value));
    return this.request<AttendanceWorkersResponse>(
      'GET',
      `/sites/${pathId(siteId)}/attendance-workers?${query}`,
      token,
    );
  }
  requestAttendanceTime(token: string, siteId: string, input: AttendanceTimeRequestCommand) {
    return this.request<{ id: string }>(
      'POST',
      `/sites/${pathId(siteId)}/attendance-time-requests`,
      token,
      input,
    );
  }
  attendanceDayDetail(token: string, siteId: string, id: string) {
    return this.request<AttendanceDayDetailResponse>(
      'GET',
      `/sites/${pathId(siteId)}/attendance-days/${pathId(id)}`,
      token,
    );
  }
  attendanceTimesheets(token: string, siteId: string, options: AttendanceDaysQuery = {}) {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(options))
      if (value !== undefined) query.set(key, String(value));
    return this.request<AttendanceTimesheetResponse>(
      'GET',
      `/sites/${pathId(siteId)}/attendance-timesheets?${query}`,
      token,
    );
  }
  reviewAttendanceTime(
    token: string,
    siteId: string,
    id: string,
    kind: 'OVERTIME' | 'LEAVE',
    input: ReviewAttendanceTimeCommand,
  ) {
    return this.request<{ id: string }>(
      'POST',
      `/sites/${pathId(siteId)}/attendance-time-requests/${kind}/${pathId(id)}/review`,
      token,
      input,
    );
  }
  confirmAttendanceDay(
    token: string,
    siteId: string,
    id: string,
    input: ReviewAttendanceDayCommand,
  ) {
    return this.request<{ id: string }>(
      'POST',
      `/sites/${pathId(siteId)}/attendance-days/${pathId(id)}/confirm`,
      token,
      input,
    );
  }
  confirmAttendanceZoneHours(
    token: string,
    siteId: string,
    id: string,
    input: ConfirmAttendanceZoneHoursCommand,
  ) {
    return this.request<{ id: string }>(
      'POST',
      `/sites/${pathId(siteId)}/attendance-days/${pathId(id)}/confirm-zone-hours`,
      token,
      input,
    );
  }
  confirmAttendanceAbsence(
    token: string,
    siteId: string,
    dayId: string,
    input: ConfirmAttendanceAbsenceCommand,
  ) {
    return this.request<{ id: string }>(
      'POST',
      `/sites/${pathId(siteId)}/attendance-days/${pathId(dayId)}/confirm-absence`,
      token,
      input,
    );
  }
  recordAttendance(token: string, siteId: string, eventId: string, input: RecordAttendanceCommand) {
    return this.request<AttendanceSessionResponse>(
      'POST',
      `/sites/${pathId(siteId)}/gate-events/${pathId(eventId)}/attendance`,
      token,
      input,
    );
  }
  requestMissingAttendance(
    token: string,
    siteId: string,
    scheduleId: string,
    input: RequestAttendanceCorrectionCommand,
  ): Promise<{ id: string }> {
    return this.request<{ id: string }>(
      'POST',
      `/sites/${pathId(siteId)}/worker-schedules/${pathId(scheduleId)}/missing-attendance`,
      token,
      input,
    );
  }
  requestAttendanceCorrection(
    token: string,
    siteId: string,
    sessionId: string,
    input: RequestAttendanceCorrectionCommand,
  ) {
    return this.request<{ id: string }>(
      'POST',
      `/sites/${pathId(siteId)}/attendance-sessions/${pathId(sessionId)}/corrections`,
      token,
      input,
    );
  }
  reviewAttendanceCorrection(
    token: string,
    siteId: string,
    correctionId: string,
    input: ReviewAttendanceCorrectionCommand,
  ) {
    return this.request<{ id: string }>(
      'POST',
      `/sites/${pathId(siteId)}/attendance-corrections/${pathId(correctionId)}/review`,
      token,
      input,
    );
  }
  manuallyVerifyWorker(
    token: string,
    siteId: string,
    gateId: string,
    input: ManualWorkerVerificationCommand,
  ) {
    return this.request<AccessAttemptResponse>(
      'POST',
      `/sites/${pathId(siteId)}/gates/${encodeURIComponent(gateId)}/manual-verifications`,
      token,
      input,
    );
  }
  accessSetup(token: string, siteId: string) {
    return this.request<AccessSetupResponse>('GET', `/sites/${pathId(siteId)}/access-setup`, token);
  }
  grantContractorZone(token: string, siteId: string, input: GrantContractorZoneCommand) {
    return this.request<{ id: string }>(
      'POST',
      `/sites/${pathId(siteId)}/access-setup/contractor-zone-permissions`,
      token,
      input,
    );
  }
  grantContractorZoneDates(token: string, siteId: string, input: GrantContractorZoneDatesCommand) {
    return this.request<{ id: string }>(
      'POST',
      `/sites/${pathId(siteId)}/access-setup/contractor-zone-permissions/dates`,
      token,
      input,
    );
  }
  grantWorkerZone(token: string, siteId: string, input: GrantWorkerZoneCommand) {
    return this.request<{ id: string }>(
      'POST',
      `/sites/${pathId(siteId)}/access-setup/worker-zone-permissions`,
      token,
      input,
    );
  }
  revokeZonePermission(token: string, siteId: string, id: string, kind: 'worker' | 'contractor') {
    return this.request<{ id: string }>(
      'POST',
      `/sites/${pathId(siteId)}/access-setup/${kind}-zone-permissions/${pathId(id)}/revoke`,
      token,
    );
  }
  nonWorkPassages(token: string, siteId: string, query: AttendanceWorkersQuery) {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query))
      if (value !== undefined) params.set(key, String(value));
    return this.request<NonWorkPassagesResponse>(
      'GET',
      `/sites/${pathId(siteId)}/non-work-passages?${params}`,
      token,
    );
  }
  confirmGatePassage(
    token: string,
    siteId: string,
    attemptId: string,
    input: ConfirmPassageCommand,
  ) {
    return this.request<GateEventResponse>(
      'POST',
      `/sites/${pathId(siteId)}/access-attempts/${pathId(attemptId)}/confirm`,
      token,
      input,
    );
  }
  constructor(
    private readonly baseUrl: string,
    private readonly session?: ManagementSession,
  ) {}
  listVisitorSites() {
    return this.request<{ items: Array<{ id: string; name: string; code: string }> }>(
      'GET',
      '/visitor-registration/sites',
    );
  }
  listVisitorManagers(siteId: string) {
    return this.request<{ items: Array<{ id: string; displayName: string }> }>(
      'GET',
      `/visitor-registration/sites/${pathId(siteId)}/managers`,
    );
  }
  registerVisit(siteId: string, input: CreateVisitCommand) {
    return this.request<VisitResponse>(
      'POST',
      `/visitor-registration/sites/${pathId(siteId)}/visits`,
      undefined,
      input,
    );
  }
  getVisitorPass(visitId: string, accessKey: string) {
    return this.request<VisitorPassResponse>('POST', '/visitor-registration/pass', undefined, {
      visitId,
      accessKey,
    });
  }
  listVisits(token: string, siteId: string) {
    return this.request<VisitListResponse>('GET', `/sites/${pathId(siteId)}/visits`, token);
  }
  retryVisitorEmail(token: string, siteId: string, visitId: string) {
    return this.request<VisitResponse>(
      'POST',
      `/sites/${pathId(siteId)}/visits/${pathId(visitId)}/email`,
      token,
      {},
    );
  }
  decideVisit(
    token: string,
    siteId: string,
    visitId: string,
    status: 'APPROVED' | 'REJECTED' | 'CANCELLED',
    review?: { expectedVersion?: number; reviewNote?: string },
  ) {
    return this.request<VisitResponse>(
      'POST',
      `/sites/${pathId(siteId)}/visits/${pathId(visitId)}/decision`,
      token,
      { status, ...review },
    );
  }
  issueWorkerQr(
    token: string,
    siteId: string,
    input: IssueWorkerQrCommand | string,
    options?: RequestOptions,
  ) {
    return this.request<QrPassResponse>(
      'POST',
      `/sites/${pathId(siteId)}/worker-qr`,
      token,
      typeof input === 'string' ? { fallbackSessionId: input } : input,
      undefined,
      options,
    );
  }
  openCameraQrFallback(
    token: string,
    siteId: string,
    gateId: string,
    direction: 'IN' | 'OUT',
    reason: GateQrSessionReason = 'CAMERA_UNAVAILABLE',
  ) {
    return this.request<QrFallbackResponse>(
      'POST',
      `/sites/${pathId(siteId)}/gates/${pathId(gateId)}/qr-fallback`,
      token,
      { direction, reason },
    );
  }
  verifyWorkerQr(
    token: string,
    siteId: string,
    gateId: string,
    input: WorkerQrVerificationCommand,
  ) {
    return this.request<WorkerQrVerificationResponse>(
      'POST',
      `/sites/${pathId(siteId)}/gates/${pathId(gateId)}/qr-verifications`,
      token,
      input,
    );
  }
  verifyVisitorQr(token: string, siteId: string, gateId: string, input: VisitorGateCommand) {
    return this.request<VisitorGateEventResponse>(
      'POST',
      `/sites/${pathId(siteId)}/gates/${pathId(gateId)}/visitor-gate-events`,
      token,
      input,
    );
  }
  previewVisitorQr(token: string, siteId: string, gateId: string, qrToken: string) {
    return this.request<VisitorQrPreviewResponse>(
      'POST',
      `/sites/${pathId(siteId)}/gates/${pathId(gateId)}/visitor-qr-preview`,
      token,
      { token: qrToken },
    );
  }
  listVisitorEvents(token: string, siteId: string) {
    return this.request<{ items: VisitorGateEventResponse[] }>(
      'GET',
      `/sites/${pathId(siteId)}/visitor-gate-events`,
      token,
    );
  }

  listShiftRequests(token: string, siteId: string, options: ShiftRequestListOptions) {
    const query = new URLSearchParams({ view: options.view });
    if (options.requestType) query.set('requestType', options.requestType);
    if (options.search) query.set('search', options.search);
    if (options.offset !== undefined) query.set('offset', String(options.offset));
    if (options.limit !== undefined) query.set('limit', String(options.limit));
    return this.request<ShiftRequestListResponse>(
      'GET',
      `/sites/${pathId(siteId)}/shift-requests?${query}`,
      token,
    );
  }

  listNotifications(
    token: string,
    options: PageOptions & { readStatus?: 'ALL' | 'UNREAD' } = {},
    requestOptions?: RequestOptions,
  ): Promise<UserNotificationListResponse> {
    const query = new URLSearchParams();
    if (options.offset !== undefined) query.set('offset', String(options.offset));
    if (options.limit !== undefined) query.set('limit', String(options.limit));
    if (options.readStatus) query.set('readStatus', options.readStatus);
    return this.request(
      'GET',
      `/me/notifications?${query}`,
      token,
      undefined,
      undefined,
      requestOptions,
    );
  }

  readNotification(token: string, id: string): Promise<NotificationReadResponse> {
    return this.request('PATCH', `/me/notifications/${pathId(id)}/read`, token);
  }

  readAllNotifications(token: string): Promise<{ updated: number }> {
    return this.request('PATCH', '/me/notifications/read-all', token);
  }

  deleteReadNotifications(token: string): Promise<NotificationDeleteReadResponse> {
    return this.request('DELETE', '/me/notifications/read', token);
  }

  deleteNotification(token: string, id: string): Promise<NotificationDeleteResponse> {
    return this.request('DELETE', `/me/notifications/${pathId(id)}`, token);
  }

  getShiftChangeRequest(
    token: string,
    siteId: string,
    id: string,
  ): Promise<ShiftChangeRequestResponse> {
    return this.request(
      'GET',
      `/sites/${pathId(siteId)}/shift-change-requests/${pathId(id)}`,
      token,
    );
  }

  getShiftSwapRequest(
    token: string,
    siteId: string,
    id: string,
  ): Promise<ShiftSwapRequestResponse> {
    return this.request('GET', `/sites/${pathId(siteId)}/shift-swap-requests/${pathId(id)}`, token);
  }

  private async runRequest<T>(
    options: (RequestOptions & { sessionSignal?: AbortSignal }) | undefined,
    operation: (signal: AbortSignal | undefined) => Promise<T>,
  ): Promise<T> {
    if (options?.timeoutMs !== undefined && !validTimeout(options.timeoutMs)) {
      throw new RangeError(
        'timeoutMs must be a finite positive integer no greater than 2147483647.',
      );
    }
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    const signals = [
      ...new Set(
        [options?.signal, options?.sessionSignal].filter(
          (signal): signal is AbortSignal => !!signal,
        ),
      ),
    ];
    for (const signal of signals) signal.addEventListener('abort', onAbort);
    const aborted = () => signals.some((signal) => signal.aborted);
    if (aborted()) controller.abort();
    let timedOut = false;
    const timeout =
      options?.timeoutMs === undefined
        ? undefined
        : setTimeout(() => {
            timedOut = true;
            controller.abort();
          }, options.timeoutMs);
    const signal =
      signals.length || options?.timeoutMs !== undefined ? controller.signal : undefined;
    try {
      if (aborted()) throw new ApiError('cancelled', 'Request cancelled.');
      return await operation(signal);
    } catch (error) {
      if (aborted()) throw new ApiError('cancelled', 'Request cancelled.');
      if (timedOut) throw new ApiError('timeout', 'Backend request timed out.');
      if (error instanceof ApiError) throw error;
      throw new ApiError('network', 'Could not connect to the backend.');
    } finally {
      if (timeout) clearTimeout(timeout);
      for (const signal of signals) signal.removeEventListener('abort', onAbort);
    }
  }

  private async readBody<T>(read: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (!signal) return read();
    if (signal.aborted) throw new ApiError('cancelled', 'Request cancelled.');
    let onAbort: (() => void) | undefined;
    const remove = () => {
      if (!onAbort) return;
      signal.removeEventListener('abort', onAbort);
      onAbort = undefined;
    };
    try {
      return await new Promise<T>((resolve, reject) => {
        onAbort = () => reject(new ApiError('cancelled', 'Request cancelled.'));
        signal.addEventListener('abort', onAbort);
        read().then(resolve, reject);
      });
    } finally {
      remove();
    }
  }

  private requestOptions(
    token: string | undefined,
    options?: RequestOptions,
  ): (RequestOptions & { sessionSignal?: AbortSignal }) | undefined {
    if (!token || !this.session) return options;
    return {
      ...options,
      sessionSignal: this.session.signal,
    };
  }

  private async fetchAuthenticated(
    path: string,
    token: string | undefined,
    init: RequestInit,
    signal?: AbortSignal,
    bounded = false,
  ): Promise<Response> {
    const session = token ? this.session : undefined;
    let current = session && token ? session.getAccessToken(token) : token;
    const send = (accessToken: string | undefined) =>
      this.readBody(() => {
        const pending = fetch(`${this.baseUrl.replace(/\/+$/, '')}/api/v1${path}`, {
          ...init,
          headers: {
            ...init.headers,
            ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
          },
          ...(signal ? { signal } : {}),
        });
        if (bounded)
          void pending.then(
            (response) => discardAbortedResponse(response, signal),
            () => undefined,
          );
        return pending;
      }, signal);
    const checkPasswordSession = async (response: Response): Promise<boolean> => {
      if (path !== '/auth/change-password' || response.status !== 401) return false;
      const check = await this.readBody(
        () =>
          fetch(`${this.baseUrl.replace(/\/+$/, '')}/api/v1/auth/me`, {
            headers: { Accept: 'application/json', Authorization: `Bearer ${current}` },
            ...(signal ? { signal } : {}),
          }),
        signal,
      );
      if (check.ok) return true;
      if (check.status !== 401)
        throw new ApiError(
          'http',
          'Could not verify the current session.',
          check.status,
          undefined,
          retryAfter(check),
        );
      return false;
    };
    let response = await send(current);
    if (session && token) session.getAccessToken(token);
    if (response.status !== 401 || !session || !current || (await checkPasswordSession(response)))
      return response;
    if (bounded) discardResponseBody(response);
    try {
      current = await this.readBody(() => session.refreshAccessToken(current!), signal);
    } catch (error) {
      if (error instanceof ApiError && (error.status === 401 || error.status === 403))
        session.onUnauthorized(current);
      throw error;
    }
    response = await send(current);
    session.getAccessToken(token!);
    if (response.status === 401 && !(await checkPasswordSession(response)))
      session.onUnauthorized(current);
    return response;
  }

  private async responseError(
    response: Response,
    signal?: AbortSignal,
    maxResponseBytes?: number,
  ): Promise<never> {
    const retry = retryAfter(response);
    const safeRetry =
      maxResponseBytes !== undefined && retry !== undefined ? Math.min(retry, 60) : retry;
    let payload: unknown;
    try {
      payload =
        maxResponseBytes === undefined
          ? await this.readBody(() => response.json(), signal)
          : await readBoundedResponseJson(
              response,
              maxResponseBytes,
              (read, currentSignal) => this.readBody(read, currentSignal),
              signal,
            );
    } catch (error) {
      if (signal?.aborted) throw error;
      if (maxResponseBytes !== undefined)
        throw new ApiError(
          'http',
          `Backend returned HTTP ${response.status}.`,
          response.status,
          undefined,
          safeRetry,
        );
      throw new ApiError(
        'invalid-response',
        'Backend returned invalid JSON.',
        response.status,
        undefined,
        retryAfter(response),
      );
    }
    const error = parseBackendErrorEnvelope(payload, response.status);
    throw new ApiError(
      'http',
      error?.message ?? `Backend returned HTTP ${response.status}.`,
      response.status,
      error,
      safeRetry,
    );
  }

  private async request<T>(
    method: string,
    path: string,
    token?: string,
    body?: unknown,
    credentials?: RequestCredentials,
    options?: RequestOptions,
    transport?: { cache?: 'no-store'; redirect?: 'error'; accept?: string },
    maxResponseBytes?: number,
  ): Promise<T> {
    const sessionScopes = maxResponseBytes !== undefined ? captureSessionScopes(token) : [];
    const requestOptions = this.requestOptions(
      token,
      options ?? (this.session && path.startsWith('/auth/') ? { timeoutMs: 15_000 } : undefined),
    );
    const { accept, ...fetchTransport } = transport ?? {};
    return this.runRequest(requestOptions, async (signal) => {
      const response = await this.fetchAuthenticated(
        path,
        token,
        {
          method,
          headers: {
            Accept: accept ?? 'application/json',
            ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          ...(credentials ? { credentials } : {}),
          ...fetchTransport,
        },
        signal,
        maxResponseBytes !== undefined,
      );
      if (!response.ok) {
        if (
          !this.session &&
          token &&
          path !== '/auth/change-password' &&
          response.status === 401 &&
          typeof window !== 'undefined'
        ) {
          if (maxResponseBytes === undefined)
            window.dispatchEvent(new CustomEvent('smartsite:session-expired'));
          else if (sessionScopes.length) dispatchSessionExpired(sessionScopes);
        }
        return this.responseError(response, signal, maxResponseBytes);
      }
      if (response.status === 204) return undefined as T;
      try {
        return (
          maxResponseBytes === undefined
            ? await this.readBody(() => response.json(), signal)
            : await readBoundedResponseJson(
                response,
                maxResponseBytes,
                (read, currentSignal) => this.readBody(read, currentSignal),
                signal,
              )
        ) as T;
      } catch (error) {
        if (signal?.aborted) throw error;
        throw new ApiError('invalid-response', 'Backend returned invalid JSON.', response.status);
      }
    });
  }

  private async requestFormData<T>(
    method: string,
    path: string,
    token: string,
    body: FormData,
    options?: RequestOptions,
  ): Promise<T> {
    return this.runRequest(this.requestOptions(token, options), async (signal) => {
      const response = await this.fetchAuthenticated(
        path,
        token,
        { method, headers: { Accept: 'application/json' }, body },
        signal,
      );
      if (!response.ok) {
        if (!this.session && response.status === 401 && typeof window !== 'undefined')
          window.dispatchEvent(new CustomEvent('smartsite:session-expired'));
        return this.responseError(response, signal);
      }
      if (response.status === 204) return undefined as T;
      try {
        return (await this.readBody(() => response.json(), signal)) as T;
      } catch (error) {
        if (signal?.aborted) throw error;
        throw new ApiError('invalid-response', 'Backend returned invalid JSON.', response.status);
      }
    });
  }

  private async requestBlob(
    path: string,
    token: string,
    options?: RequestOptions,
    mediaTypes: readonly string[] = ['image/jpeg'],
  ): Promise<Blob> {
    return this.runRequest(this.requestOptions(token, options), async (signal) => {
      const response = await this.fetchAuthenticated(
        path,
        token,
        { headers: { Accept: mediaTypes.join(', ') } },
        signal,
      );
      if (!response.ok) return this.responseError(response, signal);
      const contentType = response.headers.get('content-type')?.split(';', 1)[0]?.trim();
      if (!contentType || !mediaTypes.includes(contentType))
        throw new ApiError(
          'invalid-response',
          'Backend returned an invalid evidence type.',
          response.status,
        );
      return this.readBody(() => response.blob(), signal);
    });
  }

  private listPath(path: string, options: Record<string, string | number | undefined> = {}) {
    const query = new URLSearchParams();
    Object.entries(options).forEach(([key, value]) => {
      if (value !== undefined) query.set(key, String(value));
    });
    return `${path}${query.size ? `?${query}` : ''}`;
  }

  private workflowListPath(
    path: string,
    filters: PageOptions & { status?: string; assignedTo?: string } = {},
  ) {
    const query = new URLSearchParams();
    for (const [name, value] of Object.entries(filters))
      if (value !== undefined) query.set(name, String(value));
    return path + (query.size ? '?' + query : '');
  }
  listSafetyAssignees(
    token: string,
    siteId: string,
    role: 'SAFETY_OFFICER' | 'CONTRACTOR_REPRESENTATIVE',
    page: PageOptions & { contractorId?: string } = {},
    options?: RequestOptions,
  ) {
    return this.request<Page<SafetyAssigneeResponse>>(
      'GET',
      this.workflowListPath(`/sites/${pathId(siteId)}/safety-assignees`, {
        ...page,
        role,
      } as PageOptions),
      token,
      undefined,
      undefined,
      options,
    );
  }
  listSafetyContractors(
    token: string,
    siteId: string,
    page: PageOptions = {},
    options?: RequestOptions,
  ) {
    return this.request<Page<SafetyContractorResponse>>(
      'GET',
      this.workflowListPath(`/sites/${pathId(siteId)}/safety-contractors`, page),
      token,
      undefined,
      undefined,
      options,
    );
  }
  listIncidentWorkers(
    token: string,
    siteId: string,
    contractorId: string,
    page: PageOptions = {},
    options?: RequestOptions,
  ) {
    return this.request<Page<IncidentWorkerResponse>>(
      'GET',
      this.workflowListPath(
        `/sites/${pathId(siteId)}/safety-contractors/${pathId(contractorId)}/workers`,
        page,
      ),
      token,
      undefined,
      undefined,
      options,
    );
  }
  listSafetyOverviewContractors(
    token: string,
    siteId: string,
    query: import('@smartsite/contracts').SafetyOverviewQuery,
    options?: RequestOptions,
  ) {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query))
      if (value !== undefined) params.set(key, String(value));
    return this.request<Page<import('@smartsite/contracts').SafetyContractorResponse>>(
      'GET',
      `/sites/${pathId(siteId)}/safety-overview/contractors?${params}`,
      token,
      undefined,
      undefined,
      options,
    );
  }
  getSafetyOverview(
    token: string,
    siteId: string,
    query: import('@smartsite/contracts').SafetyOverviewQuery,
    options?: RequestOptions,
  ) {
    return this.request<import('@smartsite/contracts').SafetyOverviewResponse>(
      'GET',
      this.safetyOverviewPath(siteId, query),
      token,
      undefined,
      undefined,
      options,
    );
  }
  getSafetyTeamOptions(
    token: string,
    siteId: string,
    query: import('@smartsite/contracts').SafetyOverviewQuery,
    options?: RequestOptions,
  ) {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query))
      if (value !== undefined) params.set(key, String(value));
    return this.request<Page<import('@smartsite/contracts').SafetyTeamOption>>(
      'GET',
      `/sites/${pathId(siteId)}/safety-overview/team-options?${params}`,
      token,
      undefined,
      undefined,
      options,
    );
  }
  getSafetyWeek(
    token: string,
    siteId: string,
    query: import('@smartsite/contracts').SafetyOverviewQuery,
    options?: RequestOptions,
  ) {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query))
      if (value !== undefined) params.set(key, String(value));
    return this.request<import('@smartsite/contracts').SafetyWeekResponse>(
      'GET',
      `/sites/${pathId(siteId)}/safety-overview/week?${params}`,
      token,
      undefined,
      undefined,
      options,
    );
  }
  listSafetyZoneTeams(
    token: string,
    siteId: string,
    zoneId: string,
    query: import('@smartsite/contracts').SafetyOverviewQuery,
    options?: RequestOptions,
  ) {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query))
      if (value !== undefined) params.set(key, String(value));
    return this.request<Page<import('@smartsite/contracts').SafetyOverviewTeam>>(
      'GET',
      `/sites/${pathId(siteId)}/safety-overview/zones/${pathId(zoneId)}/teams?${params}`,
      token,
      undefined,
      undefined,
      options,
    );
  }
  getSafetyTeam(
    token: string,
    siteId: string,
    id: string,
    query: import('@smartsite/contracts').SafetyOverviewQuery,
    options?: RequestOptions,
  ) {
    return this.request<import('@smartsite/contracts').SafetyTeamDetailResponse>(
      'GET',
      this.safetyOverviewPath(siteId, query, id),
      token,
      undefined,
      undefined,
      options,
    );
  }
  getAlertWorkContext(token: string, siteId: string, id: string, options?: RequestOptions) {
    return this.request<import('@smartsite/contracts').SafetyAlertWorkContextResponse>(
      'GET',
      `/sites/${pathId(siteId)}/safety-alerts/${pathId(id)}/work-context`,
      token,
      undefined,
      undefined,
      options,
    );
  }
  private safetyOverviewPath(
    siteId: string,
    query: import('@smartsite/contracts').SafetyOverviewQuery,
    id?: string,
  ) {
    const params = new URLSearchParams();
    for (const [k, v] of Object.entries(query))
      if (v !== undefined && v !== '') params.set(k, String(v));
    return `/sites/${pathId(siteId)}/safety-overview${id ? `/teams/${pathId(id)}` : ''}?${params}`;
  }
  listSafetyChecklists(
    token: string,
    siteId: string,
    filters: import('@smartsite/contracts').ChecklistListQuery = {},
    options?: RequestOptions,
  ) {
    return this.request<Page<import('@smartsite/contracts').ChecklistResponse>>(
      'GET',
      this.workflowListPath(`/sites/${pathId(siteId)}/safety-checklists`, filters),
      token,
      undefined,
      undefined,
      options,
    );
  }
  getSafetyChecklist(token: string, siteId: string, id: string, options?: RequestOptions) {
    return this.request<import('@smartsite/contracts').ChecklistDetailResponse>(
      'GET',
      `/sites/${pathId(siteId)}/safety-checklists/${pathId(id)}`,
      token,
      undefined,
      undefined,
      options,
    );
  }
  createSafetyChecklist(
    token: string,
    siteId: string,
    input: import('@smartsite/contracts').CreateChecklistCommand,
    options?: RequestOptions,
  ) {
    return this.request<
      WorkflowMutationResponse<import('@smartsite/contracts').ChecklistDetailResponse>
    >('POST', `/sites/${pathId(siteId)}/safety-checklists`, token, input, undefined, options);
  }
  checklistCommand(
    token: string,
    siteId: string,
    id: string,
    operation: 'start' | 'cancel' | 'review',
    input: VersionCommand | ReasonCommand | import('@smartsite/contracts').ReviewChecklistCommand,
    options?: RequestOptions,
  ) {
    return this.request<
      WorkflowMutationResponse<import('@smartsite/contracts').ChecklistDetailResponse>
    >(
      'POST',
      `/sites/${pathId(siteId)}/safety-checklists/${pathId(id)}/${operation === 'review' ? 'reviews' : operation}`,
      token,
      input,
      undefined,
      options,
    );
  }
  submitSafetyChecklist(
    token: string,
    siteId: string,
    id: string,
    input: import('@smartsite/contracts').SubmitChecklistCommand,
    files: UploadFile[],
    options?: RequestOptions,
  ) {
    const form = new FormData();
    form.append('command', JSON.stringify(input));
    for (const file of files) appendFile(form, 'files', file);
    return this.requestFormData<
      WorkflowMutationResponse<import('@smartsite/contracts').ChecklistDetailResponse>
    >(
      'POST',
      `/sites/${pathId(siteId)}/safety-checklists/${pathId(id)}/submissions`,
      token,
      form,
      options,
    );
  }
  getChecklistEvidence(
    token: string,
    siteId: string,
    id: string,
    evidenceId: string,
    options?: RequestOptions,
  ) {
    return this.requestBlob(
      `/sites/${pathId(siteId)}/safety-checklists/${pathId(id)}/evidence/${pathId(evidenceId)}`,
      token,
      options,
      ['image/jpeg', 'image/png', 'application/pdf'],
    );
  }

  listIncidents(
    token: string,
    siteId: string,
    filters: PageOptions & { status?: string; assignedTo?: string } = {},
    options?: RequestOptions,
  ) {
    return this.request<Page<IncidentResponse>>(
      'GET',
      this.workflowListPath(`/sites/${pathId(siteId)}/incidents`, filters),
      token,
      undefined,
      undefined,
      options,
    );
  }
  getIncident(token: string, siteId: string, id: string, options?: RequestOptions) {
    return this.request<IncidentDetailResponse>(
      'GET',
      `/sites/${pathId(siteId)}/incidents/${pathId(id)}`,
      token,
      undefined,
      undefined,
      options,
    );
  }
  safetyServerTime(token: string, siteId: string, options?: RequestOptions) {
    return this.request<{ now: string }>(
      'GET',
      `/sites/${pathId(siteId)}/safety-server-time`,
      token,
      undefined,
      undefined,
      options,
    );
  }
  createIncident(
    token: string,
    siteId: string,
    input: CreateIncidentCommand,
    options?: RequestOptions,
    file?: UploadFile,
  ) {
    if (file) {
      const form = new FormData();
      form.append('command', JSON.stringify(input));
      appendFile(form, 'file', file);
      return this.requestFormData<WorkflowMutationResponse<IncidentDetailResponse>>(
        'POST',
        `/sites/${pathId(siteId)}/incidents`,
        token,
        form,
        options,
      );
    }
    return this.request<WorkflowMutationResponse<IncidentDetailResponse>>(
      'POST',
      `/sites/${pathId(siteId)}/incidents`,
      token,
      input,
      undefined,
      options,
    );
  }
  incidentCommand(
    token: string,
    siteId: string,
    id: string,
    operation:
      | 'responsibility'
      | 'correct-responsibility'
      | 'transfer'
      | 'link'
      | 'assign'
      | 'start'
      | 'submit'
      | 'review'
      | 'close'
      | 'reopen',
    input:
      | ConfirmIncidentResponsibilityCommand
      | CorrectIncidentResponsibilityCommand
      | TransferCorrectiveActionCommand
      | VersionCommand
      | ReasonCommand
      | LinkIncidentAlertsCommand
      | AssignCorrectiveActionCommand
      | SubmitSafetyResultCommand
      | ReviewSubmissionCommand
      | ReopenIncidentCommand,
    actionId?: string,
    file?: UploadFile,
    options?: RequestOptions,
  ) {
    const segment = {
      responsibility: 'responsibility',
      'correct-responsibility': 'correct-responsibility',
      transfer: 'transfer',
      link: 'alerts',
      assign: 'actions',
      start: 'start',
      submit: 'submissions',
      review: 'reviews',
      close: 'close',
      reopen: 'reopen',
    }[operation];
    const path = `/sites/${pathId(siteId)}/incidents/${pathId(id)}${actionId ? `/actions/${pathId(actionId)}` : ''}/${segment}`;
    if (operation === 'submit')
      return this.requestFormData<WorkflowMutationResponse<IncidentDetailResponse>>(
        'POST',
        path,
        token,
        this.resultForm(input, file),
        options,
      );
    return this.request<WorkflowMutationResponse<IncidentDetailResponse>>(
      'POST',
      path,
      token,
      input,
      undefined,
      options,
    );
  }
  private resultForm(input: VersionCommand, file?: UploadFile) {
    const form = new FormData();
    for (const [name, value] of Object.entries(input)) form.append(name, String(value));
    if (file) appendFile(form, 'file', file);
    return form;
  }
  getWorkflowEvidence(
    token: string,
    siteId: string,
    type: 'incidents',
    id: string,
    evidenceId: string,
    options?: RequestOptions,
  ) {
    return this.requestBlob(
      `/sites/${pathId(siteId)}/${type}/${pathId(id)}/evidence/${pathId(evidenceId)}`,
      token,
      options,
    );
  }
  getIncidentAlert(
    token: string,
    siteId: string,
    id: string,
    alertId: string,
    options?: RequestOptions,
  ) {
    return this.request<SafetyAlertDetailResponse>(
      'GET',
      `/sites/${pathId(siteId)}/incidents/${pathId(id)}/alerts/${pathId(alertId)}`,
      token,
      undefined,
      undefined,
      options,
    );
  }
  getIncidentAlertEvidence(
    token: string,
    siteId: string,
    id: string,
    alertId: string,
    eventId: string,
    index: number,
    options?: RequestOptions,
  ) {
    return this.requestBlob(
      `/sites/${pathId(siteId)}/incidents/${pathId(id)}/alerts/${pathId(alertId)}/detections/${pathId(eventId)}/evidence/${index}`,
      token,
      options,
    );
  }

  login(
    username: string,
    password: string,
    clientType: AuthClientType = 'WEB',
    options?: RequestOptions,
  ) {
    return this.request<LoginResponse>(
      'POST',
      '/auth/login',
      undefined,
      { username, password, clientType },
      clientType === 'WEB' ? 'include' : undefined,
      options,
    );
  }
  refresh(clientType: AuthClientType, refreshToken?: string, options?: RequestOptions) {
    return this.request<LoginResponse>(
      'POST',
      '/auth/refresh',
      undefined,
      { clientType, ...(refreshToken ? { refreshToken } : {}) },
      clientType === 'WEB' ? 'include' : undefined,
      options,
    );
  }
  me(token: string) {
    return this.request<AccountResponse>('GET', '/auth/me', token);
  }
  changePassword(token: string, currentPassword: string, newPassword: string) {
    return this.request<void>(
      'POST',
      '/auth/change-password',
      token,
      {
        currentPassword,
        newPassword,
      },
      'include',
    );
  }
  logout(clientType: AuthClientType = 'WEB', refreshToken?: string, options?: RequestOptions) {
    return this.request<void>(
      'POST',
      '/auth/logout',
      undefined,
      { clientType, ...(refreshToken ? { refreshToken } : {}) },
      clientType === 'WEB' ? 'include' : undefined,
      options,
    );
  }

  createUser(
    token: string,
    input: {
      username: string;
      displayName: string;
      roleAssignments: ProvisionableRoleAssignment[];
      temporaryPassword: string;
    },
  ) {
    return this.request<AccountResponse>('POST', '/users', token, input);
  }
  replaceUserRoleAssignments(
    token: string,
    userId: string,
    roleAssignments: ProvisionableRoleAssignment[],
  ) {
    return this.request<AccountResponse>(
      'PUT',
      `/users/${pathId(userId)}/role-assignments`,
      token,
      { roleAssignments },
    );
  }
  revokeSiteManager(token: string, userId: string, siteId: string) {
    return this.request<void>(
      'DELETE',
      `/users/${pathId(userId)}/site-manager/${pathId(siteId)}`,
      token,
    );
  }
  createSiteRepresentative(
    token: string,
    siteId: string,
    contractorId: string,
    input: { username: string; displayName: string; temporaryPassword: string },
  ) {
    return this.request<AccountResponse>(
      'POST',
      `/sites/${pathId(siteId)}/contractors/${pathId(contractorId)}/representative-accounts`,
      token,
      input,
    );
  }
  createContractorRepresentative(
    token: string,
    siteId: string,
    input: CreateContractorRepresentativeCommand,
  ) {
    return this.request<AccountResponse>(
      'POST',
      `/sites/${pathId(siteId)}/contractor-representative-accounts`,
      token,
      input,
    );
  }
  renameContractor(token: string, siteId: string, id: string, input: RenameSiteProfileCommand) {
    return this.request<SiteProfileNameResponse>(
      'PATCH',
      `/sites/${pathId(siteId)}/contractors/${pathId(id)}/name`,
      token,
      input,
    );
  }
  renameSiteRepresentative(
    token: string,
    siteId: string,
    id: string,
    input: RenameSiteProfileCommand,
  ) {
    return this.request<SiteProfileNameResponse>(
      'PATCH',
      `/sites/${pathId(siteId)}/representative-accounts/${pathId(id)}/name`,
      token,
      input,
    );
  }
  listSiteRepresentatives(token: string, siteId: string, options?: PageOptions) {
    return this.request<Page<AccountResponse>>(
      'GET',
      this.listPath(`/sites/${pathId(siteId)}/representative-accounts`, options),
      token,
    );
  }
  listUsers(token: string, options?: PageOptions) {
    return this.request<Page<AccountResponse>>('GET', this.listPath('/users', options), token);
  }
  getUser(token: string, userId: string) {
    return this.request<AccountResponse>('GET', `/users/${pathId(userId)}`, token);
  }
  setUserActive(token: string, userId: string, isActive: boolean) {
    return this.request<AccountResponse>('PATCH', `/users/${pathId(userId)}/status`, token, {
      isActive,
    });
  }
  resetUserPassword(token: string, userId: string, temporaryPassword: string) {
    return this.request<void>('POST', `/users/${pathId(userId)}/reset-password`, token, {
      temporaryPassword,
    });
  }

  createSite(token: string, input: { code: string; name: string }) {
    return this.request<SiteResponse>('POST', '/sites', token, input);
  }
  listSites(token: string, options?: PageOptions, requestOptions?: RequestOptions) {
    return this.request<Page<SiteResponse>>(
      'GET',
      this.listPath('/sites', options),
      token,
      undefined,
      undefined,
      requestOptions,
    );
  }
  getSite(token: string, siteId: string) {
    return this.request<SiteResponse>('GET', `/sites/${pathId(siteId)}`, token);
  }
  /** Prepared episode transport; callers must wait for Backend rollout before exposing this UI. */
  async getTrackedObservationIdentity(
    token: string,
    siteId: string,
    episodeId: string,
    input: TrackedEpisodeMediaSource,
    expectedPayloadHash: string,
    options?: RequestOptions,
  ): Promise<TrackedObservationIdentity> {
    const source = parseTrackedEpisodeMediaSource(input);
    if (
      !source ||
      typeof expectedPayloadHash !== 'string' ||
      !/^[a-f0-9]{64}$/.test(expectedPayloadHash)
    )
      throw new ApiError('invalid-response', 'Invalid original identity source.');
    const query = new URLSearchParams({
      personObservationIndex: String(source.personObservationIndex),
      evidenceIndex: String(source.evidenceIndex),
    });
    const payload = await this.request<unknown>(
      'GET',
      `/sites/${pathId(siteId)}/safety-episodes/${pathId(episodeId)}/findings/${source.alertId}/events/${source.eventId}/identity?${query}`,
      token,
      undefined,
      undefined,
      options,
      { cache: 'no-store', redirect: 'error' },
      16384,
    );
    const result = parseTrackedObservationIdentity(
      payload,
      siteId.toLowerCase(),
      episodeId.toLowerCase(),
      source,
      expectedPayloadHash,
    );
    if (!result)
      throw new ApiError('invalid-response', 'Backend returned inconsistent original identity.');
    return result;
  }

  /** Exact-observation identity plus current scoped Worker directory metadata. */
  async getTrackedFaceSuggestion(
    token: string,
    siteId: string,
    episodeId: string,
    input: TrackedEpisodeMediaSource,
    options?: RequestOptions,
  ): Promise<TrackedFaceSuggestion> {
    const source = parseTrackedEpisodeMediaSource(input);
    if (!source) throw new ApiError('invalid-response', 'Invalid original identity source.');
    const query = new URLSearchParams({
      personObservationIndex: String(source.personObservationIndex),
      evidenceIndex: String(source.evidenceIndex),
    });
    const payload = await this.request<unknown>(
      'POST',
      `/sites/${pathId(siteId)}/safety-episodes/${pathId(episodeId)}/findings/${source.alertId}/events/${source.eventId}/face-suggestion?${query}`,
      token,
      undefined,
      undefined,
      options,
      { cache: 'no-store', redirect: 'error' },
      16384,
    );
    const result = parseTrackedFaceSuggestion(payload, siteId);
    if (!result)
      throw new ApiError('invalid-response', 'Backend returned inconsistent Face suggestion.');
    return result;
  }

  async getTrackedObservationIdentityCard(
    token: string,
    siteId: string,
    episodeId: string,
    input: TrackedEpisodeMediaSource,
    expectedPayloadHash: string,
    options?: RequestOptions,
  ): Promise<TrackedObservationIdentityCard> {
    const source = parseTrackedEpisodeMediaSource(input);
    if (
      !source ||
      typeof expectedPayloadHash !== 'string' ||
      !/^[a-f0-9]{64}$/.test(expectedPayloadHash)
    )
      throw new ApiError('invalid-response', 'Invalid original identity source.');
    const query = new URLSearchParams({
      personObservationIndex: String(source.personObservationIndex),
      evidenceIndex: String(source.evidenceIndex),
    });
    const payload = await this.request<unknown>(
      'GET',
      `/sites/${pathId(siteId)}/safety-episodes/${pathId(episodeId)}/findings/${source.alertId}/events/${source.eventId}/identity-card?${query}`,
      token,
      undefined,
      undefined,
      options,
      { cache: 'no-store', redirect: 'error' },
      16384,
    );
    const result = parseTrackedObservationIdentityCard(
      payload,
      siteId.toLowerCase(),
      episodeId.toLowerCase(),
      source,
      expectedPayloadHash,
    );
    if (!result)
      throw new ApiError('invalid-response', 'Backend returned inconsistent identity card.');
    return result;
  }

  /** Prepared episode transport; callers must wait for Backend rollout before exposing this UI. */
  async getTrackedEpisode(
    token: string,
    siteId: string,
    episodeId: string,
    options?: RequestOptions,
  ): Promise<TrackedEpisodeDetail> {
    const payload = await this.request<unknown>(
      'GET',
      `/sites/${pathId(siteId)}/safety-episodes/${pathId(episodeId)}/tracked`,
      token,
      undefined,
      undefined,
      options,
      {
        cache: 'no-store',
        redirect: 'error',
        accept: EPISODE_FINDING_INCIDENTS_ACCEPT_HEADER,
      },
      131072,
    );
    const detail = parseTrackedEpisodeDetail(
      payload,
      siteId.toLowerCase(),
      episodeId.toLowerCase(),
      {
        includeFindingIncidentId: true,
      },
    );
    if (!detail)
      throw new ApiError('invalid-response', 'Backend returned inconsistent tracked episode.');
    return detail;
  }

  /** Prepared episode transport; callers must wait for Backend rollout before exposing this UI. */
  async listTrackedEpisodeObservations(
    token: string,
    siteId: string,
    episodeId: string,
    options: TrackedEpisodeObservationOptions = {},
    requestOptions?: RequestOptions,
  ): Promise<TrackedEpisodeObservationPage> {
    const allowed = ['offset', 'limit', 'throughSequence', 'alertId', 'includeObservedPpe'];
    if (
      !options ||
      Object.keys(options).some((k) => !allowed.includes(k)) ||
      (options.offset !== undefined &&
        (typeof options.offset !== 'number' ||
          !Number.isSafeInteger(options.offset) ||
          options.offset < 0)) ||
      (options.limit !== undefined &&
        (typeof options.limit !== 'number' ||
          !Number.isSafeInteger(options.limit) ||
          options.limit < 1 ||
          options.limit > 20)) ||
      (options.throughSequence !== undefined && typeof options.throughSequence !== 'string') ||
      (options.alertId !== undefined && typeof options.alertId !== 'string') ||
      (options.includeObservedPpe !== undefined && options.includeObservedPpe !== true)
    )
      throw new ApiError('invalid-response', 'Invalid tracked history request.');
    const query = new URLSearchParams(),
      raw: Record<string, string> = {};
    for (const key of [
      'offset',
      'limit',
      'throughSequence',
      'alertId',
      'includeObservedPpe',
    ] as const)
      if (options[key] !== undefined) raw[key] = String(options[key]);
    const parsed = parseTrackedEpisodeObservationQuery(raw);
    if (!parsed) throw new ApiError('invalid-response', 'Invalid tracked history request.');
    for (const [key, value] of Object.entries(parsed)) query.set(key, String(value));
    const path = `/sites/${pathId(siteId)}/safety-episodes/${pathId(episodeId)}/observations`;
    const payload = await this.request<unknown>(
      'GET',
      `${path}${query.size ? '?' + query : ''}`,
      token,
      undefined,
      undefined,
      requestOptions,
      { cache: 'no-store', redirect: 'error' },
      524288,
    );
    const page = parseTrackedEpisodeObservationPage(payload, episodeId.toLowerCase(), parsed);
    if (!page)
      throw new ApiError('invalid-response', 'Backend returned inconsistent tracked history.');
    return page;
  }

  /** Candidate route only. expectedFrameSha256 must come from the validated history descriptor. */
  async readTrackedEpisodeMedia(
    token: string,
    siteId: string,
    episodeId: string,
    source: TrackedEpisodeMediaSource,
    representation: TrackedEpisodeMediaRepresentation,
    expectedFrameSha256: string,
    options?: RequestOptions,
  ): Promise<TrackedEpisodeMediaResult> {
    const path = trackedEpisodeMediaPath(
      siteId,
      episodeId,
      source,
      representation,
      expectedFrameSha256,
    );
    const sessionScopes = captureSessionScopes(token);
    return this.runRequest(this.requestOptions(token, options), async (signal) => {
      const response = await this.fetchAuthenticated(
        path,
        token,
        {
          headers: { Accept: 'image/jpeg' },
          cache: 'no-store',
          redirect: 'error',
        },
        signal,
        true,
      );
      if (!response.ok) {
        if (!this.session && response.status === 401 && sessionScopes.length)
          dispatchSessionExpired(sessionScopes);
        return this.responseError(response, signal, 4096);
      }
      return readTrackedEpisodeMediaResponse(
        response,
        expectedFrameSha256,
        representation,
        (read, currentSignal) => this.readBody(read, currentSignal),
        signal,
      );
    });
  }

  previewSafetyIdentificationEvidence(
    token: string,
    siteId: string,
    input: SafetyIdentificationEvidencePreview,
    expectedFrameSha256: string,
    options?: RequestOptions,
  ) {
    if (!/^[a-f0-9]{64}$/.test(expectedFrameSha256))
      throw new ApiError('invalid-response', 'Invalid evidence source digest.');
    return this.requestSafetyIdentificationJpeg(
      token,
      `/sites/${pathId(siteId)}/safety-identification-requests/evidence-preview`,
      expectedFrameSha256,
      input,
      options,
    );
  }

  readSafetyIdentificationEvidence(
    token: string,
    siteId: string,
    requestId: string,
    evidenceId: string,
    options?: RequestOptions,
  ) {
    return this.requestSafetyIdentificationJpeg(
      token,
      `/sites/${pathId(siteId)}/safety-identification-requests/${pathId(requestId)}/evidence/${pathId(evidenceId)}`,
      null,
      undefined,
      options,
    );
  }

  private requestSafetyIdentificationJpeg(
    token: string,
    path: string,
    expectedFrameSha256: string | null,
    input?: SafetyIdentificationEvidencePreview,
    options?: RequestOptions,
  ) {
    const sessionScopes = captureSessionScopes(token);
    return this.runRequest(this.requestOptions(token, options), async (signal) => {
      const started = performance.now();
      const response = await this.fetchAuthenticated(
        path,
        token,
        {
          method: input ? 'POST' : 'GET',
          headers: input
            ? { Accept: 'image/jpeg', 'Content-Type': 'application/json' }
            : { Accept: 'image/jpeg' },
          ...(input ? { body: JSON.stringify(input) } : {}),
          cache: 'no-store',
          redirect: 'error',
        },
        signal,
        true,
      );
      if (!response.ok) {
        if (!this.session && response.status === 401 && sessionScopes.length)
          dispatchSessionExpired(sessionScopes);
        return this.responseError(response, signal, 4096);
      }
      const image = await readSafetyEvidenceJpeg(
        response,
        expectedFrameSha256,
        null,
        (read, currentSignal) => this.readBody(read, currentSignal),
        signal,
      );
      if (input) return { ...image, validUntil: null };
      const ttl = response.headers.get('x-smartsite-evidence-ttl-ms');
      const validUntil = started + Number(ttl);
      if (
        !ttl ||
        !/^\d{1,10}$/.test(ttl) ||
        Number(ttl) > 3_600_000 ||
        validUntil <= performance.now()
      )
        throw new ApiError('invalid-response', 'Invalid or expired evidence lifetime.');
      return { ...image, validUntil };
    });
  }

  getSafetyIdentificationAssignee(token: string, siteId: string, requestOptions?: RequestOptions) {
    return this.request<{ assignee: SafetyIdentificationAssignee | null }>(
      'GET',
      `/sites/${pathId(siteId)}/safety-identification-requests/assignee`,
      token,
      undefined,
      undefined,
      requestOptions,
    );
  }

  listSafetyIdentificationRequests(
    token: string,
    siteId: string,
    options: PageOptions & { status?: SafetyIdentificationStatus } = {},
    requestOptions?: RequestOptions,
  ): Promise<SafetyIdentificationRequestPage> {
    const query = new URLSearchParams();
    if (options.offset !== undefined) query.set('offset', String(options.offset));
    if (options.limit !== undefined) query.set('limit', String(options.limit));
    if (options.status !== undefined) query.set('status', options.status);
    const path = `/sites/${pathId(siteId)}/safety-identification-requests`;
    return this.request(
      'GET',
      `${path}${query.size ? `?${query}` : ''}`,
      token,
      undefined,
      undefined,
      requestOptions,
    );
  }

  listSafetyIdentificationHistory(
    token: string,
    siteId: string,
    id: string,
    options: PageOptions = {},
    requestOptions?: RequestOptions,
  ): Promise<SafetyIdentificationHistoryPage> {
    const query = new URLSearchParams();
    if (options.offset !== undefined) query.set('offset', String(options.offset));
    if (options.limit !== undefined) query.set('limit', String(options.limit));
    const path = `/sites/${pathId(siteId)}/safety-identification-requests/${pathId(id)}/history`;
    return this.request(
      'GET',
      `${path}${query.size ? `?${query}` : ''}`,
      token,
      undefined,
      undefined,
      requestOptions,
    );
  }

  listSafetyIdentificationRetrospectiveOptions(
    token: string,
    siteId: string,
    id: string,
    requestOptions?: RequestOptions,
  ): Promise<SafetyIdentificationRetrospectiveOptions> {
    return this.request(
      'GET',
      `/sites/${pathId(siteId)}/safety-identification-requests/${pathId(id)}/retrospective-assessment-options`,
      token,
      undefined,
      undefined,
      requestOptions,
    );
  }

  requestSafetyIdentificationRetrospectiveAssessment(
    token: string,
    siteId: string,
    id: string,
    input: SafetyIdentificationRetrospectiveCommand,
  ): Promise<{ requestId: string }> {
    return this.request(
      'POST',
      `/sites/${pathId(siteId)}/safety-identification-requests/${pathId(id)}/retrospective-assessment`,
      token,
      input,
    );
  }

  listSafetyIdentificationRetrospectiveAssessments(
    token: string,
    siteId: string,
    id: string,
    options: PageOptions = {},
    requestOptions?: RequestOptions,
  ): Promise<SafetyIdentificationRetrospectivePage> {
    const query = new URLSearchParams();
    if (options.offset !== undefined) query.set('offset', String(options.offset));
    if (options.limit !== undefined) query.set('limit', String(options.limit));
    const path = `/sites/${pathId(siteId)}/safety-identification-requests/${pathId(id)}/retrospective-assessments`;
    return this.request(
      'GET',
      `${path}${query.size ? `?${query}` : ''}`,
      token,
      undefined,
      undefined,
      requestOptions,
    );
  }

  getSafetyIdentificationRequest(
    token: string,
    siteId: string,
    id: string,
    requestOptions?: RequestOptions,
  ): Promise<SafetyIdentificationRequest> {
    return this.request(
      'GET',
      `/sites/${pathId(siteId)}/safety-identification-requests/${pathId(id)}`,
      token,
      undefined,
      undefined,
      requestOptions,
    );
  }

  createSafetyIdentificationRequest(
    token: string,
    siteId: string,
    input: CreateSafetyIdentificationRequest,
    requestOptions?: RequestOptions,
  ): Promise<SafetyIdentificationMutation> {
    return this.request(
      'POST',
      `/sites/${pathId(siteId)}/safety-identification-requests`,
      token,
      input,
      undefined,
      requestOptions,
    );
  }

  changeSafetyIdentificationRequest(
    token: string,
    siteId: string,
    id: string,
    command:
      | { action: 'respond'; input: RespondSafetyIdentificationRequest }
      | { action: 'review'; input: ReviewSafetyIdentificationRequest }
      | { action: 'reassign'; input: ReassignSafetyIdentificationRequest }
      | { action: 'cancel'; input: SafetyIdentificationVersionCommand },
    requestOptions?: RequestOptions,
  ): Promise<SafetyIdentificationMutation> {
    if (!command || !['respond', 'review', 'reassign', 'cancel'].includes(command.action))
      throw new TypeError('Invalid safety identification action');
    return this.request(
      'POST',
      `/sites/${pathId(siteId)}/safety-identification-requests/${pathId(id)}/${command.action}`,
      token,
      command.input,
      undefined,
      requestOptions,
    );
  }

  listSafetyEpisodes(
    token: string,
    siteId: string,
    options: SafetyEpisodeListOptions = {},
    requestOptions?: RequestOptions,
  ): Promise<SafetyEpisodePage> {
    const query = new URLSearchParams();
    for (const key of ['offset', 'limit', 'cameraId', 'zoneId'] as const)
      if (options[key] !== undefined) query.set(key, String(options[key]));
    const path = `/sites/${pathId(siteId)}/safety-episodes`;
    return this.request(
      'GET',
      `${path}${query.size ? `?${query}` : ''}`,
      token,
      undefined,
      undefined,
      requestOptions,
    );
  }

  getSafetyEpisode(
    token: string,
    siteId: string,
    id: string,
    requestOptions?: RequestOptions,
  ): Promise<SafetyEpisode> {
    return this.request(
      'GET',
      `/sites/${pathId(siteId)}/safety-episodes/${pathId(id)}`,
      token,
      undefined,
      undefined,
      requestOptions,
      { accept: EPISODE_FINDING_INCIDENTS_ACCEPT_HEADER },
    );
  }

  reviewSafetyEpisode(
    token: string,
    siteId: string,
    episodeId: string,
    input: SafetyEpisodeReviewCommand,
  ) {
    return this.request<SafetyEpisodeReviewResponse>(
      'POST',
      `/sites/${pathId(siteId)}/safety-episodes/${pathId(episodeId)}/reviews`,
      token,
      input,
    );
  }

  async listSafetyEpisodeInbox(
    token: string,
    options: SafetyEpisodeInboxOptions = {},
    requestOptions?: RequestOptions,
  ): Promise<SafetyEpisodeInboxPage> {
    const query = new URLSearchParams();
    if (
      options.alertStatus !== undefined &&
      !safetyInboxAlertStatuses.includes(options.alertStatus)
    )
      throw new TypeError('Invalid episode inbox alert status');
    for (const key of ['offset', 'limit', 'siteId', 'readStatus', 'alertStatus'] as const)
      if (options[key] !== undefined) query.set(key, String(options[key]));
    const recipientId = options.recipientId;
    if (
      recipientId !== undefined &&
      (typeof recipientId !== 'string' ||
        !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(recipientId))
    )
      throw new TypeError('Invalid episode inbox recipient ID');
    const target = recipientId?.toLowerCase();
    const site = target === undefined ? undefined : options.siteId?.toLowerCase();
    if (target !== undefined) query.set('recipientId', target);
    const page = await this.request<SafetyEpisodeInboxPage>(
      'GET',
      `/me/safety-episode-inbox${query.size ? `?${query}` : ''}`,
      token,
      undefined,
      undefined,
      requestOptions,
    );
    if (
      target !== undefined &&
      (!page ||
        !Array.isArray(page.items) ||
        (page.total !== 0 && page.total !== 1) ||
        (page.unreadCount !== 0 && page.unreadCount !== 1) ||
        page.unreadCount > page.total ||
        page.items.length > page.total ||
        page.items.some(
          (row) => row?.id !== target || (site !== undefined && row.episode?.siteId !== site),
        ))
    )
      throw new ApiError('invalid-response', 'Backend returned inconsistent episode inbox.');
    return page;
  }

  listSafetyFrameInbox(
    token: string,
    options: SafetyFrameInboxOptions & { includeUngrouped: true },
    requestOptions?: RequestOptions,
  ): Promise<SafetyAlertInboxPage>;
  listSafetyFrameInbox(
    token: string,
    options?: SafetyFrameInboxOptions,
    requestOptions?: RequestOptions,
  ): Promise<SafetyFrameInboxPage>;
  async listSafetyFrameInbox(
    token: string,
    options: SafetyFrameInboxOptions & { includeUngrouped?: true } = {},
    requestOptions?: RequestOptions,
  ): Promise<SafetyAlertInboxPage> {
    const keys = [
      'offset',
      'limit',
      'siteId',
      'cameraId',
      'readStatus',
      'frameKey',
      'alertStatus',
      'alertType',
      'includeUngrouped',
    ] as const;
    if (
      !options ||
      typeof options !== 'object' ||
      Array.isArray(options) ||
      Object.keys(options).some((key) => !keys.includes(key as (typeof keys)[number]))
    )
      throw new TypeError('Invalid frame inbox filters');
    if (
      (options.offset !== undefined &&
        (!Number.isSafeInteger(options.offset) || options.offset < 0)) ||
      (options.limit !== undefined &&
        (!Number.isSafeInteger(options.limit) || options.limit < 1 || options.limit > 100)) ||
      (options.readStatus !== undefined && !['ALL', 'UNREAD'].includes(options.readStatus)) ||
      (options.alertStatus !== undefined &&
        !safetyInboxAlertStatuses.includes(options.alertStatus)) ||
      (options.alertType !== undefined &&
        !['PPE_VIOLATION', 'RESTRICTED_ZONE_INTRUSION'].includes(options.alertType)) ||
      (options.includeUngrouped !== undefined && options.includeUngrouped !== true) ||
      (options.frameKey !== undefined &&
        (typeof options.frameKey !== 'string' ||
          !options.frameKey.trim() ||
          options.frameKey.length > 200))
    )
      throw new TypeError('Invalid frame inbox filters');
    const uuid = /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
    for (const key of ['siteId', 'cameraId'] as const) {
      const value = options[key];
      if (value !== undefined && (typeof value !== 'string' || !uuid.test(value)))
        throw new TypeError('Invalid frame inbox scope');
    }
    const siteId = options.siteId?.toLowerCase();
    const cameraId = options.cameraId?.toLowerCase();
    const normalized = { ...options, siteId, cameraId };
    const query = new URLSearchParams();
    for (const key of keys)
      if (normalized[key] !== undefined) query.set(key, String(normalized[key]));
    const response = await this.request<unknown>(
      'GET',
      `/me/safety-episode-inbox/frames${query.size ? `?${query}` : ''}`,
      token,
      undefined,
      undefined,
      requestOptions,
    );
    const page = options.includeUngrouped
      ? parseSafetyAlertInboxPage(response)
      : parseSafetyFrameInboxPage(response);
    if (
      !page ||
      page.items.length > (options.limit ?? 20) ||
      page.items.some(
        (item) =>
          (siteId !== undefined && item.siteId !== siteId) ||
          ('frameKey' in item
            ? (cameraId !== undefined && item.cameraId !== cameraId) ||
              (options.frameKey !== undefined && item.frameKey !== options.frameKey) ||
              (options.readStatus === 'UNREAD' && !item.unread)
            : cameraId !== undefined ||
              options.frameKey !== undefined ||
              options.readStatus === 'UNREAD' ||
              (options.alertStatus !== undefined && item.status !== options.alertStatus) ||
              (options.alertType !== undefined && item.alertType !== options.alertType)),
      ) ||
      (options.readStatus === 'UNREAD' && page.total !== page.unreadCount)
    )
      throw new ApiError('invalid-response', 'Backend returned inconsistent frame inbox.');
    return page;
  }

  async readSafetyEpisodeInbox(
    token: string,
    id: string,
    input: SafetyEpisodeReadCommand,
    requestOptions?: RequestOptions,
  ): Promise<SafetyEpisodeReadResponse> {
    const body = parseSafetyEpisodeReadCommand(input);
    if (!body)
      throw new TypeError('Expected a positive safe integer seenRevision and no other fields');
    return this.request(
      'PATCH',
      `/me/safety-episode-inbox/${pathId(id)}/read`,
      token,
      body,
      undefined,
      requestOptions,
    );
  }

  listSafetyAlerts(
    token: string,
    siteId: string,
    options: SafetyAlertListOptions = {},
    requestOptions?: RequestOptions,
  ) {
    const query = new URLSearchParams();
    if (options.offset !== undefined) query.set('offset', String(options.offset));
    if (options.limit !== undefined) query.set('limit', String(options.limit));
    if (options.status !== undefined) query.set('status', options.status);
    if (options.type !== undefined) query.set('type', options.type);
    for (const key of [
      'zoneId',
      'cameraExternalId',
      'capturedFrom',
      'capturedUntil',
      'contextTeamId',
    ] as const)
      if (options[key]) query.set(key, options[key]);
    if (options.attentionOnly !== undefined)
      query.set('attentionOnly', String(options.attentionOnly));
    const path = `/sites/${pathId(siteId)}/safety-alerts`;
    return this.request<Page<SafetyAlertResponse>>(
      'GET',
      `${path}${query.size ? `?${query}` : ''}`,
      token,
      undefined,
      undefined,
      requestOptions,
    );
  }
  getSafetyAlert(token: string, siteId: string, alertId: string, requestOptions?: RequestOptions) {
    return this.request<SafetyAlertDetailResponse>(
      'GET',
      `/sites/${pathId(siteId)}/safety-alerts/${pathId(alertId)}`,
      token,
      undefined,
      undefined,
      requestOptions,
    );
  }
  getSafetyAlertEvidence(
    token: string,
    siteId: string,
    alertId: string,
    eventId: string,
    evidenceIndex: number,
    options?: RequestOptions,
  ) {
    return this.requestBlob(
      `/sites/${pathId(siteId)}/safety-alerts/${pathId(alertId)}/detections/${pathId(eventId)}/evidence/${pathId(String(evidenceIndex))}`,
      token,
      options,
    );
  }
  reviewSafetyAlert(
    token: string,
    siteId: string,
    alertId: string,
    input: {
      commandId: string;
      expectedRevision: number;
      targetStatus: SafetyAlertReviewTargetStatus;
      reason: string;
    },
  ) {
    return this.request<SafetyAlertReviewMutationResponse>(
      'POST',
      `/sites/${pathId(siteId)}/safety-alerts/${pathId(alertId)}/reviews`,
      token,
      input,
    );
  }
  renameSite(token: string, siteId: string, name: string) {
    return this.request<SiteResponse>('PATCH', `/sites/${pathId(siteId)}`, token, { name });
  }

  createWorker(token: string, siteId: string, input: { externalId: string; displayName: string }) {
    return this.request<WorkerResponse>('POST', `/sites/${pathId(siteId)}/workers`, token, input);
  }

  linkWorkerAccount(token: string, siteId: string, workerId: string, userId: string) {
    return this.request<WorkerResponse>(
      'PUT',
      `/sites/${pathId(siteId)}/workers/${pathId(workerId)}/account`,
      token,
      { userId },
    );
  }
  prepareFaceAccount(token: string, siteId: string, userId: string) {
    return this.request<WorkerResponse>(
      'POST',
      `/sites/${pathId(siteId)}/workers/for-account`,
      token,
      { userId },
    );
  }
  listWorkers(token: string, siteId: string, options?: PageOptions) {
    return this.request<Page<WorkerResponse>>(
      'GET',
      this.listPath(`/sites/${pathId(siteId)}/workers`, options),
      token,
    );
  }

  updateContractorWorker(
    token: string,
    siteId: string,
    contractorId: string,
    workerId: string,
    input: UpdateContractorWorkerCommand,
  ) {
    return this.request<WorkerResponse>(
      'PUT',
      `/sites/${pathId(siteId)}/contractors/${pathId(contractorId)}/workers/${pathId(workerId)}`,
      token,
      input,
    );
  }

  createContractor(
    token: string,
    input: { code: string; name: string },
  ): Promise<ContractorResponse>;
  createContractor(
    token: string,
    siteId: string,
    input: { code?: string; name: string },
  ): Promise<ContractorResponse>;
  createContractor(
    token: string,
    siteIdOrInput: string | { code?: string; name: string },
    siteInput?: { code?: string; name: string },
  ) {
    const siteScoped = typeof siteIdOrInput === 'string';
    const input = siteScoped ? siteInput! : siteIdOrInput;
    const path = siteScoped ? `/sites/${pathId(siteIdOrInput)}/contractors` : '/contractors';
    return this.request<ContractorResponse>('POST', path, token, input);
  }
  createContractorParticipation(
    token: string,
    contractorId: string,
    input: { siteId: string; validFrom: string; validUntil: string | null },
  ) {
    return this.request<ContractorParticipationResponse>(
      'POST',
      `/contractors/${pathId(contractorId)}/participations`,
      token,
      input,
    );
  }
  grantContractorRepresentative(token: string, contractorId: string, userId: string) {
    return this.request<ContractorRepresentativeGrantResponse>(
      'POST',
      `/contractors/${pathId(contractorId)}/representative-grants`,
      token,
      { userId },
    );
  }
  createContractorWorker(
    token: string,
    contractorId: string,
    input: { siteId: string; externalId: string; displayName: string },
  ) {
    return this.request<WorkerResponse>(
      'POST',
      `/contractors/${pathId(contractorId)}/workers`,
      token,
      input,
    );
  }

  listWorkerOnboardingDrafts(token: string, siteId: string, contractorId: string) {
    return this.request<{ items: WorkerOnboardingDraft[] }>(
      'GET',
      `/sites/${pathId(siteId)}/contractors/${pathId(contractorId)}/worker-onboarding-drafts`,
      token,
    );
  }

  saveWorkerOnboardingDraft(
    token: string,
    siteId: string,
    contractorId: string,
    id: string,
    input: SaveWorkerOnboardingDraftCommand,
    files: Partial<Record<WorkerDocumentKind, UploadFile>>,
  ) {
    const form = new FormData();
    form.append('metadata', JSON.stringify(input));
    for (const [kind, file] of Object.entries(files)) if (file) appendFile(form, kind, file);
    return this.requestFormData<WorkerOnboardingDraft>(
      'PUT',
      `/sites/${pathId(siteId)}/contractors/${pathId(contractorId)}/worker-onboarding-drafts/${pathId(id)}`,
      token,
      form,
      { timeoutMs: 120_000 },
    );
  }

  workerOnboardingDraftFile(
    token: string,
    siteId: string,
    contractorId: string,
    id: string,
    kind: WorkerDocumentKind,
  ) {
    return this.requestBlob(
      `/sites/${pathId(siteId)}/contractors/${pathId(contractorId)}/worker-onboarding-drafts/${pathId(id)}/documents/${pathId(kind)}/file`,
      token,
      undefined,
      ['image/jpeg', 'image/png', 'application/pdf'],
    );
  }

  provisionWorkerOnboardingBatch(
    token: string,
    siteId: string,
    contractorId: string,
    items: WorkerOnboardingBatchItem[],
  ) {
    return this.request<{ items: WorkerOnboardingBatchResult[] }>(
      'POST',
      `/sites/${pathId(siteId)}/contractors/${pathId(contractorId)}/worker-onboarding-drafts/provision`,
      token,
      { items },
      undefined,
      { timeoutMs: 120_000 },
    );
  }

  sendWorkerDocumentsBatch(
    token: string,
    siteId: string,
    contractorId: string,
    items: WorkerOnboardingBatchItem[],
  ) {
    return this.request<{ items: WorkerOnboardingBatchResult[] }>(
      'POST',
      `/sites/${pathId(siteId)}/contractors/${pathId(contractorId)}/worker-document-submissions/batch`,
      token,
      { items },
      undefined,
      { timeoutMs: 120_000 },
    );
  }

  updateMyWorkerIdentity(
    token: string,
    siteId: string,
    input: WorkerIdentityUpdateCommand,
    files: Partial<Record<'FRONT' | 'BACK', UploadFile>>,
  ) {
    const form = new FormData();
    form.append('metadata', JSON.stringify(input));
    for (const [side, file] of Object.entries(files)) if (file) appendFile(form, side, file);
    return this.requestFormData<{ version: number }>(
      'PUT',
      `/sites/${pathId(siteId)}/workers/me/identity`,
      token,
      form,
    );
  }

  myWorkerCompliance(token: string, siteId: string, options?: RequestOptions) {
    return this.request<WorkerComplianceResponse>(
      'GET',
      `/sites/${pathId(siteId)}/workers/me/compliance`,
      token,
      undefined,
      undefined,
      options,
    );
  }

  workerCompliance(token: string, siteId: string, workerId: string, options?: RequestOptions) {
    return this.request<WorkerComplianceResponse>(
      'GET',
      `/sites/${pathId(siteId)}/workers/${pathId(workerId)}/compliance`,
      token,
      undefined,
      undefined,
      options,
    );
  }
  workerIdentityImageFile(token: string, siteId: string, workerId: string, id: string) {
    return this.requestBlob(
      `/sites/${pathId(siteId)}/workers/${pathId(workerId)}/identity-images/${pathId(id)}/file`,
      token,
      undefined,
      ['image/jpeg', 'image/png'],
    );
  }
  listWorkerCompliance(
    token: string,
    siteId: string,
    options?: import('@smartsite/contracts').WorkerComplianceListQuery,
  ) {
    return this.request<Page<WorkerComplianceResponse>>(
      'GET',
      this.listPath(`/sites/${pathId(siteId)}/worker-compliance`, {
        ...options,
        pendingOnly: options?.pendingOnly === undefined ? undefined : String(options.pendingOnly),
        expiringOnly:
          options?.expiringOnly === undefined ? undefined : String(options.expiringOnly),
        needsSupplement:
          options?.needsSupplement === undefined ? undefined : String(options.needsSupplement),
      }),
      token,
    );
  }
  workerDocumentFile(token: string, siteId: string, workerId: string, id: string) {
    return this.requestBlob(
      `/sites/${pathId(siteId)}/workers/${pathId(workerId)}/documents/${pathId(id)}/file`,
      token,
      undefined,
      ['image/jpeg', 'image/png', 'application/pdf'],
    );
  }
  submitWorkerDocuments(
    token: string,
    siteId: string,
    workerId: string,
    input: import('@smartsite/contracts').SubmitWorkerDocumentsCommand,
    files: Partial<Record<WorkerDocumentKind, UploadFile>>,
  ) {
    const form = new FormData();
    form.append('metadata', JSON.stringify(input));
    for (const [field, file] of Object.entries(files)) if (file) appendFile(form, field, file);
    return this.requestFormData<import('@smartsite/contracts').WorkerDocumentSubmissionResponse>(
      'POST',
      '/sites/' + pathId(siteId) + '/workers/' + pathId(workerId) + '/document-submissions',
      token,
      form,
      { timeoutMs: 120000 },
    );
  }
  analyzeWorkerDocument(token: string, siteId: string, workerId: string, id: string) {
    return this.request<void>(
      'POST',
      `/sites/${pathId(siteId)}/workers/${pathId(workerId)}/documents/${pathId(id)}/ai-analysis`,
      token,
      undefined,
      undefined,
      { timeoutMs: 40_000 },
    );
  }
  reviewWorkerDocument(
    token: string,
    siteId: string,
    workerId: string,
    id: string,
    input: ReviewWorkerDocumentCommand,
  ) {
    return this.request<WorkerDocumentResponse>(
      'POST',
      `/sites/${pathId(siteId)}/workers/${pathId(workerId)}/documents/${pathId(id)}/reviews`,
      token,
      input,
    );
  }

  contractorWorkerAccountOptions(token: string, siteId: string) {
    return this.request<ContractorWorkerAccountOptionsResponse>(
      'GET',
      `/sites/${pathId(siteId)}/contractor-worker-account-options`,
      token,
    );
  }
  createWorkerSiteZoneAssignment(
    token: string,
    workerId: string,
    input: { siteId: string; zoneIds: string[]; validFrom: string; validUntil: string | null },
  ) {
    return this.request<WorkerSiteZoneAssignmentResponse>(
      'POST',
      `/workers/${pathId(workerId)}/site-zone-assignment-requests`,
      token,
      input,
    );
  }
  safetyReviewWorkerSiteZoneAssignment(token: string, requestId: string) {
    return this.request<WorkerSiteZoneAssignmentResponse>(
      'POST',
      `/site-zone-assignment-requests/${pathId(requestId)}/safety-review`,
      token,
    );
  }
  decideWorkerSiteZoneAssignment(
    token: string,
    requestId: string,
    approve: boolean,
    review?: { expectedVersion?: number; reviewNote?: string },
  ) {
    return this.request<WorkerSiteZoneAssignmentResponse>(
      'POST',
      `/site-zone-assignment-requests/${pathId(requestId)}/site-manager-decision`,
      token,
      { approve, ...review },
    );
  }
  startFaceEnrollment(token: string, workerId: string, consentVersion: string) {
    return this.request<FaceEnrollmentSessionResponse>(
      'POST',
      `/workers/${pathId(workerId)}/face-enrollments`,
      token,
      { consentVersion },
    );
  }

  revokeWorkerAssignment(
    token: string,
    assignmentId: string,
    expectedVersion: number,
    reviewNote: string,
  ) {
    return this.request<WorkerSiteZoneAssignmentResponse>(
      'POST',
      `/site-zone-assignment-requests/${pathId(assignmentId)}/revoke`,
      token,
      { expectedVersion, reviewNote },
    );
  }
  confirmWorkerFaceConsent(
    sessionId: string,
    consentToken: string,
    safetyPurposes?: readonly SafetyFacePurpose[],
    liveConsentVersion?: 'mf05-live-v1',
  ) {
    return this.request<FaceEnrollmentSessionResponse>(
      'POST',
      `/face-consent/${pathId(sessionId)}`,
      undefined,
      {
        consentToken,
        workerConfirmed: true,
        ...(safetyPurposes === undefined ? {} : { safetyPurposes }),
        ...(liveConsentVersion === undefined ? {} : { liveConsentVersion }),
      },
    );
  }

  cancelFaceEnrollment(token: string, sessionId: string) {
    return this.request<FaceEnrollmentSessionResponse>(
      'POST',
      `/face-enrollments/${pathId(sessionId)}/cancel`,
      token,
    );
  }
  listVisitorZones(siteId: string) {
    return this.request<{ items: Array<{ id: string; name: string }> }>(
      'GET',
      `/visitor-registration/sites/${pathId(siteId)}/zones`,
    );
  }
  manualVisitCheckout(
    token: string,
    siteId: string,
    visitId: string,
    input: { requestId: string; representativeConfirmed: true; reviewNote: string },
  ) {
    return this.request<VisitResponse>(
      'POST',
      `/sites/${pathId(siteId)}/visits/${pathId(visitId)}/manual-checkout`,
      token,
      input,
    );
  }
  deleteWorkerFaceTemplate(token: string, workerId: string) {
    return this.request<FaceProfileResponse>(
      'POST',
      `/workers/${pathId(workerId)}/face-profile/delete-template`,
      token,
    );
  }
  verifyFaceGate(
    token: string,
    siteId: string,
    gateId: string,
    frame: Blob,
    direction: 'IN' | 'OUT',
    sourceCameraId?: string,
  ) {
    const form = new FormData();
    if (sourceCameraId !== undefined) form.append('sourceCameraId', sourceCameraId);
    form.append('frame', frame, 'scan-frame.jpg');
    form.append('direction', direction);
    return this.requestFormData<FaceGateVerificationResponse>(
      'POST',
      `/sites/${pathId(siteId)}/gates/${pathId(gateId)}/face-verifications`,
      token,
      form,
    );
  }
  listGateAccessLogs(token: string, siteId: string, gateId: string, query?: GateAccessLogsQuery) {
    return this.request<GateAccessLogsResponse>(
      'GET',
      `/sites/${pathId(siteId)}/gates/${pathId(gateId)}/access-logs${query ? `?offset=${query.offset}&limit=${query.limit}` : ''}`,
      token,
    );
  }
  observeGateFace(
    token: string,
    siteId: string,
    gateId: string,
    sessionId: string,
    frame: Blob,
    sourceCameraId?: string,
  ) {
    const form = new FormData();
    form.append('frame', frame, 'presence.jpg');
    if (sourceCameraId !== undefined) form.append('sourceCameraId', sourceCameraId);
    form.append('sessionId', sessionId);
    return this.requestFormData<GateFacePresenceResponse>(
      'POST',
      `/sites/${pathId(siteId)}/gates/${pathId(gateId)}/face-presence`,
      token,
      form,
    );
  }
  uploadFaceEnrollmentSample(token: string, sessionId: string, sample: Blob | NativeUploadFile) {
    const form = new FormData();
    appendFile(form, 'sample', sample, 'face-sample.jpg');
    return this.requestFormData<FaceEnrollmentSessionResponse>(
      'POST',
      `/face-enrollments/${pathId(sessionId)}/samples`,
      token,
      form,
    );
  }
  checkFaceEnrollmentQuality(
    token: string,
    workerId: string,
    sample: Blob | NativeUploadFile,
    target: EnrollmentCaptureTarget,
  ) {
    const form = new FormData();
    appendFile(form, 'sample', sample, 'face-quality-check.jpg');
    form.append('target', target);
    return this.requestFormData<FaceEnrollmentQualityResponse>(
      'POST',
      `/workers/${pathId(workerId)}/face-enrollment-quality`,
      token,
      form,
    );
  }
  completeFaceEnrollment(token: string, sessionId: string) {
    return this.request<FaceProfileResponse>(
      'POST',
      `/face-enrollments/${pathId(sessionId)}/complete`,
      token,
    );
  }
  myWorkerFaceStatus(token: string, siteId: string) {
    return this.request<WorkerFaceStatusResponse>(
      'GET',
      `/sites/${pathId(siteId)}/workers/me/face-status`,
      token,
    );
  }
  getFaceProfile(token: string, workerId: string) {
    return this.request<FaceProfileResponse>(
      'GET',
      `/workers/${pathId(workerId)}/face-profile`,
      token,
    );
  }
  revokeFaceProfile(token: string, workerId: string) {
    return this.request<FaceProfileResponse>(
      'POST',
      `/workers/${pathId(workerId)}/face-profile/revoke`,
      token,
    );
  }

  createZoneAccessGrant(
    token: string,
    siteId: string,
    zoneId: string,
    input: {
      workerId: string;
      effect: ZoneAccessEffect;
      validFrom: string;
      validUntil: string | null;
    },
  ) {
    return this.request<ZoneAccessGrantResponse>(
      'POST',
      `/sites/${pathId(siteId)}/zones/${pathId(zoneId)}/access-grants`,
      token,
      input,
    );
  }
  listZoneAccessGrants(token: string, siteId: string, zoneId: string, options?: PageOptions) {
    return this.request<Page<ZoneAccessGrantResponse>>(
      'GET',
      this.listPath(`/sites/${pathId(siteId)}/zones/${pathId(zoneId)}/access-grants`, options),
      token,
    );
  }
  revokeZoneAccessGrant(token: string, siteId: string, zoneId: string, grantId: string) {
    return this.request<ZoneAccessGrantResponse>(
      'PATCH',
      `/sites/${pathId(siteId)}/zones/${pathId(zoneId)}/access-grants/${pathId(grantId)}/revoke`,
      token,
    );
  }
  listZoneEntryDecisions(
    token: string,
    siteId: string,
    options: ZoneEntryDecisionListOptions = {},
  ) {
    const query = new URLSearchParams();
    if (options.offset !== undefined) query.set('offset', String(options.offset));
    if (options.limit !== undefined) query.set('limit', String(options.limit));
    if (options.zoneId !== undefined) query.set('zoneId', options.zoneId);
    if (options.status !== undefined) query.set('status', options.status);
    const path = `/sites/${pathId(siteId)}/zone-entry-decisions`;
    return this.request<Page<ZoneEntryDecisionResponse>>(
      'GET',
      `${path}${query.size ? `?${query}` : ''}`,
      token,
    );
  }

  listSiteGates(
    token: string,
    siteId: string,
    options?: PageOptions & { status?: 'ACTIVE' | 'INACTIVE' },
  ) {
    const query = new URLSearchParams();
    if (options?.offset !== undefined) query.set('offset', String(options.offset));
    if (options?.limit !== undefined) query.set('limit', String(options.limit));
    if (options?.status) query.set('status', options.status);
    return this.request<GatePageResponse>(
      'GET',
      '/sites/' + pathId(siteId) + '/gates' + (query.size ? '?' + query : ''),
      token,
    );
  }
  async listAllSiteGates(token: string, siteId: string, status?: 'ACTIVE' | 'INACTIVE') {
    const items: GateResponse[] = [];
    let total: number;
    do {
      const result = await this.listSiteGates(token, siteId, {
        offset: items.length,
        limit: 100,
        status,
      });
      if (
        !result ||
        !Array.isArray(result.items) ||
        !Number.isSafeInteger(result.total) ||
        result.total < 0 ||
        result.items.some(
          (g) => !validGate(g, siteId) || (status !== undefined && g.status !== status),
        )
      )
        throw new ApiError('invalid-response', 'Invalid gate catalog');
      total = result.total;
      if (!result.items.length && items.length < total)
        throw new ApiError('invalid-response', 'Incomplete gate catalog');
      items.push(...result.items);
    } while (items.length < total);
    return { items, total };
  }
  createSiteGate(token: string, siteId: string, input: CreateGateCommand) {
    return this.request<GateResponse>('POST', '/sites/' + pathId(siteId) + '/gates', token, input);
  }
  updateSiteGate(token: string, siteId: string, gateId: string, input: UpdateGateCommand) {
    return this.request<GateResponse>(
      'PATCH',
      '/sites/' + pathId(siteId) + '/gates/' + pathId(gateId),
      token,
      input,
    );
  }
  async listGateSources(token: string, siteId: string, gateId: string) {
    const result = await this.request<{ items: GateSourceResponse[] }>(
      'GET',
      '/sites/' + pathId(siteId) + '/gates/' + pathId(gateId) + '/sources',
      token,
    );
    return parseGateSources(result, siteId, gateId);
  }
  async listVisitorGates(siteId: string) {
    const result = await this.request<{ items: PublicGateResponse[] }>(
      'GET',
      '/visitor-registration/sites/' + pathId(siteId) + '/gates',
    );
    return parsePublicGates(result);
  }
  createCamera(
    token: string,
    siteId: string,
    input: { code: string; name: string } & (
      | { type: 'ZONE'; gateId?: null; externalId: string }
      | { type: 'GATE'; gateId: string; externalId?: never }
    ),
  ) {
    return this.request<CameraResponse>('POST', `/sites/${pathId(siteId)}/cameras`, token, input);
  }
  listCameras(
    token: string,
    siteId: string,
    options?: PageOptions,
    requestOptions?: RequestOptions,
  ) {
    return this.request<Page<CameraResponse>>(
      'GET',
      this.listPath(`/sites/${pathId(siteId)}/cameras`, options),
      token,
      undefined,
      undefined,
      requestOptions,
    );
  }
  async listPreviewCameras(
    token: string,
    siteId: string,
    paging: PageOptions = {},
    options?: RequestOptions,
  ): Promise<Page<CameraResponse>> {
    const offset = paging.offset ?? 0,
      limit = paging.limit ?? 20;
    if (
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > 100
    ) {
      throw new RangeError('Invalid preview camera pagination');
    }
    const value = await this.request<unknown>(
      'GET',
      this.listPath(`/sites/${pathId(siteId)}/preview-cameras`, { offset, limit }),
      token,
      undefined,
      undefined,
      { ...options, timeoutMs: options?.timeoutMs ?? DEFAULT_PREVIEW_CAMERA_CATALOG_TIMEOUT_MS },
      { cache: 'no-store', redirect: 'error' },
      256_000,
    );
    try {
      return parsePreviewCameraPage(value, siteId, limit);
    } catch {
      throw new ApiError('invalid-response', 'Invalid scoped preview camera page.');
    }
  }
  getCamera(token: string, siteId: string, cameraId: string, options?: RequestOptions) {
    return this.request<CameraResponse>(
      'GET',
      `/sites/${pathId(siteId)}/cameras/${pathId(cameraId)}`,
      token,
      undefined,
      undefined,
      options,
    );
  }

  async getCameraConfigurationImage(
    token: string,
    siteId: string,
    cameraId: string,
    options?: RequestOptions,
  ): Promise<CameraConfigurationImageResponse> {
    const value = await this.request<unknown>(
      'GET',
      `/sites/${pathId(siteId)}/cameras/${pathId(cameraId)}/configuration-image`,
      token,
      undefined,
      undefined,
      { ...options, timeoutMs: options?.timeoutMs ?? 8000 },
      { cache: 'no-store', redirect: 'error' },
      MAX_CONFIGURATION_IMAGE_RESPONSE_BYTES,
    );
    return parseScopedCameraConfigurationImage(value, siteId, cameraId);
  }

  async getCameraConfigurationReference(
    token: string,
    siteId: string,
    cameraId: string,
    options?: RequestOptions,
  ): Promise<CameraConfigurationReferenceResponse> {
    const value = await this.request<unknown>(
      'GET',
      `/sites/${pathId(siteId)}/cameras/${pathId(cameraId)}/configuration-reference`,
      token,
      undefined,
      undefined,
      // Cloud authoring also performs scoped authorization and persists a reference.
      { ...options, timeoutMs: options?.timeoutMs ?? 8000 },
      { cache: 'no-store', redirect: 'error' },
      MAX_CONFIGURATION_REFERENCE_RESPONSE_BYTES,
    );
    return parseScopedCameraConfigurationReference(value, siteId, cameraId);
  }
  async getCameraObservationZones(
    token: string,
    siteId: string,
    cameraId: string,
    paging: PageOptions = {},
    options?: RequestOptions,
  ) {
    const offset = paging.offset ?? 0;
    const limit = paging.limit ?? 20;
    if (
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > 100
    ) {
      throw new ApiError('invalid-response', 'Invalid camera observation page request.');
    }
    const query = new URLSearchParams();
    if (paging.offset !== undefined) query.set('offset', String(paging.offset));
    if (paging.limit !== undefined) query.set('limit', String(paging.limit));
    const result = await this.request<unknown>(
      'GET',
      `/sites/${pathId(siteId)}/cameras/${pathId(cameraId)}/observation-zones${query.size ? `?${query}` : ''}`,
      token,
      undefined,
      undefined,
      { ...options, timeoutMs: options?.timeoutMs ?? 5000 },
      { cache: 'no-store', redirect: 'error' },
      128_000,
    );
    try {
      const context = parseCameraObservationZones(result);
      if (
        context.siteId.toLowerCase() !== siteId.toLowerCase() ||
        context.cameraId.toLowerCase() !== cameraId.toLowerCase() ||
        context.items.length !== Math.min(limit, Math.max(0, context.total - offset))
      ) {
        throw new Error('Scope or page mismatch');
      }
      return context;
    } catch {
      throw new ApiError('invalid-response', 'Invalid camera observation Zone metadata.');
    }
  }
  async streamCameraVideo(
    token: string,
    siteId: string,
    cameraId: string,
    onFrame: (frame: CameraMediaFrame) => void,
    options?: CameraVideoStreamOptions,
  ): Promise<void> {
    if (options?.timeoutMs !== undefined && !validTimeout(options.timeoutMs)) {
      throw new RangeError(
        'timeoutMs must be a finite positive integer no greater than 2147483647.',
      );
    }
    const transport = options?.transport ?? 'http';
    if (transport !== 'http' && transport !== 'websocket') {
      throw new RangeError("transport must be 'http' or 'websocket' when specified.");
    }
    const overlayVersion = resolveStreamOverlayMetadataVersion(options);
    if (transport === 'websocket') {
      if (overlayVersion === null) {
        throw new RangeError(
          'WebSocket camera video stream requires overlayMetadataVersion 1 or 2.',
        );
      }
      const initialToken = token && this.session ? this.session.getAccessToken(token) : token;
      buildCameraPreviewWebSocketUrl(this.baseUrl, siteId, cameraId);
      buildCameraPreviewWebSocketAuthenticationPayload(initialToken, overlayVersion);
      return this.runRequest(this.requestOptions(token, { signal: options?.signal }), (signal) =>
        this.streamCameraVideoWebSocketRequest(token, siteId, cameraId, onFrame, {
          ...options,
          overlayMetadataVersion: overlayVersion,
          signal,
        }),
      );
    }
    return this.runRequest(this.requestOptions(token, { signal: options?.signal }), (signal) =>
      this.streamCameraVideoRequest(token, siteId, cameraId, onFrame, {
        ...options,
        ...(overlayVersion !== null ? { overlayMetadataVersion: overlayVersion } : {}),
        signal,
      }),
    );
  }

  private async streamCameraVideoWebSocketRequest(
    token: string,
    siteId: string,
    cameraId: string,
    onFrame: (frame: CameraMediaFrame) => void,
    options: CameraVideoStreamOptions & { overlayMetadataVersion: 1 | 2 },
  ): Promise<void> {
    const sessionScopes = captureSessionScopes(token);
    const session = token ? this.session : undefined;
    let currentToken = session ? session.getAccessToken(token) : token;
    const metadataVersion = options.overlayMetadataVersion;
    const callerSignal = options.signal;

    const openWithToken = (accessToken: string) =>
      openCameraPreviewWebSocketStream({
        apiUrl: this.baseUrl,
        token: accessToken,
        siteId,
        cameraId,
        metadataVersion,
        signal: callerSignal,
        timeoutMs: options.timeoutMs,
        webSocketFactory: options.webSocketFactory,
      });

    let refreshedOnce = false;
    while (true) {
      let opened: Awaited<ReturnType<typeof openCameraPreviewWebSocketStream>> | null = null;
      try {
        opened = await openWithToken(currentToken);
        if (session) session.getAccessToken(token);
        await processCameraMediaNdjsonStream(
          opened.stream,
          (frame) => {
            if (!callerSignal?.aborted) onFrame(frame);
          },
          {
            ...options,
            overlayMetadataVersion: opened.ready.metadataVersion,
            liveFaceRequested: opened.liveFaceRequested,
            onOverlayMetadata: options.onOverlayMetadata
              ? (overlay) => {
                  if (!callerSignal?.aborted) options.onOverlayMetadata?.(overlay);
                }
              : undefined,
            onOverlayV2Metadata: options.onOverlayV2Metadata
              ? (overlay) => {
                  if (!callerSignal?.aborted) options.onOverlayV2Metadata?.(overlay);
                }
              : undefined,
            signal: callerSignal,
          },
        );
        if (callerSignal?.aborted) {
          throw new ApiError('cancelled', 'Camera video stream request cancelled.');
        }
        return;
      } catch (error) {
        opened?.close();
        opened = null;
        if (callerSignal?.aborted) {
          throw new ApiError('cancelled', 'Camera video stream request cancelled.');
        }
        if (!(error instanceof ApiError && error.code === 'http' && error.status === 401)) {
          throw error;
        }
        if (!session) {
          if (sessionScopes.length > 0) dispatchSessionExpired(sessionScopes);
          throw error;
        }
        if (refreshedOnce) {
          session.onUnauthorized(currentToken);
          throw error;
        }
        refreshedOnce = true;
        const failedToken = currentToken;
        try {
          currentToken = await this.readBody(
            () => session.refreshAccessToken(failedToken),
            callerSignal,
          );
        } catch (refreshError) {
          if (
            refreshError instanceof ApiError &&
            (refreshError.status === 401 || refreshError.status === 403)
          ) {
            session.onUnauthorized(failedToken);
          }
          throw refreshError;
        }
        session.getAccessToken(token);
        try {
          buildCameraPreviewWebSocketAuthenticationPayload(currentToken, metadataVersion);
        } catch {
          throw new ApiError(
            'invalid-response',
            'Refreshed access token is invalid for WebSocket camera video stream.',
          );
        }
        if (callerSignal?.aborted) {
          throw new ApiError('cancelled', 'Camera video stream request cancelled.');
        }
        continue;
      } finally {
        opened?.close();
      }
    }
  }

  private async streamCameraVideoRequest(
    token: string,
    siteId: string,
    cameraId: string,
    onFrame: (frame: CameraMediaFrame) => void,
    options?: CameraVideoStreamOptions,
  ): Promise<void> {
    const overlayVersion = resolveStreamOverlayMetadataVersion(options);
    const sessionScopes = captureSessionScopes(token);
    const basePath = `/sites/${pathId(siteId)}/cameras/${pathId(cameraId)}/video-stream`;
    const path =
      overlayVersion !== null ? `${basePath}?metadataVersion=${overlayVersion}` : basePath;
    const callerSignal = this.requestOptions(token, options)?.signal;

    // Initial connection timeout: only bounds the time to receive response headers,
    // ensuring a timeout does not terminate a healthy long-running stream.
    const timeoutMs = options?.timeoutMs ?? 5000;
    const connectionController = new AbortController();
    let isConnected = false;
    let timeoutTimer: ReturnType<typeof setTimeout> | null = null;
    let response: Response | undefined;
    let streamConsumed = false;

    const abortHandler = () => {
      connectionController.abort();
    };
    let abortListenerAttached = false;

    try {
      if (callerSignal) {
        if (callerSignal.aborted) {
          connectionController.abort();
        } else {
          callerSignal.addEventListener('abort', abortHandler, { once: true });
          abortListenerAttached = true;
        }
      }

      if (timeoutMs !== undefined && timeoutMs > 0) {
        timeoutTimer = setTimeout(() => {
          if (!isConnected) {
            connectionController.abort();
          }
        }, timeoutMs);
      }

      try {
        response = await this.fetchAuthenticated(
          path,
          token,
          {
            method: 'GET',
            headers: {
              Accept: 'application/x-ndjson',
            },
            cache: 'no-store',
            redirect: 'error',
          },
          connectionController.signal,
          true,
        );
        isConnected = true;
      } catch (error) {
        if (callerSignal?.aborted) {
          throw new ApiError('cancelled', 'Camera video stream request cancelled.');
        }
        if (connectionController.signal.aborted && !callerSignal?.aborted) {
          throw new ApiError(
            'timeout',
            `Initial connection to video stream timed out after ${timeoutMs}ms.`,
          );
        }
        if (error instanceof ApiError) {
          throw error;
        }
        throw new ApiError(
          'network',
          error instanceof Error ? error.message : 'Could not connect to backend video stream.',
        );
      } finally {
        if (timeoutTimer) {
          clearTimeout(timeoutTimer);
          timeoutTimer = null;
        }
      }

      if (callerSignal?.aborted)
        throw new ApiError('cancelled', 'Camera video stream request cancelled.');
      if (connectionController.signal.aborted)
        throw new ApiError(
          'timeout',
          `Initial connection to video stream timed out after ${timeoutMs}ms.`,
        );
      if (!this.session && response.status === 401 && sessionScopes.length > 0)
        dispatchSessionExpired(sessionScopes);
      if (!response.ok) {
        // Healthy streams have no body deadline. Error bodies are finite JSON,
        // bounded separately, and remain cancellable after headers arrive.
        return await this.runRequest(
          { signal: callerSignal, ...(timeoutMs > 0 ? { timeoutMs } : {}) },
          (signal) => this.responseError(response!, signal, 16_000),
        );
      }

      // Verify response content-type is application/x-ndjson
      const contentType =
        response.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() ?? '';
      if (contentType !== 'application/x-ndjson') {
        await response.body?.cancel().catch(() => undefined);
        throw new ApiError(
          'invalid-response',
          `Expected application/x-ndjson stream response, received: '${contentType}'.`,
        );
      }

      if (!response.body) {
        throw new ApiError(
          'invalid-response',
          'Backend returned an empty response body for video stream.',
        );
      }

      streamConsumed = true;
      await processCameraMediaNdjsonStream(
        response.body,
        (frame) => {
          if (!callerSignal?.aborted) onFrame(frame);
        },
        {
          ...options,
          onOverlayMetadata: options?.onOverlayMetadata
            ? (overlay) => {
                if (!callerSignal?.aborted) options.onOverlayMetadata?.(overlay);
              }
            : undefined,
          onOverlayV2Metadata: options?.onOverlayV2Metadata
            ? (overlay) => {
                if (!callerSignal?.aborted) options.onOverlayV2Metadata?.(overlay);
              }
            : undefined,
          signal: callerSignal,
        },
      );
      if (callerSignal?.aborted)
        throw new ApiError('cancelled', 'Camera video stream request cancelled.');
    } finally {
      if (timeoutTimer) {
        clearTimeout(timeoutTimer);
      }
      if (abortListenerAttached && callerSignal) {
        callerSignal.removeEventListener('abort', abortHandler);
      }
      if (!connectionController.signal.aborted) {
        connectionController.abort();
      }
      if (!streamConsumed && response?.body && !response.body.locked) {
        await response.body.cancel().catch(() => undefined);
      }
    }
  }

  async readRecordedCameraVideo(
    token: string,
    siteId: string,
    cameraId: string,
    options?: RecordedCameraVideoOptions,
  ): Promise<Blob> {
    if (options?.timeoutMs !== undefined && !validTimeout(options.timeoutMs)) {
      throw new RangeError(
        'timeoutMs must be a finite positive integer no greater than 2147483647.',
      );
    }
    return this.runRequest(this.requestOptions(token, { signal: options?.signal }), (signal) =>
      this.readRecordedCameraVideoRequest(token, siteId, cameraId, { ...options, signal }),
    );
  }

  private async readRecordedCameraVideoRequest(
    token: string,
    siteId: string,
    cameraId: string,
    options?: RecordedCameraVideoOptions,
  ): Promise<Blob> {
    const sessionScopes = captureSessionScopes(token);
    const path = `/sites/${pathId(siteId)}/cameras/${pathId(cameraId)}/recorded-video`;
    const callerSignal = this.requestOptions(token, options)?.signal;
    const timeoutMs = options?.timeoutMs ?? 5000;
    const controller = new AbortController();
    const abortHandler = () => controller.abort();
    const timer = timeoutMs > 0 ? setTimeout(abortHandler, timeoutMs) : null;
    let response: Response | null = null;
    if (callerSignal?.aborted) controller.abort();
    else callerSignal?.addEventListener('abort', abortHandler, { once: true });
    const readBounded = async (maximum: number): Promise<Uint8Array<ArrayBuffer>[]> => {
      if (!response?.body)
        throw new ApiError('invalid-response', 'Recorded video response body is missing.');
      const reader = response.body.getReader();
      const chunks: Uint8Array<ArrayBuffer>[] = [];
      let size = 0;
      let onAbort = () => {};
      const aborted = new Promise<never>((_, reject) => {
        onAbort = () => reject(new Error('Recorded read aborted'));
        controller.signal.addEventListener('abort', onAbort, { once: true });
      });
      try {
        if (controller.signal.aborted) throw new Error('Recorded read aborted');
        while (true) {
          const row = await Promise.race([reader.read(), aborted]);
          if (row.done) break;
          size += row.value.byteLength;
          if (size > maximum)
            throw new ApiError('invalid-response', 'Recorded video body exceeds maximum limit.');
          chunks.push(new Uint8Array(row.value));
        }
        return chunks;
      } finally {
        controller.signal.removeEventListener('abort', onAbort);
        await reader.cancel().catch(() => undefined);
        reader.releaseLock();
      }
    };
    try {
      if (controller.signal.aborted) throw new Error('Recorded request aborted');
      response = await this.fetchAuthenticated(
        path,
        token,
        {
          method: 'GET',
          headers: { Accept: 'video/mp4' },
          cache: 'no-store',
          redirect: 'error',
        },
        controller.signal,
        true,
      );
      if (controller.signal.aborted) throw new Error('Recorded request aborted');
      if (!this.session && response.status === 401 && sessionScopes.length > 0)
        dispatchSessionExpired(sessionScopes);
      if (!response.ok) {
        const retry = response.headers.get('Retry-After');
        const retryAfterSeconds =
          retry && /^\d+$/.test(retry) ? Math.min(Number(retry), 60) : undefined;
        let payload: unknown;
        try {
          const chunks = await readBounded(16000);
          payload = JSON.parse(await new Blob(chunks).text());
        } catch {
          payload = undefined;
        }
        const backendError = parseBackendErrorEnvelope(payload, response.status);
        throw new ApiError(
          'http',
          backendError?.message ?? `Backend returned HTTP ${response.status} for recorded video.`,
          response.status,
          backendError,
          retryAfterSeconds,
        );
      }
      if (
        response.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() !== 'video/mp4'
      )
        throw new ApiError('invalid-response', 'Expected video/mp4 response.');
      if (
        options?.expectedCameraExternalId &&
        response.headers.get('x-camera-external-id') !== options.expectedCameraExternalId
      )
        throw new ApiError(
          'invalid-response',
          'Recorded video camera external ID is missing or mismatched.',
        );
      const length = response.headers.get('content-length');
      if (length !== null && (!/^\d+$/.test(length) || Number(length) > MAX_RECORDED_VIDEO_BYTES))
        throw new ApiError(
          'invalid-response',
          'Recorded video content length exceeds maximum limit.',
        );
      const chunks = await readBounded(MAX_RECORDED_VIDEO_BYTES);
      if (controller.signal.aborted) throw new Error('Recorded read aborted');
      return new Blob(chunks, { type: 'video/mp4' });
    } catch (error) {
      if (callerSignal?.aborted)
        throw new ApiError('cancelled', 'Recorded camera video request cancelled.');
      if (controller.signal.aborted)
        throw new ApiError('timeout', `Recorded video request timed out after ${timeoutMs}ms.`);
      if (error instanceof ApiError) throw error;
      throw new ApiError(
        'network',
        error instanceof Error ? error.message : 'Could not fetch recorded video.',
      );
    } finally {
      if (timer) clearTimeout(timer);
      callerSignal?.removeEventListener('abort', abortHandler);
      await response?.body?.cancel().catch(() => undefined);
    }
  }

  async getCameraPreview(
    token: string,
    siteId: string,
    cameraId: string,
    options?: RequestOptions,
  ): Promise<CameraPreviewResponse> {
    const payload = await this.request<unknown>(
      'GET',
      `/sites/${pathId(siteId)}/cameras/${pathId(cameraId)}/preview`,
      token,
      undefined,
      undefined,
      { ...options, timeoutMs: options?.timeoutMs ?? 3000 },
      { cache: 'no-store', redirect: 'error' },
      2_000_000,
    );
    try {
      const preview = parseCameraPreviewResponse(payload);
      if (
        preview.siteId.toLowerCase() !== siteId.toLowerCase() ||
        preview.cameraId.toLowerCase() !== cameraId.toLowerCase()
      ) {
        throw new Error('Camera preview scope does not match the request.');
      }
      return preview;
    } catch (error) {
      throw new ApiError(
        'invalid-response',
        error instanceof Error ? error.message : 'Invalid camera preview response from backend.',
      );
    }
  }
  async getCameraApplicationStatus(
    token: string,
    siteId: string,
    cameraId: string,
    options?: RequestOptions,
  ): Promise<CameraApplicationStatus> {
    const value = await this.request<unknown>(
      'GET',
      `/sites/${pathId(siteId)}/cameras/${pathId(cameraId)}/application-status`,
      token,
      undefined,
      undefined,
      { ...options, timeoutMs: options?.timeoutMs ?? 3000 },
      { cache: 'no-store', redirect: 'error' },
      MAX_CAMERA_APPLICATION_STATUS_RESPONSE_BYTES,
    );
    return parseScopedCameraApplicationStatus(value, siteId, cameraId);
  }
  renameCamera(token: string, siteId: string, cameraId: string, name: string) {
    return this.request<CameraResponse>(
      'PATCH',
      `/sites/${pathId(siteId)}/cameras/${pathId(cameraId)}`,
      token,
      { name },
    );
  }
  setCameraStatus(
    token: string,
    siteId: string,
    cameraId: string,
    input: CameraMutation & { status: 'ACTIVE' | 'INACTIVE' },
  ) {
    return this.request<CameraResponse>(
      'PATCH',
      `/sites/${pathId(siteId)}/cameras/${pathId(cameraId)}/status`,
      token,
      input,
    );
  }

  createZone(
    token: string,
    siteId: string,
    input: {
      code?: string;
      name: string;
      type: ZoneResponse['type'];
      restrictionPolicy: ZoneResponse['restrictionPolicy'];
      requiredPpe: string[];
    },
  ) {
    return this.request<ZoneResponse>('POST', `/sites/${pathId(siteId)}/zones`, token, input);
  }
  listZones(token: string, siteId: string, options?: PageOptions, requestOptions?: RequestOptions) {
    return this.request<Page<ZoneResponse>>(
      'GET',
      this.listPath(`/sites/${pathId(siteId)}/zones`, options),
      token,
      undefined,
      undefined,
      requestOptions,
    );
  }
  getZone(token: string, siteId: string, zoneId: string) {
    return this.request<ZoneResponse>(
      'GET',
      `/sites/${pathId(siteId)}/zones/${pathId(zoneId)}`,
      token,
    );
  }
  renameZone(token: string, siteId: string, zoneId: string, name: string) {
    return this.request<ZoneResponse>(
      'PATCH',
      `/sites/${pathId(siteId)}/zones/${pathId(zoneId)}`,
      token,
      { name },
    );
  }
  deleteZone(token: string, siteId: string, zoneId: string) {
    return this.request<{ id: string }>(
      'DELETE',
      `/sites/${pathId(siteId)}/zones/${pathId(zoneId)}`,
      token,
    );
  }
  updateZonePolicy(
    token: string,
    siteId: string,
    zoneId: string,
    input: {
      type: ZoneResponse['type'];
      restrictionPolicy: ZoneResponse['restrictionPolicy'];
      requiredPpe: string[];
    },
  ) {
    return this.request<ZoneResponse>(
      'PATCH',
      `/sites/${pathId(siteId)}/zones/${pathId(zoneId)}/policy`,
      token,
      input,
    );
  }

  createRegion(
    token: string,
    siteId: string,
    cameraId: string,
    input: CameraMutation & { zoneId: string; polygon: unknown },
  ) {
    return this.request<RegionMutationResponse>(
      'POST',
      `/sites/${pathId(siteId)}/cameras/${pathId(cameraId)}/regions`,
      token,
      input,
    );
  }
  listRegions(
    token: string,
    siteId: string,
    cameraId: string,
    options?: PageOptions,
    requestOptions?: RequestOptions,
  ) {
    return this.request<Page<RegionResponse>>(
      'GET',
      this.listPath(`/sites/${pathId(siteId)}/cameras/${pathId(cameraId)}/regions`, options),
      token,
      undefined,
      undefined,
      requestOptions,
    );
  }
  getRegion(token: string, siteId: string, cameraId: string, regionId: string) {
    return this.request<RegionResponse>(
      'GET',
      `/sites/${pathId(siteId)}/cameras/${pathId(cameraId)}/regions/${pathId(regionId)}`,
      token,
    );
  }
  updatePolygon(
    token: string,
    siteId: string,
    cameraId: string,
    regionId: string,
    input: CameraMutation & { polygon: unknown },
  ) {
    return this.request<RegionMutationResponse>(
      'PATCH',
      `/sites/${pathId(siteId)}/cameras/${pathId(cameraId)}/regions/${pathId(regionId)}/polygon`,
      token,
      input,
    );
  }
  setRegionActive(
    token: string,
    siteId: string,
    cameraId: string,
    regionId: string,
    input: CameraMutation & { isActive: boolean },
  ) {
    return this.request<RegionMutationResponse>(
      'PATCH',
      `/sites/${pathId(siteId)}/cameras/${pathId(cameraId)}/regions/${pathId(regionId)}/status`,
      token,
      input,
    );
  }

  async createReferenceRegion(
    token: string,
    siteId: string,
    cameraId: string,
    input: CreateReferenceRegionCommand,
    requestOptions?: RequestOptions,
  ): Promise<ReferenceRegionMutationResponse> {
    const body = parseCreateReferenceRegionCommand(input);
    const payload = await this.request<unknown>(
      'POST',
      `/sites/${pathId(siteId)}/cameras/${pathId(cameraId)}/reference-regions`,
      token,
      body,
      undefined,
      requestOptions,
      { cache: 'no-store', redirect: 'error' },
      65536,
    );
    return parseReferenceRegionMutation(payload, body, { cameraId, zoneId: body.zoneId });
  }

  initializePpePolicy(
    token: string,
    siteId: string,
    cameraId: string,
    input: InitializeCameraPpePolicyCommand,
    options?: RequestOptions,
  ) {
    return this.writePpePolicy(
      token,
      siteId,
      cameraId,
      'POST',
      '/initialize',
      parseInitializeCameraPpePolicyCommand(input),
      options,
    );
  }

  updateCameraPpePolicy(
    token: string,
    siteId: string,
    cameraId: string,
    input: CameraPpePolicyChangeCommand,
    options?: RequestOptions,
  ) {
    return this.writePpePolicy(
      token,
      siteId,
      cameraId,
      'PATCH',
      '',
      parseCameraPpePolicyChangeCommand(input),
      options,
    );
  }

  updateRegionPpePolicy(
    token: string,
    siteId: string,
    cameraId: string,
    regionId: string,
    input: RegionPpePolicyChangeCommand,
    options?: RequestOptions,
  ) {
    return this.writePpePolicy(
      token,
      siteId,
      cameraId,
      'PATCH',
      `/regions/${pathId(regionId)}`,
      parseRegionPpePolicyChangeCommand(input),
      options,
    );
  }

  activateRegionWithPpePolicy(
    token: string,
    siteId: string,
    cameraId: string,
    regionId: string,
    input: RegionPpePolicyChangeCommand,
    options?: RequestOptions,
  ) {
    return this.writePpePolicy(
      token,
      siteId,
      cameraId,
      'POST',
      `/regions/${pathId(regionId)}/activate`,
      parseRegionPpePolicyChangeCommand(input),
      options,
    );
  }

  initializePpePolicyV21(
    token: string,
    siteId: string,
    cameraId: string,
    input: InitializeCameraPpePolicyCommandV21,
    options?: RequestOptions,
  ) {
    return this.writePpePolicy(
      token,
      siteId,
      cameraId,
      'POST',
      '/v21/initialize',
      parseInitializeCameraPpePolicyCommandV21(input),
      options,
    );
  }

  updateCameraPpePolicyV21(
    token: string,
    siteId: string,
    cameraId: string,
    input: CameraPpePolicyChangeCommandV21,
    options?: RequestOptions,
  ) {
    return this.writePpePolicy(
      token,
      siteId,
      cameraId,
      'PATCH',
      '/v21',
      parseCameraPpePolicyChangeCommandV21(input),
      options,
    );
  }

  updateRegionPpePolicyV21(
    token: string,
    siteId: string,
    cameraId: string,
    regionId: string,
    input: RegionPpePolicyChangeCommandV21,
    options?: RequestOptions,
  ) {
    return this.writePpePolicy(
      token,
      siteId,
      cameraId,
      'PATCH',
      `/v21/regions/${pathId(regionId)}`,
      parseRegionPpePolicyChangeCommandV21(input),
      options,
    );
  }

  activateRegionWithPpePolicyV21(
    token: string,
    siteId: string,
    cameraId: string,
    regionId: string,
    input: RegionPpePolicyChangeCommandV21,
    options?: RequestOptions,
  ) {
    return this.writePpePolicy(
      token,
      siteId,
      cameraId,
      'POST',
      `/v21/regions/${pathId(regionId)}/activate`,
      parseRegionPpePolicyChangeCommandV21(input),
      options,
    );
  }

  private async writePpePolicy(
    token: string,
    siteId: string,
    cameraId: string,
    method: 'POST' | 'PATCH',
    suffix: string,
    command:
      | RegionPpePolicyChangeCommand
      | InitializeCameraPpePolicyCommand
      | RegionPpePolicyChangeCommandV21
      | InitializeCameraPpePolicyCommandV21
      | null,
    options?: RequestOptions,
  ): Promise<PpePolicySaveReceipt> {
    if (!command || command.expectedConfigurationVersion >= Number.MAX_SAFE_INTEGER) {
      throw new TypeError('Invalid PPE policy command.');
    }
    const receipt = await this.request<PpePolicySaveReceipt | null>(
      method,
      `/sites/${pathId(siteId)}/cameras/${pathId(cameraId)}/ppe-policy${suffix}`,
      token,
      command,
      undefined,
      options,
      { cache: 'no-store', redirect: 'error' },
      65536,
    );
    if (
      !receipt ||
      receipt.commandId !== command.commandId ||
      receipt.cameraId !== cameraId.toLowerCase() ||
      receipt.configurationVersion !== command.expectedConfigurationVersion + 1 ||
      !Number.isSafeInteger(receipt.viewRevision) ||
      receipt.viewRevision < 1 ||
      typeof receipt.bundleSha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(receipt.bundleSha256) ||
      typeof receipt.replayed !== 'boolean'
    ) {
      throw new ApiError('invalid-response', 'Backend returned invalid PPE policy receipt.');
    }
    const { commandId, configurationVersion, viewRevision, bundleSha256, replayed } = receipt;
    return {
      cameraId: receipt.cameraId,
      commandId,
      configurationVersion,
      viewRevision,
      bundleSha256,
      replayed,
    };
  }

  async readSavedPpePolicy(
    token: string,
    siteId: string,
    cameraId: string,
    regionId: string | null = null,
    requestOptions?: RequestOptions,
  ): Promise<SavedPpePolicy> {
    const suffix = regionId === null ? '' : `/regions/${pathId(regionId)}`;
    const result = await this.request<SavedPpePolicy | null>(
      'GET',
      `/sites/${pathId(siteId)}/cameras/${pathId(cameraId)}/ppe-policy${suffix}`,
      token,
      undefined,
      undefined,
      requestOptions,
      { cache: 'no-store', redirect: 'error' },
      65536,
    );
    const policy =
      regionId === null
        ? parseCameraPpePolicy(result?.policy)
        : parseRegionPpePolicy(result?.policy);
    if (
      !result ||
      result.cameraId !== cameraId.toLowerCase() ||
      result.regionId !== (regionId?.toLowerCase() ?? null) ||
      !Number.isSafeInteger(result.configurationVersion) ||
      result.configurationVersion < 1 ||
      (result.policy === null
        ? result.savedRevision !== null
        : !policy ||
          result.savedRevision === null ||
          !Number.isSafeInteger(result.savedRevision) ||
          result.savedRevision < 1 ||
          result.savedRevision > result.configurationVersion)
    ) {
      throw new ApiError('invalid-response', 'Backend returned invalid saved PPE policy.');
    }
    return { ...result, policy };
  }

  async readSavedPpePolicyV21(
    token: string,
    siteId: string,
    cameraId: string,
    regionId: string | null = null,
    requestOptions?: RequestOptions,
  ): Promise<SavedPpePolicyV21> {
    const suffix = regionId === null ? '' : `/regions/${pathId(regionId)}`;
    const result = await this.request<SavedPpePolicyV21 | null>(
      'GET',
      `/sites/${pathId(siteId)}/cameras/${pathId(cameraId)}/ppe-policy/v21${suffix}`,
      token,
      undefined,
      undefined,
      requestOptions,
      { cache: 'no-store', redirect: 'error' },
      65536,
    );
    const policy =
      regionId === null
        ? parseCameraPpePolicyV21(result?.policy)
        : parseRegionPpePolicyV21(result?.policy);
    if (
      !result ||
      result.cameraId !== cameraId.toLowerCase() ||
      result.regionId !== (regionId?.toLowerCase() ?? null) ||
      !Number.isSafeInteger(result.configurationVersion) ||
      result.configurationVersion < 1 ||
      (result.policy === null
        ? result.savedRevision !== null
        : !policy ||
          result.savedRevision === null ||
          !Number.isSafeInteger(result.savedRevision) ||
          result.savedRevision < 1 ||
          result.savedRevision > result.configurationVersion)
    ) {
      throw new ApiError('invalid-response', 'Backend returned invalid saved PPE policy.');
    }
    return { ...result, policy };
  }

  async createPolicyReferenceRegion(
    token: string,
    siteId: string,
    cameraId: string,
    input: CreatePolicyReferenceRegionCommand,
    requestOptions?: RequestOptions,
  ): Promise<ReferenceRegionMutationResponse> {
    const body = parseCreatePolicyReferenceRegionCommand(input);
    const payload = await this.request<unknown>(
      'POST',
      `/sites/${pathId(siteId)}/cameras/${pathId(cameraId)}/ppe-policy/reference-regions`,
      token,
      body,
      undefined,
      requestOptions,
      { cache: 'no-store', redirect: 'error' },
      65536,
    );
    return parseReferenceRegionMutation(payload, body, { cameraId, zoneId: body.zoneId });
  }

  async updateReferencePolygon(
    token: string,
    siteId: string,
    cameraId: string,
    regionId: string,
    input: UpdateReferenceRegionPolygonCommand,
    requestOptions?: RequestOptions,
  ): Promise<ReferenceRegionMutationResponse> {
    const body = parseUpdateReferenceRegionPolygonCommand(input);
    const payload = await this.request<unknown>(
      'PATCH',
      `/sites/${pathId(siteId)}/cameras/${pathId(cameraId)}/regions/${pathId(regionId)}/reference-polygon`,
      token,
      body,
      undefined,
      requestOptions,
      { cache: 'no-store', redirect: 'error' },
      65536,
    );
    return parseReferenceRegionMutation(payload, body, { cameraId, regionId });
  }

  // Workforce / MF07 Endpoints
  contractorParticipationOptions(token: string, siteId: string) {
    return this.request<{
      items: Array<Pick<ContractorResponse, 'id' | 'code' | 'name' | 'isActive'>>;
    }>('GET', `/sites/${pathId(siteId)}/contractor-participation-options`, token);
  }

  listContractors(token: string, siteId: string, options?: PageOptions) {
    return this.request<Page<ContractorResponse>>(
      'GET',
      this.listPath(`/sites/${pathId(siteId)}/contractors`, options),
      token,
    );
  }
  listContractorRepresentativeAssignments(token: string, siteId: string, options?: PageOptions) {
    return this.request<Page<ContractorRepresentativeAssignmentResponse>>(
      'GET',
      this.listPath(`/sites/${pathId(siteId)}/contractor-representative-assignments`, options),
      token,
    );
  }
  assignContractorRepresentative(
    token: string,
    siteId: string,
    contractorId: string,
    input: { userId: string },
  ) {
    return this.request<{
      id: string;
      siteId: string;
      contractorId: string;
      userId: string;
      createdAt: string;
    }>(
      'POST',
      `/sites/${pathId(siteId)}/contractors/${pathId(contractorId)}/representatives`,
      token,
      input,
    );
  }
  listCoworkers(token: string, siteId: string, options?: PageOptions) {
    return this.request<Page<WorkerResponse>>(
      'GET',
      this.listPath(`/sites/${pathId(siteId)}/workers/coworkers`, options),
      token,
    );
  }
  createShift(
    token: string,
    siteId: string,
    input: Pick<
      ShiftResponse,
      'name' | 'startsAt' | 'endsAt' | 'timezone' | 'breakStartsAt' | 'breakEndsAt'
    > & {
      allowedExitMinutes?: number;
      maxExitCount?: number;
    },
  ) {
    return this.request<ShiftResponse>('POST', `/sites/${pathId(siteId)}/shifts`, token, input);
  }
  assignShiftToContractor(
    token: string,
    siteId: string,
    shiftId: string,
    input: { contractorId: string },
  ) {
    return this.request<ContractorShiftAssignmentResponse>(
      'POST',
      `/sites/${pathId(siteId)}/shifts/${pathId(shiftId)}/contractors`,
      token,
      input,
    );
  }
  listShiftContractorAssignments(token: string, siteId: string, options?: PageOptions) {
    return this.request<Page<ContractorShiftAssignmentResponse>>(
      'GET',
      this.listPath(`/sites/${pathId(siteId)}/shift-contractor-assignments`, options),
      token,
    );
  }
  listShifts(token: string, siteId: string, options?: PageOptions) {
    return this.request<Page<ShiftResponse>>(
      'GET',
      this.listPath(`/sites/${pathId(siteId)}/shifts`, options),
      token,
    );
  }
  archiveShift(token: string, siteId: string, shiftId: string) {
    return this.request<ShiftResponse>(
      'POST',
      `/sites/${pathId(siteId)}/shifts/${pathId(shiftId)}/archive`,
      token,
    );
  }
  deleteShift(token: string, siteId: string, shiftId: string) {
    return this.request<void>(
      'DELETE',
      `/sites/${pathId(siteId)}/shifts/${pathId(shiftId)}`,
      token,
    );
  }
  createScheduleVersion(
    token: string,
    siteId: string,
    input: { effectiveFrom: string; effectiveUntil?: string },
  ) {
    return this.request<ScheduleVersionResponse>(
      'POST',
      `/sites/${pathId(siteId)}/schedule-versions`,
      token,
      input,
    );
  }
  listScheduleVersions(token: string, siteId: string, options?: PageOptions) {
    return this.request<Page<ScheduleVersionResponse>>(
      'GET',
      this.listPath(`/sites/${pathId(siteId)}/schedule-versions`, options),
      token,
    );
  }
  createWorkerSchedule(
    token: string,
    siteId: string,
    scheduleVersionId: string,
    input: { workerId: string; shiftId: string; workDate: string; isActive?: boolean },
  ) {
    return this.request<WorkerScheduleResponse>(
      'POST',
      `/sites/${pathId(siteId)}/schedule-versions/${pathId(scheduleVersionId)}/worker-schedules`,
      token,
      input,
    );
  }
  previewScheduleAssignment(token: string, siteId: string, input: ScheduleAssignmentInput) {
    return this.request<ScheduleAssignmentPreview>(
      'POST',
      `/sites/${pathId(siteId)}/schedule-assignments/preview`,
      token,
      input,
    );
  }
  createScheduleAssignment(token: string, siteId: string, input: CreateScheduleAssignmentCommand) {
    return this.request<ScheduleAssignmentBatchResponse>(
      'POST',
      `/sites/${pathId(siteId)}/schedule-assignments`,
      token,
      input,
    );
  }
  listScheduleAssignments(
    token: string,
    siteId: string,
    contractorId: string,
    options: PageOptions = {},
  ) {
    return this.request<Page<ScheduleAssignmentBatchResponse>>(
      'GET',
      this.listPath(`/sites/${pathId(siteId)}/schedule-assignments`, { ...options, contractorId }),
      token,
    );
  }
  contractorTeamCalendar(token: string, siteId: string, input: ContractorTeamCalendarQuery) {
    return this.request<ContractorTeamCalendarResponse>(
      'GET',
      this.listPath(`/sites/${pathId(siteId)}/schedule-assignments/calendar`, { ...input }),
      token,
    );
  }
  changeScheduleAssignment(
    token: string,
    siteId: string,
    id: string,
    input: ChangeScheduleAssignmentCommand,
  ) {
    return this.request<ScheduleAssignmentChangeResponse>(
      'POST',
      `/sites/${pathId(siteId)}/schedule-assignments/${pathId(id)}/change`,
      token,
      input,
    );
  }
  listWorkerSchedules(token: string, siteId: string, options?: WorkerScheduleListOptions) {
    return this.request<Page<WorkerScheduleResponse>>(
      'GET',
      this.listPath(`/sites/${pathId(siteId)}/worker-schedules`, options),
      token,
    );
  }
  listEligibleShifts(token: string, siteId: string, workerScheduleId: string) {
    return this.request<EligibleShiftListResponse>(
      'GET',
      `/sites/${pathId(siteId)}/worker-schedules/${pathId(workerScheduleId)}/eligible-shifts`,
      token,
    );
  }
  listSwapCandidates(token: string, siteId: string, workerScheduleId: string) {
    return this.request<SwapCandidateListResponse>(
      'GET',
      `/sites/${pathId(siteId)}/worker-schedules/${pathId(workerScheduleId)}/swap-candidates`,
      token,
    );
  }

  // Scheduling Workflow
  listShiftChangeRequests(token: string, siteId: string, options?: PageOptions) {
    return this.request<Page<ShiftChangeRequestResponse>>(
      'GET',
      this.listPath(`/sites/${pathId(siteId)}/shift-change-requests`, options),
      token,
    );
  }
  listShiftSwapRequests(token: string, siteId: string, options?: PageOptions) {
    return this.request<Page<ShiftSwapRequestResponse>>(
      'GET',
      this.listPath(`/sites/${pathId(siteId)}/shift-swap-requests`, options),
      token,
    );
  }
  listAbsenceRequests(token: string, siteId: string, options?: PageOptions) {
    return this.request<Page<AbsenceRequestResponse>>(
      'GET',
      this.listPath(`/sites/${pathId(siteId)}/absence-requests`, options),
      token,
    );
  }

  // --- Shift Change Request Mutations ---
  createShiftChangeRequest(
    token: string,
    siteId: string,
    input: {
      workerScheduleId: string;
      toShiftId: string;
      reason: string;
    },
  ) {
    return this.request<ShiftChangeRequestResponse>(
      'POST',
      `/sites/${pathId(siteId)}/shift-change-requests`,
      token,
      input,
    );
  }
  approveShiftChangeRequest(token: string, siteId: string, requestId: string) {
    return this.request<ShiftChangeRequestResponse>(
      'PATCH',
      `/sites/${pathId(siteId)}/shift-change-requests/${pathId(requestId)}/approve`,
      token,
    );
  }
  rejectShiftChangeRequest(
    token: string,
    siteId: string,
    requestId: string,
    input: { reason: string },
  ) {
    return this.request<ShiftChangeRequestResponse>(
      'PATCH',
      `/sites/${pathId(siteId)}/shift-change-requests/${pathId(requestId)}/reject`,
      token,
      input,
    );
  }

  // --- Shift Swap Request Mutations ---
  createShiftSwapRequest(
    token: string,
    siteId: string,
    input: {
      requesterWorkerScheduleId: string;
      coworkerWorkerScheduleId: string;
      reason: string;
    },
  ) {
    return this.request<ShiftSwapRequestResponse>(
      'POST',
      `/sites/${pathId(siteId)}/shift-swap-requests`,
      token,
      input,
    );
  }
  confirmShiftSwapRequest(token: string, siteId: string, requestId: string) {
    return this.request<ShiftSwapRequestResponse>(
      'PATCH',
      `/sites/${pathId(siteId)}/shift-swap-requests/${pathId(requestId)}/confirm`,
      token,
    );
  }
  declineShiftSwapRequest(
    token: string,
    siteId: string,
    requestId: string,
    input: { reason: string },
  ) {
    return this.request<ShiftSwapRequestResponse>(
      'PATCH',
      `/sites/${pathId(siteId)}/shift-swap-requests/${pathId(requestId)}/decline`,
      token,
      input,
    );
  }
  approveShiftSwapRequest(token: string, siteId: string, requestId: string) {
    return this.request<ShiftSwapRequestResponse>(
      'PATCH',
      `/sites/${pathId(siteId)}/shift-swap-requests/${pathId(requestId)}/approve`,
      token,
    );
  }
  rejectShiftSwapRequest(
    token: string,
    siteId: string,
    requestId: string,
    input: { reason: string },
  ) {
    return this.request<ShiftSwapRequestResponse>(
      'PATCH',
      `/sites/${pathId(siteId)}/shift-swap-requests/${pathId(requestId)}/reject`,
      token,
      input,
    );
  }

  // --- Absence Request Mutations ---
  createAbsenceRequest(
    token: string,
    siteId: string,
    input: {
      workerScheduleId: string;
      reason: string;
      replacementWorkerId?: string;
      noticeType?: 'PLANNED' | 'EMERGENCY';
    },
  ) {
    return this.request<AbsenceRequestResponse>(
      'POST',
      `/sites/${pathId(siteId)}/absence-requests`,
      token,
      input,
    );
  }
  approveAbsenceRequest(token: string, siteId: string, requestId: string) {
    return this.request<AbsenceRequestResponse>(
      'PATCH',
      `/sites/${pathId(siteId)}/absence-requests/${pathId(requestId)}/approve`,
      token,
    );
  }
  rejectAbsenceRequest(
    token: string,
    siteId: string,
    requestId: string,
    input: { reason: string },
  ) {
    return this.request<AbsenceRequestResponse>(
      'PATCH',
      `/sites/${pathId(siteId)}/absence-requests/${pathId(requestId)}/reject`,
      token,
      input,
    );
  }

  private identitySubjectsPath(siteId: string, alertId: string, eventId: string) {
    return `/sites/${pathId(siteId)}/safety-alerts/${pathId(alertId)}/detections/${pathId(eventId)}/identity-subjects`;
  }

  private sameScopeId(actual: string, expected: string) {
    return actual.toLowerCase() === expected.toLowerCase();
  }

  private matchesIdentityCommand(
    decision: ObservationIdentityMutationResponse['recordedDecision'],
    eventId: string,
    personObservationIndex: number,
    input: ObservationIdentityDecisionCommand,
  ) {
    const evidenceMatches =
      input.action === 'CLEAR'
        ? decision.action === 'CLEAR' &&
          decision.workerId === null &&
          decision.evidenceIndex === null &&
          decision.evidenceSha256 === null
        : decision.action === 'RESOLVE' &&
          decision.workerId !== null &&
          this.sameScopeId(decision.workerId, input.workerId) &&
          decision.evidenceIndex === input.evidenceIndex &&
          decision.evidenceSha256 === input.expectedEvidenceSha256;
    return (
      this.sameScopeId(decision.id, input.commandId) &&
      decision.revision === input.expectedRevision + 1 &&
      decision.reason === input.reason.trim() &&
      decision.subjectRef.payloadHash === input.expectedEventHash &&
      this.sameScopeId(decision.subjectRef.eventId, eventId) &&
      decision.subjectRef.personObservationIndex === personObservationIndex &&
      evidenceMatches
    );
  }

  private parsedIdentity<T>(value: T | undefined): T {
    if (value === undefined) {
      throw new ApiError('invalid-response', 'Backend returned an invalid identity response.');
    }
    return value;
  }

  getObservationIdentityContext(
    token: string,
    siteId: string,
    alertId: string,
    eventId: string,
    options?: RequestOptions,
  ): Promise<ObservationIdentityContextResponse> {
    return this.request<unknown>(
      'GET',
      this.identitySubjectsPath(siteId, alertId, eventId),
      token,
      undefined,
      undefined,
      options,
    ).then((payload) => {
      const context = parseObservationIdentityContextResponse(payload);
      if (!context || !this.sameScopeId(context.eventId, eventId)) {
        throw new ApiError('invalid-response', 'Backend returned an invalid identity response.');
      }
      return context;
    });
  }

  listObservationIdentityWorkers(
    token: string,
    siteId: string,
    alertId: string,
    eventId: string,
    offset: number,
    limit: number,
    options?: RequestOptions,
  ): Promise<{ items: ObservationIdentityWorkerResponse[]; total: number }> {
    return this.request<unknown>(
      'GET',
      this.listPath(`${this.identitySubjectsPath(siteId, alertId, eventId)}/workers`, {
        offset,
        limit,
      }),
      token,
      undefined,
      undefined,
      options,
    ).then((payload) => this.parsedIdentity(parseObservationIdentityWorkerPage(payload, siteId)));
  }

  listObservationIdentityDecisions(
    token: string,
    siteId: string,
    alertId: string,
    eventId: string,
    personObservationIndex: number,
    offset: number,
    limit: number,
    options?: RequestOptions,
  ): Promise<{ items: ObservationIdentityMutationResponse['recordedDecision'][]; total: number }> {
    return this.request<unknown>(
      'GET',
      this.listPath(
        `${this.identitySubjectsPath(siteId, alertId, eventId)}/${pathId(String(personObservationIndex))}/decisions`,
        { offset, limit },
      ),
      token,
      undefined,
      undefined,
      options,
    ).then((payload) => {
      const page = parseObservationIdentityDecisionPage(payload);
      if (
        !page ||
        page.items.some(
          (item) =>
            !this.sameScopeId(item.subjectRef.eventId, eventId) ||
            item.subjectRef.personObservationIndex !== personObservationIndex,
        )
      ) {
        throw new ApiError('invalid-response', 'Backend returned an invalid identity response.');
      }
      return page;
    });
  }

  decideObservationIdentity(
    token: string,
    siteId: string,
    alertId: string,
    eventId: string,
    personObservationIndex: number,
    input: ObservationIdentityDecisionCommand,
    options?: RequestOptions,
  ): Promise<ObservationIdentityMutationResponse> {
    return this.request<unknown>(
      'POST',
      `${this.identitySubjectsPath(siteId, alertId, eventId)}/${pathId(String(personObservationIndex))}/decisions`,
      token,
      input,
      undefined,
      options,
    ).then((payload) => {
      const mutation = parseObservationIdentityMutationResponse(payload);
      if (
        !mutation ||
        !this.matchesIdentityCommand(
          mutation.recordedDecision,
          eventId,
          personObservationIndex,
          input,
        )
      ) {
        throw new ApiError('invalid-response', 'Backend returned an invalid identity response.');
      }
      return mutation;
    });
  }
}
import type {
  WorkerDocumentKind,
  SaveWorkerOnboardingDraftCommand,
  WorkerIdentityUpdateCommand,
  WorkerOnboardingBatchItem,
  WorkerOnboardingBatchResult,
  WorkerOnboardingDraft,
  WorkerDocumentResponse,
  WorkerComplianceResponse,
  ReviewWorkerDocumentCommand,
} from '@smartsite/contracts';
import type {
  CameraConfigurationImageResponse,
  CameraConfigurationReferenceResponse,
} from '@smartsite/contracts/camera-configuration-image';
import {
  MAX_CONFIGURATION_IMAGE_RESPONSE_BYTES,
  MAX_CONFIGURATION_REFERENCE_RESPONSE_BYTES,
  readBoundedResponseJson,
  discardAbortedResponse,
  discardResponseBody,
  parseScopedCameraConfigurationImage,
  parseScopedCameraConfigurationReference,
} from './camera-configuration-response';
import { parsePreviewCameraPage } from './preview-camera-page';
import { captureSessionScopes, dispatchSessionExpired } from './session-expiry';
import {
  processCameraMediaNdjsonStream,
  resolveStreamOverlayMetadataVersion,
  type CameraVideoStreamOptions,
} from './camera-media-stream';
import {
  buildCameraPreviewWebSocketAuthenticationPayload,
  buildCameraPreviewWebSocketUrl,
  openCameraPreviewWebSocketStream,
} from './camera-preview-websocket-stream';
import {
  parseCameraPreviewResponse,
  type CameraMediaFrame,
  type CameraPreviewResponse,
} from '@smartsite/contracts/camera-preview';

export const MAX_RECORDED_VIDEO_BYTES = 2_000_000;
export interface RecordedCameraVideoOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  expectedCameraExternalId?: string;
}

export async function readRecordedCameraVideo(
  token: string,
  siteId: string,
  cameraId: string,
  options: RecordedCameraVideoOptions | undefined,
  client: SmartSiteManagementClient,
): Promise<Blob> {
  if (!client) throw new TypeError('A configured management client is required.');
  return client.readRecordedCameraVideo(token, siteId, cameraId, options);
}
import type {
  ScheduleTeamAttendanceResponse,
  SubmitTeamAttendanceCommand,
  SetTeamLeaderCommand,
} from '@smartsite/contracts';
import type { ContractorTeamCalendarQuery } from '@smartsite/contracts';
import type { ContractorTeamCalendarResponse } from '@smartsite/contracts';
import type { GateQrSessionReason } from '@smartsite/contracts';
