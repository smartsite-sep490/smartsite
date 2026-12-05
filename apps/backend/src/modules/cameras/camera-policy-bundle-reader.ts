import type { DataSource, EntityManager } from 'typeorm';
import {
  computeCanonicalPayloadHash,
  parseCameraPolicyConfigurationBundlePayload,
  type CameraPolicyConfigurationBundle,
} from '@smartsite/contracts';
import {
  parseCameraPolicyConfigurationBundleV21Payload,
  type CameraPolicyConfigurationBundleV21,
} from '@smartsite/contracts/camera-policy-configuration-bundle-v21';
import { conflict, missing, uuid } from '../../common/configuration/commands.js';
import { PublicHttpException } from '../../common/http/public-http-exception.js';
import { CameraEntity } from '../../database/entities/camera.entity.js';
import { CameraObservationRegionEntity } from '../../database/entities/camera-observation-region.entity.js';
import { CameraViewRevisionEntity } from '../../database/entities/camera-configuration-reference.entity.js';
import { CameraStatus } from '../../database/entities/enums.js';
import type { HistoricalIssuedCameraBundleKey } from './camera-configuration-bundle-reader.js';

function unavailable(): never {
  throw new PublicHttpException(503, {
    code: 'SERVICE_UNAVAILABLE',
    message: 'Issued camera policy configuration is unavailable',
  });
}
function requireTransaction(manager: EntityManager) {
  if (!manager.queryRunner?.isTransactionActive)
    throw new Error('Camera policy bundle requires a transaction');
}

/** Exact retained issuance only. Caller owns access/admission; this never establishes identity or authority. */
export function readStoredCameraPolicyBundle(
  manager: EntityManager,
  key: HistoricalIssuedCameraBundleKey,
  wireVersion?: '2.0.0',
): Promise<CameraPolicyConfigurationBundle | undefined>;
export function readStoredCameraPolicyBundle(
  manager: EntityManager,
  key: HistoricalIssuedCameraBundleKey,
  wireVersion: '2.1.0',
): Promise<CameraPolicyConfigurationBundleV21 | undefined>;
export function readStoredCameraPolicyBundle(
  manager: EntityManager,
  key: HistoricalIssuedCameraBundleKey,
  wireVersion: '2.0.0' | '2.1.0',
): Promise<CameraPolicyConfigurationBundle | CameraPolicyConfigurationBundleV21 | undefined>;
export async function readStoredCameraPolicyBundle(
  manager: EntityManager,
  key: HistoricalIssuedCameraBundleKey,
  wireVersion: '2.0.0' | '2.1.0' = '2.0.0',
): Promise<CameraPolicyConfigurationBundle | CameraPolicyConfigurationBundleV21 | undefined> {
  requireTransaction(manager);
  try {
    for (const id of [key.cameraId, key.siteId])
      if (uuid(id) !== id.toLowerCase()) return undefined;
    if (
      !Number.isSafeInteger(key.configurationVersion) ||
      key.configurationVersion < 1 ||
      !Number.isSafeInteger(key.viewRevision) ||
      key.viewRevision < 1 ||
      typeof key.bundleSha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(key.bundleSha256) ||
      typeof key.cameraExternalId !== 'string' ||
      !key.cameraExternalId ||
      key.cameraExternalId.length > 128
    )
      return undefined;
    const [header] = await manager.query(
      `SELECT h.*,to_jsonb(h)->>'schema_version' AS wire_schema,
      to_jsonb(h)->'camera_ppe_policy' AS camera_policy FROM camera_configuration_bundle h
      WHERE camera_id=$1 AND site_id=$2 AND camera_external_id=$3 AND configuration_version=$4
      AND view_revision=$5 AND bundle_sha256=$6`,
      [
        key.cameraId,
        key.siteId,
        key.cameraExternalId,
        key.configurationVersion,
        key.viewRevision,
        key.bundleSha256,
      ],
    );
    if (!header) return undefined;
    if (
      header.wire_schema !== wireVersion ||
      !(header.issued_at instanceof Date) ||
      !Number.isFinite(header.issued_at.getTime())
    )
      unavailable();
    const rows: Array<Record<string, unknown>> = await manager.query(
      `SELECT
      b.region_id AS "regionId",b.geometry_version AS "geometryVersion",b.zone_id AS "zoneId",
      b.policy_revision AS "policyRevision",to_jsonb(b)->'ppe_policy' AS "ppePolicy",
      g.coordinate_space AS "coordinateSpace",g.polygon,g.is_active AS active,
      g.reference_id AS reference,g.view_revision AS view,
      p.zone_id IS NOT NULL AS "validZoneScope"
      FROM camera_configuration_bundle_region b
      LEFT JOIN camera_region_geometry_revision g ON g.region_id=b.region_id AND g.geometry_version=b.geometry_version
        AND g.camera_id=b.camera_id AND g.zone_id=b.zone_id
      LEFT JOIN zone_policy_revision p ON p.zone_id=b.zone_id AND p.policy_revision=b.policy_revision AND p.site_id=$3
      WHERE b.camera_id=$1 AND b.configuration_version=$2 ORDER BY b.region_id LIMIT 65`,
      [key.cameraId, key.configurationVersion, key.siteId],
    );
    if (
      rows.length > 64 ||
      rows.some(
        (row) =>
          row.active !== true ||
          typeof row.reference !== 'string' ||
          row.view !== String(key.viewRevision) ||
          row.validZoneScope !== true,
      )
    )
      unavailable();
    const payload = JSON.stringify({
      schemaVersion: wireVersion,
      cameraId: key.cameraId,
      cameraExternalId: key.cameraExternalId,
      configurationVersion: key.configurationVersion,
      viewRevision: key.viewRevision,
      issuedAt: header.issued_at.toISOString(),
      bundleSha256: key.bundleSha256,
      cameraPpePolicy: header.camera_policy,
      regions: rows.map((row) => ({
        regionId: row.regionId,
        geometryVersion: row.geometryVersion,
        coordinateSpace: row.coordinateSpace,
        polygon: row.polygon,
        zoneId: row.zoneId,
        policyRevision: Number(row.policyRevision),
        ppePolicy: row.ppePolicy,
      })),
    });
    const parsed =
      wireVersion === '2.1.0'
        ? parseCameraPolicyConfigurationBundleV21Payload(payload)
        : parseCameraPolicyConfigurationBundlePayload(payload);
    if (!parsed.isValid || !parsed.value) unavailable();
    return parsed.value;
  } catch (error) {
    if (error instanceof PublicHttpException) throw error;
    unavailable();
  }
}

export async function readIssuedCameraPolicyBundle(source: DataSource, cameraId: string) {
  try {
    return await source.transaction('REPEATABLE READ', (manager) =>
      readNegotiatedCameraPolicyBundle(manager, cameraId),
    );
  } catch (error) {
    if (error instanceof PublicHttpException) throw error;
    unavailable();
  }
}

/** Current worker eligibility requires current camera/view/geometry; saved is not APPLIED. */
export function readCurrentCameraPolicyBundle(
  manager: EntityManager,
  cameraId: string,
  wireVersion?: '2.0.0',
): Promise<CameraPolicyConfigurationBundle>;
export function readCurrentCameraPolicyBundle(
  manager: EntityManager,
  cameraId: string,
  wireVersion: '2.1.0',
): Promise<CameraPolicyConfigurationBundleV21>;
export function readCurrentCameraPolicyBundle(
  manager: EntityManager,
  cameraId: string,
  wireVersion: '2.0.0' | '2.1.0',
): Promise<CameraPolicyConfigurationBundle | CameraPolicyConfigurationBundleV21>;
export async function readCurrentCameraPolicyBundle(
  manager: EntityManager,
  cameraId: string,
  wireVersion: '2.0.0' | '2.1.0' = '2.0.0',
): Promise<CameraPolicyConfigurationBundle | CameraPolicyConfigurationBundleV21> {
  requireTransaction(manager);
  cameraId = uuid(cameraId).toLowerCase();
  const camera = await manager.getRepository(CameraEntity).findOneBy({ id: cameraId });
  if (!camera) missing();
  if (camera.type === 'GATE') conflict('Gate Cameras have no monitoring configuration');
  if (camera.status !== CameraStatus.ACTIVE)
    conflict('Issued camera policy configuration is unavailable');
  const [header] = await manager.query(
    `SELECT view_revision,bundle_sha256,to_jsonb(h)->>'schema_version' AS schema_version FROM camera_configuration_bundle h
    WHERE camera_id=$1 AND site_id=$2 AND camera_external_id=$3 AND configuration_version=$4`,
    [cameraId, camera.siteId, camera.externalId, camera.configurationVersion],
  );
  if (!header) conflict('Issued camera policy configuration is unavailable');
  if (header.schema_version == null || header.schema_version === '1.0.0')
    conflict('Camera PPE policy initialization is required');
  if (header.schema_version !== wireVersion) unavailable();
  const view = await manager.getRepository(CameraViewRevisionEntity).findOneBy({
    cameraId,
    siteId: camera.siteId,
    revision: header.view_revision,
    isCurrent: true,
  });
  if (!view) conflict('Issued camera policy configuration is unavailable');
  const key = {
    cameraId,
    siteId: camera.siteId,
    cameraExternalId: camera.externalId,
    configurationVersion: camera.configurationVersion,
    viewRevision: Number(header.view_revision),
    bundleSha256: header.bundle_sha256,
  };
  const bundle =
    wireVersion === '2.1.0'
      ? await readStoredCameraPolicyBundle(manager, key, '2.1.0')
      : await readStoredCameraPolicyBundle(manager, key);
  if (!bundle) unavailable();
  const current = await manager.getRepository(CameraObservationRegionEntity).find({
    where: { cameraId, isActive: true },
    order: { id: 'ASC' },
    take: 65,
  });
  if (
    current.length !== bundle.regions.length ||
    current.some((region, index) => {
      const issued = bundle.regions[index]!;
      return (
        region.id !== issued.regionId ||
        region.zoneId !== issued.zoneId ||
        region.version !== issued.geometryVersion ||
        region.coordinateSpace !== issued.coordinateSpace ||
        computeCanonicalPayloadHash(region.polygon) !== computeCanonicalPayloadHash(issued.polygon)
      );
    })
  )
    unavailable();
  return bundle;
}

/** Caller retains service/assignment authorization; only persisted current schema selects the decoder. */
export async function readNegotiatedCameraPolicyBundle(manager: EntityManager, cameraId: string) {
  requireTransaction(manager);
  const [header] = await manager.query(
    `SELECT to_jsonb(h)->>'schema_version' AS version,
       EXISTS(SELECT 1 FROM camera_configuration_bundle older WHERE older.camera_id=h.camera_id
         AND to_jsonb(older)->>'schema_version'='2.1.0') AS had_mask FROM camera_configuration_bundle h
     JOIN camera c ON c.id=h.camera_id AND c.configuration_version=h.configuration_version
     WHERE c.id=$1`,
    [uuid(cameraId).toLowerCase()],
  );
  if (header?.had_mask && header.version !== '2.1.0') unavailable();
  return header?.version === '2.1.0'
    ? readCurrentCameraPolicyBundle(manager, cameraId, '2.1.0')
    : readCurrentCameraPolicyBundle(manager, cameraId);
}
