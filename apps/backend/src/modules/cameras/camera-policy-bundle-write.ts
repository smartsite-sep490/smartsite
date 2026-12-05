import type { EntityManager } from 'typeorm';
import {
  computeCanonicalPayloadHash,
  parseCameraPolicyConfigurationBundlePayload,
  parseRegionPpePolicy,
  type CameraConfigurationBundle,
  type CameraPolicyConfigurationBundle,
  type RegionPpePolicy,
} from '@smartsite/contracts';
import { conflict } from '../../common/configuration/commands.js';
import { readStoredCameraPolicyBundle } from './camera-policy-bundle-reader.js';
import {
  parseCameraPolicyConfigurationBundleV21Payload,
  type CameraPolicyConfigurationBundleV21,
  type RegionPpePolicyV21,
} from '@smartsite/contracts/camera-policy-configuration-bundle-v21';

type IssuedPolicyBundle = CameraPolicyConfigurationBundle | CameraPolicyConfigurationBundleV21;

/** Caller owns authentication, Camera lock and revision allocation. No application receipt is created here. */
export async function insertCameraPolicyBundle(
  tx: EntityManager,
  siteId: string,
  bundle: IssuedPolicyBundle,
  receipt?: { commandId: string; actorUserId: string; requestHash: string },
): Promise<void> {
  if (!tx.queryRunner?.isTransactionActive)
    throw new Error('Camera policy bundle requires a transaction');
  const validated =
    bundle.schemaVersion === '2.1.0'
      ? parseCameraPolicyConfigurationBundleV21Payload(JSON.stringify(bundle))
      : parseCameraPolicyConfigurationBundlePayload(JSON.stringify(bundle));
  if (!validated.isValid) conflict('Camera policy bundle is invalid');
  await tx.query(
    `INSERT INTO camera_configuration_bundle(camera_id,configuration_version,site_id,camera_external_id,
    view_revision,issued_at,bundle_sha256,schema_version,camera_ppe_policy,command_id,command_actor_id,command_request_sha256)
    VALUES($1,$2,$3,$4,$5,$6,$7,$12,$8,$9,$10,$11)`,
    [
      bundle.cameraId,
      bundle.configurationVersion,
      siteId,
      bundle.cameraExternalId,
      bundle.viewRevision,
      bundle.issuedAt,
      bundle.bundleSha256,
      bundle.cameraPpePolicy,
      receipt?.commandId ?? null,
      receipt?.actorUserId ?? null,
      receipt?.requestHash ?? null,
      bundle.schemaVersion,
    ],
  );
  for (const region of bundle.regions)
    await tx.query(
      `INSERT INTO camera_configuration_bundle_region
    (camera_id,configuration_version,region_id,geometry_version,zone_id,policy_revision,ppe_policy)
    VALUES($1,$2,$3,$4,$5,$6,$7)`,
      [
        bundle.cameraId,
        bundle.configurationVersion,
        region.regionId,
        region.geometryVersion,
        region.zoneId,
        region.policyRevision,
        region.ppePolicy,
      ],
    );
}

/** Never reinterpret legacy empty requirements; only retained bindings or explicit new choices are valid. */
export async function preserveCameraPolicyBundle(
  tx: EntityManager,
  siteId: string,
  base: CameraConfigurationBundle,
  newPolicies: ReadonlyMap<string, RegionPpePolicy> = new Map(),
): Promise<boolean> {
  if (!tx.queryRunner?.isTransactionActive)
    throw new Error('Camera policy bundle requires a transaction');
  const [latest] = await tx.query(
    `SELECT camera_id,site_id,camera_external_id,configuration_version,view_revision,bundle_sha256,
    to_jsonb(h)->>'schema_version' AS policy_schema,
    EXISTS(SELECT 1 FROM camera_configuration_bundle older WHERE older.camera_id=h.camera_id
      AND older.configuration_version<h.configuration_version
      AND COALESCE(to_jsonb(older)->>'schema_version','1.0.0')<>'1.0.0') AS had_policy
    FROM camera_configuration_bundle h WHERE camera_id=$1
    ORDER BY configuration_version DESC LIMIT 1`,
    [base.cameraId],
  );
  if (!latest || latest.policy_schema == null || latest.policy_schema === '1.0.0') {
    if (latest?.had_policy) conflict('Camera policy lineage is invalid');
    if (newPolicies.size) conflict('Initialize camera PPE policies first');
    return false;
  }
  const [downgrade] = await tx.query(
    `SELECT EXISTS(SELECT 1 FROM camera_configuration_bundle WHERE camera_id=$1
      AND schema_version='2.1.0' AND configuration_version < $2) AS present`,
    [base.cameraId, latest.configuration_version],
  );
  if (downgrade.present && latest.policy_schema !== '2.1.0')
    conflict('Camera policy lineage cannot downgrade');
  const cache = new Map<string, IssuedPolicyBundle>();
  const retained = async (header: typeof latest) => {
    if (
      header.site_id !== siteId ||
      header.camera_external_id !== base.cameraExternalId ||
      Number(header.configuration_version) >= base.configurationVersion ||
      !['2.0.0', '2.1.0'].includes(header.policy_schema)
    )
      conflict('Camera policy lineage is invalid');
    if (latest.policy_schema === '2.0.0' && header.policy_schema === '2.1.0')
      conflict('Camera policy lineage cannot downgrade');
    const key = String(header.configuration_version);
    if (cache.has(key)) return cache.get(key)!;
    const bundleKey = {
      cameraId: base.cameraId,
      siteId,
      cameraExternalId: base.cameraExternalId,
      configurationVersion: Number(header.configuration_version),
      viewRevision: Number(header.view_revision),
      bundleSha256: header.bundle_sha256,
    };
    const value =
      header.policy_schema === '2.1.0'
        ? await readStoredCameraPolicyBundle(tx, bundleKey, '2.1.0')
        : await readStoredCameraPolicyBundle(tx, bundleKey);
    if (!value) conflict('Retained camera PPE policy is unavailable');
    cache.set(key, value);
    return value;
  };
  const cameraPolicy = (await retained(latest)).cameraPpePolicy;
  const previous: Array<typeof latest & { region_id: string }> = base.regions.length
    ? await tx.query(
        `SELECT DISTINCT ON(b.region_id)
    b.region_id,h.camera_id,h.site_id,h.camera_external_id,h.configuration_version,h.view_revision,h.bundle_sha256,
    to_jsonb(h)->>'schema_version' AS policy_schema
    FROM camera_configuration_bundle_region b JOIN camera_configuration_bundle h USING(camera_id,configuration_version)
    WHERE b.camera_id=$1 AND b.region_id=ANY($2::uuid[]) AND COALESCE(to_jsonb(h)->>'schema_version','1.0.0')<>'1.0.0'
    ORDER BY b.region_id,h.configuration_version DESC`,
        [base.cameraId, base.regions.map((region) => region.regionId)],
      )
    : [];
  const policies = new Map<string, RegionPpePolicyV21>();
  for (const header of previous) {
    const binding = (await retained(header)).regions.find(
      (region) => region.regionId === header.region_id,
    );
    if (!binding) conflict('Retained Region PPE policy is unavailable');
    policies.set(header.region_id, binding.ppePolicy);
  }
  for (const [id, input] of newPolicies) {
    if (policies.has(id) || !base.regions.some((region) => region.regionId === id))
      conflict('Existing PPE policy requires a policy command');
    const policy = parseRegionPpePolicy(input);
    if (!policy) conflict('New Region PPE policy is invalid');
    policies.set(id, policy);
  }
  if (base.regions.some((region) => !policies.has(region.regionId)))
    conflict('New Region requires an explicit PPE policy choice');
  const content = {
    schemaVersion: latest.policy_schema,
    cameraId: base.cameraId,
    cameraExternalId: base.cameraExternalId,
    configurationVersion: base.configurationVersion,
    viewRevision: base.viewRevision,
    issuedAt: base.issuedAt,
    cameraPpePolicy: cameraPolicy,
    regions: base.regions.map((region) => ({
      regionId: region.regionId,
      geometryVersion: region.geometryVersion,
      coordinateSpace: region.coordinateSpace,
      polygon: region.polygon,
      zoneId: region.zoneId,
      policyRevision: region.policyRevision,
      ppePolicy: policies.get(region.regionId),
    })),
  };
  const payload = JSON.stringify({
    ...content,
    bundleSha256: computeCanonicalPayloadHash(content),
  });
  const parsed =
    content.schemaVersion === '2.1.0'
      ? parseCameraPolicyConfigurationBundleV21Payload(payload)
      : parseCameraPolicyConfigurationBundlePayload(payload);
  if (!parsed.isValid || !parsed.value) conflict('Camera policy bundle is invalid');
  await insertCameraPolicyBundle(tx, siteId, parsed.value);
  return true;
}
