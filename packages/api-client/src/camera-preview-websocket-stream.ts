import type { CameraMediaFrame } from '@smartsite/contracts/camera-preview';
import {
  CAMERA_PREVIEW_WS_MAX_CONTROL_BYTES,
  parseCameraPreviewWebSocketAuthentication,
  parseCameraPreviewWebSocketControl,
  type CameraPreviewWebSocketError,
  type CameraPreviewWebSocketMetadataVersion,
  type CameraPreviewWebSocketReady,
} from '@smartsite/contracts/camera-preview-websocket';
import {
  MAX_CAMERA_STREAM_LINE_BYTES,
  processCameraMediaNdjsonStream,
  type CameraPreviewWebSocketFactory,
  type CameraPreviewWebSocketLike,
  type CameraVideoStreamOptions,
} from './camera-media-stream';
import { ApiError } from './errors';

export const MAX_CAMERA_PREVIEW_WS_QUEUE_BYTES = MAX_CAMERA_STREAM_LINE_BYTES * 2;
const MAX_TIMEOUT_MS = 2_147_483_647;
const DEFAULT_PRE_READY_TIMEOUT_MS = 5_000;
const WS_CLOSE_NORMAL = 1000;
const WS_CLOSE_POLICY_VIOLATION = 1008;
const WS_CLOSE_MESSAGE_TOO_BIG = 1009;

const utf8Encoder = new TextEncoder();

export interface OpenCameraPreviewWebSocketStreamOptions {
  apiUrl: string;
  token: string;
  siteId: string;
  cameraId: string;
  metadataVersion: CameraPreviewWebSocketMetadataVersion;
  signal?: AbortSignal;
  timeoutMs?: number;
  webSocketFactory?: CameraPreviewWebSocketFactory;
}

export interface OpenedCameraPreviewWebSocketStream {
  readonly ready: CameraPreviewWebSocketReady;
  readonly liveFaceRequested: boolean;
  readonly stream: ReadableStream<Uint8Array>;
  close(): void;
}

export interface StreamCameraVideoViaWebSocketOptions extends OpenCameraPreviewWebSocketStreamOptions {
  onFrame: (frame: CameraMediaFrame) => void;
  expectedCameraExternalId?: string;
  now?: () => number;
  onOverlayMetadata?: CameraVideoStreamOptions['onOverlayMetadata'];
  onOverlayV2Metadata?: CameraVideoStreamOptions['onOverlayV2Metadata'];
}

function defaultWebSocketFactory(url: string): CameraPreviewWebSocketLike {
  if (typeof WebSocket !== 'function') {
    throw new ApiError('network', 'WebSocket is unavailable in this runtime.');
  }
  return new WebSocket(url) as unknown as CameraPreviewWebSocketLike;
}

function validatePathSegment(value: string, label: string): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value === '.' ||
    value === '..' ||
    value.includes('/') ||
    value.includes('\\') ||
    value.includes('\r') ||
    value.includes('\n') ||
    value.includes('..')
  ) {
    throw new RangeError(`Camera video WebSocket ${label} is invalid.`);
  }
  return encodeURIComponent(value);
}

function isValidPreReadyTimeout(timeoutMs: number): boolean {
  return Number.isSafeInteger(timeoutMs) && timeoutMs >= 1 && timeoutMs <= MAX_TIMEOUT_MS;
}

/**
 * Builds the credential-free `ws:`/`wss:` upgrade URL for camera preview streaming.
 * Rejects embedded URL credentials, unsupported protocols, and unsafe path segments.
 */
export function buildCameraPreviewWebSocketUrl(
  apiUrl: string,
  siteId: string,
  cameraId: string,
): string {
  const encodedSiteId = validatePathSegment(siteId, 'siteId');
  const encodedCameraId = validatePathSegment(cameraId, 'cameraId');
  const trimmed = typeof apiUrl === 'string' ? apiUrl.trim().replace(/\/+$/, '') : '';
  const baseOrigin =
    typeof globalThis.location?.origin === 'string' && globalThis.location.origin.startsWith('http')
      ? globalThis.location.origin
      : undefined;

  let parsed: URL;
  try {
    parsed = trimmed
      ? new URL(trimmed, baseOrigin)
      : baseOrigin
        ? new URL(baseOrigin)
        : (() => {
            throw new Error('missing origin');
          })();
  } catch {
    throw new RangeError('Backend API URL is not valid for camera preview WebSocket.');
  }

  if (parsed.username || parsed.password) {
    throw new RangeError('Camera preview WebSocket URL must not contain embedded credentials.');
  }

  if (parsed.protocol === 'https:') parsed.protocol = 'wss:';
  else if (parsed.protocol === 'http:') parsed.protocol = 'ws:';
  else if (parsed.protocol !== 'wss:' && parsed.protocol !== 'ws:') {
    throw new RangeError('Unsupported protocol for camera preview WebSocket.');
  }

  const basePath = parsed.pathname.replace(/\/+$/, '');
  parsed.pathname = `${basePath}/api/v1/sites/${encodedSiteId}/cameras/${encodedCameraId}/video-stream/ws`;
  parsed.search = '';
  parsed.hash = '';
  return parsed.href;
}

export function buildCameraPreviewWebSocketAuthenticationPayload(
  token: string,
  metadataVersion: CameraPreviewWebSocketMetadataVersion,
  requestLiveFace = true,
): string {
  if (metadataVersion !== 1 && metadataVersion !== 2) {
    throw new RangeError('overlayMetadataVersion must be 1 or 2 when specified.');
  }
  if (typeof token !== 'string' || !token) {
    throw new RangeError('WebSocket camera video stream requires a valid bearer token.');
  }
  const payload = JSON.stringify({
    type: 'authenticate',
    accessToken: token,
    metadataVersion,
    ...(requestLiveFace && metadataVersion === 2 ? { liveFace: true } : {}),
  });
  try {
    parseCameraPreviewWebSocketAuthentication(payload);
  } catch {
    // Fixed error avoids ever leaking credentials or substrings into exception messages.
    throw new RangeError(
      'WebSocket camera video stream requires a valid bearer token and metadata version.',
    );
  }
  return payload;
}

export function mapCameraPreviewWebSocketError(control: CameraPreviewWebSocketError): ApiError {
  switch (control.status) {
    case 401:
      return new ApiError('http', 'Unauthorized camera video stream.', 401);
    case 403:
      return new ApiError('http', 'Forbidden camera video stream.', 403);
    case 404:
      return new ApiError('http', 'Camera video stream not found.', 404);
    case 429:
      return new ApiError('http', 'Camera video stream rate limited.', 429);
    case 503:
      return new ApiError('http', 'Camera video stream unavailable.', 503);
  }
}

function extractTextMessageData(event: unknown): string | null {
  if (!event || typeof event !== 'object' || !('data' in event)) return null;
  const data = (event as { data: unknown }).data;
  return typeof data === 'string' ? data : null;
}

function extractCloseCode(event: unknown): number | undefined {
  if (!event || typeof event !== 'object' || !('code' in event)) return undefined;
  const code = (event as { code: unknown }).code;
  return typeof code === 'number' && Number.isFinite(code) ? code : undefined;
}

function closeSocketSafely(socket: CameraPreviewWebSocketLike, code: number): void {
  try {
    socket.close(code);
  } catch {
    // ignore close exceptions on already-closed mocks/sockets
  }
}

/**
 * Opens an authenticated native WebSocket camera preview stream and exposes validated packets
 * as a bounded NDJSON `ReadableStream<Uint8Array>` compatible with `processCameraMediaNdjsonStream`.
 */
export function openCameraPreviewWebSocketStream(
  options: OpenCameraPreviewWebSocketStreamOptions,
): Promise<OpenedCameraPreviewWebSocketStream> {
  return connectPreview(options, options.metadataVersion === 2);
}

async function connectPreview(
  {
    apiUrl,
    token,
    siteId,
    cameraId,
    metadataVersion,
    signal,
    timeoutMs = DEFAULT_PRE_READY_TIMEOUT_MS,
    webSocketFactory = defaultWebSocketFactory,
  }: OpenCameraPreviewWebSocketStreamOptions,
  liveFaceRequested: boolean,
): Promise<OpenedCameraPreviewWebSocketStream> {
  if (!isValidPreReadyTimeout(timeoutMs)) {
    throw new RangeError('timeoutMs must be a finite positive integer no greater than 2147483647.');
  }
  const wsUrl = buildCameraPreviewWebSocketUrl(apiUrl, siteId, cameraId);
  const authPayload = buildCameraPreviewWebSocketAuthenticationPayload(
    token,
    metadataVersion,
    liveFaceRequested,
  );
  const deadline = Date.now() + timeoutMs;
  let retryLegacy = false;

  if (signal?.aborted) {
    throw new ApiError('cancelled', 'Camera video stream request cancelled.');
  }

  let socket: CameraPreviewWebSocketLike;
  try {
    socket = webSocketFactory(wsUrl);
  } catch (err) {
    if (err instanceof ApiError) throw err;
    throw new ApiError('network', 'Could not open camera video WebSocket.');
  }
  socket.binaryType = 'arraybuffer';

  type StreamPhase = 'handshake' | 'streaming' | 'terminated';
  let phase: StreamPhase = 'handshake';
  let closedByClient = false;
  let authSent = false;
  let streamController: ReadableStreamDefaultController<Uint8Array> | null = null;
  let preReadyTimer: ReturnType<typeof setTimeout> | null = null;
  let resolveHandshake: (ready: CameraPreviewWebSocketReady) => void = () => {};
  let rejectHandshake: (err: Error) => void = () => {};

  const readyPromise = new Promise<CameraPreviewWebSocketReady>((resolve, reject) => {
    resolveHandshake = resolve;
    rejectHandshake = reject;
  });

  const closeOnce = (code: number) => {
    if (closedByClient) return;
    closedByClient = true;
    closeSocketSafely(socket, code);
  };

  const clearPreReadyTimer = () => {
    if (preReadyTimer !== null) {
      clearTimeout(preReadyTimer);
      preReadyTimer = null;
    }
  };

  let detachListeners = () => {};

  const terminateWithError = (err: Error, closeCode: number) => {
    const previousPhase = phase;
    if (previousPhase === 'terminated') return;
    phase = 'terminated';
    clearPreReadyTimer();
    detachListeners();
    closeOnce(closeCode);
    if (previousPhase === 'handshake') {
      try {
        streamController?.close();
      } catch {
        // stream already closed or errored
      }
      rejectHandshake(err);
      return;
    }
    try {
      streamController?.error(err);
    } catch {
      // stream already closed or errored
    }
  };

  const terminateCleanly = (shouldCloseSocket: boolean, errorBeforeReady?: Error) => {
    const previousPhase = phase;
    if (previousPhase === 'terminated') return;
    phase = 'terminated';
    clearPreReadyTimer();
    detachListeners();
    if (shouldCloseSocket) {
      closeOnce(WS_CLOSE_NORMAL);
    }
    try {
      streamController?.close();
    } catch {
      // stream already closed or errored
    }
    if (previousPhase === 'handshake') {
      rejectHandshake(
        errorBeforeReady ?? new ApiError('network', 'Camera video WebSocket closed before ready.'),
      );
    }
  };

  const stream = new ReadableStream<Uint8Array>(
    {
      start(controller) {
        streamController = controller;
      },
      cancel() {
        terminateCleanly(true);
      },
    },
    new ByteLengthQueuingStrategy({ highWaterMark: MAX_CAMERA_PREVIEW_WS_QUEUE_BYTES }),
  );

  const onAbort = () => {
    terminateWithError(
      new ApiError('cancelled', 'Camera video stream request cancelled.'),
      WS_CLOSE_NORMAL,
    );
  };

  const onOpen = () => {
    if (phase !== 'handshake' || authSent) return;
    authSent = true;
    try {
      socket.send(authPayload);
    } catch {
      terminateWithError(
        new ApiError('network', 'Failed to send WebSocket authentication message.'),
        WS_CLOSE_NORMAL,
      );
    }
  };

  const onMessage = (event: unknown) => {
    if (phase === 'terminated') return;

    if (phase === 'handshake') {
      const raw = extractTextMessageData(event);
      if (raw === null) {
        terminateWithError(
          new ApiError(
            'invalid-response',
            'Camera video WebSocket received non-text control frame.',
          ),
          WS_CLOSE_POLICY_VIOLATION,
        );
        return;
      }
      if (
        raw.length > CAMERA_PREVIEW_WS_MAX_CONTROL_BYTES ||
        utf8Encoder.encode(raw).byteLength > CAMERA_PREVIEW_WS_MAX_CONTROL_BYTES
      ) {
        terminateWithError(
          new ApiError(
            'invalid-response',
            'Camera video WebSocket control frame exceeded byte limit.',
          ),
          WS_CLOSE_MESSAGE_TOO_BIG,
        );
        return;
      }

      let control;
      try {
        control = parseCameraPreviewWebSocketControl(raw);
      } catch {
        terminateWithError(
          new ApiError('invalid-response', 'Invalid camera video WebSocket control frame.'),
          WS_CLOSE_POLICY_VIOLATION,
        );
        return;
      }

      if (control.type === 'error') {
        terminateWithError(mapCameraPreviewWebSocketError(control), WS_CLOSE_NORMAL);
        return;
      }

      if (control.metadataVersion !== metadataVersion) {
        terminateWithError(
          new ApiError('invalid-response', 'WebSocket ready control metadataVersion mismatch.'),
          WS_CLOSE_POLICY_VIOLATION,
        );
        return;
      }

      clearPreReadyTimer();
      phase = 'streaming';
      socket.removeEventListener('open', onOpen);
      resolveHandshake(control);
      return;
    }

    const raw = extractTextMessageData(event);
    if (raw === null) {
      terminateWithError(
        new ApiError(
          'invalid-response',
          'Camera video WebSocket received unexpected binary frame.',
        ),
        WS_CLOSE_POLICY_VIOLATION,
      );
      return;
    }
    if (raw.includes('\n') || raw.includes('\r')) {
      terminateWithError(
        new ApiError(
          'invalid-response',
          'Camera video WebSocket packet contains forbidden line break.',
        ),
        WS_CLOSE_POLICY_VIOLATION,
      );
      return;
    }
    if (raw.length > MAX_CAMERA_STREAM_LINE_BYTES) {
      terminateWithError(
        new ApiError(
          'invalid-response',
          `Camera video WebSocket frame exceeded ${MAX_CAMERA_STREAM_LINE_BYTES} byte limit.`,
        ),
        WS_CLOSE_MESSAGE_TOO_BIG,
      );
      return;
    }

    const payloadBytes = utf8Encoder.encode(raw);
    if (payloadBytes.byteLength > MAX_CAMERA_STREAM_LINE_BYTES) {
      terminateWithError(
        new ApiError(
          'invalid-response',
          `Camera video WebSocket frame exceeded ${MAX_CAMERA_STREAM_LINE_BYTES} byte limit.`,
        ),
        WS_CLOSE_MESSAGE_TOO_BIG,
      );
      return;
    }

    if (payloadBytes.byteLength <= CAMERA_PREVIEW_WS_MAX_CONTROL_BYTES) {
      try {
        const control = parseCameraPreviewWebSocketControl(raw);
        if (control.type === 'error') {
          terminateWithError(mapCameraPreviewWebSocketError(control), WS_CLOSE_NORMAL);
          return;
        }
        terminateWithError(
          new ApiError('invalid-response', 'Unexpected duplicate ready control frame.'),
          WS_CLOSE_POLICY_VIOLATION,
        );
        return;
      } catch {
        // Not a valid control frame; forward to canonical packet parser which fails closed on non-packets.
      }
    }

    const lineBytes = new Uint8Array(payloadBytes.byteLength + 1);
    lineBytes.set(payloadBytes, 0);
    lineBytes[payloadBytes.byteLength] = 0x0a;

    if (
      !streamController ||
      streamController.desiredSize === null ||
      lineBytes.byteLength > streamController.desiredSize
    ) {
      terminateWithError(
        new ApiError('invalid-response', 'Camera video WebSocket inbound queue limit exceeded.'),
        WS_CLOSE_MESSAGE_TOO_BIG,
      );
      return;
    }

    streamController.enqueue(lineBytes);
  };

  const onError = () => {
    terminateWithError(
      new ApiError('network', 'Camera video WebSocket connection error.'),
      WS_CLOSE_NORMAL,
    );
  };

  const onClose = (event: unknown) => {
    const code = extractCloseCode(event);
    if (phase === 'handshake') {
      // Old gateways reject unknown auth fields with a bare 1008. Actual error
      // controls terminate and detach the socket before its close event.
      const silent =
        event !== null &&
        typeof event === 'object' &&
        (!('reason' in event) || event.reason === '');
      retryLegacy = authSent && liveFaceRequested && code === WS_CLOSE_POLICY_VIOLATION && silent;
      if (code === WS_CLOSE_POLICY_VIOLATION || code === WS_CLOSE_MESSAGE_TOO_BIG) {
        terminateWithError(
          new ApiError('invalid-response', 'Camera video WebSocket closed due to protocol error.'),
          WS_CLOSE_NORMAL,
        );
        return;
      }
      terminateWithError(
        new ApiError('network', 'Camera video WebSocket closed before ready.'),
        WS_CLOSE_NORMAL,
      );
      return;
    }

    if (code === undefined || code === WS_CLOSE_NORMAL) {
      terminateCleanly(false);
      return;
    }
    if (code === WS_CLOSE_POLICY_VIOLATION || code === WS_CLOSE_MESSAGE_TOO_BIG) {
      terminateWithError(
        new ApiError('invalid-response', 'Camera video WebSocket closed due to protocol error.'),
        WS_CLOSE_NORMAL,
      );
      return;
    }
    terminateWithError(
      new ApiError('network', 'Camera video WebSocket closed unexpectedly.'),
      WS_CLOSE_NORMAL,
    );
  };

  detachListeners = () => {
    signal?.removeEventListener('abort', onAbort);
    socket.removeEventListener('open', onOpen);
    socket.removeEventListener('message', onMessage);
    socket.removeEventListener('error', onError);
    socket.removeEventListener('close', onClose);
  };

  preReadyTimer = setTimeout(() => {
    terminateWithError(
      new ApiError(
        'timeout',
        `Initial WebSocket preview handshake timed out after ${timeoutMs}ms.`,
      ),
      WS_CLOSE_NORMAL,
    );
  }, timeoutMs);

  signal?.addEventListener('abort', onAbort, { once: true });
  socket.addEventListener('open', onOpen);
  socket.addEventListener('message', onMessage);
  socket.addEventListener('error', onError);
  socket.addEventListener('close', onClose);
  if (socket.readyState === 1) {
    onOpen();
  }

  let readyMessage: CameraPreviewWebSocketReady;
  try {
    readyMessage = await readyPromise;
  } catch (error) {
    terminateWithError(
      error instanceof Error ? error : new ApiError('network', 'Camera video WebSocket failed.'),
      WS_CLOSE_NORMAL,
    );
    const remaining = Math.min(timeoutMs, deadline - Date.now());
    if (retryLegacy && remaining > 0 && !signal?.aborted) {
      return connectPreview(
        {
          apiUrl,
          token,
          siteId,
          cameraId,
          metadataVersion,
          signal,
          timeoutMs: remaining,
          webSocketFactory,
        },
        false,
      );
    }
    throw error;
  }

  return {
    ready: readyMessage,
    liveFaceRequested,
    stream,
    close() {
      terminateCleanly(true);
    },
  };
}

/**
 * Convenience helper connecting an authenticated WebSocket preview stream straight into
 * `processCameraMediaNdjsonStream` with canonical packet validation and guaranteed cleanup.
 */
export async function streamCameraVideoViaWebSocket(
  options: StreamCameraVideoViaWebSocketOptions,
): Promise<void> {
  const opened = await openCameraPreviewWebSocketStream(options);
  try {
    await processCameraMediaNdjsonStream(
      opened.stream,
      (frame) => {
        if (!options.signal?.aborted) options.onFrame(frame);
      },
      {
        signal: options.signal,
        expectedCameraExternalId: options.expectedCameraExternalId,
        now: options.now,
        transport: 'websocket',
        liveFaceRequested: opened.liveFaceRequested,
        overlayMetadataVersion: opened.ready.metadataVersion,
        onOverlayMetadata: options.onOverlayMetadata
          ? (overlay) => {
              if (!options.signal?.aborted) options.onOverlayMetadata?.(overlay);
            }
          : undefined,
        onOverlayV2Metadata: options.onOverlayV2Metadata
          ? (overlay) => {
              if (!options.signal?.aborted) options.onOverlayV2Metadata?.(overlay);
            }
          : undefined,
      },
    );
    if (options.signal?.aborted) {
      throw new ApiError('cancelled', 'Camera video stream request cancelled.');
    }
  } finally {
    opened.close();
  }
}
