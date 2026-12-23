import { hasDuplicateJsonKeys } from './duplicate-json-keys.js';

export const CAMERA_PREVIEW_WS_AUTH_TIMEOUT_MS = 3_000;
export const CAMERA_PREVIEW_WS_MAX_CONTROL_BYTES = 8_192;
export const CAMERA_PREVIEW_WS_MAX_TOKEN_LENGTH = 4_096;
export const CAMERA_PREVIEW_WS_SEND_TIMEOUT_MS = 250;

export type CameraPreviewWebSocketMetadataVersion = 1 | 2;
export type CameraPreviewWebSocketAuthentication = {
  type: 'authenticate';
  accessToken: string;
  liveFace?: true;
  metadataVersion: CameraPreviewWebSocketMetadataVersion;
};
export type CameraPreviewWebSocketReady = {
  type: 'ready';
  metadataVersion: CameraPreviewWebSocketMetadataVersion;
};

const ERROR_CODES = {
  401: 'UNAUTHORIZED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  429: 'RATE_LIMITED',
  503: 'UNAVAILABLE',
} as const;

export type CameraPreviewWebSocketError = {
  [Status in keyof typeof ERROR_CODES]: {
    type: 'error';
    status: Status;
    code: (typeof ERROR_CODES)[Status];
  };
}[keyof typeof ERROR_CODES];
export type CameraPreviewWebSocketControl =
  CameraPreviewWebSocketReady | CameraPreviewWebSocketError;

function invalid(): never {
  // A fixed message prevents accidental reflection of credentials or upstream errors.
  throw new TypeError('Invalid camera preview WebSocket control.');
}

function parseObject(raw: string): Record<string, unknown> {
  if (
    typeof raw !== 'string' ||
    raw.length > CAMERA_PREVIEW_WS_MAX_CONTROL_BYTES ||
    new TextEncoder().encode(raw).byteLength > CAMERA_PREVIEW_WS_MAX_CONTROL_BYTES
  )
    invalid();
  let value: unknown;
  try {
    value = JSON.parse(raw);
    if (hasDuplicateJsonKeys(raw)) invalid();
  } catch {
    invalid();
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) invalid();
  return value as Record<string, unknown>;
}

function exactKeys(value: Record<string, unknown>, keys: string[]): void {
  if (Object.keys(value).length !== keys.length || keys.some((key) => !Object.hasOwn(value, key)))
    invalid();
}

function version(value: unknown): CameraPreviewWebSocketMetadataVersion {
  if (value !== 1 && value !== 2) invalid();
  return value;
}

export function parseCameraPreviewWebSocketAuthentication(
  raw: string,
): CameraPreviewWebSocketAuthentication {
  const value = parseObject(raw);
  const live = Object.hasOwn(value, 'liveFace');
  if (live && (value.metadataVersion !== 2 || value.liveFace !== true)) invalid();
  exactKeys(value, ['type', 'accessToken', 'metadataVersion', ...(live ? ['liveFace'] : [])]);
  if (
    value.type !== 'authenticate' ||
    typeof value.accessToken !== 'string' ||
    value.accessToken.length > CAMERA_PREVIEW_WS_MAX_TOKEN_LENGTH ||
    !/^[\x21-\x7e]+$/.test(value.accessToken)
  )
    invalid();
  return {
    type: 'authenticate',
    accessToken: value.accessToken,
    ...(live ? { liveFace: true as const } : {}),
    metadataVersion: version(value.metadataVersion),
  };
}

export function parseCameraPreviewWebSocketControl(raw: string): CameraPreviewWebSocketControl {
  const value = parseObject(raw);
  if (value.type === 'ready') {
    exactKeys(value, ['type', 'metadataVersion']);
    return { type: 'ready', metadataVersion: version(value.metadataVersion) };
  }
  exactKeys(value, ['type', 'status', 'code']);
  if (value.type !== 'error') invalid();
  for (const status of [401, 403, 404, 429, 503] as const) {
    if (value.status === status && value.code === ERROR_CODES[status]) {
      return { type: 'error', status, code: ERROR_CODES[status] } as CameraPreviewWebSocketError;
    }
  }
  return invalid();
}
