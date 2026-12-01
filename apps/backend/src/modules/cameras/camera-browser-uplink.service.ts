import { randomUUID } from 'node:crypto';
import { HttpStatus, Inject, Injectable, Optional, type OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import {
  BROWSER_CAMERA_UPLINK_DEFAULT_INTERVAL_MS,
  BROWSER_CAMERA_UPLINK_DEFAULT_MAX_FRAME_BYTES,
  BROWSER_CAMERA_UPLINK_DEFAULT_MAX_HEIGHT,
  BROWSER_CAMERA_UPLINK_DEFAULT_MAX_WIDTH,
  BROWSER_CAMERA_UPLINK_SCHEMA_VERSION,
  BROWSER_CAMERA_UPLINK_SLIDING_LEASE_TTL_MS,
  BROWSER_CAMERA_UPLINK_START_LEASE_TTL_MS,
  isFreshBrowserUplinkTimestamp,
  isJpegPayload,
  parseBrowserCameraUplinkFrameMetadata,
  parseBrowserCameraUplinkStartCommand,
  parseBrowserCameraUplinkStopCommand,
  type BrowserCameraUplinkFrameReceipt,
  type BrowserCameraUplinkStartResponse,
  type BrowserCameraUplinkStatusResponse,
  type BrowserCameraUplinkStopResponse,
} from '@smartsite/contracts/browser-camera-uplink';
import { decodeConfigurationJpeg } from '@smartsite/contracts/camera-configuration-image';
import type { BackendEnvironment } from '../../config/environment.js';
import { conflict, invalid, missing, uuid } from '../../common/configuration/commands.js';
import { PublicHttpException } from '../../common/http/public-http-exception.js';
import { CameraStatus } from '../../database/entities/enums.js';
import { UserRole } from '../../database/entities/user.entity.js';
import { AuthService } from '../auth/auth.service.js';
import { CameraConfigurationService } from './camera-configuration.service.js';
import {
  CAMERA_SOURCE_OWNERSHIP_LOCK_SQL,
  hasPhysicalWorkerBinding,
} from './camera-source-ownership.js';

export const CAMERA_BROWSER_UPLINK_CLOCK = Symbol('CAMERA_BROWSER_UPLINK_CLOCK');

export interface BrowserUplinkRawFrameHeaders {
  contentType?: string;
  leaseId?: string;
  sequence?: string;
  capturedAt?: string;
  width?: string;
  height?: string;
}

export interface FreshBrowserUplinkFrame {
  leaseId: string;
  sequence: number;
  capturedAt: string;
  width: number;
  height: number;
  jpegBytes: Buffer;
}

export type FreshBrowserUplinkPollResult =
  | { status: 'FRAME'; frame: FreshBrowserUplinkFrame }
  | { status: 'UNCHANGED' }
  | { status: 'UNAVAILABLE' };

interface UplinkRow {
  camera_id: string;
  site_id: string;
  lease_id: string;
  owner_user_id: string;
  owner_auth_session_id: string;
  state: 'ACTIVE' | 'STOPPED';
  sequence: string | number;
  width: number | null;
  height: number | null;
  byte_length: number | null;
  captured_at: Date | string | null;
  lease_expires_at: Date | string;
  stopped_at: Date | string | null;
  jpeg_bytes: Buffer | null;
}

function unsupportedCapability(): never {
  throw new PublicHttpException(HttpStatus.NOT_IMPLEMENTED, {
    code: 'UNSUPPORTED_CAPABILITY',
    message: 'Browser camera uplink is not enabled',
  });
}

function leaseHeld(): never {
  throw new PublicHttpException(HttpStatus.CONFLICT, {
    code: 'LEASE_HELD',
    message: 'Camera browser uplink is currently held by another active session',
  });
}

function leaseExpired(): never {
  throw new PublicHttpException(HttpStatus.CONFLICT, {
    code: 'LEASE_EXPIRED',
    message: 'Camera browser uplink lease has expired or stopped',
  });
}

function leaseNotFound(): never {
  throw new PublicHttpException(HttpStatus.NOT_FOUND, {
    code: 'LEASE_NOT_FOUND',
    message: 'Camera browser uplink lease was not found',
  });
}

function toIso(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function toMs(value: Date | string | null | undefined): number {
  if (!value) return Number.NaN;
  return value instanceof Date ? value.getTime() : Date.parse(value);
}

/** TypeORM Postgres UPDATE ... RETURNING yields [rows, affectedCount]; unwrap safely. */
function returnedRows<T>(rawResult: unknown): T[] {
  if (!Array.isArray(rawResult)) return [];
  if (rawResult.length === 2 && Array.isArray(rawResult[0]) && typeof rawResult[1] === 'number') {
    return rawResult[0] as T[];
  }
  return rawResult as T[];
}

/** Validate actual JPEG SOI/SOF/EOI markers and exact SOF dimensions via canonical contracts helper. */
function isValidBoundedJpegWithDimensions(
  jpegBytes: Buffer,
  width: number,
  height: number,
): boolean {
  if (
    !isJpegPayload(jpegBytes) ||
    jpegBytes.byteLength > BROWSER_CAMERA_UPLINK_DEFAULT_MAX_FRAME_BYTES ||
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

@Injectable()
export class CameraBrowserUplinkService implements OnModuleDestroy {
  // Pixels only: every read still validates current ownership and source state in SQL.
  private readonly pixels = new Map<
    string,
    FreshBrowserUplinkFrame & { storedAt: number; readOrder: number }
  >();
  private readOrder = 0;
  private cacheEpoch = 0;
  private destroyed = false;

  onModuleDestroy(): void {
    this.destroyed = true;
    this.pixels.clear();
  }

  constructor(
    private readonly config: ConfigService<BackendEnvironment, true>,
    private readonly auth: AuthService,
    private readonly cameras: CameraConfigurationService,
    private readonly database: DataSource,
    @Optional()
    @Inject(CAMERA_BROWSER_UPLINK_CLOCK)
    private readonly clock: () => number = Date.now,
  ) {}

  isEnabled(): boolean {
    return this.config.get('BROWSER_CAMERA_UPLINK_ENABLED', { infer: true }) === true;
  }

  private hasStaticPreviewSource(externalId: string): boolean {
    const sources = this.config.get('SMARTSITE_AI_PREVIEW_SOURCES', { infer: true });
    return Boolean(sources && Object.hasOwn(sources, externalId));
  }

  private async authorize(token: string, siteId: string, write: boolean) {
    const { user, sessionId } = await this.auth.authenticate(token);
    if (user.mustChangePassword) {
      throw new PublicHttpException(HttpStatus.FORBIDDEN, {
        code: 'PASSWORD_CHANGE_REQUIRED',
        message: 'Password change required',
      });
    }
    const allowed =
      user.isActive &&
      user.roleAssignments.some(
        (assignment) =>
          assignment.siteId !== null &&
          assignment.siteId.toLowerCase() === siteId &&
          (assignment.role === UserRole.SITE_MANAGER ||
            (!write && assignment.role === UserRole.SAFETY_OFFICER)),
      );
    if (!allowed) {
      throw new PublicHttpException(HttpStatus.FORBIDDEN, {
        code: 'FORBIDDEN',
        message: 'Forbidden',
      });
    }
    return { userId: user.id.toLowerCase(), sessionId };
  }

  private async requireScopedCamera(siteId: string, cameraId: string, requireActive: boolean) {
    const camera = await this.cameras.get(siteId, cameraId);
    if (camera.siteId.toLowerCase() !== siteId || camera.id.toLowerCase() !== cameraId) missing();
    if ('type' in camera && camera.type === 'GATE') {
      conflict('Gate Cameras cannot accept browser monitoring uplink');
    }
    if (requireActive && camera.status !== CameraStatus.ACTIVE) {
      throw new PublicHttpException(HttpStatus.CONFLICT, {
        code: 'CAMERA_INACTIVE',
        message: 'Camera must be active before starting browser camera uplink',
      });
    }
    return camera;
  }

  async status(
    token: string,
    requestedSite: string,
    requestedCamera: string,
  ): Promise<BrowserCameraUplinkStatusResponse> {
    const siteId = uuid(requestedSite).toLowerCase();
    const cameraId = uuid(requestedCamera).toLowerCase();
    const { userId, sessionId } = await this.authorize(token, siteId, false);
    const camera = await this.requireScopedCamera(siteId, cameraId, false);

    if (!this.isEnabled() || this.hasStaticPreviewSource(camera.externalId)) {
      return {
        schemaVersion: BROWSER_CAMERA_UPLINK_SCHEMA_VERSION,
        supported: false,
        siteId,
        cameraId,
        state: 'IDLE',
        activeLeaseId: null,
        ownedByCurrentUser: false,
        lastSequence: null,
        lastFrameCapturedAt: null,
        leaseExpiresAt: null,
        width: null,
        height: null,
      };
    }

    if (await hasPhysicalWorkerBinding(this.database, siteId, cameraId)) {
      return {
        schemaVersion: BROWSER_CAMERA_UPLINK_SCHEMA_VERSION,
        supported: false,
        siteId,
        cameraId,
        state: 'IDLE',
        activeLeaseId: null,
        ownedByCurrentUser: false,
        lastSequence: null,
        lastFrameCapturedAt: null,
        leaseExpiresAt: null,
        width: null,
        height: null,
      };
    }

    const rows = (await this.database.query(
      `SELECT camera_id, site_id, lease_id, owner_user_id, owner_auth_session_id, state, sequence,
              width, height, byte_length, captured_at, lease_expires_at, stopped_at
       FROM camera_browser_uplink_frame
       WHERE camera_id = $1 AND site_id = $2`,
      [cameraId, siteId],
    )) as UplinkRow[];

    const row = rows[0];
    if (!row) {
      return {
        schemaVersion: BROWSER_CAMERA_UPLINK_SCHEMA_VERSION,
        supported: true,
        siteId,
        cameraId,
        state: 'IDLE',
        activeLeaseId: null,
        ownedByCurrentUser: false,
        lastSequence: null,
        lastFrameCapturedAt: null,
        leaseExpiresAt: null,
        width: null,
        height: null,
      };
    }

    const nowMs = this.clock();
    const leaseExpiresMs = toMs(row.lease_expires_at);
    const active =
      row.state === 'ACTIVE' && Number.isFinite(leaseExpiresMs) && leaseExpiresMs > nowMs;
    const effectiveState = active ? 'ACTIVE' : row.state === 'ACTIVE' ? 'EXPIRED' : 'STOPPED';
    const ownedByCurrentUser =
      active && row.owner_user_id === userId && row.owner_auth_session_id === sessionId;

    return {
      schemaVersion: BROWSER_CAMERA_UPLINK_SCHEMA_VERSION,
      supported: true,
      siteId,
      cameraId,
      state: effectiveState,
      activeLeaseId: ownedByCurrentUser ? row.lease_id : null,
      ownedByCurrentUser,
      lastSequence: active ? Number(row.sequence) : null,
      lastFrameCapturedAt: active ? toIso(row.captured_at) : null,
      leaseExpiresAt: active ? toIso(row.lease_expires_at) : null,
      width: active ? row.width : null,
      height: active ? row.height : null,
    };
  }

  async start(
    token: string,
    requestedSite: string,
    requestedCamera: string,
    rawCommand: unknown,
  ): Promise<BrowserCameraUplinkStartResponse> {
    if (!this.isEnabled()) unsupportedCapability();
    const siteId = uuid(requestedSite).toLowerCase();
    const cameraId = uuid(requestedCamera).toLowerCase();
    let command;
    try {
      command = parseBrowserCameraUplinkStartCommand(rawCommand);
    } catch {
      invalid('Invalid browser camera uplink start command');
    }

    const { userId, sessionId } = await this.authorize(token, siteId, true);
    const camera = await this.requireScopedCamera(siteId, cameraId, true);
    if (this.hasStaticPreviewSource(camera.externalId)) {
      conflict(
        'Camera is already routed to a static preview source and cannot start browser uplink',
      );
    }

    const nowMs = this.clock();
    const nowDate = new Date(nowMs);
    const leaseId = randomUUID();
    const leaseExpiresAt = new Date(nowMs + BROWSER_CAMERA_UPLINK_START_LEASE_TTL_MS);

    // Coordinate with physical source apply/resume (exclusive :source-apply lock) using a shared
    // advisory lock + camera row FOR UPDATE so physical apply/resume and browser start never pass
    // concurrently, while concurrent browser start callers still resolve cleanly to 409 LEASE_HELD.
    const runner = this.database.createQueryRunner();
    await runner.connect();
    let locked = false;
    let inTransaction = false;
    try {
      const [lock] = (await runner.query(
        `SELECT pg_try_advisory_lock_shared(${CAMERA_SOURCE_OWNERSHIP_LOCK_SQL}) AS acquired`,
        [cameraId],
      )) as Array<{ acquired?: boolean }>;
      locked = lock?.acquired === true;
      if (!locked) {
        conflict('Camera source operation in progress');
      }

      await runner.startTransaction();
      inTransaction = true;

      const lockedCameras = (await runner.query(
        'SELECT id, status, type, external_id FROM camera WHERE id = $1 AND site_id = $2 FOR UPDATE',
        [cameraId, siteId],
      )) as Array<{ id: string; status: string; type: string; external_id: string }>;
      const lockedCamera = lockedCameras[0];
      if (!lockedCamera) missing();
      if (lockedCamera.type === 'GATE') {
        conflict('Gate Cameras cannot accept browser monitoring uplink');
      }
      if (lockedCamera.status !== CameraStatus.ACTIVE) {
        throw new PublicHttpException(HttpStatus.CONFLICT, {
          code: 'CAMERA_INACTIVE',
          message: 'Camera must be active before starting browser camera uplink',
        });
      }
      if (this.hasStaticPreviewSource(lockedCamera.external_id)) {
        conflict(
          'Camera is already routed to a static preview source and cannot start browser uplink',
        );
      }
      if (await hasPhysicalWorkerBinding(runner, siteId, cameraId)) {
        conflict('Camera already has a physical worker binding and cannot start browser uplink');
      }

      // Atomic single-owner acquisition: rejects concurrent or existing unexpired ACTIVE leases.
      const rows = (await runner.query(
        `INSERT INTO camera_browser_uplink_frame (
           camera_id, site_id, lease_id, owner_user_id, owner_auth_session_id, client_session_id,
           device_label, state, sequence, width, height, byte_length,
           captured_at, lease_expires_at, stopped_at, updated_at, jpeg_bytes
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'ACTIVE', 0, NULL, NULL, NULL, NULL, $8, NULL, $9, NULL)
         ON CONFLICT (camera_id) DO UPDATE SET
           site_id = EXCLUDED.site_id,
           lease_id = EXCLUDED.lease_id,
           owner_user_id = EXCLUDED.owner_user_id,
           owner_auth_session_id = EXCLUDED.owner_auth_session_id,
           client_session_id = EXCLUDED.client_session_id,
           device_label = EXCLUDED.device_label,
           state = 'ACTIVE',
           sequence = 0,
           width = NULL,
           height = NULL,
           byte_length = NULL,
           captured_at = NULL,
           lease_expires_at = EXCLUDED.lease_expires_at,
           stopped_at = NULL,
           updated_at = EXCLUDED.updated_at,
           jpeg_bytes = NULL
         WHERE camera_browser_uplink_frame.state <> 'ACTIVE'
            OR camera_browser_uplink_frame.lease_expires_at <= $9
         RETURNING lease_id`,
        [
          cameraId,
          siteId,
          leaseId,
          userId,
          sessionId,
          command.clientSessionId,
          command.deviceLabel ?? null,
          leaseExpiresAt,
          nowDate,
        ],
      )) as { lease_id: string }[];

      if (rows.length !== 1) {
        leaseHeld();
      }

      await runner.commitTransaction();
      inTransaction = false;
      this.cacheEpoch++;
      this.pixels.delete(`${siteId.toLowerCase()}:${cameraId.toLowerCase()}`);
    } catch (error) {
      if (inTransaction) {
        await runner.rollbackTransaction().catch(() => {});
      }
      throw error;
    } finally {
      try {
        if (locked) {
          await runner.query(
            `SELECT pg_advisory_unlock_shared(${CAMERA_SOURCE_OWNERSHIP_LOCK_SQL})`,
            [cameraId],
          );
        }
      } finally {
        await runner.release();
      }
    }

    return {
      schemaVersion: BROWSER_CAMERA_UPLINK_SCHEMA_VERSION,
      leaseId,
      siteId,
      cameraId,
      state: 'ACTIVE',
      leaseExpiresAt: leaseExpiresAt.toISOString(),
      maxFrameBytes: BROWSER_CAMERA_UPLINK_DEFAULT_MAX_FRAME_BYTES,
      maxWidth: BROWSER_CAMERA_UPLINK_DEFAULT_MAX_WIDTH,
      maxHeight: BROWSER_CAMERA_UPLINK_DEFAULT_MAX_HEIGHT,
      recommendedIntervalMs: BROWSER_CAMERA_UPLINK_DEFAULT_INTERVAL_MS,
    };
  }

  async uploadFrame(
    token: string,
    requestedSite: string,
    requestedCamera: string,
    rawHeaders: BrowserUplinkRawFrameHeaders,
    jpegBytes: Buffer,
  ): Promise<BrowserCameraUplinkFrameReceipt> {
    if (!this.isEnabled()) unsupportedCapability();
    const siteId = uuid(requestedSite).toLowerCase();
    const cameraId = uuid(requestedCamera).toLowerCase();

    const contentType = rawHeaders.contentType?.split(';', 1)[0]?.trim().toLowerCase();
    if (contentType !== 'image/jpeg') {
      throw new PublicHttpException(HttpStatus.UNSUPPORTED_MEDIA_TYPE, {
        code: 'INVALID_MEDIA_TYPE',
        message: 'Browser uplink frames must use Content-Type: image/jpeg',
      });
    }
    if (jpegBytes.byteLength > BROWSER_CAMERA_UPLINK_DEFAULT_MAX_FRAME_BYTES) {
      throw new PublicHttpException(HttpStatus.PAYLOAD_TOO_LARGE, {
        code: 'FRAME_TOO_LARGE',
        message: 'Browser uplink frame exceeds maximum size limit',
      });
    }
    if (!isJpegPayload(jpegBytes)) {
      throw new PublicHttpException(HttpStatus.UNSUPPORTED_MEDIA_TYPE, {
        code: 'INVALID_MEDIA_TYPE',
        message: 'Browser uplink frame payload must be a valid JPEG image',
      });
    }

    const parsedSeq = rawHeaders.sequence ? Number(rawHeaders.sequence) : Number.NaN;
    const parsedW = rawHeaders.width ? Number(rawHeaders.width) : Number.NaN;
    const parsedH = rawHeaders.height ? Number(rawHeaders.height) : Number.NaN;
    let metadata;
    try {
      metadata = parseBrowserCameraUplinkFrameMetadata({
        leaseId: rawHeaders.leaseId,
        sequence: parsedSeq,
        capturedAt: rawHeaders.capturedAt,
        width: parsedW,
        height: parsedH,
        byteLength: jpegBytes.byteLength,
      });
    } catch {
      invalid('Invalid browser camera uplink frame headers');
    }
    if (
      metadata.width > BROWSER_CAMERA_UPLINK_DEFAULT_MAX_WIDTH ||
      metadata.height > BROWSER_CAMERA_UPLINK_DEFAULT_MAX_HEIGHT
    ) {
      invalid('Browser uplink frame dimensions exceed server limits');
    }
    if (!isValidBoundedJpegWithDimensions(jpegBytes, metadata.width, metadata.height)) {
      throw new PublicHttpException(HttpStatus.UNSUPPORTED_MEDIA_TYPE, {
        code: 'INVALID_MEDIA_TYPE',
        message: 'Browser uplink JPEG markers or dimensions do not match declared bounds',
      });
    }

    const nowMs = this.clock();
    if (!isFreshBrowserUplinkTimestamp(metadata.capturedAt, nowMs)) {
      throw new PublicHttpException(HttpStatus.BAD_REQUEST, {
        code: 'FRAME_STALE',
        message: 'Browser uplink frame timestamp is stale or out of range',
      });
    }

    const { userId, sessionId } = await this.authorize(token, siteId, true);
    const camera = await this.requireScopedCamera(siteId, cameraId, true);
    if (this.hasStaticPreviewSource(camera.externalId)) {
      conflict(
        'Camera is already routed to a static preview source and cannot accept browser uplink frames',
      );
    }

    const nowDate = new Date(nowMs);
    const nextLeaseExpiresAt = new Date(nowMs + BROWSER_CAMERA_UPLINK_SLIDING_LEASE_TTL_MS);
    const updated = returnedRows<{ sequence: string | number }>(
      await this.database.query(
        `UPDATE camera_browser_uplink_frame
         SET sequence = $4,
             width = $5,
             height = $6,
             byte_length = $7,
             captured_at = $8,
             lease_expires_at = $9,
             updated_at = $10,
             jpeg_bytes = $11
         WHERE camera_id = $1
           AND site_id = $2
           AND lease_id = $3
           AND owner_user_id = $12
           AND owner_auth_session_id = $13
           AND state = 'ACTIVE'
           AND lease_expires_at > $10
           AND sequence < $4
           AND NOT EXISTS (
             SELECT 1
             FROM camera_worker_generation g
             WHERE g.camera_id = $1
               AND g.site_id = $2
               AND (g.is_current = true OR g.superseded_at IS NULL)
           )
         RETURNING sequence`,
        [
          cameraId,
          siteId,
          metadata.leaseId,
          metadata.sequence,
          metadata.width,
          metadata.height,
          metadata.byteLength,
          new Date(metadata.capturedAt),
          nextLeaseExpiresAt,
          nowDate,
          jpegBytes,
          userId,
          sessionId,
        ],
      ),
    );

    if (updated.length !== 1) {
      if (await hasPhysicalWorkerBinding(this.database, siteId, cameraId)) {
        conflict(
          'Camera already has a physical worker binding and cannot accept browser uplink frames',
        );
      }
      const existingRows = (await this.database.query(
        `SELECT lease_id, owner_user_id, owner_auth_session_id, state, sequence, lease_expires_at
         FROM camera_browser_uplink_frame
         WHERE camera_id = $1 AND site_id = $2`,
        [cameraId, siteId],
      )) as Pick<
        UplinkRow,
        | 'lease_id'
        | 'owner_user_id'
        | 'owner_auth_session_id'
        | 'state'
        | 'sequence'
        | 'lease_expires_at'
      >[];
      const row = existingRows[0];
      if (!row) leaseNotFound();
      const unexpired = row.state === 'ACTIVE' && toMs(row.lease_expires_at) > nowMs;
      if (
        unexpired &&
        (row.lease_id.toLowerCase() !== metadata.leaseId.toLowerCase() ||
          row.owner_user_id !== userId ||
          row.owner_auth_session_id !== sessionId)
      ) {
        leaseHeld();
      }
      if (!unexpired) leaseExpired();
      conflict('Browser uplink frame sequence must strictly increase');
    }

    return {
      schemaVersion: BROWSER_CAMERA_UPLINK_SCHEMA_VERSION,
      leaseId: metadata.leaseId,
      sequence: metadata.sequence,
      acceptedAt: nowDate.toISOString(),
      leaseExpiresAt: nextLeaseExpiresAt.toISOString(),
      width: metadata.width,
      height: metadata.height,
      byteLength: metadata.byteLength,
    };
  }

  async stop(
    token: string,
    requestedSite: string,
    requestedCamera: string,
    rawCommand: unknown,
  ): Promise<BrowserCameraUplinkStopResponse> {
    if (!this.isEnabled()) unsupportedCapability();
    const siteId = uuid(requestedSite).toLowerCase();
    const cameraId = uuid(requestedCamera).toLowerCase();
    let command;
    try {
      command = parseBrowserCameraUplinkStopCommand(rawCommand);
    } catch {
      invalid('Invalid browser camera uplink stop command');
    }

    const { userId, sessionId } = await this.authorize(token, siteId, true);
    await this.requireScopedCamera(siteId, cameraId, false);

    const nowDate = new Date(this.clock());
    const updated = returnedRows<{ lease_id: string; stopped_at: Date | string }>(
      await this.database.query(
        `UPDATE camera_browser_uplink_frame
         SET state = 'STOPPED',
             width = NULL,
             height = NULL,
             byte_length = NULL,
             captured_at = NULL,
             jpeg_bytes = NULL,
             lease_expires_at = $4,
             stopped_at = $4,
             updated_at = $4
         WHERE camera_id = $1
           AND site_id = $2
           AND lease_id = $3
           AND owner_user_id = $5
           AND owner_auth_session_id = $6
         RETURNING lease_id, stopped_at`,
        [cameraId, siteId, command.leaseId, nowDate, userId, sessionId],
      ),
    );

    if (updated.length !== 1) {
      const existingRows = (await this.database.query(
        `SELECT lease_id, owner_user_id, owner_auth_session_id, state, lease_expires_at
         FROM camera_browser_uplink_frame
         WHERE camera_id = $1 AND site_id = $2`,
        [cameraId, siteId],
      )) as Pick<
        UplinkRow,
        'lease_id' | 'owner_user_id' | 'owner_auth_session_id' | 'state' | 'lease_expires_at'
      >[];
      const row = existingRows[0];
      if (!row) leaseNotFound();
      const unexpired = row.state === 'ACTIVE' && toMs(row.lease_expires_at) > nowDate.getTime();
      if (
        unexpired &&
        (row.lease_id.toLowerCase() !== command.leaseId.toLowerCase() ||
          row.owner_user_id !== userId ||
          row.owner_auth_session_id !== sessionId)
      ) {
        leaseHeld();
      }
      leaseNotFound();
    }

    this.cacheEpoch++;
    this.pixels.delete(`${siteId.toLowerCase()}:${cameraId.toLowerCase()}`);
    return {
      schemaVersion: BROWSER_CAMERA_UPLINK_SCHEMA_VERSION,
      leaseId: command.leaseId,
      state: 'STOPPED',
      stoppedAt: toIso(updated[0]!.stopped_at) ?? nowDate.toISOString(),
    };
  }

  /**
   * Read latest frame ONLY when capability is enabled, lease is ACTIVE & unexpired,
   * pixels exist, and capturedAt passes the strict <2000ms past / <=1000ms future gate.
   * Also requires the capture owner's login and scoped role to remain active.
   * A consumer already authorized for a lease can restrict reads to that lease
   * and to frames newer than its last accepted sequence.
   */
  async readFreshFrame(
    siteId: string,
    cameraId: string,
    assigned?: { leaseId: string; afterSequence: number },
  ): Promise<FreshBrowserUplinkFrame | null> {
    const result = await this.queryActiveFreshFrame(siteId, cameraId, { assigned });
    return result.status === 'FRAME' ? result.frame : null;
  }

  /**
   * Poll latest fresh frame for a preview stream while skipping JPEG column egress
   * from PostgreSQL when the active lease and sequence match `lastSeen`, still returning
   * UNAVAILABLE when stopped, expired, stale, revoked, replaced by a physical source, or disabled.
   */
  async pollFreshFrame(
    siteId: string,
    cameraId: string,
    lastSeen?: { leaseId: string; sequence: number },
  ): Promise<FreshBrowserUplinkPollResult> {
    return this.queryActiveFreshFrame(siteId, cameraId, {
      skipBytesIfMatch: lastSeen,
    });
  }

  private async queryActiveFreshFrame(
    siteId: string,
    cameraId: string,
    options: {
      assigned?: { leaseId: string; afterSequence: number };
      skipBytesIfMatch?: { leaseId: string; sequence: number };
    } = {},
  ): Promise<FreshBrowserUplinkPollResult> {
    if (!this.isEnabled() || this.destroyed) return { status: 'UNAVAILABLE' };
    const readOrder = ++this.readOrder;
    const cacheEpoch = this.cacheEpoch;
    const nowMs = this.clock();
    const nowDate = new Date(nowMs);
    const cacheKey = `${siteId.toLowerCase()}:${cameraId.toLowerCase()}`;
    for (const [key, value] of this.pixels) {
      if (nowMs - value.storedAt >= 2000 || nowMs < value.storedAt) this.pixels.delete(key);
    }
    // Retain this exact entry across the query; a concurrent read may replace the Map entry.
    const cached = this.pixels.get(cacheKey);
    const viewer = options.skipBytesIfMatch;
    const skipCached = Boolean(
      cached &&
      (!viewer ||
        viewer.leaseId.toLowerCase() !== cached.leaseId.toLowerCase() ||
        viewer.sequence < cached.sequence),
    );
    const skip = skipCached ? cached : viewer;
    const rows = (await this.database.query(
      `SELECT
         lease_id,
         sequence,
         captured_at,
         width,
         height,
         byte_length,
         CASE
           WHEN $6::uuid IS NOT NULL AND lease_id = $6::uuid
             AND (CASE WHEN $8::boolean THEN sequence = $7::bigint ELSE sequence <= $7::bigint END)
           THEN NULL
           ELSE jpeg_bytes
         END AS jpeg_bytes
       FROM camera_browser_uplink_frame
       WHERE camera_id = $1
         AND site_id = $2
         AND state = 'ACTIVE'
         AND lease_expires_at > $3
         AND ($4::uuid IS NULL OR lease_id = $4)
         AND sequence > $5::bigint
         AND jpeg_bytes IS NOT NULL
         AND captured_at IS NOT NULL
         AND EXISTS (
           SELECT 1
           FROM auth_session s
           JOIN app_user u ON u.id = s.user_id
           JOIN user_role_assignment r ON r.user_id = u.id AND r.site_id = $2
           WHERE s.id = camera_browser_uplink_frame.owner_auth_session_id
             AND s.user_id = camera_browser_uplink_frame.owner_user_id
             AND s.revoked_at IS NULL AND s.expires_at > $3
             AND u.is_active AND NOT u.must_change_password
             AND r.role = 'SITE_MANAGER'
         )
         AND EXISTS (
           SELECT 1
           FROM camera c
           WHERE c.id = $1 AND c.site_id = $2 AND c.status = 'ACTIVE' AND c.type <> 'GATE'
         )
         AND NOT EXISTS (
           SELECT 1
           FROM camera_worker_generation g
           WHERE g.camera_id = $1
             AND g.site_id = $2
             AND (g.is_current = true OR g.superseded_at IS NULL)
         )`,
      [
        cameraId,
        siteId,
        nowDate,
        options.assigned?.leaseId ?? null,
        options.assigned?.afterSequence ?? 0,
        skip?.leaseId ?? null,
        skip?.sequence ?? 0,
        skipCached,
      ],
    )) as Pick<
      UplinkRow,
      'lease_id' | 'sequence' | 'width' | 'height' | 'captured_at' | 'jpeg_bytes' | 'byte_length'
    >[];

    if (this.destroyed) return { status: 'UNAVAILABLE' };
    const row = rows[0];
    if (!row || !row.captured_at) {
      if (!options.assigned && this.pixels.get(cacheKey) === cached) this.pixels.delete(cacheKey);
      return { status: 'UNAVAILABLE' };
    }
    const capturedAtIso = toIso(row.captured_at);
    if (!capturedAtIso || !isFreshBrowserUplinkTimestamp(capturedAtIso, this.clock())) {
      if (!options.assigned && this.pixels.get(cacheKey) === cached) this.pixels.delete(cacheKey);
      return { status: 'UNAVAILABLE' };
    }
    const sequence = Number(row.sequence);
    if (!Number.isSafeInteger(sequence) || sequence < 0) {
      return { status: 'UNAVAILABLE' };
    }
    if (
      options.skipBytesIfMatch &&
      row.lease_id.toLowerCase() === options.skipBytesIfMatch.leaseId.toLowerCase() &&
      sequence <= options.skipBytesIfMatch.sequence
    ) {
      if (cached && cached.leaseId.toLowerCase() !== row.lease_id.toLowerCase()) {
        if (this.pixels.get(cacheKey) === cached) this.pixels.delete(cacheKey);
      }
      return { status: 'UNCHANGED' };
    }
    const matches =
      cached &&
      cached.leaseId.toLowerCase() === row.lease_id.toLowerCase() &&
      cached.sequence === sequence &&
      cached.capturedAt === capturedAtIso &&
      cached.width === row.width &&
      cached.height === row.height &&
      cached.jpegBytes.length === row.byte_length;
    if (row.width === null || row.height === null || (!row.jpeg_bytes && !matches)) {
      if (this.pixels.get(cacheKey) === cached) this.pixels.delete(cacheKey);
      return { status: 'UNAVAILABLE' };
    }
    const jpegBytes = matches
      ? cached.jpegBytes
      : Buffer.isBuffer(row.jpeg_bytes)
        ? row.jpeg_bytes
        : Buffer.from(row.jpeg_bytes!);
    if (!isValidBoundedJpegWithDimensions(jpegBytes, row.width, row.height)) {
      return { status: 'UNAVAILABLE' };
    }
    if (!matches) {
      if (row.byte_length !== undefined && row.byte_length !== jpegBytes.length)
        return { status: 'UNAVAILABLE' };
      const current = this.pixels.get(cacheKey);
      // Late queries may return their own validated snapshot, but cannot displace newer pixels
      // or retain pixels across a committed start/stop lifecycle transition.
      if (
        typeof row.byte_length === 'number' &&
        cacheEpoch === this.cacheEpoch &&
        (!current ||
          (current.readOrder < readOrder &&
            (current.leaseId.toLowerCase() !== row.lease_id.toLowerCase() ||
              current.sequence < sequence)))
      ) {
        this.pixels.delete(cacheKey);
        while (this.pixels.size >= 16) this.pixels.delete(this.pixels.keys().next().value!);
        this.pixels.set(cacheKey, {
          leaseId: row.lease_id,
          sequence,
          capturedAt: capturedAtIso,
          width: row.width,
          height: row.height,
          jpegBytes: Buffer.from(jpegBytes),
          storedAt: nowMs,
          readOrder,
        });
      }
    }
    return {
      status: 'FRAME',
      frame: {
        leaseId: row.lease_id,
        sequence,
        capturedAt: capturedAtIso,
        width: row.width,
        height: row.height,
        jpegBytes: Buffer.from(jpegBytes),
      },
    };
  }
}
