import type { IncomingMessage, Server as HttpServer } from 'node:http';
import type { Duplex } from 'node:stream';
import {
  Inject,
  Injectable,
  Optional,
  UnauthorizedException,
  type OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  BROWSER_CAMERA_CONTINUOUS_INGEST_VERSION,
  BROWSER_CAMERA_CONTINUOUS_LEASE_RENEW_INTERVAL_MS,
  BROWSER_CAMERA_CONTINUOUS_MAX_BINARY_MESSAGE_BYTES,
  BROWSER_CAMERA_CONTINUOUS_MAX_CONTROL_BYTES,
  BROWSER_CAMERA_CONTINUOUS_MAX_FRAME_BYTES,
  BROWSER_CAMERA_CONTINUOUS_MAX_HEADER_BYTES,
  BROWSER_CAMERA_CONTINUOUS_MAX_IN_FLIGHT,
  BROWSER_CAMERA_CONTINUOUS_MIN_INTERVAL_MS,
  BROWSER_CAMERA_CONTINUOUS_REAUTH_SUBPROTOCOL,
  BROWSER_CAMERA_CONTINUOUS_REAUTH_MIN_INTERVAL_MS,
  BROWSER_CAMERA_CONTINUOUS_TARGET_INTERVAL_MS,
  BROWSER_CAMERA_UPLINK_DEFAULT_MAX_HEIGHT,
  BROWSER_CAMERA_UPLINK_DEFAULT_MAX_WIDTH,
  BROWSER_CAMERA_UPLINK_MIN_DIMENSION,
  BROWSER_CAMERA_UPLINK_SLIDING_LEASE_TTL_MS,
  decodeContinuousBrowserFrame,
  isFreshBrowserUplinkTimestamp,
  isJpegPayload,
  parseBrowserContinuousAuthMessage,
  parseBrowserContinuousReauthMessage,
  parseBrowserContinuousServerMessage,
  type BrowserCameraContinuousErrorCode,
} from '@smartsite/contracts/browser-camera-uplink';
import { isUUID } from 'class-validator';
import { DataSource } from 'typeorm';
import { WebSocket, WebSocketServer, type RawData } from 'ws';
import type { BackendEnvironment } from '../../config/environment.js';
import { CameraStatus } from '../../database/entities/enums.js';
import { UserRole } from '../../database/entities/user.entity.js';
import { AccessTokenExpiredException } from '../auth/auth-token.service.js';
import { AuthService } from '../auth/auth.service.js';
import { CameraConfigurationService } from './camera-configuration.service.js';
import {
  isCameraUpstreamSourceCurrent,
  resolveCameraUpstreamSource,
  verifyContinuousIngestCameraSnapshot,
  type ActiveCameraUpstreamSource,
  type AssignedPhysicalPreviewSource,
  type ContinuousIngestCameraSnapshotStatus,
} from './camera-assigned-preview-source.js';
import { CURRENT_BROWSER_CAPTURE_SQL } from './camera-source-ownership.js';
import { retireMismatchedBrowserView } from './camera-browser-view-dimensions.js';

export const CAMERA_CONTINUOUS_INGEST_CLOCK = Symbol('CAMERA_CONTINUOUS_INGEST_CLOCK');
export const CAMERA_CONTINUOUS_INGEST_WS_FACTORY = Symbol('CAMERA_CONTINUOUS_INGEST_WS_FACTORY');
export const CAMERA_CONTINUOUS_INGEST_SLEEP = Symbol('CAMERA_CONTINUOUS_INGEST_SLEEP');
export const CAMERA_CONTINUOUS_INGEST_TELEMETRY = Symbol('CAMERA_CONTINUOUS_INGEST_TELEMETRY');

export type ContinuousIngestFrameOutcome = 'ACK' | BrowserCameraContinuousErrorCode | 'CLOSED';

export interface ContinuousIngestFrameStageSample {
  readonly ingressValidateMs: number;
  readonly pacingWaitMs: number;
  readonly phase1TotalMs: number;
  readonly phase2PostAuthMs: number;
  readonly waitedOnPrior: boolean;
  readonly fifoWaitMs: number;
  readonly fifoRecheckTotalMs: number;
  readonly viewCheckMs: number;
  readonly heartbeatMs: number;
  readonly upstreamSendToAckMs: number;
  readonly totalBackendAckMs: number;
  readonly width: number;
  readonly height: number;
  readonly jpegBytes: number;
  readonly inFlightAtIngress: number;
  readonly outcome: ContinuousIngestFrameOutcome;
}

export type ContinuousIngestFrameTelemetryObserver = (
  sample: ContinuousIngestFrameStageSample,
) => void;

export type UpstreamWsFactory = (url: string, headers: Record<string, string>) => WebSocket;
export type ContinuousIngestSleep = (ms: number, signal: AbortSignal) => Promise<void>;
export type DelegatedUpgradeHandler = (
  request: IncomingMessage,
  socket: Duplex,
  head: Buffer,
) => boolean;

function defaultAbortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0 || signal.aborted) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      resolve();
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

const UPGRADE_PATH_RE =
  /^\/api\/v1\/sites\/([0-9a-fA-F-]{36})\/cameras\/([0-9a-fA-F-]{36})\/browser-uplink\/([0-9a-fA-F-]{36})\/stream$/;

const AUTH_HANDSHAKE_TIMEOUT_MS = 3_000;
const UPSTREAM_CONNECT_TIMEOUT_MS = 3_000;
const UPSTREAM_ACK_TIMEOUT_MS = 2_000;
const IDLE_FRAME_TIMEOUT_MS = 10_000;
const MAX_TOTAL_CONTINUOUS_INGEST_STREAMS = 8;
const MAX_PENDING_AUTH_HANDSHAKES = 16;

const JPEG_SOF_MARKERS = new Set([
  0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
]);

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

/**
 * Pure binary JPEG SOF marker parser (zero base64 allocation on the 15 FPS hot path).
 * Validates SOI, EOI presence, segment bounds, and returns the exact SOF width/height.
 */
function readJpegSofDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (!isJpegPayload(bytes) || bytes.byteLength < 11) return null;
  // Require standard JPEG EOI marker (0xFF 0xD9) at the tail (ignoring trailing 0x00/0xFF padding).
  let tail = bytes.byteLength;
  while (tail >= 2 && bytes[tail - 1] === 0x00) tail -= 1;
  if (tail < 2 || bytes[tail - 2] !== 0xff || bytes[tail - 1] !== 0xd9) {
    return null;
  }

  let offset = 2;
  while (offset + 1 < bytes.byteLength) {
    if (bytes[offset] !== 0xff) return null;
    while (offset < bytes.byteLength && bytes[offset] === 0xff) offset += 1;
    if (offset >= bytes.byteLength) return null;
    const marker = bytes[offset]!;
    offset += 1;

    if (marker === 0xd9 || marker === 0xda) {
      // Reached EOI or SOS before finding a SOF frame header.
      return null;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      continue;
    }
    if (offset + 2 > bytes.byteLength) return null;
    const segmentLength = (bytes[offset]! << 8) | bytes[offset + 1]!;
    if (segmentLength < 2 || offset + segmentLength > bytes.byteLength) return null;

    if (JPEG_SOF_MARKERS.has(marker)) {
      if (segmentLength < 7 || offset + 7 > bytes.byteLength) return null;
      const height = (bytes[offset + 3]! << 8) | bytes[offset + 4]!;
      const width = (bytes[offset + 5]! << 8) | bytes[offset + 6]!;
      if (width <= 0 || height <= 0) return null;
      return { width, height };
    }
    offset += segmentLength;
  }
  return null;
}

function isValidJpegDimensions(jpegBytes: Uint8Array, width: number, height: number): boolean {
  if (
    jpegBytes.byteLength > BROWSER_CAMERA_CONTINUOUS_MAX_FRAME_BYTES ||
    width < BROWSER_CAMERA_UPLINK_MIN_DIMENSION ||
    width > BROWSER_CAMERA_UPLINK_DEFAULT_MAX_WIDTH ||
    height < BROWSER_CAMERA_UPLINK_MIN_DIMENSION ||
    height > BROWSER_CAMERA_UPLINK_DEFAULT_MAX_HEIGHT
  ) {
    return false;
  }
  const sof = readJpegSofDimensions(jpegBytes);
  return sof !== null && sof.width === width && sof.height === height;
}

function isEnvelopeJpegOversize(buffer: Buffer): boolean {
  if (buffer.byteLength > BROWSER_CAMERA_CONTINUOUS_MAX_BINARY_MESSAGE_BYTES) return true;
  if (buffer.byteLength < 6) return false;
  const headerLen = buffer.readUInt32BE(0);
  if (headerLen < 2 || headerLen > BROWSER_CAMERA_CONTINUOUS_MAX_HEADER_BYTES) return false;
  const jpegLen = buffer.byteLength - 4 - headerLen;
  return jpegLen > BROWSER_CAMERA_CONTINUOUS_MAX_FRAME_BYTES;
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

function isUnauthorizedAuthError(err: unknown): boolean {
  if (err instanceof UnauthorizedException) return true;
  if (err instanceof Error) {
    if (err.message === 'REVOKED' || err.message === 'UNAUTHORIZED') return true;
    const status = (err as { status?: unknown }).status;
    if (status === 401) return true;
    if (err.message === 'Unauthorized') return true;
  }
  return false;
}

function classifySessionRecheckError(error: unknown): BrowserCameraContinuousErrorCode {
  if (error instanceof AccessTokenExpiredException) return 'UNAUTHORIZED';
  if (error instanceof Error && error.message === 'FORBIDDEN') return 'FORBIDDEN';
  return isUnauthorizedAuthError(error) ? 'REVOKED' : 'UNAVAILABLE';
}

function safeTerminateSocket(socket: WebSocket | null): void {
  if (!socket) return;
  socket.on('error', () => {
    // Absorb late ws transport errors during intentional abort/teardown.
  });
  try {
    socket.terminate();
  } catch {
    // ignore terminate errors
  }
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
 * - Zero JPEG bytes written to PostgreSQL on the continuous hot path (metadata-only heartbeat sets jpeg_bytes = NULL).
 * - Rejects query parameters on upgrade (never puts Bearer tokens in URLs).
 * - Strict Origin validation against configured CORS_ORIGINS.
 * - Unauthenticated handshakes are bounded separately and NEVER reserve camera slots before auth succeeds.
 * - Explicit handshake state machine rejects concurrent/duplicate auth frames fail-closed.
 * - Zero timer-cached permissions: every binary frame runs read-only Phase 1 verification in parallel
 *   plus a post-I/O authorize bracket before mutating lease metadata or forwarding pixels.
 */
@Injectable()
export class CameraBrowserContinuousIngestService implements OnModuleDestroy {
  private readonly wss = new WebSocketServer({
    noServer: true,
    maxPayload: BROWSER_CAMERA_CONTINUOUS_MAX_BINARY_MESSAGE_BYTES,
    perMessageDeflate: false,
    handleProtocols: (protocols) =>
      protocols.has(BROWSER_CAMERA_CONTINUOUS_REAUTH_SUBPROTOCOL)
        ? BROWSER_CAMERA_CONTINUOUS_REAUTH_SUBPROTOCOL
        : false,
  });
  private readonly activeByCamera = new Map<string, () => void>();
  private readonly pendingSessions = new Set<() => void>();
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
    @Optional()
    @Inject(CAMERA_CONTINUOUS_INGEST_SLEEP)
    private readonly sleep: ContinuousIngestSleep = defaultAbortableSleep,
    @Optional()
    @Inject(CAMERA_CONTINUOUS_INGEST_TELEMETRY)
    private readonly telemetry?: ContinuousIngestFrameTelemetryObserver,
  ) {}

  attachToServer(server: HttpServer, delegatedUpgrade?: DelegatedUpgradeHandler): void {
    if (this.attachedServers.has(server)) return;
    const listener = (request: IncomingMessage, socket: Duplex, head: Buffer) => {
      if (delegatedUpgrade?.(request, socket, head) === true) {
        return;
      }
      this.handleUpgrade(server, request, socket, head);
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
    for (const closeSession of [...this.pendingSessions]) {
      closeSession();
    }
    this.pendingSessions.clear();
    for (const closeSession of [...this.activeByCamera.values()]) {
      closeSession();
    }
    this.activeByCamera.clear();
    for (const client of this.wss.clients) {
      safeTerminateSocket(client);
    }
    this.wss.close();
  }

  private isOriginAllowed(originHeader: string | undefined): boolean {
    if (!originHeader) return true;
    const allowed = this.config.get('CORS_ORIGINS', { infer: true });
    if (!Array.isArray(allowed) || allowed.length === 0) return false;
    return allowed.includes(originHeader);
  }

  private handleUpgrade(
    server: HttpServer,
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
  ): void {
    const rawUrl = request.url ?? '';
    const pathname = rawUrl.split('?', 1)[0] ?? '';
    const match = UPGRADE_PATH_RE.exec(pathname);
    if (!match) {
      // Prevent raw TCP socket leaks when this service is the sole upgrade listener.
      if (server.listenerCount('upgrade') <= 1) {
        rejectUpgrade(socket, 404, 'Not Found');
      }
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

    if (
      this.activeByCamera.size >= MAX_TOTAL_CONTINUOUS_INGEST_STREAMS ||
      this.pendingSessions.size >= MAX_PENDING_AUTH_HANDSHAKES
    ) {
      rejectUpgrade(socket, 503, 'Service Unavailable');
      return;
    }

    const cameraKey = `${siteId}:${cameraId}`;
    const offeredProtocols = request.headers['sec-websocket-protocol'];
    if (
      offeredProtocols !== undefined &&
      (typeof offeredProtocols !== 'string' ||
        !offeredProtocols
          .split(',')
          .some((value) => value.trim() === BROWSER_CAMERA_CONTINUOUS_REAUTH_SUBPROTOCOL))
    ) {
      rejectUpgrade(socket, 400, 'Bad Request');
      return;
    }
    this.wss.handleUpgrade(request, socket, head, (client) => {
      this.startSession(client, {
        siteId,
        cameraId,
        leaseId,
        cameraKey,
        supportsReauth: client.protocol === BROWSER_CAMERA_CONTINUOUS_REAUTH_SUBPROTOCOL,
      });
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

  /** Strictly read-only lease verification safe to overlap in Phase 1 before auth completes. */
  private async verifyLeaseReadOnly(
    siteId: string,
    cameraId: string,
    leaseId: string,
    userId: string,
    sessionId: string,
    nowMs: number,
  ): Promise<boolean> {
    const nowDate = new Date(nowMs);
    const rows = returnedRows<Record<string, unknown>>(
      await this.database.query(
        `SELECT 1 AS ok
         ${CURRENT_BROWSER_CAPTURE_SQL}
           AND f.lease_id = $4
           AND f.owner_user_id = $5
           AND f.owner_auth_session_id = $6`,
        [cameraId, siteId, nowDate, leaseId, userId, sessionId],
      ),
    );
    return rows.length === 1;
  }

  /**
   * Post-auth metadata-only lease heartbeat (NEVER called before auth + camera + source succeed).
   * Clears jpeg_bytes = NULL so stale fallback pixels are never served as fresh while advancing
   * lease_expires_at and frame metadata liveness for BrowserWorkerSupervisor.
   */
  private async renewLeaseHeartbeat(
    siteId: string,
    cameraId: string,
    leaseId: string,
    userId: string,
    sessionId: string,
    nowMs: number,
    frameMeta?: {
      sequence: number;
      capturedAt: string;
      width: number;
      height: number;
      byteLength: number;
    },
  ): Promise<boolean> {
    const nowDate = new Date(nowMs);
    const nextExpiresAt = new Date(nowMs + BROWSER_CAMERA_UPLINK_SLIDING_LEASE_TTL_MS);
    if (frameMeta) {
      const rows = returnedRows<{ lease_id?: string }>(
        await this.database.query(
          `UPDATE camera_browser_uplink_frame AS target
           SET lease_expires_at = $7,
               updated_at = $3,
               captured_at = $8,
               sequence = GREATEST(target.sequence, $9),
               width = $10,
               height = $11,
               byte_length = $12,
               jpeg_bytes = NULL
           WHERE target.camera_id = $1
             AND target.site_id = $2
             AND target.lease_id = $4
             AND target.owner_user_id = $5
             AND target.owner_auth_session_id = $6
             AND EXISTS (
               SELECT 1
               ${CURRENT_BROWSER_CAPTURE_SQL}
                 AND f.lease_id = $4
                 AND f.owner_user_id = $5
                 AND f.owner_auth_session_id = $6
             )
           RETURNING target.lease_id`,
          [
            cameraId,
            siteId,
            nowDate,
            leaseId,
            userId,
            sessionId,
            nextExpiresAt,
            new Date(frameMeta.capturedAt),
            frameMeta.sequence,
            frameMeta.width,
            frameMeta.height,
            frameMeta.byteLength,
          ],
        ),
      );
      return rows.length === 1;
    }
    const rows = returnedRows<{ lease_id?: string }>(
      await this.database.query(
        `UPDATE camera_browser_uplink_frame AS target
         SET lease_expires_at = $7,
             updated_at = $3
         WHERE target.camera_id = $1
           AND target.site_id = $2
           AND target.lease_id = $4
           AND target.owner_user_id = $5
           AND target.owner_auth_session_id = $6
           AND EXISTS (
             SELECT 1
             ${CURRENT_BROWSER_CAPTURE_SQL}
               AND f.lease_id = $4
               AND f.owner_user_id = $5
               AND f.owner_auth_session_id = $6
           )
         RETURNING target.lease_id`,
        [cameraId, siteId, nowDate, leaseId, userId, sessionId, nextExpiresAt],
      ),
    );
    return rows.length === 1;
  }

  private openUpstreamSocket(
    assignment: AssignedPhysicalPreviewSource,
    cameraId: string,
    cameraExternalId: string,
    leaseId: string,
    onEarlyFailure: () => void,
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
      const timer = setTimeout(() => {
        cleanup();
        safeTerminateSocket(upstream);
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
          safeTerminateSocket(upstream);
          reject(new Error('CONTINUOUS_INGEST_UNAVAILABLE'));
          return;
        }
        verifiedGeneration = true;
      };
      const onOpen = () => {
        cleanup();
        if (!verifiedGeneration) {
          safeTerminateSocket(upstream);
          reject(new Error('CONTINUOUS_INGEST_UNAVAILABLE'));
          return;
        }
        // Keep persistent error/close listeners attached immediately so post-connect awaits
        // never expose an unhandled EventEmitter error or missed close window.
        upstream.on('error', onEarlyFailure);
        upstream.on('close', onEarlyFailure);
        resolve(upstream);
      };
      const onError = () => {
        cleanup();
        safeTerminateSocket(upstream);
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
    scope: {
      siteId: string;
      cameraId: string;
      leaseId: string;
      cameraKey: string;
      supportsReauth: boolean;
    },
  ): void {
    let handshakeState: 'AWAITING_AUTH' | 'AUTHENTICATING' | 'READY' | 'CLOSED' = 'AWAITING_AUTH';
    let inFlightCount = 0;
    let token = '';
    let ownerUserId = '';
    let ownerSessionId = '';
    let cameraExternalId = '';
    let assignedSource: ActiveCameraUpstreamSource | null = null;
    let upstream: WebSocket | null = null;
    let lastAcceptedIngressSequence = 0;
    let lastCheckedDimensions: { width: number; height: number } | null = null;
    let lastLeaseRenewMs = 0;
    let lastPacingClockMs: number | null = null;
    let lastScheduledPacingAtMs: number | null = null;
    const activePacingControllers = new Set<AbortController>();
    let sendGateTail: Promise<void> = Promise.resolve();
    const pendingUpstreamAcks: Array<{
      sequence: number;
      resolve: (msg: ReturnType<typeof parseBrowserContinuousServerMessage>) => void;
      reject: (err: Error) => void;
      cleanup: () => void;
    }> = [];
    let idleTimer: ReturnType<typeof setTimeout> | null = null;
    let reauthTimer: ReturnType<typeof setTimeout> | null = null;
    let reauthInFlight = false;
    let lastReauthAttemptAt: number | null = null;

    const isClosed = () => handshakeState === 'CLOSED';

    const failAndClose = (
      code: BrowserCameraContinuousErrorCode,
      message: string,
      wsCode = 1008,
    ) => {
      if (isClosed()) return;
      sendJson(client, {
        type: 'error',
        v: BROWSER_CAMERA_CONTINUOUS_INGEST_VERSION,
        code,
        message,
      });
      closeAll(wsCode);
    };

    const closeAll = (wsCode = 1000) => {
      if (isClosed()) return;
      handshakeState = 'CLOSED';
      clearTimeout(authTimer);
      if (idleTimer) {
        clearTimeout(idleTimer);
        idleTimer = null;
      }
      if (reauthTimer) {
        clearTimeout(reauthTimer);
        reauthTimer = null;
      }
      if (activePacingControllers.size > 0) {
        const controllers = [...activePacingControllers];
        activePacingControllers.clear();
        for (const controller of controllers) {
          controller.abort();
        }
      }
      if (pendingUpstreamAcks.length > 0) {
        const queued = pendingUpstreamAcks.splice(0, pendingUpstreamAcks.length);
        const closedErr = new Error('CLOSED');
        for (const entry of queued) {
          entry.reject(closedErr);
        }
      }
      this.pendingSessions.delete(closeAll);
      if (this.activeByCamera.get(scope.cameraKey) === closeAll) {
        this.activeByCamera.delete(scope.cameraKey);
      }
      if (upstream) {
        const activeUpstream = upstream;
        upstream = null;
        try {
          if (activeUpstream.readyState === WebSocket.OPEN) activeUpstream.close(1000);
          else safeTerminateSocket(activeUpstream);
        } catch {
          safeTerminateSocket(activeUpstream);
        }
      }
      try {
        if (client.readyState === WebSocket.OPEN) client.close(wsCode);
        else safeTerminateSocket(client);
      } catch {
        safeTerminateSocket(client);
      }
    };

    const refreshIdleTimer = () => {
      if (idleTimer) clearTimeout(idleTimer);
      if (isClosed()) return;
      idleTimer = setTimeout(() => {
        failAndClose('LEASE_EXPIRED', 'Continuous ingest idle timeout');
      }, IDLE_FRAME_TIMEOUT_MS);
    };

    // Unauthenticated sockets sit in pendingSessions only — never reserve activeByCamera before auth.
    this.pendingSessions.add(closeAll);

    const authTimer = setTimeout(() => {
      failAndClose('UNAUTHORIZED', 'Authentication handshake timed out');
    }, AUTH_HANDSHAKE_TIMEOUT_MS);

    client.on('close', () => closeAll(1000));
    client.on('error', () => closeAll(1011));

    const handleAuthMessage = async (raw: RawData, isBinary: boolean) => {
      handshakeState = 'AUTHENTICATING';
      try {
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
            err instanceof Error && err.message === 'FORBIDDEN'
              ? 'FORBIDDEN'
              : isUnauthorizedAuthError(err)
                ? 'UNAUTHORIZED'
                : 'UNAVAILABLE';
          failAndClose(code, 'Camera continuous ingest authorization failed');
          return;
        }
        if (isClosed()) return;

        let camera: Awaited<
          ReturnType<CameraBrowserContinuousIngestService['requireScopedCamera']>
        >;
        try {
          camera = await this.requireScopedCamera(scope.siteId, scope.cameraId);
        } catch {
          failAndClose('UNAVAILABLE', 'Camera is unavailable for continuous ingest');
          return;
        }
        if (isClosed()) return;

        const nowMs = this.clock();
        const leaseOk = await this.verifyLeaseReadOnly(
          scope.siteId,
          scope.cameraId,
          scope.leaseId,
          principal.userId,
          principal.sessionId,
          nowMs,
        );
        if (isClosed()) return;
        if (!leaseOk) {
          failAndClose('LEASE_EXPIRED', 'Browser camera capture lease is missing or expired');
          return;
        }

        // Reserve active camera slot ONLY after auth + scope + active lease ownership succeed.
        if (this.activeByCamera.has(scope.cameraKey)) {
          failAndClose('LEASE_HELD', 'Another continuous ingest stream is active for this camera');
          return;
        }
        if (this.activeByCamera.size >= MAX_TOTAL_CONTINUOUS_INGEST_STREAMS) {
          failAndClose('UNAVAILABLE', 'Continuous ingest capacity reached');
          return;
        }
        this.pendingSessions.delete(closeAll);
        this.activeByCamera.set(scope.cameraKey, closeAll);

        const resolved = await resolveCameraUpstreamSource(
          this.config,
          this.database,
          scope.siteId,
          scope.cameraId,
          camera.externalId,
        );
        if (isClosed()) return;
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

        // Reference authoring must retain HTTP pixels even while an old worker is
        // still stopping. Do not upgrade a camera whose previous view was retired.
        const [view] = (await this.database.query(
          `SELECT EXISTS(SELECT 1 FROM camera_view_revision
           WHERE camera_id=$1 AND site_id=$2 AND is_current=true) AS current`,
          [scope.cameraId, scope.siteId],
        )) as Array<{ current?: boolean }>;
        if (isClosed()) return;
        if (view?.current !== true) {
          failAndClose(
            'CONTINUOUS_INGEST_UNAVAILABLE',
            'Capture a reference image before starting continuous analysis',
          );
          return;
        }

        let upstreamFailedEarly = false;
        const onEarlyUpstreamFailure = () => {
          upstreamFailedEarly = true;
          if (!isClosed()) {
            failAndClose(
              'CONTINUOUS_INGEST_UNAVAILABLE',
              'Assigned AI ingest host closed connection',
            );
          }
        };

        let upstreamSocket: WebSocket;
        try {
          upstreamSocket = await this.openUpstreamSocket(
            resolved.assignment,
            scope.cameraId,
            camera.externalId,
            scope.leaseId,
            onEarlyUpstreamFailure,
          );
        } catch {
          failAndClose('CONTINUOUS_INGEST_UNAVAILABLE', 'Assigned AI ingest host is unavailable');
          return;
        }
        upstream = upstreamSocket;
        if (isClosed() || upstreamFailedEarly || upstreamSocket.readyState !== WebSocket.OPEN) {
          failAndClose('CONTINUOUS_INGEST_UNAVAILABLE', 'Assigned AI ingest host is unavailable');
          return;
        }

        // Post-connect fail-closed auth recheck before renewing lease or declaring ready.
        let postPrincipal: { userId: string; sessionId: string };
        try {
          postPrincipal = await this.authorizeSiteManager(authMsg.token, scope.siteId);
        } catch (err) {
          failAndClose(
            classifySessionRecheckError(err),
            'Session recheck failed during continuous ingest handshake',
          );
          return;
        }
        if (isClosed() || upstreamFailedEarly || upstreamSocket.readyState !== WebSocket.OPEN) {
          failAndClose('CONTINUOUS_INGEST_UNAVAILABLE', 'Assigned AI ingest host closed stream');
          return;
        }
        if (
          postPrincipal.userId !== principal.userId ||
          postPrincipal.sessionId !== principal.sessionId
        ) {
          failAndClose('REVOKED', 'Session binding changed during continuous ingest handshake');
          return;
        }

        const renewed = await this.renewLeaseHeartbeat(
          scope.siteId,
          scope.cameraId,
          scope.leaseId,
          principal.userId,
          principal.sessionId,
          this.clock(),
        );
        if (isClosed()) return;
        if (upstreamFailedEarly || upstreamSocket.readyState !== WebSocket.OPEN) {
          failAndClose('CONTINUOUS_INGEST_UNAVAILABLE', 'Assigned AI ingest host closed stream');
          return;
        }
        if (!renewed) {
          failAndClose('LEASE_EXPIRED', 'Browser camera capture lease expired during handshake');
          return;
        }

        token = authMsg.token;
        ownerUserId = principal.userId;
        ownerSessionId = principal.sessionId;
        cameraExternalId = camera.externalId;
        assignedSource = resolved;
        lastLeaseRenewMs = this.clock();
        handshakeState = 'READY';

        upstreamSocket.on('message', (upRaw: RawData, upIsBinary: boolean) => {
          if (isClosed()) return;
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
          if (parsed.type === 'ack') {
            const head = pendingUpstreamAcks[0];
            if (!head || parsed.sequence !== head.sequence) {
              failAndClose('UNAVAILABLE', 'AI ingest host acknowledged mismatched frame sequence');
              return;
            }
            pendingUpstreamAcks.shift();
            refreshIdleTimer();
            sendJson(client, parsed);
            head.resolve(parsed);
            return;
          }
          failAndClose('UNAVAILABLE', 'Unexpected control message from AI ingest host');
        });

        refreshIdleTimer();
        sendJson(client, {
          type: 'ready',
          v: BROWSER_CAMERA_CONTINUOUS_INGEST_VERSION,
          leaseId: scope.leaseId,
          maxFrameBytes: BROWSER_CAMERA_CONTINUOUS_MAX_FRAME_BYTES,
          targetIntervalMs: BROWSER_CAMERA_CONTINUOUS_TARGET_INTERVAL_MS,
          maxInFlight: BROWSER_CAMERA_CONTINUOUS_MAX_IN_FLIGHT,
          ...(scope.supportsReauth ? { supportsReauth: true } : {}),
        });
      } catch {
        if (!isClosed()) {
          failAndClose('UNAVAILABLE', 'Continuous ingest handshake failed');
        }
      }
    };

    const handleBinaryFrame = async (raw: RawData, isBinary: boolean) => {
      const observer = this.telemetry;
      const frameStartMs = observer ? performance.now() : 0;
      if (!isBinary) {
        failAndClose('INVALID_FRAME', 'Continuous ingest expects binary JPEG frames after auth');
        return;
      }
      if (inFlightCount >= BROWSER_CAMERA_CONTINUOUS_MAX_IN_FLIGHT) {
        failAndClose(
          'RATE_LIMITED',
          `At most ${BROWSER_CAMERA_CONTINUOUS_MAX_IN_FLIGHT} continuous ingest frames may be in flight`,
        );
        return;
      }

      const buffer = rawDataToBuffer(raw);
      let decoded: ReturnType<typeof decodeContinuousBrowserFrame>;
      try {
        decoded = decodeContinuousBrowserFrame(buffer);
      } catch {
        failAndClose(
          isEnvelopeJpegOversize(buffer) ? 'FRAME_TOO_LARGE' : 'INVALID_FRAME',
          'Continuous browser frame envelope is invalid',
        );
        return;
      }

      const { header, jpegBytes } = decoded;
      if (header.leaseId.toLowerCase() !== scope.leaseId) {
        failAndClose('INVALID_FRAME', 'Frame leaseId does not match stream lease');
        return;
      }
      if (header.sequence <= lastAcceptedIngressSequence) {
        failAndClose('INVALID_FRAME', 'Frame sequence number must increase monotonically');
        return;
      }
      let nowMs = this.clock();
      if (!isFreshBrowserUplinkTimestamp(header.capturedAt, nowMs)) {
        failAndClose('FRAME_STALE', 'Frame timestamp is stale or too far in the future');
        return;
      }
      if (!isValidJpegDimensions(jpegBytes, header.width, header.height)) {
        failAndClose('INVALID_FRAME', 'JPEG markers or dimensions do not match declared bounds');
        return;
      }

      // Synchronous ingress reservation: lock monotonic sequence, bounded in-flight count,
      // ordered upstream send gate, and server-side sustained pacing reservation before any await.
      lastAcceptedIngressSequence = header.sequence;
      inFlightCount += 1;
      const inFlightAtIngress = inFlightCount;
      const ingressValidateMs = observer ? performance.now() - frameStartMs : 0;
      let measuredPacingWaitMs = 0;
      let phase1TotalMs = 0;
      let phase2PostAuthMs = 0;
      let waitedOnPrior = false;
      let fifoWaitMs = 0;
      let fifoRecheckTotalMs = 0;
      let viewCheckMs = 0;
      let heartbeatMs = 0;
      let upstreamSendToAckMs = 0;
      let frameOutcome: ContinuousIngestFrameOutcome = 'CLOSED';
      const priorSendGate = sendGateTail;
      let priorSendGateSettled = false;
      void priorSendGate.then(() => {
        priorSendGateSettled = true;
      });
      let releaseSendGate!: () => void;
      sendGateTail = new Promise<void>((resolve) => {
        releaseSendGate = resolve;
      });
      let sendGateReleased = false;
      const finishSendGate = () => {
        if (sendGateReleased) return;
        sendGateReleased = true;
        releaseSendGate();
      };

      let pacingWaitMs = 0;
      if (lastScheduledPacingAtMs !== null && lastPacingClockMs !== null) {
        if (nowMs < lastPacingClockMs) {
          // Genuine backward clock jump clamps pacing wait strictly to <= MIN_INTERVAL_MS.
          pacingWaitMs = BROWSER_CAMERA_CONTINUOUS_MIN_INTERVAL_MS;
          lastScheduledPacingAtMs = nowMs + pacingWaitMs;
        } else {
          const earliestMs = lastScheduledPacingAtMs + BROWSER_CAMERA_CONTINUOUS_MIN_INTERVAL_MS;
          const rawWaitMs = Math.max(0, earliestMs - nowMs);
          const maxBoundedWaitMs =
            BROWSER_CAMERA_CONTINUOUS_MIN_INTERVAL_MS * BROWSER_CAMERA_CONTINUOUS_MAX_IN_FLIGHT;
          pacingWaitMs = Math.min(maxBoundedWaitMs, rawWaitMs);
          lastScheduledPacingAtMs = nowMs + pacingWaitMs;
        }
      } else {
        lastScheduledPacingAtMs = nowMs;
      }
      lastPacingClockMs = nowMs;

      try {
        // Bounded server-side sustained pacing floor BEFORE DB/auth verification so
        // burst spam cannot drive more than 1 / MIN_INTERVAL_MS auth cycles/sec.
        if (pacingWaitMs > 0) {
          const pacingStartMs = observer ? performance.now() : 0;
          const controller = new AbortController();
          activePacingControllers.add(controller);
          try {
            await this.sleep(pacingWaitMs, controller.signal);
          } catch (sleepErr) {
            if (isClosed() || controller.signal.aborted) {
              return;
            }
            throw sleepErr;
          } finally {
            activePacingControllers.delete(controller);
            if (observer) measuredPacingWaitMs = performance.now() - pacingStartMs;
          }
          if (isClosed() || controller.signal.aborted) {
            return;
          }
          nowMs = this.clock();
          if (!isFreshBrowserUplinkTimestamp(header.capturedAt, nowMs)) {
            frameOutcome = 'FRAME_STALE';
            failAndClose('FRAME_STALE', 'Frame timestamp became stale during pacing wait');
            return;
          }
        }

        // Phase 1: strictly READ-ONLY fail-closed verification in parallel (ZERO permission timer
        // caching, ZERO DB mutations before auth + camera + lease + generation all pass).
        const phase1StartMs = observer ? performance.now() : 0;
        const [principalResult, snapshotResult] = await Promise.allSettled([
          this.authorizeSiteManager(token, scope.siteId),
          assignedSource
            ? verifyContinuousIngestCameraSnapshot(this.config, this.database, {
                siteId: scope.siteId,
                cameraId: scope.cameraId,
                expectedCameraExternalId: cameraExternalId,
                leaseId: scope.leaseId,
                ownerUserId,
                ownerSessionId,
                nowMs,
                expectedSource: assignedSource,
              })
            : Promise.resolve<ContinuousIngestCameraSnapshotStatus>({
                status: 'SOURCE_UNAVAILABLE',
              }),
        ]);
        if (observer) phase1TotalMs = performance.now() - phase1StartMs;
        if (isClosed()) return;

        if (principalResult.status === 'rejected') {
          throw principalResult.reason;
        }
        if (
          principalResult.value.userId !== ownerUserId ||
          principalResult.value.sessionId !== ownerSessionId
        ) {
          frameOutcome = 'REVOKED';
          failAndClose('REVOKED', 'Session binding changed during frame verification');
          return;
        }
        if (snapshotResult.status === 'rejected') {
          frameOutcome = 'UNAVAILABLE';
          failAndClose('UNAVAILABLE', 'Camera authority verification failed');
          return;
        }
        if (snapshotResult.value.status === 'CAMERA_UNAVAILABLE') {
          frameOutcome = 'UNAVAILABLE';
          failAndClose('UNAVAILABLE', 'Camera is no longer active for continuous ingest');
          return;
        }
        if (snapshotResult.value.status === 'CAMERA_EXTERNAL_ID_CHANGED') {
          frameOutcome = 'REVOKED';
          failAndClose('REVOKED', 'Camera external binding changed');
          return;
        }
        if (snapshotResult.value.status === 'LEASE_EXPIRED') {
          frameOutcome = 'LEASE_EXPIRED';
          failAndClose('LEASE_EXPIRED', 'Browser capture lease expired or stopped');
          return;
        }
        if (snapshotResult.value.status === 'UNAVAILABLE') {
          frameOutcome = 'UNAVAILABLE';
          failAndClose('UNAVAILABLE', 'Lease verification failed');
          return;
        }
        if (
          snapshotResult.value.status !== 'OK' ||
          !upstream ||
          upstream.readyState !== WebSocket.OPEN
        ) {
          frameOutcome = 'CONTINUOUS_INGEST_UNAVAILABLE';
          failAndClose(
            'CONTINUOUS_INGEST_UNAVAILABLE',
            'Assigned AI worker generation is no longer active',
          );
          return;
        }

        // Phase 2: Per-frame post-I/O revocation bracket runs concurrently within the bounded
        // 3-in-flight window (never serialized behind prior frames' post-auth or AI ACK RTT).
        const phase2StartMs = observer ? performance.now() : 0;
        const postPrincipal = await this.authorizeSiteManager(token, scope.siteId);
        if (observer) phase2PostAuthMs = performance.now() - phase2StartMs;
        if (isClosed()) return;

        if (postPrincipal.userId !== ownerUserId || postPrincipal.sessionId !== ownerSessionId) {
          frameOutcome = 'REVOKED';
          failAndClose('REVOKED', 'Session binding changed during frame verification');
          return;
        }

        // Ordered FIFO upstream send gate: preserves strict monotonic sequence writes to AI
        // without blocking on prior frames' upstream AI ACKs.
        waitedOnPrior = !priorSendGateSettled;
        if (waitedOnPrior) {
          const fifoStartMs = observer ? performance.now() : 0;
          await priorSendGate;
          if (observer) fifoWaitMs = performance.now() - fifoStartMs;
          if (isClosed()) return;

          // If this frame waited behind a slower earlier frame, Phase 1/2 authority may have
          // drifted during the wait — fail-closed revalidate auth, camera, lease, and source before commit.
          const recheckStartMs = observer ? performance.now() : 0;
          const [recheckPrincipal, recheckSnapshot] = await Promise.allSettled([
            this.authorizeSiteManager(token, scope.siteId),
            assignedSource
              ? verifyContinuousIngestCameraSnapshot(this.config, this.database, {
                  siteId: scope.siteId,
                  cameraId: scope.cameraId,
                  expectedCameraExternalId: cameraExternalId,
                  leaseId: scope.leaseId,
                  ownerUserId,
                  ownerSessionId,
                  nowMs: this.clock(),
                  expectedSource: assignedSource,
                })
              : Promise.resolve<ContinuousIngestCameraSnapshotStatus>({
                  status: 'SOURCE_UNAVAILABLE',
                }),
          ]);
          if (observer) fifoRecheckTotalMs = performance.now() - recheckStartMs;
          if (isClosed()) return;

          if (recheckPrincipal.status === 'rejected') {
            throw recheckPrincipal.reason;
          }
          if (
            recheckPrincipal.value.userId !== ownerUserId ||
            recheckPrincipal.value.sessionId !== ownerSessionId
          ) {
            frameOutcome = 'REVOKED';
            failAndClose('REVOKED', 'Session binding changed while waiting to forward frame');
            return;
          }
          if (
            recheckSnapshot.status === 'rejected' ||
            recheckSnapshot.value.status === 'UNAVAILABLE' ||
            recheckSnapshot.value.status === 'CAMERA_UNAVAILABLE'
          ) {
            frameOutcome = 'UNAVAILABLE';
            failAndClose(
              'UNAVAILABLE',
              'Camera or lease revalidation failed before forwarding frame',
            );
            return;
          }
          if (recheckSnapshot.value.status === 'CAMERA_EXTERNAL_ID_CHANGED') {
            frameOutcome = 'REVOKED';
            failAndClose('REVOKED', 'Camera external binding changed before forwarding frame');
            return;
          }
          if (recheckSnapshot.value.status === 'LEASE_EXPIRED') {
            frameOutcome = 'LEASE_EXPIRED';
            failAndClose('LEASE_EXPIRED', 'Browser capture lease expired before forwarding frame');
            return;
          }
          if (recheckSnapshot.value.status !== 'OK') {
            frameOutcome = 'CONTINUOUS_INGEST_UNAVAILABLE';
            failAndClose(
              'CONTINUOUS_INGEST_UNAVAILABLE',
              'Assigned AI worker generation changed before forwarding frame',
            );
            return;
          }
        }

        // Re-check capture freshness post-I/O so delayed frames are never forwarded stale.
        const postIoNowMs = this.clock();
        if (!isFreshBrowserUplinkTimestamp(header.capturedAt, postIoNowMs)) {
          frameOutcome = 'FRAME_STALE';
          failAndClose('FRAME_STALE', 'Frame timestamp became stale during verification');
          return;
        }

        // A new stream or changed image shape must not silently retain old geometry.
        // Unchanged steady frames add no extra query; authority is still rechecked above.
        if (
          lastCheckedDimensions?.width !== header.width ||
          lastCheckedDimensions?.height !== header.height
        ) {
          const viewStartMs = observer ? performance.now() : 0;
          const changed = await retireMismatchedBrowserView(this.database, {
            siteId: scope.siteId,
            cameraId: scope.cameraId,
            leaseId: scope.leaseId,
            ownerUserId,
            ownerSessionId,
            width: header.width,
            height: header.height,
            nowMs: postIoNowMs,
          });
          if (observer) viewCheckMs = performance.now() - viewStartMs;
          if (isClosed()) return;
          if (changed) {
            frameOutcome = 'VIEW_DIMENSIONS_CHANGED';
            failAndClose(
              'VIEW_DIMENSIONS_CHANGED',
              'Camera image dimensions changed. Capture a fresh reference image and confirm observation areas before monitoring.',
            );
            return;
          }
          lastCheckedDimensions = { width: header.width, height: header.height };
          if (!isFreshBrowserUplinkTimestamp(header.capturedAt, this.clock())) {
            frameOutcome = 'FRAME_STALE';
            failAndClose('FRAME_STALE', 'Frame timestamp became stale during view verification');
            return;
          }
        }

        // Post-auth periodic metadata-only heartbeat (clears jpeg_bytes = NULL, 0 JPEG bytes to Postgres).
        const shouldRenewLease =
          postIoNowMs - lastLeaseRenewMs >= BROWSER_CAMERA_CONTINUOUS_LEASE_RENEW_INTERVAL_MS;
        if (shouldRenewLease) {
          const heartbeatStartMs = observer ? performance.now() : 0;
          const renewed = await this.renewLeaseHeartbeat(
            scope.siteId,
            scope.cameraId,
            scope.leaseId,
            ownerUserId,
            ownerSessionId,
            postIoNowMs,
            {
              sequence: header.sequence,
              capturedAt: header.capturedAt,
              width: header.width,
              height: header.height,
              byteLength: jpegBytes.byteLength,
            },
          );
          if (observer) heartbeatMs = performance.now() - heartbeatStartMs;
          if (isClosed()) return;
          if (!renewed) {
            frameOutcome = 'LEASE_EXPIRED';
            failAndClose('LEASE_EXPIRED', 'Browser capture lease expired during renewal');
            return;
          }
          lastLeaseRenewMs = postIoNowMs;
        }

        if (!upstream || upstream.readyState !== WebSocket.OPEN) {
          frameOutcome = 'CONTINUOUS_INGEST_UNAVAILABLE';
          failAndClose('CONTINUOUS_INGEST_UNAVAILABLE', 'Assigned AI ingest host closed stream');
          return;
        }
        if (pendingUpstreamAcks.length >= BROWSER_CAMERA_CONTINUOUS_MAX_IN_FLIGHT) {
          frameOutcome = 'RATE_LIMITED';
          failAndClose('RATE_LIMITED', 'Upstream AI in-flight frame limit exceeded');
          return;
        }

        const ackPromise = new Promise<ReturnType<typeof parseBrowserContinuousServerMessage>>(
          (resolve, reject) => {
            const entry = {
              sequence: header.sequence,
              resolve: (msg: ReturnType<typeof parseBrowserContinuousServerMessage>) => {
                entry.cleanup();
                resolve(msg);
              },
              reject: (err: Error) => {
                entry.cleanup();
                reject(err);
              },
              cleanup: () => {
                clearTimeout(timer);
              },
            };
            const timer = setTimeout(() => {
              const idx = pendingUpstreamAcks.indexOf(entry);
              if (idx >= 0) pendingUpstreamAcks.splice(idx, 1);
              entry.reject(new Error('ACK_TIMEOUT'));
            }, UPSTREAM_ACK_TIMEOUT_MS);
            pendingUpstreamAcks.push(entry);
          },
        );
        // Prevent unhandled rejection if upstream.send throws before awaiting ackPromise.
        void ackPromise.catch(() => undefined);

        const sendStartMs = observer ? performance.now() : 0;
        upstream.send(buffer);
        // Release ordered send gate immediately after upstream write so subsequent frames in
        // the bounded window can overlap upstream AI ACK RTT.
        finishSendGate();

        const ack = await ackPromise;
        if (observer) upstreamSendToAckMs = performance.now() - sendStartMs;
        if (isClosed()) return;
        if (ack.type !== 'ack' || ack.sequence !== header.sequence) {
          frameOutcome = 'UNAVAILABLE';
          failAndClose('UNAVAILABLE', 'AI ingest host acknowledged mismatched frame sequence');
          return;
        }
        frameOutcome = 'ACK';
      } catch (err) {
        if (!isClosed()) {
          const code =
            err instanceof Error && err.message === 'ACK_TIMEOUT'
              ? 'CONTINUOUS_INGEST_UNAVAILABLE'
              : classifySessionRecheckError(err);
          frameOutcome = code;
          failAndClose(code, 'Continuous ingest frame verification failed');
        }
      } finally {
        finishSendGate();
        inFlightCount = Math.max(0, inFlightCount - 1);
        if (observer) {
          try {
            observer({
              ingressValidateMs,
              pacingWaitMs: measuredPacingWaitMs,
              phase1TotalMs,
              phase2PostAuthMs,
              waitedOnPrior,
              fifoWaitMs,
              fifoRecheckTotalMs,
              viewCheckMs,
              heartbeatMs,
              upstreamSendToAckMs,
              totalBackendAckMs: performance.now() - frameStartMs,
              width: header.width,
              height: header.height,
              jpegBytes: jpegBytes.byteLength,
              inFlightAtIngress,
              outcome: frameOutcome,
            });
          } catch {
            // Optional observer errors must never disrupt authentication, ACK, or teardown.
          }
        }
      }
    };

    const handleReauthMessage = async (raw: RawData) => {
      if (!scope.supportsReauth) {
        failAndClose('INVALID_FRAME', 'Continuous ingest credential renewal was not negotiated');
        return;
      }
      let message: ReturnType<typeof parseBrowserContinuousReauthMessage>;
      try {
        message = parseBrowserContinuousReauthMessage(rawDataToBuffer(raw));
      } catch {
        failAndClose('INVALID_FRAME', 'Invalid continuous ingest credential renewal');
        return;
      }
      const nowMs = this.clock();
      if (
        reauthInFlight ||
        (lastReauthAttemptAt !== null &&
          nowMs >= lastReauthAttemptAt &&
          nowMs - lastReauthAttemptAt < BROWSER_CAMERA_CONTINUOUS_REAUTH_MIN_INTERVAL_MS)
      ) {
        failAndClose(
          'RATE_LIMITED',
          'Continuous ingest credential renewal is already pending or too frequent',
        );
        return;
      }
      reauthInFlight = true;
      lastReauthAttemptAt = nowMs;
      reauthTimer = setTimeout(() => {
        failAndClose('UNAVAILABLE', 'Continuous ingest credential renewal timed out');
      }, AUTH_HANDSHAKE_TIMEOUT_MS);

      // Renewal changes only the credential used by the existing frame checks.
      // It must never transfer a camera lease to another user or login session.
      const verifyOwnerAndSource = async (): Promise<boolean> => {
        const principal = await this.authorizeSiteManager(message.token, scope.siteId);
        if (isClosed()) return false;
        if (principal.userId !== ownerUserId || principal.sessionId !== ownerSessionId) {
          failAndClose('REVOKED', 'Session binding changed during credential renewal');
          return false;
        }
        const source = assignedSource;
        if (!source || !upstream || upstream.readyState !== WebSocket.OPEN) {
          failAndClose('CONTINUOUS_INGEST_UNAVAILABLE', 'Assigned AI ingest host closed stream');
          return false;
        }
        const [cameraResult, leaseResult, sourceResult] = await Promise.allSettled([
          this.requireScopedCamera(scope.siteId, scope.cameraId),
          this.verifyLeaseReadOnly(
            scope.siteId,
            scope.cameraId,
            scope.leaseId,
            ownerUserId,
            ownerSessionId,
            this.clock(),
          ),
          isCameraUpstreamSourceCurrent(
            this.config,
            this.database,
            scope.siteId,
            scope.cameraId,
            cameraExternalId,
            source,
          ),
        ]);
        if (isClosed()) return false;
        if (cameraResult.status !== 'fulfilled') {
          failAndClose('UNAVAILABLE', 'Camera scope changed during credential renewal');
          return false;
        }
        if (cameraResult.value.externalId !== cameraExternalId) {
          failAndClose('REVOKED', 'Camera identity changed during credential renewal');
          return false;
        }
        if (leaseResult.status === 'rejected') {
          failAndClose('UNAVAILABLE', 'Lease verification failed during credential renewal');
          return false;
        }
        if (!leaseResult.value) {
          failAndClose('LEASE_EXPIRED', 'Browser capture lease expired during credential renewal');
          return false;
        }
        if (sourceResult.status !== 'fulfilled' || !sourceResult.value) {
          failAndClose(
            'CONTINUOUS_INGEST_UNAVAILABLE',
            'Assigned AI worker generation changed during credential renewal',
          );
          return false;
        }
        return true;
      };
      try {
        if (!(await verifyOwnerAndSource()) || !(await verifyOwnerAndSource())) return;
        if (isClosed()) return;
        if (
          !upstream ||
          upstream.readyState !== WebSocket.OPEN ||
          this.activeByCamera.get(scope.cameraKey) !== closeAll
        ) {
          failAndClose(
            'CONTINUOUS_INGEST_UNAVAILABLE',
            'Assigned AI ingest owner changed during credential renewal',
          );
          return;
        }
        token = message.token;
        sendJson(client, {
          type: 'reauth_ack',
          v: BROWSER_CAMERA_CONTINUOUS_INGEST_VERSION,
          requestId: message.requestId,
        });
      } catch (error) {
        if (!isClosed())
          failAndClose(
            classifySessionRecheckError(error),
            'Continuous ingest credential renewal failed',
          );
      } finally {
        if (reauthTimer) clearTimeout(reauthTimer);
        reauthTimer = null;
        reauthInFlight = false;
      }
    };

    client.on('message', (raw: RawData, isBinary: boolean) => {
      if (isClosed()) return;
      if (handshakeState === 'AWAITING_AUTH') {
        void handleAuthMessage(raw, isBinary);
      } else if (handshakeState === 'AUTHENTICATING') {
        failAndClose('UNAUTHORIZED', 'Unexpected message received during authentication handshake');
      } else if (!isBinary) {
        void handleReauthMessage(raw);
      } else {
        void handleBinaryFrame(raw, isBinary);
      }
    });
  }
}
