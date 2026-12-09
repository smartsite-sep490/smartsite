export const BROWSER_CAMERA_UPLINK_SCHEMA_VERSION = '1.0.0' as const;

export const BROWSER_CAMERA_UPLINK_MIN_DIMENSION = 64;
export const BROWSER_CAMERA_UPLINK_MAX_DIMENSION = 1280;
/** Defaults fit directly into CameraMediaFrame (<= 640px, <= 180,000-char data URL) with zero server re-encode. */
export const BROWSER_CAMERA_UPLINK_DEFAULT_MAX_WIDTH = 640;
export const BROWSER_CAMERA_UPLINK_DEFAULT_MAX_HEIGHT = 480;
export const BROWSER_CAMERA_UPLINK_DEFAULT_MAX_FRAME_BYTES = 130_000;
/** Hard ceiling aligned with 250 KiB multi-instance UNLOGGED row limit. */
export const BROWSER_CAMERA_UPLINK_MAX_FRAME_BYTES = 256_000;

export const BROWSER_CAMERA_UPLINK_MIN_INTERVAL_MS = 500;
/** 1.5 FPS (~90 req/min) fits safely within default HTTP_RATE_LIMIT_LIMIT=120/60s. */
export const BROWSER_CAMERA_UPLINK_DEFAULT_INTERVAL_MS = 667;
export const BROWSER_CAMERA_UPLINK_MAX_INTERVAL_MS = 5_000;

/** Freshness boundaries aligned with CameraMediaFrame validation. */
export const BROWSER_CAMERA_UPLINK_MAX_PAST_AGE_MS = 2_000;
export const BROWSER_CAMERA_UPLINK_MAX_FUTURE_SKEW_MS = 1_000;

export const BROWSER_CAMERA_UPLINK_START_LEASE_TTL_MS = 15_000;
export const BROWSER_CAMERA_UPLINK_SLIDING_LEASE_TTL_MS = 10_000;

export const BROWSER_CAMERA_UPLINK_STATES = ['ACTIVE', 'STOPPED', 'EXPIRED', 'REVOKED'] as const;
export type BrowserCameraUplinkState = (typeof BROWSER_CAMERA_UPLINK_STATES)[number];

export const BROWSER_CAMERA_UPLINK_STOP_REASONS = [
  'USER_STOPPED',
  'PAGE_HIDDEN',
  'SOURCE_SWITCHED',
  'TRACK_ENDED',
  'AUTH_REVOKED',
  'CLIENT_ERROR',
] as const;
export type BrowserCameraUplinkStopReason = (typeof BROWSER_CAMERA_UPLINK_STOP_REASONS)[number];

export const BROWSER_CAMERA_UPLINK_ERROR_CODES = [
  'LEASE_HELD',
  'LEASE_EXPIRED',
  'LEASE_NOT_FOUND',
  'VIEW_DIMENSIONS_CHANGED',
  'FRAME_TOO_LARGE',
  'FRAME_STALE',
  'INVALID_MEDIA_TYPE',
  'UNSUPPORTED_CAPABILITY',
  'UNAUTHORIZED',
  'FORBIDDEN',
  'CAMERA_INACTIVE',
  'RATE_LIMITED',
] as const;
export type BrowserCameraUplinkErrorCode = (typeof BROWSER_CAMERA_UPLINK_ERROR_CODES)[number];

export const BROWSER_CAMERA_UPLINK_UNSUPPORTED_REASONS = [
  'FEATURE_DISABLED',
  'STATIC_PREVIEW_SOURCE',
  'PHYSICAL_SOURCE_BOUND',
] as const;
export type BrowserCameraUplinkUnsupportedReason =
  (typeof BROWSER_CAMERA_UPLINK_UNSUPPORTED_REASONS)[number];

/**
 * Explicit opt-in vendor media type for reason-aware status responses.
 * CORS-safelisted under the Fetch spec (`Accept` <= 128 bytes, no disallowed bytes),
 * so new clients stay compatible with older servers without CORS preflight drift,
 * while older clients sending `Accept: application/json` continue receiving the exact
 * legacy strict-key response shape.
 */
export const BROWSER_CAMERA_UPLINK_STATUS_REASON_MEDIA_TYPE =
  'application/vnd.smartsite.browser-uplink-status.v2+json' as const;
export const BROWSER_CAMERA_UPLINK_STATUS_ACCEPT_HEADER =
  `${BROWSER_CAMERA_UPLINK_STATUS_REASON_MEDIA_TYPE}, application/json` as const;

export function acceptsBrowserUplinkStatusReason(acceptHeader: string | undefined): boolean {
  if (typeof acceptHeader !== 'string' || acceptHeader.length === 0 || acceptHeader.length > 512) {
    return false;
  }
  for (const rawRange of acceptHeader.split(',')) {
    const parts = rawRange.split(';').map((part) => part.trim());
    const mediaType = parts[0]?.toLowerCase();
    if (mediaType !== BROWSER_CAMERA_UPLINK_STATUS_REASON_MEDIA_TYPE) continue;
    let qValue = 1;
    let validParams = true;
    for (let i = 1; i < parts.length; i += 1) {
      const param = parts[i];
      if (!param) continue;
      const eq = param.indexOf('=');
      if (eq <= 0) {
        validParams = false;
        break;
      }
      const key = param.slice(0, eq).trim().toLowerCase();
      const val = param.slice(eq + 1).trim();
      if (key === 'q') {
        if (!/^(?:0(?:\.\d{1,3})?|1(?:\.0{1,3})?)$/.test(val)) {
          validParams = false;
          break;
        }
        qValue = Number(val);
      }
    }
    if (validParams && qValue > 0) return true;
  }
  return false;
}

export interface BrowserCameraUplinkStartCommand {
  clientSessionId: string;
  deviceLabel?: string;
  targetIntervalMs?: number;
}

export interface BrowserCameraUplinkStartResponse {
  schemaVersion: typeof BROWSER_CAMERA_UPLINK_SCHEMA_VERSION;
  leaseId: string;
  siteId: string;
  cameraId: string;
  state: 'ACTIVE';
  leaseExpiresAt: string;
  maxFrameBytes: number;
  maxWidth: number;
  maxHeight: number;
  recommendedIntervalMs: number;
}

export interface BrowserCameraUplinkFrameMetadata {
  leaseId: string;
  sequence: number;
  capturedAt: string;
  width: number;
  height: number;
  byteLength: number;
}

export interface BrowserCameraUplinkFrameReceipt {
  schemaVersion: typeof BROWSER_CAMERA_UPLINK_SCHEMA_VERSION;
  leaseId: string;
  sequence: number;
  acceptedAt: string;
  leaseExpiresAt: string;
  width: number;
  height: number;
  byteLength: number;
}

export interface BrowserCameraUplinkStopCommand {
  leaseId: string;
  reason?: BrowserCameraUplinkStopReason;
}

export interface BrowserCameraUplinkStopResponse {
  schemaVersion: typeof BROWSER_CAMERA_UPLINK_SCHEMA_VERSION;
  leaseId: string;
  state: 'STOPPED';
  stoppedAt: string;
}

export interface BrowserCameraUplinkStatusResponse {
  schemaVersion: typeof BROWSER_CAMERA_UPLINK_SCHEMA_VERSION;
  supported: boolean;
  unsupportedReason?: BrowserCameraUplinkUnsupportedReason | null;
  siteId: string;
  cameraId: string;
  state: BrowserCameraUplinkState | 'IDLE';
  activeLeaseId?: string | null;
  ownedByCurrentUser?: boolean;
  lastSequence?: number | null;
  lastFrameCapturedAt?: string | null;
  leaseExpiresAt?: string | null;
  width?: number | null;
  height?: number | null;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RFC3339_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function assertOnlyKeys(
  record: Record<string, unknown>,
  allowed: readonly string[],
  label: string,
) {
  for (const key of Object.keys(record)) {
    if (!allowed.includes(key)) {
      throw new Error(`${label} contains unsupported field '${key}'`);
    }
  }
}

function parseUuid(value: unknown, field: string): string {
  check(typeof value === 'string' && UUID_PATTERN.test(value), `${field} must be a valid UUID`);
  return value;
}

function parseTimestamp(value: unknown, field: string): string {
  check(
    typeof value === 'string' &&
      value.length <= 64 &&
      RFC3339_PATTERN.test(value) &&
      Number.isFinite(Date.parse(value)),
    `${field} must be a valid RFC 3339 timestamp`,
  );
  return value;
}

function parseIntRange(value: unknown, min: number, max: number, field: string): number {
  check(
    typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max,
    `${field} must be an integer between ${min} and ${max}`,
  );
  return value;
}

function parseNonEmptyText(value: unknown, max: number, field: string): string {
  check(
    typeof value === 'string' && value.trim().length > 0 && value.length <= max,
    `${field} must be a non-empty string of at most ${max} characters`,
  );
  return value;
}

export function isJpegPayload(bytes: Uint8Array): boolean {
  return bytes.byteLength >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
}

export function isFreshBrowserUplinkTimestamp(
  capturedAt: string,
  nowMs: number = Date.now(),
): boolean {
  if (typeof capturedAt !== 'string' || !RFC3339_PATTERN.test(capturedAt)) return false;
  const capturedMs = Date.parse(capturedAt);
  if (!Number.isFinite(capturedMs) || !Number.isFinite(nowMs)) return false;
  const ageMs = nowMs - capturedMs;
  if (ageMs >= BROWSER_CAMERA_UPLINK_MAX_PAST_AGE_MS) return false;
  const futureMs = capturedMs - nowMs;
  if (futureMs > BROWSER_CAMERA_UPLINK_MAX_FUTURE_SKEW_MS) return false;
  return true;
}

export function parseBrowserCameraUplinkStartCommand(
  value: unknown,
): BrowserCameraUplinkStartCommand {
  check(isRecord(value), 'Browser uplink start command must be an object');
  assertOnlyKeys(
    value,
    ['clientSessionId', 'deviceLabel', 'targetIntervalMs'],
    'Browser uplink start command',
  );
  const clientSessionId = parseNonEmptyText(value.clientSessionId, 128, 'clientSessionId');
  const result: BrowserCameraUplinkStartCommand = { clientSessionId };
  if (value.deviceLabel !== undefined) {
    result.deviceLabel = parseNonEmptyText(value.deviceLabel, 160, 'deviceLabel');
  }
  if (value.targetIntervalMs !== undefined) {
    result.targetIntervalMs = parseIntRange(
      value.targetIntervalMs,
      BROWSER_CAMERA_UPLINK_MIN_INTERVAL_MS,
      BROWSER_CAMERA_UPLINK_MAX_INTERVAL_MS,
      'targetIntervalMs',
    );
  }
  return result;
}

export function parseBrowserCameraUplinkStartResponse(
  value: unknown,
): BrowserCameraUplinkStartResponse {
  check(isRecord(value), 'Browser uplink start response must be an object');
  assertOnlyKeys(
    value,
    [
      'schemaVersion',
      'leaseId',
      'siteId',
      'cameraId',
      'state',
      'leaseExpiresAt',
      'maxFrameBytes',
      'maxWidth',
      'maxHeight',
      'recommendedIntervalMs',
    ],
    'Browser uplink start response',
  );
  check(
    value.schemaVersion === BROWSER_CAMERA_UPLINK_SCHEMA_VERSION,
    'Unsupported browser uplink schemaVersion',
  );
  check(value.state === 'ACTIVE', 'Browser uplink start response state must be ACTIVE');
  return {
    schemaVersion: BROWSER_CAMERA_UPLINK_SCHEMA_VERSION,
    leaseId: parseUuid(value.leaseId, 'leaseId'),
    siteId: parseUuid(value.siteId, 'siteId'),
    cameraId: parseUuid(value.cameraId, 'cameraId'),
    state: 'ACTIVE',
    leaseExpiresAt: parseTimestamp(value.leaseExpiresAt, 'leaseExpiresAt'),
    maxFrameBytes: parseIntRange(
      value.maxFrameBytes,
      1024,
      BROWSER_CAMERA_UPLINK_MAX_FRAME_BYTES,
      'maxFrameBytes',
    ),
    maxWidth: parseIntRange(
      value.maxWidth,
      BROWSER_CAMERA_UPLINK_MIN_DIMENSION,
      BROWSER_CAMERA_UPLINK_MAX_DIMENSION,
      'maxWidth',
    ),
    maxHeight: parseIntRange(
      value.maxHeight,
      BROWSER_CAMERA_UPLINK_MIN_DIMENSION,
      BROWSER_CAMERA_UPLINK_MAX_DIMENSION,
      'maxHeight',
    ),
    recommendedIntervalMs: parseIntRange(
      value.recommendedIntervalMs,
      BROWSER_CAMERA_UPLINK_MIN_INTERVAL_MS,
      BROWSER_CAMERA_UPLINK_MAX_INTERVAL_MS,
      'recommendedIntervalMs',
    ),
  };
}

export function parseBrowserCameraUplinkFrameMetadata(
  value: unknown,
): BrowserCameraUplinkFrameMetadata {
  check(isRecord(value), 'Browser uplink frame metadata must be an object');
  assertOnlyKeys(
    value,
    ['leaseId', 'sequence', 'capturedAt', 'width', 'height', 'byteLength'],
    'Browser uplink frame metadata',
  );
  return {
    leaseId: parseUuid(value.leaseId, 'leaseId'),
    sequence: parseIntRange(value.sequence, 1, Number.MAX_SAFE_INTEGER, 'sequence'),
    capturedAt: parseTimestamp(value.capturedAt, 'capturedAt'),
    width: parseIntRange(
      value.width,
      BROWSER_CAMERA_UPLINK_MIN_DIMENSION,
      BROWSER_CAMERA_UPLINK_MAX_DIMENSION,
      'width',
    ),
    height: parseIntRange(
      value.height,
      BROWSER_CAMERA_UPLINK_MIN_DIMENSION,
      BROWSER_CAMERA_UPLINK_MAX_DIMENSION,
      'height',
    ),
    byteLength: parseIntRange(
      value.byteLength,
      3,
      BROWSER_CAMERA_UPLINK_MAX_FRAME_BYTES,
      'byteLength',
    ),
  };
}

export function parseBrowserCameraUplinkFrameReceipt(
  value: unknown,
): BrowserCameraUplinkFrameReceipt {
  check(isRecord(value), 'Browser uplink frame receipt must be an object');
  assertOnlyKeys(
    value,
    [
      'schemaVersion',
      'leaseId',
      'sequence',
      'acceptedAt',
      'leaseExpiresAt',
      'width',
      'height',
      'byteLength',
    ],
    'Browser uplink frame receipt',
  );
  check(
    value.schemaVersion === BROWSER_CAMERA_UPLINK_SCHEMA_VERSION,
    'Unsupported browser uplink schemaVersion',
  );
  return {
    schemaVersion: BROWSER_CAMERA_UPLINK_SCHEMA_VERSION,
    leaseId: parseUuid(value.leaseId, 'leaseId'),
    sequence: parseIntRange(value.sequence, 1, Number.MAX_SAFE_INTEGER, 'sequence'),
    acceptedAt: parseTimestamp(value.acceptedAt, 'acceptedAt'),
    leaseExpiresAt: parseTimestamp(value.leaseExpiresAt, 'leaseExpiresAt'),
    width: parseIntRange(
      value.width,
      BROWSER_CAMERA_UPLINK_MIN_DIMENSION,
      BROWSER_CAMERA_UPLINK_MAX_DIMENSION,
      'width',
    ),
    height: parseIntRange(
      value.height,
      BROWSER_CAMERA_UPLINK_MIN_DIMENSION,
      BROWSER_CAMERA_UPLINK_MAX_DIMENSION,
      'height',
    ),
    byteLength: parseIntRange(
      value.byteLength,
      3,
      BROWSER_CAMERA_UPLINK_MAX_FRAME_BYTES,
      'byteLength',
    ),
  };
}

export function parseBrowserCameraUplinkStopCommand(
  value: unknown,
): BrowserCameraUplinkStopCommand {
  check(isRecord(value), 'Browser uplink stop command must be an object');
  assertOnlyKeys(value, ['leaseId', 'reason'], 'Browser uplink stop command');
  const leaseId = parseUuid(value.leaseId, 'leaseId');
  if (value.reason === undefined) return { leaseId };
  check(
    typeof value.reason === 'string' &&
      (BROWSER_CAMERA_UPLINK_STOP_REASONS as readonly string[]).includes(value.reason),
    'Invalid browser uplink stop reason',
  );
  return { leaseId, reason: value.reason as BrowserCameraUplinkStopReason };
}

export function parseBrowserCameraUplinkStopResponse(
  value: unknown,
): BrowserCameraUplinkStopResponse {
  check(isRecord(value), 'Browser uplink stop response must be an object');
  assertOnlyKeys(
    value,
    ['schemaVersion', 'leaseId', 'state', 'stoppedAt'],
    'Browser uplink stop response',
  );
  check(
    value.schemaVersion === BROWSER_CAMERA_UPLINK_SCHEMA_VERSION,
    'Unsupported browser uplink schemaVersion',
  );
  check(value.state === 'STOPPED', 'Browser uplink stop response state must be STOPPED');
  return {
    schemaVersion: BROWSER_CAMERA_UPLINK_SCHEMA_VERSION,
    leaseId: parseUuid(value.leaseId, 'leaseId'),
    state: 'STOPPED',
    stoppedAt: parseTimestamp(value.stoppedAt, 'stoppedAt'),
  };
}

export function parseBrowserCameraUplinkStatusResponse(
  value: unknown,
): BrowserCameraUplinkStatusResponse {
  check(isRecord(value), 'Browser uplink status response must be an object');
  assertOnlyKeys(
    value,
    [
      'schemaVersion',
      'supported',
      'unsupportedReason',
      'siteId',
      'cameraId',
      'state',
      'activeLeaseId',
      'ownedByCurrentUser',
      'lastSequence',
      'lastFrameCapturedAt',
      'leaseExpiresAt',
      'width',
      'height',
    ],
    'Browser uplink status response',
  );
  check(
    value.schemaVersion === BROWSER_CAMERA_UPLINK_SCHEMA_VERSION,
    'Unsupported browser uplink schemaVersion',
  );
  check(typeof value.supported === 'boolean', 'supported must be a boolean');
  const validStates: readonly string[] = ['IDLE', ...BROWSER_CAMERA_UPLINK_STATES];
  check(
    typeof value.state === 'string' && validStates.includes(value.state),
    'Invalid browser uplink status state',
  );

  const response: BrowserCameraUplinkStatusResponse = {
    schemaVersion: BROWSER_CAMERA_UPLINK_SCHEMA_VERSION,
    supported: value.supported,
    siteId: parseUuid(value.siteId, 'siteId'),
    cameraId: parseUuid(value.cameraId, 'cameraId'),
    state: value.state as BrowserCameraUplinkState | 'IDLE',
  };

  if (value.unsupportedReason !== undefined) {
    if (value.unsupportedReason === null) {
      response.unsupportedReason = null;
    } else {
      check(
        !value.supported &&
          typeof value.unsupportedReason === 'string' &&
          (BROWSER_CAMERA_UPLINK_UNSUPPORTED_REASONS as readonly string[]).includes(
            value.unsupportedReason,
          ),
        'Invalid browser uplink unsupportedReason',
      );
      response.unsupportedReason = value.unsupportedReason as BrowserCameraUplinkUnsupportedReason;
    }
  }

  if (value.activeLeaseId !== undefined) {
    response.activeLeaseId =
      value.activeLeaseId === null ? null : parseUuid(value.activeLeaseId, 'activeLeaseId');
  }
  if (value.ownedByCurrentUser !== undefined) {
    check(typeof value.ownedByCurrentUser === 'boolean', 'ownedByCurrentUser must be a boolean');
    response.ownedByCurrentUser = value.ownedByCurrentUser;
  }
  if (value.lastSequence !== undefined) {
    response.lastSequence =
      value.lastSequence === null
        ? null
        : parseIntRange(value.lastSequence, 0, Number.MAX_SAFE_INTEGER, 'lastSequence');
  }
  if (value.lastFrameCapturedAt !== undefined) {
    response.lastFrameCapturedAt =
      value.lastFrameCapturedAt === null
        ? null
        : parseTimestamp(value.lastFrameCapturedAt, 'lastFrameCapturedAt');
  }
  if (value.leaseExpiresAt !== undefined) {
    response.leaseExpiresAt =
      value.leaseExpiresAt === null ? null : parseTimestamp(value.leaseExpiresAt, 'leaseExpiresAt');
  }
  if (value.width !== undefined) {
    response.width =
      value.width === null
        ? null
        : parseIntRange(
            value.width,
            BROWSER_CAMERA_UPLINK_MIN_DIMENSION,
            BROWSER_CAMERA_UPLINK_MAX_DIMENSION,
            'width',
          );
  }
  if (value.height !== undefined) {
    response.height =
      value.height === null
        ? null
        : parseIntRange(
            value.height,
            BROWSER_CAMERA_UPLINK_MIN_DIMENSION,
            BROWSER_CAMERA_UPLINK_MAX_DIMENSION,
            'height',
          );
  }
  return response;
}

export const BROWSER_CAMERA_CONTINUOUS_INGEST_VERSION = 1 as const;
export const BROWSER_CAMERA_CONTINUOUS_MAX_HEADER_BYTES = 1_024;
export const BROWSER_CAMERA_CONTINUOUS_MAX_FRAME_BYTES =
  BROWSER_CAMERA_UPLINK_DEFAULT_MAX_FRAME_BYTES;
export const BROWSER_CAMERA_CONTINUOUS_MAX_BINARY_MESSAGE_BYTES = 131_584;
export const BROWSER_CAMERA_CONTINUOUS_MAX_CONTROL_BYTES = 4_096;
export const BROWSER_CAMERA_CONTINUOUS_MIN_INTERVAL_MS = 33;
export const BROWSER_CAMERA_CONTINUOUS_TARGET_INTERVAL_MS = 33;
export const BROWSER_CAMERA_CONTINUOUS_MAX_IN_FLIGHT = 3;
export const BROWSER_CAMERA_CONTINUOUS_LEASE_RENEW_INTERVAL_MS = 1_200;
export const BROWSER_CAMERA_CONTINUOUS_REAUTH_SUBPROTOCOL =
  'smartsite.browser-camera.reauth.v1' as const;
/** Minimum shared cooldown between in-band reauthentication handoffs per continuous socket. */
export const BROWSER_CAMERA_CONTINUOUS_REAUTH_MIN_INTERVAL_MS = 1_000;

export const BROWSER_CAMERA_CONTINUOUS_ERROR_CODES = [
  'UNAUTHORIZED',
  'FORBIDDEN',
  'REVOKED',
  'LEASE_EXPIRED',
  'LEASE_NOT_FOUND',
  'LEASE_HELD',
  'VIEW_DIMENSIONS_CHANGED',
  'CONTINUOUS_INGEST_UNAVAILABLE',
  'FRAME_TOO_LARGE',
  'INVALID_FRAME',
  'FRAME_STALE',
  'RATE_LIMITED',
  'UNAVAILABLE',
] as const;
export type BrowserCameraContinuousErrorCode =
  (typeof BROWSER_CAMERA_CONTINUOUS_ERROR_CODES)[number];

export interface BrowserCameraContinuousFrameHeader {
  v: typeof BROWSER_CAMERA_CONTINUOUS_INGEST_VERSION;
  leaseId: string;
  sequence: number;
  capturedAt: string;
  width: number;
  height: number;
  contentType: 'image/jpeg';
}

export interface DecodedContinuousBrowserFrame {
  header: BrowserCameraContinuousFrameHeader;
  jpegBytes: Uint8Array;
}

export interface BrowserCameraContinuousAuthMessage {
  type: 'auth';
  v: typeof BROWSER_CAMERA_CONTINUOUS_INGEST_VERSION;
  token: string;
}

export interface BrowserCameraContinuousReauthMessage {
  type: 'reauth';
  v: typeof BROWSER_CAMERA_CONTINUOUS_INGEST_VERSION;
  requestId: string;
  token: string;
}

export type BrowserCameraContinuousServerMessage =
  | {
      type: 'ready';
      v: typeof BROWSER_CAMERA_CONTINUOUS_INGEST_VERSION;
      leaseId: string;
      maxFrameBytes: number;
      targetIntervalMs: number;
      maxInFlight?: number;
      supportsReauth?: true;
    }
  | {
      type: 'ack';
      v: typeof BROWSER_CAMERA_CONTINUOUS_INGEST_VERSION;
      sequence: number;
      receivedAt: string;
      recommendedIntervalMs: number;
    }
  | {
      type: 'reauth_ack';
      v: typeof BROWSER_CAMERA_CONTINUOUS_INGEST_VERSION;
      requestId: string;
    }
  | {
      type: 'error';
      v: typeof BROWSER_CAMERA_CONTINUOUS_INGEST_VERSION;
      code: BrowserCameraContinuousErrorCode;
      message?: string;
    };

const continuousTextEncoder = new TextEncoder();
const continuousTextDecoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function hasDuplicateTopLevelKeys(jsonText: string): boolean {
  let index = 0;
  const len = jsonText.length;
  const skipWs = () => {
    while (index < len && /\s/.test(jsonText[index]!)) index += 1;
  };
  const readString = (): string => {
    check(jsonText[index] === '"', 'Invalid JSON string');
    const start = index;
    index += 1;
    while (index < len) {
      const ch = jsonText[index]!;
      if (ch === '\\') {
        index += 2;
        continue;
      }
      if (ch === '"') {
        index += 1;
        return JSON.parse(jsonText.slice(start, index)) as string;
      }
      index += 1;
    }
    throw new Error('Unterminated JSON string');
  };
  const skipValue = (): void => {
    skipWs();
    const ch = jsonText[index];
    if (ch === '"') {
      readString();
      return;
    }
    if (ch === '{') {
      index += 1;
      skipWs();
      if (jsonText[index] === '}') {
        index += 1;
        return;
      }
      while (index < len) {
        skipWs();
        readString();
        skipWs();
        check(jsonText[index] === ':', 'Expected colon');
        index += 1;
        skipValue();
        skipWs();
        if (jsonText[index] === ',') {
          index += 1;
          continue;
        }
        check(jsonText[index] === '}', 'Expected closing brace');
        index += 1;
        return;
      }
      throw new Error('Unterminated JSON object');
    }
    if (ch === '[') {
      index += 1;
      skipWs();
      if (jsonText[index] === ']') {
        index += 1;
        return;
      }
      while (index < len) {
        skipValue();
        skipWs();
        if (jsonText[index] === ',') {
          index += 1;
          continue;
        }
        check(jsonText[index] === ']', 'Expected closing bracket');
        index += 1;
        return;
      }
      throw new Error('Unterminated JSON array');
    }
    while (index < len && !/[\s,}\]]/.test(jsonText[index]!)) index += 1;
  };

  skipWs();
  if (jsonText[index] !== '{') return false;
  index += 1;
  skipWs();
  if (jsonText[index] === '}') return false;
  const seen = new Set<string>();
  while (index < len) {
    skipWs();
    const key = readString();
    if (seen.has(key)) return true;
    seen.add(key);
    skipWs();
    check(jsonText[index] === ':', 'Expected colon');
    index += 1;
    skipValue();
    skipWs();
    if (jsonText[index] === ',') {
      index += 1;
      continue;
    }
    if (jsonText[index] === '}') return false;
    throw new Error('Malformed JSON object');
  }
  return false;
}

function decodeStrictJsonObject(
  raw: string | Uint8Array,
  maxBytes: number,
  label: string,
): Record<string, unknown> {
  let bytes: Uint8Array;
  let text: string;
  if (typeof raw === 'string') {
    bytes = continuousTextEncoder.encode(raw);
    check(bytes.byteLength <= maxBytes, `${label} exceeds ${maxBytes} byte limit`);
    text = raw;
  } else {
    check(raw.byteLength <= maxBytes, `${label} exceeds ${maxBytes} byte limit`);
    bytes = raw;
    try {
      text = continuousTextDecoder.decode(bytes);
    } catch {
      throw new Error(`${label} contains malformed UTF-8`);
    }
  }
  check(!text.startsWith('\uFEFF'), `${label} must not start with a UTF-8 BOM`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`${label} is not valid JSON`);
  }
  check(!hasDuplicateTopLevelKeys(text), `${label} contains duplicate JSON keys`);
  check(isRecord(parsed), `${label} must be a JSON object`);
  return parsed;
}

export function parseBrowserCameraContinuousFrameHeader(
  value: unknown,
): BrowserCameraContinuousFrameHeader {
  check(isRecord(value), 'Continuous browser frame header must be an object');
  assertOnlyKeys(
    value,
    ['v', 'leaseId', 'sequence', 'capturedAt', 'width', 'height', 'contentType'],
    'Continuous browser frame header',
  );
  check(
    value.v === BROWSER_CAMERA_CONTINUOUS_INGEST_VERSION,
    'Unsupported continuous browser frame version',
  );
  check(
    value.contentType === 'image/jpeg',
    'Continuous browser frame contentType must be image/jpeg',
  );
  return {
    v: BROWSER_CAMERA_CONTINUOUS_INGEST_VERSION,
    leaseId: parseUuid(value.leaseId, 'leaseId'),
    sequence: parseIntRange(value.sequence, 1, Number.MAX_SAFE_INTEGER, 'sequence'),
    capturedAt: parseTimestamp(value.capturedAt, 'capturedAt'),
    width: parseIntRange(
      value.width,
      BROWSER_CAMERA_UPLINK_MIN_DIMENSION,
      BROWSER_CAMERA_UPLINK_DEFAULT_MAX_WIDTH,
      'width',
    ),
    height: parseIntRange(
      value.height,
      BROWSER_CAMERA_UPLINK_MIN_DIMENSION,
      BROWSER_CAMERA_UPLINK_DEFAULT_MAX_HEIGHT,
      'height',
    ),
    contentType: 'image/jpeg',
  };
}

export function encodeContinuousBrowserFrame(
  header: BrowserCameraContinuousFrameHeader,
  jpegBytes: Uint8Array,
): Uint8Array {
  const validHeader = parseBrowserCameraContinuousFrameHeader(header);
  check(
    jpegBytes instanceof Uint8Array &&
      jpegBytes.byteLength >= 3 &&
      jpegBytes.byteLength <= BROWSER_CAMERA_CONTINUOUS_MAX_FRAME_BYTES &&
      isJpegPayload(jpegBytes),
    'Continuous browser frame requires a valid bounded JPEG payload',
  );
  const headerBytes = continuousTextEncoder.encode(JSON.stringify(validHeader));
  check(
    headerBytes.byteLength >= 2 &&
      headerBytes.byteLength <= BROWSER_CAMERA_CONTINUOUS_MAX_HEADER_BYTES,
    'Continuous browser frame header exceeds byte limit',
  );
  const totalBytes = 4 + headerBytes.byteLength + jpegBytes.byteLength;
  check(
    totalBytes <= BROWSER_CAMERA_CONTINUOUS_MAX_BINARY_MESSAGE_BYTES,
    'Continuous browser frame exceeds binary message limit',
  );
  const output = new Uint8Array(totalBytes);
  const view = new DataView(output.buffer, output.byteOffset, 4);
  view.setUint32(0, headerBytes.byteLength, false);
  output.set(headerBytes, 4);
  output.set(jpegBytes, 4 + headerBytes.byteLength);
  return output;
}

export function decodeContinuousBrowserFrame(payload: Uint8Array): DecodedContinuousBrowserFrame {
  check(
    payload instanceof Uint8Array &&
      payload.byteLength >= 9 &&
      payload.byteLength <= BROWSER_CAMERA_CONTINUOUS_MAX_BINARY_MESSAGE_BYTES,
    'Continuous browser frame binary message size is out of bounds',
  );
  const view = new DataView(payload.buffer, payload.byteOffset, 4);
  const headerLen = view.getUint32(0, false);
  check(
    headerLen >= 2 &&
      headerLen <= BROWSER_CAMERA_CONTINUOUS_MAX_HEADER_BYTES &&
      4 + headerLen < payload.byteLength,
    'Continuous browser frame header length is invalid',
  );
  const headerBytes = payload.subarray(4, 4 + headerLen);
  const parsedHeader = decodeStrictJsonObject(
    headerBytes,
    BROWSER_CAMERA_CONTINUOUS_MAX_HEADER_BYTES,
    'Continuous browser frame header',
  );
  const header = parseBrowserCameraContinuousFrameHeader(parsedHeader);
  const jpegBytes = payload.subarray(4 + headerLen);
  check(
    jpegBytes.byteLength >= 3 &&
      jpegBytes.byteLength <= BROWSER_CAMERA_CONTINUOUS_MAX_FRAME_BYTES &&
      isJpegPayload(jpegBytes),
    'Continuous browser frame JPEG payload is invalid or exceeds byte limit',
  );
  return { header, jpegBytes };
}

function parseContinuousAuthToken(value: unknown, label: string): string {
  check(
    typeof value === 'string' && value.length >= 1 && value.length <= 4_096 && !/\s/.test(value),
    `${label} token is invalid`,
  );
  return value;
}

export function parseBrowserContinuousAuthMessage(
  raw: string | Uint8Array,
): BrowserCameraContinuousAuthMessage {
  const obj = decodeStrictJsonObject(
    raw,
    BROWSER_CAMERA_CONTINUOUS_MAX_CONTROL_BYTES,
    'Continuous browser auth message',
  );
  assertOnlyKeys(obj, ['type', 'v', 'token'], 'Continuous browser auth message');
  check(obj.type === 'auth', 'Continuous browser auth message type must be auth');
  check(
    obj.v === BROWSER_CAMERA_CONTINUOUS_INGEST_VERSION,
    'Unsupported continuous browser auth message version',
  );
  return {
    type: 'auth',
    v: BROWSER_CAMERA_CONTINUOUS_INGEST_VERSION,
    token: parseContinuousAuthToken(obj.token, 'Continuous browser auth'),
  };
}

export function parseBrowserContinuousReauthMessage(
  raw: string | Uint8Array,
): BrowserCameraContinuousReauthMessage {
  const obj = decodeStrictJsonObject(
    raw,
    BROWSER_CAMERA_CONTINUOUS_MAX_CONTROL_BYTES,
    'Continuous browser reauth message',
  );
  assertOnlyKeys(obj, ['type', 'v', 'requestId', 'token'], 'Continuous browser reauth message');
  check(obj.type === 'reauth', 'Continuous browser reauth message type must be reauth');
  check(
    obj.v === BROWSER_CAMERA_CONTINUOUS_INGEST_VERSION,
    'Unsupported continuous browser reauth message version',
  );
  return {
    type: 'reauth',
    v: BROWSER_CAMERA_CONTINUOUS_INGEST_VERSION,
    requestId: parseUuid(obj.requestId, 'requestId'),
    token: parseContinuousAuthToken(obj.token, 'Continuous browser reauth'),
  };
}

export function parseBrowserContinuousServerMessage(
  raw: string | Uint8Array,
): BrowserCameraContinuousServerMessage {
  const obj = decodeStrictJsonObject(
    raw,
    BROWSER_CAMERA_CONTINUOUS_MAX_CONTROL_BYTES,
    'Continuous browser server message',
  );
  check(
    obj.v === BROWSER_CAMERA_CONTINUOUS_INGEST_VERSION,
    'Unsupported continuous browser server message version',
  );
  if (obj.type === 'ready') {
    assertOnlyKeys(
      obj,
      [
        'type',
        'v',
        'leaseId',
        'maxFrameBytes',
        'targetIntervalMs',
        'maxInFlight',
        'supportsReauth',
      ],
      'Continuous browser ready message',
    );
    const result: Extract<BrowserCameraContinuousServerMessage, { type: 'ready' }> = {
      type: 'ready',
      v: BROWSER_CAMERA_CONTINUOUS_INGEST_VERSION,
      leaseId: parseUuid(obj.leaseId, 'leaseId'),
      maxFrameBytes: parseIntRange(
        obj.maxFrameBytes,
        1024,
        BROWSER_CAMERA_CONTINUOUS_MAX_FRAME_BYTES,
        'maxFrameBytes',
      ),
      targetIntervalMs: parseIntRange(
        obj.targetIntervalMs,
        BROWSER_CAMERA_CONTINUOUS_MIN_INTERVAL_MS,
        BROWSER_CAMERA_UPLINK_MAX_INTERVAL_MS,
        'targetIntervalMs',
      ),
    };
    if (obj.maxInFlight !== undefined) {
      result.maxInFlight = parseIntRange(
        obj.maxInFlight,
        1,
        BROWSER_CAMERA_CONTINUOUS_MAX_IN_FLIGHT,
        'maxInFlight',
      );
    }
    if (obj.supportsReauth !== undefined) {
      check(obj.supportsReauth === true, 'supportsReauth must be true when present');
      result.supportsReauth = true;
    }
    return result;
  }
  if (obj.type === 'ack') {
    assertOnlyKeys(
      obj,
      ['type', 'v', 'sequence', 'receivedAt', 'recommendedIntervalMs'],
      'Continuous browser ack message',
    );
    return {
      type: 'ack',
      v: BROWSER_CAMERA_CONTINUOUS_INGEST_VERSION,
      sequence: parseIntRange(obj.sequence, 1, Number.MAX_SAFE_INTEGER, 'sequence'),
      receivedAt: parseTimestamp(obj.receivedAt, 'receivedAt'),
      recommendedIntervalMs: parseIntRange(
        obj.recommendedIntervalMs,
        BROWSER_CAMERA_CONTINUOUS_MIN_INTERVAL_MS,
        BROWSER_CAMERA_UPLINK_MAX_INTERVAL_MS,
        'recommendedIntervalMs',
      ),
    };
  }
  if (obj.type === 'reauth_ack') {
    assertOnlyKeys(obj, ['type', 'v', 'requestId'], 'Continuous browser reauth_ack message');
    return {
      type: 'reauth_ack',
      v: BROWSER_CAMERA_CONTINUOUS_INGEST_VERSION,
      requestId: parseUuid(obj.requestId, 'requestId'),
    };
  }
  if (obj.type === 'error') {
    assertOnlyKeys(obj, ['type', 'v', 'code', 'message'], 'Continuous browser error message');
    check(
      typeof obj.code === 'string' &&
        (BROWSER_CAMERA_CONTINUOUS_ERROR_CODES as readonly string[]).includes(obj.code),
      'Unsupported continuous browser error code',
    );
    const result: Extract<BrowserCameraContinuousServerMessage, { type: 'error' }> = {
      type: 'error',
      v: BROWSER_CAMERA_CONTINUOUS_INGEST_VERSION,
      code: obj.code as BrowserCameraContinuousErrorCode,
    };
    if (obj.message !== undefined) {
      result.message = parseNonEmptyText(obj.message, 256, 'message');
    }
    return result;
  }
  throw new Error('Unsupported continuous browser server message type');
}
