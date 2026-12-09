import { HttpException, HttpStatus } from '@nestjs/common';

export const BACKEND_ERROR_CODES = [
  'INVALID_EMAIL_CODE',
  'ACCOUNT_EMAIL_UNAVAILABLE',
  'ACCOUNT_EMAIL_REQUIRED',
  'INVALID_PASSWORD',
  'EMAIL_CODE_RATE_LIMITED',
  'CURRENT_PASSWORD_INVALID',
  'ACCOUNT_CHANGED',
  'EMAIL_UNAVAILABLE',
  'VISITOR_ROSTER_SIZE',
  'VISITOR_ROSTER_DUPLICATE',
  'VISITOR_ATTENDANCE_SIZE',
  'VISITOR_ATTENDANCE_DUPLICATE',
  'VISITOR_ATTENDANCE_UNKNOWN',
  'VISITOR_ATTENDANCE_PRESENCE',
  'VISITOR_ATTENDANCE_EXIT_IDENTITY',

  'BAD_REQUEST',
  'UNAUTHORIZED',
  'FORBIDDEN',
  'NOT_FOUND',
  'CONFLICT',
  'SITE_MANAGER_ALREADY_ASSIGNED',
  'LAST_ACTIVE_ADMIN_REQUIRED',
  'PAYLOAD_TOO_LARGE',
  'UNSUPPORTED_MEDIA_TYPE',
  'RATE_LIMIT_EXCEEDED',
  'SERVICE_UNAVAILABLE',
  'INTERNAL_SERVER_ERROR',
  'HTTP_ERROR',
  'VALIDATION_FAILED',
  'PASSWORD_CHANGE_REQUIRED',
  'INVALID_JSON',
  'AI_EVENT_ID_CONFLICT',
  'AI_INGESTION_UNAVAILABLE',
  'DATABASE_UNAVAILABLE',
  'SHIFT_WORK_DATE_PASSED',
  'SHIFT_ALREADY_STARTED',
  'SHIFT_DATE_UNAVAILABLE',
  'GATE_PASSAGE_ALREADY_RECORDED',
  'WORKER_NO_SCHEDULE',
  'LEASE_HELD',
  'LEASE_EXPIRED',
  'LEASE_NOT_FOUND',
  'VIEW_DIMENSIONS_CHANGED',
  'FRAME_TOO_LARGE',
  'FRAME_STALE',
  'INVALID_MEDIA_TYPE',
  'UNSUPPORTED_CAPABILITY',
  'CAMERA_INACTIVE',
  'RATE_LIMITED',
] as const;

export type BackendErrorCode = (typeof BACKEND_ERROR_CODES)[number];

export interface PublicValidationIssue {
  code: string;
  path: string;
  message: string;
}

export interface PublicErrorPayload {
  code: BackendErrorCode;
  message: string;
  issues?: PublicValidationIssue[];
  status?: 'error';
  service?: 'smartsite-backend';
  database?: 'down';
}

const defaults = new Map<number, Pick<PublicErrorPayload, 'code' | 'message'>>([
  [HttpStatus.BAD_REQUEST, { code: 'BAD_REQUEST', message: 'Bad request' }],
  [HttpStatus.UNAUTHORIZED, { code: 'UNAUTHORIZED', message: 'Unauthorized' }],
  [HttpStatus.FORBIDDEN, { code: 'FORBIDDEN', message: 'Forbidden' }],
  [HttpStatus.NOT_FOUND, { code: 'NOT_FOUND', message: 'Not found' }],
  [HttpStatus.CONFLICT, { code: 'CONFLICT', message: 'Conflict' }],
  [HttpStatus.PAYLOAD_TOO_LARGE, { code: 'PAYLOAD_TOO_LARGE', message: 'Payload too large' }],
  [
    HttpStatus.UNSUPPORTED_MEDIA_TYPE,
    { code: 'UNSUPPORTED_MEDIA_TYPE', message: 'Unsupported media type' },
  ],
  [HttpStatus.TOO_MANY_REQUESTS, { code: 'RATE_LIMIT_EXCEEDED', message: 'Too many requests' }],
  [HttpStatus.SERVICE_UNAVAILABLE, { code: 'SERVICE_UNAVAILABLE', message: 'Service unavailable' }],
  [
    HttpStatus.INTERNAL_SERVER_ERROR,
    { code: 'INTERNAL_SERVER_ERROR', message: 'Internal server error' },
  ],
]);

export function defaultPublicError(status: number): Pick<PublicErrorPayload, 'code' | 'message'> {
  return defaults.get(status) ?? { code: 'HTTP_ERROR', message: 'Request failed' };
}

export class PublicHttpException extends HttpException {
  constructor(
    status: number,
    readonly publicPayload: PublicErrorPayload,
  ) {
    super(publicPayload, status);
  }
}
