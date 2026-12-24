import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { computeCanonicalPayloadHash } from '@smartsite/contracts';
import sharp from 'sharp';
import { DataSource } from 'typeorm';
import type { BackendEnvironment } from '../../src/config/environment.js';
import { buildMigrationOptions } from '../../src/database/typeorm.migration-profile.js';
import { AuthClientType } from '../../src/database/entities/auth-session.entity.js';
import {
  CameraStatus,
  EventProcessingStatus,
  ZoneRestrictionPolicy,
  ZoneType,
} from '../../src/database/entities/enums.js';
import { UserEntity } from '../../src/database/entities/user.entity.js';
import { AiObservationEventEntity } from '../../src/database/entities/ai-observation-event.entity.js';
import { AuthTokenService } from '../../src/modules/auth/auth-token.service.js';
import { AuthService, type AuthenticatedRequest } from '../../src/modules/auth/auth.service.js';
import { hashPassword } from '../../src/modules/auth/password.js';
import { UserAuthGuard } from '../../src/modules/auth/user-auth.guard.js';
import {
  MAIN_AUTHORITY_CUTOVER_RELEASE_FILES,
  MAIN_AUTHORITY_CUTOVER_RUNTIME_FILES,
  type MainAuthorityCutoverReleaseConfig,
} from '../../src/modules/zones/main-authority-cutover-release.js';
import { MainAuthorityCutoverService } from '../../src/modules/zones/main-authority-cutover.service.js';
import { MainQualifiedAuthorityReader } from '../../src/modules/zones/main-qualified-authority.reader.js';
import { SafetyFaceCandidateReader } from '../../src/modules/workforce/safety-face-candidate.reader.js';
import { SafetyFaceProfileMetadataReader } from '../../src/modules/workforce/safety-face-profile.reader.js';
import { Mf06AssessmentStore } from '../../src/modules/safety/assessments/mf06-assessment-store.service.js';
import { SafetyEpisodeInboxService } from '../../src/modules/safety/alerts/safety-episode-inbox.service.js';
import { Mf06CandidateMetadataService } from '../../src/modules/safety/assessments/mf06-candidate-metadata.service.js';
import { Mf06ClaimContextReader } from '../../src/modules/safety/assessments/mf06-claim-context.reader.js';
import { TrackedSafetyProjection } from '../../src/modules/safety/alerts/tracked-safety-projection.js';
import { Mf06EnqueueService } from '../../src/modules/safety/assessments/mf06-enqueue.service.js';
import { bindMf06FaceInvocation } from '../../src/modules/safety/assessments/mf06-face-binding.js';
import { Mf06FacePreparation } from '../../src/modules/safety/assessments/mf06-face-preparation.js';
import { Mf06JobLeaseService } from '../../src/modules/safety/assessments/mf06-job-lease.service.js';
import { prepareMf06FaceMedia } from '../../src/modules/safety/assessments/mf06-media-preparation.js';
import { Mf06ZoneEntryAssessmentWorkPort } from '../../src/modules/safety/assessments/mf06-zone-entry-assessment-work.port.js';
import { Mf06DeniedEpisodeProjection } from '../../src/modules/safety/alerts/mf06-denied-episode-projection.js';
import { CameraEventAdmissionService } from '../../src/modules/cameras/camera-event-admission.service.js';
import { readHistoricalIssuedCameraBundleInTransaction } from '../../src/modules/cameras/camera-configuration-bundle-reader.js';
import { recordCameraConfigurationAcknowledgement } from '../../src/modules/cameras/camera-configuration-acknowledgement.js';
import { insertCameraPolicyBundle } from '../../src/modules/cameras/camera-policy-bundle-write.js';
import { TrackedFrameAdmission } from '../../src/integrations/ai/tracked-frame-admission.js';
import { TrackedFramePrototypeStore } from '../../src/integrations/ai/tracked-frame-storage.js';
import { TrackedPartAuthenticator } from '../../src/integrations/ai/tracked-part-authentication.js';
import { createIsolatedTestDatabase } from '../support/isolated-test-database.js';
import { seedTrackedFrameFixture } from '../support/tracked-frame-fixture.js';
import { resolveTestDatabaseUrl } from '../support/test-environment.js';

const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const MODEL_VERSION = 'mf06-zone-grant-synthetic-v1';

interface SeededWorker {
  readonly workerId: string;
  readonly profileId: string;
  readonly profileReferenceHash: string;
  readonly profileRevision: string;
  readonly consentId: string | null;
}

async function createSyntheticCutoverRelease(sourceRegistryHash: string): Promise<{
  release: MainAuthorityCutoverReleaseConfig;
  cleanup: () => Promise<void>;
}> {
  const base = process.platform === 'win32' ? 'D:/Ky9-FPT/SmartSiteData/tmp' : tmpdir();
  await mkdir(base, { recursive: true });
  const root = await mkdtemp(join(base, 'mf06-face-zone-release-'));
  const releaseRoot = join(root, 'release');
  const runtimeRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../src');
  const files = [];
  for (const path of MAIN_AUTHORITY_CUTOVER_RELEASE_FILES) {
    const target = resolve(releaseRoot, path);
    await mkdir(dirname(target), { recursive: true });
    const bytes = Buffer.from(`// SYNTHETIC_TEST pin ${path}\n`);
    await writeFile(target, bytes, { flag: 'wx' });
    files.push({ path, sha256: sha256(bytes) });
  }
  const runtimeFiles = await Promise.all(
    MAIN_AUTHORITY_CUTOVER_RUNTIME_FILES.map(async (path) => ({
      path,
      sha256: sha256(await readFile(resolve(runtimeRoot, path))),
    })),
  );
  const manifestPath = join(root, 'SYNTHETIC-TEST-MANIFEST.json');
  const releaseCommit = 'b'.repeat(40);
  const manifestBytes = Buffer.from(
    JSON.stringify({
      version: 'MF06_REVIEWED_CUTOVER_RELEASE_V1',
      releaseCommit,
      captureProfile: 'NAMED_V2_CONTROLLED_CUTOVER_V1',
      provenance: 'SYNTHETIC_TEST',
      sourceRegistryHash,
      files,
      runtimeFiles,
      writerReview: {
        protocol: 'PINNED_AUTHORITY_SOURCE_REVIEW_RECONCILIATION_V1',
        sourceIndexSha256: 'c'.repeat(64),
        methods: 1,
        files: 1,
        exactQuotesAndSourcePinsVerified: true,
        missingOrDuplicateMethods: false,
        completeWriterClosureEstablished: true,
        rows: [
          {
            file: 'modules/auth/auth.service.ts',
            method: 'syntheticFixtureOnly',
            fileSha256: files.find((item) => item.path.endsWith('/auth.service.ts'))!.sha256,
            methodBodySha256: 'd'.repeat(64),
            classification: 'MASKED_COMMAND',
          },
        ],
      },
    }),
  );
  await writeFile(manifestPath, manifestBytes, { flag: 'wx' });
  return {
    release: {
      manifestPath,
      reviewedManifestSha256: sha256(manifestBytes),
      releaseRoot,
      releaseCommit,
    },
    cleanup: () => rm(root, { recursive: true, force: true }),
  };
}

let owned: ReturnType<typeof createIsolatedTestDatabase>;
let db: DataSource;
let authoritySource: DataSource | undefined;
let cleanupRelease: (() => Promise<void>) | undefined;
let release: MainAuthorityCutoverReleaseConfig;
let config: ConfigService<BackendEnvironment, true>;
let siteId: string;
let otherSiteId: string;
let cameraId: string;
let actorId: string;
let zoneAuthId: string;
let regionAuthId: string;
let zoneNoneId: string;
let regionNoneId: string;
let zoneProhibitedId: string;
let regionProhibitedId: string;
let authorizedWorker: SeededWorker;
let unpermittedWorker: SeededWorker;
let deniedGrantWorker: SeededWorker;
let mf05OnlyWorker: SeededWorker;
let crossSiteWorker: SeededWorker;
let revocableConsentWorker: SeededWorker;
let revocableProfileWorker: SeededWorker;
let v1OnlyConsentWorker: SeededWorker;
let supersededV2ToV1Worker: SeededWorker;
let frameBytes: Buffer;
let frameSha256: string;

async function seedWorkerWithProfile(options: {
  targetSiteId: string;
  contractorId: string;
  participationId?: string;
  contractorPermissionId?: string;
  grantAllow?: boolean;
  grantDeny?: boolean;
  consentPurpose?: 'SAFETY_MF06' | 'SAFETY_MF05' | null;
  consentVersion?: string;
  extraConsentPurposes?: readonly {
    purpose: 'SAFETY_MF06' | 'SAFETY_MF05';
    consentVersion: string;
  }[];
}): Promise<SeededWorker> {
  const workerId = randomUUID();
  const profileId = randomUUID();
  const profileReferenceHash = randomUUID().replaceAll('-', '').repeat(2);
  // Strictly contained inside the contractor participation/permission [-48h, +48h] window.
  const validFrom = new Date(Date.now() - 24 * 3600 * 1000);
  const validUntil = new Date(Date.now() + 24 * 3600 * 1000);

  await db.query(
    "INSERT INTO worker(id,site_id,contractor_id,external_id,display_name,is_active) VALUES($1,$2,$3,$1::uuid::text,'Synthetic MF06 Worker',true)",
    [workerId, options.targetSiteId, options.contractorId],
  );
  if (options.participationId && options.contractorPermissionId && options.grantAllow) {
    const assignmentId = randomUUID();
    await db.query(
      `INSERT INTO worker_site_zone_assignment(id,worker_id,site_id,site_contractor_id,zone_ids,status,valid_from,valid_until,requested_by_user_id)
       VALUES($1,$2,$3,$4,ARRAY[$5::uuid],'APPROVED',$6,$7,$8)`,
      [
        assignmentId,
        workerId,
        options.targetSiteId,
        options.participationId,
        zoneAuthId,
        validFrom,
        validUntil,
        actorId,
      ],
    );
    await db.query(
      `INSERT INTO worker_zone_permission(id,worker_assignment_id,contractor_zone_permission_id,valid_from,valid_until,granted_by)
       VALUES($1,$2,$3,$4,$5,$6)`,
      [randomUUID(), assignmentId, options.contractorPermissionId, validFrom, validUntil, actorId],
    );
  }
  if (options.grantDeny) {
    await db.query(
      `INSERT INTO zone_access_grant(id,site_id,zone_id,worker_id,effect,valid_from,valid_until)
       VALUES($1,$2,$3,$4,'DENY',$5,$6)`,
      [randomUUID(), options.targetSiteId, zoneAuthId, workerId, validFrom, validUntil],
    );
  }
  await db.query(
    `INSERT INTO face_profile(id,worker_id,user_id,encrypted_template,profile_reference_hash,model_version,status,consent_version,consented_at,created_by_user_id,consent_method)
     VALUES($1,$2,NULL,$3,$4,$5,'ACTIVE','fixture-v1',statement_timestamp(),$6,'SUPERVISED_WORKER_CONFIRMATION')`,
    [
      profileId,
      workerId,
      `tpl_${profileId.replaceAll('-', '')}_`.padEnd(128, 'A'),
      profileReferenceHash,
      MODEL_VERSION,
      actorId,
    ],
  );
  const revRows = await db.query<Array<{ safety_revision: string }>>(
    'SELECT safety_revision FROM face_profile WHERE id=$1',
    [profileId],
  );
  const profileRevision = revRows[0]?.safety_revision;
  assert.ok(profileRevision);
  let consentId: string | null = null;
  if (options.consentPurpose) {
    consentId = randomUUID();
    await db.query(
      `INSERT INTO safety_face_consent(id,profile_id,profile_revision,purpose,consent_version,consent_method,consented_at,source_record_id,source_record_hash,recorded_by_user_id)
       VALUES($1,$2,$3,$4,$5,'SUPERVISED_WORKER_CONFIRMATION',statement_timestamp(),$6,$7,$8)`,
      [
        consentId,
        profileId,
        profileRevision,
        options.consentPurpose,
        options.consentVersion ?? 'safety-face-ppe-zone-v2',
        randomUUID(),
        'd'.repeat(64),
        actorId,
      ],
    );
  }
  for (const extra of options.extraConsentPurposes ?? []) {
    await db.query(
      `INSERT INTO safety_face_consent(id,profile_id,profile_revision,purpose,consent_version,consent_method,consented_at,source_record_id,source_record_hash,recorded_by_user_id)
       VALUES($1,$2,$3,$4,$5,'SUPERVISED_WORKER_CONFIRMATION',statement_timestamp(),$6,$7,$8)`,
      [
        randomUUID(),
        profileId,
        profileRevision,
        extra.purpose,
        extra.consentVersion,
        randomUUID(),
        'd'.repeat(64),
        actorId,
      ],
    );
  }
  return Object.freeze({
    workerId,
    profileId,
    profileReferenceHash,
    profileRevision,
    consentId,
  });
}

async function enqueueZoneEntryClaim(regionId: string, capturedAt?: string) {
  let effectiveCapturedAt = capturedAt;
  if (!effectiveCapturedAt) {
    // Use PostgreSQL's clock truncated to milliseconds after a short step so
    // activated_at <= capturedAt <= transaction_timestamp() holds deterministically.
    await new Promise((resolve) => setTimeout(resolve, 10));
    const [clock] = await db.query<Array<{ ts: string }>>(
      `SELECT to_char(date_trunc('milliseconds', clock_timestamp()) AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS ts`,
    );
    effectiveCapturedAt = clock!.ts;
  }
  const eventId = randomUUID();
  const sessionId = randomUUID();
  const rawPayload = {
    schemaVersion: '1.3.0',
    eventId,
    cameraExternalId: cameraId,
    streamSessionId: sessionId,
    capturedAt: effectiveCapturedAt,
    frameDimensions: { width: 640, height: 480 },
    observations: [
      {
        type: 'PERSON',
        trackId: 11,
        confidence: 0.94,
        boundingBox: {
          x1: 0.2,
          y1: 0.15,
          x2: 0.6,
          y2: 0.85,
          coordinateSpace: 'NORMALIZED_0_1',
        },
      },
      {
        type: 'ZONE_ENTRY',
        trackId: 11,
        regionId,
        geometryVersion: 1,
      },
    ],
    evidence: [
      {
        kind: 'FRAME',
        uri: `local://evidence/${sessionId}/1/${eventId}.jpg`,
        sha256: frameSha256,
      },
    ],
  };
  const payloadHash = computeCanonicalPayloadHash(rawPayload);
  const eventEntity = db.getRepository(AiObservationEventEntity).create({
    eventId,
    payloadHash,
    cameraExternalId: cameraId,
    resolvedCameraId: cameraId,
    streamSessionId: sessionId,
    capturedAt: new Date(effectiveCapturedAt),
    rawPayload,
    processingStatus: EventProcessingStatus.PROCESSED,
    processingNote: null,
  });
  const enqueue = new Mf06EnqueueService(db);
  const [requestId] = await db.transaction(async (manager) => {
    await enqueue.insertFresh(manager, eventEntity);
    return enqueue.enqueueFresh(manager, eventEntity);
  });
  assert.ok(requestId);
  const leases = new Mf06JobLeaseService(db, {
    leaseSeconds: 60,
    maxAttempts: 3,
    retryDelaySeconds: 1,
  });
  const claim = await leases.claim();
  assert.ok(claim);
  assert.equal(claim.requestId, requestId);
  return { eventId, sessionId, payloadHash, requestId, claim };
}

function makeSyntheticFacePrep(
  matched: Pick<SeededWorker, 'profileReferenceHash' | 'profileRevision'> | null,
  provenance: 'SYNTHETIC_TEST' | 'TRUSTED_SERVICE' = 'SYNTHETIC_TEST',
) {
  const contexts = new Mf06ClaimContextReader(db);
  return {
    async prepare(claim: Parameters<Mf06FacePreparation['prepare']>[0], signal: AbortSignal) {
      if (!matched) {
        return { state: 'UNAVAILABLE' as const, reason: 'IDENTITY_UNAVAILABLE' as const };
      }
      const context = await contexts.readForClaim(claim, signal);
      assert.equal(context.status, 'MATCHED');
      if (context.status !== 'MATCHED') {
        return { state: 'UNAVAILABLE' as const, reason: 'CONTEXT_UNAVAILABLE' as const };
      }
      const media = await prepareMf06FaceMedia(
        context,
        '',
        randomUUID(),
        MODEL_VERSION,
        signal,
        async () => frameBytes,
      );
      assert.equal(media.state, 'BOUND_UNATTESTED');
      if (media.state !== 'BOUND_UNATTESTED') {
        return { state: 'UNAVAILABLE' as const, reason: 'MEDIA_UNAVAILABLE' as const };
      }
      return {
        state: 'PREPARED_UNATTESTED' as const,
        context,
        media,
        response: {
          ...media.invocation,
          state: 'CANDIDATE',
          provenance,
          profileReferenceHash: matched.profileReferenceHash,
          profileRevision: matched.profileRevision,
        },
      };
    },
  };
}

before(async () => {
  owned = createIsolatedTestDatabase();
  db = owned.dataSource;
  await owned.initialize();
  authoritySource = new DataSource(
    buildMigrationOptions(
      { DATABASE_URL: resolveTestDatabaseUrl() },
      { profile: 'tracked-v17-identification-ppe-authority', schema: db.driver.schema },
    ),
  );
  await authoritySource.initialize();
  await authoritySource.runMigrations();

  frameBytes = await sharp({
    create: { width: 640, height: 480, channels: 3, background: '#285888' },
  })
    .jpeg({ quality: 95, chromaSubsampling: '4:4:4' })
    .toBuffer();
  frameSha256 = sha256(frameBytes);

  const secret = 'synthetic-mf06-face-zone-grant-secret-32b';
  config = new ConfigService<BackendEnvironment, true>({
    NODE_ENV: 'test',
    AUTH_JWT_SECRET: secret,
  });

  const adminPassword = 'SyntheticAdminPass9!';
  const admin = await db.getRepository(UserEntity).save({
    id: randomUUID(),
    username: `admin-${randomUUID().slice(0, 8)}`,
    displayName: 'Synthetic MF06 Admin',
    passwordHash: await hashPassword(adminPassword),
    isActive: true,
    mustChangePassword: false,
  });
  actorId = admin.id;
  await db.query(
    "INSERT INTO user_role_assignment(id,user_id,site_id,role) VALUES($1,$2,NULL,'ADMIN')",
    [randomUUID(), admin.id],
  );

  siteId = randomUUID();
  otherSiteId = randomUUID();
  cameraId = randomUUID();
  zoneAuthId = randomUUID();
  regionAuthId = randomUUID();
  zoneNoneId = randomUUID();
  regionNoneId = randomUUID();
  zoneProhibitedId = randomUUID();
  regionProhibitedId = randomUUID();

  await db.query("INSERT INTO site(id,code,name) VALUES($1,$1::uuid::text,'Synthetic Site A')", [
    siteId,
  ]);
  await db.query("INSERT INTO site(id,code,name) VALUES($1,$1::uuid::text,'Synthetic Site B')", [
    otherSiteId,
  ]);
  await db.query(
    `INSERT INTO camera(id,site_id,external_id,code,name,type,status)
     VALUES($1,$2,$1::uuid::text,$1::uuid::text,'Zone Camera','ZONE',$3)`,
    [cameraId, siteId, CameraStatus.ACTIVE],
  );
  for (const [zId, rId, policy, name] of [
    [zoneAuthId, regionAuthId, ZoneRestrictionPolicy.AUTHORIZATION_REQUIRED, 'Auth Required Zone'],
    [zoneNoneId, regionNoneId, ZoneRestrictionPolicy.NONE, 'Open Zone'],
    [
      zoneProhibitedId,
      regionProhibitedId,
      ZoneRestrictionPolicy.PROHIBITED_FOR_ALL,
      'Prohibited Zone',
    ],
  ] as const) {
    await db.query(
      `INSERT INTO zone(id,site_id,code,name,type,restriction_policy,required_ppe)
       VALUES($1,$2,$1::uuid::text,$3,$4,$5,'{}')`,
      [zId, siteId, name, ZoneType.RESTRICTED, policy],
    );
    await db.query(
      `INSERT INTO camera_observation_region(id,site_id,camera_id,zone_id,version,is_active,coordinate_space,polygon)
       VALUES($1,$2,$3,$4,1,true,'NORMALIZED_0_1',$5::jsonb)`,
      [
        rId,
        siteId,
        cameraId,
        zId,
        JSON.stringify({
          coordinates: [
            [0.1, 0.1],
            [0.9, 0.1],
            [0.9, 0.9],
            [0.1, 0.9],
          ],
        }),
      ],
    );
  }

  const contractorId = randomUUID();
  const participationId = randomUUID();
  const contractorPermissionId = randomUUID();
  const validFrom = new Date(Date.now() - 48 * 3600 * 1000);
  const validUntil = new Date(Date.now() + 48 * 3600 * 1000);
  await db.query(
    "INSERT INTO contractor(id,code,name,is_active) VALUES($1,$1::uuid::text,'Synthetic Contractor',true)",
    [contractorId],
  );
  await db.query(
    'INSERT INTO contractor_site_participation(id,site_id,contractor_id,is_active,valid_from,valid_until) VALUES($1,$2,$3,true,$4,$5)',
    [participationId, siteId, contractorId, validFrom, validUntil],
  );
  await db.query(
    'INSERT INTO contractor_zone_permission(id,site_contractor_id,zone_id,valid_from,valid_until,granted_by) VALUES($1,$2,$3,$4,$5,$6)',
    [contractorPermissionId, participationId, zoneAuthId, validFrom, validUntil, actorId],
  );

  authorizedWorker = await seedWorkerWithProfile({
    targetSiteId: siteId,
    contractorId,
    participationId,
    contractorPermissionId,
    grantAllow: true,
    consentPurpose: 'SAFETY_MF06',
  });
  unpermittedWorker = await seedWorkerWithProfile({
    targetSiteId: siteId,
    contractorId,
    grantAllow: false,
    consentPurpose: 'SAFETY_MF06',
  });
  deniedGrantWorker = await seedWorkerWithProfile({
    targetSiteId: siteId,
    contractorId,
    participationId,
    contractorPermissionId,
    grantAllow: true,
    grantDeny: true,
    consentPurpose: 'SAFETY_MF06',
  });
  mf05OnlyWorker = await seedWorkerWithProfile({
    targetSiteId: siteId,
    contractorId,
    participationId,
    contractorPermissionId,
    grantAllow: true,
    consentPurpose: 'SAFETY_MF05',
  });
  crossSiteWorker = await seedWorkerWithProfile({
    targetSiteId: otherSiteId,
    contractorId,
    grantAllow: false,
    consentPurpose: 'SAFETY_MF06',
  });
  revocableConsentWorker = await seedWorkerWithProfile({
    targetSiteId: siteId,
    contractorId,
    participationId,
    contractorPermissionId,
    grantAllow: true,
    consentPurpose: 'SAFETY_MF06',
  });
  revocableProfileWorker = await seedWorkerWithProfile({
    targetSiteId: siteId,
    contractorId,
    participationId,
    contractorPermissionId,
    grantAllow: true,
    consentPurpose: 'SAFETY_MF06',
  });
  v1OnlyConsentWorker = await seedWorkerWithProfile({
    targetSiteId: siteId,
    contractorId,
    participationId,
    contractorPermissionId,
    grantAllow: true,
    consentPurpose: 'SAFETY_MF06',
    consentVersion: 'safety-face-ppe-zone-v1',
    extraConsentPurposes: [{ purpose: 'SAFETY_MF05', consentVersion: 'safety-face-ppe-zone-v1' }],
  });
  supersededV2ToV1Worker = await seedWorkerWithProfile({
    targetSiteId: siteId,
    contractorId,
    participationId,
    contractorPermissionId,
    grantAllow: true,
    consentPurpose: 'SAFETY_MF06',
    consentVersion: 'safety-face-ppe-zone-v2',
  });

  const [registry] = await db.query<Array<{ hash: string }>>(
    `SELECT encode(sha256(convert_to(jsonb_agg(to_jsonb(s) ORDER BY s.source_kind COLLATE "C")::text,'UTF8')),'hex') AS hash
     FROM authorization_history_source s`,
  );
  assert.ok(registry?.hash);
  const synthetic = await createSyntheticCutoverRelease(registry.hash);
  cleanupRelease = synthetic.cleanup;
  release = synthetic.release;

  const auth = new AuthService(db, new AuthTokenService(new JwtService(), config));
  const guard = new UserAuthGuard(auth);
  const adminLogin = await auth.login(admin.username, adminPassword, AuthClientType.WEB);
  const adminRequest: AuthenticatedRequest = {
    headers: { authorization: `Bearer ${adminLogin.accessToken}` },
  };
  await guard.authenticateRequest(adminRequest);

  const cutover = await new MainAuthorityCutoverService(db, guard, release, config).activate(
    adminRequest,
    null,
  );
  assert.equal(cutover.commitStatus, 'COMMITTED');
  assert.equal(cutover.witnessConfirmed, true);
});

after(async () => {
  await cleanupRelease?.();
  if (authoritySource?.isInitialized) await authoritySource.destroy();
  await owned.dispose();
});

test('1. recognized worker with active SAFETY_MF06 consent and valid ALLOW grant is ALLOWED/AUTHORIZED with zero intrusion alerts', async () => {
  const { claim, requestId } = await enqueueZoneEntryClaim(regionAuthId);
  const denialCalls: string[] = [];
  const store = new Mf06AssessmentStore(db, async (_manager, assessment) => {
    denialCalls.push(assessment.assessmentId);
  });
  const work = new Mf06ZoneEntryAssessmentWorkPort(
    db,
    new Mf06ClaimContextReader(db),
    new MainQualifiedAuthorityReader(db, release, config),
    makeSyntheticFacePrep(authorizedWorker, 'SYNTHETIC_TEST'),
    new Mf06CandidateMetadataService(new SafetyFaceProfileMetadataReader(), 'SYNTHETIC_TEST'),
    store,
  );
  const signal = new AbortController().signal;
  const prepared = await work.prepare(claim, signal);
  const result = await db.transaction('SERIALIZABLE', (manager) =>
    work.finalize(manager, claim, prepared, signal),
  );

  assert.equal(result.state, 'RECORDED');
  if (result.state !== 'RECORDED') return;
  assert.equal(result.assessment.outcome, 'ALLOWED');
  assert.equal(result.assessment.reasonCode, 'AUTHORIZED');
  assert.equal(result.assessment.workerId, authorizedWorker.workerId);
  assert.equal(result.assessment.profileRevision, authorizedWorker.profileRevision);
  assert.equal(result.assessment.frameSha256, frameSha256);
  assert.ok(result.assessment.cropSha256);
  assert.equal(result.assessment.c02AcceptanceId, undefined);
  assert.equal(
    result.assessment.authorityArtifact?.payload.context.workerId,
    authorizedWorker.workerId,
  );
  assert.deepEqual(denialCalls, []);
  const countRows = await db.query<Array<{ count: number }>>(
    'SELECT count(*)::int AS count FROM zone_entry_assessment WHERE request_id=$1',
    [requestId],
  );
  assert.equal(countRows[0]?.count, 1);
});

test('2. recognized worker without Zone permission or with active DENY grant is DENIED/UNAUTHORIZED (face registration is not permission)', async () => {
  for (const worker of [unpermittedWorker, deniedGrantWorker]) {
    const { claim } = await enqueueZoneEntryClaim(regionAuthId);
    const store = new Mf06AssessmentStore(db);
    const work = new Mf06ZoneEntryAssessmentWorkPort(
      db,
      new Mf06ClaimContextReader(db),
      new MainQualifiedAuthorityReader(db, release, config),
      makeSyntheticFacePrep(worker, 'SYNTHETIC_TEST'),
      new Mf06CandidateMetadataService(new SafetyFaceProfileMetadataReader(), 'SYNTHETIC_TEST'),
      store,
    );
    const signal = new AbortController().signal;
    const prepared = await work.prepare(claim, signal);
    const result = await db.transaction('SERIALIZABLE', (manager) =>
      work.finalize(manager, claim, prepared, signal),
    );
    assert.equal(result.state, 'RECORDED');
    if (result.state !== 'RECORDED') return;
    assert.equal(result.assessment.outcome, 'DENIED');
    assert.equal(result.assessment.reasonCode, 'UNAUTHORIZED');
    assert.equal(result.assessment.workerId, worker.workerId);
    assert.equal(result.assessment.profileRevision, worker.profileRevision);
    assert.equal(result.assessment.frameSha256, frameSha256);
    assert.ok(result.assessment.cropSha256);
    assert.equal(result.assessment.c02AcceptanceId, undefined);
    assert.equal(result.assessment.authorityArtifact?.payload.context.workerId, worker.workerId);
  }
});

test('3. TRUSTED_SERVICE R2 privateReader path projects ZONE_ENTRY_UNAUTHORIZED on DENIED, zero denials on ALLOWED, and never uses UI safety_episode_face_job cache', async () => {
  // Synthetic test wrapper ONLY to exercise the TRUSTED_SERVICE notification/projection branch;
  // never represents operational release attestation.
  const realAuthority = new MainQualifiedAuthorityReader(db, release, config);
  const unwrapped = new WeakMap<
    object,
    Parameters<MainQualifiedAuthorityReader['revalidate']>[2]
  >();
  const trustedAuthority = {
    async prepareForEvent(
      context: Parameters<MainQualifiedAuthorityReader['prepareForEvent']>[0],
      signal?: AbortSignal,
    ) {
      const prepared = await realAuthority.prepareForEvent(context, signal);
      if (prepared.status !== 'QUALIFIED') return prepared;
      const wrapped = Object.freeze({ ...prepared, provenance: 'OPERATIONAL_REVIEWED' as const });
      unwrapped.set(wrapped, prepared);
      return wrapped;
    },
    async revalidate(
      manager: Parameters<MainQualifiedAuthorityReader['revalidate']>[0],
      input: Parameters<MainQualifiedAuthorityReader['revalidate']>[1],
      prepared: Parameters<MainQualifiedAuthorityReader['revalidate']>[2],
    ) {
      const original = unwrapped.get(prepared) ?? prepared;
      const result = await realAuthority.revalidate(manager, input, original);
      return result.status === 'QUALIFIED'
        ? Object.freeze({ ...result, provenance: 'OPERATIONAL_REVIEWED' as const })
        : result;
    },
  };

  // Subcase A: real Mf06FacePreparation + R2 privateReader + unauthorized worker -> DENIED/UNAUTHORIZED + notification denial
  {
    const { claim } = await enqueueZoneEntryClaim(regionAuthId);
    const contexts = new Mf06ClaimContextReader(db);
    let privateReaderCalls = 0;
    const facePrep = new Mf06FacePreparation(
      contexts,
      new SafetyFaceCandidateReader(db),
      {
        async resolve(input) {
          assert.ok(
            input.candidates.some(
              (c) =>
                c.profileReferenceHash === unpermittedWorker.profileReferenceHash &&
                c.profileRevision === unpermittedWorker.profileRevision,
            ),
          );
          assert.equal(
            input.candidates.some(
              (c) => c.profileReferenceHash === mf05OnlyWorker.profileReferenceHash,
            ),
            false,
            'SAFETY_MF05-only profile must never be sent to MF06 resolver',
          );
          return {
            ...input.invocation,
            state: 'CANDIDATE',
            provenance: 'TRUSTED_SERVICE',
            profileReferenceHash: unpermittedWorker.profileReferenceHash,
            profileRevision: unpermittedWorker.profileRevision,
          };
        },
      },
      '',
      MODEL_VERSION,
      async (requestedSha256) => {
        privateReaderCalls++;
        assert.equal(requestedSha256, frameSha256);
        return frameBytes;
      },
    );
    const projectedSubtypes: string[] = [];
    const store = new Mf06AssessmentStore(db, async (manager, assessment) => {
      const denial = await store.readNotificationDenialInTransaction(
        manager,
        assessment.siteId,
        assessment.assessmentId,
      );
      if (denial) projectedSubtypes.push(denial.candidateSubtype);
    });
    const work = new Mf06ZoneEntryAssessmentWorkPort(
      db,
      contexts,
      trustedAuthority,
      facePrep,
      new Mf06CandidateMetadataService(new SafetyFaceProfileMetadataReader(), 'TRUSTED_SERVICE'),
      store,
    );
    const signal = new AbortController().signal;
    const prepared = await work.prepare(claim, signal);
    const result = await db.transaction('SERIALIZABLE', (manager) =>
      work.finalize(manager, claim, prepared, signal),
    );
    assert.equal(privateReaderCalls, 1);
    assert.equal(result.state, 'RECORDED');
    if (result.state !== 'RECORDED') return;
    assert.equal(result.assessment.outcome, 'DENIED');
    assert.equal(result.assessment.reasonCode, 'UNAUTHORIZED');
    assert.equal(result.assessment.provenance, 'TRUSTED_SERVICE');
    assert.equal(result.assessment.workerId, unpermittedWorker.workerId);
    assert.deepEqual(projectedSubtypes, ['ZONE_ENTRY_UNAUTHORIZED']);
  }

  // Subcase B: authorized worker via TRUSTED_SERVICE + R2 privateReader -> ALLOWED/AUTHORIZED + ZERO denials
  {
    const { claim } = await enqueueZoneEntryClaim(regionAuthId);
    const contexts = new Mf06ClaimContextReader(db);
    const facePrep = new Mf06FacePreparation(
      contexts,
      new SafetyFaceCandidateReader(db),
      {
        async resolve(input) {
          return {
            ...input.invocation,
            state: 'CANDIDATE',
            provenance: 'TRUSTED_SERVICE',
            profileReferenceHash: authorizedWorker.profileReferenceHash,
            profileRevision: authorizedWorker.profileRevision,
          };
        },
      },
      '',
      MODEL_VERSION,
      async () => frameBytes,
    );
    const projectedSubtypes: string[] = [];
    const store = new Mf06AssessmentStore(db, async (manager, assessment) => {
      const denial = await store.readNotificationDenialInTransaction(
        manager,
        assessment.siteId,
        assessment.assessmentId,
      );
      if (denial) projectedSubtypes.push(denial.candidateSubtype);
    });
    const work = new Mf06ZoneEntryAssessmentWorkPort(
      db,
      contexts,
      trustedAuthority,
      facePrep,
      new Mf06CandidateMetadataService(new SafetyFaceProfileMetadataReader(), 'TRUSTED_SERVICE'),
      store,
    );
    const signal = new AbortController().signal;
    const prepared = await work.prepare(claim, signal);
    const result = await db.transaction('SERIALIZABLE', (manager) =>
      work.finalize(manager, claim, prepared, signal),
    );
    assert.equal(result.state, 'RECORDED');
    if (result.state !== 'RECORDED') return;
    assert.equal(result.assessment.outcome, 'ALLOWED');
    assert.equal(result.assessment.reasonCode, 'AUTHORIZED');
    assert.equal(result.assessment.provenance, 'TRUSTED_SERVICE');
    assert.equal(result.assessment.workerId, authorizedWorker.workerId);
    assert.deepEqual(projectedSubtypes, []);
  }

  // Subcase C: UI cached suggestion in safety_episode_face_job must NEVER be used as Zone authority
  {
    const { claim, eventId } = await enqueueZoneEntryClaim(regionAuthId);
    const episodeId = randomUUID();
    await db.query(
      `INSERT INTO safety_episode(id,site_id,camera_id,event_id,person_observation_index,payload_hash,first_observed_at,last_observed_at)
       SELECT $1,$2,$3,event_id,0,payload_hash,captured_at,captured_at
       FROM ai_observation_event WHERE event_id=$4`,
      [episodeId, siteId, cameraId, eventId],
    );
    await db.query(
      `INSERT INTO safety_episode_face_job(episode_id,site_id,purpose,status,worker_id,profile_id,profile_revision,consent_id,model_version,score_band,source_event_id,person_observation_index,frame_sha256,crop_sha256)
       VALUES($1,$2,'SAFETY_MF06','SUGGESTED',$3,$4,$5,$6,$7,'HIGH',$8,0,$9,$10)`,
      [
        episodeId,
        siteId,
        authorizedWorker.workerId,
        authorizedWorker.profileId,
        authorizedWorker.profileRevision,
        authorizedWorker.consentId,
        MODEL_VERSION,
        eventId,
        frameSha256,
        'e'.repeat(64),
      ],
    );
    const contexts = new Mf06ClaimContextReader(db);
    const facePrep = new Mf06FacePreparation(
      contexts,
      new SafetyFaceCandidateReader(db),
      {
        async resolve(input) {
          return {
            ...input.invocation,
            state: 'UNAVAILABLE',
            provenance: 'TRUSTED_SERVICE',
            reason: 'NO_MATCH',
          };
        },
      },
      '',
      MODEL_VERSION,
      async () => frameBytes,
    );
    const work = new Mf06ZoneEntryAssessmentWorkPort(
      db,
      contexts,
      trustedAuthority,
      facePrep,
      new Mf06CandidateMetadataService(new SafetyFaceProfileMetadataReader(), 'TRUSTED_SERVICE'),
      new Mf06AssessmentStore(db),
    );
    const signal = new AbortController().signal;
    const prepared = await work.prepare(claim, signal);
    const result = await db.transaction('SERIALIZABLE', (manager) =>
      work.finalize(manager, claim, prepared, signal),
    );
    assert.equal(result.state, 'RECORDED');
    if (result.state !== 'RECORDED') return;
    assert.equal(result.assessment.outcome, 'UNAVAILABLE');
    assert.equal(result.assessment.reasonCode, 'IDENTITY_UNAVAILABLE');
    assert.equal(result.assessment.workerId, null);
    assert.equal(result.assessment.authorityArtifact?.payload.context.workerId, null);
  }
});

test('4. UNKNOWN face stays UNAVAILABLE/IDENTITY_UNAVAILABLE with null-worker archive and zero denials', async () => {
  const { claim } = await enqueueZoneEntryClaim(regionAuthId);
  const denialCalls: string[] = [];
  const store = new Mf06AssessmentStore(db, async (_manager, assessment) => {
    denialCalls.push(assessment.assessmentId);
  });
  const work = new Mf06ZoneEntryAssessmentWorkPort(
    db,
    new Mf06ClaimContextReader(db),
    new MainQualifiedAuthorityReader(db, release, config),
    makeSyntheticFacePrep(null, 'SYNTHETIC_TEST'),
    new Mf06CandidateMetadataService(new SafetyFaceProfileMetadataReader(), 'SYNTHETIC_TEST'),
    store,
  );
  const signal = new AbortController().signal;
  const prepared = await work.prepare(claim, signal);
  const result = await db.transaction('SERIALIZABLE', (manager) =>
    work.finalize(manager, claim, prepared, signal),
  );

  assert.equal(result.state, 'RECORDED');
  if (result.state !== 'RECORDED') return;
  assert.equal(result.assessment.outcome, 'UNAVAILABLE');
  assert.equal(result.assessment.reasonCode, 'IDENTITY_UNAVAILABLE');
  assert.equal(result.assessment.workerId, null);
  assert.equal(result.assessment.profileRevision, null);
  assert.equal(result.assessment.authorityArtifact?.payload.context.workerId, null);
  assert.deepEqual(denialCalls, []);
});

test('5. revoked consent/profile between prepare and finalize, missing SAFETY_MF06 purpose, and cross-site worker fail closed with zero authority', async () => {
  const signal = new AbortController().signal;

  // 5a. Consent revoked between prepare() and finalize() (TOCTOU)
  {
    const { claim } = await enqueueZoneEntryClaim(regionAuthId);
    const work = new Mf06ZoneEntryAssessmentWorkPort(
      db,
      new Mf06ClaimContextReader(db),
      new MainQualifiedAuthorityReader(db, release, config),
      makeSyntheticFacePrep(revocableConsentWorker, 'SYNTHETIC_TEST'),
      new Mf06CandidateMetadataService(new SafetyFaceProfileMetadataReader(), 'SYNTHETIC_TEST'),
      new Mf06AssessmentStore(db),
    );
    const prepared = await work.prepare(claim, signal);
    await db.query(
      `INSERT INTO safety_face_consent_revocation(consent_id,revoked_at,source_record_id,source_record_hash,recorded_by_user_id)
       VALUES($1,statement_timestamp(),$2,$3,$4)`,
      [revocableConsentWorker.consentId, randomUUID(), 'd'.repeat(64), actorId],
    );
    const result = await db.transaction('SERIALIZABLE', (manager) =>
      work.finalize(manager, claim, prepared, signal),
    );
    assert.equal(result.state, 'RECORDED');
    if (result.state !== 'RECORDED') return;
    assert.equal(result.assessment.outcome, 'UNAVAILABLE');
    assert.equal(result.assessment.reasonCode, 'PROFILE_REVOKED');
    assert.equal(result.assessment.workerId, null);
    assert.equal(result.assessment.profileRevision, null);
    assert.equal(result.assessment.authorityArtifact?.payload.context.workerId, null);
  }

  // 5b. Profile revoked between prepare() and finalize()
  {
    const { claim } = await enqueueZoneEntryClaim(regionAuthId);
    const work = new Mf06ZoneEntryAssessmentWorkPort(
      db,
      new Mf06ClaimContextReader(db),
      new MainQualifiedAuthorityReader(db, release, config),
      makeSyntheticFacePrep(revocableProfileWorker, 'SYNTHETIC_TEST'),
      new Mf06CandidateMetadataService(new SafetyFaceProfileMetadataReader(), 'SYNTHETIC_TEST'),
      new Mf06AssessmentStore(db),
    );
    const prepared = await work.prepare(claim, signal);
    await db.query(
      "UPDATE face_profile SET status='REVOKED', revoked_at=statement_timestamp() WHERE id=$1",
      [revocableProfileWorker.profileId],
    );
    const result = await db.transaction('SERIALIZABLE', (manager) =>
      work.finalize(manager, claim, prepared, signal),
    );
    assert.equal(result.state, 'RECORDED');
    if (result.state !== 'RECORDED') return;
    assert.equal(result.assessment.outcome, 'UNAVAILABLE');
    assert.equal(result.assessment.reasonCode, 'PROFILE_REVOKED');
    assert.equal(result.assessment.workerId, null);
    assert.equal(result.assessment.authorityArtifact?.payload.context.workerId, null);
  }

  // 5c. Missing SAFETY_MF06 purpose (worker only consented to SAFETY_MF05)
  {
    const { claim } = await enqueueZoneEntryClaim(regionAuthId);
    const work = new Mf06ZoneEntryAssessmentWorkPort(
      db,
      new Mf06ClaimContextReader(db),
      new MainQualifiedAuthorityReader(db, release, config),
      makeSyntheticFacePrep(mf05OnlyWorker, 'SYNTHETIC_TEST'),
      new Mf06CandidateMetadataService(new SafetyFaceProfileMetadataReader(), 'SYNTHETIC_TEST'),
      new Mf06AssessmentStore(db),
    );
    const prepared = await work.prepare(claim, signal);
    const result = await db.transaction('SERIALIZABLE', (manager) =>
      work.finalize(manager, claim, prepared, signal),
    );
    assert.equal(result.state, 'RECORDED');
    if (result.state !== 'RECORDED') return;
    assert.equal(result.assessment.outcome, 'UNAVAILABLE');
    assert.equal(result.assessment.reasonCode, 'PROFILE_REVOKED');
    assert.equal(result.assessment.workerId, null);
    assert.equal(result.assessment.authorityArtifact?.payload.context.workerId, null);
  }

  // 5d. Cross-site worker profile (enrolled with SAFETY_MF06 in Site B, event in Site A)
  {
    const { claim } = await enqueueZoneEntryClaim(regionAuthId);
    const work = new Mf06ZoneEntryAssessmentWorkPort(
      db,
      new Mf06ClaimContextReader(db),
      new MainQualifiedAuthorityReader(db, release, config),
      makeSyntheticFacePrep(crossSiteWorker, 'SYNTHETIC_TEST'),
      new Mf06CandidateMetadataService(new SafetyFaceProfileMetadataReader(), 'SYNTHETIC_TEST'),
      new Mf06AssessmentStore(db),
    );
    const prepared = await work.prepare(claim, signal);
    const result = await db.transaction('SERIALIZABLE', (manager) =>
      work.finalize(manager, claim, prepared, signal),
    );
    assert.equal(result.state, 'RECORDED');
    if (result.state !== 'RECORDED') return;
    assert.equal(result.assessment.outcome, 'UNAVAILABLE');
    assert.equal(result.assessment.reasonCode, 'PROFILE_REVOKED');
    assert.equal(result.assessment.workerId, null);
    assert.equal(result.assessment.authorityArtifact?.payload.context.workerId, null);
  }
});

test('6. NONE and PROHIBITED_FOR_ALL bypass Face preparation, and provenance mismatch fails closed', async () => {
  const signal = new AbortController().signal;
  for (const [regionId, expectedOutcome, expectedReason] of [
    [regionNoneId, 'ALLOWED', 'POLICY_NONE'],
    [regionProhibitedId, 'DENIED', 'POLICY_PROHIBITED'],
  ] as const) {
    const { claim } = await enqueueZoneEntryClaim(regionId);
    const work = new Mf06ZoneEntryAssessmentWorkPort(
      db,
      new Mf06ClaimContextReader(db),
      new MainQualifiedAuthorityReader(db, release, config),
      {
        async prepare() {
          throw new Error('NONE/PROHIBITED policy must not invoke Face preparation');
        },
      },
      new Mf06CandidateMetadataService(new SafetyFaceProfileMetadataReader(), 'SYNTHETIC_TEST'),
      new Mf06AssessmentStore(db),
    );
    const prepared = await work.prepare(claim, signal);
    const result = await db.transaction('SERIALIZABLE', (manager) =>
      work.finalize(manager, claim, prepared, signal),
    );
    assert.equal(result.state, 'RECORDED');
    if (result.state !== 'RECORDED') return;
    assert.equal(result.assessment.outcome, expectedOutcome);
    assert.equal(result.assessment.reasonCode, expectedReason);
    assert.equal(result.assessment.workerId, null);
  }

  // Provenance mismatch: TRUSTED_SERVICE identity response must not evaluate against SYNTHETIC_TEST authority
  {
    const { claim } = await enqueueZoneEntryClaim(regionAuthId);
    const work = new Mf06ZoneEntryAssessmentWorkPort(
      db,
      new Mf06ClaimContextReader(db),
      new MainQualifiedAuthorityReader(db, release, config),
      makeSyntheticFacePrep(authorizedWorker, 'TRUSTED_SERVICE'),
      new Mf06CandidateMetadataService(new SafetyFaceProfileMetadataReader(), 'TRUSTED_SERVICE'),
      new Mf06AssessmentStore(db),
    );
    const prepared = await work.prepare(claim, signal);
    const result = await db.transaction('SERIALIZABLE', (manager) =>
      work.finalize(manager, claim, prepared, signal),
    );
    assert.equal(result.state, 'RECORDED');
    if (result.state !== 'RECORDED') return;
    assert.equal(result.assessment.outcome, 'UNAVAILABLE');
    assert.equal(result.assessment.reasonCode, 'IDENTITY_UNAVAILABLE');
    assert.equal(result.assessment.workerId, null);
    assert.equal(result.assessment.authorityArtifact?.payload.context.workerId, null);
  }

  // Prepare/finalize consent race (provisional read returned null during prepare, final lock sees eligible metadata)
  // must request a clean retry instead of evaluating an unscoped archive.
  {
    const { claim } = await enqueueZoneEntryClaim(regionAuthId);
    const work = new Mf06ZoneEntryAssessmentWorkPort(
      db,
      new Mf06ClaimContextReader(db),
      new MainQualifiedAuthorityReader(db, release, config),
      makeSyntheticFacePrep(authorizedWorker, 'SYNTHETIC_TEST'),
      new Mf06CandidateMetadataService(new SafetyFaceProfileMetadataReader(), 'SYNTHETIC_TEST'),
      new Mf06AssessmentStore(db),
      {
        async findCurrentForSafety() {
          return { state: 'UNAVAILABLE' };
        },
      },
    );
    const prepared = await work.prepare(claim, signal);
    await assert.rejects(
      db.transaction('SERIALIZABLE', (manager) => work.finalize(manager, claim, prepared, signal)),
      (error: unknown) =>
        error instanceof Error &&
        'code' in error &&
        (error as { code?: unknown }).code === 'DATABASE_UNAVAILABLE',
    );
  }
});

test('7. sealed tracked permission Zone: ALLOWED preserves PPE, UNKNOWN notifies Safety without a Worker, and DENIED groups separately', async () => {
  const trackedOwned = createIsolatedTestDatabase();
  const tdb = trackedOwned.dataSource;
  let trackedPreAuthoritySource: DataSource | undefined;
  let trackedAuthoritySource: DataSource | undefined;
  let trackedReleaseCleanup: (() => Promise<void>) | undefined;
  try {
    await trackedOwned.initialize();
    // Apply tracked v1.8 mask migrations first so seedTrackedFrameFixture and v2.1.0 policy issuance
    // run before the authority cutover journal requires signed command contexts, then upgrade to authority.
    trackedPreAuthoritySource = new DataSource(
      buildMigrationOptions(
        { DATABASE_URL: resolveTestDatabaseUrl() },
        { profile: 'tracked-v18-identification-ppe-mask', schema: tdb.driver.schema },
      ),
    );
    await trackedPreAuthoritySource.initialize();
    await trackedPreAuthoritySource.runMigrations();

    const f = await seedTrackedFrameFixture(tdb, ['HARD_HAT']);
    assert.ok(f.ppeRegionId);
    // Issue v2.0.0 then v2.1.0 mask camera policy bundle + receipt matching live cloud 1.8.0 wire.
    const v21BundleSha = await tdb.transaction(async (tx) => {
      const baseBundle = await readHistoricalIssuedCameraBundleInTransaction(tx, {
        ...f.context,
        siteId: f.siteId,
        cameraExternalId: f.cameraId,
      });
      assert.ok(baseBundle && baseBundle.schemaVersion === '1.0.0');
      const v2Content = {
        schemaVersion: '2.0.0' as const,
        cameraId: f.cameraId,
        cameraExternalId: f.cameraId,
        configurationVersion: 2,
        viewRevision: 1,
        issuedAt: new Date().toISOString(),
        cameraPpePolicy: { mode: 'DISABLED' as const, reason: 'Synthetic Region policy fixture' },
        regions: baseBundle.regions.map((region) => ({
          regionId: region.regionId,
          geometryVersion: region.geometryVersion,
          coordinateSpace: region.coordinateSpace,
          polygon: region.polygon,
          zoneId: region.zoneId,
          policyRevision: region.policyRevision,
          ppePolicy: {
            mode: 'EXPLICIT' as const,
            requiredPpe: ['HARD_HAT' as const, 'SAFETY_VEST' as const],
          },
        })),
      };
      const v2Bundle = { ...v2Content, bundleSha256: computeCanonicalPayloadHash(v2Content) };
      await tx.query('SELECT id FROM camera WHERE id=$1 FOR UPDATE', [f.cameraId]);
      await tx.query('UPDATE camera SET configuration_version=2 WHERE id=$1', [f.cameraId]);
      await insertCameraPolicyBundle(tx, f.siteId, v2Bundle);
      const cameraPpePolicy = { mode: 'EXPLICIT', requiredPpe: ['HARD_HAT', 'MASK'] };
      const v21Hash = computeCanonicalPayloadHash({
        ...v2Content,
        configurationVersion: 3,
        schemaVersion: '2.1.0',
        cameraPpePolicy,
      });
      await tx.query('UPDATE camera SET configuration_version=3 WHERE id=$1', [f.cameraId]);
      await tx.query(
        `INSERT INTO camera_configuration_bundle(camera_id,configuration_version,site_id,camera_external_id,
          view_revision,issued_at,bundle_sha256,schema_version,camera_ppe_policy)
         SELECT camera_id,3,site_id,camera_external_id,view_revision,issued_at,$3,'2.1.0',$2::jsonb
         FROM camera_configuration_bundle WHERE camera_id=$1 AND configuration_version=2`,
        [f.cameraId, JSON.stringify(cameraPpePolicy), v21Hash],
      );
      await tx.query(
        `INSERT INTO camera_configuration_bundle_region(camera_id,configuration_version,region_id,
          geometry_version,zone_id,policy_revision,ppe_policy)
         SELECT camera_id,3,region_id,geometry_version,zone_id,policy_revision,ppe_policy
         FROM camera_configuration_bundle_region WHERE camera_id=$1 AND configuration_version=2`,
        [f.cameraId],
      );
      return v21Hash;
    });
    const v21ReceiptCommandId = randomUUID();
    await recordCameraConfigurationAcknowledgement(tdb, f.cameraId, f.generation.secret, {
      commandId: v21ReceiptCommandId,
      workerGenerationId: f.generation.workerGenerationId,
      streamSessionId: f.generation.streamSessionId,
      configurationVersion: 3,
      bundleSha256: v21BundleSha,
      viewRevision: 1,
      outcome: 'LOADED',
    });
    Object.assign(f.context, {
      configurationVersion: 3,
      bundleSha256: v21BundleSha,
      receiptCommandId: v21ReceiptCommandId,
    });

    const routeEpoch = '00000000-0000-4000-8000-000000000001';
    await tdb.query(
      "UPDATE camera_worker_generation SET observation_route_mode='EPISODE_TRACKED',tracking_route_epoch=$2,tracked_wire_version='1.8.0' WHERE id=$1",
      [f.generation.workerGenerationId, routeEpoch],
    );
    const zoneRows = await tdb.query<Array<{ zone_id: string }>>(
      'SELECT zone_id FROM camera_observation_region WHERE id=$1',
      [f.ppeRegionId],
    );
    const trackedZoneId = zoneRows[0]?.zone_id;
    assert.ok(trackedZoneId);
    await tdb.query("UPDATE zone SET restriction_policy='AUTHORIZATION_REQUIRED' WHERE id=$1", [
      trackedZoneId,
    ]);

    trackedAuthoritySource = new DataSource(
      buildMigrationOptions(
        { DATABASE_URL: resolveTestDatabaseUrl() },
        { profile: 'tracked-v18-identification-ppe-mask-authority', schema: tdb.driver.schema },
      ),
    );
    await trackedAuthoritySource.initialize();
    await trackedAuthoritySource.runMigrations();

    const adminPassword = 'SyntheticAdminPass9!';
    const admin = await tdb.getRepository(UserEntity).save({
      id: randomUUID(),
      username: `tracked-admin-${randomUUID().slice(0, 8)}`,
      displayName: 'Synthetic Tracked Admin',
      passwordHash: await hashPassword(adminPassword),
      isActive: true,
      mustChangePassword: false,
    });
    await tdb.query(
      "INSERT INTO user_role_assignment(id,user_id,site_id,role) VALUES($1,$2,NULL,'ADMIN')",
      [randomUUID(), admin.id],
    );
    const officerId = randomUUID();
    const officerPassword = 'SyntheticOfficerPass9!';
    await tdb.query(
      "INSERT INTO app_user(id,username,display_name,password_hash,is_active,must_change_password) VALUES($1,$1::uuid::text,'Safety Officer',$2,true,false)",
      [officerId, await hashPassword(officerPassword)],
    );
    await tdb.query(
      "INSERT INTO user_role_assignment(id,user_id,site_id,role) VALUES($1,$2,$3,'SAFETY_OFFICER')",
      [randomUUID(), officerId, f.siteId],
    );

    const contractorId = randomUUID();
    const participationId = randomUUID();
    const contractorPermissionId = randomUUID();
    const parentFrom = new Date(Date.now() - 48 * 3600 * 1000);
    const parentUntil = new Date(Date.now() + 48 * 3600 * 1000);
    const childFrom = new Date(Date.now() - 24 * 3600 * 1000);
    const childUntil = new Date(Date.now() + 24 * 3600 * 1000);
    await tdb.query(
      "INSERT INTO contractor(id,code,name,is_active) VALUES($1,$1::uuid::text,'Tracked Contractor',true)",
      [contractorId],
    );
    await tdb.query(
      'INSERT INTO contractor_site_participation(id,site_id,contractor_id,is_active,valid_from,valid_until) VALUES($1,$2,$3,true,$4,$5)',
      [participationId, f.siteId, contractorId, parentFrom, parentUntil],
    );
    await tdb.query(
      'INSERT INTO contractor_zone_permission(id,site_contractor_id,zone_id,valid_from,valid_until,granted_by) VALUES($1,$2,$3,$4,$5,$6)',
      [contractorPermissionId, participationId, trackedZoneId, parentFrom, parentUntil, admin.id],
    );

    const seedTrackedWorker = async (grantAllow: boolean) => {
      const workerId = randomUUID();
      const profileId = randomUUID();
      const profileReferenceHash = randomUUID().replaceAll('-', '').repeat(2);
      await tdb.query(
        "INSERT INTO worker(id,site_id,contractor_id,external_id,display_name,is_active) VALUES($1,$2,$3,$1::uuid::text,'Tracked Worker',true)",
        [workerId, f.siteId, contractorId],
      );
      if (grantAllow) {
        const assignmentId = randomUUID();
        await tdb.query(
          `INSERT INTO worker_site_zone_assignment(id,worker_id,site_id,site_contractor_id,zone_ids,status,valid_from,valid_until,requested_by_user_id)
           VALUES($1,$2,$3,$4,ARRAY[$5::uuid],'APPROVED',$6,$7,$8)`,
          [
            assignmentId,
            workerId,
            f.siteId,
            participationId,
            trackedZoneId,
            childFrom,
            childUntil,
            admin.id,
          ],
        );
        await tdb.query(
          `INSERT INTO worker_zone_permission(id,worker_assignment_id,contractor_zone_permission_id,valid_from,valid_until,granted_by)
           VALUES($1,$2,$3,$4,$5,$6)`,
          [randomUUID(), assignmentId, contractorPermissionId, childFrom, childUntil, admin.id],
        );
      }
      await tdb.query(
        `INSERT INTO face_profile(id,worker_id,user_id,encrypted_template,profile_reference_hash,model_version,status,consent_version,consented_at,created_by_user_id,consent_method)
         VALUES($1,$2,NULL,$3,$4,$5,'ACTIVE','fixture-v1',statement_timestamp(),$6,'SUPERVISED_WORKER_CONFIRMATION')`,
        [
          profileId,
          workerId,
          `tpl_${profileId.replaceAll('-', '')}_`.padEnd(128, 'A'),
          profileReferenceHash,
          MODEL_VERSION,
          admin.id,
        ],
      );
      const revRows = await tdb.query<Array<{ safety_revision: string }>>(
        'SELECT safety_revision FROM face_profile WHERE id=$1',
        [profileId],
      );
      const profileRevision = revRows[0]!.safety_revision;
      await tdb.query(
        `INSERT INTO safety_face_consent(id,profile_id,profile_revision,purpose,consent_version,consent_method,consented_at,source_record_id,source_record_hash,recorded_by_user_id)
         VALUES($1,$2,$3,'SAFETY_MF06','safety-face-ppe-zone-v2','SUPERVISED_WORKER_CONFIRMATION',statement_timestamp(),$4,$5,$6)`,
        [randomUUID(), profileId, profileRevision, randomUUID(), 'd'.repeat(64), admin.id],
      );
      return { workerId, profileReferenceHash, profileRevision };
    };

    const allowedWorker = await seedTrackedWorker(true);
    const deniedWorker = await seedTrackedWorker(false);

    const [registry] = await tdb.query<Array<{ hash: string }>>(
      `SELECT encode(sha256(convert_to(jsonb_agg(to_jsonb(s) ORDER BY s.source_kind COLLATE "C")::text,'UTF8')),'hex') AS hash
       FROM authorization_history_source s`,
    );
    const synthetic = await createSyntheticCutoverRelease(registry!.hash);
    trackedReleaseCleanup = synthetic.cleanup;
    const tConfig = new ConfigService<BackendEnvironment, true>({
      NODE_ENV: 'test',
      AUTH_JWT_SECRET: 'synthetic-tracked-mf06-secret-32-bytes',
      MF06_ENQUEUE_ENABLED: true,
      MF06_ENQUEUE_MAX_OUTSTANDING: 16,
    });
    const auth = new AuthService(tdb, new AuthTokenService(new JwtService(), tConfig));
    const guard = new UserAuthGuard(auth);
    const adminLogin = await auth.login(admin.username, adminPassword, AuthClientType.WEB);
    const adminRequest: AuthenticatedRequest = {
      headers: { authorization: `Bearer ${adminLogin.accessToken}` },
    };
    await guard.authenticateRequest(adminRequest);
    const cutover = await new MainAuthorityCutoverService(
      tdb,
      guard,
      synthetic.release,
      tConfig,
    ).activate(adminRequest, null);
    assert.equal(cutover.commitStatus, 'COMMITTED');

    const trackedBytes = await sharp({
      create: { width: 120, height: 80, channels: 3, background: '#336699' },
    })
      .jpeg({ quality: 95, chromaSubsampling: '4:4:4' })
      .toBuffer();
    const trackedSha = sha256(trackedBytes);

    const authenticator = new TrackedPartAuthenticator(new CameraEventAdmissionService(), {
      wireVersion: '1.8.0',
      profileSha256: 'a'.repeat(64),
      allowedCameraIds: [f.cameraId],
      clockToleranceMs: 5000,
      routeEpoch,
    });
    const trackedStore = new TrackedFramePrototypeStore(authenticator, {
      pendingTtlMs: 30000,
      maxPendingFrames: 16,
      maxPendingParts: 32,
      maxPendingPayloadBytes: 100000,
    });
    const trackedAdmission = new TrackedFrameAdmission(
      authenticator,
      {
        firstFramePolicy: 'FIRST_COMMITTED_CAPTURE',
        maxCaptureGapMs: 10000,
        maxSourceSequenceGap: '10',
        maxSegmentRows: 32,
      },
      new TrackedSafetyProjection(tdb, tConfig, { maxRecipients: 8 }),
    );

    // Synthetic test wrapper ONLY to exercise TRUSTED_SERVICE notification projection;
    // never represents operational release attestation.
    const realAuthority = new MainQualifiedAuthorityReader(tdb, synthetic.release, tConfig);
    const unwrapped = new WeakMap<
      object,
      Parameters<MainQualifiedAuthorityReader['revalidate']>[2]
    >();
    const trustedAuthority = {
      async prepareForEvent(
        context: Parameters<MainQualifiedAuthorityReader['prepareForEvent']>[0],
        signal?: AbortSignal,
      ) {
        const prepared = await realAuthority.prepareForEvent(context, signal);
        if (prepared.status !== 'QUALIFIED') return prepared;
        const wrapped = Object.freeze({ ...prepared, provenance: 'OPERATIONAL_REVIEWED' as const });
        unwrapped.set(wrapped, prepared);
        return wrapped;
      },
      async revalidate(
        manager: Parameters<MainQualifiedAuthorityReader['revalidate']>[0],
        input: Parameters<MainQualifiedAuthorityReader['revalidate']>[1],
        prepared: Parameters<MainQualifiedAuthorityReader['revalidate']>[2],
      ) {
        const original = unwrapped.get(prepared) ?? prepared;
        const result = await realAuthority.revalidate(manager, input, original);
        return result.status === 'QUALIFIED'
          ? Object.freeze({ ...result, provenance: 'OPERATIONAL_REVIEWED' as const })
          : result;
      },
    };

    const projection = new Mf06DeniedEpisodeProjection(tdb, { maxRecipients: 8 });
    const assessmentStore = new Mf06AssessmentStore(tdb, async (manager, assessment) => {
      await projection.project(manager, assessment.siteId, assessment.assessmentId);
    });
    const leases = new Mf06JobLeaseService(tdb, {
      leaseSeconds: 60,
      maxAttempts: 3,
      retryDelaySeconds: 1,
    });
    const contexts = new Mf06ClaimContextReader(tdb);

    const admitAndAssess = async (
      sequence: string,
      segmentId: string,
      matched: { profileReferenceHash: string; profileRevision: string } | null,
      previousEventId?: string,
      missingHelmet = false,
    ) => {
      await new Promise((r) => setTimeout(r, 10));
      const [clock] = await tdb.query<Array<{ ts: string }>>(
        `SELECT to_char(date_trunc('milliseconds', clock_timestamp()) AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS ts`,
      );
      const base = f.event(0, 1, sequence);
      const payload = {
        ...base,
        schemaVersion: '1.8.0' as const,
        capturedAt: clock!.ts,
        observations: [
          {
            type: 'PERSON',
            trackId: 1,
            boundingBox: {
              x1: 0.1,
              y1: 0.1,
              x2: 0.8,
              y2: 0.9,
              coordinateSpace: 'NORMALIZED_0_1',
            },
          },
          {
            type: 'ZONE_ENTRY',
            trackId: 1,
            regionId: f.ppeRegionId!,
            geometryVersion: 1,
            entryOrigin: previousEventId
              ? ('OUTSIDE_TO_INSIDE' as const)
              : ('INSIDE_ENTRY_UNOBSERVED' as const),
          },
          // The person is inside a Region with its own PPE policy. Camera fallback does not apply.
          ...(missingHelmet
            ? [
                {
                  type: 'PPE',
                  trackId: 1,
                  ppeItem: 'HARD_HAT',
                  regionId: f.ppeRegionId!,
                  geometryVersion: 1,
                  status: 'MISSING',
                },
              ]
            : []),
        ],
        evidence: [
          {
            kind: 'FRAME',
            uri: `local://evidence/${f.generation.streamSessionId}/${sequence}/${base.eventId}.jpg`,
            sha256: trackedSha,
          },
        ],
        continuity: {
          ...base.continuity,
          subjects: [
            {
              personObservationIndex: 0,
              segmentId,
              link: previousEventId
                ? { kind: 'CONTINUE', previousEventId, previousPersonObservationIndex: 0 }
                : { kind: 'START', reason: 'INITIAL' },
            },
          ],
        },
      };
      await trackedStore.store(tdb, payload, f.context, f.generation.secret);
      const admitted = await trackedAdmission.process(
        tdb,
        {
          cameraId: f.cameraId,
          generationId: f.generation.workerGenerationId,
          streamSessionId: f.generation.streamSessionId,
          frameId: base.framePartition.frameId,
        },
        f.generation.secret,
      );
      assert.equal(admitted.kind, 'SEALED');
      const claim = await leases.claim();
      assert.ok(claim);
      const facePrep = new Mf06FacePreparation(
        contexts,
        new SafetyFaceCandidateReader(tdb),
        {
          async resolve(input) {
            if (!matched) {
              return {
                ...input.invocation,
                state: 'UNAVAILABLE',
                provenance: 'TRUSTED_SERVICE',
                reason: 'NO_MATCH',
              };
            }
            return {
              ...input.invocation,
              state: 'CANDIDATE',
              provenance: 'TRUSTED_SERVICE',
              profileReferenceHash: matched.profileReferenceHash,
              profileRevision: matched.profileRevision,
            };
          },
        },
        '',
        MODEL_VERSION,
        async () => trackedBytes,
      );
      const work = new Mf06ZoneEntryAssessmentWorkPort(
        tdb,
        contexts,
        trustedAuthority,
        facePrep,
        new Mf06CandidateMetadataService(new SafetyFaceProfileMetadataReader(), 'TRUSTED_SERVICE'),
        assessmentStore,
      );
      const sig = new AbortController().signal;
      const prepared = await work.prepare(claim, sig);
      const finalized = await tdb.transaction('SERIALIZABLE', (manager) =>
        work.finalize(manager, claim, prepared, sig),
      );
      assert.equal(finalized.state, 'RECORDED');
      if (finalized.state !== 'RECORDED') throw new Error('Expected RECORDED assessment');
      return { eventId: base.eventId, assessment: finalized.assessment };
    };

    // Frame 1: Authorized worker -> ALLOWED/AUTHORIZED, ZERO episodes/alerts/recipients/face jobs
    const segAllowed = randomUUID();
    const r1 = await admitAndAssess('10', segAllowed, allowedWorker);
    assert.equal(r1.assessment.outcome, 'ALLOWED');
    assert.equal(r1.assessment.reasonCode, 'AUTHORIZED');
    assert.equal(r1.assessment.workerId, allowedWorker.workerId);
    assert.deepEqual(
      await tdb.query('SELECT count(*)::int AS n FROM safety_episode WHERE site_id=$1', [f.siteId]),
      [{ n: 0 }],
    );
    assert.deepEqual(
      await tdb.query('SELECT count(*)::int AS n FROM safety_alert WHERE site_id=$1', [f.siteId]),
      [{ n: 0 }],
    );
    assert.deepEqual(
      await tdb.query('SELECT count(*)::int AS n FROM safety_episode_face_job WHERE site_id=$1', [
        f.siteId,
      ]),
      [{ n: 0 }],
    );

    // Unknown identity remains unavailable and creates a notice, never an unauthorized Worker.
    const segUnknown = randomUUID();
    const rUnknown = await admitAndAssess('11', segUnknown, null);
    assert.equal(rUnknown.assessment.outcome, 'UNAVAILABLE');
    assert.equal(rUnknown.assessment.reasonCode, 'IDENTITY_UNAVAILABLE');
    assert.equal(rUnknown.assessment.workerId, null);
    assert.deepEqual(
      await tdb.query('SELECT count(*)::int AS n FROM safety_episode WHERE site_id=$1', [f.siteId]),
      [{ n: 1 }],
    );
    assert.deepEqual(
      await tdb.query(
        'SELECT candidate_subtype,candidate_worker_id FROM safety_alert WHERE site_id=$1',
        [f.siteId],
      ),
      [{ candidate_subtype: 'ZONE_ENTRY_AUTHORIZATION_UNAVAILABLE', candidate_worker_id: null }],
    );
    for (let retry = 0; retry < 2; retry++) {
      const replay = await tdb.transaction('SERIALIZABLE', (manager) =>
        projection.project(manager, f.siteId, rUnknown.assessment.assessmentId),
      );
      assert.equal(replay.state, 'REPLAY');
    }
    assert.deepEqual(
      await tdb.query('SELECT recipient_user_id FROM safety_episode_recipient WHERE site_id=$1', [
        f.siteId,
      ]),
      [{ recipient_user_id: officerId }],
    );

    // Frame 2: Unauthorized worker -> DENIED/UNAUTHORIZED -> creates exactly one grouped episode + ZONE_ENTRY_UNAUTHORIZED alert + SAFETY_OFFICER recipient + SAFETY_MF06 job
    const segDenied = randomUUID();
    const r2 = await admitAndAssess('12', segDenied, deniedWorker);
    assert.equal(r2.assessment.outcome, 'DENIED');
    assert.equal(r2.assessment.reasonCode, 'UNAUTHORIZED');
    assert.equal(r2.assessment.workerId, deniedWorker.workerId);
    // Retry / replay dedup: projecting the exact same DENIED assessment again must be idempotent REPLAY with zero duplicate episodes/alerts/counts.
    for (let attempt = 0; attempt < 2; attempt++) {
      const replay = await tdb.transaction('SERIALIZABLE', (manager) =>
        projection.project(manager, f.siteId, r2.assessment.assessmentId),
      );
      assert.equal(replay.state, 'REPLAY');
    }
    const episodesAfterDenied = await tdb.query<Array<{ id: string; tracking_segment_id: string }>>(
      'SELECT id, tracking_segment_id FROM safety_episode WHERE site_id=$1 AND tracking_segment_id=$2',
      [f.siteId, segDenied],
    );
    assert.equal(episodesAfterDenied.length, 1);
    assert.equal(episodesAfterDenied[0]!.tracking_segment_id, segDenied);
    const alertsAfterDenied = await tdb.query<
      Array<{ alert_type: string; candidate_subtype: string; detection_count: number }>
    >(
      "SELECT alert_type, candidate_subtype, detection_count FROM safety_alert WHERE site_id=$1 AND candidate_subtype='ZONE_ENTRY_UNAUTHORIZED'",
      [f.siteId],
    );
    assert.deepEqual(alertsAfterDenied, [
      {
        alert_type: 'RESTRICTED_ZONE_INTRUSION',
        candidate_subtype: 'ZONE_ENTRY_UNAUTHORIZED',
        detection_count: 1,
      },
    ]);
    assert.deepEqual(
      await tdb.query('SELECT recipient_user_id FROM safety_episode_recipient WHERE site_id=$1', [
        f.siteId,
      ]),
      [{ recipient_user_id: officerId }, { recipient_user_id: officerId }],
    );
    assert.deepEqual(
      await tdb.query('SELECT purpose FROM safety_episode_face_job WHERE site_id=$1', [f.siteId]),
      [{ purpose: 'SAFETY_MF06' }, { purpose: 'SAFETY_MF06' }],
    );

    // Frame 3: Continued same segment for unauthorized worker -> groups into SAME episode/alert (detection_count = 2)
    const r3 = await admitAndAssess('13', segDenied, deniedWorker, r2.eventId);
    assert.equal(r3.assessment.outcome, 'DENIED');
    assert.equal(r3.assessment.reasonCode, 'UNAUTHORIZED');
    assert.deepEqual(
      await tdb.query('SELECT count(*)::int AS n FROM safety_episode WHERE site_id=$1', [f.siteId]),
      [{ n: 2 }],
    );
    assert.deepEqual(
      await tdb.query(
        'SELECT detection_count FROM safety_alert WHERE site_id=$1 AND candidate_subtype=$2',
        [f.siteId, 'ZONE_ENTRY_UNAUTHORIZED'],
      ),
      [{ detection_count: 2 }],
    );
    assert.deepEqual(await tdb.query('SELECT count(*)::int AS n FROM alert_detection_mapping'), [
      { n: 3 },
    ]);
    // Same person, same sealed frame: Zone authorization must never suppress PPE.
    const missing = await admitAndAssess('14', randomUUID(), allowedWorker, undefined, true);
    assert.equal(missing.assessment.outcome, 'ALLOWED');
    assert.equal(missing.assessment.workerId, allowedWorker.workerId);
    // The two denied detections above must remain the only intrusion detections.
    assert.deepEqual(
      await tdb.query(
        'SELECT detection_count FROM safety_alert WHERE site_id=$1 AND candidate_subtype=$2',
        [f.siteId, 'ZONE_ENTRY_UNAUTHORIZED'],
      ),
      [{ detection_count: 2 }],
    );
    const officerLogin = await auth.login(officerId, officerPassword, AuthClientType.WEB);
    const officerRequest: AuthenticatedRequest = {
      headers: { authorization: `Bearer ${officerLogin.accessToken}` },
    };
    const inbox = await new SafetyEpisodeInboxService(tdb, guard, () => true).listFrames(
      officerRequest,
      { siteId: f.siteId, cameraId: f.cameraId },
    );
    const matchingCases = inbox.items
      .flatMap((frame) => frame.cases)
      .filter((entry) => entry.source?.eventId === missing.eventId);
    assert.equal(matchingCases.length, 1);
    const helmetCase = matchingCases[0]!;
    assert.equal(helmetCase.findingCount, 1);
    assert.deepEqual(
      helmetCase.zoneEntries.map(({ status, reasonCode }) => [status, reasonCode]),
      [['ALLOWED', 'AUTHORIZED']],
    );
    assert.deepEqual(
      await tdb.query('SELECT candidate_subtype FROM safety_alert WHERE id=$1 AND site_id=$2', [
        helmetCase.source!.alertId,
        f.siteId,
      ]),
      [{ candidate_subtype: 'PPE_HARD_HAT_MISSING' }],
    );
    assert.equal(
      inbox.items
        .flatMap((frame) => frame.cases)
        .some((c) =>
          c.zoneEntries.some(
            (z) => z.status === 'UNAVAILABLE' && z.reasonCode === 'IDENTITY_UNAVAILABLE',
          ),
        ),
      true,
    );
    assert.equal(
      inbox.items
        .flatMap((frame) => frame.cases)
        .some((c) =>
          c.zoneEntries.some((z) => z.status === 'DENIED' && z.reasonCode === 'UNAUTHORIZED'),
        ),
      true,
    );
  } finally {
    await trackedReleaseCleanup?.();
    if (trackedAuthoritySource?.isInitialized) await trackedAuthoritySource.destroy();
    if (trackedPreAuthoritySource?.isInitialized) await trackedPreAuthoritySource.destroy();
    await trackedOwned.dispose();
  }
});

test('8. all canonical LIVE tracked wire versions (1.5.0-1.8.0) attach sealed admission and enforce exact frameSha256 in Mf06CandidateMetadataService', async () => {
  const wireOwned = createIsolatedTestDatabase();
  const wdb = wireOwned.dataSource;
  let wireMigrationSource: DataSource | undefined;
  try {
    await wireOwned.initialize();
    wireMigrationSource = new DataSource(
      buildMigrationOptions(
        { DATABASE_URL: resolveTestDatabaseUrl() },
        { profile: 'tracked-v18-identification-ppe-mask', schema: wdb.driver.schema },
      ),
    );
    await wireMigrationSource.initialize();
    await wireMigrationSource.runMigrations();

    const frameJpeg = await sharp({
      create: { width: 120, height: 80, channels: 3, background: '#336699' },
    })
      .jpeg({ quality: 95, chromaSubsampling: '4:4:4' })
      .toBuffer();
    const frameSha = sha256(frameJpeg);
    const foreignCropBytes = Buffer.from('foreign-tracked-wire-crop-bytes');
    const routeEpoch = '00000000-0000-4000-8000-000000000001';

    for (const wireVersion of ['1.5.0', '1.6.0', '1.7.0', '1.8.0'] as const) {
      const f = await seedTrackedFrameFixture(wdb, ['HARD_HAT']);
      assert.ok(f.ppeRegionId);
      if (wireVersion === '1.7.0' || wireVersion === '1.8.0') {
        const bundleSha = await wdb.transaction(async (tx) => {
          const baseBundle = await readHistoricalIssuedCameraBundleInTransaction(tx, {
            ...f.context,
            siteId: f.siteId,
            cameraExternalId: f.cameraId,
          });
          assert.ok(baseBundle && baseBundle.schemaVersion === '1.0.0');
          const v2Content = {
            schemaVersion: '2.0.0' as const,
            cameraId: f.cameraId,
            cameraExternalId: f.cameraId,
            configurationVersion: 2,
            viewRevision: 1,
            issuedAt: new Date().toISOString(),
            cameraPpePolicy: { mode: 'DISABLED' as const, reason: 'Synthetic wire fixture' },
            regions: baseBundle.regions.map((region) => ({
              regionId: region.regionId,
              geometryVersion: region.geometryVersion,
              coordinateSpace: region.coordinateSpace,
              polygon: region.polygon,
              zoneId: region.zoneId,
              policyRevision: region.policyRevision,
              ppePolicy: { mode: 'EXPLICIT' as const, requiredPpe: ['HARD_HAT' as const] },
            })),
          };
          const v2Bundle = { ...v2Content, bundleSha256: computeCanonicalPayloadHash(v2Content) };
          await tx.query('SELECT id FROM camera WHERE id=$1 FOR UPDATE', [f.cameraId]);
          await tx.query('UPDATE camera SET configuration_version=2 WHERE id=$1', [f.cameraId]);
          await insertCameraPolicyBundle(tx, f.siteId, v2Bundle);
          if (wireVersion === '1.7.0') return v2Bundle.bundleSha256;
          const cameraPpePolicy = { mode: 'EXPLICIT', requiredPpe: ['HARD_HAT', 'MASK'] };
          const v21Hash = computeCanonicalPayloadHash({
            ...v2Content,
            configurationVersion: 3,
            schemaVersion: '2.1.0',
            cameraPpePolicy,
          });
          await tx.query('UPDATE camera SET configuration_version=3 WHERE id=$1', [f.cameraId]);
          await tx.query(
            `INSERT INTO camera_configuration_bundle(camera_id,configuration_version,site_id,camera_external_id,
              view_revision,issued_at,bundle_sha256,schema_version,camera_ppe_policy)
             SELECT camera_id,3,site_id,camera_external_id,view_revision,issued_at,$3,'2.1.0',$2::jsonb
             FROM camera_configuration_bundle WHERE camera_id=$1 AND configuration_version=2`,
            [f.cameraId, JSON.stringify(cameraPpePolicy), v21Hash],
          );
          await tx.query(
            `INSERT INTO camera_configuration_bundle_region(camera_id,configuration_version,region_id,
              geometry_version,zone_id,policy_revision,ppe_policy)
             SELECT camera_id,3,region_id,geometry_version,zone_id,policy_revision,ppe_policy
             FROM camera_configuration_bundle_region WHERE camera_id=$1 AND configuration_version=2`,
            [f.cameraId],
          );
          return v21Hash;
        });
        const configVersion = wireVersion === '1.7.0' ? 2 : 3;
        const receiptCommandId = randomUUID();
        await recordCameraConfigurationAcknowledgement(wdb, f.cameraId, f.generation.secret, {
          commandId: receiptCommandId,
          workerGenerationId: f.generation.workerGenerationId,
          streamSessionId: f.generation.streamSessionId,
          configurationVersion: configVersion,
          bundleSha256: bundleSha,
          viewRevision: 1,
          outcome: 'LOADED',
        });
        Object.assign(f.context, {
          configurationVersion: configVersion,
          bundleSha256: bundleSha,
          receiptCommandId,
        });
      }

      await wdb.query(
        "UPDATE camera_worker_generation SET observation_route_mode='EPISODE_TRACKED',tracking_route_epoch=$2,tracked_wire_version=$3 WHERE id=$1",
        [f.generation.workerGenerationId, routeEpoch, wireVersion],
      );

      const actorUserId = randomUUID();
      const workerId = randomUUID();
      const profileId = randomUUID();
      const profileReferenceHash = randomUUID().replaceAll('-', '').repeat(2);
      await wdb.query(
        "INSERT INTO app_user(id,username,display_name,password_hash,is_active,must_change_password) VALUES($1,$1::uuid::text,'Wire Actor','not-login',true,false)",
        [actorUserId],
      );
      await wdb.query(
        "INSERT INTO worker(id,site_id,external_id,display_name,is_active) VALUES($1,$2,$1::uuid::text,'Wire Worker',true)",
        [workerId, f.siteId],
      );
      await wdb.query(
        `INSERT INTO face_profile(id,worker_id,user_id,encrypted_template,profile_reference_hash,model_version,status,consent_version,consented_at,created_by_user_id,consent_method)
         VALUES($1,$2,NULL,$3,$4,$5,'ACTIVE','fixture-v1',statement_timestamp(),$6,'SUPERVISED_WORKER_CONFIRMATION')`,
        [
          profileId,
          workerId,
          `tpl_${profileId.replaceAll('-', '')}_`.padEnd(128, 'A'),
          profileReferenceHash,
          MODEL_VERSION,
          actorUserId,
        ],
      );
      const revRows = await wdb.query<Array<{ safety_revision: string }>>(
        'SELECT safety_revision FROM face_profile WHERE id=$1',
        [profileId],
      );
      const profileRevision = revRows[0]!.safety_revision;
      await wdb.query(
        `INSERT INTO safety_face_consent(id,profile_id,profile_revision,purpose,consent_version,consent_method,consented_at,source_record_id,source_record_hash,recorded_by_user_id)
         VALUES($1,$2,$3,'SAFETY_MF06','safety-face-ppe-zone-v2','SUPERVISED_WORKER_CONFIRMATION',statement_timestamp(),$4,$5,$6)`,
        [randomUUID(), profileId, profileRevision, randomUUID(), 'd'.repeat(64), actorUserId],
      );

      const authenticator = new TrackedPartAuthenticator(new CameraEventAdmissionService(), {
        wireVersion,
        profileSha256: 'a'.repeat(64),
        allowedCameraIds: [f.cameraId],
        clockToleranceMs: 5000,
        routeEpoch,
      });
      const trackedStore = new TrackedFramePrototypeStore(authenticator, {
        pendingTtlMs: 30000,
        maxPendingFrames: 16,
        maxPendingParts: 32,
        maxPendingPayloadBytes: 100000,
      });
      const trackedAdmission = new TrackedFrameAdmission(
        authenticator,
        {
          firstFramePolicy: 'FIRST_COMMITTED_CAPTURE',
          maxCaptureGapMs: 10000,
          maxSourceSequenceGap: '10',
          maxSegmentRows: 32,
        },
        {
          async project(manager, frame) {
            await new Mf06EnqueueService(wdb).enqueueSealedFrame(manager, frame);
          },
        },
      );

      const [clock] = await wdb.query<Array<{ ts: string }>>(
        `SELECT to_char(date_trunc('milliseconds', clock_timestamp()) AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS ts`,
      );
      const base = f.event(0, 1, '1');
      const payload = {
        ...base,
        schemaVersion: wireVersion,
        capturedAt: clock!.ts,
        observations: [
          {
            type: 'PERSON',
            trackId: 1,
            boundingBox: {
              x1: 0.1,
              y1: 0.1,
              x2: 0.8,
              y2: 0.9,
              coordinateSpace: 'NORMALIZED_0_1',
            },
          },
          {
            type: 'ZONE_ENTRY',
            trackId: 1,
            regionId: f.ppeRegionId,
            geometryVersion: 1,
            ...(wireVersion !== '1.5.0' ? { entryOrigin: 'INSIDE_ENTRY_UNOBSERVED' as const } : {}),
          },
          ...(wireVersion === '1.8.0'
            ? [{ type: 'PPE', trackId: 1, ppeItem: 'MASK', scope: 'CAMERA', status: 'PRESENT' }]
            : []),
        ],
        evidence: [
          {
            kind: 'FRAME',
            uri: `local://evidence/${f.generation.streamSessionId}/1/${base.eventId}.jpg`,
            sha256: frameSha,
          },
        ],
        continuity: {
          ...base.continuity,
          subjects: [
            {
              personObservationIndex: 0,
              segmentId: randomUUID(),
              link: { kind: 'START', reason: 'INITIAL' },
            },
          ],
        },
      };

      await trackedStore.store(wdb, payload, f.context, f.generation.secret);
      const admitted = await trackedAdmission.process(
        wdb,
        {
          cameraId: f.cameraId,
          generationId: f.generation.workerGenerationId,
          streamSessionId: f.generation.streamSessionId,
          frameId: base.framePartition.frameId,
        },
        f.generation.secret,
      );
      assert.equal(admitted.kind, 'SEALED', `wire ${wireVersion} must seal`);

      const claim = await new Mf06JobLeaseService(wdb, {
        leaseSeconds: 60,
        maxAttempts: 3,
        retryDelaySeconds: 1,
      }).claim();
      assert.ok(claim, `wire ${wireVersion} must enqueue and claim`);

      const sig = new AbortController().signal;
      const context = await new Mf06ClaimContextReader(wdb).readForClaim(claim, sig);
      assert.equal(context.status, 'MATCHED', `wire ${wireVersion} claim context must match`);
      if (context.status !== 'MATCHED') return;
      assert.ok(context.frameReference, `wire ${wireVersion} must resolve frameReference`);
      assert.equal(context.frameReference.sha256, frameSha);

      const media = await prepareMf06FaceMedia(
        context,
        '',
        randomUUID(),
        MODEL_VERSION,
        sig,
        async () => frameJpeg,
      );
      assert.equal(media.state, 'BOUND_UNATTESTED', `wire ${wireVersion} media must bind`);
      if (media.state !== 'BOUND_UNATTESTED') return;

      const realReader = new SafetyFaceProfileMetadataReader();
      let matchedLookups = 0;
      const matchedService = new Mf06CandidateMetadataService(
        {
          async findCurrentForSafety(manager, s, ref, lock) {
            matchedLookups++;
            return realReader.findCurrentForSafety(manager, s, ref, lock);
          },
        },
        'TRUSTED_SERVICE',
      );
      const matchedMeta = await wdb.transaction('SERIALIZABLE', (manager) =>
        matchedService.revalidate(
          manager,
          f.siteId,
          claim.requestId,
          { state: media.state, invocation: media.invocation },
          media.crop,
          {
            ...media.invocation,
            state: 'CANDIDATE',
            provenance: 'TRUSTED_SERVICE',
            profileReferenceHash,
            profileRevision,
          },
        ),
      );
      assert.equal(
        matchedMeta.state,
        'ELIGIBLE_PROFILE_METADATA',
        `wire ${wireVersion} must revalidate matching sealed frame`,
      );
      if (matchedMeta.state !== 'ELIGIBLE_PROFILE_METADATA') return;
      assert.equal(matchedMeta.workerId, workerId);
      assert.equal(matchedLookups, 1);

      // Rebound foreign crop with mismatched frameSha256 must fail closed BEFORE profile lookup
      const foreignCrop = {
        ...media.crop,
        bytes: foreignCropBytes,
        cropSha256: sha256(foreignCropBytes),
        frameSha256: 'e'.repeat(64),
      };
      const foreignBound = bindMf06FaceInvocation(
        context,
        foreignCrop,
        randomUUID(),
        MODEL_VERSION,
      );
      assert.equal(foreignBound.state, 'BOUND_UNATTESTED');
      if (foreignBound.state !== 'BOUND_UNATTESTED') return;
      let foreignLookups = 0;
      const foreignService = new Mf06CandidateMetadataService(
        {
          async findCurrentForSafety(manager, s, ref, lock) {
            foreignLookups++;
            return realReader.findCurrentForSafety(manager, s, ref, lock);
          },
        },
        'TRUSTED_SERVICE',
      );
      const foreignMeta = await wdb.transaction('SERIALIZABLE', (manager) =>
        foreignService.revalidate(manager, f.siteId, claim.requestId, foreignBound, foreignCrop, {
          ...foreignBound.invocation,
          state: 'CANDIDATE',
          provenance: 'TRUSTED_SERVICE',
          profileReferenceHash,
          profileRevision,
        }),
      );
      assert.deepEqual(
        foreignMeta,
        { state: 'UNAVAILABLE', reason: 'INVALID_BINDING' },
        `wire ${wireVersion} must reject foreign frameSha256`,
      );
      assert.equal(
        foreignLookups,
        0,
        `wire ${wireVersion} must not call profile reader on foreign frame`,
      );
    }
  } finally {
    if (wireMigrationSource?.isInitialized) await wireMigrationSource.destroy();
    await wireOwned.dispose();
  }
});

test('9. legacy v1 consent is excluded from MF06 Zone authorization at all 3 gates, superseding v2 with v1 cannot resurrect v2, and v1 suggestions/MF05 remain preserved', async () => {
  const signal = new AbortController().signal;
  const candidateReader = new SafetyFaceCandidateReader(db);
  const profileReader = new SafetyFaceProfileMetadataReader();

  // Gate 1: MF06 Zone authorization candidate selection strictly excludes v1-only worker
  const authCandidates = await candidateReader.readForSafety(
    siteId,
    MODEL_VERSION,
    signal,
    'SAFETY_MF06',
    'safety-face-ppe-zone-v2',
  );
  assert.equal(authCandidates.status, 'AVAILABLE');
  if (authCandidates.status !== 'AVAILABLE') return;
  assert.equal(
    authCandidates.candidates.some(
      (c) => c.profileReferenceHash === v1OnlyConsentWorker.profileReferenceHash,
    ),
    false,
    'v1-only worker must NOT be in MF06 Zone authorization candidates',
  );
  assert.equal(
    authCandidates.candidates.some(
      (c) => c.profileReferenceHash === supersededV2ToV1Worker.profileReferenceHash,
    ),
    true,
    'v2 worker must initially be in MF06 Zone authorization candidates',
  );

  // Preserved suggestion & MF05 paths (no requiredConsentVersion) MUST still include v1 worker
  for (const purpose of ['SAFETY_MF06', 'SAFETY_MF05'] as const) {
    const suggestionCandidates = await candidateReader.readForSafety(
      siteId,
      MODEL_VERSION,
      signal,
      purpose,
    );
    assert.equal(suggestionCandidates.status, 'AVAILABLE');
    if (suggestionCandidates.status !== 'AVAILABLE') return;
    assert.equal(
      suggestionCandidates.candidates.some(
        (c) => c.profileReferenceHash === v1OnlyConsentWorker.profileReferenceHash,
      ),
      true,
      `v1 worker must remain eligible for ${purpose} name suggestions`,
    );
  }
  const v1SuggestionLookup = await db.transaction('SERIALIZABLE', (manager) =>
    profileReader.findCurrentForSafety(
      manager,
      siteId,
      {
        profileReferenceHash: v1OnlyConsentWorker.profileReferenceHash,
        profileRevision: v1OnlyConsentWorker.profileRevision,
        modelVersion: MODEL_VERSION,
      },
      true,
      'SAFETY_MF06',
    ),
  );
  assert.equal(v1SuggestionLookup.state, 'ELIGIBLE_METADATA');

  // Gates 2 & 3: even if a synthetic/replayed resolver references v1OnlyConsentWorker directly,
  // provisional lookup AND final SERIALIZABLE candidateMetadata MUST fail closed with null-worker archive
  {
    const { claim } = await enqueueZoneEntryClaim(regionAuthId);
    const work = new Mf06ZoneEntryAssessmentWorkPort(
      db,
      new Mf06ClaimContextReader(db),
      new MainQualifiedAuthorityReader(db, release, config),
      makeSyntheticFacePrep(v1OnlyConsentWorker, 'SYNTHETIC_TEST'),
      new Mf06CandidateMetadataService(profileReader, 'SYNTHETIC_TEST'),
      new Mf06AssessmentStore(db),
    );
    const prepared = await work.prepare(claim, signal);
    const result = await db.transaction('SERIALIZABLE', (manager) =>
      work.finalize(manager, claim, prepared, signal),
    );
    assert.equal(result.state, 'RECORDED');
    if (result.state !== 'RECORDED') return;
    assert.equal(result.assessment.outcome, 'UNAVAILABLE');
    assert.equal(result.assessment.reasonCode, 'PROFILE_REVOKED');
    assert.equal(result.assessment.workerId, null);
    assert.equal(result.assessment.authorityArtifact?.payload.context.workerId, null);
  }

  // Latest-consent non-resurrection: superseding v2 with a newer v1 consent row on the SAME profile revision
  // must immediately disqualify the worker from MF06 Zone authorization (cannot fall back to earlier v2)
  {
    const { claim: beforeClaim } = await enqueueZoneEntryClaim(regionAuthId);
    const workBefore = new Mf06ZoneEntryAssessmentWorkPort(
      db,
      new Mf06ClaimContextReader(db),
      new MainQualifiedAuthorityReader(db, release, config),
      makeSyntheticFacePrep(supersededV2ToV1Worker, 'SYNTHETIC_TEST'),
      new Mf06CandidateMetadataService(profileReader, 'SYNTHETIC_TEST'),
      new Mf06AssessmentStore(db),
    );
    const preparedBefore = await workBefore.prepare(beforeClaim, signal);
    const resBefore = await db.transaction('SERIALIZABLE', (manager) =>
      workBefore.finalize(manager, beforeClaim, preparedBefore, signal),
    );
    assert.equal(resBefore.state, 'RECORDED');
    if (resBefore.state !== 'RECORDED') return;
    assert.equal(resBefore.assessment.outcome, 'ALLOWED');
    assert.equal(resBefore.assessment.workerId, supersededV2ToV1Worker.workerId);

    // Append a newer v1 consent row on the same profile_revision after prepare() (also tests TOCTOU!)
    const { claim: toctouClaim } = await enqueueZoneEntryClaim(regionAuthId);
    const workAfter = new Mf06ZoneEntryAssessmentWorkPort(
      db,
      new Mf06ClaimContextReader(db),
      new MainQualifiedAuthorityReader(db, release, config),
      makeSyntheticFacePrep(supersededV2ToV1Worker, 'SYNTHETIC_TEST'),
      new Mf06CandidateMetadataService(profileReader, 'SYNTHETIC_TEST'),
      new Mf06AssessmentStore(db),
    );
    const preparedToctou = await workAfter.prepare(toctouClaim, signal);
    await new Promise((resolve) => setTimeout(resolve, 15));
    await db.query(
      `INSERT INTO safety_face_consent(id,profile_id,profile_revision,purpose,consent_version,consent_method,consented_at,source_record_id,source_record_hash,recorded_by_user_id)
       VALUES($1,$2,$3,'SAFETY_MF06','safety-face-ppe-zone-v1','SUPERVISED_WORKER_CONFIRMATION',statement_timestamp(),$4,$5,$6)`,
      [
        randomUUID(),
        supersededV2ToV1Worker.profileId,
        supersededV2ToV1Worker.profileRevision,
        randomUUID(),
        'e'.repeat(64),
        actorId,
      ],
    );
    const resAfter = await db.transaction('SERIALIZABLE', (manager) =>
      workAfter.finalize(manager, toctouClaim, preparedToctou, signal),
    );
    assert.equal(resAfter.state, 'RECORDED');
    if (resAfter.state !== 'RECORDED') return;
    assert.equal(resAfter.assessment.outcome, 'UNAVAILABLE');
    assert.equal(resAfter.assessment.reasonCode, 'PROFILE_REVOKED');
    assert.equal(resAfter.assessment.workerId, null);
    assert.equal(resAfter.assessment.authorityArtifact?.payload.context.workerId, null);

    // Candidate reader must also now exclude supersededV2ToV1Worker for MF06 auth
    const authAfter = await candidateReader.readForSafety(
      siteId,
      MODEL_VERSION,
      signal,
      'SAFETY_MF06',
      'safety-face-ppe-zone-v2',
    );
    assert.equal(authAfter.status, 'AVAILABLE');
    if (authAfter.status !== 'AVAILABLE') return;
    assert.equal(
      authAfter.candidates.some(
        (c) => c.profileReferenceHash === supersededV2ToV1Worker.profileReferenceHash,
      ),
      false,
      'newer v1 consent must prevent resurrecting earlier v2 consent',
    );
  }
});
