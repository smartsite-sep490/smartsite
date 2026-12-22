import { LiveFaceMatcher } from './live-face-matcher.js';
import { LiveFaceOverlay } from './live-face-overlay.js';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import {
  HttpException,
  Inject,
  Injectable,
  Logger,
  Optional,
  type OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MAX_CAMERA_MEDIA_FRAME_BYTES } from '@smartsite/contracts/camera-preview';
import {
  CAMERA_PREVIEW_WS_AUTH_TIMEOUT_MS,
  CAMERA_PREVIEW_WS_MAX_CONTROL_BYTES,
  CAMERA_PREVIEW_WS_SEND_TIMEOUT_MS,
  parseCameraPreviewWebSocketAuthentication,
  type CameraPreviewWebSocketError,
  type CameraPreviewWebSocketMetadataVersion,
  type CameraPreviewWebSocketReady,
} from '@smartsite/contracts/camera-preview-websocket';
import { isUUID } from 'class-validator';
import { WebSocket, WebSocketServer, type RawData } from 'ws';
import type { BackendEnvironment } from '../../config/environment.js';
import { CameraPreviewService } from './camera-preview.service.js';

export const CAMERA_PREVIEW_WS_AUTH_TIMEOUT = Symbol('CAMERA_PREVIEW_WS_AUTH_TIMEOUT');
export const CAMERA_PREVIEW_WS_SEND_TIMEOUT = Symbol('CAMERA_PREVIEW_WS_SEND_TIMEOUT');

const PREVIEW_WS_PATH_RE = /^\/api\/v1\/sites\/([^/]+)\/cameras\/([^/]+)\/video-stream\/ws$/;
const MAX_PENDING_AUTH_HANDSHAKES = 16;
const MAX_PREVIEW_WS_BUFFERED_BYTES = 2 * MAX_CAMERA_MEDIA_FRAME_BYTES;
const CLOSE_GRACE_MS = 250;

const utf8Decoder = new TextDecoder('utf-8', { fatal: true });

type ActiveSessionHandle = {
  shutdown: () => Promise<void>;
};

function rawDataToBuffer(raw: RawData): Buffer {
  if (Buffer.isBuffer(raw)) return raw;
  if (Array.isArray(raw)) return Buffer.concat(raw);
  return Buffer.from(raw);
}

function rejectUpgrade(socket: Duplex, statusCode: number, reason: string): void {
  if (!socket.destroyed) {
    socket.write(`HTTP/1.1 ${statusCode} ${reason}\r\nConnection: close\r\n\r\n`);
    socket.destroy();
  }
}

function safeTerminateSocket(socket: WebSocket): void {
  try {
    socket.terminate();
  } catch {
    // Ignore late teardown transport errors.
  }
}

function mapPreviewStreamError(error: unknown): CameraPreviewWebSocketError {
  if (error instanceof HttpException) {
    switch (error.getStatus()) {
      case 401:
        return { type: 'error', status: 401, code: 'UNAUTHORIZED' };
      case 403:
        return { type: 'error', status: 403, code: 'FORBIDDEN' };
      case 404:
        return { type: 'error', status: 404, code: 'NOT_FOUND' };
      case 429:
        return { type: 'error', status: 429, code: 'RATE_LIMITED' };
      default:
        return { type: 'error', status: 503, code: 'UNAVAILABLE' };
    }
  }
  return { type: 'error', status: 503, code: 'UNAVAILABLE' };
}

/**
 * Authenticated native WebSocket gateway for scoped camera preview streams.
 *
 * Cloud Run HTTP/1.1 does not reliably propagate client disconnect to containers;
 * native WebSocket close/error immediately aborts the underlying CameraPreviewService
 * generator and awaits cleanup so viewers release their shared feed promptly.
 */
@Injectable()
export class CameraPreviewWebSocketGateway implements OnModuleDestroy {
  private readonly liveFaceLogger = new Logger(CameraPreviewWebSocketGateway.name);
  private readonly wss = new WebSocketServer({
    noServer: true,
    maxPayload: CAMERA_PREVIEW_WS_MAX_CONTROL_BYTES,
    perMessageDeflate: false,
  });
  private readonly pendingSessions = new Set<ActiveSessionHandle>();
  private readonly activeSessions = new Set<ActiveSessionHandle>();
  private shuttingDown = false;

  constructor(
    private readonly config: ConfigService<BackendEnvironment, true>,
    private readonly previews: CameraPreviewService,
    @Optional()
    @Inject(CAMERA_PREVIEW_WS_AUTH_TIMEOUT)
    private readonly authTimeoutMs: number = CAMERA_PREVIEW_WS_AUTH_TIMEOUT_MS,
    @Optional()
    @Inject(CAMERA_PREVIEW_WS_SEND_TIMEOUT)
    private readonly sendTimeoutMs: number = CAMERA_PREVIEW_WS_SEND_TIMEOUT_MS,
    @Optional() private readonly face?: LiveFaceMatcher,
  ) {}

  async onModuleDestroy(): Promise<void> {
    this.shuttingDown = true;
    const sessions = [...new Set([...this.pendingSessions, ...this.activeSessions])];
    this.pendingSessions.clear();
    this.activeSessions.clear();
    await Promise.allSettled(sessions.map((session) => session.shutdown()));
    for (const client of this.wss.clients) {
      safeTerminateSocket(client);
    }
    await new Promise<void>((resolve) => {
      this.wss.close(() => resolve());
    });
  }

  private isOriginAllowed(originHeader: string | undefined): boolean {
    if (originHeader === undefined) return true;
    if (!originHeader) return false;
    const allowed = this.config.get('CORS_ORIGINS', { infer: true });
    if (!Array.isArray(allowed) || allowed.length === 0) return false;
    return allowed.includes(originHeader);
  }

  /**
   * Delegated HTTP upgrade handler invoked by the single upgrade owner.
   * Returns `false` for unmatched paths so existing ingest / 404 handling stays authoritative.
   */
  handleUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer): boolean {
    const rawUrl = request.url ?? '';
    const pathname = rawUrl.split('?', 1)[0] ?? '';
    const match = PREVIEW_WS_PATH_RE.exec(pathname);
    if (!match) {
      return false;
    }

    if (this.shuttingDown) {
      rejectUpgrade(socket, 503, 'Service Unavailable');
      return true;
    }
    if ((request.method ?? '').toUpperCase() !== 'GET') {
      rejectUpgrade(socket, 405, 'Method Not Allowed');
      return true;
    }
    if (rawUrl.includes('?')) {
      rejectUpgrade(socket, 400, 'Bad Request');
      return true;
    }
    if (!this.isOriginAllowed(request.headers.origin)) {
      rejectUpgrade(socket, 403, 'Forbidden');
      return true;
    }

    const siteId = match[1]!.toLowerCase();
    const cameraId = match[2]!.toLowerCase();
    if (!isUUID(siteId) || !isUUID(cameraId)) {
      rejectUpgrade(socket, 400, 'Bad Request');
      return true;
    }

    if (this.pendingSessions.size >= MAX_PENDING_AUTH_HANDSHAKES) {
      rejectUpgrade(socket, 503, 'Service Unavailable');
      return true;
    }

    this.wss.handleUpgrade(request, socket, head, (client) => {
      this.startSession(client, { siteId, cameraId });
    });
    return true;
  }

  private sendBoundedText(
    client: WebSocket,
    payload: string,
    signal: AbortSignal,
  ): Promise<boolean> {
    if (signal.aborted || client.readyState !== WebSocket.OPEN) {
      return Promise.resolve(false);
    }
    const payloadBytes = Buffer.byteLength(payload, 'utf8');
    if (
      client.bufferedAmount > MAX_PREVIEW_WS_BUFFERED_BYTES ||
      client.bufferedAmount + payloadBytes > MAX_PREVIEW_WS_BUFFERED_BYTES
    ) {
      return Promise.resolve(false);
    }

    return new Promise<boolean>((resolve) => {
      let settled = false;
      const finish = (ok: boolean) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal.removeEventListener('abort', onAbort);
        client.off('close', onDisconnect);
        client.off('error', onDisconnect);
        resolve(ok);
      };
      const onAbort = () => finish(false);
      const onDisconnect = () => finish(false);
      const timer = setTimeout(() => finish(false), this.sendTimeoutMs);
      signal.addEventListener('abort', onAbort, { once: true });
      client.once('close', onDisconnect);
      client.once('error', onDisconnect);

      try {
        client.send(payload, (err?: Error) => {
          if (err || signal.aborted || client.readyState !== WebSocket.OPEN) {
            finish(false);
            return;
          }
          finish(client.bufferedAmount <= MAX_PREVIEW_WS_BUFFERED_BYTES);
        });
      } catch {
        finish(false);
      }
    });
  }

  private startSession(client: WebSocket, scope: { siteId: string; cameraId: string }): void {
    let state: 'AWAITING_AUTH' | 'AUTHENTICATING' | 'STREAMING' | 'CLOSED' = 'AWAITING_AUTH';
    let streamStarted = false;
    const isClosed = () => state === 'CLOSED';
    const isStreaming = () => state === 'STREAMING';
    const controller = new AbortController();
    const errorSendController = new AbortController();
    let streamFinished: Promise<void> = Promise.resolve();
    let closeGraceTimer: ReturnType<typeof setTimeout> | null = null;

    const clearCloseGraceTimer = () => {
      if (closeGraceTimer) {
        clearTimeout(closeGraceTimer);
        closeGraceTimer = null;
      }
    };

    const scheduleTerminateFallback = () => {
      if (closeGraceTimer || client.readyState === WebSocket.CLOSED) return;
      closeGraceTimer = setTimeout(() => {
        closeGraceTimer = null;
        if (client.readyState !== WebSocket.CLOSED) {
          safeTerminateSocket(client);
        }
      }, CLOSE_GRACE_MS);
    };

    const closeSocket = (wsCode: number, forceTerminate = false) => {
      if (forceTerminate) {
        clearCloseGraceTimer();
        safeTerminateSocket(client);
        return;
      }
      if (client.readyState === WebSocket.OPEN) {
        try {
          client.close(wsCode);
          scheduleTerminateFallback();
        } catch {
          safeTerminateSocket(client);
        }
      } else if (client.readyState === WebSocket.CLOSING) {
        // Preserve already-queued close code (e.g. ws 1009 oversize frame) with bounded fallback.
        scheduleTerminateFallback();
      } else if (client.readyState !== WebSocket.CLOSED) {
        safeTerminateSocket(client);
      }
    };

    const beginClose = (wsCode: number, forceTerminate = false) => {
      if (isClosed()) {
        if (forceTerminate) closeSocket(wsCode, true);
        return;
      }
      state = 'CLOSED';
      clearTimeout(authTimer);
      controller.abort();
      errorSendController.abort();
      if (!streamStarted) {
        this.pendingSessions.delete(sessionHandle);
      }
      closeSocket(wsCode, forceTerminate);
    };

    const sendErrorAndClose = async (errorControl: CameraPreviewWebSocketError, wsCode = 1008) => {
      if (isClosed()) return;
      state = 'CLOSED';
      clearTimeout(authTimer);
      controller.abort();
      try {
        const sent = await this.sendBoundedText(
          client,
          JSON.stringify(errorControl),
          errorSendController.signal,
        );
        closeSocket(wsCode, !sent);
      } finally {
        if (!streamStarted) {
          this.pendingSessions.delete(sessionHandle);
        }
      }
    };

    const sessionHandle: ActiveSessionHandle = {
      shutdown: async () => {
        errorSendController.abort();
        beginClose(1001, false);
        await streamFinished;
        if (client.readyState !== WebSocket.CLOSED) {
          closeSocket(1001, true);
        }
      },
    };

    this.pendingSessions.add(sessionHandle);

    const authTimer = setTimeout(() => {
      if (state !== 'AWAITING_AUTH') return;
      void sendErrorAndClose({ type: 'error', status: 401, code: 'UNAUTHORIZED' }, 1008);
    }, this.authTimeoutMs);

    client.on('close', () => {
      clearCloseGraceTimer();
      beginClose(1000, false);
    });

    client.on('error', () => {
      // Do not clobber ws-generated 1009 close frame when readyState is already CLOSING.
      beginClose(1011, client.readyState !== WebSocket.CLOSING);
    });

    const runPreviewStream = async (
      accessToken: string,
      metadataVersion: CameraPreviewWebSocketMetadataVersion,
      optIn: boolean,
    ): Promise<void> => {
      const overlay =
        metadataVersion === 2 && optIn && this.face
          ? new LiveFaceOverlay(this.face, scope.siteId, controller.signal)
          : undefined;
      const stream =
        metadataVersion === 2
          ? this.previews.videoV2Emissions(
              accessToken,
              scope.siteId,
              scope.cameraId,
              controller.signal,
              { allowRawOnUnsupportedQuery: true },
            )
          : this.previews.video(accessToken, scope.siteId, scope.cameraId, controller.signal, {
              overlayVersion: 1,
            });
      try {
        let next = await stream.next();
        if (controller.signal.aborted || isClosed()) return;
        if (next.done) {
          await sendErrorAndClose({ type: 'error', status: 503, code: 'UNAVAILABLE' }, 1008);
          return;
        }

        const ready: CameraPreviewWebSocketReady = { type: 'ready', metadataVersion };
        if (!(await this.sendBoundedText(client, JSON.stringify(ready), controller.signal))) {
          beginClose(1011, true);
          return;
        }
        if (controller.signal.aborted || isClosed()) return;
        state = 'STREAMING';
        this.pendingSessions.delete(sessionHandle);
        this.activeSessions.add(sessionHandle);

        while (!next.done && !controller.signal.aborted && isStreaming()) {
          const packets = Array.isArray(next.value) ? next.value : [next.value];
          for (const packet of packets) {
            if (controller.signal.aborted || !isStreaming()) return;
            const sent = await this.sendBoundedText(
              client,
              overlay ? overlay.serialize(packet) : JSON.stringify(packet),
              controller.signal,
            );
            if (!sent) {
              beginClose(1011, true);
              return;
            }
          }
          next = await stream.next();
        }

        if (!controller.signal.aborted && isStreaming()) {
          beginClose(1000, false);
        }
      } catch (error) {
        if (!controller.signal.aborted && !isClosed()) {
          await sendErrorAndClose(mapPreviewStreamError(error), 1008);
        }
      } finally {
        controller.abort();
        if (overlay) {
          this.liveFaceLogger.log({
            event: 'camera.live_face.closed',
            cameraId: scope.cameraId,
            ...overlay.summary(),
          });
        }
        await stream.return(undefined).catch(() => undefined);
        this.pendingSessions.delete(sessionHandle);
        this.activeSessions.delete(sessionHandle);
        if (!isClosed()) {
          beginClose(1000, false);
        }
      }
    };

    client.on('message', (raw: RawData, isBinary: boolean) => {
      if (state === 'CLOSED') return;

      const buffer = rawDataToBuffer(raw);
      if (buffer.byteLength > CAMERA_PREVIEW_WS_MAX_CONTROL_BYTES) {
        beginClose(1009, false);
        return;
      }
      if (isBinary) {
        beginClose(1008, false);
        return;
      }
      if (state !== 'AWAITING_AUTH') {
        beginClose(1008, false);
        return;
      }

      let rawText: string;
      try {
        rawText = utf8Decoder.decode(buffer);
      } catch {
        beginClose(1008, false);
        return;
      }

      let auth: ReturnType<typeof parseCameraPreviewWebSocketAuthentication>;
      try {
        auth = parseCameraPreviewWebSocketAuthentication(rawText);
      } catch {
        beginClose(1008, false);
        return;
      }

      clearTimeout(authTimer);
      if (this.shuttingDown || state !== 'AWAITING_AUTH') {
        beginClose(1001, false);
        return;
      }

      state = 'AUTHENTICATING';
      streamStarted = true;
      streamFinished = runPreviewStream(
        auth.accessToken,
        auth.metadataVersion,
        auth.liveFace === true,
      );
    });
  }
}
