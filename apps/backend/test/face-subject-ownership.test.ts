import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { describe, it } from 'node:test';
import sharp from 'sharp';
import {
  computeCanonicalPayloadHash,
  computeWorkerEventBindingHash,
  PPE_ITEMS,
  type WorkerEventDeliveryContext,
} from '@smartsite/contracts';
import type { DataSource, EntityManager } from 'typeorm';
import { MAIN_AUTHORITY_SOURCES } from '../src/common/configuration/main-authority-sources.js';
import { AiObservationEventEntity } from '../src/database/entities/ai-observation-event.entity.js';
import {
  CameraStatus,
  EventProcessingStatus,
  ZoneRestrictionPolicy,
} from '../src/database/entities/enums.js';
import { ZoneEntryAssessmentRequestEntity } from '../src/database/entities/zone-entry-assessment-request.entity.js';
import { CameraConfigurationApplicationReceiptEntity } from '../src/database/entities/camera-worker-generation.entity.js';
import { TrackedEpisodeFrameQuery } from '../src/modules/safety/alerts/tracked-episode-frame-query.js';
import type { Mf06CandidateProfileReader } from '../src/modules/safety/assessments/mf06-candidate-metadata.service.js';
import { Mf06CandidateMetadataService } from '../src/modules/safety/assessments/mf06-candidate-metadata.service.js';
import {
  computeMf06InitialBinding,
  readSealedMf06TrackedFrame,
} from '../src/modules/safety/assessments/mf06-event-admission.js';
import { Mf06ClaimContextReader } from '../src/modules/safety/assessments/mf06-claim-context.reader.js';
import { bindMf06FaceInvocation } from '../src/modules/safety/assessments/mf06-face-binding.js';
import { Mf06FacePreparation } from '../src/modules/safety/assessments/mf06-face-preparation.js';
import { prepareMf06FaceMedia } from '../src/modules/safety/assessments/mf06-media-preparation.js';
import type { Mf06JobClaim } from '../src/modules/safety/assessments/mf06-job-lease.service.js';
import { inspectMf06StoredBinding } from '../src/modules/safety/assessments/mf06-request-context.js';
import { Mf06ZoneEntryAssessmentWorkPort } from '../src/modules/safety/assessments/mf06-zone-entry-assessment-work.port.js';
import type {
  SafetyFaceResolveInput,
  SafetyIdentityResolverPort,
} from '../src/modules/safety/assessments/safety-identity-resolver.port.js';
import {
  boxesOverlapPositiveArea,
  buildCompleteFramePersonRoster,
  selectFaceEligibleFromCompleteFrameRoster,
  selectFaceEligibleObservationSubject,
} from '../src/modules/safety/identity/face-subject-ownership.js';
import {
  selectObservationSubject,
  selectZoneEntrySubject,
} from '../src/modules/safety/identity/observation-identity-subject.js';
import { projectObservationSubjectRef } from '../src/modules/safety/identity/observation-identity-subject-ref.js';
import { cropSafetySubjectFrame } from '../src/modules/safety/identity/safety-subject-cropper.js';
import type { UserAuthGuard } from '../src/modules/auth/user-auth.guard.js';
import {
  MAIN_AUTHORITY_ARCHIVE_FORMAT,
  sealMainAuthorityArchive,
  type MainAuthorityArchiveContext,
} from '../src/modules/zones/main-authority-archive-codec.js';
import type { MainQualifiedAuthorityPrepared } from '../src/modules/zones/main-qualified-authority.reader.js';

type NormBox = {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  coordinateSpace: 'NORMALIZED_0_1';
};

type PersonSpec = {
  trackId: number;
  boundingBox?: NormBox;
};

const sha256 = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');

const box = (x1: number, y1: number, x2: number, y2: number): NormBox => ({
  x1,
  y1,
  x2,
  y2,
  coordinateSpace: 'NORMALIZED_0_1',
});

async function createSyntheticJpegFrame() {
  const bytes = await sharp({
    create: { width: 64, height: 64, channels: 3, background: { r: 24, g: 32, b: 40 } },
  })
    .jpeg({ quality: 95 })
    .toBuffer();
  return { bytes, sha256: sha256(bytes), width: 64, height: 64 };
}

function makeMf06Fixture(
  persons: [PersonSpec, PersonSpec],
  personIndex: 0 | 1,
  frameSha256: string,
  capturedAtIso = '2026-10-01T00:00:00Z',
) {
  const siteId = randomUUID();
  const cameraId = randomUUID();
  const cameraExternalId = `CAM-${cameraId}`;
  const eventId = randomUUID();
  const streamSessionId = randomUUID();
  const frameId = randomUUID();
  const region0 = randomUUID();
  const region1 = randomUUID();
  const zoneId = randomUUID();
  const requestId = randomUUID();
  const zoneObservationIndex = personIndex === 0 ? 2 : 3;
  const targetPerson = persons[personIndex]!;
  const targetRegionId = personIndex === 0 ? region0 : region1;
  const targetGeometryVersion = personIndex === 0 ? 3 : 5;

  const raw = {
    schemaVersion: '1.4.0' as const,
    eventId,
    cameraExternalId,
    streamSessionId,
    capturedAt: capturedAtIso,
    frameDimensions: { width: 64, height: 64 },
    observations: [
      {
        type: 'PERSON' as const,
        trackId: persons[0].trackId,
        ...(persons[0].boundingBox ? { boundingBox: persons[0].boundingBox } : {}),
      },
      {
        type: 'PERSON' as const,
        trackId: persons[1].trackId,
        ...(persons[1].boundingBox ? { boundingBox: persons[1].boundingBox } : {}),
      },
      {
        type: 'ZONE_ENTRY' as const,
        trackId: persons[0].trackId,
        regionId: region0,
        geometryVersion: 3,
      },
      {
        type: 'ZONE_ENTRY' as const,
        trackId: persons[1].trackId,
        regionId: region1,
        geometryVersion: 5,
      },
    ],
    evidence: [
      {
        kind: 'FRAME' as const,
        uri: `local://evidence/${streamSessionId}/1/${eventId}.jpg`,
        sha256: frameSha256,
      },
    ],
    framePartition: {
      frameId,
      sequenceNumber: '1',
      partIndex: 0,
      partCount: 1,
    },
  };

  const selectedZone = selectZoneEntrySubject(raw, zoneObservationIndex);
  if (!selectedZone.zoneEligible) {
    throw new Error(`Expected zone-eligible fixture: ${selectedZone.unavailableReason}`);
  }
  const bindingHash = computeMf06InitialBinding(eventId, selectedZone, null);

  const payloadHash = computeCanonicalPayloadHash(raw);
  const event = {
    eventId,
    payloadHash,
    cameraExternalId,
    resolvedCameraId: cameraId,
    streamSessionId,
    capturedAt: new Date(capturedAtIso),
    rawPayload: raw,
    processingStatus: EventProcessingStatus.PROCESSED,
  } as AiObservationEventEntity;

  const request = {
    requestId,
    eventId,
    payloadHash,
    personObservationIndex: personIndex,
    zoneObservationIndex,
    subjectBindingStatus: 'BOUND',
    trackId: targetPerson.trackId,
    siteId,
    cameraId,
    cameraExternalId,
    streamSessionId,
    regionId: targetRegionId,
    geometryVersion: targetGeometryVersion,
    zoneId,
    capturedAt: new Date(capturedAtIso),
    requestedPurpose: 'INITIAL_OBSERVATION_ASSESSMENT',
    requestRevision: 1,
    bindingHash,
    requestedAt: new Date('2026-10-01T00:01:00Z'),
  } as ZoneEntryAssessmentRequestEntity;

  const claim: Mf06JobClaim = {
    requestId,
    leaseToken: randomUUID(),
    headRevision: 2,
    attemptCount: 1,
    leaseExpiresAt: new Date(Date.now() + 300_000).toISOString(),
    deadlineAt: new Date(Date.now() + 600_000).toISOString(),
  };

  return {
    siteId,
    cameraId,
    cameraExternalId,
    regionId: targetRegionId,
    geometryVersion: targetGeometryVersion,
    zoneId,
    requestId,
    event,
    request,
    raw,
    claim,
  };
}

function createMf06Manager(
  request: ZoneEntryAssessmentRequestEntity,
  event: AiObservationEventEntity,
  claim: Mf06JobClaim,
  options: { admissionContext?: Record<string, unknown> | null } = {},
) {
  const manager = {
    queryRunner: { isTransactionActive: true },
    query: async (sql: string) => {
      if (sql.includes('SHOW transaction_isolation')) {
        return [{ transaction_isolation: 'serializable' }];
      }
      if (sql.includes('tables_present')) {
        return [{ schema_matches: true, tables_present: true }];
      }
      if (sql.includes('zone_entry_assessment_job')) {
        return [
          {
            request_id: claim.requestId,
            status: 'CLAIMED',
            lease_token: claim.leaseToken,
            head_revision: claim.headRevision,
            attempt_count: claim.attemptCount,
            lease_expires_at: claim.leaseExpiresAt,
            deadline_at: claim.deadlineAt,
            within_window: true,
          },
        ];
      }
      if (sql.includes('FROM site WHERE id')) {
        return [{ id: request.siteId }];
      }
      if (sql.includes('authority_captured_at')) {
        return [{ authority_captured_at: null }];
      }
      if (
        sql.includes('SET TRANSACTION READ ONLY') ||
        sql.includes('SET LOCAL') ||
        sql.includes('LOCK TABLE') ||
        sql.includes('set_config') ||
        sql.includes('SAVEPOINT') ||
        sql.includes('RELEASE SAVEPOINT') ||
        sql.includes('ROLLBACK TO SAVEPOINT')
      ) {
        return [];
      }
      return [];
    },
    getRepository: (entity: unknown) => {
      if (entity === ZoneEntryAssessmentRequestEntity) {
        return {
          findOne: async () => request,
          findOneBy: async () => request,
        };
      }
      if (entity === AiObservationEventEntity) {
        return {
          findOne: async () => event,
          findOneBy: async () => event,
          createQueryBuilder: () => {
            const qb = {
              select: () => qb,
              where: () => qb,
              getRawOne: async () => ({
                admission_context: options.admissionContext ?? null,
              }),
            };
            return qb;
          },
        };
      }
      return {
        findOne: async () => null,
        findOneBy: async () => null,
      };
    },
  };
  return manager as unknown as EntityManager;
}

function createMf06Db(
  request: ZoneEntryAssessmentRequestEntity,
  event: AiObservationEventEntity,
  claim: Mf06JobClaim,
) {
  const manager = createMf06Manager(request, event, claim);
  const db = {
    driver: { schema: 'public' },
    transaction: async (_isolation: string, fn: (m: EntityManager) => Promise<unknown>) =>
      fn(manager),
  };
  return { db: db as unknown as DataSource, manager };
}

function buildProhibitedArchive(
  f: ReturnType<typeof makeMf06Fixture>,
  authorityContext: MainAuthorityArchiveContext,
  epochId: string,
): MainQualifiedAuthorityPrepared {
  const manifestHash = '1'.repeat(64);
  const registryHash = '2'.repeat(64);
  const snapshotHash = '3'.repeat(64);
  const baselineCapturedAt = '2026-09-30T00:00:00.000000Z';
  const payload = {
    version: MAIN_AUTHORITY_ARCHIVE_FORMAT,
    context: {
      siteId: authorityContext.siteId,
      zoneId: authorityContext.zoneId,
      workerId: authorityContext.workerId,
      capturedAt: authorityContext.capturedAt,
      purpose: authorityContext.purpose,
    },
    archivedAt: '2026-10-01T00:00:01.000000Z',
    baseline: {
      epochId,
      capturedAt: baselineCapturedAt,
      declaredWriterManifestHash: manifestHash,
      sourceRegistryHash: registryHash,
      snapshotHash,
    },
    sources: MAIN_AUTHORITY_SOURCES.map(([sourceKind, tableName, fields]) => {
      if (sourceKind === 'SITE') {
        return {
          sourceKind,
          tableName,
          fields: [...fields],
          rows: [{ id: f.siteId, access_policy_version: 1 }],
        };
      }
      if (sourceKind === 'ZONE_POLICY') {
        return {
          sourceKind,
          tableName,
          fields: [...fields],
          rows: [
            {
              id: f.zoneId,
              site_id: f.siteId,
              restriction_policy: ZoneRestrictionPolicy.PROHIBITED_FOR_ALL,
              required_ppe: [...PPE_ITEMS],
              configuration_locked: true,
            },
          ],
        };
      }
      if (sourceKind === 'CAMERA') {
        return {
          sourceKind,
          tableName,
          fields: [...fields],
          rows: [
            {
              id: f.cameraId,
              site_id: f.siteId,
              external_id: f.cameraExternalId,
              status: CameraStatus.ACTIVE,
              configuration_version: 1,
            },
          ],
        };
      }
      if (sourceKind === 'REGION') {
        return {
          sourceKind,
          tableName,
          fields: [...fields],
          rows: [
            {
              id: f.regionId,
              camera_id: f.cameraId,
              zone_id: f.zoneId,
              polygon: [
                [0, 0],
                [1, 0],
                [1, 1],
              ],
              coordinate_space: 'NORMALIZED_0_1' as const,
              version: f.geometryVersion,
              is_active: true,
            },
          ],
        };
      }
      return { sourceKind, tableName, fields: [...fields], rows: [] };
    }),
  };

  const sealed = sealMainAuthorityArchive(payload, authorityContext);
  if (sealed.status !== 'VALID') throw new Error(`Invalid archive: ${sealed.reason}`);
  return {
    status: 'QUALIFIED',
    archive: sealed.archive,
    epochId,
    epochState: 'READY',
    activatedAt: baselineCapturedAt,
    gappedAt: null,
    closedAt: null,
    witnessConfirmedAt: baselineCapturedAt,
    manifestSha256: manifestHash,
    releaseCommit: 'd3f74d2',
    sourceRegistryHash: registryHash,
    provenance: 'OPERATIONAL_REVIEWED',
    operationalAuthorityCoverageEstablished: false,
    syntheticCutoverMechanicsVerified: false,
    identityEstablished: false,
  };
}

function makeTracked180Fixture(
  persons: [PersonSpec, PersonSpec],
  personIndex: 0 | 1,
  frameSha256: string,
) {
  const siteId = randomUUID();
  const cameraId = randomUUID();
  const cameraExternalId = `CAM-${cameraId}`;
  const eventId = randomUUID();
  const streamSessionId = randomUUID();
  const generationId = randomUUID();
  const receiptCommandId = randomUUID();
  const frameId = randomUUID();
  const episodeId = randomUUID();
  const alertId = randomUUID();
  const seg0 = randomUUID();
  const seg1 = randomUUID();
  const segmentId = personIndex === 0 ? seg0 : seg1;
  const sequence = '9007199254740993';
  const capturedAt = '2026-10-01T00:00:00.000Z';
  const routeEpoch = randomUUID();

  const cameraPpePolicy = { mode: 'EXPLICIT' as const, requiredPpe: ['HARD_HAT' as const] };
  const bundleSha256 = computeCanonicalPayloadHash({
    schemaVersion: '2.1.0',
    cameraId,
    cameraExternalId,
    configurationVersion: 1,
    viewRevision: 1,
    issuedAt: capturedAt,
    cameraPpePolicy,
    regions: [],
  });
  const scopeSha256 = computeCanonicalPayloadHash({
    siteId: siteId.toLowerCase(),
    cameraId: cameraId.toLowerCase(),
    workerGenerationId: generationId.toLowerCase(),
    streamSessionId: streamSessionId.toLowerCase(),
    configurationVersion: 1,
    viewRevision: 1,
    bundleSha256,
    profileSha256: 'a'.repeat(64),
    sourceKind: 'LIVE',
  });

  const rawPayload = {
    eventId,
    schemaVersion: '1.8.0' as const,
    cameraExternalId,
    streamSessionId,
    capturedAt,
    frameDimensions: { width: 64, height: 64 },
    framePartition: {
      frameId,
      sequenceNumber: sequence,
      partIndex: 0,
      partCount: 1,
    },
    observations: [
      {
        type: 'PERSON' as const,
        trackId: persons[0].trackId,
        ...(persons[0].boundingBox ? { boundingBox: persons[0].boundingBox } : {}),
      },
      {
        type: 'PERSON' as const,
        trackId: persons[1].trackId,
        ...(persons[1].boundingBox ? { boundingBox: persons[1].boundingBox } : {}),
      },
      {
        type: 'PPE' as const,
        trackId: persons[personIndex]!.trackId,
        scope: 'CAMERA' as const,
        ppeItem: 'HARD_HAT' as const,
        status: 'MISSING' as const,
      },
    ],
    evidence: [
      {
        kind: 'FRAME' as const,
        uri: `local://evidence/${streamSessionId}/${sequence}/${eventId}.jpg`,
        sha256: frameSha256,
      },
    ],
    continuity: {
      schemaVersion: '1.0.0' as const,
      profileSha256: 'a'.repeat(64),
      coverage: { status: 'COMPLETE' as const },
      subjects: [
        {
          personObservationIndex: 0,
          segmentId: seg0,
          link: { kind: 'START' as const, reason: 'INITIAL' as const },
        },
        {
          personObservationIndex: 1,
          segmentId: seg1,
          link: { kind: 'START' as const, reason: 'INITIAL' as const },
        },
      ],
      retiredSegments: [],
    },
  };

  const payloadHash = computeCanonicalPayloadHash(rawPayload);
  const deliveryContext: WorkerEventDeliveryContext = {
    schemaVersion: '1.0.0',
    cameraId,
    workerGenerationId: generationId,
    streamSessionId,
    configurationVersion: 1,
    viewRevision: 1,
    bundleSha256,
    receiptCommandId,
    sourceKind: 'LIVE',
  };
  const bindingHash = computeWorkerEventBindingHash(payloadHash, deliveryContext);

  const mappingRow = {
    alertId,
    alertType: 'PPE_VIOLATION',
    subtype: 'PPE_HARD_HAT_MISSING',
    alertStatus: 'OPEN',
    alertRevision: 1,
    zoneId: null,
    eventId,
    payloadHash,
    sequence,
    partIndex: 0,
    partCount: 1,
    frameId,
    capturedAt: new Date(capturedAt),
    personIndex,
    rawPayload,
    cameraId,
    generationId,
    sessionId: streamSessionId,
    scopeSha256,
    routeMode: 'EPISODE_TRACKED',
    routeEpoch,
    state: 'SEALED',
    admission: {
      schemaVersion: '1.0.0',
      classification: 'LIVE',
      context: deliveryContext,
      bindingHash,
      admittedAt: capturedAt,
    },
  };

  const sealedRow = {
    eventId,
    payloadHash,
    rawPayload,
    capturedAt: new Date(capturedAt),
    cameraExternalId,
    resolvedCameraId: cameraId,
    streamSessionId,
    admissionContext: mappingRow.admission,
    siteId,
    generationId,
    frameId,
    sequence,
    partIndex: 0,
    partCount: 1,
    state: 'SEALED',
    scope: scopeSha256,
    routeMode: 'EPISODE_TRACKED',
    routeEpoch,
    result: {
      kind: 'ADMITTED_TRACKED_FRAME',
      scopeSha256,
      sequenceNumber: sequence,
    },
    hasReceipt: true,
  };

  const recordedSqls: string[] = [];
  const db = {
    driver: { options: { type: 'postgres' }, schema: 'public' },
    transaction: async (_isolation: string, fn: (m: EntityManager) => Promise<unknown>) => {
      const manager = {
        queryRunner: { isTransactionActive: true, isReleased: false },
        connection: { driver: { options: { type: 'postgres' }, schema: 'public' } },
        query: async (sql: string) => {
          recordedSqls.push(sql);
          if (/FROM safety_episode\s+WHERE id=\$1\b/.test(sql)) {
            return [
              {
                id: episodeId,
                siteId,
                cameraId,
                segmentId,
                scopeSha256,
                contentRevision: 1,
                firstObservedAt: capturedAt,
                lastObservedAt: capturedAt,
                collectionState: 'OPEN',
              },
            ];
          }
          if (sql.includes('i.current_decision_id IS NOT NULL')) {
            return [];
          }
          if (sql.includes('FROM safety_alert a')) {
            return [mappingRow];
          }
          if (sql.includes('FROM ai_observation_event original JOIN ai_observation_event p')) {
            return [sealedRow];
          }
          if (sql.includes('SELECT c.safety_route_epoch AS epoch FROM ai_observation_event c')) {
            return [{ epoch: routeEpoch }];
          }
          if (sql.includes('SELECT EXISTS(SELECT 1 FROM alert_detection_mapping m')) {
            return [{ bad: false }];
          }
          if (sql.includes('FROM camera_configuration_bundle h')) {
            return [
              {
                wire_schema: '2.1.0',
                issued_at: new Date(capturedAt),
                camera_policy: cameraPpePolicy,
              },
            ];
          }
          if (sql.includes('FROM camera_configuration_bundle_region b')) {
            return [];
          }
          return [];
        },
      } as unknown as EntityManager;
      return fn(manager);
    },
  } as unknown as DataSource;

  return { siteId, episodeId, db, recordedSqls };
}

async function runMf06PrepareScenario(persons: [PersonSpec, PersonSpec], personIndex: 0 | 1) {
  const frame = await createSyntheticJpegFrame();
  const profileRevision = randomUUID();
  const profileReferenceHash = sha256('profile-ref');
  const f = makeMf06Fixture(persons, personIndex, frame.sha256);
  const { db } = createMf06Db(f.request, f.event, f.claim);
  const contexts = new Mf06ClaimContextReader(db);

  let candidateCalls = 0;
  let resolverCalls = 0;
  let privateReaderCalls = 0;

  const candidates = {
    readForSafety: async () => {
      candidateCalls++;
      return {
        status: 'AVAILABLE' as const,
        modelVersion: 'face-v1',
        candidates: [
          {
            profileReferenceHash,
            profileRevision,
            encryptedTemplate: 'enc:synthetic',
          },
        ],
      };
    },
  };

  const resolver: SafetyIdentityResolverPort = {
    resolve: async (input: SafetyFaceResolveInput) => {
      resolverCalls++;
      return {
        ...input.invocation,
        state: 'CANDIDATE',
        provenance: 'TRUSTED_SERVICE',
        profileReferenceHash,
        profileRevision,
      };
    },
  };

  const preparation = new Mf06FacePreparation(
    contexts,
    candidates,
    resolver,
    '/unused-evidence-root',
    'face-v1',
    async () => {
      privateReaderCalls++;
      return frame.bytes;
    },
  );

  const result = await preparation.prepare(f.claim, new AbortController().signal);
  return { result, candidateCalls, resolverCalls, privateReaderCalls };
}

async function runMf06RevalidateScenario(persons: [PersonSpec, PersonSpec], personIndex: 0 | 1) {
  const frame = await createSyntheticJpegFrame();
  const profileRevision = randomUUID();
  const profileId = randomUUID();
  const consentId = randomUUID();
  const workerId = randomUUID();
  const profileReferenceHash = sha256('profile-ref-final');

  const f = makeMf06Fixture(persons, personIndex, frame.sha256);
  const { db, manager } = createMf06Db(f.request, f.event, f.claim);
  const contexts = new Mf06ClaimContextReader(db);
  const claimContext = await contexts.readForClaim(f.claim, new AbortController().signal);
  assert.equal(claimContext.status, 'MATCHED');
  if (claimContext.status !== 'MATCHED') throw new Error('Expected matched context');

  const crop = await cropSafetySubjectFrame(frame, claimContext.subject!, {
    maxFrameBytes: 1024 * 1024,
    maxFramePixels: 4096 * 4096,
    maxCropBytes: 1024 * 1024,
  });
  const binding = bindMf06FaceInvocation(claimContext, crop, randomUUID(), 'face-v1');
  assert.equal(binding.state, 'BOUND_UNATTESTED');
  if (binding.state !== 'BOUND_UNATTESTED') throw new Error('Expected bound invocation');

  const response = {
    ...binding.invocation,
    state: 'CANDIDATE' as const,
    provenance: 'TRUSTED_SERVICE' as const,
    profileReferenceHash,
    profileRevision,
  };

  let profileCalls = 0;
  const profiles: Mf06CandidateProfileReader = {
    findCurrentForSafety: async () => {
      profileCalls++;
      return {
        state: 'ELIGIBLE_METADATA',
        workerId,
        siteId: f.siteId,
        profileId,
        profileRevision,
        consentId,
      };
    },
  };

  const service = new Mf06CandidateMetadataService(profiles, 'TRUSTED_SERVICE');
  const result = await service.revalidate(manager, f.siteId, f.requestId, binding, crop, response);
  return { result, profileCalls };
}

async function runTrackedAutomaticScenario(persons: [PersonSpec, PersonSpec], personIndex: 0 | 1) {
  const frame = await createSyntheticJpegFrame();
  const signal = new AbortController().signal;
  const f = makeTracked180Fixture(persons, personIndex, frame.sha256);
  let subjectReaderCalls = 0;
  const query = new TrackedEpisodeFrameQuery(
    f.db,
    {} as UserAuthGuard,
    '/unused-evidence-root',
    async () => ({ bytes: frame.bytes, fileName: 'frame.jpg', sha256: frame.sha256 }),
    async (_root, reference, subject) => {
      subjectReaderCalls++;
      return cropSafetySubjectFrame({ ...frame, sha256: reference.sha256 }, subject, {
        maxFrameBytes: 1024 * 1024,
        maxFramePixels: 4096 * 4096,
        maxCropBytes: 1024 * 1024,
      });
    },
  );

  const prepared = await query.prepareAutomaticFace(f.siteId, f.episodeId, 'SAFETY_MF05', signal);
  const sourceCheck = await f.db.transaction('REPEATABLE READ', (m) =>
    query.automaticFaceSource(m, f.siteId, f.episodeId, 'SAFETY_MF05'),
  );
  return { prepared, sourceCheck, subjectReaderCalls };
}

describe('Face subject ownership guard (Task 1 baselines & RED)', () => {
  it('GREEN baseline: MF06 preparation allows disjoint (both subjects) and edge-touching pairs, and already blocks duplicate trackId', async () => {
    for (const personIndex of [0, 1] as const) {
      const disjoint = await runMf06PrepareScenario(
        [
          { trackId: 10, boundingBox: box(0.05, 0.1, 0.35, 0.9) },
          { trackId: 20, boundingBox: box(0.6, 0.1, 0.9, 0.9) },
        ],
        personIndex,
      );
      assert.equal(disjoint.result.state, 'PREPARED_UNATTESTED');
      assert.equal(disjoint.privateReaderCalls, 1);
      assert.equal(disjoint.candidateCalls, 1);
      assert.equal(disjoint.resolverCalls, 1);
    }

    const verticalTouch = await runMf06PrepareScenario(
      [
        { trackId: 10, boundingBox: box(0.1, 0.1, 0.4, 0.9) },
        { trackId: 20, boundingBox: box(0.4, 0.1, 0.8, 0.9) },
      ],
      0,
    );
    assert.equal(verticalTouch.result.state, 'PREPARED_UNATTESTED');
    assert.equal(verticalTouch.resolverCalls, 1);

    const horizontalTouch = await runMf06PrepareScenario(
      [
        { trackId: 10, boundingBox: box(0.1, 0.1, 0.4, 0.5) },
        { trackId: 20, boundingBox: box(0.1, 0.5, 0.4, 0.9) },
      ],
      1,
    );
    assert.equal(horizontalTouch.result.state, 'PREPARED_UNATTESTED');
    assert.equal(horizontalTouch.resolverCalls, 1);

    const duplicateTrack = await runMf06PrepareScenario(
      [
        { trackId: 10, boundingBox: box(0.05, 0.1, 0.35, 0.9) },
        { trackId: 10, boundingBox: box(0.6, 0.1, 0.9, 0.9) },
      ],
      0,
    );
    assert.equal(duplicateTrack.result.state, 'UNAVAILABLE');
    assert.equal(duplicateTrack.privateReaderCalls, 0);
    assert.equal(duplicateTrack.candidateCalls, 0);
    assert.equal(duplicateTrack.resolverCalls, 0);

    // Inverted sibling boxes (x1 >= x2) are already rejected upstream by geometry-validator.ts.
    const invertedSiblingUpstream = await runMf06PrepareScenario(
      [
        { trackId: 10, boundingBox: box(0.05, 0.1, 0.35, 0.9) },
        { trackId: 20, boundingBox: box(0.8, 0.1, 0.5, 0.9) },
      ],
      0,
    );
    assert.equal(invertedSiblingUpstream.result.state, 'UNAVAILABLE');
    assert.equal(invertedSiblingUpstream.privateReaderCalls, 0);
    assert.equal(invertedSiblingUpstream.candidateCalls, 0);
    assert.equal(invertedSiblingUpstream.resolverCalls, 0);
  });

  it('GREEN regression: MF06 preparation blocks overlapping distinct PERSON tracks symmetrically without media/candidate/resolver calls', async () => {
    for (const personIndex of [0, 1] as const) {
      const overlap = await runMf06PrepareScenario(
        [
          { trackId: 10, boundingBox: box(0.1, 0.1, 0.5, 0.9) },
          { trackId: 20, boundingBox: box(0.3, 0.1, 0.7, 0.9) },
        ],
        personIndex,
      );
      assert.deepEqual(overlap.result, { state: 'UNAVAILABLE', reason: 'IDENTITY_UNAVAILABLE' });
      assert.equal(overlap.privateReaderCalls, 0);
      assert.equal(overlap.candidateCalls, 0);
      assert.equal(overlap.resolverCalls, 0);
    }
  });

  it('GREEN regression: MF06 preparation fails closed on non-schema-rejected missing sibling PERSON bbox', async () => {
    // Inverted x1 >= x2 is already caught by contracts validateGeometries upstream; missing sibling bbox slips through v1.4 schema.
    const missingBoxSibling = await runMf06PrepareScenario(
      [{ trackId: 10, boundingBox: box(0.05, 0.1, 0.35, 0.9) }, { trackId: 20 }],
      0,
    );
    assert.deepEqual(missingBoxSibling.result, {
      state: 'UNAVAILABLE',
      reason: 'IDENTITY_UNAVAILABLE',
    });
    assert.equal(missingBoxSibling.privateReaderCalls, 0);
    assert.equal(missingBoxSibling.candidateCalls, 0);
    assert.equal(missingBoxSibling.resolverCalls, 0);
  });

  it('GREEN baseline: MF06 candidate metadata finalization allows disjoint and edge-touching pairs', async () => {
    const disjoint = await runMf06RevalidateScenario(
      [
        { trackId: 10, boundingBox: box(0.05, 0.1, 0.35, 0.9) },
        { trackId: 20, boundingBox: box(0.6, 0.1, 0.9, 0.9) },
      ],
      1,
    );
    assert.equal(disjoint.result.state, 'ELIGIBLE_PROFILE_METADATA');
    assert.equal(disjoint.profileCalls, 1);

    const touching = await runMf06RevalidateScenario(
      [
        { trackId: 10, boundingBox: box(0.1, 0.1, 0.4, 0.9) },
        { trackId: 20, boundingBox: box(0.4, 0.1, 0.8, 0.9) },
      ],
      0,
    );
    assert.equal(touching.result.state, 'ELIGIBLE_PROFILE_METADATA');
    assert.equal(touching.profileCalls, 1);
  });

  it('GREEN regression: MF06 candidate metadata finalization rejects overlapping distinct PERSON boxes symmetrically before profile lookup', async () => {
    for (const personIndex of [0, 1] as const) {
      const overlap = await runMf06RevalidateScenario(
        [
          { trackId: 10, boundingBox: box(0.1, 0.1, 0.5, 0.9) },
          { trackId: 20, boundingBox: box(0.3, 0.1, 0.7, 0.9) },
        ],
        personIndex,
      );
      assert.deepEqual(overlap.result, { state: 'UNAVAILABLE', reason: 'IDENTITY_UNAVAILABLE' });
      assert.equal(overlap.profileCalls, 0);
    }
  });

  it('GREEN regression: MF06 candidate metadata finalization rejects non-schema-rejected missing sibling PERSON bbox before profile lookup', async () => {
    // Inverted x1 >= x2 is already rejected by geometry-validator upstream; missing sibling bbox slips through v1.4 schema.
    const missingBoxSibling = await runMf06RevalidateScenario(
      [{ trackId: 10, boundingBox: box(0.05, 0.1, 0.35, 0.9) }, { trackId: 20 }],
      0,
    );
    assert.deepEqual(missingBoxSibling.result, {
      state: 'UNAVAILABLE',
      reason: 'IDENTITY_UNAVAILABLE',
    });
    assert.equal(missingBoxSibling.profileCalls, 0);
  });

  it('GREEN baseline: TrackedEpisodeFrameQuery automatic Face allows disjoint (both subjects) and edge-touching pairs, and blocks duplicate trackId', async () => {
    for (const personIndex of [0, 1] as const) {
      const disjoint = await runTrackedAutomaticScenario(
        [
          { trackId: 10, boundingBox: box(0.05, 0.1, 0.35, 0.9) },
          { trackId: 20, boundingBox: box(0.6, 0.1, 0.9, 0.9) },
        ],
        personIndex,
      );
      assert.equal(disjoint.prepared.state, 'READY');
      assert.equal(disjoint.sourceCheck.state, 'READY');
      assert.equal(disjoint.subjectReaderCalls, 1);
    }

    const verticalTouch = await runTrackedAutomaticScenario(
      [
        { trackId: 10, boundingBox: box(0.1, 0.1, 0.4, 0.9) },
        { trackId: 20, boundingBox: box(0.4, 0.1, 0.8, 0.9) },
      ],
      0,
    );
    assert.equal(verticalTouch.prepared.state, 'READY');
    assert.equal(verticalTouch.subjectReaderCalls, 1);

    const horizontalTouch = await runTrackedAutomaticScenario(
      [
        { trackId: 10, boundingBox: box(0.1, 0.1, 0.4, 0.5) },
        { trackId: 20, boundingBox: box(0.1, 0.5, 0.4, 0.9) },
      ],
      1,
    );
    assert.equal(horizontalTouch.prepared.state, 'READY');
    assert.equal(horizontalTouch.subjectReaderCalls, 1);

    // Tracked 1.8.0 duplicate trackId is already rejected upstream by isStoredTrackedPayloadValid in qualify.
    await assert.rejects(() =>
      runTrackedAutomaticScenario(
        [
          { trackId: 10, boundingBox: box(0.05, 0.1, 0.35, 0.9) },
          { trackId: 10, boundingBox: box(0.6, 0.1, 0.9, 0.9) },
        ],
        0,
      ),
    );
  });

  it('GREEN regression: TrackedEpisodeFrameQuery automatic Face rejects overlapping distinct PERSON tracks symmetrically without crop reads', async () => {
    for (const personIndex of [0, 1] as const) {
      const overlap = await runTrackedAutomaticScenario(
        [
          { trackId: 10, boundingBox: box(0.1, 0.1, 0.5, 0.9) },
          { trackId: 20, boundingBox: box(0.3, 0.1, 0.7, 0.9) },
        ],
        personIndex,
      );
      assert.equal(overlap.prepared.state, 'UNAVAILABLE');
      assert.equal(overlap.sourceCheck.state, 'UNAVAILABLE');
      assert.equal(overlap.subjectReaderCalls, 0);
    }
  });

  it('GREEN regression: TrackedEpisodeFrameQuery automatic Face rejects non-schema-rejected missing sibling PERSON bbox without crop reads', async () => {
    // Inverted x1 >= x2 is already rejected by contracts validateGeometries upstream; missing sibling bbox slips through v1.8 schema.
    const missingBoxSibling = await runTrackedAutomaticScenario(
      [{ trackId: 10, boundingBox: box(0.05, 0.1, 0.35, 0.9) }, { trackId: 20 }],
      0,
    );
    assert.equal(missingBoxSibling.prepared.state, 'UNAVAILABLE');
    assert.equal(missingBoxSibling.sourceCheck.state, 'UNAVAILABLE');
    assert.equal(missingBoxSibling.subjectReaderCalls, 0);
  });

  it('GREEN preservation: generic helpers, generic cropper, and PROHIBITED_FOR_ALL Zone decisions keep working when tracks overlap', async () => {
    const frame = await createSyntheticJpegFrame();
    const overlapping: [PersonSpec, PersonSpec] = [
      { trackId: 10, boundingBox: box(0.1, 0.1, 0.5, 0.9) },
      { trackId: 20, boundingBox: box(0.3, 0.1, 0.7, 0.9) },
    ];
    const f = makeMf06Fixture(overlapping, 0, frame.sha256);

    assert.equal(selectObservationSubject(f.raw, 0).eligible, true);
    assert.equal(selectObservationSubject(f.raw, 1).eligible, true);
    assert.equal(selectZoneEntrySubject(f.raw, 2).zoneEligible, true);
    assert.equal(selectZoneEntrySubject(f.raw, 3).zoneEligible, true);

    const stored = inspectMf06StoredBinding(f.request, f.event);
    assert.equal(stored.status, 'MATCHED');

    const subject = projectObservationSubjectRef({
      eventId: f.event.eventId,
      personObservationIndex: 0,
      payloadHash: f.event.payloadHash,
      cameraId: f.cameraId,
      cameraExternalId: f.cameraExternalId,
      streamSessionId: f.raw.streamSessionId,
      capturedAt: f.raw.capturedAt,
      trackId: 10,
      personBoundingBox: overlapping[0].boundingBox,
    });
    assert.ok(subject);
    const crop = await cropSafetySubjectFrame(frame, subject, {
      maxFrameBytes: 1024 * 1024,
      maxFramePixels: 4096 * 4096,
      maxCropBytes: 1024 * 1024,
    });
    assert.ok(crop.bytes.length > 0);
    assert.equal(crop.frameSha256, frame.sha256);

    const { db } = createMf06Db(f.request, f.event, f.claim);
    const contexts = new Mf06ClaimContextReader(db);
    let authorityPrepareCalls = 0;
    let facePrepareCalls = 0;
    const epochId = randomUUID();
    const workPort = new Mf06ZoneEntryAssessmentWorkPort(
      db,
      contexts,
      {
        prepareForEvent: async (authorityContext) => {
          authorityPrepareCalls++;
          return buildProhibitedArchive(f, authorityContext, epochId);
        },
        revalidate: async (_manager, authorityContext) =>
          buildProhibitedArchive(f, authorityContext, epochId),
      },
      {
        prepare: async () => {
          facePrepareCalls++;
          throw new Error('Face preparation must not be invoked for PROHIBITED_FOR_ALL');
        },
      },
      {
        revalidate: async () => {
          throw new Error('Candidate revalidation must not be invoked for PROHIBITED_FOR_ALL');
        },
      },
      {
        finalizeInTransaction: async () => ({
          state: 'RECORDED',
          assessment: { assessmentId: randomUUID() } as never,
        }),
      },
    );

    const preparedHandle = await workPort.prepare(f.claim, new AbortController().signal);
    assert.ok(preparedHandle && typeof preparedHandle === 'object');
    assert.equal(authorityPrepareCalls, 1);
    assert.equal(facePrepareCalls, 0);
  });

  it('GREEN unit: selectFaceEligibleObservationSubject handles corner touching, full containment, duplicate non-selected siblings, and malformed siblings directly', () => {
    assert.equal(boxesOverlapPositiveArea(box(0.1, 0.1, 0.4, 0.4), box(0.4, 0.4, 0.8, 0.8)), false);
    assert.equal(boxesOverlapPositiveArea(box(0.1, 0.1, 0.8, 0.9), box(0.2, 0.2, 0.4, 0.5)), true);

    const makeRaw = (observations: unknown[]) => ({ observations });

    const cornerTouch = makeRaw([
      { type: 'PERSON', trackId: 10, boundingBox: box(0.1, 0.1, 0.4, 0.4) },
      { type: 'PERSON', trackId: 20, boundingBox: box(0.4, 0.4, 0.8, 0.8) },
    ]);
    assert.equal(selectFaceEligibleObservationSubject(cornerTouch, 0).eligible, true);
    assert.equal(selectFaceEligibleObservationSubject(cornerTouch, 1).eligible, true);

    const containment = makeRaw([
      { type: 'PERSON', trackId: 10, boundingBox: box(0.1, 0.1, 0.8, 0.9) },
      { type: 'PERSON', trackId: 20, boundingBox: box(0.2, 0.2, 0.4, 0.5) },
    ]);
    assert.deepEqual(selectFaceEligibleObservationSubject(containment, 0), {
      eligible: false,
      personObservationIndex: 0,
      trackId: 10,
      unavailableReason: 'OVERLAPPING_PERSON_BOX',
    });
    assert.deepEqual(selectFaceEligibleObservationSubject(containment, 1), {
      eligible: false,
      personObservationIndex: 1,
      trackId: 20,
      unavailableReason: 'OVERLAPPING_PERSON_BOX',
    });

    const duplicateNonSelected = makeRaw([
      { type: 'PERSON', trackId: 10, boundingBox: box(0.05, 0.1, 0.25, 0.9) },
      { type: 'PERSON', trackId: 20, boundingBox: box(0.35, 0.1, 0.55, 0.9) },
      { type: 'PERSON', trackId: 20, boundingBox: box(0.65, 0.1, 0.85, 0.9) },
    ]);
    assert.equal(selectFaceEligibleObservationSubject(duplicateNonSelected, 0).eligible, false);

    const invalidBoxes: NormBox[] = [
      box(0.8, 0.1, 0.5, 0.9),
      box(0.5, 0.8, 0.7, 0.4),
      box(0.5, 0.1, 1.1, 0.9),
      box(-0.1, 0.1, 0.5, 0.9),
      box(Number.NaN, 0.1, 0.7, 0.9),
    ];
    for (const badBox of invalidBoxes) {
      const invalidSibling = makeRaw([
        { type: 'PERSON', trackId: 10, boundingBox: box(0.05, 0.1, 0.25, 0.9) },
        { type: 'PERSON', trackId: 20, boundingBox: badBox },
      ]);
      assert.deepEqual(selectFaceEligibleObservationSubject(invalidSibling, 0), {
        eligible: false,
        personObservationIndex: 0,
        trackId: 10,
        unavailableReason: 'SIBLING_PERSON_INVALID',
      });
    }

    const nullSibling = makeRaw([
      { type: 'PERSON', trackId: 10, boundingBox: box(0.05, 0.1, 0.25, 0.9) },
      null,
    ]);
    assert.deepEqual(selectFaceEligibleObservationSubject(nullSibling, 0), {
      eligible: false,
      personObservationIndex: 0,
      trackId: 10,
      unavailableReason: 'SIBLING_PERSON_INVALID',
    });
  });

  it('GREEN security: prepareMf06FaceMedia fails closed when eligibility is false/omitted and Mf06CandidateMetadataService never trusts forged context', async () => {
    const frame = await createSyntheticJpegFrame();
    const profileRevision = randomUUID();
    const profileId = randomUUID();
    const consentId = randomUUID();
    const workerId = randomUUID();
    const profileReferenceHash = sha256('profile-ref-tamper');
    const overlapping: [PersonSpec, PersonSpec] = [
      { trackId: 10, boundingBox: box(0.1, 0.1, 0.5, 0.9) },
      { trackId: 20, boundingBox: box(0.3, 0.1, 0.7, 0.9) },
    ];
    const f = makeMf06Fixture(overlapping, 0, frame.sha256);
    const { db, manager } = createMf06Db(f.request, f.event, f.claim);
    const contexts = new Mf06ClaimContextReader(db);
    const actualContext = await contexts.readForClaim(f.claim, new AbortController().signal);
    assert.equal(actualContext.status, 'MATCHED');
    if (actualContext.status !== 'MATCHED') return;
    assert.equal(actualContext.faceSubjectEligible, false);

    // Direct prepareMf06FaceMedia must reject false or omitted faceSubjectEligible without invoking reader.
    let readerCalls = 0;
    const falseMedia = await prepareMf06FaceMedia(
      actualContext,
      '/unused-root',
      randomUUID(),
      'face-v1',
      new AbortController().signal,
      async () => {
        readerCalls++;
        return frame.bytes;
      },
    );
    assert.deepEqual(falseMedia, { state: 'UNAVAILABLE', reason: 'INVALID_BINDING' });

    const omittedFlagContext = { ...actualContext };
    Reflect.deleteProperty(omittedFlagContext, 'faceSubjectEligible');
    const omittedMedia = await prepareMf06FaceMedia(
      omittedFlagContext,
      '/unused-root',
      randomUUID(),
      'face-v1',
      new AbortController().signal,
      async () => {
        readerCalls++;
        return frame.bytes;
      },
    );
    assert.deepEqual(omittedMedia, { state: 'UNAVAILABLE', reason: 'INVALID_BINDING' });
    assert.equal(readerCalls, 0);

    // Even if a forged matched context claims faceSubjectEligible=true, SERIALIZABLE finalization must re-read locked rawPayload and reject.
    const crop = await cropSafetySubjectFrame(frame, actualContext.subject!, {
      maxFrameBytes: 1024 * 1024,
      maxFramePixels: 4096 * 4096,
      maxCropBytes: 1024 * 1024,
    });
    const forgedContext = { ...actualContext, faceSubjectEligible: true };
    const binding = bindMf06FaceInvocation(forgedContext, crop, randomUUID(), 'face-v1');
    assert.equal(binding.state, 'BOUND_UNATTESTED');
    if (binding.state !== 'BOUND_UNATTESTED') return;

    const response = {
      ...binding.invocation,
      state: 'CANDIDATE' as const,
      provenance: 'TRUSTED_SERVICE' as const,
      profileReferenceHash,
      profileRevision,
    };

    let profileCalls = 0;
    const service = new Mf06CandidateMetadataService(
      {
        findCurrentForSafety: async () => {
          profileCalls++;
          return {
            state: 'ELIGIBLE_METADATA',
            workerId,
            siteId: f.siteId,
            profileId,
            profileRevision,
            consentId,
          };
        },
      },
      'TRUSTED_SERVICE',
    );
    const finalResult = await service.revalidate(
      manager,
      f.siteId,
      f.requestId,
      binding,
      crop,
      response,
    );
    assert.deepEqual(finalResult, { state: 'UNAVAILABLE', reason: 'IDENTITY_UNAVAILABLE' });
    assert.equal(profileCalls, 0);
  });

  it('GREEN multi-part & legacy rules: 1.3.0 retains single-frame behavior while malformed or legacy 1.4.0 partCount > 1 fail closed', async () => {
    const frame = await createSyntheticJpegFrame();

    // Malformed framePartition and omitted partition on partitioned schemas fail closed.
    const validPerson = { type: 'PERSON', trackId: 10, boundingBox: box(0.1, 0.1, 0.3, 0.9) };
    const basePart = {
      frameId: randomUUID().toLowerCase(),
      sequenceNumber: '1',
      partIndex: 0,
      partCount: 1,
    };
    const badPartitionPayloads: unknown[] = [
      { schemaVersion: '1.4.0', observations: [validPerson] },
      { schemaVersion: '1.8.0', observations: [validPerson] },
      { schemaVersion: '1.9.0', observations: [validPerson] },
      { schemaVersion: '1.4.0', observations: [validPerson], framePartition: null },
      { schemaVersion: '1.4.0', observations: [validPerson], framePartition: {} },
      {
        schemaVersion: '1.4.0',
        observations: [validPerson],
        framePartition: { ...basePart, extra: 1 },
      },
      {
        schemaVersion: '1.4.0',
        observations: [validPerson],
        framePartition: { ...basePart, partCount: 0 },
      },
      {
        schemaVersion: '1.4.0',
        observations: [validPerson],
        framePartition: { ...basePart, partCount: 1025 },
      },
      {
        schemaVersion: '1.4.0',
        observations: [validPerson],
        framePartition: { ...basePart, partIndex: 1 },
      },
      {
        schemaVersion: '1.4.0',
        observations: [validPerson],
        framePartition: { ...basePart, frameId: basePart.frameId.toUpperCase() },
      },
      {
        schemaVersion: '1.4.0',
        observations: [validPerson],
        framePartition: { ...basePart, sequenceNumber: '18446744073709551616' },
      },
      {
        schemaVersion: '1.4.0',
        observations: [validPerson],
        framePartition: { ...basePart, sequenceNumber: '-1' },
      },
    ];
    for (const payload of badPartitionPayloads) {
      assert.deepEqual(selectFaceEligibleObservationSubject(payload, 0), {
        eligible: false,
        personObservationIndex: 0,
        trackId: 10,
        unavailableReason: 'FRAME_PARTITION_INVALID',
      });
    }

    // Legacy multipart v1.4 without qualified tracked frame fails closed with MULTI_PART_FRAME_UNVERIFIED.
    const legacyMultiPartRaw = {
      schemaVersion: '1.4.0' as const,
      eventId: randomUUID(),
      cameraExternalId: 'CAM-1',
      streamSessionId: randomUUID(),
      capturedAt: '2026-10-01T00:00:00Z',
      frameDimensions: { width: 64, height: 64 },
      observations: [
        { type: 'PERSON' as const, trackId: 10, boundingBox: box(0.1, 0.1, 0.3, 0.9) },
        { type: 'ZONE_ENTRY' as const, trackId: 10, regionId: randomUUID(), geometryVersion: 1 },
      ],
      evidence: [
        {
          kind: 'FRAME' as const,
          uri: `local://evidence/${randomUUID()}/1/${randomUUID()}.jpg`,
          sha256: frame.sha256,
        },
      ],
      framePartition: { ...basePart, partIndex: 0, partCount: 2 },
    };
    assert.deepEqual(selectFaceEligibleObservationSubject(legacyMultiPartRaw, 0), {
      eligible: false,
      personObservationIndex: 0,
      trackId: 10,
      unavailableReason: 'MULTI_PART_FRAME_UNVERIFIED',
    });

    // Legacy unpartitioned v1.3 retains single-frame sibling checking (disjoint allowed, overlap blocked).
    const makeLegacy130 = (persons: [PersonSpec, PersonSpec]) => {
      const siteId = randomUUID();
      const cameraId = randomUUID();
      const cameraExternalId = `CAM-${cameraId}`;
      const eventId = randomUUID();
      const streamSessionId = randomUUID();
      const region0 = randomUUID();
      const zoneId = randomUUID();
      const requestId = randomUUID();
      const raw = {
        schemaVersion: '1.3.0' as const,
        eventId,
        cameraExternalId,
        streamSessionId,
        capturedAt: '2026-10-01T00:00:00Z',
        frameDimensions: { width: 64, height: 64 },
        observations: [
          {
            type: 'PERSON' as const,
            trackId: persons[0].trackId,
            ...(persons[0].boundingBox ? { boundingBox: persons[0].boundingBox } : {}),
          },
          {
            type: 'PERSON' as const,
            trackId: persons[1].trackId,
            ...(persons[1].boundingBox ? { boundingBox: persons[1].boundingBox } : {}),
          },
          {
            type: 'ZONE_ENTRY' as const,
            trackId: persons[0].trackId,
            regionId: region0,
            geometryVersion: 3,
          },
        ],
        evidence: [
          {
            kind: 'FRAME' as const,
            uri: `local://evidence/${streamSessionId}/1/${eventId}.jpg`,
            sha256: frame.sha256,
          },
        ],
      };
      const selectedZone = selectZoneEntrySubject(raw, 2);
      if (!selectedZone.zoneEligible) throw new Error('Expected eligible zone entry');
      const payloadHash = computeCanonicalPayloadHash(raw);
      const event = {
        eventId,
        payloadHash,
        cameraExternalId,
        resolvedCameraId: cameraId,
        streamSessionId,
        capturedAt: new Date(raw.capturedAt),
        rawPayload: raw,
        processingStatus: EventProcessingStatus.PROCESSED,
      } as AiObservationEventEntity;
      const request = {
        requestId,
        eventId,
        payloadHash,
        personObservationIndex: 0,
        zoneObservationIndex: 2,
        subjectBindingStatus: 'BOUND',
        trackId: persons[0].trackId,
        siteId,
        cameraId,
        cameraExternalId,
        streamSessionId,
        regionId: region0,
        geometryVersion: 3,
        zoneId,
        capturedAt: new Date(raw.capturedAt),
        requestedPurpose: 'INITIAL_OBSERVATION_ASSESSMENT',
        requestRevision: 1,
        bindingHash: computeMf06InitialBinding(eventId, selectedZone, null),
        requestedAt: new Date('2026-10-01T00:01:00Z'),
      } as ZoneEntryAssessmentRequestEntity;
      const claim: Mf06JobClaim = {
        requestId,
        leaseToken: randomUUID(),
        headRevision: 2,
        attemptCount: 1,
        leaseExpiresAt: new Date(Date.now() + 300_000).toISOString(),
        deadlineAt: new Date(Date.now() + 600_000).toISOString(),
      };
      return { siteId, requestId, event, request, claim, raw };
    };

    const disjoint130 = makeLegacy130([
      { trackId: 10, boundingBox: box(0.05, 0.1, 0.35, 0.9) },
      { trackId: 20, boundingBox: box(0.6, 0.1, 0.9, 0.9) },
    ]);
    assert.equal(selectFaceEligibleObservationSubject(disjoint130.raw, 0).eligible, true);
    const { db: d130Db } = createMf06Db(disjoint130.request, disjoint130.event, disjoint130.claim);
    const refHash = sha256('130-ref');
    const rev = randomUUID();
    const prepDisjoint130 = await new Mf06FacePreparation(
      new Mf06ClaimContextReader(d130Db),
      {
        readForSafety: async () => ({
          status: 'AVAILABLE',
          modelVersion: 'face-v1',
          candidates: [
            { profileReferenceHash: refHash, profileRevision: rev, encryptedTemplate: 'enc' },
          ],
        }),
      },
      {
        resolve: async (i) => ({
          ...i.invocation,
          state: 'CANDIDATE',
          provenance: 'TRUSTED_SERVICE',
          profileReferenceHash: refHash,
          profileRevision: rev,
        }),
      },
      '/unused',
      'face-v1',
      async () => frame.bytes,
    ).prepare(disjoint130.claim, new AbortController().signal);
    assert.equal(prepDisjoint130.state, 'PREPARED_UNATTESTED');

    const overlap130 = makeLegacy130([
      { trackId: 10, boundingBox: box(0.1, 0.1, 0.5, 0.9) },
      { trackId: 20, boundingBox: box(0.3, 0.1, 0.7, 0.9) },
    ]);
    assert.equal(selectFaceEligibleObservationSubject(overlap130.raw, 0).eligible, false);
    const { db: o130Db } = createMf06Db(overlap130.request, overlap130.event, overlap130.claim);
    const prepOverlap130 = await new Mf06FacePreparation(
      new Mf06ClaimContextReader(o130Db),
      {
        readForSafety: async () => {
          throw new Error('No candidate read');
        },
      },
      {
        resolve: async () => {
          throw new Error('No resolver call');
        },
      },
      '/unused',
      'face-v1',
      async () => {
        throw new Error('No frame read');
      },
    ).prepare(overlap130.claim, new AbortController().signal);
    assert.deepEqual(prepOverlap130, { state: 'UNAVAILABLE', reason: 'IDENTITY_UNAVAILABLE' });
  });

  it('GREEN multi-part complete-frame: 2-part overlapping, 2-part disjoint, repeated identical PERSON, corrupt/incomplete parts, and sibling-only drift across MF06 and advisory', async () => {
    const frame = await createSyntheticJpegFrame();
    const buildMultiPartSystem = (spec: {
      parts: Array<{
        subjects: Array<{ segmentId: string; trackId: number; box: NormBox; regionId: string }>;
        ppeTrackId: number;
        ppeRegionId: string;
        includeZoneEntry?: boolean;
      }>;
      overrides?: {
        dropPartIndex?: number;
        duplicatePartIndex?: boolean;
        mixScopePart1?: boolean;
        badReceiptPart1?: boolean;
        badPayloadHashPart1?: boolean;
        badEvidenceShaPart1?: boolean;
        incompleteCoverage?: boolean;
        reviewOnly?: boolean;
        unsealedCoordinator?: boolean;
      };
    }) => {
      const siteId = randomUUID();
      const cameraId = randomUUID();
      const cameraExternalId = `CAM-${cameraId}`;
      const streamSessionId = randomUUID();
      const generationId = randomUUID();
      const receiptCommandId = randomUUID();
      const frameId = randomUUID();
      const sequence = '9007199254740993';
      const capturedAt = '2026-10-01T00:00:00.000Z';
      const routeEpoch = randomUUID();
      const zoneId = randomUUID();
      const cameraPpePolicy = { mode: 'EXPLICIT' as const, requiredPpe: ['HARD_HAT' as const] };

      const regionIds = [
        ...new Set(spec.parts.flatMap((p) => p.subjects.map((s) => s.regionId))),
      ].sort();
      const regions = regionIds.map((regionId) => ({
        regionId,
        geometryVersion: 1,
        coordinateSpace: 'NORMALIZED_0_1' as const,
        polygon: {
          coordinates: [
            [0.0, 0.0],
            [1.0, 0.0],
            [1.0, 1.0],
            [0.0, 1.0],
          ] as [number, number][],
        },
        zoneId,
        policyRevision: 1,
        ppePolicy: { mode: 'EXPLICIT' as const, requiredPpe: ['HARD_HAT' as const] },
      }));
      const bundleSha256 = computeCanonicalPayloadHash({
        schemaVersion: '2.1.0',
        cameraId,
        cameraExternalId,
        configurationVersion: 1,
        viewRevision: 1,
        issuedAt: capturedAt,
        cameraPpePolicy,
        regions,
      });
      const scopeSha256 = computeCanonicalPayloadHash({
        siteId: siteId.toLowerCase(),
        cameraId: cameraId.toLowerCase(),
        workerGenerationId: generationId.toLowerCase(),
        streamSessionId: streamSessionId.toLowerCase(),
        configurationVersion: 1,
        viewRevision: 1,
        bundleSha256,
        profileSha256: 'a'.repeat(64),
        sourceKind: 'LIVE',
      });
      const deliveryContext: WorkerEventDeliveryContext = {
        schemaVersion: '1.0.0',
        cameraId,
        workerGenerationId: generationId,
        streamSessionId,
        configurationVersion: 1,
        viewRevision: 1,
        bundleSha256,
        receiptCommandId,
        sourceKind: 'LIVE',
      };

      const builtParts = spec.parts.map((part, partIndex) => {
        const eventId = randomUUID();
        const observations: Array<Record<string, unknown>> = [
          ...part.subjects.map((s) => ({
            type: 'PERSON',
            trackId: s.trackId,
            boundingBox: s.box,
          })),
          {
            type: 'PPE',
            trackId: part.ppeTrackId,
            ppeItem: 'HARD_HAT',
            status: 'MISSING',
            regionId: part.ppeRegionId,
            geometryVersion: 1,
          },
          ...(part.includeZoneEntry
            ? part.subjects.map((s) => ({
                type: 'ZONE_ENTRY',
                trackId: s.trackId,
                regionId: s.regionId,
                geometryVersion: 1,
                entryOrigin: 'INSIDE_ENTRY_UNOBSERVED',
              }))
            : []),
        ];
        const rawPayload = {
          eventId,
          schemaVersion: '1.8.0' as const,
          cameraExternalId,
          streamSessionId,
          capturedAt,
          frameDimensions: { width: 64, height: 64 },
          framePartition: {
            frameId,
            sequenceNumber: sequence,
            partIndex: spec.overrides?.duplicatePartIndex && partIndex === 1 ? 0 : partIndex,
            partCount: spec.parts.length,
          },
          observations,
          evidence: [
            {
              kind: 'FRAME' as const,
              uri: `local://evidence/${streamSessionId}/${sequence}/${eventId}.jpg`,
              sha256:
                spec.overrides?.badEvidenceShaPart1 && partIndex === 1
                  ? 'f'.repeat(64)
                  : frame.sha256,
            },
          ],
          continuity: {
            schemaVersion: '1.0.0' as const,
            profileSha256: 'a'.repeat(64),
            coverage: {
              status: spec.overrides?.incompleteCoverage
                ? ('INCOMPLETE' as const)
                : ('COMPLETE' as const),
            },
            subjects: part.subjects.map((s, index) => ({
              personObservationIndex: index,
              segmentId: s.segmentId,
              link: { kind: 'START' as const, reason: 'INITIAL' as const },
            })),
            retiredSegments: [],
          },
        };
        const payloadHash = computeCanonicalPayloadHash(rawPayload);
        const admission = {
          schemaVersion: '1.0.0',
          classification: spec.overrides?.reviewOnly ? 'REVIEW_ONLY' : 'LIVE',
          context: {
            ...deliveryContext,
            sourceKind: spec.overrides?.reviewOnly ? 'REPLAY' : 'LIVE',
          },
          bindingHash: computeWorkerEventBindingHash(payloadHash, {
            ...deliveryContext,
            sourceKind: spec.overrides?.reviewOnly ? 'REPLAY' : 'LIVE',
          }),
          admittedAt: capturedAt,
        };
        const alertId = randomUUID();
        const mappingRow = {
          alertId,
          alertType: 'PPE_VIOLATION',
          subtype: 'PPE_HARD_HAT_MISSING',
          alertStatus: 'OPEN',
          alertRevision: 1,
          zoneId,
          eventId,
          payloadHash,
          sequence,
          partIndex,
          partCount: spec.parts.length,
          frameId,
          capturedAt: new Date(capturedAt),
          personIndex: 0,
          rawPayload,
          cameraId,
          generationId,
          sessionId: streamSessionId,
          scopeSha256,
          routeMode: 'EPISODE_TRACKED',
          routeEpoch,
          state: partIndex === 0 && !spec.overrides?.unsealedCoordinator ? 'SEALED' : 'PART_STAGED',
          admission,
        };
        const sealedRow = {
          eventId,
          payloadHash:
            spec.overrides?.badPayloadHashPart1 && partIndex === 1 ? '0'.repeat(64) : payloadHash,
          rawPayload,
          capturedAt: new Date(capturedAt),
          cameraExternalId,
          resolvedCameraId: cameraId,
          streamSessionId,
          admissionContext: admission,
          siteId: spec.overrides?.mixScopePart1 && partIndex === 1 ? randomUUID() : siteId,
          generationId,
          frameId,
          sequence,
          partIndex,
          partCount: spec.parts.length,
          state:
            partIndex === 0
              ? spec.overrides?.unsealedCoordinator
                ? 'PART_STAGED'
                : 'SEALED'
              : 'PART_STAGED',
          scope: spec.overrides?.mixScopePart1 && partIndex === 1 ? 'e'.repeat(64) : scopeSha256,
          routeMode: 'EPISODE_TRACKED',
          routeEpoch,
          result: spec.overrides?.unsealedCoordinator
            ? null
            : { kind: 'ADMITTED_TRACKED_FRAME', scopeSha256, sequenceNumber: sequence },
          hasReceipt: spec.overrides?.badReceiptPart1 && partIndex === 1 ? false : true,
        };
        const eventEntity = {
          eventId,
          payloadHash,
          cameraExternalId,
          resolvedCameraId: cameraId,
          streamSessionId,
          capturedAt: new Date(capturedAt),
          rawPayload,
          processingStatus: EventProcessingStatus.PROCESSED,
        } as AiObservationEventEntity;
        return { part, eventId, payloadHash, rawPayload, mappingRow, sealedRow, eventEntity };
      });

      const querySealedRows = builtParts
        .filter((item) => item.mappingRow.partIndex !== spec.overrides?.dropPartIndex)
        .map((item) => item.sealedRow);

      const createTrackedDbForPart = (targetPartIndex: number) => {
        const target = builtParts[targetPartIndex]!;
        const episodeId = randomUUID();
        const targetSegment = spec.parts[targetPartIndex]!.subjects[0]!.segmentId;
        const sqlLog: string[] = [];
        const db = {
          driver: { options: { type: 'postgres' }, schema: 'public' },
          transaction: async (_iso: string, fn: (m: EntityManager) => Promise<unknown>) => {
            const manager = {
              queryRunner: { isTransactionActive: true, isReleased: false },
              connection: { driver: { options: { type: 'postgres' }, schema: 'public' } },
              query: async (sql: string) => {
                sqlLog.push(sql);
                if (/FROM safety_episode\s+WHERE id=\$1\b/.test(sql)) {
                  return [
                    {
                      id: episodeId,
                      siteId,
                      cameraId,
                      segmentId: targetSegment,
                      scopeSha256,
                      contentRevision: 1,
                      firstObservedAt: capturedAt,
                      lastObservedAt: capturedAt,
                      collectionState: 'OPEN',
                    },
                  ];
                }
                if (sql.includes('i.current_decision_id IS NOT NULL')) return [];
                if (sql.includes('FROM safety_alert a')) return [target.mappingRow];
                if (
                  sql.includes('FROM ai_observation_event original JOIN ai_observation_event p')
                ) {
                  return querySealedRows;
                }
                if (
                  sql.includes('SELECT c.safety_route_epoch AS epoch FROM ai_observation_event c')
                ) {
                  return [{ epoch: routeEpoch }];
                }
                if (sql.includes('SELECT EXISTS(SELECT 1 FROM alert_detection_mapping m')) {
                  return [{ bad: false }];
                }
                if (sql.includes('FROM camera_configuration_bundle h')) {
                  return [
                    {
                      wire_schema: '2.1.0',
                      issued_at: new Date(capturedAt),
                      camera_policy: cameraPpePolicy,
                    },
                  ];
                }
                if (sql.includes('FROM camera_configuration_bundle_region b')) {
                  return regions.map((r) => ({
                    regionId: r.regionId,
                    geometryVersion: r.geometryVersion,
                    zoneId: r.zoneId,
                    policyRevision: r.policyRevision,
                    ppePolicy: r.ppePolicy,
                    coordinateSpace: r.coordinateSpace,
                    polygon: r.polygon,
                    active: true,
                    reference: randomUUID(),
                    view: '1',
                    validZoneScope: true,
                  }));
                }
                return [];
              },
            } as unknown as EntityManager;
            return fn(manager);
          },
        } as unknown as DataSource;
        return { db, episodeId, siteId, sqlLog, target, cameraId, zoneId, capturedAt };
      };

      const createMf06ForPart = (targetPartIndex: number) => {
        const target = builtParts[targetPartIndex]!;
        const zoneObservationIndex = target.rawPayload.observations.findIndex(
          (o) => o.type === 'ZONE_ENTRY',
        );
        const zoneEntry = selectZoneEntrySubject(target.rawPayload, zoneObservationIndex);
        if (!zoneEntry.zoneEligible) throw new Error('Expected zone entry in tracked fixture');
        const requestId = randomUUID();
        const request = {
          requestId,
          eventId: target.eventId,
          payloadHash: target.payloadHash,
          personObservationIndex: 0,
          zoneObservationIndex,
          subjectBindingStatus: 'BOUND',
          trackId: spec.parts[targetPartIndex]!.subjects[0]!.trackId,
          siteId,
          cameraId,
          cameraExternalId,
          streamSessionId,
          regionId: spec.parts[targetPartIndex]!.subjects[0]!.regionId,
          geometryVersion: 1,
          zoneId,
          capturedAt: new Date(capturedAt),
          requestedPurpose: 'INITIAL_OBSERVATION_ASSESSMENT',
          requestRevision: 1,
          bindingHash: computeMf06InitialBinding(
            target.eventId,
            zoneEntry,
            target.sealedRow.admissionContext as never,
          ),
          requestedAt: new Date('2026-10-01T00:01:00Z'),
        } as ZoneEntryAssessmentRequestEntity;
        const claim: Mf06JobClaim = {
          requestId,
          leaseToken: randomUUID(),
          headRevision: 2,
          attemptCount: 1,
          leaseExpiresAt: new Date(Date.now() + 300_000).toISOString(),
          deadlineAt: new Date(Date.now() + 600_000).toISOString(),
        };
        const sqlLog: string[] = [];
        const db = {
          driver: { schema: 'public' },
          transaction: async (_iso: string, fn: (m: EntityManager) => Promise<unknown>) =>
            fn(manager),
        } as unknown as DataSource;
        const manager = {
          connection: db,
          queryRunner: { isTransactionActive: true, isReleased: false },
          query: async (sql: string) => {
            sqlLog.push(sql);
            if (sql.includes('transaction_valid')) return [{ transaction_valid: true }];
            if (sql.includes('SHOW transaction_isolation'))
              return [{ transaction_isolation: 'serializable' }];
            if (sql.includes('tables_present'))
              return [{ schema_matches: true, tables_present: true }];
            if (sql.includes('zone_entry_assessment_job')) {
              return [
                {
                  request_id: claim.requestId,
                  status: 'CLAIMED',
                  lease_token: claim.leaseToken,
                  head_revision: claim.headRevision,
                  attempt_count: claim.attemptCount,
                  lease_expires_at: claim.leaseExpiresAt,
                  deadline_at: claim.deadlineAt,
                  within_window: true,
                },
              ];
            }
            if (sql.includes('FROM site WHERE id')) return [{ id: siteId }];
            if (sql.includes('authority_captured_at')) return [{ authority_captured_at: null }];
            if (sql.includes('FROM ai_observation_event original JOIN ai_observation_event p')) {
              return querySealedRows;
            }
            if (sql.includes('FROM camera_configuration_bundle h')) {
              return [
                {
                  wire_schema: '2.1.0',
                  issued_at: new Date(capturedAt),
                  camera_policy: cameraPpePolicy,
                },
              ];
            }
            if (sql.includes('FROM camera_configuration_bundle_region b')) {
              return regions.map((r) => ({
                regionId: r.regionId,
                geometryVersion: r.geometryVersion,
                zoneId: r.zoneId,
                policyRevision: r.policyRevision,
                ppePolicy: r.ppePolicy,
                coordinateSpace: r.coordinateSpace,
                polygon: r.polygon,
                active: true,
                reference: randomUUID(),
                view: '1',
                validZoneScope: true,
              }));
            }
            if (sql.includes('FROM camera_view_revision v')) {
              return [
                {
                  sourceKind: 'LIVE',
                  width: 64,
                  height: 64,
                  sourceWidth: null,
                  sourceHeight: null,
                },
              ];
            }
            return [];
          },
          getRepository: (entity: unknown) => {
            if (entity === ZoneEntryAssessmentRequestEntity) {
              return { findOne: async () => request, findOneBy: async () => request };
            }
            if (entity === AiObservationEventEntity) {
              return {
                findOne: async () => target.eventEntity,
                findOneBy: async () => target.eventEntity,
                createQueryBuilder: () => {
                  const qb = {
                    select: () => qb,
                    where: () => qb,
                    getRawOne: async () => ({
                      admission_context: target.sealedRow.admissionContext,
                    }),
                  };
                  return qb;
                },
              };
            }
            if (entity === CameraConfigurationApplicationReceiptEntity) {
              return {
                findOneBy: async () => ({ commandId: receiptCommandId, outcome: 'LOADED' }),
              };
            }
            return { findOne: async () => null, findOneBy: async () => null };
          },
        } as unknown as EntityManager;
        return {
          db,
          manager,
          request,
          event: target.eventEntity,
          claim,
          siteId,
          requestId,
          sqlLog,
          builtParts,
          querySealedRows,
        };
      };

      return {
        builtParts,
        querySealedRows,
        createTrackedDbForPart,
        createMf06ForPart,
        siteId,
        cameraId,
        zoneId,
      };
    };

    const segA = randomUUID(),
      segB = randomUUID();
    const regA = randomUUID(),
      regB = randomUUID();

    // 1. Two overlapping people split across 2 parts -> both parts UNAVAILABLE (advisory & MF06) while generic/PROHIBITED work
    const twoPartOverlap = buildMultiPartSystem({
      parts: [
        {
          subjects: [
            { segmentId: segA, trackId: 10, box: box(0.1, 0.1, 0.5, 0.9), regionId: regA },
          ],
          ppeTrackId: 10,
          ppeRegionId: regA,
          includeZoneEntry: true,
        },
        {
          subjects: [
            { segmentId: segB, trackId: 20, box: box(0.3, 0.1, 0.7, 0.9), regionId: regB },
          ],
          ppeTrackId: 20,
          ppeRegionId: regB,
          includeZoneEntry: true,
        },
      ],
    });
    for (const partIndex of [0, 1] as const) {
      const tracked = twoPartOverlap.createTrackedDbForPart(partIndex);
      let crops = 0;
      const tq = new TrackedEpisodeFrameQuery(
        tracked.db,
        {} as UserAuthGuard,
        '/unused',
        async () => ({ bytes: frame.bytes, fileName: 'frame.jpg', sha256: frame.sha256 }),
        async () => {
          crops++;
          throw new Error('Must not crop 2-part overlapping frame');
        },
      );
      assert.equal(
        (
          await tq.prepareAutomaticFace(
            tracked.siteId,
            tracked.episodeId,
            'SAFETY_MF05',
            new AbortController().signal,
          )
        ).state,
        'UNAVAILABLE',
      );
      assert.equal(crops, 0);

      const mf06 = twoPartOverlap.createMf06ForPart(partIndex);
      const contexts = new Mf06ClaimContextReader(mf06.db);
      const prep = await new Mf06FacePreparation(
        contexts,
        {
          readForSafety: async () => {
            throw new Error('Must not read candidates');
          },
        },
        {
          resolve: async () => {
            throw new Error('Must not call resolver');
          },
        },
        '/unused',
        'face-v1',
        async () => {
          throw new Error('Must not read frame');
        },
      ).prepare(mf06.claim, new AbortController().signal);
      assert.deepEqual(prep, { state: 'UNAVAILABLE', reason: 'IDENTITY_UNAVAILABLE' });
    }

    // 2. Two disjoint people split across 2 parts -> BOTH eligible, retain exact original (eventId, personObservationIndex), AND finalize FOR SHARE OF p
    const twoPartDisjoint = buildMultiPartSystem({
      parts: [
        {
          subjects: [
            { segmentId: segA, trackId: 10, box: box(0.05, 0.1, 0.35, 0.9), regionId: regA },
          ],
          ppeTrackId: 10,
          ppeRegionId: regA,
          includeZoneEntry: true,
        },
        {
          subjects: [
            { segmentId: segB, trackId: 20, box: box(0.6, 0.1, 0.9, 0.9), regionId: regB },
          ],
          ppeTrackId: 20,
          ppeRegionId: regB,
          includeZoneEntry: true,
        },
      ],
    });
    const refHash = sha256('multi-part-ref'),
      profRev = randomUUID(),
      profId = randomUUID(),
      consentId = randomUUID(),
      workerId = randomUUID();
    for (const partIndex of [0, 1] as const) {
      const tracked = twoPartDisjoint.createTrackedDbForPart(partIndex);
      const tq = new TrackedEpisodeFrameQuery(
        tracked.db,
        {} as UserAuthGuard,
        '/unused',
        async () => ({ bytes: frame.bytes, fileName: 'frame.jpg', sha256: frame.sha256 }),
        async (_r, ref, subj) =>
          cropSafetySubjectFrame({ ...frame, sha256: ref.sha256 }, subj, {
            maxFrameBytes: 1e6,
            maxFramePixels: 1e6,
            maxCropBytes: 1e6,
          }),
      );
      const advPrepared = await tq.prepareAutomaticFace(
        tracked.siteId,
        tracked.episodeId,
        'SAFETY_MF05',
        new AbortController().signal,
      );
      assert.equal(advPrepared.state, 'READY');
      if (advPrepared.state === 'READY') {
        assert.equal(advPrepared.subject.eventId, tracked.target.eventId);
        assert.equal(advPrepared.subject.personObservationIndex, 0);
        assert.match(advPrepared.siblingContextDigest, /^[0-9a-f]{64}$/);
      }
      assert.equal(
        tracked.sqlLog.some((s) => s.includes('FOR SHARE OF p')),
        false,
      );
      const finalizedSource = await tracked.db.transaction('SERIALIZABLE', (m) =>
        tq.automaticFaceSource(m, tracked.siteId, tracked.episodeId, 'SAFETY_MF05', undefined, {
          lockForFinalization: true,
        }),
      );
      assert.equal(finalizedSource.state, 'READY');
      assert.equal(
        tracked.sqlLog.some((s) => s.includes('FOR SHARE OF p')),
        true,
      );

      const mf06 = twoPartDisjoint.createMf06ForPart(partIndex);
      const ctxReader = new Mf06ClaimContextReader(mf06.db);
      const prep = await new Mf06FacePreparation(
        ctxReader,
        {
          readForSafety: async () => ({
            status: 'AVAILABLE',
            modelVersion: 'face-v1',
            candidates: [
              { profileReferenceHash: refHash, profileRevision: profRev, encryptedTemplate: 'enc' },
            ],
          }),
        },
        {
          resolve: async (i) => ({
            ...i.invocation,
            state: 'CANDIDATE',
            provenance: 'TRUSTED_SERVICE',
            profileReferenceHash: refHash,
            profileRevision: profRev,
          }),
        },
        '/unused',
        'face-v1',
        async () => frame.bytes,
      ).prepare(mf06.claim, new AbortController().signal);
      assert.equal(prep.state, 'PREPARED_UNATTESTED');
      if (prep.state === 'PREPARED_UNATTESTED') {
        assert.equal(
          mf06.sqlLog.some((s) => s.includes('FOR SHARE OF p')),
          false,
        );
        const reval = await new Mf06CandidateMetadataService(
          {
            findCurrentForSafety: async () => ({
              state: 'ELIGIBLE_METADATA',
              workerId,
              siteId: mf06.siteId,
              profileId: profId,
              profileRevision: profRev,
              consentId,
            }),
          },
          'TRUSTED_SERVICE',
        ).revalidate(
          mf06.manager,
          mf06.siteId,
          mf06.requestId,
          { state: 'BOUND_UNATTESTED', invocation: prep.media.invocation },
          prep.media.crop,
          prep.response,
        );
        assert.equal(reval.state, 'ELIGIBLE_PROFILE_METADATA');
        assert.equal(
          mf06.sqlLog.some((s) => s.includes('FOR SHARE OF p')),
          true,
        );
      }
    }

    // 3. Repeated identical PERSON across parts (same segmentId, trackId, bbox across multiple regions) -> deduplicated & ELIGIBLE!
    const repeatedSamePerson = buildMultiPartSystem({
      parts: [
        {
          subjects: [
            { segmentId: segA, trackId: 10, box: box(0.1, 0.1, 0.5, 0.9), regionId: regA },
          ],
          ppeTrackId: 10,
          ppeRegionId: regA,
          includeZoneEntry: true,
        },
        {
          subjects: [
            { segmentId: segA, trackId: 10, box: box(0.1, 0.1, 0.5, 0.9), regionId: regB },
          ],
          ppeTrackId: 10,
          ppeRegionId: regB,
          includeZoneEntry: true,
        },
      ],
    });
    const repTracked = repeatedSamePerson.createTrackedDbForPart(0);
    const repTq = new TrackedEpisodeFrameQuery(
      repTracked.db,
      {} as UserAuthGuard,
      '/unused',
      async () => ({ bytes: frame.bytes, fileName: 'frame.jpg', sha256: frame.sha256 }),
      async (_r, ref, subj) =>
        cropSafetySubjectFrame({ ...frame, sha256: ref.sha256 }, subj, {
          maxFrameBytes: 1e6,
          maxFramePixels: 1e6,
          maxCropBytes: 1e6,
        }),
    );
    assert.equal(
      (
        await repTq.prepareAutomaticFace(
          repTracked.siteId,
          repTracked.episodeId,
          'SAFETY_MF05',
          new AbortController().signal,
        )
      ).state,
      'READY',
    );

    // 4. Same segmentId with inconsistent bbox across parts fails closed in buildCompleteFramePersonRoster
    const inconsistentRoster = buildCompleteFramePersonRoster(
      [
        {
          eventId: '11111111-1111-4111-8111-111111111111',
          rawPayload: {
            observations: [{ type: 'PERSON', trackId: 10, boundingBox: box(0.1, 0.1, 0.5, 0.9) }],
          },
        },
        {
          eventId: '22222222-2222-4222-8222-222222222222',
          rawPayload: {
            observations: [{ type: 'PERSON', trackId: 10, boundingBox: box(0.15, 0.1, 0.5, 0.9) }],
          },
        },
      ],
      [
        {
          segmentId: segA,
          contributors: [
            { eventId: '11111111-1111-4111-8111-111111111111', personObservationIndex: 0 },
            { eventId: '22222222-2222-4222-8222-222222222222', personObservationIndex: 0 },
          ],
        },
      ],
      'a'.repeat(64),
    );
    assert.equal(inconsistentRoster.eligibleForInspection, false);
    assert.equal(
      selectFaceEligibleFromCompleteFrameRoster(
        inconsistentRoster,
        '11111111-1111-4111-8111-111111111111',
        0,
      ).eligible,
      false,
    );

    // 5. Corrupted/incomplete multi-part frames all return UNAVAILABLE
    for (const badOverride of [
      { dropPartIndex: 1 },
      { duplicatePartIndex: true },
      { mixScopePart1: true },
      { badReceiptPart1: true },
      { badPayloadHashPart1: true },
      { badEvidenceShaPart1: true },
      { incompleteCoverage: true },
      { reviewOnly: true },
      { unsealedCoordinator: true },
    ] as const) {
      const broken = buildMultiPartSystem({
        parts: [
          {
            subjects: [
              { segmentId: segA, trackId: 10, box: box(0.05, 0.1, 0.35, 0.9), regionId: regA },
            ],
            ppeTrackId: 10,
            ppeRegionId: regA,
          },
          {
            subjects: [
              { segmentId: segB, trackId: 20, box: box(0.6, 0.1, 0.9, 0.9), regionId: regB },
            ],
            ppeTrackId: 20,
            ppeRegionId: regB,
          },
        ],
        overrides: badOverride,
      });
      const tr = broken.createTrackedDbForPart(0);
      const sealed = await tr.db.transaction('REPEATABLE READ', (m) =>
        readSealedMf06TrackedFrame(
          m,
          {
            eventId: tr.target.eventId,
            payloadHash: tr.target.payloadHash,
            resolvedCameraId: tr.cameraId,
          },
          tr.siteId,
        ),
      );
      assert.equal(
        sealed,
        undefined,
        `Expected corrupt frame rejected: ${JSON.stringify(badOverride)}`,
      );
    }

    // 6. Sibling-only drift between prepare and SERIALIZABLE finalization fails claimContextDigest (MF06) and siblingContextDigest (advisory)
    const driftMf06 = twoPartDisjoint.createMf06ForPart(0);
    const driftCtx = await new Mf06ClaimContextReader(driftMf06.db).readForClaim(
      driftMf06.claim,
      new AbortController().signal,
    );
    assert.equal(driftCtx.status, 'MATCHED');
    if (driftCtx.status === 'MATCHED') {
      // Mutate sibling part 1 box and rehash part 1 payload WITHOUT touching target part 0!
      const part1Row = driftMf06.querySealedRows[1]!;
      const mutatedPart1Raw = {
        ...(part1Row.rawPayload as Record<string, unknown>),
        observations: [
          { type: 'PERSON', trackId: 20, boundingBox: box(0.62, 0.1, 0.92, 0.9) },
          ...(part1Row.rawPayload as { observations: unknown[] }).observations.slice(1),
        ],
      };
      const mutatedHash = computeCanonicalPayloadHash(mutatedPart1Raw);
      (part1Row as { rawPayload: unknown }).rawPayload = mutatedPart1Raw;
      part1Row.payloadHash = mutatedHash;
      (
        part1Row.admissionContext as { bindingHash: string; context: WorkerEventDeliveryContext }
      ).bindingHash = computeWorkerEventBindingHash(
        mutatedHash,
        (part1Row.admissionContext as { context: WorkerEventDeliveryContext }).context,
      );

      const finalRevalCtx = await new Mf06ClaimContextReader(driftMf06.db).revalidateForClaim(
        driftMf06.manager,
        driftMf06.claim,
        new AbortController().signal,
      );
      assert.equal(finalRevalCtx.status, 'MATCHED');
      if (finalRevalCtx.status === 'MATCHED') {
        assert.notEqual(finalRevalCtx.claimContextDigest, driftCtx.claimContextDigest);
        assert.notEqual(finalRevalCtx.siblingContextDigest, driftCtx.siblingContextDigest);
      }
    }
  });
});
