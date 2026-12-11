import type { UpdateReferenceRegionPolygonCommand } from '@smartsite/contracts/camera-region-reference';
import type { EntityManager } from 'typeorm';
import { conflict, uuid } from '../../common/configuration/commands.js';
import type { CameraEntity } from '../../database/entities/camera.entity.js';
import { CameraStatus } from '../../database/entities/enums.js';
import { hasPhysicalViewContinuity } from './camera-physical-view-continuity.js';

export interface ReferenceRegionWrite {
  command: UpdateReferenceRegionPolygonCommand;
  token: string;
}

export interface RegionReferenceProvenance {
  referenceId: string;
  viewRevision: string;
  confirmedByUserId: string;
  confirmedAt: Date;
}

/** Caller holds the camera lock; reference issuance uses the same camera -> view order. */
export async function resolveRegionReference(
  manager: EntityManager,
  camera: CameraEntity,
  binding: ReferenceRegionWrite,
  actorUserId: string,
): Promise<RegionReferenceProvenance> {
  if (!manager.queryRunner?.isTransactionActive)
    throw new Error('Region reference requires a transaction');
  if (camera.status !== CameraStatus.ACTIVE) conflict('Camera is inactive');
  const views = await manager.query<
    Array<{
      revision: string;
      sessionId: string;
      sourceKind: string;
      width: number;
      height: number;
      sourceWidth: number | null;
      sourceHeight: number | null;
      retiredAt: Date | null;
    }>
  >(
    `SELECT v.revision::text AS revision, v.session_id AS "sessionId",
       v.source_kind AS "sourceKind", v.width, v.height,
       (to_jsonb(v)->>'source_width')::integer AS "sourceWidth",
       (to_jsonb(v)->>'source_height')::integer AS "sourceHeight",
       v.retired_at AS "retiredAt"
     FROM camera_view_revision v
     WHERE v.camera_id=$1 AND v.site_id=$2 AND v.is_current=true
     FOR UPDATE`,
    [camera.id, camera.siteId],
  );
  const view = views[0];
  const references = await manager.query<
    Array<{
      id: string;
      viewRevision: string;
      configurationVersion: string;
      sessionId: string;
      sourceKind: string;
      width: number;
      height: number;
      sourceWidth: number | null;
      sourceHeight: number | null;
      issuedAt: Date;
      expiresAt: Date;
    }>
  >(
    `SELECT r.id, r.view_revision::text AS "viewRevision",
       r.configuration_version::text AS "configurationVersion",
       r.session_id AS "sessionId", r.source_kind AS "sourceKind",
       r.width, r.height,
       (to_jsonb(r)->>'source_width')::integer AS "sourceWidth",
       (to_jsonb(r)->>'source_height')::integer AS "sourceHeight",
       r.issued_at AS "issuedAt", r.expires_at AS "expiresAt"
     FROM camera_configuration_reference r
     WHERE r.id=$1 AND r.camera_id=$2 AND r.site_id=$3`,
    [binding.command.referenceId, camera.id, camera.siteId],
  );
  const reference = references[0];
  const samePhysicalSession =
    view !== undefined &&
    reference !== undefined &&
    reference.sessionId !== view.sessionId &&
    reference.sourceKind === 'LIVE' &&
    reference.sourceWidth !== null &&
    reference.sourceHeight !== null &&
    (await hasPhysicalViewContinuity(
      manager,
      camera.id,
      camera.siteId,
      view.sessionId,
      reference.sessionId,
    ));
  const [{ now }] = await manager.query('SELECT clock_timestamp() AS now');
  if (
    !(now instanceof Date) ||
    !Number.isFinite(now.getTime()) ||
    !view ||
    !reference ||
    view.retiredAt !== null ||
    reference.viewRevision !== view.revision ||
    String(binding.command.viewRevision) !== view.revision ||
    Number(reference.configurationVersion) !== camera.configurationVersion ||
    binding.command.expectedConfigurationVersion !== camera.configurationVersion ||
    (reference.sessionId !== view.sessionId && !samePhysicalSession) ||
    reference.sourceKind !== view.sourceKind ||
    reference.width !== view.width ||
    reference.height !== view.height ||
    (reference.sourceWidth ?? null) !== (view.sourceWidth ?? null) ||
    (reference.sourceHeight ?? null) !== (view.sourceHeight ?? null) ||
    (reference.sourceWidth ?? reference.width) !== (view.sourceWidth ?? view.width) ||
    (reference.sourceHeight ?? reference.height) !== (view.sourceHeight ?? view.height) ||
    reference.issuedAt > now ||
    reference.expiresAt <= now
  )
    conflict('Camera configuration reference is no longer valid');
  return {
    referenceId: reference.id,
    viewRevision: view.revision,
    confirmedByUserId: uuid(actorUserId).toLowerCase(),
    confirmedAt: now,
  };
}
