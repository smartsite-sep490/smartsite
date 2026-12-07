import {
  ApiError,
  parseBackendErrorEnvelope,
  type BackendErrorEnvelope,
  type RequestOptions,
} from './errors';
export * from './errors';
export type { ConfirmAttendanceAbsenceCommand } from '@smartsite/contracts';
export type { ConfirmAttendanceZoneHoursCommand } from '@smartsite/contracts';
export type {
  RegisterMobilePushCommand,
  RemoveMobilePushCommand,
  MobilePushSettingsResponse,
} from '@smartsite/contracts';
export type {
  RequestPasswordResetCommand,
  ConfirmPasswordResetCommand,
  SetAccountEmailCommand,
  VerifyAccountEmailCommand,
  AccountEmailChallengeResponse,
} from '@smartsite/contracts';
export type BackendHealth = { status: 'ok'; service: 'smartsite-backend' };
export type {
  AttendanceReportQuery,
  AttendanceWorkersQuery,
  AttendanceReportStatus,
  AttendanceReportMetrics,
  AttendanceReportDay,
  AttendanceWorkerReport,
  AttendanceWorkersResponse,
  AttendanceSummaryResponse,
} from '@smartsite/contracts';
export { SmartSiteManagementClient } from './management';
export type {
  ManagementSession,
  SavedPpePolicy,
  SavedPpePolicyV21,
  PpePolicySaveReceipt,
} from './management';
export type { NativeUploadFile, UploadFile } from './management';
export type { SafetyAlertListOptions, ZoneEntryDecisionListOptions } from './management';
export type { SafetyIdentificationRetrospectiveAssessment } from '@smartsite/contracts/safety-identification';
export type {
  ObservationIdentityContextResponse,
  ObservationIdentityDecisionCommand,
  ObservationIdentityDecisionResponse,
  ObservationIdentityMutationResponse,
  ObservationIdentityWorkerResponse,
} from '@smartsite/contracts/management';
export type {
  AccountResponse,
  ContractorWorkerAccountOptionsResponse,
  WorkerProfileSnapshot,
  UpdateContractorWorkerCommand,
  LoginResponse,
  Page,
  SafetyAlertDetailResponse,
  SafetyAlertDetectionResponse,
  SafetyAlertResponse,
  SafetyAlertStatus,
  SafetyAlertReviewTargetStatus,
  SafetyAlertReviewResponse,
  SafetyAlertReviewMutationResponse,
  SafetyAlertType,
  SiteResponse,
  WorkerResponse,
  ContractorResponse,
  ContractorParticipationResponse,
  ContractorRepresentativeGrantResponse,
  WorkerSiteZoneAssignmentResponse,
  WorkerSiteZoneAssignmentStatus,
  FaceEnrollmentSessionResponse,
  FaceEnrollmentSessionStatus,
  FaceProfileResponse,
  WorkerFaceStatusResponse,
  ZoneResponse,
  ZoneAccessEffect,
  ZoneAccessGrantResponse,
  ZoneEntryDecisionStatus,
  ZoneEntryDecisionResponse,
  ContractorRepresentativeAssignmentResponse,
  ShiftResponse,
  ContractorShiftAssignmentResponse,
  ScheduleVersionResponse,
  WorkerScheduleResponse,
  EligibleShiftResponse,
  EligibleShiftListResponse,
  SwapCandidateShiftResponse,
  SwapCandidateResponse,
  SwapCandidateListResponse,
  SchedulingRequestStatus,
  SchedulingNotificationEvent,
  SchedulingNotificationTarget,
  PpeAlertNotificationEvent,
  PpeAlertNotificationMetadata,
  SafetyAlertNotificationTarget,
  UserNotificationResponse,
  UserNotificationListResponse,
  NotificationReadResponse,
  NotificationDeleteReadResponse,
  NotificationDeleteResponse,
  ShiftChangeRequestResponse,
  ShiftSwapRequestResponse,
  ShiftRequestListOptions,
  ShiftRequestListResponse,
  ShiftRequestResponse,
  AbsenceRequestResponse,
} from '@smartsite/contracts';
/** baseUrl is the backend origin (or reverse-proxy prefix), without /api/v1. */
export async function getBackendHealth(
  baseUrl: string,
  { signal, timeoutMs = 8_000 }: RequestOptions = {},
): Promise<BackendHealth> {
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  if (signal?.aborted) controller.abort();
  let timedOut = false;
  const timeout = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    const response = await fetch(`${baseUrl.replace(/\/+$/, '')}/api/v1/health/live`, {
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    });
    const body = await response.text();
    if (!response.ok) {
      let backendError: BackendErrorEnvelope | undefined;
      try {
        backendError = parseBackendErrorEnvelope(JSON.parse(body), response.status);
      } catch {
        // A proxy or upstream may return HTML or malformed JSON; never surface it to callers.
      }
      throw new ApiError(
        'http',
        backendError?.message ?? `Backend returned HTTP ${response.status}.`,
        response.status,
        backendError,
      );
    }
    let data: unknown;
    try {
      data = JSON.parse(body);
    } catch {
      throw new ApiError('invalid-response', 'Backend returned an invalid health response.');
    }
    if (
      typeof data !== 'object' ||
      data === null ||
      !('status' in data) ||
      data.status !== 'ok' ||
      !('service' in data) ||
      data.service !== 'smartsite-backend'
    ) {
      throw new ApiError('invalid-response', 'Backend returned an invalid health response.');
    }
    return { status: 'ok', service: 'smartsite-backend' };
  } catch (error) {
    if (signal?.aborted) throw new ApiError('cancelled', 'Request cancelled.');
    if (timedOut) throw new ApiError('timeout', 'Backend request timed out.');
    if (error instanceof ApiError) throw error;
    throw new ApiError('network', 'Could not connect to the backend.');
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', onAbort);
  }
}
export type * from '@smartsite/contracts';
export {
  healthCertificateExpiry,
  isWorkerDocumentDate,
} from '@smartsite/contracts/worker-document-dates';
export type {
  WorkerDocumentKind,
  WorkerDocumentStatus,
  WorkerDocumentResponse,
  WorkerComplianceStatus,
  WorkerComplianceResponse,
  ReviewWorkerDocumentCommand,
} from '@smartsite/contracts';
export type { WorkerIdentityImageResponse } from '@smartsite/contracts';

export type {
  SafetyEpisode,
  SafetyEpisodeSummary,
  SafetyEpisodeFinding,
  SafetyEpisodeEvidenceRef,
  SafetyEpisodePage,
  SafetyEpisodeListOptions,
  SafetyEpisodeInboxItem,
  SafetyEpisodeInboxPage,
  SafetyEpisodeInboxOptions,
  SafetyEpisodeReadCommand,
  SafetyEpisodeReadResponse,
} from '@smartsite/contracts';
export type {
  CameraConfigurationImageResponse,
  CameraConfigurationImageReference,
  CameraConfigurationReferenceResponse,
} from '@smartsite/contracts/camera-configuration-image';
export { registerSessionCredential, unregisterSessionCredential } from './session-expiry';
export { MAX_CAMERA_APPLICATION_STATUS_RESPONSE_BYTES } from './camera-configuration-response';
export type { CameraApplicationStatus } from '@smartsite/contracts/camera-application-status';

export {
  LEAVE_NOTICE_HOURS,
  timeRequestTimingIssue,
  TIME_REQUEST_TIMING_MESSAGES,
} from '@smartsite/contracts/leave-notice';
export { scheduledShiftWindow } from '@smartsite/contracts/scheduled-shift';
export type { LeaveNoticeType, TimeRequestTimingIssue } from '@smartsite/contracts/leave-notice';

export type {
  GateResponse,
  GatePageResponse,
  GateSourceResponse,
  GateStatus,
  CreateGateCommand,
  UpdateGateCommand,
  PublicGateResponse,
} from '@smartsite/contracts';
export type { TrackedEpisodeMediaResult } from './tracked-episode-media-response';
export { readRecordedCameraVideo, MAX_RECORDED_VIDEO_BYTES } from './management';
export type { RecordedCameraVideoOptions } from './management';
export type {
  CameraMediaFrame,
  CameraOverlayMetadataFrame,
  CameraOverlayMetadataVersion,
  CameraMediaStreamPacket,
} from '@smartsite/contracts/camera-preview';
export { CAMERA_OVERLAY_METADATA_VERSION } from '@smartsite/contracts/camera-preview';
export {
  MAX_CAMERA_STREAM_LINE_BYTES,
  MAX_CAMERA_OVERLAY_METADATA_LINE_BYTES,
  createCameraMediaStreamValidationState,
  validateCameraMediaFrameEnvelope,
  validateCameraOverlayMetadataEnvelope,
  processCameraMediaNdjsonStream,
} from './camera-media-stream';
export type {
  CameraVideoStreamTransport,
  CameraPreviewWebSocketLike,
  CameraPreviewWebSocketFactory,
  CameraVideoStreamOptions,
  CameraMediaStreamValidationState,
} from './camera-media-stream';
export {
  MAX_CAMERA_PREVIEW_WS_QUEUE_BYTES,
  buildCameraPreviewWebSocketUrl,
  openCameraPreviewWebSocketStream,
  streamCameraVideoViaWebSocket,
} from './camera-preview-websocket-stream';
export type {
  OpenCameraPreviewWebSocketStreamOptions,
  OpenedCameraPreviewWebSocketStream,
  StreamCameraVideoViaWebSocketOptions,
} from './camera-preview-websocket-stream';

export { isShiftStarted } from '@smartsite/contracts/management';
export type {
  TeamAttendanceStatus,
  ContractorTeamAttendanceQuery,
  ContractorTeamAttendanceResponse,
  TeamAttendanceGateCheck,
  TeamAttendanceMemberResponse,
  ScheduleTeamAttendanceResponse,
  SubmitTeamAttendanceCommand,
  SetTeamLeaderCommand,
} from '@smartsite/contracts';
export type { ContractorTeamCalendarItem, ContractorTeamCalendarQuery } from '@smartsite/contracts';
export type { ContractorTeamCalendarResponse } from '@smartsite/contracts';

export { cameraSourceClient, SourceSetupError } from './camera-source';
export { browserCameraUplinkClient, BrowserCameraUplinkError } from './browser-camera-uplink';
export type {
  BrowserCameraUplinkClient,
  BrowserCameraUplinkClientErrorCode,
  BrowserCameraUplinkFrameUpload,
  BrowserCameraUplinkStopOptions,
} from './browser-camera-uplink';
export {
  buildBrowserCameraContinuousStreamUrl,
  openBrowserCameraContinuousStream,
  BrowserCameraContinuousStreamError,
} from './browser-camera-continuous-stream';
export type {
  BrowserCameraContinuousStreamErrorCode,
  BrowserCameraContinuousStreamSession,
  BrowserCameraContinuousWebSocketFactory,
  BrowserCameraContinuousWebSocketLike,
  OpenBrowserCameraContinuousStreamOptions,
} from './browser-camera-continuous-stream';
export type { SourceActivationResult } from '@smartsite/contracts';
export type {
  CameraSourceClient,
  CameraSourceKind,
  CameraSourceDraft,
  SourceHost,
  SourceTestResult,
} from './camera-source';

export type {
  SubmitWorkerDocumentsCommand,
  SaveWorkerOnboardingDraftCommand,
  WorkerIdentityUpdateCommand,
  WorkerOnboardingBatchItem,
  WorkerOnboardingBatchResult,
  WorkerOnboardingDraft,
  WorkerDocumentSubmissionResponse,
  WorkerDocumentAiSummary,
} from '@smartsite/contracts';
