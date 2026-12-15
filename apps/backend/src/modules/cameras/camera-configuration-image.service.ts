import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { HttpStatus, Inject, Injectable, Optional, type OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource, type EntityManager } from 'typeorm';
import {
  CONFIGURATION_REFERENCE_LIFETIME_MS,
  decodeConfigurationJpeg,
  parseCameraConfigurationSourceImage,
  type CameraConfigurationImageResponse,
} from '@smartsite/contracts/camera-configuration-image';
import type { BackendEnvironment } from '../../config/environment.js';
import { conflict, missing, uuid } from '../../common/configuration/commands.js';
import { PublicHttpException } from '../../common/http/public-http-exception.js';
import { CameraStatus } from '../../database/entities/enums.js';
import { UserRole } from '../../database/entities/user.entity.js';
import { AuthService } from '../auth/auth.service.js';
import {
  hasMatchingWorkerGenerationHeader,
  isCameraUpstreamSourceCurrent,
  resolveCameraUpstreamSource,
} from './camera-assigned-preview-source.js';
import { CameraConfigurationService } from './camera-configuration.service.js';
import { CameraBrowserUplinkService } from './camera-browser-uplink.service.js';
import { fetchConfigurationImageJson } from './camera-configuration-image.transport.js';

export const CAMERA_CONFIGURATION_IMAGE_FETCH = Symbol('CAMERA_CONFIGURATION_IMAGE_FETCH');
export const CAMERA_CONFIGURATION_IMAGE_CLOCK = Symbol('CAMERA_CONFIGURATION_IMAGE_CLOCK');
const unavailable = (): never => {
  throw new PublicHttpException(HttpStatus.SERVICE_UNAVAILABLE, {
    code: 'SERVICE_UNAVAILABLE',
    message: 'Camera configuration image is unavailable',
  });
};

/** Observes an already-owned source. Reading never starts capture or inference. */
@Injectable()
export class CameraConfigurationImageService implements OnModuleDestroy {
  private readonly reads = new Map<string, AbortController>();
  private shuttingDown = false;

  constructor(
    private readonly config: ConfigService<BackendEnvironment, true>,
    private readonly auth: AuthService,
    private readonly cameras: CameraConfigurationService,
    @Optional()
    @Inject(CAMERA_CONFIGURATION_IMAGE_FETCH)
    private readonly fetcher: typeof fetch = globalThis.fetch,
    @Optional()
    @Inject(CAMERA_CONFIGURATION_IMAGE_CLOCK)
    private readonly clock: () => number = Date.now,
    @Optional()
    private readonly browserUplink?: CameraBrowserUplinkService,
    @Optional()
    private readonly database?: DataSource,
  ) {}

  onModuleDestroy(): void {
    this.shuttingDown = true;
    for (const controller of this.reads.values()) controller.abort();
  }

  async authorize(token: string, siteId: string, manager?: EntityManager): Promise<string> {
    const { user } = await this.auth.authenticate(token, manager);
    if (user.mustChangePassword) {
      throw new PublicHttpException(HttpStatus.FORBIDDEN, {
        code: 'PASSWORD_CHANGE_REQUIRED',
        message: 'Password change required',
      });
    }
    if (
      !user.isActive ||
      !user.roleAssignments.some(
        ({ role, siteId: assignedSite }) =>
          (role === UserRole.SITE_MANAGER || role === UserRole.SAFETY_OFFICER) &&
          assignedSite !== null &&
          assignedSite.toLowerCase() === siteId,
      )
    ) {
      throw new PublicHttpException(HttpStatus.FORBIDDEN, {
        code: 'FORBIDDEN',
        message: 'Forbidden',
      });
    }
    if (this.shuttingDown) unavailable();
    return user.id;
  }

  private async camera(siteId: string, cameraId: string) {
    const camera = await this.cameras.get(siteId, cameraId);
    if (camera.siteId.toLowerCase() !== siteId || camera.id.toLowerCase() !== cameraId) missing();
    if (camera.type === 'GATE') unavailable();
    if (camera.status !== CameraStatus.ACTIVE) unavailable();
    return camera;
  }

  async read(
    token: string,
    requestedSite: string,
    requestedCamera: string,
    signal?: AbortSignal,
  ): Promise<CameraConfigurationImageResponse> {
    const siteId = uuid(requestedSite).toLowerCase();
    const cameraId = uuid(requestedCamera).toLowerCase();
    await this.authorize(token, siteId);
    const controller = new AbortController();
    const abort = () => controller.abort();
    let acquired = false;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    try {
      const camera = await this.camera(siteId, cameraId);
      await this.authorize(token, siteId);
      if (this.reads.has(cameraId) || this.reads.size >= 4) {
        throw new PublicHttpException(HttpStatus.TOO_MANY_REQUESTS, {
          code: 'RATE_LIMIT_EXCEEDED',
          message: 'Camera configuration image read limit reached',
        });
      }
      this.reads.set(cameraId, controller);
      acquired = true;
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) abort();
      if (controller.signal.aborted) return unavailable();
      // A browser capture owns its raw pixels independently of AI readiness. Initial
      // region configuration must not depend on a worker that needs that configuration.
      // readFreshFrame verifies the active scoped capture owner and excludes physical owners.
      let browserFrame = this.browserUplink?.isEnabled()
        ? await this.browserUplink.readFreshFrame(siteId, cameraId)
        : null;
      if (!browserFrame && this.browserUplink?.isEnabled()) {
        const capture = await this.browserUplink.status(token, siteId, cameraId);
        if (capture.supported && capture.state === 'ACTIVE') {
          // HTTP fallback uploads may straddle the strict freshness window.
          // Briefly await new pixels; never extend the age of the previous image.
          for (let attempt = 0; attempt < 4 && !browserFrame; attempt++) {
            await delay(200, undefined, { signal: controller.signal });
            await this.authorize(token, siteId);
            browserFrame = await this.browserUplink.readFreshFrame(siteId, cameraId);
          }
        }
      }
      const resolved = await resolveCameraUpstreamSource(
        this.config,
        this.database,
        siteId,
        cameraId,
        camera.externalId,
      );
      if (browserFrame) {
        if (controller.signal.aborted) return unavailable();
        await this.authorize(token, siteId);
        const current = await this.camera(siteId, cameraId);
        await this.authorize(token, siteId);
        const currentFrame = await this.browserUplink!.readFreshFrame(siteId, cameraId, {
          leaseId: browserFrame.leaseId,
          afterSequence: browserFrame.sequence - 1,
        });
        await this.authorize(token, siteId);
        if (controller.signal.aborted || current.externalId !== camera.externalId || !currentFrame)
          return unavailable();
        if (current.configurationVersion !== camera.configurationVersion) conflict();
        // Authorization may span another upload. Return the verified latest pixels
        // from this same capture rather than expiring the older initial snapshot.
        const fresh = currentFrame;
        const now = this.clock();
        const captured = Date.parse(fresh.capturedAt);
        if (!Number.isFinite(now) || now - captured >= 2000 || captured - now > 1000)
          return unavailable();
        return {
          schemaVersion: 1,
          purpose: 'REGION_CONFIGURATION',
          sourceKind: 'LIVE',
          siteId,
          cameraId,
          configurationVersion: camera.configurationVersion,
          referenceExpiresAt: new Date(
            Math.min(captured, now) + CONFIGURATION_REFERENCE_LIFETIME_MS,
          ).toISOString(),
          frame: {
            cameraExternalId: camera.externalId,
            sessionId: fresh.leaseId,
            sequenceNumber: String(fresh.sequence),
            capturedAt: fresh.capturedAt,
            width: fresh.width,
            height: fresh.height,
            imageDataUrl: `data:image/jpeg;base64,${fresh.jpegBytes.toString('base64')}`,
            imageSha256: createHash('sha256').update(fresh.jpegBytes).digest('hex'),
          },
        };
      }
      if (resolved.kind !== 'ASSIGNED' && resolved.kind !== 'STATIC') return unavailable();
      const assigned = resolved.kind === 'ASSIGNED' ? resolved.assignment : null;
      const origin = resolved.kind === 'STATIC' ? resolved.origin : resolved.assignment.origin;
      const serviceToken = this.config.get('SMARTSITE_AI_SERVICE_TOKEN', { infer: true });
      if (!serviceToken) unavailable();
      deadline = setTimeout(abort, 2000);
      const url = new URL('/v1/realtime/configuration-image', origin);
      url.searchParams.set('cameraExternalId', camera.externalId);
      const upstreamFetcher: typeof fetch = assigned
        ? async (input, init) => {
            const response = await this.fetcher(input, init);
            if (!hasMatchingWorkerGenerationHeader(response, assigned.generationId)) {
              void response.body?.cancel().catch(() => {});
              throw new Error('Camera worker generation mismatch');
            }
            return response;
          }
        : this.fetcher;
      let image;
      try {
        image = parseCameraConfigurationSourceImage(
          await fetchConfigurationImageJson(upstreamFetcher, url.href, {
            headers: {
              Authorization: `Bearer ${serviceToken}`,
              Accept: 'application/json',
              ...(assigned ? { 'X-SmartSite-Camera-Id': cameraId } : {}),
            },
            cache: 'no-store',
            redirect: 'error',
            signal: controller.signal,
          }),
        );
        const bytes = decodeConfigurationJpeg(image.frame);
        if (
          createHash('sha256').update(bytes).digest('hex') !== image.frame.imageSha256 ||
          image.frame.cameraExternalId !== camera.externalId ||
          (assigned !== null &&
            (image.sourceKind !== 'LIVE' ||
              image.frame.sessionId.toLowerCase() !== assigned.streamSessionId))
        )
          unavailable();
      } catch {
        return unavailable();
      }
      // The upstream deadline ends with the payload; final checks enforce pixel freshness separately.
      clearTimeout(deadline);
      await this.authorize(token, siteId);
      if (controller.signal.aborted) unavailable();
      const current = await this.camera(siteId, cameraId);
      await this.authorize(token, siteId);
      if (controller.signal.aborted) unavailable();
      if (
        current.externalId !== camera.externalId ||
        !(await isCameraUpstreamSourceCurrent(
          this.config,
          this.database,
          siteId,
          cameraId,
          current.externalId,
          resolved,
        ))
      )
        unavailable();
      if (current.configurationVersion !== camera.configurationVersion) conflict();
      const now = this.clock();
      const captured = Date.parse(image.frame.capturedAt);
      if (
        controller.signal.aborted ||
        !Number.isFinite(now) ||
        now - captured > 2000 ||
        captured - now > 1000
      )
        unavailable();
      return {
        ...image,
        siteId,
        cameraId,
        configurationVersion: camera.configurationVersion,
        referenceExpiresAt: new Date(
          Math.min(captured, now) + CONFIGURATION_REFERENCE_LIFETIME_MS,
        ).toISOString(),
      };
    } catch (error) {
      // Logout/role loss takes precedence even when the upstream or revision also failed.
      await this.authorize(token, siteId);
      if (controller.signal.aborted) return unavailable();
      if (error instanceof PublicHttpException) throw error;
      return unavailable();
    } finally {
      clearTimeout(deadline);
      signal?.removeEventListener('abort', abort);
      if (acquired && this.reads.get(cameraId) === controller) this.reads.delete(cameraId);
      controller.abort();
    }
  }
}
