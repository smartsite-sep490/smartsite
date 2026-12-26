import { CameraLiveFeeds } from './camera-live-feeds.js';
import { CameraPhysicalRecoveryService } from './camera-physical-recovery.service.js';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import {
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  Optional,
  type OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import { parseCameraPreviewResponse, type CameraPreviewResponse } from '@smartsite/contracts';
import {
  MAX_CAMERA_MEDIA_FRAME_BYTES,
  parseCameraMediaFrame,
  parseOptInCameraMediaStreamPayload,
  parseOptInOverlayMetadataVersion,
  parseCameraOverlayV2Payload,
  type CameraMediaFrame,
  type CameraMediaStreamPacket,
  type CameraOverlayMetadataVersion,
  type CameraOverlayV2Frame,
  type OptInCameraMediaStreamOptions,
} from '@smartsite/contracts/camera-preview';
import type { BackendEnvironment } from '../../config/environment.js';
import { conflict, invalid, missing, uuid } from '../../common/configuration/commands.js';
import { PublicHttpException } from '../../common/http/public-http-exception.js';
import { CameraStatus } from '../../database/entities/enums.js';
import { AuthService } from '../auth/auth.service.js';
import {
  type ActiveCameraUpstreamSource,
  isPhysicalPreviewRenewal,
  hasMatchingWorkerGenerationHeader,
  isCameraUpstreamSourceCurrent,
  resolveCameraUpstreamSource,
} from './camera-assigned-preview-source.js';
import { assertCameraMonitoringSiteAccess } from './camera-monitoring-access.js';
import { CameraConfigurationService } from './camera-configuration.service.js';
import { CameraV2PairBuffer } from './camera-v2-pair-buffer.js';
import {
  CameraBrowserUplinkService,
  type FreshBrowserUplinkFrame,
} from './camera-browser-uplink.service.js';

export const CAMERA_PREVIEW_FETCH = Symbol('CAMERA_PREVIEW_FETCH');
export const CAMERA_PREVIEW_LOGGER = Symbol('CAMERA_PREVIEW_LOGGER');
export type CameraPreviewLogger = Pick<Logger, 'warn'>;
type StreamPacket = CameraMediaStreamPacket | CameraOverlayV2Frame;
type StreamEmission = readonly StreamPacket[];

type CameraPreviewStreamRejectReason =
  | 'UPSTREAM_FETCH_ERROR'
  | 'UPSTREAM_RESPONSE_INVALID'
  | 'IDLE_TIMEOUT'
  | 'READ_ERROR'
  | 'TRAILING_PARTIAL_LINE'
  | 'PAYLOAD_OVERSIZE'
  | 'PARSE_ERROR'
  | 'CAMERA_EXTERNAL_ID_MISMATCH'
  | 'ASSIGNED_SESSION_MISMATCH'
  | 'RETIRED_SESSION'
  | 'RETIRED_SESSION_LIMIT'
  | 'SEQUENCE_REGRESSION'
  | 'METADATA_AHEAD_OF_MEDIA'
  | 'FRESHNESS_INVALID'
  | 'FRESHNESS_STALE'
  | 'FRESHNESS_FUTURE';

const unavailable = (): never => {
  throw new PublicHttpException(HttpStatus.SERVICE_UNAVAILABLE, {
    code: 'SERVICE_UNAVAILABLE',
    message: 'Camera preview is unavailable',
  });
};

function parseStreamOptions(
  options?: OptInCameraMediaStreamOptions,
): CameraOverlayMetadataVersion | null {
  if (options === undefined) return null;
  if (
    options === null ||
    typeof options !== 'object' ||
    Array.isArray(options) ||
    Object.keys(options).some((key) => key !== 'overlayVersion')
  ) {
    invalid('Unsupported camera stream query configuration');
  }
  if (options.overlayVersion === undefined || options.overlayVersion === null) {
    return null;
  }
  if (typeof options.overlayVersion !== 'number') {
    invalid('Unsupported camera stream query configuration');
  }
  try {
    return parseOptInOverlayMetadataVersion(options.overlayVersion);
  } catch {
    invalid('Unsupported camera stream query configuration');
  }
}

function toBrowserMediaFrame(externalId: string, frame: FreshBrowserUplinkFrame): CameraMediaFrame {
  return parseCameraMediaFrame({
    type: 'media-frame',
    mediaVersion: 1,
    cameraExternalId: externalId,
    sessionId: frame.leaseId,
    sequenceNumber: String(frame.sequence),
    capturedAt: frame.capturedAt,
    width: frame.width,
    height: frame.height,
    imageDataUrl: `data:image/jpeg;base64,${frame.jpegBytes.toString('base64')}`,
  });
}

function abortablePreviewWait<T>(operation: () => Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const finish = (success: boolean, value: unknown) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', abort);
      if (success) resolve(value as T);
      else reject(value);
    };
    const abort = () => finish(false, new Error('Preview request cancelled'));
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) {
      abort();
      return;
    }
    // A shared pending abort Promise retains every raced video chunk until disconnect.
    try {
      void operation().then(
        (value) => finish(true, value),
        (error) => finish(false, error),
      );
    } catch (error) {
      finish(false, error);
    }
  });
}

class UnsupportedPreviewQuery extends Error {}

async function boundedJson(
  response: Response,
  signal: AbortSignal,
  queryError = false,
): Promise<unknown> {
  const rejectBody = (): never => {
    void response.body?.cancel().catch(() => {});
    return unavailable();
  };
  if (
    (queryError ? response.status !== 400 : !response.ok) ||
    response.headers.get('content-type')?.split(';', 1)[0]?.trim() !== 'application/json' ||
    !response.body
  )
    rejectBody();
  const length = response.headers.get('content-length');
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > 2_000_000)) rejectBody();
  const body = response.body;
  if (!body) return unavailable();
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    if (signal.aborted) throw new Error('Preview request cancelled');
    while (true) {
      const result = await abortablePreviewWait(() => reader.read(), signal);
      if (result.done) break;
      bytes += result.value.byteLength;
      if (bytes > 2_000_000) unavailable();
      chunks.push(result.value);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } finally {
    void reader.cancel().catch(() => {});
  }
}

@Injectable()
export class CameraPreviewService implements OnModuleDestroy {
  private readonly feeds = new CameraLiveFeeds();
  private readonly activeMediaControllers = new Set<AbortController>();
  private shuttingDown = false;
  constructor(
    private readonly config: ConfigService<BackendEnvironment, true>,
    private readonly auth: AuthService,
    private readonly cameras: CameraConfigurationService,
    @Optional()
    @Inject(CAMERA_PREVIEW_FETCH)
    private readonly fetcher: typeof fetch = globalThis.fetch,
    @Optional()
    private readonly browserUplink?: CameraBrowserUplinkService,
    @Optional()
    private readonly database?: DataSource,
    @Optional()
    @Inject(CAMERA_PREVIEW_LOGGER)
    private readonly logger: CameraPreviewLogger = new Logger(CameraPreviewService.name),
    @Optional() private readonly physicalRecovery?: CameraPhysicalRecoveryService,
  ) {}

  onModuleDestroy(): void {
    this.shuttingDown = true;
    for (const controller of this.activeMediaControllers) controller.abort();
  }

  private async authorize(token: string, siteId: string) {
    if (this.shuttingDown) unavailable();
    const { user } = await this.auth.authenticate(token);
    if (this.shuttingDown) unavailable();
    assertCameraMonitoringSiteAccess(user, siteId);
  }

  private async camera(siteId: string, cameraId: string) {
    const camera = await this.cameras.get(siteId, cameraId);
    if (camera.siteId.toLowerCase() !== siteId || camera.id.toLowerCase() !== cameraId) missing();
    if (camera.type === 'GATE') unavailable();
    if (camera.status !== CameraStatus.ACTIVE) unavailable();
    return camera;
  }

  video(
    token: string,
    requestedSite: string,
    requestedCamera: string,
    signal?: AbortSignal,
  ): AsyncGenerator<CameraMediaFrame>;
  video(
    token: string,
    requestedSite: string,
    requestedCamera: string,
    signal: AbortSignal | undefined,
    options: OptInCameraMediaStreamOptions | undefined,
  ): AsyncGenerator<CameraMediaStreamPacket>;
  async *video(
    token: string,
    requestedSite: string,
    requestedCamera: string,
    signal?: AbortSignal,
    options?: OptInCameraMediaStreamOptions,
  ): AsyncGenerator<CameraMediaStreamPacket> {
    const overlayVersion = parseStreamOptions(options);
    for await (const emission of this.videoEmissions(
      token,
      requestedSite,
      requestedCamera,
      signal,
      overlayVersion,
    )) {
      for (const packet of emission) {
        if (packet.type === 'media-frame') yield packet;
        else if (packet.overlayVersion === 1) yield packet;
        else unavailable();
      }
    }
  }

  async *videoV2Emissions(
    token: string,
    siteId: string,
    cameraId: string,
    signal?: AbortSignal,
    options?: { allowRawOnUnsupportedQuery: true },
  ): AsyncGenerator<StreamEmission> {
    // Negotiation and reconnects share one viewer lifetime.
    const deadline = Date.now() + 600_000;
    try {
      yield* this.videoEmissions(
        token,
        siteId,
        cameraId,
        signal,
        2,
        options?.allowRawOnUnsupportedQuery,
        deadline,
      );
    } catch (error) {
      if (!(error instanceof UnsupportedPreviewQuery) || signal?.aborted || this.shuttingDown)
        throw error;
      // The previous viewer slot has been released. Recheck authorization, camera,
      // generation and session from scratch. No v1 overlays on a v2 socket.
      yield* this.videoEmissions(token, siteId, cameraId, signal, null, false, deadline);
    }
  }

  private async *videoEmissions(
    token: string,
    requestedSite: string,
    requestedCamera: string,
    signal: AbortSignal | undefined,
    overlayVersion: CameraOverlayMetadataVersion | 2 | null,
    allowRawOnUnsupportedQuery = false,
    deadline = Date.now() + 600_000,
  ): AsyncGenerator<StreamEmission> {
    const siteId = uuid(requestedSite).toLowerCase();
    const cameraId = uuid(requestedCamera).toLowerCase();
    await this.authorize(token, siteId);
    const camera = await this.camera(siteId, cameraId);
    if (this.physicalRecovery) {
      await this.physicalRecovery.progress(siteId, cameraId);
      // Revalidate the reader after a potentially long generation transition.
      await this.authorize(token, siteId);
    }
    const resolved = await resolveCameraUpstreamSource(
      this.config,
      this.database,
      siteId,
      cameraId,
      camera.externalId,
    );
    if (resolved.kind === 'NONE') {
      if (this.browserUplink?.isEnabled()) {
        for await (const frame of this.videoFromBrowserUplink(
          token,
          siteId,
          cameraId,
          camera.externalId,
          deadline,
          signal,
        ))
          yield [frame];
        return;
      }
      unavailable();
      return;
    }
    if (resolved.kind === 'ASSIGNED_UNAVAILABLE') {
      unavailable();
      return;
    }
    if (this.shuttingDown) unavailable();
    const releaseViewer = this.feeds.reserveViewer(cameraId);
    let release: (() => void) | undefined;
    try {
      release =
        resolved.kind === 'ASSIGNED' && overlayVersion === 2
          ? undefined
          : this.feeds.reserve(cameraId);
      // A worker lease owns one upstream HTTP response, not the viewer socket.
      // Rebuild decoder/sequence state on rotation without extending viewer lifetime.
      let source: ActiveCameraUpstreamSource = resolved;
      while (!signal?.aborted && !this.shuttingDown && Date.now() < deadline) {
        const stale = yield* this.readGeneration(
          token,
          siteId,
          cameraId,
          camera,
          source,
          signal,
          overlayVersion,
          allowRawOnUnsupportedQuery,
          deadline,
          source !== resolved,
        );
        if (
          source.kind !== 'ASSIGNED' ||
          signal?.aborted ||
          this.shuttingDown ||
          Date.now() >= deadline
        )
          return;
        await this.authorize(token, siteId);
        const current = await this.camera(siteId, cameraId);
        if (current.externalId !== camera.externalId) unavailable();
        const lookup = () =>
          resolveCameraUpstreamSource(
            this.config,
            this.database,
            siteId,
            cameraId,
            camera.externalId,
          );
        let next = await lookup();
        // PREPARE closes the old response before ISSUE commits in PostgreSQL.
        // Wait only on clean EOF while the very same owner is still current.
        for (const ms of [50, 100, 200, 400]) {
          if (
            stale ||
            next.kind !== 'ASSIGNED' ||
            next.assignment.generationId !== source.assignment.generationId
          )
            break;
          if (this.shuttingDown || Date.now() + ms >= deadline) return;
          try {
            await delay(ms, undefined, { signal });
          } catch (error) {
            if (signal?.aborted) return;
            throw error;
          }
          next = await lookup();
        }
        if (
          next.kind !== 'ASSIGNED' ||
          !(await isPhysicalPreviewRenewal(
            this.database,
            siteId,
            cameraId,
            source.assignment,
            next.assignment,
          ))
        ) {
          if (stale) unavailable();
          return;
        }
        await this.authorize(token, siteId);
        source = next;
      }
    } finally {
      releaseViewer();
      release?.();
    }
  }

  private async *readGeneration(
    token: string,
    siteId: string,
    cameraId: string,
    camera: { externalId: string },
    resolved: ActiveCameraUpstreamSource,
    signal: AbortSignal | undefined,
    overlayVersion: CameraOverlayMetadataVersion | 2 | null,
    allowRawOnUnsupportedQuery: boolean,
    deadlineAt: number,
    renewing: boolean,
  ): AsyncGenerator<StreamEmission, 'superseded' | undefined> {
    if (this.shuttingDown) unavailable();
    const assigned = resolved.kind === 'ASSIGNED' ? resolved.assignment : null;
    const origin = resolved.kind === 'STATIC' ? resolved.origin : resolved.assignment.origin;
    const serviceToken = this.config.get('SMARTSITE_AI_SERVICE_TOKEN', { infer: true });
    if (!serviceToken) unavailable();
    const controller = new AbortController();
    this.activeMediaControllers.add(controller);
    const abort = () => controller.abort();
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    let idleTimedOut = false;
    const abortOnIdle = () => {
      idleTimedOut = true;
      abort();
    };
    const rejectStream = (
      reason: CameraPreviewStreamRejectReason,
      extra?: {
        packetType?: CameraMediaStreamPacket['type'];
        ageMs?: number;
        upstreamStatus?: number;
      },
    ): never => {
      this.logger.warn({
        event: 'camera_preview_stream_rejected',
        reason,
        siteId,
        cameraId,
        ...(extra?.packetType ? { packetType: extra.packetType } : {}),
        ...(extra?.ageMs !== undefined ? { ageMs: extra.ageMs } : {}),
        ...(extra?.upstreamStatus !== undefined ? { upstreamStatus: extra.upstreamStatus } : {}),
      });
      return unavailable();
    };
    // Viewer lifetime expiry is a normal EOF, not a transport failure.
    let viewerExpired = false;
    const deadline = setTimeout(() => {
      viewerExpired = true;
      abort();
    }, deadlineAt - Date.now());
    let idle = setTimeout(abortOnIdle, 2000);
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    let pump: Promise<void> | undefined;
    try {
      const url = new URL('/v1/realtime/video-stream', origin);
      url.searchParams.set('cameraExternalId', camera.externalId);
      if (overlayVersion !== null) {
        url.searchParams.set('metadataVersion', String(overlayVersion));
      }
      let lateJoin = false;
      let firstRaw: bigint | undefined;
      const openStream = async () => {
        try {
          const open = (upstream: AbortSignal) =>
            this.fetcher(url.href, {
              headers: {
                Authorization: `Bearer ${serviceToken}`,
                Accept: 'application/x-ndjson',
                ...(assigned ? { 'X-SmartSite-Camera-Id': cameraId } : {}),
              },
              redirect: 'error',
              cache: 'no-store',
              signal: upstream,
            });
          if (assigned && overlayVersion === 2) {
            const key = JSON.stringify([
              siteId,
              cameraId,
              camera.externalId,
              assigned.hostId,
              origin,
              assigned.generationId,
              assigned.streamSessionId,
            ]);
            return await abortablePreviewWait(
              () =>
                this.feeds.subscribe(cameraId, key, controller.signal, open, (late) => {
                  lateJoin = late;
                }),
              controller.signal,
            );
          }
          return await open(controller.signal);
        } catch (error) {
          if (error instanceof PublicHttpException) throw error;
          if (idleTimedOut) return rejectStream('IDLE_TIMEOUT');
          if (signal?.aborted || this.shuttingDown) return unavailable();
          return rejectStream('UPSTREAM_FETCH_ERROR');
        }
      };
      let response = await openStream();
      // A confirmed lease successor may be committed before its media endpoint
      // is ready. Keep both the original viewer deadline and the open idle timer.
      if (renewing && assigned) {
        for (const ms of [50, 100, 200, 400]) {
          if (response.status !== 503) break;
          void response.body?.cancel().catch(() => {});
          if (Date.now() + ms >= deadlineAt || this.shuttingDown || signal?.aborted) return;
          try {
            await delay(ms, undefined, { signal: controller.signal });
          } catch (error) {
            if (idleTimedOut) return rejectStream('IDLE_TIMEOUT');
            if (controller.signal.aborted) return;
            throw error;
          }
          await this.authorize(token, siteId);
          const current = await this.camera(siteId, cameraId);
          if (current.externalId !== camera.externalId) unavailable();
          // A second lease may supersede this warming endpoint. Only the
          // outer loop may validate the successor and resume the viewer.
          if (
            !(await isCameraUpstreamSourceCurrent(
              this.config,
              this.database,
              siteId,
              cameraId,
              camera.externalId,
              resolved,
            ))
          )
            return 'superseded';
          if (idleTimedOut) return rejectStream('IDLE_TIMEOUT');
          if (controller.signal.aborted || this.shuttingDown || Date.now() >= deadlineAt) return;
          response = await openStream();
        }
      }
      if (allowRawOnUnsupportedQuery && overlayVersion === 2 && response.status === 400) {
        // Keep the idle deadline active while reading the error body.
        const body = await boundedJson(response, controller.signal, true);
        if (
          body &&
          typeof body === 'object' &&
          'detail' in body &&
          body.detail &&
          typeof body.detail === 'object' &&
          'code' in body.detail &&
          body.detail.code === 'INVALID_PREVIEW_QUERY'
        ) {
          throw new UnsupportedPreviewQuery();
        }
        unavailable();
      }
      clearTimeout(idle);
      if (
        !response.ok ||
        !response.body ||
        response.headers.get('content-type')?.split(';', 1)[0]?.trim() !== 'application/x-ndjson' ||
        (assigned !== null && !hasMatchingWorkerGenerationHeader(response, assigned.generationId))
      ) {
        void response.body?.cancel().catch(() => {});
        if (overlayVersion === 2 && response.status === 400)
          invalid('Unsupported camera stream query configuration');
        rejectStream('UPSTREAM_RESPONSE_INVALID', { upstreamStatus: response.status });
      }
      reader = response.body!.getReader();
      let pending: Buffer<ArrayBufferLike> = Buffer.alloc(0);
      let mediaSession = '';
      let mediaSequence = -1n;
      let metadataSession = '';
      let metadataSequence = -1n;
      const v2 = overlayVersion === 2 ? new CameraV2PairBuffer(camera.externalId) : undefined;
      const retiredSessions = new Set<string>();
      // Drain independently of database/HTTP waits: live video must not queue old images.
      let latestMedia: CameraMediaStreamPacket | undefined;
      let latestMetadata: CameraMediaStreamPacket | undefined;
      let finished = false;
      let failed = false;
      let wake: (() => void) | undefined;
      const notify = () => {
        wake?.();
        wake = undefined;
      };
      pump = (async () => {
        try {
          while (!controller.signal.aborted) {
            idle = setTimeout(abortOnIdle, 2000);
            let chunk: ReadableStreamReadResult<Uint8Array>;
            try {
              chunk = await abortablePreviewWait(() => reader!.read(), controller.signal);
            } catch {
              if (idleTimedOut) return rejectStream('IDLE_TIMEOUT');
              if (signal?.aborted || this.shuttingDown) return unavailable();
              // Generator cleanup cancels pending reads when the viewer leaves.
              if (controller.signal.aborted) return;
              return rejectStream('READ_ERROR');
            } finally {
              clearTimeout(idle);
            }
            if (chunk.done) {
              if (pending.length !== 0) rejectStream('TRAILING_PARTIAL_LINE');
              return;
            }
            if (
              chunk.value.byteLength > 1_048_576 ||
              pending.length + chunk.value.byteLength > 1_048_576
            )
              rejectStream('PAYLOAD_OVERSIZE');
            pending = Buffer.concat([pending, chunk.value]);
            let end = pending.indexOf(10);
            while (end !== -1) {
              if (end === 0 || end > MAX_CAMERA_MEDIA_FRAME_BYTES) rejectStream('PAYLOAD_OVERSIZE');
              let packet: StreamPacket;
              try {
                const line = pending.subarray(0, end);
                if (overlayVersion === 2) {
                  const shape: unknown = JSON.parse(line.toString('utf8'));
                  packet =
                    shape !== null &&
                    typeof shape === 'object' &&
                    'type' in shape &&
                    shape.type === 'media-frame'
                      ? parseOptInCameraMediaStreamPayload(line)
                      : parseCameraOverlayV2Payload(line);
                } else {
                  packet = parseOptInCameraMediaStreamPayload(line, { overlayVersion });
                }
              } catch {
                return rejectStream('PARSE_ERROR');
              }
              pending = pending.subarray(end + 1);
              if (packet.cameraExternalId !== camera.externalId)
                rejectStream('CAMERA_EXTERNAL_ID_MISMATCH', { packetType: packet.type });
              const sessionKey = packet.sessionId.toLowerCase();
              if (assigned !== null && sessionKey !== assigned.streamSessionId)
                rejectStream('ASSIGNED_SESSION_MISMATCH', { packetType: packet.type });
              if (v2) {
                // AI results for pixels sent before this viewer joined must never
                // be painted on a newer frame or invalidate a healthy stream.
                if (lateJoin) {
                  if (packet.type === 'media-frame') firstRaw ??= BigInt(packet.sequenceNumber);
                  else if (firstRaw === undefined || BigInt(packet.sequenceNumber) < firstRaw) {
                    end = pending.indexOf(10);
                    continue;
                  }
                }
                try {
                  v2.offer(packet as CameraMediaFrame | CameraOverlayV2Frame, Date.now());
                } catch {
                  rejectStream('PARSE_ERROR', { packetType: packet.type });
                }
                if (packet.type === 'media-frame') mediaSession = sessionKey;
                notify();
                end = pending.indexOf(10);
                continue;
              }
              const sequence = BigInt(packet.sequenceNumber);
              if (packet.type === 'media-frame') {
                if (retiredSessions.has(sessionKey))
                  rejectStream('RETIRED_SESSION', { packetType: packet.type });
                if (sessionKey === mediaSession) {
                  if (sequence <= mediaSequence)
                    rejectStream('SEQUENCE_REGRESSION', { packetType: packet.type });
                  mediaSequence = sequence;
                } else {
                  if (mediaSession !== '') {
                    if (retiredSessions.size >= 1024)
                      rejectStream('RETIRED_SESSION_LIMIT', { packetType: packet.type });
                    retiredSessions.add(mediaSession);
                  }
                  mediaSession = sessionKey;
                  mediaSequence = sequence;
                  metadataSession = '';
                  metadataSequence = -1n;
                  latestMetadata = undefined;
                }
              } else {
                // Forwarded metadata must stay bound to the active same-camera raw media session
                // and must never outrun the latest raw media sequence for that session.
                if (
                  mediaSession === '' ||
                  sessionKey !== mediaSession ||
                  retiredSessions.has(sessionKey) ||
                  sequence > mediaSequence
                ) {
                  rejectStream('METADATA_AHEAD_OF_MEDIA', { packetType: packet.type });
                }
                if (sessionKey === metadataSession && sequence <= metadataSequence)
                  rejectStream('SEQUENCE_REGRESSION', { packetType: packet.type });
                metadataSession = sessionKey;
                metadataSequence = sequence;
              }
              const age = Date.now() - Date.parse(packet.capturedAt);
              if (!Number.isFinite(age)) {
                rejectStream('FRESHNESS_INVALID', { packetType: packet.type });
              }
              if (age >= 2000) {
                rejectStream('FRESHNESS_STALE', {
                  packetType: packet.type,
                  ageMs: Math.round(age),
                });
              }
              if (age < -1000) {
                rejectStream('FRESHNESS_FUTURE', {
                  packetType: packet.type,
                  ageMs: Math.round(age),
                });
              }
              if (packet.type === 'media-frame') latestMedia = packet;
              else if (packet.overlayVersion === 1) latestMetadata = packet;
              notify();
              end = pending.indexOf(10);
            }
            if (pending.length > MAX_CAMERA_MEDIA_FRAME_BYTES) rejectStream('PAYLOAD_OVERSIZE');
            pending = pending.length === 0 ? Buffer.alloc(0) : Buffer.from(pending);
          }
        } catch {
          failed = true;
          void reader?.cancel().catch(() => {});
        } finally {
          finished = true;
          notify();
        }
      })();
      let deliveredSession = '';
      let deliveredSequence = -1n;
      let matchingMetadata: CameraMediaStreamPacket | undefined;
      let consecutiveMedia = 0;
      while (!controller.signal.aborted) {
        if (failed) unavailable();
        let packet: CameraMediaStreamPacket | undefined;
        let pairedMetadata: CameraMediaStreamPacket | undefined;
        if (v2) {
          // Wait until v2 has deliverable data without consuming buffered JPEGs before auth settles.
          if (!v2.hasReadyEmission(Date.now())) {
            if (finished) return;
            try {
              await abortablePreviewWait(
                () =>
                  new Promise<void>((resolve) => {
                    wake = resolve;
                  }),
                controller.signal,
              );
            } catch {
              if (viewerExpired) return;
              return unavailable();
            }
            continue;
          }
        } else {
          if (
            latestMedia &&
            latestMetadata &&
            Date.now() - Date.parse(latestMetadata.capturedAt) >= 2000
          )
            latestMetadata = undefined;
          // A retained overlay is expendable when newer pixels exist; an expired or
          // retired snapshot must not terminate a fresh replacement stream.
          if (
            matchingMetadata &&
            (matchingMetadata.sessionId.toLowerCase() !== mediaSession ||
              (latestMedia && Date.now() - Date.parse(matchingMetadata.capturedAt) >= 2000))
          )
            matchingMetadata = undefined;
          const readyMetadata =
            latestMetadata?.sessionId.toLowerCase() === deliveredSession &&
            BigInt(latestMetadata.sequenceNumber) <= deliveredSequence
              ? latestMetadata
              : matchingMetadata;
          packet =
            readyMetadata && (consecutiveMedia >= 2 || !latestMedia) ? readyMetadata : latestMedia;
          if (!packet) {
            if (finished) return;
            try {
              await abortablePreviewWait(
                () =>
                  new Promise<void>((resolve) => {
                    wake = resolve;
                  }),
                controller.signal,
              );
            } catch {
              if (viewerExpired) return;
              return unavailable();
            }
            continue;
          }
          if (packet.type === 'media-frame') latestMedia = undefined;
          else {
            if (packet === latestMetadata) latestMetadata = undefined;
            matchingMetadata = undefined;
          }
          // Retain one matching overlay for the selected raw frame: newer input may
          // arrive during authorization, but must not starve analysis on a slow link.
          pairedMetadata =
            packet.type === 'media-frame' &&
            latestMetadata?.sessionId.toLowerCase() === packet.sessionId.toLowerCase() &&
            BigInt(latestMetadata.sequenceNumber) <= BigInt(packet.sequenceNumber)
              ? latestMetadata
              : undefined;
          // Metadata is eligible only after matching raw pixels were actually delivered.
          if (
            packet.type !== 'media-frame' &&
            (packet.sessionId.toLowerCase() !== deliveredSession ||
              BigInt(packet.sequenceNumber) > deliveredSequence)
          )
            continue;
        }
        const [initialAuth, currentCamera, sourceCurrent] = await Promise.allSettled([
          this.authorize(token, siteId),
          this.camera(siteId, cameraId),
          isCameraUpstreamSourceCurrent(
            this.config,
            this.database,
            siteId,
            cameraId,
            camera.externalId,
            resolved,
          ),
        ]);
        if (initialAuth.status === 'rejected') {
          throw initialAuth.reason instanceof Error ? initialAuth.reason : unavailable();
        }
        // Preserve revocation-during-I/O safety after concurrent camera and source lookups settle.
        await this.authorize(token, siteId);
        if (currentCamera.status === 'rejected') {
          throw currentCamera.reason instanceof Error ? currentCamera.reason : unavailable();
        }
        if (viewerExpired) return;
        if (currentCamera.value.externalId !== camera.externalId || controller.signal.aborted)
          unavailable();
        if (failed) unavailable();
        // A buffered packet may outlive its generation. Never forward it.
        if (sourceCurrent.status === 'rejected') return unavailable();
        if (!sourceCurrent.value) {
          if (assigned) return 'superseded';
          unavailable();
        }
        if (v2) {
          // Select v2 emission only after auth and source checks settle so late tracked metadata
          // that arrived during authorization still pairs with its retained exact JPEG.
          const emitNow = Date.now();
          const v2Emission = v2.take(emitNow);
          if (!v2Emission) return unavailable();
          const v2Packet = v2Emission[0];
          const v2Age = emitNow - Date.parse(v2Packet.capturedAt);
          if (!Number.isFinite(v2Age) || v2Age < -1000) unavailable();
          if (v2Packet.sessionId.toLowerCase() !== mediaSession) continue;
          if (v2Age >= 2000) {
            if (v2.hasFreshFrame(Date.now())) continue;
            unavailable();
          }
          yield v2Emission;
          continue;
        }
        if (!packet) continue;
        const age = Date.now() - Date.parse(packet.capturedAt);
        if (!Number.isFinite(age) || age < -1000) unavailable();
        if (packet.sessionId.toLowerCase() !== mediaSession) continue;
        if (age >= 2000) unavailable();
        if (packet.type === 'media-frame') {
          deliveredSession = packet.sessionId.toLowerCase();
          deliveredSequence = BigInt(packet.sequenceNumber);
          matchingMetadata = pairedMetadata;
          consecutiveMedia = Math.min(2, consecutiveMedia + 1);
        } else {
          consecutiveMedia = 0;
        }
        yield [packet];
      }
    } finally {
      clearTimeout(idle);
      clearTimeout(deadline);
      controller.abort();
      this.activeMediaControllers.delete(controller);
      signal?.removeEventListener('abort', abort);
      void reader?.cancel().catch(() => {});
      await pump;
    }
  }

  private async *videoFromBrowserUplink(
    token: string,
    siteId: string,
    cameraId: string,
    externalId: string,
    deadlineAt: number,
    signal?: AbortSignal,
  ): AsyncGenerator<CameraMediaFrame> {
    const uplink = this.browserUplink;
    if (!uplink || this.shuttingDown) return unavailable();
    const release = this.feeds.reserve(cameraId);
    const controller = new AbortController();
    this.activeMediaControllers.add(controller);
    const abort = () => controller.abort();
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    if (Date.now() >= deadlineAt) abort();
    const deadline = setTimeout(abort, Math.max(0, deadlineAt - Date.now()));
    const stopped = () => controller.signal.aborted || this.shuttingDown || !uplink.isEnabled();
    try {
      if (stopped()) return;
      let first = await uplink.readFreshFrame(siteId, cameraId);
      if (!first && !stopped()) {
        // A publishing lease can be active just before the first upload arrives.
        const capture = await uplink.status(token, siteId, cameraId);
        if (capture.supported && capture.state === 'ACTIVE') {
          for (let attempt = 0; attempt < 4 && !first && !stopped(); attempt++) {
            try {
              await delay(200, undefined, { signal: controller.signal });
            } catch (error) {
              if (controller.signal.aborted) return;
              throw error;
            }
            if (stopped()) return;
            await this.authorize(token, siteId);
            if (stopped()) return;
            first = await uplink.readFreshFrame(siteId, cameraId);
          }
        }
      }
      if (stopped()) return;
      if (!first) return unavailable();
      await this.authorize(token, siteId);
      const initialCamera = await this.camera(siteId, cameraId);
      await this.authorize(token, siteId);
      if (
        initialCamera.externalId !== externalId ||
        (
          await resolveCameraUpstreamSource(
            this.config,
            this.database,
            siteId,
            cameraId,
            initialCamera.externalId,
          )
        ).kind !== 'NONE' ||
        controller.signal.aborted
      )
        return unavailable();

      let lastSession = first.leaseId;
      let lastSequence = first.sequence;
      yield toBrowserMediaFrame(externalId, first);

      while (!controller.signal.aborted) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(() => {
            controller.signal.removeEventListener('abort', onAbort);
            resolve();
          }, 150);
          const onAbort = () => {
            clearTimeout(timer);
            resolve();
          };
          controller.signal.addEventListener('abort', onAbort, { once: true });
        });
        if (stopped()) {
          return;
        }
        await this.authorize(token, siteId);
        const current = await this.camera(siteId, cameraId);
        await this.authorize(token, siteId);
        if (
          current.externalId !== externalId ||
          (
            await resolveCameraUpstreamSource(
              this.config,
              this.database,
              siteId,
              cameraId,
              current.externalId,
            )
          ).kind !== 'NONE' ||
          controller.signal.aborted
        )
          return;

        const poll = await uplink.pollFreshFrame(siteId, cameraId, {
          leaseId: lastSession,
          sequence: lastSequence,
        });
        if (controller.signal.aborted || poll.status === 'UNAVAILABLE') return;
        if (poll.status === 'UNCHANGED') continue;
        const next = poll.frame;
        if (
          next.leaseId.toLowerCase() === lastSession.toLowerCase() &&
          next.sequence <= lastSequence
        )
          continue;

        lastSession = next.leaseId;
        lastSequence = next.sequence;
        yield toBrowserMediaFrame(externalId, next);
      }
    } finally {
      clearTimeout(deadline);
      controller.abort();
      this.activeMediaControllers.delete(controller);
      signal?.removeEventListener('abort', abort);
      release();
    }
  }

  async recordedVideo(
    token: string,
    requestedSite: string,
    requestedCamera: string,
    signal?: AbortSignal,
  ): Promise<{ bytes: Buffer; externalId: string; sha256: string }> {
    const siteId = uuid(requestedSite).toLowerCase(),
      cameraId = uuid(requestedCamera).toLowerCase();
    await this.authorize(token, siteId);
    const camera = await this.camera(siteId, cameraId);
    const resolved = await resolveCameraUpstreamSource(
      this.config,
      this.database,
      siteId,
      cameraId,
      camera.externalId,
    );
    if (resolved.kind !== 'STATIC') return unavailable();
    const origin = resolved.origin;
    const url = new URL('/v1/realtime/recorded-video', origin);
    url.searchParams.set('cameraExternalId', camera.externalId);
    const budget = AbortSignal.any([AbortSignal.timeout(5000), ...(signal ? [signal] : [])]);
    let bytes: Buffer, sha256: string;
    try {
      const response = await this.fetcher(url.href, {
        headers: {
          Authorization: `Bearer ${this.config.get('SMARTSITE_AI_SERVICE_TOKEN', { infer: true })}`,
          Accept: 'video/mp4',
        },
        redirect: 'error',
        cache: 'no-store',
        signal: budget,
      });
      if (
        !response.ok ||
        response.headers.get('content-type')?.split(';', 1)[0]?.trim() !== 'video/mp4' ||
        response.headers.get('x-camera-external-id') !== camera.externalId ||
        !response.body
      ) {
        void response.body?.cancel().catch(() => {});
        unavailable();
      }
      const expectedSha = response.headers.get('x-source-sha256');
      if (!expectedSha || !/^[a-f0-9]{64}$/.test(expectedSha)) {
        void response.body!.cancel().catch(() => {});
        unavailable();
      }
      const reader = response.body!.getReader(),
        chunks: Uint8Array[] = [];
      let size = 0;
      let onAbort = () => {};
      const abort = new Promise<never>((_, reject) => {
        onAbort = () => reject(new Error('Recorded request cancelled'));
        budget.addEventListener('abort', onAbort, { once: true });
      });
      try {
        if (budget.aborted) unavailable();
        while (true) {
          const row = await Promise.race([reader.read(), abort]);
          if (row.done) break;
          size += row.value.byteLength;
          if (size > 2_000_000) unavailable();
          chunks.push(row.value);
        }
      } finally {
        budget.removeEventListener('abort', onAbort);
        void reader.cancel().catch(() => {});
      }
      bytes = Buffer.concat(chunks);
      if (bytes.length < 12 || bytes.subarray(4, 8).toString('ascii') !== 'ftyp' || budget.aborted)
        unavailable();
      sha256 = createHash('sha256').update(bytes).digest('hex');
      if (sha256 !== expectedSha) unavailable();
    } catch {
      return unavailable();
    }
    await this.authorize(token, siteId);
    const current = await this.camera(siteId, cameraId);
    await this.authorize(token, siteId);
    if (
      current.externalId !== camera.externalId ||
      !(await isCameraUpstreamSourceCurrent(
        this.config,
        this.database,
        siteId,
        cameraId,
        current.externalId,
        resolved,
      )) ||
      budget.aborted
    )
      unavailable();
    return { bytes, externalId: camera.externalId, sha256 };
  }

  async read(
    token: string,
    requestedSite: string,
    requestedCamera: string,
    signal?: AbortSignal,
  ): Promise<CameraPreviewResponse> {
    const siteId = uuid(requestedSite).toLowerCase();
    const cameraId = uuid(requestedCamera).toLowerCase();
    await this.authorize(token, siteId);
    const camera = await this.camera(siteId, cameraId);
    if (this.physicalRecovery) {
      await this.physicalRecovery.progress(siteId, cameraId);
      await this.authorize(token, siteId);
    }
    const resolved = await resolveCameraUpstreamSource(
      this.config,
      this.database,
      siteId,
      cameraId,
      camera.externalId,
    );
    if (resolved.kind === 'NONE') {
      if (this.browserUplink?.isEnabled()) {
        const fresh = await this.browserUplink.readFreshFrame(siteId, cameraId);
        if (!fresh || signal?.aborted) return unavailable();
        await this.authorize(token, siteId);
        const current = await this.camera(siteId, cameraId);
        await this.authorize(token, siteId);
        if (
          current.externalId !== camera.externalId ||
          (
            await resolveCameraUpstreamSource(
              this.config,
              this.database,
              siteId,
              cameraId,
              current.externalId,
            )
          ).kind !== 'NONE' ||
          signal?.aborted
        )
          return unavailable();
        return parseCameraPreviewResponse({
          siteId,
          cameraId,
          cameraExternalId: camera.externalId,
          sourceKind: 'LIVE',
          frame: {
            type: 'frame',
            previewVersion: 1,
            cameraExternalId: camera.externalId,
            sessionId: fresh.leaseId,
            sequenceNumber: String(fresh.sequence),
            capturedAt: fresh.capturedAt,
            width: fresh.width,
            height: fresh.height,
            imageDataUrl: `data:image/jpeg;base64,${fresh.jpegBytes.toString('base64')}`,
            detections: [],
            zoneDetections: [],
            zonePolygons: [],
          },
        });
      }
      return unavailable();
    }
    if (resolved.kind !== 'ASSIGNED' && resolved.kind !== 'STATIC') return unavailable();
    const assigned = resolved.kind === 'ASSIGNED' ? resolved.assignment : null;
    const origin = resolved.kind === 'STATIC' ? resolved.origin : resolved.assignment.origin;
    const serviceToken = this.config.get('SMARTSITE_AI_SERVICE_TOKEN', { infer: true });
    if (!serviceToken) unavailable();
    const url = new URL('/v1/realtime/preview/latest', origin);
    url.searchParams.set('cameraExternalId', camera.externalId);
    let result: CameraPreviewResponse;
    try {
      const budget = AbortSignal.any([AbortSignal.timeout(2000), ...(signal ? [signal] : [])]);
      const response = await this.fetcher(url.href, {
        headers: {
          Authorization: `Bearer ${serviceToken}`,
          Accept: 'application/json',
          ...(assigned ? { 'X-SmartSite-Camera-Id': cameraId } : {}),
        },
        redirect: 'error',
        cache: 'no-store',
        signal: budget,
      });
      if (
        assigned !== null &&
        !hasMatchingWorkerGenerationHeader(response, assigned.generationId)
      ) {
        void response.body?.cancel().catch(() => {});
        unavailable();
      }
      const payload = await boundedJson(response, budget);
      if (
        !payload ||
        typeof payload !== 'object' ||
        Array.isArray(payload) ||
        Object.keys(payload).some((key) => !['sourceKind', 'frame'].includes(key))
      )
        unavailable();
      result = parseCameraPreviewResponse({
        ...(payload as object),
        siteId,
        cameraId,
        cameraExternalId: camera.externalId,
      });
      if (
        assigned !== null &&
        (result.sourceKind !== 'LIVE' ||
          result.frame.sessionId.toLowerCase() !== assigned.streamSessionId)
      )
        unavailable();
      const age = Date.now() - Date.parse(result.frame.capturedAt);
      if (age > 5000 || age < -30_000) unavailable();
      if (budget.aborted) unavailable();
    } catch {
      return unavailable();
    }
    await this.authorize(token, siteId);
    const current = await this.camera(siteId, cameraId);
    await this.authorize(token, siteId);
    if (
      current.externalId !== camera.externalId ||
      !(await isCameraUpstreamSourceCurrent(
        this.config,
        this.database,
        siteId,
        cameraId,
        current.externalId,
        resolved,
      )) ||
      signal?.aborted
    )
      unavailable();
    const finalAge = Date.now() - Date.parse(result.frame.capturedAt);
    if (finalAge > 5000 || finalAge < -30_000) unavailable();
    return result;
  }

  async observationZones(
    token: string,
    requestedSite: string,
    requestedCamera: string,
    offset: number,
    limit: number,
  ) {
    const siteId = uuid(requestedSite).toLowerCase();
    const cameraId = uuid(requestedCamera).toLowerCase();
    await this.authorize(token, siteId);
    try {
      const result = await this.cameras.observationZones(siteId, cameraId, offset, limit);
      const current = await this.cameras.get(siteId, cameraId);
      if (current.configurationVersion !== result.configurationVersion)
        conflict('Camera configuration changed; refresh observation context');
      return result;
    } finally {
      // Revocation wins even when the projection/revision lookup itself failed.
      await this.authorize(token, siteId);
    }
  }

  async list(token: string, requestedSite: string, offset: number, limit: number) {
    const siteId = uuid(requestedSite).toLowerCase();
    await this.authorize(token, siteId);
    const page = await this.cameras.list(siteId, offset, limit, 'ZONE');
    await this.authorize(token, siteId);
    return {
      ...page,
      items: page.items.map((c) => ({
        id: c.id,
        siteId: c.siteId,
        externalId: c.externalId,
        code: c.code,
        name: c.name,
        status: c.status,
        configurationVersion: c.configurationVersion,
        createdAt: c.createdAt,
      })),
    };
  }
}
