export interface AccessAttemptResponse {
  id: string;
  status: 'PENDING' | 'READY' | 'DENIED' | 'USED' | 'EXPIRED';
  /** NO_SCHEDULE and SHIFTS_ENDED permit only Security-reviewed OTHER entry; OUTSIDE_SHIFT has a later shift today. */
  scheduleStatus: string;
  expiresAt: string;
}
export type WorkerPassagePurpose = 'WORK' | 'OTHER';
export interface NonWorkPassageResponse {
  entryId: string;
  workerId: string;
  enteredAt: string;
  exitedAt: string | null;
  reason: string;
  confirmedByName: string;
  gateName: string;
}
export interface NonWorkPassagesResponse {
  items: NonWorkPassageResponse[];
  total: number;
  offset: number;
  limit: number;
}
export interface ConfirmPassageCommand {
  /** Required for IN outside a current shift; OUT inherits its entry purpose. */
  passagePurpose?: WorkerPassagePurpose;
  idempotencyKey: string;
  reviewNote?: string;
  /** Explicitly confirm a distinct physical passage despite the same last direction. */
  separatePassage?: boolean;
}
export interface ManualWorkerVerificationCommand {
  requestId: string;
  workerId: string;
  direction: 'IN' | 'OUT';
  identityConfirmed: true;
  reviewNote: string;
}
export interface GateEventResponse {
  id: string;
  accessAttemptId: string;
  siteId: string;
  workerId: string | null;
  visitId: string | null;
  direction: 'IN' | 'OUT';
  occurredAt: string;
  gateName: string;
  passagePurpose?: WorkerPassagePurpose;
}
export type GateQrSessionReason = 'CAMERA_UNAVAILABLE' | 'OPERATOR_QR_SELECTED';
