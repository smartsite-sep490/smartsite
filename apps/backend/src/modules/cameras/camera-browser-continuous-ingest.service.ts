import type { IncomingMessage, Server as HttpServer } from 'node:http';
import type { Duplex } from 'node:stream';
import { Inject, Injectable, Optional, type OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  BROWSER_CAMERA_CONTINUOUS_INGEST_VERSION,
  BROWSER_CAMERA_CONTINUOUS_LEASE_RENEW_INTERVAL_MS,
  BROWSER_CAMERA_CONTINUOUS_MAX_BINARY_MESSAGE_BYTES,
  BROWSER_CAMERA_CONTINUOUS_MAX_CONTROL_BYTES,
  BROWSER_CAMERA_CONTINUOUS_MAX_FRAME_BYTES,
  BROWSER_CAMERA_CONTINUOUS_TARGET_INTERVAL_MS,
  BROWSER_CAMERA_UPLINK_DEFAULT_MAX_HEIGHT,
  BROWSER_CAMERA_UPLINK_DEFAULT_MAX_WIDTH,
  BROWSER_CAMERA_UPLINK_SLIDING_LEASE_TTL_MS,
  decodeContinuousBrowserFrame,
  isFreshBrowserUplinkTimestamp,
  isJpegPayload,
  parseBrowserContinuousAuthMessage,
  parseBrowserContinuousServerMessage,
  type BrowserCameraContinuousErrorCode,
} from '@smartsite/contracts/browser-camera-uplink';
import { decodeConfigurationJpeg } from '@smartsite/contracts/camera-configuration-image';
import { isUUID } from 'class-validator';
import type { DataSource } from 'typeorm';
import { WebSocket, WebSocketServer, type RawData } from 'ws';
import type { BackendEnvironment } from '../../config/environment.js';
import { CameraStatus } from '../../database/entities/enums.js';
import { UserRole } from '../../database/entities/user.entity.js';
import { AuthService } from '../auth/auth.service.js';
import { CameraConfigurationService } from './camera-configuration.service.js';
import {
  isCameraUpstreamSourceCurrent,
  resolveCameraUpstreamSource,
  type ActiveCameraUpstreamSource,
  type AssignedPhysicalPreviewSource,
} from './camera-assigned-preview-source.js';

export const CAMERA_CONTINUOUS_INGEST_CLOCK = Symbol('CAMERA_CONTINUOUS_INGEST_CLOCK');
export const CAMERA_CONTINUOUS_INGEST_WS_FACTORY = Symbol('CAMERA_CONTINUOUS_INGEST_WS_FACTORY');

export type UpstreamWsFactory = (url: string, headers: Record<string, string>) => WebSocket;

const UPGRADE_PATH_RE =
  /^\/api\/v1\/sites\/([0-9a-fA-F-]{36})\/cameras\/([0-9a-fA-F-]{36})\/browser-uplink\/([0-9a-fA-F-]{36})\/stream$/;

const AUTH_HANDSHAKE_TIMEOUT_MS = 3_000;
const UPSTREAM_CONNECT_TIMEOUT_MS = 3_000;
const UPSTREAM_ACK_TIMEOUT_MS = 2_000;
const IDLE_FRAME_TIMEOUT_MS = 10_000;
const MAX_TOTAL_CONTINUOUS_INGEST_STREAMS = 8;

function rawDataToBuffer(raw: RawData): Buffer {
  if (Buffer.isBuffer(raw)) return raw;
  if (Array.isArray(raw)) return Buffer.concat(raw);
  return Buffer.from(raw);
}

function returnedRows<T>(rawResult: unknown): T[] {
  if (!Array.isArray(rawResult)) return [];
  if (rawResult.length === 2 && Array.isArray(rawResult[0]) && typeof rawResult[1] === 'number') {
    return rawResult[0] as T[];
  }
  return rawResult as T[];
}

function isValidJpegDimensions(jpegBytes: Buffer, width: number, height: number): boolean {
  if (
    !isJpegPayload(jpegBytes) ||
    jpegBytes.byteLength > BROWSER_CAMERA_CONTINUOUS_MAX_FRAME_BYTES ||
    width > BROWSER_CAMERA_UPLINK_DEFAULT_MAX_WIDTH ||
    height > BROWSER_CAMERA_UPLINK_DEFAULT_MAX_HEIGHT
  ) {
    return false;
  }
  try {
    decodeConfigurationJpeg({
      imageDataUrl: `data:image/jpeg;base64,${jpegBytes.toString('base64')}`,
      width,
      height,
    });
    return true;
  } catch {
    return false;
  }
}

function toUpstreamWsUrl(origin: string): string {
  const url = new URL('/v1/realtime/browser-ingest', origin);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return url.href;
}

function mapUpstreamErrorCode(rawCode: unknown): BrowserCameraContinuousErrorCode {
  if (rawCode === 'FRAME_TOO_LARGE') return 'FRAME_TOO_LARGE';
  if (rawCode === 'FRAME_STALE') return 'FRAME_STALE';
  if (rawCode === 'LEASE_EXPIRED' || rawCode === 'INGEST_IDLE_TIMEOUT') return 'LEASE_EXPIRED';
  if (rawCode === 'GENERATION_REVOKED' || rawCode === 'CONTINUOUS_INGEST_UNAVAILABLE') {
    return 'CONTINUOUS_INGEST_UNAVAILABLE';
  }
  if (
    rawCode === 'INVALID_FRAME' ||
    rawCode === 'LEASE_MISMATCH' ||
    rawCode === 'NON_MONOTONIC_SEQUENCE' ||
    rawCode === 'UNSUPPORTED_FRAME_TYPE'
  ) {
    return 'INVALID_FRAME';
  }
  if (rawCode === 'REVOKED' || rawCode === 'UNAUTHORIZED' || rawCode === 'FORBIDDEN') {
    return rawCode;
  }
  if (rawCode === 'RATE_LIMITED') return 'RATE_LIMITED';
  return 'UNAVAILABLE';
}

function sendJson(socket: WebSocket, payload: Record<string, unknown>): void {
  if (socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(payload));
  }
}

function rejectUpgrade(socket: Duplex, statusCode: number, reason: string): void {
  if (!socket.destroyed) {
    socket.write(`HTTP/1.1 ${statusCode} ${reason}\r\nConnection: close\r\n\r\n`);
    socket.destroy();
  }
}

/**
 * Authenticated continuous browser-webcam WSS relay to the camera's single-owner assigned AI host.
 *
 * Security & persistence invariants:
 * - Zero JPEG bytes written to PostgreSQL on the continuous hot path (lease TTL heartbeat only).
 * - Rejects query parameters on upgrade (never puts Bearer tokens in URLs).
 * - Strict Origin validation against configured CORS_ORIGINS.
 * - Strict 1-in-flight backpressure per camera and bounded process concurrency (max 1/camera, 8/process).
 * - Zero timer-cached permissions: every binary frame re-verifies user authority, active lease ownership,
 *   camera status, and assigned AI worker generation liveness fail-closed before forwarding.
 */
@Injectable()
export class CameraBrowserContinuousIngestService implements OnModuleDestroy {
  private readonly wss = new WebSocketServer({
    noServer: true,
    maxPayload: BROWSER_CAMERA_CONTINUOUS_MAX_BINARY_MESSAGE_BYTES,
    perMessageDeflate: false,
  });
  private readonly activeByCamera = new Map<string, () => void>();
  private readonly attachedServers = new Map<
    HttpServer,
    (req: IncomingMessage, socket: Duplex, head: Buffer) => void
  >();
  private shuttingDown = false;

  constructor(
    private readonly config: ConfigService<BackendEnvironment, true>,
    private readonly auth: AuthService,
    private readonly cameras: CameraConfigurationService,
    private readonly database: DataSource,
    @Optional()
    @Inject(CAMERA_CONTINUOUS_INGEST_CLOCK)
    private readonly clock: () => number = Date.now,
    @Optional()
    @Inject(CAMERA_CONTINUOUS_INGEST_WS_FACTORY)
    private readonly upstreamWsFactory: UpstreamWsFactory = (url, headers) =>
      new WebSocket(url, {
        headers,
        handshakeTimeout: UPSTREAM_CONNECT_TIMEOUT_MS,
        maxPayload: BROWSER_CAMERA_CONTINUOUS_MAX_CONTROL_BYTES,
        perMessageDeflate: false,
      }),
  ) {}

  attachToServer(server: HttpServer): void {
    if (this.attachedServers.has(server)) return;
    const listener = (request: IncomingMessage, socket: Duplex, head: Buffer) => {
      this.handleUpgrade(request, socket, head);
    };
    this.attachedServers.set(server, listener);
    server.on('upgrade', listener);
  }

  onModuleDestroy(): void {
    this.shuttingDown = true;
    for (const [server, listener] of this.attachedServers) {
      server.off('upgrade', listener);
    }
    this.attachedServers.clear();
    for (const closeSession of [...this.activeByCamera.values()]) {
      closeSession();
    }
    this.activeByCamera.clear();
    for (const client of this.wss.clients) {
      client.terminate();
    }
    this.wss.close();
  }

  private isOriginAllowed(originHeader: string | undefined): boolean {
    if (!originHeader) return true;
    const allowed = this.config.get('CORS_ORIGINS', { infer: true });
    if (!Array.isArray(allowed) || allowed.length === 0) return false;
    return allowed.includes(originHeader);
  }

  private handleUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void {
    const rawUrl = request.url ?? '';
    const pathname = rawUrl.split('?', 1)[0] ?? '';
    const match = UPGRADE_PATH_RE.exec(pathname);
    if (!match) {
      // Only handle our exact browser-uplink stream path; reject unknown upgrade paths cleanly.
      return;
    }
    if (this.shuttingDown) {
      rejectUpgrade(socket, 503, 'Service Unavailable');
      return;
    }
    if (this.config.get('BROWSER_CAMERA_UPLINK_ENABLED', { infer: true }) !== true) {
      rejectUpgrade(socket, 501, 'Not Implemented');
      return;
    }
    if (rawUrl.includes('?')) {
      rejectUpgrade(socket, 400, 'Bad Request');
      return;
    }
    if (!this.isOriginAllowed(request.headers.origin)) {
      rejectUpgrade(socket, 403, 'Forbidden');
      return;
    }
    const siteId = match[1]!.toLowerCase();
    const cameraId = match[2]!.toLowerCase();
    const leaseId = match[3]!.toLowerCase();
    if (!isUUID(siteId) || !isUUID(cameraId) || !isUUID(leaseId)) {
      rejectUpgrade(socket, 400, 'Bad Request');
      return;
    }

    const cameraKey = `${siteId}:${cameraId}`;
    if (
      this.activeByCamera.has(cameraKey) ||
      this.activeByCamera.size >= MAX_TOTAL_CONTINUOUS_INGEST_STREAMS
    ) {
      rejectUpgrade(socket, 409, 'Conflict');
      return;
    }

    this.wss.handleUpgrade(request, socket, head, (client) => {
      this.startSession(client, { siteId, cameraId, leaseId, cameraKey });
    });
  }

  private async authorizeSiteManager(
    token: string,
    siteId: string,
  ): Promise<{ userId: string; sessionId: string }> {
    if (this.shuttingDown) throw new Error('REVOKED');
    const authResult = await this.auth.authenticate(token);
    if (this.shuttingDown) throw new Error('REVOKED');
    const user = authResult.user;
    const isManager =
      user.isActive &&
      !user.mustChangePassword &&
      user.roleAssignments.some(
        (assignment) =>
          assignment.role === UserRole.SITE_MANAGER && assignment.siteId?.toLowerCase() === siteId,
      );
    if (!isManager) {
      throw new Error('FORBIDDEN');
    }
    return {
      userId: user.id.toLowerCase(),
      sessionId: authResult.sessionId.toLowerCase(),
    };
  }

  private async requireScopedCamera(siteId: string, cameraId: string) {
    const camera = await this.cameras.get(siteId, cameraId);
    if (
      camera.siteId.toLowerCase() !== siteId ||
      camera.id.toLowerCase() !== cameraId ||
      camera.type === 'GATE' ||
      camera.status !== CameraStatus.ACTIVE
    ) {
      throw new Error('UNAVAILABLE');
    }
    return camera;
  }

  private async verifyOrRenewLease(
    siteId: string,
    cameraId: string,
    leaseId: string,
    userId: string,
    sessionId: string,
    nowMs: number,
    shouldRenew: boolean,
  ): Promise<boolean> {
    const nowDate = new Date(nowMs);
    if (shouldRenew) {
      const nextExpiresAt = new Date(nowMs + BROWSER_CAMERA_UPLINK_SLIDING_LEASE_TTL_MS);
      const rows = returnedRows<{ lease_id?: string }>(
        await this.database.query(
          `UPDATE camera_browser_uplink_frame
           SET lease_expires_at = $6,
               updated_at = $7
           WHERE camera_id = $1
             AND site_id = $2
             AND lease_id = $3
             AND owner_user_id = $4
             AND owner_auth_session_id = $5
             AND state = 'ACTIVE'
             AND lease_expires_at > $7
           RETURNING lease_id`,
          [cameraId, siteId, leaseId, userId, sessionId, nextExpiresAt, nowDate],
        ),
      );
      return rows.length === 1;
    }
    const rows = returnedRows<Record<string, unknown>>(
      await this.database.query(
        `SELECT 1 AS ok
         FROM camera_browser_uplink_frame
         WHERE camera_id = $1
           AND site_id = $2
           AND lease_id = $3
           AND owner_user_id = $4
           AND owner_auth_session_id = $5
           AND state = 'ACTIVE'
           AND lease_expires_at > $6`,
        [cameraId, siteId, leaseId, userId, sessionId, nowDate],
      ),
    );
    return rows.length === 1;
  }

  private openUpstreamSocket(
    assignment: AssignedPhysicalPreviewSource,
    cameraId: string,
    cameraExternalId: string,
    leaseId: string,
  ): Promise<WebSocket> {
    const serviceToken = this.config.get('SMARTSITE_AI_SERVICE_TOKEN', { infer: true });
    if (!serviceToken) {
      return Promise.reject(new Error('CONTINUOUS_INGEST_UNAVAILABLE'));
    }
    const wsUrl = toUpstreamWsUrl(assignment.origin);
    const upstream = this.upstreamWsFactory(wsUrl, {
      Authorization: `Bearer ${serviceToken}`,
      'X-SmartSite-Camera-Id': cameraId,
      'X-SmartSite-Worker-Generation': assignment.generationId,
      'X-SmartSite-Browser-Lease-Id': leaseId,
      'X-SmartSite-Camera-External-Id': cameraExternalId,
    });
    return new Promise<WebSocket>((resolve, reject) => {
      let verifiedGeneration = false;
      const safeTerminate = () => {
        upstream.on('error', () => {
          // Swallow ws "closed before connection was established" error on intentional abort.
        });
        try {
          upstream.terminate();
        } catch {
          // ignore
        }
      };
      const timer = setTimeout(() => {
        cleanup();
        safeTerminate();
        reject(new Error('CONTINUOUS_INGEST_UNAVAILABLE'));
      }, UPSTREAM_CONNECT_TIMEOUT_MS);
      const cleanup = () => {
        clearTimeout(timer);
        upstream.off('upgrade', onUpgrade);
        upstream.off('open', onOpen);
        upstream.off('error', onError);
        upstream.off('close', onClose);
      };
      const onUpgrade = (response: IncomingMessage) => {
        const rawHeader = response.headers['x-smartsite-worker-generation'];
        const responseGeneration =
          typeof rawHeader === 'string' ? rawHeader.trim().toLowerCase() : null;
        if (responseGeneration !== assignment.generationId.toLowerCase()) {
          cleanup();
          safeTerminate();
          reject(new Error('CONTINUOUS_INGEST_UNAVAILABLE'));
          return;
        }
        verifiedGeneration = true;
      };
      const onOpen = () => {
        cleanup();
        if (!verifiedGeneration) {
          safeTerminate();
          reject(new Error('CONTINUOUS_INGEST_UNAVAILABLE'));
          return;
        }
        resolve(upstream);
      };
      const onError = () => {
        cleanup();
        safeTerminate();
        reject(new Error('CONTINUOUS_INGEST_UNAVAILABLE'));
      };
      const onClose = () => {
        cleanup();
        reject(new Error('CONTINUOUS_INGEST_UNAVAILABLE'));
      };
      upstream.once('upgrade', onUpgrade);
      upstream.once('open', onOpen);
      upstream.once('error', onError);
      upstream.once('close', onClose);
    });
  }

  private startSession(
    client: WebSocket,
    scope: { siteId: string; cameraId: string; leaseId: string; cameraKey: string },
  ): void {
    let closed = false;
    let authenticated = false;
    let inFlight = false;
    let token = '';
    let ownerUserId = '';
    let ownerSessionId = '';
    let cameraExternalId = '';
    let assignedSource: ActiveCameraUpstreamSource | null = null;
    let upstream: WebSocket | null = null;
    let lastSequence = 0;
    let lastLeaseRenewMs = 0;
    let pendingAckResolve:
      ((msg: ReturnType<typeof parseBrowserContinuousServerMessage>) => void) | null = null;
    let pendingAckReject: ((err: Error) => void) | null = null;
    let idleTimer: ReturnType<typeof setTimeout> | null = null;

    const failAndClose = (
      code: BrowserCameraContinuousErrorCode,
      message: string,
      wsCode = 1008,
    ) => {
      if (closed) return;
      sendJson(client, {
        type: 'error',
        v: BROWSER_CAMERA_CONTINUOUS_INGEST_VERSION,
        code,
        message,
      });
      closeAll(wsCode);
    };

    const closeAll = (wsCode = 1000) => {
      if (closed) return;
      closed = true;
      clearTimeout(authTimer);
      if (idleTimer) {
        clearTimeout(idleTimer);
        idleTimer = null;
      }
      if (pendingAckReject) {
        const reject = pendingAckReject;
        pendingAckResolve = null;
        pendingAckReject = null;
        reject(new Error('CLOSED'));
      }
      if (this.activeByCamera.get(scope.cameraKey) === closeAll) {
        this.activeByCamera.delete(scope.cameraKey);
      }
      if (upstream) {
        try {
          if (upstream.readyState === WebSocket.OPEN) upstream.close(1000);
          else upstream.terminate();
        } catch {
          // ignore close errors
        }
        upstream = null;
      }
      try {
        if (client.readyState === WebSocket.OPEN) client.close(wsCode);
        else client.terminate();
      } catch {
        // ignore close errors
      }
    };

    const refreshIdleTimer = () => {
      if (idleTimer) clearTimeout(idleTimer);
      if (closed) return;
      idleTimer = setTimeout(() => {
        failAndClose('LEASE_EXPIRED', 'Continuous ingest idle timeout');
      }, IDLE_FRAME_TIMEOUT_MS);
    };

    this.activeByCamera.set(scope.cameraKey, closeAll);

    const authTimer = setTimeout(() => {
      failAndClose('UNAUTHORIZED', 'Authentication handshake timed out');
    }, AUTH_HANDSHAKE_TIMEOUT_MS);

    client.on('close', () => closeAll(1000));
    client.on('error', () => closeAll(1011));

    const handleAuthMessage = async (raw: RawData, isBinary: boolean) => {
      if (isBinary) {
        failAndClose('UNAUTHORIZED', 'First continuous ingest message must be JSON auth');
        return;
      }
      let authMsg: ReturnType<typeof parseBrowserContinuousAuthMessage>;
      try {
        authMsg = parseBrowserContinuousAuthMessage(rawDataToBuffer(raw));
      } catch {
        failAndClose('UNAUTHORIZED', 'Invalid authentication handshake message');
        return;
      }
      clearTimeout(authTimer);

      let principal: { userId: string; sessionId: string };
      try {
        principal = await this.authorizeSiteManager(authMsg.token, scope.siteId);
      } catch (err) {
        const code: BrowserCameraContinuousErrorCode =
          err instanceof Error && err.message === 'FORBIDDEN' ? 'FORBIDDEN' : 'UNAUTHORIZED';
        failAndClose(code, 'Camera continuous ingest authorization failed');
        return;
      }
      if (closed) return;

      let camera: Awaited<ReturnType<CameraBrowserContinuousIngestService['requireScopedCamera']>>;
      try {
        camera = await this.requireScopedCamera(scope.siteId, scope.cameraId);
      } catch {
        failAndClose('UNAVAILABLE', 'Camera is unavailable for continuous ingest');
        return;
      }
      if (closed) return;

      const nowMs = this.clock();
      const leaseOk = await this.verifyOrRenewLease(
        scope.siteId,
        scope.cameraId,
        scope.leaseId,
        principal.userId,
        principal.sessionId,
        nowMs,
        true,
      );
      if (closed) return;
      if (!leaseOk) {
        failAndClose('LEASE_EXPIRED', 'Browser camera capture lease is missing or expired');
        return;
      }

      const resolved = await resolveCameraUpstreamSource(
        this.config,
        this.database,
        scope.siteId,
        scope.cameraId,
        camera.externalId,
      );
      if (closed) return;
      if (
        resolved.kind !== 'ASSIGNED' ||
        resolved.assignment.streamSessionId.toLowerCase() !== scope.leaseId
      ) {
        failAndClose(
          'CONTINUOUS_INGEST_UNAVAILABLE',
          'No active assigned AI host for this browser capture lease',
        );
        return;
      }

      let upstreamSocket: WebSocket;
      try {
        upstreamSocket = await this.openUpstreamSocket(
          resolved.assignment,
          scope.cameraId,
          camera.externalId,
          scope.leaseId,
        );
      } catch {
        failAndClose('CONTINUOUS_INGEST_UNAVAILABLE', 'Assigned AI ingest host is unavailable');
        return;
      }
      if (closed) {
        upstreamSocket.terminate();
        return;
      }

      // Post-connect fail-closed recheck before declaring ready.
      try {
        await this.authorizeSiteManager(authMsg.token, scope.siteId);
      } catch {
        upstreamSocket.terminate();
        failAndClose('REVOKED', 'Session revoked during continuous ingest handshake');
        return;
      }
      if (closed) {
        upstreamSocket.terminate();
        return;
      }

      token = authMsg.token;
      ownerUserId = principal.userId;
      ownerSessionId = principal.sessionId;
      cameraExternalId = camera.externalId;
      assignedSource = resolved;
      upstream = upstreamSocket;
      lastLeaseRenewMs = nowMs;
      authenticated = true;

      upstreamSocket.on('message', (upRaw: RawData, upIsBinary: boolean) => {
        if (closed) return;
        if (upIsBinary) {
          failAndClose('UNAVAILABLE', 'Unexpected binary message from AI ingest host');
          return;
        }
        const rawText = rawDataToBuffer(upRaw).toString('utf8');
        let parsed: ReturnType<typeof parseBrowserContinuousServerMessage>;
        try {
          parsed = parseBrowserContinuousServerMessage(rawText);
        } catch {
          try {
            const rawObj = JSON.parse(rawText) as { type?: unknown; code?: unknown };
            if (rawObj && rawObj.type === 'error') {
              failAndClose(mapUpstreamErrorCode(rawObj.code), 'AI ingest host rejected frame');
              return;
            }
          } catch {
            // fall through to malformed control response
          }
          failAndClose('UNAVAILABLE', 'Malformed control response from AI ingest host');
          return;
        }
        if (parsed.type === 'error') {
          failAndClose(parsed.code, parsed.message ?? 'AI ingest host rejected frame');
          return;
        }
        if (pendingAckResolve) {
          const resolve = pendingAckResolve;
          pendingAckResolve = null;
          pendingAckReject = null;
          resolve(parsed);
        }
      });
      upstreamSocket.on('close', () => {
        if (!closed) {
          failAndClose('CONTINUOUS_INGEST_UNAVAILABLE', 'Assigned AI ingest host closed stream');
        }
      });
      upstreamSocket.on('error', () => {
        if (!closed) {
          failAndClose(
            'CONTINUOUS_INGEST_UNAVAILABLE',
            'Assigned AI ingest host connection failed',
          );
        }
      });

      refreshIdleTimer();
      sendJson(client, {
        type: 'ready',
        v: BROWSER_CAMERA_CONTINUOUS_INGEST_VERSION,
        leaseId: scope.leaseId,
        maxFrameBytes: BROWSER_CAMERA_CONTINUOUS_MAX_FRAME_BYTES,
        targetIntervalMs: BROWSER_CAMERA_CONTINUOUS_TARGET_INTERVAL_MS,
      });
    };

    const handleBinaryFrame = async (raw: RawData, isBinary: boolean) => {
      if (!isBinary) {
        failAndClose('INVALID_FRAME', 'Continuous ingest expects binary JPEG frames after auth');
        return;
      }
      if (inFlight) {
        failAndClose('RATE_LIMITED', 'Only one continuous ingest frame may be in flight');
        return;
      }
      inFlight = true;
      try {
        const buffer = rawDataToBuffer(raw);
        let decoded: ReturnType<typeof decodeContinuousBrowserFrame>;
        try {
          decoded = decodeContinuousBrowserFrame(buffer);
        } catch {
          failAndClose(
            buffer.byteLength > BROWSER_CAMERA_CONTINUOUS_MAX_BINARY_MESSAGE_BYTES
              ? 'FRAME_TOO_LARGE'
              : 'INVALID_FRAME',
            'Continuous browser frame envelope is invalid',
          );
          return;
        }

        const { header, jpegBytes } = decoded;
        if (header.leaseId.toLowerCase() !== scope.leaseId) {
          failAndClose('INVALID_FRAME', 'Frame leaseId does not match stream lease');
          return;
        }
        if (header.sequence <= lastSequence) {
          failAndClose('INVALID_FRAME', 'Frame sequence number must increase monotonically');
          return;
        }
        const nowMs = this.clock();
        if (!isFreshBrowserUplinkTimestamp(header.capturedAt, nowMs)) {
          failAndClose('FRAME_STALE', 'Frame timestamp is stale or too far in the future');
          return;
        }
        const jpegBuffer = Buffer.from(
          jpegBytes.buffer,
          jpegBytes.byteOffset,
          jpegBytes.byteLength,
        );
        if (!isValidJpegDimensions(jpegBuffer, header.width, header.height)) {
          failAndClose('INVALID_FRAME', 'JPEG markers or dimensions do not match declared bounds');
          return;
        }

        const shouldRenewLease =
          nowMs - lastLeaseRenewMs >= BROWSER_CAMERA_CONTINUOUS_LEASE_RENEW_INTERVAL_MS;

        // Strict per-frame fail-closed verification in parallel (ZERO permission timer caching,
        // ZERO jpeg_bytes written to PostgreSQL). Auth precedence is preserved via Promise.allSettled.
        const [principalResult, cameraResult, leaseResult, sourceResult] = await Promise.allSettled(
          [
            this.authorizeSiteManager(token, scope.siteId),
            this.requireScopedCamera(scope.siteId, scope.cameraId),
            this.verifyOrRenewLease(
              scope.siteId,
              scope.cameraId,
              scope.leaseId,
              ownerUserId,
              ownerSessionId,
              nowMs,
              shouldRenewLease,
            ),
            assignedSource
              ? isCameraUpstreamSourceCurrent(
                  this.config,
                  this.database,
                  scope.siteId,
                  scope.cameraId,
                  cameraExternalId,
                  assignedSource,
                )
              : Promise.resolve(false),
          ],
        );
        if (closed) return;

        if (principalResult.status === 'rejected') {
          throw principalResult.reason;
        }
        // Post-I/O revocation bracket BEFORE checking camera/lease/source or forwarding pixels.
        await this.authorizeSiteManager(token, scope.siteId);
        if (closed) return;

        if (cameraResult.status === 'rejected') {
          failAndClose('UNAVAILABLE', 'Camera is no longer active for continuous ingest');
          return;
        }
        if (leaseResult.status === 'rejected' || !leaseResult.value) {
          failAndClose('LEASE_EXPIRED', 'Browser capture lease expired or stopped');
          return;
        }
        if (
          principalResult.value.userId !== ownerUserId ||
          principalResult.value.sessionId !== ownerSessionId ||
          cameraResult.value.externalId !== cameraExternalId
        ) {
          failAndClose('REVOKED', 'Camera or session binding changed');
          return;
        }
        if (
          sourceResult.status === 'rejected' ||
          !sourceResult.value ||
          !upstream ||
          upstream.readyState !== WebSocket.OPEN
        ) {
          failAndClose(
            'CONTINUOUS_INGEST_UNAVAILABLE',
            'Assigned AI worker generation is no longer active',
          );
          return;
        }

        if (shouldRenewLease) {
          lastLeaseRenewMs = nowMs;
        }

        const ackPromise = new Promise<ReturnType<typeof parseBrowserContinuousServerMessage>>(
          (resolve, reject) => {
            const timer = setTimeout(() => {
              pendingAckResolve = null;
              pendingAckReject = null;
              reject(new Error('ACK_TIMEOUT'));
            }, UPSTREAM_ACK_TIMEOUT_MS);
            pendingAckResolve = (msg) => {
              clearTimeout(timer);
              resolve(msg);
            };
            pendingAckReject = (err) => {
              clearTimeout(timer);
              reject(err);
            };
          },
        );

        upstream.send(buffer);
        const ack = await ackPromise;
        if (closed) return;
        if (ack.type !== 'ack' || ack.sequence !== header.sequence) {
          failAndClose('UNAVAILABLE', 'AI ingest host acknowledged mismatched frame sequence');
          return;
        }
        lastSequence = header.sequence;
        refreshIdleTimer();
        sendJson(client, ack);
      } catch (err) {
        if (!closed) {
          const code: BrowserCameraContinuousErrorCode =
            err instanceof Error && err.message === 'FORBIDDEN'
              ? 'FORBIDDEN'
              : err instanceof Error && err.message === 'ACK_TIMEOUT'
                ? 'CONTINUOUS_INGEST_UNAVAILABLE'
                : 'REVOKED';
          failAndClose(code, 'Continuous ingest frame verification failed');
        }
      } finally {
        inFlight = false;
      }
    };

    client.on('message', (raw: RawData, isBinary: boolean) => {
      if (closed) return;
      if (!authenticated) {
        void handleAuthMessage(raw, isBinary);
      } else {
        void handleBinaryFrame(raw, isBinary);
      }
    });
  }
}
