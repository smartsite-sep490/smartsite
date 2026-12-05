import { insertCameraPolicyBundle } from './camera-policy-bundle-write.js';
import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PublicHttpException } from '../../common/http/public-http-exception.js';
import { DataSource } from 'typeorm';
import {
  computeCanonicalPayloadHash,
  parseCameraPpePolicyChangeCommand,
  parseRegionPpePolicyChangeCommand,
  parseInitializeCameraPpePolicyCommand,
  parseCameraPolicyConfigurationBundlePayload,
  type CameraPpePolicyChangeCommand,
  type RegionPpePolicyChangeCommand,
  type InitializeCameraPpePolicyCommand,
  type CameraRegionConfiguration,
} from '@smartsite/contracts';
import {
  parseInitializeCameraPpePolicyCommandV21,
  parseCameraPpePolicyChangeCommandV21,
  parseRegionPpePolicyChangeCommandV21,
  type InitializeCameraPpePolicyCommandV21,
  type CameraPpePolicyChangeCommandV21,
  type RegionPpePolicyChangeCommandV21,
} from '@smartsite/contracts/camera-ppe-policy-command-v21';
import { parseCameraPolicyConfigurationBundleV21Payload } from '@smartsite/contracts/camera-policy-configuration-bundle-v21';
type PolicyVersion = '2.0.0' | '2.1.0';
import {
  conflict,
  invalid,
  knownUnique,
  missing,
  uuid,
} from '../../common/configuration/commands.js';
import {
  executeMainConfigurationCommand,
  type MainConfigurationCommandContext,
} from '../../common/configuration/main-configuration-authority.js';
import { CameraEntity } from '../../database/entities/camera.entity.js';
import { CameraObservationRegionEntity } from '../../database/entities/camera-observation-region.entity.js';
import { siteManagerCommandAuthorization } from '../auth/site-manager.guard.js';
import { ZoneConfigurationService } from '../zones/zone-configuration.service.js';
import { buildCameraConfigurationBundle } from './camera-configuration-bundles.js';
import { recordRegionRevision } from './camera-region-revisions.js';
import {
  readCurrentCameraPolicyBundle,
  readStoredCameraPolicyBundle,
} from './camera-policy-bundle-reader.js';

type Change =
  | {
      kind: 'INITIALIZE';
      input: InitializeCameraPpePolicyCommand | InitializeCameraPpePolicyCommandV21;
    }
  | { kind: 'CAMERA'; input: CameraPpePolicyChangeCommand | CameraPpePolicyChangeCommandV21 }
  | {
      kind: 'ACTIVATE_REGION';
      regionId: string;
      input: RegionPpePolicyChangeCommand | RegionPpePolicyChangeCommandV21;
    }
  | {
      kind: 'REGION';
      regionId: string;
      input: RegionPpePolicyChangeCommand | RegionPpePolicyChangeCommandV21;
    };

/** Authenticated management writes create immutable PPE policy revisions. */
@Injectable()
export class CameraPpePolicyService {
  constructor(
    private readonly source: DataSource,
    private readonly zones: ZoneConfigurationService,
  ) {}

  initialize(
    siteId: string,
    cameraId: string,
    input: unknown,
    context: MainConfigurationCommandContext,
    version: PolicyVersion = '2.0.0',
  ) {
    const parsed =
      version === '2.1.0'
        ? parseInitializeCameraPpePolicyCommandV21(input)
        : parseInitializeCameraPpePolicyCommand(input);
    if (!parsed) invalid('Invalid initial PPE policies');
    return this.apply(siteId, cameraId, { kind: 'INITIALIZE', input: parsed }, context, version);
  }
  setCameraPolicy(
    siteId: string,
    cameraId: string,
    input: unknown,
    context: MainConfigurationCommandContext,
    version: PolicyVersion = '2.0.0',
  ) {
    const parsed =
      version === '2.1.0'
        ? parseCameraPpePolicyChangeCommandV21(input)
        : parseCameraPpePolicyChangeCommand(input);
    if (!parsed) invalid('Invalid camera PPE policy');
    return this.apply(siteId, cameraId, { kind: 'CAMERA', input: parsed }, context, version);
  }
  setRegionPolicy(
    siteId: string,
    cameraId: string,
    regionId: string,
    input: unknown,
    context: MainConfigurationCommandContext,
    version: PolicyVersion = '2.0.0',
  ) {
    const parsed =
      version === '2.1.0'
        ? parseRegionPpePolicyChangeCommandV21(input)
        : parseRegionPpePolicyChangeCommand(input);
    if (!parsed) invalid('Invalid Region PPE policy');
    return this.apply(
      siteId,
      cameraId,
      { kind: 'REGION', regionId: uuid(regionId).toLowerCase(), input: parsed },
      context,
      version,
    );
  }

  /** Explicit adoption/activation; an inactive legacy Region cannot inherit by accident. */
  activateRegionWithPolicy(
    siteId: string,
    cameraId: string,
    regionId: string,
    input: unknown,
    context: MainConfigurationCommandContext,
    version: PolicyVersion = '2.0.0',
  ) {
    const parsed =
      version === '2.1.0'
        ? parseRegionPpePolicyChangeCommandV21(input)
        : parseRegionPpePolicyChangeCommand(input);
    if (!parsed) invalid('Invalid Region PPE policy');
    return this.apply(
      siteId,
      cameraId,
      { kind: 'ACTIVATE_REGION', regionId: uuid(regionId).toLowerCase(), input: parsed },
      context,
      version,
    );
  }

  private async apply(
    siteId: string,
    cameraId: string,
    change: Change,
    context: MainConfigurationCommandContext,
    version: PolicyVersion = '2.0.0',
  ) {
    if (!context || typeof context.reauthorize !== 'function') throw new UnauthorizedException();
    siteId = uuid(siteId).toLowerCase();
    cameraId = uuid(cameraId).toLowerCase();
    const actorUserId = uuid(context.actorUserId).toLowerCase();
    const requestHash = computeCanonicalPayloadHash(
      version === '2.1.0'
        ? { siteId, cameraId, actorUserId, version, change }
        : { siteId, cameraId, actorUserId, change },
    );
    try {
      return await executeMainConfigurationCommand(
        this.source,
        { ...context, actorUserId },
        'CAMERA_PPE_POLICY_UPDATE',
        version === '2.1.0' ? { siteId, cameraId, version, change } : { siteId, cameraId, change },
        async (tx) => {
          const camera = await tx
            .getRepository(CameraEntity)
            .findOne({ where: { id: cameraId, siteId }, lock: { mode: 'pessimistic_write' } });
          if (!camera) missing();
          if (camera.type === 'GATE') conflict('PPE policy is only available for ZONE Cameras');
          const [storage] = await tx.query(
            `SELECT EXISTS (SELECT 1 FROM pg_attribute
              WHERE attrelid = to_regclass('camera_configuration_bundle')
              AND attname = 'schema_version' AND NOT attisdropped)
              AND ($1::text <> '2.1.0' OR EXISTS(SELECT 1 FROM pg_constraint
                WHERE conrelid=to_regclass('camera_configuration_bundle')
                AND conname='chk_camera_bundle_schema_version' AND convalidated
                AND pg_get_constraintdef(oid) LIKE '%2.1.0%')) AS ready`,
            [version],
          );
          if (!storage.ready) {
            throw new PublicHttpException(503, {
              code: 'SERVICE_UNAVAILABLE',
              message: 'Camera PPE policy storage is unavailable',
            });
          }
          const [previous] = await tx.query(
            'SELECT * FROM camera_configuration_bundle WHERE command_id=$1',
            [change.input.commandId],
          );
          if (previous) {
            if (
              previous.camera_id !== cameraId ||
              previous.site_id !== siteId ||
              previous.command_actor_id !== actorUserId ||
              previous.command_request_sha256 !== requestHash
            )
              conflict('PPE command ID was already used');
            const retained = await readStoredCameraPolicyBundle(
              tx,
              {
                cameraId,
                siteId,
                cameraExternalId: previous.camera_external_id,
                configurationVersion: Number(previous.configuration_version),
                viewRevision: Number(previous.view_revision),
                bundleSha256: previous.bundle_sha256,
              },
              version,
            );
            if (!retained) conflict('PPE command result is unavailable');
            return {
              commandId: change.input.commandId,
              cameraId,
              configurationVersion: retained.configurationVersion,
              viewRevision: retained.viewRevision,
              bundleSha256: retained.bundleSha256,
              replayed: true,
            };
          }
          if (camera.configurationVersion !== change.input.expectedConfigurationVersion)
            conflict('Configuration version changed');
          if (camera.configurationVersion >= Number.MAX_SAFE_INTEGER)
            conflict('Configuration version exhausted');
          const [lineage] = await tx.query(
            `SELECT schema_version, configuration_version,
             EXISTS(SELECT 1 FROM camera_configuration_bundle older WHERE older.camera_id=h.camera_id
               AND older.schema_version IN ('2.0.0','2.1.0') AND older.configuration_version < h.configuration_version) AS had_policy,
             EXISTS(SELECT 1 FROM camera_configuration_bundle older WHERE older.camera_id=h.camera_id
               AND older.schema_version='2.1.0') AS had_mask
             FROM camera_configuration_bundle h WHERE camera_id=$1
             ORDER BY configuration_version DESC LIMIT 1`,
            [cameraId],
          );
          const previousVersion = lineage?.schema_version;
          if (lineage && Number(lineage.configuration_version) > camera.configurationVersion)
            conflict('Camera policy lineage is invalid');
          if (
            (lineage?.had_policy && previousVersion === '1.0.0') ||
            (lineage?.had_mask && previousVersion !== '2.1.0')
          )
            conflict('Camera policy lineage cannot downgrade');
          if (previousVersion === '2.1.0' && version !== '2.1.0')
            conflict('Camera policy version cannot downgrade');
          if (previousVersion && !['1.0.0', '2.0.0', '2.1.0'].includes(previousVersion))
            conflict('Camera policy lineage is invalid');
          let cameraPolicy;
          let regionPolicies;
          let activatedRegion: CameraObservationRegionEntity | undefined;
          if (change.kind === 'INITIALIZE') {
            if (previousVersion === version)
              conflict('Camera PPE policies are already initialized');
            cameraPolicy = change.input.policy;
            regionPolicies = new Map(
              change.input.regionPolicies.map((binding) => [binding.regionId, binding.policy]),
            );
          } else {
            if (previousVersion !== version) conflict('Initialize camera PPE policy version first');
            // An explicit camera-policy save can rebind a freshly reviewed source view.
            // The bundle builder below still rejects every stale/unconfirmed active polygon.
            const retained =
              change.kind === 'CAMERA'
                ? await (async () => {
                    const [header] = await tx.query(
                      `SELECT configuration_version,view_revision,bundle_sha256 FROM camera_configuration_bundle
                     WHERE camera_id=$1 AND site_id=$2 AND camera_external_id=$3
                       AND configuration_version <= $4 AND schema_version=$5
                     ORDER BY configuration_version DESC LIMIT 1`,
                      [
                        camera.id,
                        camera.siteId,
                        camera.externalId,
                        camera.configurationVersion,
                        version,
                      ],
                    );
                    if (!header) conflict('Saved camera PPE policy is unavailable');
                    const saved = await readStoredCameraPolicyBundle(
                      tx,
                      {
                        cameraId,
                        siteId,
                        cameraExternalId: camera.externalId,
                        configurationVersion: Number(header.configuration_version),
                        viewRevision: Number(header.view_revision),
                        bundleSha256: header.bundle_sha256,
                      },
                      version,
                    );
                    if (!saved) conflict('Saved camera PPE policy is unavailable');
                    return saved;
                  })()
                : await readCurrentCameraPolicyBundle(tx, cameraId, version);
            cameraPolicy =
              change.kind === 'CAMERA' ? change.input.policy : retained.cameraPpePolicy;
            regionPolicies = new Map(
              retained.regions.map((region) => [region.regionId, region.ppePolicy]),
            );
            if (change.kind === 'REGION') {
              if (!regionPolicies.has(change.regionId)) missing();
              regionPolicies.set(change.regionId, change.input.policy);
            }
            if (change.kind === 'ACTIVATE_REGION') {
              const region = await tx
                .getRepository(CameraObservationRegionEntity)
                .findOneBy({ id: change.regionId, cameraId });
              if (!region) missing();
              if (region.isActive) conflict('Region is already active; use a policy update');
              if (region.version >= 2147483647) conflict('Region version exhausted');
              region.isActive = true;
              region.version += 1;
              await tx.getRepository(CameraObservationRegionEntity).save(region);
              activatedRegion = region;
              regionPolicies.set(region.id, change.input.policy);
            }
          }
          const active = await tx
            .getRepository(CameraObservationRegionEntity)
            .find({ where: { cameraId, isActive: true }, order: { id: 'ASC' }, take: 65 });
          if (
            active.length > 64 ||
            active.length !== regionPolicies.size ||
            active.some((region) => !regionPolicies.has(region.id))
          )
            conflict('Every active Region requires an explicit policy choice');
          camera.configurationVersion += 1;
          if (activatedRegion) await recordRegionRevision(tx, camera, activatedRegion, true);
          const geometry: CameraRegionConfiguration = {
            schemaVersion: '1.0.0',
            cameraExternalId: camera.externalId,
            configurationVersion: camera.configurationVersion,
            regions: active.map((region) => ({
              regionId: region.id,
              geometryVersion: region.version,
              coordinateSpace: region.coordinateSpace as 'NORMALIZED_0_1',
              polygon: region.polygon as CameraRegionConfiguration['regions'][number]['polygon'],
            })),
          };
          const base = await buildCameraConfigurationBundle(tx, camera, geometry, this.zones);
          if (!base) conflict('Camera view and every active Region must be confirmed');
          const content = {
            schemaVersion: version,
            cameraId,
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
              ppePolicy: regionPolicies.get(region.regionId),
            })),
          };
          const hash = computeCanonicalPayloadHash(content);
          const payload = JSON.stringify({ ...content, bundleSha256: hash });
          const parsed =
            version === '2.1.0'
              ? parseCameraPolicyConfigurationBundleV21Payload(payload)
              : parseCameraPolicyConfigurationBundlePayload(payload);
          if (!parsed.isValid || !parsed.value) conflict('Camera policy bundle is invalid');
          const bundle = parsed.value;
          await insertCameraPolicyBundle(tx, siteId, bundle, {
            commandId: change.input.commandId,
            actorUserId,
            requestHash,
          });
          await tx
            .getRepository(CameraEntity)
            .update(
              { id: cameraId, siteId },
              { configurationVersion: bundle.configurationVersion },
            );
          return {
            commandId: change.input.commandId,
            cameraId,
            configurationVersion: bundle.configurationVersion,
            viewRevision: bundle.viewRevision,
            bundleSha256: hash,
            replayed: false,
          };
        },
        siteManagerCommandAuthorization(siteId, actorUserId),
      );
    } catch (error) {
      knownUnique(error, ['uq_camera_bundle_command_id']);
    }
  }
}
