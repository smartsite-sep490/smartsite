import {
  BROWSER_CAMERA_CONTINUOUS_INGEST_VERSION,
  BROWSER_CAMERA_CONTINUOUS_MAX_IN_FLIGHT,
  BROWSER_CAMERA_CONTINUOUS_REAUTH_SUBPROTOCOL,
  encodeContinuousBrowserFrame,
  parseBrowserContinuousReauthMessage,
  parseBrowserContinuousServerMessage,
  type BrowserCameraContinuousErrorCode,
  type BrowserCameraContinuousServerMessage,
} from '@smartsite/contracts/browser-camera-uplink';
import type { BrowserCameraUplinkFrameUpload } from './browser-camera-uplink';

export type BrowserCameraContinuousReadyMessage = Extract<
  BrowserCameraContinuousServerMessage,
  { type: 'ready' }
>;
export type BrowserCameraContinuousAckMessage = Extract<
  BrowserCameraContinuousServerMessage,
  { type: 'ack' }
>;
export type BrowserCameraContinuousReauthAckMessage = Extract<
  BrowserCameraContinuousServerMessage,
  { type: 'reauth_ack' }
>;

export type BrowserCameraContinuousStreamErrorCode =
  | BrowserCameraContinuousErrorCode
  | 'NETWORK_ERROR'
  | 'UNSUPPORTED'
  | 'CLOSED'
  | 'INVALID_RESPONSE';

export class BrowserCameraContinuousStreamError extends Error {
  constructor(
    readonly code: BrowserCameraContinuousStreamErrorCode,
    message = 'Browser camera continuous stream failed',
  ) {
    super(message);
    this.name = 'BrowserCameraContinuousStreamError';
  }
}

export interface BrowserCameraContinuousWebSocketLike {
  readonly readyState: number;
  binaryType: string;
  send(data: string | Uint8Array): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: string, listener: (event: unknown) => void): void;
  removeEventListener(type: string, listener: (event: unknown) => void): void;
}

export type BrowserCameraContinuousWebSocketFactory = (
  url: string,
  subprotocol?: string,
) => BrowserCameraContinuousWebSocketLike;

export interface OpenBrowserCameraContinuousStreamOptions {
  apiUrl: string;
  token: string;
  siteId: string;
  cameraId: string;
  leaseId: string;
  signal?: AbortSignal;
  onClose?: (error: BrowserCameraContinuousStreamError) => void;
  handshakeTimeoutMs?: number;
  ackTimeoutMs?: number;
  webSocketFactory?: BrowserCameraContinuousWebSocketFactory;
}

export interface BrowserCameraContinuousStreamSession {
  readonly ready: BrowserCameraContinuousReadyMessage;
  readonly closed: boolean;
  readonly closeError: BrowserCameraContinuousStreamError | null;
  sendFrame(
    frame: Omit<BrowserCameraUplinkFrameUpload, 'leaseId'>,
    signal?: AbortSignal,
  ): Promise<BrowserCameraContinuousAckMessage>;
  reauth?(token: string, signal?: AbortSignal): Promise<void>;
  close(): void;
}

const WS_OPEN = 1;
const DEFAULT_HANDSHAKE_TIMEOUT_MS = 3_000;
const DEFAULT_ACK_TIMEOUT_MS = 2_500;

export function buildBrowserCameraContinuousStreamUrl(
  apiUrl: string,
  siteId: string,
  cameraId: string,
  leaseId: string,
): string {
  const trimmed = apiUrl.trim().replace(/\/+$/, '');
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
    throw new BrowserCameraContinuousStreamError(
      'UNSUPPORTED',
      'Backend API URL is not valid for continuous WebSocket ingest',
    );
  }

  if (parsed.protocol === 'https:') parsed.protocol = 'wss:';
  else if (parsed.protocol === 'http:') parsed.protocol = 'ws:';
  else if (parsed.protocol !== 'wss:' && parsed.protocol !== 'ws:') {
    throw new BrowserCameraContinuousStreamError(
      'UNSUPPORTED',
      'Unsupported protocol for continuous WebSocket ingest',
    );
  }

  const basePath = parsed.pathname.replace(/\/+$/, '');
  parsed.pathname = `${basePath}/api/v1/sites/${encodeURIComponent(siteId)}/cameras/${encodeURIComponent(cameraId)}/browser-uplink/${encodeURIComponent(leaseId)}/stream`;
  parsed.search = '';
  parsed.hash = '';
  return parsed.href;
}

function defaultWebSocketFactory(
  url: string,
  subprotocol?: string,
): BrowserCameraContinuousWebSocketLike {
  if (typeof WebSocket !== 'function') {
    throw new BrowserCameraContinuousStreamError(
      'UNSUPPORTED',
      'WebSocket is unavailable in this runtime',
    );
  }
  return (subprotocol !== undefined
    ? new WebSocket(url, subprotocol)
    : new WebSocket(url)) as unknown as BrowserCameraContinuousWebSocketLike;
}

/** Server control frames MUST be UTF-8 text frames per canonical contract. */
function extractTextMessageData(event: unknown): string | null {
  if (!event || typeof event !== 'object' || !('data' in event)) return null;
  const data = (event as { data: unknown }).data;
  return typeof data === 'string' ? data : null;
}

export async function openBrowserCameraContinuousStream({
  apiUrl,
  token,
  siteId,
  cameraId,
  leaseId,
  signal,
  onClose,
  handshakeTimeoutMs = DEFAULT_HANDSHAKE_TIMEOUT_MS,
  ackTimeoutMs = DEFAULT_ACK_TIMEOUT_MS,
  webSocketFactory = defaultWebSocketFactory,
}: OpenBrowserCameraContinuousStreamOptions): Promise<BrowserCameraContinuousStreamSession> {
  if (signal?.aborted) {
    throw new BrowserCameraContinuousStreamError('CLOSED', 'Continuous stream aborted before open');
  }

  const wsUrl = buildBrowserCameraContinuousStreamUrl(apiUrl, siteId, cameraId, leaseId);
  let socket: BrowserCameraContinuousWebSocketLike;
  try {
    socket = webSocketFactory(wsUrl, BROWSER_CAMERA_CONTINUOUS_REAUTH_SUBPROTOCOL);
  } catch (err) {
    if (err instanceof BrowserCameraContinuousStreamError) throw err;
    throw new BrowserCameraContinuousStreamError(
      'UNSUPPORTED',
      'Could not construct continuous ingest WebSocket',
    );
  }
  socket.binaryType = 'arraybuffer';

  let isClosed = false;
  let lastCloseError: BrowserCameraContinuousStreamError | null = null;
  const pendingAcks: Array<{
    sequence: number;
    resolve: (ack: BrowserCameraContinuousAckMessage) => void;
    reject: (err: BrowserCameraContinuousStreamError) => void;
    cleanup: () => void;
  }> = [];

  let pendingReauth: {
    requestId: string;
    resolve: () => void;
    reject: (err: BrowserCameraContinuousStreamError) => void;
    cleanup: () => void;
  } | null = null;

  const failPending = (err: BrowserCameraContinuousStreamError) => {
    if (pendingReauth) {
      const activeReauth = pendingReauth;
      pendingReauth = null;
      activeReauth.cleanup();
      activeReauth.reject(err);
    }
    if (pendingAcks.length === 0) return;
    const queued = pendingAcks.splice(0, pendingAcks.length);
    for (const active of queued) {
      active.cleanup();
      active.reject(err);
    }
  };

  const closeSocket = (
    errForPending = new BrowserCameraContinuousStreamError(
      'CLOSED',
      'Continuous ingest stream closed',
    ),
    notifyRemoteClose = false,
  ) => {
    if (isClosed) return;
    isClosed = true;
    lastCloseError = errForPending;
    socket.removeEventListener('message', onSessionMessage);
    socket.removeEventListener('close', onSessionClose);
    socket.removeEventListener('error', onSessionError);
    failPending(errForPending);
    try {
      socket.close(1000);
    } catch {
      // ignore close errors
    }
    if (notifyRemoteClose) {
      try {
        onClose?.(errForPending);
      } catch {
        // ignore listener exceptions
      }
    }
  };

  const onSessionMessage = (event: unknown) => {
    if (isClosed) return;
    const raw = extractTextMessageData(event);
    if (raw === null) {
      closeSocket(
        new BrowserCameraContinuousStreamError(
          'INVALID_RESPONSE',
          'Unexpected non-text message from continuous ingest server',
        ),
        true,
      );
      return;
    }
    let parsed: ReturnType<typeof parseBrowserContinuousServerMessage>;
    try {
      parsed = parseBrowserContinuousServerMessage(raw);
    } catch {
      closeSocket(
        new BrowserCameraContinuousStreamError(
          'INVALID_RESPONSE',
          'Malformed control response from continuous ingest server',
        ),
        true,
      );
      return;
    }
    if (parsed.type === 'error') {
      closeSocket(new BrowserCameraContinuousStreamError(parsed.code, parsed.message), true);
      return;
    }
    if (parsed.type === 'ready') {
      closeSocket(
        new BrowserCameraContinuousStreamError(
          'INVALID_RESPONSE',
          'Unexpected mid-session ready frame from continuous ingest server',
        ),
        true,
      );
      return;
    }
    if (parsed.type === 'ack') {
      const head = pendingAcks[0];
      if (!head || parsed.sequence !== head.sequence) {
        closeSocket(
          new BrowserCameraContinuousStreamError(
            'INVALID_RESPONSE',
            'Mismatched continuous ingest ack sequence',
          ),
          true,
        );
        return;
      }
      pendingAcks.shift();
      head.cleanup();
      head.resolve(parsed);
      return;
    }
    if (parsed.type === 'reauth_ack') {
      if (
        !pendingReauth ||
        parsed.requestId.toLowerCase() !== pendingReauth.requestId.toLowerCase()
      ) {
        closeSocket(
          new BrowserCameraContinuousStreamError(
            'INVALID_RESPONSE',
            'Unexpected or mismatched continuous ingest reauthentication ack',
          ),
          true,
        );
        return;
      }
      const activeReauth = pendingReauth;
      pendingReauth = null;
      activeReauth.cleanup();
      activeReauth.resolve();
    }
  };

  const onSessionClose = () => {
    closeSocket(
      new BrowserCameraContinuousStreamError(
        'CONTINUOUS_INGEST_UNAVAILABLE',
        'Continuous ingest stream closed by server',
      ),
      true,
    );
  };

  const onSessionError = () => {
    closeSocket(
      new BrowserCameraContinuousStreamError('NETWORK_ERROR', 'Continuous ingest WebSocket error'),
      true,
    );
  };

  const ready = await new Promise<BrowserCameraContinuousReadyMessage>((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      socket.removeEventListener('open', onOpen);
      socket.removeEventListener('message', onHandshakeMessage);
      socket.removeEventListener('error', onHandshakeError);
      socket.removeEventListener('close', onHandshakeClose);
      fn();
    };

    const failHandshake = (err: BrowserCameraContinuousStreamError) => {
      finish(() => {
        isClosed = true;
        lastCloseError = err;
        try {
          socket.close(1000);
        } catch {
          // ignore
        }
        reject(err);
      });
    };

    const timer = setTimeout(() => {
      failHandshake(
        new BrowserCameraContinuousStreamError(
          'CONTINUOUS_INGEST_UNAVAILABLE',
          'Continuous ingest handshake timed out',
        ),
      );
    }, handshakeTimeoutMs);

    const onAbort = () => {
      failHandshake(
        new BrowserCameraContinuousStreamError('CLOSED', 'Continuous ingest handshake aborted'),
      );
    };

    const onOpen = () => {
      try {
        socket.send(
          JSON.stringify({
            type: 'auth',
            v: BROWSER_CAMERA_CONTINUOUS_INGEST_VERSION,
            token,
          }),
        );
      } catch {
        failHandshake(
          new BrowserCameraContinuousStreamError(
            'NETWORK_ERROR',
            'Failed to send continuous ingest auth message',
          ),
        );
      }
    };

    const onHandshakeMessage = (event: unknown) => {
      const raw = extractTextMessageData(event);
      if (raw === null) {
        failHandshake(
          new BrowserCameraContinuousStreamError(
            'INVALID_RESPONSE',
            'Invalid handshake response from continuous ingest server',
          ),
        );
        return;
      }
      let parsed: ReturnType<typeof parseBrowserContinuousServerMessage>;
      try {
        parsed = parseBrowserContinuousServerMessage(raw);
      } catch {
        failHandshake(
          new BrowserCameraContinuousStreamError(
            'INVALID_RESPONSE',
            'Malformed handshake JSON from continuous ingest server',
          ),
        );
        return;
      }
      if (parsed.type === 'error') {
        failHandshake(new BrowserCameraContinuousStreamError(parsed.code, parsed.message));
        return;
      }
      if (parsed.type !== 'ready' || parsed.leaseId.toLowerCase() !== leaseId.toLowerCase()) {
        failHandshake(
          new BrowserCameraContinuousStreamError(
            'INVALID_RESPONSE',
            'Unexpected continuous ingest handshake reply',
          ),
        );
        return;
      }
      finish(() => resolve(parsed));
    };

    const onHandshakeError = () => {
      failHandshake(
        new BrowserCameraContinuousStreamError(
          'CONTINUOUS_INGEST_UNAVAILABLE',
          'Continuous ingest WebSocket failed to connect',
        ),
      );
    };

    const onHandshakeClose = () => {
      failHandshake(
        new BrowserCameraContinuousStreamError(
          'CONTINUOUS_INGEST_UNAVAILABLE',
          'Continuous ingest WebSocket closed during handshake',
        ),
      );
    };

    signal?.addEventListener('abort', onAbort, { once: true });
    socket.addEventListener('open', onOpen);
    socket.addEventListener('message', onHandshakeMessage);
    socket.addEventListener('error', onHandshakeError);
    socket.addEventListener('close', onHandshakeClose);
  });

  const maxInFlight = Math.min(
    BROWSER_CAMERA_CONTINUOUS_MAX_IN_FLIGHT,
    Math.max(1, ready.maxInFlight ?? 1),
  );

  socket.addEventListener('message', onSessionMessage);
  socket.addEventListener('close', onSessionClose);
  socket.addEventListener('error', onSessionError);

  return {
    ready,
    get closed() {
      return isClosed;
    },
    get closeError() {
      return lastCloseError;
    },
    sendFrame(frame, frameSignal) {
      if (isClosed || socket.readyState !== WS_OPEN) {
        return Promise.reject(
          lastCloseError ??
            new BrowserCameraContinuousStreamError('CLOSED', 'Continuous ingest stream is closed'),
        );
      }
      if (pendingAcks.length >= maxInFlight) {
        return Promise.reject(
          new BrowserCameraContinuousStreamError(
            'RATE_LIMITED',
            `At most ${maxInFlight} continuous ingest frame(s) may be in flight`,
          ),
        );
      }
      if (frameSignal?.aborted) {
        return Promise.reject(
          new BrowserCameraContinuousStreamError('CLOSED', 'Continuous ingest frame aborted'),
        );
      }
      if (frame.jpegBytes.byteLength > ready.maxFrameBytes) {
        return Promise.reject(
          new BrowserCameraContinuousStreamError(
            'FRAME_TOO_LARGE',
            'Browser camera frame exceeds server maxFrameBytes limit',
          ),
        );
      }

      let encoded: Uint8Array;
      try {
        encoded = encodeContinuousBrowserFrame(
          {
            v: BROWSER_CAMERA_CONTINUOUS_INGEST_VERSION,
            leaseId,
            sequence: frame.sequence,
            capturedAt: frame.capturedAt,
            width: frame.width,
            height: frame.height,
            contentType: 'image/jpeg',
          },
          frame.jpegBytes,
        );
      } catch {
        return Promise.reject(
          new BrowserCameraContinuousStreamError(
            frame.jpegBytes.byteLength > ready.maxFrameBytes ? 'FRAME_TOO_LARGE' : 'INVALID_FRAME',
            'Invalid browser camera frame for continuous ingest',
          ),
        );
      }

      return new Promise<BrowserCameraContinuousAckMessage>((resolve, reject) => {
        const timer = setTimeout(() => {
          closeSocket(
            new BrowserCameraContinuousStreamError(
              'CONTINUOUS_INGEST_UNAVAILABLE',
              'Timed out waiting for continuous ingest frame ack',
            ),
            true,
          );
        }, ackTimeoutMs);

        const onFrameAbort = () => {
          closeSocket(
            new BrowserCameraContinuousStreamError('CLOSED', 'Continuous ingest frame aborted'),
            false,
          );
        };
        frameSignal?.addEventListener('abort', onFrameAbort, { once: true });

        pendingAcks.push({
          sequence: frame.sequence,
          resolve,
          reject,
          cleanup: () => {
            clearTimeout(timer);
            frameSignal?.removeEventListener('abort', onFrameAbort);
          },
        });

        try {
          socket.send(encoded);
        } catch {
          closeSocket(
            new BrowserCameraContinuousStreamError(
              'NETWORK_ERROR',
              'Failed to send continuous ingest frame',
            ),
            true,
          );
        }
      });
    },
    reauth(nextToken, reauthSignal) {
      if (isClosed || socket.readyState !== WS_OPEN) {
        return Promise.reject(
          lastCloseError ??
            new BrowserCameraContinuousStreamError('CLOSED', 'Continuous ingest stream is closed'),
        );
      }
      if (ready.supportsReauth !== true) {
        return Promise.reject(
          new BrowserCameraContinuousStreamError(
            'UNSUPPORTED',
            'Continuous ingest server does not support in-band reauthentication',
          ),
        );
      }
      if (pendingReauth !== null) {
        return Promise.reject(
          new BrowserCameraContinuousStreamError(
            'RATE_LIMITED',
            'A continuous ingest reauthentication is already in flight',
          ),
        );
      }
      if (reauthSignal?.aborted) {
        return Promise.reject(
          new BrowserCameraContinuousStreamError(
            'CLOSED',
            'Continuous ingest reauthentication aborted',
          ),
        );
      }
      if (typeof globalThis.crypto?.randomUUID !== 'function') {
        return Promise.reject(
          new BrowserCameraContinuousStreamError(
            'UNSUPPORTED',
            'crypto.randomUUID is unavailable for continuous ingest reauthentication',
          ),
        );
      }

      const requestId = globalThis.crypto.randomUUID();
      const encoded = JSON.stringify({
        type: 'reauth',
        v: BROWSER_CAMERA_CONTINUOUS_INGEST_VERSION,
        requestId,
        token: nextToken,
      });
      try {
        parseBrowserContinuousReauthMessage(encoded);
      } catch {
        return Promise.reject(
          new BrowserCameraContinuousStreamError(
            'UNAUTHORIZED',
            'Continuous ingest reauthentication token is invalid',
          ),
        );
      }

      return new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          closeSocket(
            new BrowserCameraContinuousStreamError(
              'CONTINUOUS_INGEST_UNAVAILABLE',
              'Timed out waiting for continuous ingest reauthentication ack',
            ),
            true,
          );
        }, handshakeTimeoutMs);

        const onReauthAbort = () => {
          closeSocket(
            new BrowserCameraContinuousStreamError(
              'CLOSED',
              'Continuous ingest reauthentication aborted',
            ),
            false,
          );
        };
        reauthSignal?.addEventListener('abort', onReauthAbort, { once: true });

        pendingReauth = {
          requestId,
          resolve,
          reject,
          cleanup: () => {
            clearTimeout(timer);
            reauthSignal?.removeEventListener('abort', onReauthAbort);
          },
        };

        try {
          socket.send(encoded);
        } catch {
          closeSocket(
            new BrowserCameraContinuousStreamError(
              'NETWORK_ERROR',
              'Failed to send continuous ingest reauthentication message',
            ),
            true,
          );
        }
      });
    },
    close() {
      closeSocket(
        new BrowserCameraContinuousStreamError('CLOSED', 'Continuous ingest stream closed'),
        false,
      );
    },
  };
}
