import { CameraBrowserUplinkFrame1795824000000 } from './migrations/1795824000000-CameraBrowserUplinkFrame.js';
import { AttendanceAbsenceReview1795651200000 } from './migrations/1795651200000-AttendanceAbsenceReview.js';
import { AttendanceZoneReview1795651200001 } from './migrations/1795651200001-AttendanceZoneReview.js';
import { SecurityBrowserWebcam1795564800000 } from './migrations/1795564800000-SecurityBrowserWebcam.js';
import { WorkerDocumentReviewWorkflow1795478400000 } from './migrations/1795478400000-WorkerDocumentReviewWorkflow.js';
import { WorkerOnboardingBatch1795737600000 } from './migrations/1795737600000-WorkerOnboardingBatch.js';
import { GateRegistry1795046400001 } from './migrations/1795046400001-GateRegistry.js';
import { AutomaticScheduleVersion1795132800000 } from './migrations/1795132800000-AutomaticScheduleVersion.js';
import { WorkerDocumentAiAnalysis1795132800001 } from './migrations/1795132800001-WorkerDocumentAiAnalysis.js';
import { ZoneSoftDeletion1794355200000 } from './migrations/1794355200000-ZoneSoftDeletion.js';
import { SafetyEventRoutes1794873600000 } from './migrations/1794873600000-SafetyEventRoutes.js';
import { SafetyEpisodes1794355200000 } from './migrations/1794355200000-SafetyEpisodes.js';
import { RetireGatePermissions1794960000000 } from './migrations/1794960000000-RetireGatePermissions.js';
import { RetireLegacyAttendance1794960000001 } from './migrations/1794960000001-RetireLegacyAttendance.js';
import { RetireTimesheetReplica1794960000002 } from './migrations/1794960000002-RetireTimesheetReplica.js';
import { MergeVisitorGateEvents1794960000003 } from './migrations/1794960000003-MergeVisitorGateEvents.js';
import { CanonicalSafetyFaceProvenance1794268800000 } from './migrations/1794268800000-CanonicalSafetyFaceProvenance.js';
import { CanonicalMf06Results1794182400000 } from './migrations/1794182400000-CanonicalMf06Results.js';
import { CanonicalMf06Requests1794096000000 } from './migrations/1794096000000-CanonicalMf06Requests.js';
import { ObservationFrameParts1794009600000 } from './migrations/1794009600000-ObservationFrameParts.js';
import { AlertDetectionSubject1793404800000 } from './migrations/1793404800000-AlertDetectionSubject.js';
import { ExpandedPpeNotificationKinds1793145600000 } from './migrations/1793145600000-ExpandedPpeNotificationKinds.js';
import { PpeAlertNotifications1792886400000 } from './migrations/1792886400000-PpeAlertNotifications.js';
import { WorkerQrShortCodes1792454400000 } from './migrations/1792454400000-WorkerQrShortCodes.js';
import { WorkerDocumentIdentityChecks1792627200000 } from './migrations/1792627200000-WorkerDocumentIdentityChecks.js';
import { WorkerDocumentSubmittedExpiry1792713600000 } from './migrations/1792713600000-WorkerDocumentSubmittedExpiry.js';
import { WorkerHealthIssueDate1792800000000 } from './migrations/1792800000000-WorkerHealthIssueDate.js';
import { PreserveManagerNotificationHistory1792368000000 } from './migrations/1792368000000-PreserveManagerNotificationHistory.js';
import { ShiftExitGracePeriod1792281600000 } from './migrations/1792281600000-ShiftExitGracePeriod.js';
import { AttendanceExitNotifications1792281600001 } from './migrations/1792281600001-AttendanceExitNotifications.js';
import { SafetyChecklists1792195200000 } from './migrations/1792195200000-SafetyChecklists.js';
import { SingleSiteManager1791936000000 } from './migrations/1791936000000-SingleSiteManager.js';
import { AttendanceAbsence1792022400000 } from './migrations/1792022400000-AttendanceAbsence.js';
import { TeamZonePermissions1791940000000 } from './migrations/1791940000000-TeamZonePermissions.js';
import { ContractorZoneRegrant1791940000001 } from './migrations/1791940000001-ContractorZoneRegrant.js';
import { SingleTeamZone1791940000002 } from './migrations/1791940000002-SingleTeamZone.js';
import { ShiftArchival1791763200000 } from './migrations/1791763200000-ShiftArchival.js';
import { ShiftBreak1791763200001 } from './migrations/1791763200001-ShiftBreak.js';
import { GateScheduleDenial1791849600000 } from './migrations/1791849600000-GateScheduleDenial.js';
import { ScheduleAssignmentBatches1791849600001 } from './migrations/1791849600001-ScheduleAssignmentBatches.js';
import { ScheduleChangeNotifications1791849600002 } from './migrations/1791849600002-ScheduleChangeNotifications.js';
import { SafetyHandoverNotifications1791590400000 } from './migrations/1791590400000-SafetyHandoverNotifications.js';
import { ContractorTeams1791676800004 } from './migrations/1791676800004-ContractorTeams.js';
import { Mf03AttendanceReconciliation1791676800000 } from './migrations/1791676800000-Mf03AttendanceReconciliation.js';
import { Mf03DailyOpenSessions1791676800001 } from './migrations/1791676800001-Mf03DailyOpenSessions.js';
import { OptionalPasswordChange1791676800002 } from './migrations/1791676800002-OptionalPasswordChange.js';
import { Mf03AttendanceDuplicateReview1791676800003 } from './migrations/1791676800003-AttendanceDuplicateReview.js';
import { WorkerCodeSequence1791676800000 } from './migrations/1791676800000-WorkerCodeSequence.js';
import { Mf08SafetyWorkflow1791000000000 } from './migrations/1791000000000-Mf08SafetyWorkflow.js';
import { IncidentContractorResponsibility1791504000000 } from './migrations/1791504000000-IncidentContractorResponsibility.js';
import { SiteManagerReviewNotifications1792108800000 } from './migrations/1792108800000-SiteManagerReviewNotifications.js';
import type { DataSourceOptions } from 'typeorm';
import { LeaveNotice1795046400000 } from './migrations/1795046400000-LeaveNotice.js';
import { ENTITIES } from './entities/index.js';
import { CameraConfigurationReferences1793491200000 } from './migrations/1793491200000-CameraConfigurationReferences.js';
import { CameraRegionGeometryRevisions1793577600000 } from './migrations/1793577600000-CameraRegionGeometryRevisions.js';
import { ZonePolicyRevisions1794441600000 } from './migrations/1794441600000-ZonePolicyRevisions.js';
import { CameraConfigurationBundles1794528000000 } from './migrations/1794528000000-CameraConfigurationBundles.js';
import { CameraWorkerGenerations1794614400000 } from './migrations/1794614400000-CameraWorkerGenerations.js';
import { QrAccess1791417600000 } from './migrations/1791417600000-QrAccess.js';
import { VisitorRoster1792022400000 } from './migrations/1792022400000-VisitorRoster.js';
import { Mf05Mf06Foundation1789689600000 } from './migrations/1789689600000-Mf05Mf06Foundation.js';
import { CameraRegionConfiguration1790035200000 } from './migrations/1790035200000-CameraRegionConfiguration.js';
import { UserAuthentication1790121600000 } from './migrations/1790121600000-UserAuthentication.js';
import { SafetyAlertReadIndex1790467200000 } from './migrations/1790467200000-SafetyAlertReadIndex.js';
import { ScopedJwtAuthentication1790553600000 } from './migrations/1790553600000-ScopedJwtAuthentication.js';
import { Mf06ZoneAuthorization1790553600000 } from './migrations/1790553600000-Mf06ZoneAuthorization.js';
import { SafetyAlertReviews1790640000000 } from './migrations/1790640000000-SafetyAlertReviews.js';
import { WorkforceTimeScheduling1790726400000 } from './migrations/1790726400000-WorkforceTimeScheduling.js';
import { Mf07WorkforceAccessScope1790812800000 } from './migrations/1790812800000-Mf07WorkforceAccessScope.js';
import { Mf07AbsenceScheduleVersion1790899200000 } from './migrations/1790899200000-Mf07AbsenceScheduleVersion.js';
import { ScheduleVersionUnique1790985600000 } from './migrations/1790985600000-ScheduleVersionUnique.js';
import { AllowMultipleWorkerShiftsPerDay1791072000000 } from './migrations/1791072000000-AllowMultipleWorkerShiftsPerDay.js';
import { ContractorShiftAssignments1791158400000 } from './migrations/1791158400000-ContractorShiftAssignments.js';
import { SchedulingRequestReviewReasons1791244800000 } from './migrations/1791244800000-SchedulingRequestReviewReasons.js';
import { ZoneEntryTrackIdRange1790812800001 } from './migrations/1790812800001-ZoneEntryTrackIdRange.js';
import { ObservationIdentityReview1790899200000 } from './migrations/1790899200000-ObservationIdentityReview.js';
import { IdentityAccessScope1790726400000 } from './migrations/1790726400000-IdentityAccessScope.js';
import { FaceEnrollmentMetadata1790812800000 } from './migrations/1790812800000-FaceEnrollmentMetadata.js';
import { AccountFaceTemplates1790899200000 } from './migrations/1790899200000-AccountFaceTemplates.js';
import { GateAccessLogs1790985600000 } from './migrations/1790985600000-GateAccessLogs.js';
import { WorkerGatePermissions1790992800000 } from './migrations/1790992800000-WorkerGatePermissions.js';
import { Mf07SharedContractorCompatibility1791331200000 } from './migrations/1791331200000-Mf07SharedContractorCompatibility.js';
import { Mf07Notifications1791417600000 } from './migrations/1791417600000-Mf07Notifications.js';
import { ErdVisitorAccess1791504000000 } from './migrations/1791504000000-ErdVisitorAccess.js';
import { ErdGateFlow1791504000001 } from './migrations/1791504000001-ErdGateFlow.js';
import { ErdFaceConsent1791504000002 } from './migrations/1791504000002-ErdFaceConsent.js';
import { ErdZonePermissions1791504000003 } from './migrations/1791504000003-ErdZonePermissions.js';
import { ErdAccessAudit1791504000004 } from './migrations/1791504000004-ErdAccessAudit.js';
import { ErdAttendanceFlow1791504000005 } from './migrations/1791504000005-ErdAttendanceFlow.js';
import { ErdAccessPolicy1791504000006 } from './migrations/1791504000006-ErdAccessPolicy.js';
import { Mf07NotificationDeletion1791504000000 } from './migrations/1791504000000-Mf07NotificationDeletion.js';

export interface DatabaseConnectionConfig {
  DATABASE_URL: string;
  DATABASE_TIMEOUT_MS?: number;
}

import { ChecklistInspectionTiming1795900000000 } from './migrations/1795900000000-ChecklistInspectionTiming.js';

export function buildTypeOrmOptions(config: DatabaseConnectionConfig): DataSourceOptions {
  const timeoutMs = config.DATABASE_TIMEOUT_MS ?? 2000;
  return {
    type: 'postgres',
    url: config.DATABASE_URL,
    synchronize: false,
    migrationsRun: false,
    connectTimeoutMS: timeoutMs,
    entities: [...ENTITIES],
    migrations: [
      ChecklistInspectionTiming1795900000000,
      CameraBrowserUplinkFrame1795824000000,
      MissingRollCallAbsence1795651200004,
      DirectWorkerQrSession1795651200003,
      AttendanceMultipleShifts1795651200002,
      AttendanceAbsenceReview1795651200000,
      AttendanceZoneReview1795651200001,
      SecurityBrowserWebcam1795564800000,
      WorkerDocumentReviewWorkflow1795478400000,
      WorkerOnboardingBatch1795737600000,
      GateRegistry1795046400001,
      WorkerDocumentAiAnalysis1795132800001,
      AutomaticScheduleVersion1795132800000,
      TeamAttendance1795219200000,
      MobileAttendanceCompletion1795305600000,
      AccountEmailRecovery1795392000000,
      MobilePushDelivery1795478400000,
      LeaveNotice1795046400000,
      ZonePolicyRevisions1794441600000,
      CameraConfigurationBundles1794528000000,
      CameraWorkerGenerations1794614400000,
      ZoneSoftDeletion1794355200000,
      SafetyEventRoutes1794873600000,
      SafetyEpisodes1794355200000,
      RetireGatePermissions1794960000000,
      RetireLegacyAttendance1794960000001,
      RetireTimesheetReplica1794960000002,
      MergeVisitorGateEvents1794960000003,
      CanonicalSafetyFaceProvenance1794268800000,
      CanonicalMf06Results1794182400000,
      CanonicalMf06Requests1794096000000,
      ObservationFrameParts1794009600000,
      CameraConfigurationReferences1793491200000,
      CameraRegionGeometryRevisions1793577600000,
      PpeAlertNotifications1792886400000,
      ExpandedPpeNotificationKinds1793145600000,
      AlertDetectionSubject1793404800000,
      WorkerHealthIssueDate1792800000000,
      WorkerDocumentSubmittedExpiry1792713600000,
      WorkerDocumentIdentityChecks1792627200000,
      WorkerDocuments1792540800000,
      WorkerQrShortCodes1792454400000,
      PreserveManagerNotificationHistory1792368000000,
      ShiftExitGracePeriod1792281600000,
      AttendanceExitNotifications1792281600001,
      SafetyChecklists1792195200000,
      SingleSiteManager1791936000000,
      AttendanceAbsence1792022400000,
      TeamZonePermissions1791940000000,
      ContractorZoneRegrant1791940000001,
      SingleTeamZone1791940000002,
      ShiftArchival1791763200000,
      ShiftBreak1791763200001,
      GateScheduleDenial1791849600000,
      ScheduleAssignmentBatches1791849600001,
      ScheduleChangeNotifications1791849600002,
      SafetyHandoverNotifications1791590400000,
      ContractorTeams1791676800004,
      Mf03AttendanceReconciliation1791676800000,
      Mf03DailyOpenSessions1791676800001,
      OptionalPasswordChange1791676800002,
      Mf03AttendanceDuplicateReview1791676800003,
      WorkerCodeSequence1791676800000,
      Mf08SafetyWorkflow1791000000000,
      IncidentContractorResponsibility1791504000000,
      SiteManagerReviewNotifications1792108800000,
      QrAccess1791417600000,
      VisitorRoster1792022400000,
      Mf05Mf06Foundation1789689600000,
      CameraRegionConfiguration1790035200000,
      UserAuthentication1790121600000,
      SafetyAlertReadIndex1790467200000,
      ScopedJwtAuthentication1790553600000,
      Mf06ZoneAuthorization1790553600000,
      SafetyAlertReviews1790640000000,
      WorkforceTimeScheduling1790726400000,
      Mf07WorkforceAccessScope1790812800000,
      Mf07AbsenceScheduleVersion1790899200000,
      ScheduleVersionUnique1790985600000,
      AllowMultipleWorkerShiftsPerDay1791072000000,
      ContractorShiftAssignments1791158400000,
      SchedulingRequestReviewReasons1791244800000,
      ZoneEntryTrackIdRange1790812800001,
      ObservationIdentityReview1790899200000,
      IdentityAccessScope1790726400000,
      FaceEnrollmentMetadata1790812800000,
      AccountFaceTemplates1790899200000,
      GateAccessLogs1790985600000,
      WorkerGatePermissions1790992800000,
      Mf07SharedContractorCompatibility1791331200000,
      Mf07Notifications1791417600000,
      ErdVisitorAccess1791504000000,
      ErdGateFlow1791504000001,
      ErdFaceConsent1791504000002,
      ErdZonePermissions1791504000003,
      ErdAccessAudit1791504000004,
      ErdAttendanceFlow1791504000005,
      ErdAccessPolicy1791504000006,
      Mf07NotificationDeletion1791504000000,
    ],
    logging: false,
    extra: {
      max: 5,
      connectionTimeoutMillis: timeoutMs,
      query_timeout: timeoutMs,
      statement_timeout: timeoutMs,
      idleTimeoutMillis: 30000,
      application_name: 'smartsite-backend',
    },
  };
}

export function createTypeOrmOptions(databaseUrl: string, timeoutMs = 2000): DataSourceOptions {
  return buildTypeOrmOptions({
    DATABASE_URL: databaseUrl,
    DATABASE_TIMEOUT_MS: timeoutMs,
  });
}
import { WorkerDocuments1792540800000 } from './migrations/1792540800000-WorkerDocuments.js';
import { TeamAttendance1795219200000 } from './migrations/1795219200000-TeamAttendance.js';
import { MobileAttendanceCompletion1795305600000 } from './migrations/1795305600000-MobileAttendanceCompletion.js';
import { AccountEmailRecovery1795392000000 } from './migrations/1795392000000-AccountEmailRecovery.js';
import { MobilePushDelivery1795478400000 } from './migrations/1795478400000-MobilePushDelivery.js';
import { AttendanceMultipleShifts1795651200002 } from './migrations/1795651200002-AttendanceMultipleShifts.js';
import { DirectWorkerQrSession1795651200003 } from './migrations/1795651200003-DirectWorkerQrSession.js';

import { MissingRollCallAbsence1795651200004 } from './migrations/1795651200004-MissingRollCallAbsence.js';
