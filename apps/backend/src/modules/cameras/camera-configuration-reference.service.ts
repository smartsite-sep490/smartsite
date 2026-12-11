import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { parseCameraConfigurationImageReference } from '@smartsite/contracts/camera-configuration-image';
import { conflict, missing, uuid } from '../../common/configuration/commands.js';
import { PublicHttpException } from '../../common/http/public-http-exception.js';
import { CameraEntity } from '../../database/entities/camera.entity.js';
import { CameraStatus } from '../../database/entities/enums.js';
import {
  CameraConfigurationReferenceEntity,
  CameraViewRevisionEntity,
} from '../../database/entities/camera-configuration-reference.entity.js';
import { CameraConfigurationImageService } from './camera-configuration-image.service.js';
import { hasPhysicalViewContinuity } from './camera-physical-view-continuity.js';

function unavailable(): never {
  throw new PublicHttpException(503, {
    code: 'SERVICE_UNAVAILABLE',
    message: 'Camera configuration reference is unavailable',
  });
}

/** Persists authoring provenance only; never confirms camera pose or applies geometry. */
@Injectable()
export class CameraConfigurationReferenceService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly images: CameraConfigurationImageService,
  ) {}

  async read(token: string, requestedSite: string, requestedCamera: string, signal?: AbortSignal) {
    const siteId = uuid(requestedSite).toLowerCase(),
      cameraId = uuid(requestedCamera).toLowerCase();
    try {
      await this.images.authorize(token, siteId);
      // Snapshot before upstream IO; a delayed read cannot retire a view committed meanwhile.
      const observedView = await this.dataSource.getRepository(CameraViewRevisionEntity).findOneBy({
        cameraId,
        siteId,
        isCurrent: true,
      });
      const image = await this.images.read(token, siteId, cameraId, signal);
      const reference = await this.dataSource.transaction(async (manager) => {
        const actorId = await this.images.authorize(token, siteId, manager);
        const camera = await manager
          .getRepository(CameraEntity)
          .createQueryBuilder('camera')
          .setLock('pessimistic_write')
          .where('camera.id=:cameraId AND camera.siteId=:siteId', { cameraId, siteId })
          .getOne();
        if (
          !camera ||
          image.siteId.toLowerCase() !== siteId ||
          image.cameraId.toLowerCase() !== cameraId
        )
          missing();
        if (
          signal?.aborted ||
          camera.type === 'GATE' ||
          camera.status !== CameraStatus.ACTIVE ||
          camera.externalId !== image.frame.cameraExternalId
        )
          unavailable();
        if (camera.configurationVersion !== image.configurationVersion)
          conflict('Configuration version changed');
        const [{ now }] = await manager.query('SELECT clock_timestamp() AS now');
        if (!(now instanceof Date) || !Number.isFinite(now.getTime())) unavailable();
        const views = manager.getRepository(CameraViewRevisionEntity);
        const existingViews = await manager.query<
          Array<{
            cameraId: string;
            revision: string;
            siteId: string;
            sessionId: string;
            sourceKind: 'LIVE' | 'REPLAY';
            width: number;
            height: number;
            sourceWidth: number | null;
            sourceHeight: number | null;
            createdAt: Date;
          }>
        >(
          `SELECT v.camera_id AS "cameraId", v.revision::text AS revision, v.site_id AS "siteId",
             v.session_id AS "sessionId", v.source_kind AS "sourceKind", v.width, v.height,
             (to_jsonb(v)->>'source_width')::integer AS "sourceWidth",
             (to_jsonb(v)->>'source_height')::integer AS "sourceHeight",
             v.created_at AS "createdAt"
           FROM camera_view_revision v
           WHERE v.camera_id=$1 AND v.is_current=true
           FOR UPDATE`,
          [cameraId],
        );
        let view = existingViews[0] ?? null;
        const sessionId = image.frame.sessionId.toLowerCase();
        const nextSourceWidth = image.frame.sourceWidth ?? null;
        const nextSourceHeight = image.frame.sourceHeight ?? null;
        const nextExpectedWidth = nextSourceWidth ?? image.frame.width;
        const nextExpectedHeight = nextSourceHeight ?? image.frame.height;
        const samePhysicalSession =
          view !== null &&
          view.sessionId !== sessionId &&
          image.sourceKind === 'LIVE' &&
          nextSourceWidth !== null &&
          nextSourceHeight !== null &&
          (await hasPhysicalViewContinuity(manager, cameraId, siteId, view.sessionId, sessionId));
        if (
          !view ||
          view.siteId !== siteId ||
          (view.sessionId !== sessionId && !samePhysicalSession) ||
          view.sourceKind !== image.sourceKind ||
          view.width !== image.frame.width ||
          view.height !== image.frame.height ||
          (view.sourceWidth ?? null) !== nextSourceWidth ||
          (view.sourceHeight ?? null) !== nextSourceHeight ||
          (view.sourceWidth ?? view.width) !== nextExpectedWidth ||
          (view.sourceHeight ?? view.height) !== nextExpectedHeight
        ) {
          if ((view?.revision ?? null) !== (observedView?.revision ?? null))
            conflict('Camera view changed while reading the image; retry with a fresh image');
          const [{ maximum }] = await manager.query(
            'SELECT COALESCE(MAX(revision),0)::text AS maximum FROM camera_view_revision WHERE camera_id=$1',
            [cameraId],
          );
          const previous = Number(maximum);
          if (
            !Number.isSafeInteger(previous) ||
            previous < 0 ||
            previous >= Number.MAX_SAFE_INTEGER
          )
            conflict('View revision exhausted');
          if (view) {
            if (now < view.createdAt) unavailable();
            await views.update(
              { cameraId, revision: view.revision },
              { isCurrent: false, retiredAt: now },
            );
          }
          const nextRevision = String(previous + 1);
          if (nextSourceWidth !== null && nextSourceHeight !== null) {
            await manager.query(
              `INSERT INTO camera_view_revision
                 (camera_id,revision,site_id,session_id,source_kind,width,height,
                  source_width,source_height,view_validity,is_current,created_at,retired_at)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'UNCONFIRMED',true,$10,NULL)`,
              [
                cameraId,
                nextRevision,
                siteId,
                sessionId,
                image.sourceKind,
                image.frame.width,
                image.frame.height,
                nextSourceWidth,
                nextSourceHeight,
                now,
              ],
            );
          } else {
            await views.insert(
              views.create({
                cameraId,
                revision: nextRevision,
                siteId,
                sessionId,
                sourceKind: image.sourceKind,
                width: image.frame.width,
                height: image.frame.height,
                viewValidity: 'UNCONFIRMED',
                isCurrent: true,
                createdAt: now,
                retiredAt: null,
              }),
            );
          }
          view = {
            cameraId,
            revision: nextRevision,
            siteId,
            sessionId,
            sourceKind: image.sourceKind,
            width: image.frame.width,
            height: image.frame.height,
            sourceWidth: nextSourceWidth,
            sourceHeight: nextSourceHeight,
            createdAt: now,
          };
        }
        const value = parseCameraConfigurationImageReference({
          schemaVersion: '1.0.0',
          purpose: 'REGION_CONFIGURATION',
          sourceKind: image.sourceKind,
          referenceId: randomUUID(),
          siteId,
          cameraId,
          sessionId,
          imageSha256: image.frame.imageSha256,
          width: image.frame.width,
          height: image.frame.height,
          ...(nextSourceWidth !== null && nextSourceHeight !== null
            ? { sourceWidth: nextSourceWidth, sourceHeight: nextSourceHeight }
            : {}),
          capturedAt: image.frame.capturedAt,
          issuedAt: now.toISOString(),
          expiresAt: image.referenceExpiresAt,
          configurationVersion: camera.configurationVersion,
          viewRevision: Number(view.revision),
        });
        if (value.sourceWidth !== undefined && value.sourceHeight !== undefined) {
          await manager.query(
            `INSERT INTO camera_configuration_reference
               (id,camera_id,view_revision,site_id,session_id,source_kind,width,height,
                source_width,source_height,image_sha256,configuration_version,
                captured_at,issued_at,expires_at,issued_by_user_id)
             VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
            [
              value.referenceId,
              cameraId,
              view.revision,
              siteId,
              sessionId,
              value.sourceKind,
              value.width,
              value.height,
              value.sourceWidth,
              value.sourceHeight,
              value.imageSha256,
              String(value.configurationVersion),
              new Date(value.capturedAt),
              now,
              new Date(value.expiresAt),
              actorId,
            ],
          );
        } else {
          await manager.getRepository(CameraConfigurationReferenceEntity).insert({
            id: value.referenceId,
            cameraId,
            siteId,
            viewRevision: view.revision,
            sessionId,
            sourceKind: value.sourceKind,
            width: value.width,
            height: value.height,
            imageSha256: value.imageSha256,
            configurationVersion: String(value.configurationVersion),
            capturedAt: new Date(value.capturedAt),
            issuedAt: now,
            expiresAt: new Date(value.expiresAt),
            issuedByUserId: actorId,
          });
        }
        if (signal?.aborted) unavailable();
        return value;
      });
      await this.images.authorize(token, siteId);
      if (signal?.aborted) unavailable();
      return { image, reference, viewValidity: 'UNCONFIRMED' as const };
    } catch (error) {
      await this.images.authorize(token, siteId);
      if (error instanceof PublicHttpException) throw error;
      return unavailable();
    }
  }
}
