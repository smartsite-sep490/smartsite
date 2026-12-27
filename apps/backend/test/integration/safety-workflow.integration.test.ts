import { RetireLegacySafetyTasks1796256000001 } from '../../src/database/migrations/1796256000001-RetireLegacySafetyTasks.js';
import { SafetyChecklists1792195200000 } from '../../src/database/migrations/1792195200000-SafetyChecklists.js';
import { SafetyIncidentChecklist1796256000000 } from '../../src/database/migrations/1796256000000-SafetyIncidentChecklist.js';
import { SchedulingNotificationService } from '../../src/modules/workforce/notifications/scheduling-notification.service.js';
import { observationIdentityFixture } from '../support/observation-identity-fixture.js';
import { buildGroupingKey } from '../../src/modules/safety/alerts/alert-candidate-evaluator.js';
import { IncidentContractorResponsibility1791504000000 } from '../../src/database/migrations/1791504000000-IncidentContractorResponsibility.js';
import { SafetyHandoverNotifications1791590400000 } from '../../src/database/migrations/1791590400000-SafetyHandoverNotifications.js';
import { Mf08SafetyWorkflow1791000000000 } from '../../src/database/migrations/1791000000000-Mf08SafetyWorkflow.js';
import { mkdtemp, rm, readdir, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Test } from '@nestjs/testing';
import { SwaggerModule, DocumentBuilder } from '@nestjs/swagger';
import { getDataSourceToken } from '@nestjs/typeorm';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { PARAMS_PROVIDER_TOKEN } from 'nestjs-pino';
import { AppModule } from '../../src/app.module.js';
import { configureApplication } from '../../src/configure-app.js';
import { validateEnvironment } from '../../src/config/environment.js';
import { createLoggerParams } from '../../src/observability/logger.js';
import { hashPassword } from '../../src/modules/auth/password.js';
import { DurableGroupingService } from '../../src/modules/safety/alerts/durable-grouping.service.js';
import { AuthSessionEntity } from '../../src/database/entities/index.js';
import { DataSource, In } from 'typeorm';

import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, test } from 'node:test';
import { StorageService } from '../../src/integrations/storage/storage.service.js';
import { ConfigService } from '@nestjs/config';
import {
  AiObservationEventEntity,
  UserNotificationEntity,
  CameraEntity,
  UserEntity,
  UserRole,
  UserRoleAssignmentEntity,
  SiteEntity,
  SafetyAlertEntity,
  SafetyAlertReviewEntity,
  AlertStatus,
  AlertType,
  SafetyWorkflowAuditEntity,
  CorrectiveActionSubmissionEntity,
  CorrectiveActionEntity,
  IncidentEntity,
  ContractorEntity,
  ContractorRepresentativeGrantEntity,
  ContractorRepresentativeAssignmentEntity,
  ContractorSiteParticipationEntity,
  WorkerEntity,
} from '../../src/database/entities/index.js';
import { SafetyWorkflowService } from '../../src/modules/safety/safety-workflow.service.js';
import { SafetyUploadService } from '../../src/modules/safety/safety-upload.service.js';
import { WorkforceConfigurationService } from '../../src/modules/workforce/directory/workforce-configuration.service.js';
import { UsersService } from '../../src/modules/users/users.service.js';
import { SiteConfigurationService } from '../../src/modules/sites/site-configuration.service.js';
import { ZoneConfigurationService } from '../../src/modules/zones/zone-configuration.service.js';
import { PublicHttpException } from '../../src/common/http/public-http-exception.js';
import dataSource from '../support/test-data-source.js';
const fixtureSites: string[] = [],
  fixtureUsers: string[] = [],
  fixtureContractors: string[] = [];
const passwordHash = hashPassword('Mf08Test123!');
after(async () => {
  if (!dataSource.isInitialized) await dataSource.initialize();
  // Dedicated ephemeral test DB only: TRUNCATE bypasses append-only history for fixture cleanup.
  await dataSource.query(
    'TRUNCATE safety_workflow_audit, corrective_action_submission, corrective_action, safety_evidence, incident CASCADE',
  );
  await dataSource.getRepository(SafetyAlertReviewEntity).delete({ siteId: In(fixtureSites) });
  await dataSource.getRepository(SafetyAlertEntity).delete({ siteId: In(fixtureSites) });
  await dataSource.getRepository(AuthSessionEntity).delete({ userId: In(fixtureUsers) });
  await dataSource.getRepository(UserRoleAssignmentEntity).delete({ userId: In(fixtureUsers) });
  await dataSource
    .getRepository(UserNotificationEntity)
    .delete({ recipientUserId: In(fixtureUsers) });
  await dataSource
    .getRepository(ContractorRepresentativeAssignmentEntity)
    .delete({ userId: In(fixtureUsers) });
  await dataSource.getRepository(UserEntity).delete(fixtureUsers);
  await dataSource.getRepository(WorkerEntity).delete({ siteId: In(fixtureSites) });
  await dataSource
    .getRepository(ContractorSiteParticipationEntity)
    .delete({ siteId: In(fixtureSites) });
  await dataSource.getRepository(ContractorEntity).delete(fixtureContractors);
  await dataSource.getRepository(SiteEntity).delete(fixtureSites);
  await dataSource.destroy();
});
const failure = (code: string) => (error: unknown) =>
  error instanceof PublicHttpException && error.publicPayload.code === code;

async function fixture() {
  if (!dataSource.isInitialized) await dataSource.initialize();
  const site = randomUUID(),
    other = randomUUID();
  fixtureSites.push(site, other);
  await dataSource.getRepository(SiteEntity).save([
    { id: site, code: site, name: 'Synthetic A' },
    { id: other, code: other, name: 'Synthetic B' },
  ]);
  const users = new UsersService(dataSource, new SiteConfigurationService(dataSource));
  const ids: Record<string, string> = {};
  for (const [name, roles, scope] of [
    ['safety', [UserRole.SAFETY_OFFICER], site],
    ['security', [UserRole.CONTRACTOR_REPRESENTATIVE], site],
    ['legacy', [UserRole.SECURITY_OFFICER], site],
    ['manager', [UserRole.SITE_MANAGER], site],
    ['outsider', [UserRole.CONTRACTOR_REPRESENTATIVE], other],
    ['multi', [UserRole.SAFETY_OFFICER, UserRole.CONTRACTOR_REPRESENTATIVE], site],
    ['admin', [UserRole.ADMIN], null],
    ['none', [], site],
  ] as const) {
    const id = randomUUID();
    ids[name] = id;
    fixtureUsers.push(id);
    await dataSource.getRepository(UserEntity).save({
      id,
      username: id,
      displayName: name,
      passwordHash: await passwordHash,
      isActive: true,
      mustChangePassword: false,
    });
    for (const role of roles)
      await dataSource
        .getRepository(UserRoleAssignmentEntity)
        .save({ id: randomUUID(), userId: id, role, siteId: scope });
  }
  const contractor = randomUUID(),
    otherContractor = randomUUID();
  fixtureContractors.push(contractor, otherContractor);
  await dataSource.getRepository(ContractorEntity).save([
    { id: contractor, code: contractor, name: 'Synthetic contractor A', isActive: true },
    { id: otherContractor, code: otherContractor, name: 'Synthetic contractor B', isActive: true },
  ]);
  await dataSource.getRepository(ContractorSiteParticipationEntity).save([
    {
      id: randomUUID(),
      contractorId: contractor,
      siteId: site,
      validFrom: new Date('2026-01-01'),
      validUntil: null,
      isActive: true,
    },
    {
      id: randomUUID(),
      contractorId: otherContractor,
      siteId: other,
      validFrom: new Date('2026-01-01'),
      validUntil: null,
      isActive: true,
    },
  ]);
  await dataSource.getRepository(ContractorRepresentativeGrantEntity).save(
    ['security', 'multi'].map((name) => ({
      id: randomUUID(),
      contractorId: contractor,
      userId: ids[name]!,
    })),
  );
  await dataSource
    .getRepository(ContractorRepresentativeGrantEntity)
    .save({ id: randomUUID(), contractorId: otherContractor, userId: ids.outsider! });
  await dataSource.getRepository(ContractorRepresentativeAssignmentEntity).save([
    ...['security', 'multi'].map((name) => ({
      id: randomUUID(),
      siteId: site,
      contractorId: contractor,
      userId: ids[name]!,
    })),
    { id: randomUUID(), siteId: other, contractorId: otherContractor, userId: ids.outsider! },
  ]);
  const zones = new ZoneConfigurationService(dataSource, new SiteConfigurationService(dataSource));
  const upload = new SafetyUploadService(new StorageService(new ConfigService({})));
  const service = new SafetyWorkflowService(
    dataSource,
    users,
    zones,
    upload,
    new WorkforceConfigurationService(dataSource),
  );
  const alert = await dataSource.getRepository(SafetyAlertEntity).save({
    id: randomUUID(),
    siteId: site,
    zoneId: null,
    alertType: AlertType.PPE_VIOLATION,
    candidateSubtype: 'PPE_HARD_HAT_MISSING',
    groupingKey: randomUUID(),
    status: AlertStatus.CONFIRMED,
    firstDetectedAt: new Date(),
    lastDetectedAt: new Date(),
    candidateWorkerId: 'unverified-tracker',
    detectionCount: 1,
  });
  const create = {
    commandId: randomUUID(),
    contractorId: contractor,
    workerIds: [],
    responsibilityReason: 'Safety confirmed contractor from the incident evidence',
    title: 'Synthetic incident',
    description: 'Observed hazard',
    severity: 'HIGH' as const,
    occurredAt: new Date().toISOString(),
    alertIds: [],
  };
  return { site, other, ids, service, alert, create, contractor, otherContractor };
}
test('handover confirms pending sources only on commit and replays without duplicate reviews', async () => {
  const f = await fixture();
  const alerts = dataSource.getRepository(SafetyAlertEntity);
  const reviews = dataSource.getRepository(SafetyAlertReviewEntity);
  const alertId = f.alert.id;
  await alerts.update(alertId, { status: AlertStatus.PENDING_REVIEW });
  const input = {
    ...f.create,
    alertIds: [alertId],
    pendingReviews: [{ alertId, expectedRevision: f.alert.revision }],
    initialAction: { assignedTo: f.ids.security!, description: 'Secure area' },
  };
  const create = (command: typeof input) =>
    f.service.createIncident(f.site, f.ids.safety!, command);
  await assert.rejects(
    create({ ...input, pendingReviews: [{ alertId, expectedRevision: f.alert.revision + 1 }] }),
  );
  await assert.rejects(
    create({ ...input, initialAction: { ...input.initialAction, assignedTo: f.ids.outsider! } }),
  );
  assert.equal((await alerts.findOneByOrFail({ id: alertId })).status, AlertStatus.PENDING_REVIEW);
  assert.equal(await reviews.countBy({ alertId }), 0);
  const { resource } = await create(input);
  assert.equal((await alerts.findOneByOrFail({ id: alertId })).incidentId, resource.id);
  assert.equal((await create(input)).replayed, true);
  assert.equal(await reviews.countBy({ alertId }), 1);
});
test('creation snapshots earliest last detection, ignores supplied occurrence/zone and rejects future sources', async () => {
  const f = await fixture();
  const early = new Date(Date.now() - 3600000);
  early.setUTCMilliseconds(321);
  const later = new Date(early.getTime() + 12345);
  await dataSource
    .getRepository(SafetyAlertEntity)
    .update(f.alert.id, { firstDetectedAt: early, lastDetectedAt: later });
  const second = await dataSource.getRepository(SafetyAlertEntity).save({
    ...f.alert,
    id: randomUUID(),
    groupingKey: randomUUID(),
    firstDetectedAt: early,
    lastDetectedAt: early,
  });
  const input = {
    ...f.create,
    occurredAt: undefined,
    alertIds: [f.alert.id, second.id],
    initialAction: { assignedTo: f.ids.security!, description: 'Secure area' },
  };
  const created = await f.service.createIncident(f.site, f.ids.safety!, input);
  assert.equal(created.resource.occurredAt, early.toISOString());
  await dataSource
    .getRepository(SafetyAlertEntity)
    .update(f.alert.id, { lastDetectedAt: new Date() });
  assert.equal(
    (await f.service.getIncident(f.site, created.resource.id, f.ids.safety!)).occurredAt,
    early.toISOString(),
  );
  assert.equal((await f.service.createIncident(f.site, f.ids.safety!, input)).replayed, true);
  const invalidAlert = await dataSource.getRepository(SafetyAlertEntity).save({
    ...f.alert,
    id: randomUUID(),
    groupingKey: randomUUID(),
    lastDetectedAt: new Date(Date.now() + 3600000),
  });
  await assert.rejects(
    f.service.createIncident(f.site, f.ids.safety!, {
      ...input,
      commandId: randomUUID(),
      alertIds: [invalidAlert.id],
    }),
    /Thời điểm xảy ra không được ở tương lai/,
  );
  await assert.rejects(
    f.service.createIncident(f.site, f.ids.safety!, {
      ...f.create,
      commandId: randomUUID(),
      occurredAt: new Date(Date.now() + 60000).toISOString(),
    }),
    /Thời điểm xảy ra không được ở tương lai/,
  );
});

test('initial JPEG remains separate, scoped, replayable and cleaned up on failed creation', async () => {
  const f = await fixture();
  const root = await mkdtemp(join(tmpdir(), 'initial-incident-'));
  const upload = new SafetyUploadService(
    new StorageService(
      new ConfigService(validateEnvironment({ NODE_ENV: 'test', STORAGE_LOCAL_ROOT: root })),
    ),
  );
  const service = new SafetyWorkflowService(
    dataSource,
    new UsersService(dataSource, new SiteConfigurationService(dataSource)),
    new ZoneConfigurationService(dataSource, new SiteConfigurationService(dataSource)),
    upload,
    new WorkforceConfigurationService(dataSource),
  );
  const buffer = Buffer.from([255, 216, 255, 224, 0, 2, 255, 217]);
  const file = { buffer, size: buffer.length, mimetype: 'image/jpeg' };
  try {
    const created = await service.createIncident(f.site, f.ids.safety!, f.create, file);
    assert.equal(created.resource.actions.length, 0);
    const evidenceId = created.resource.initialEvidence!.id;
    assert.deepEqual(
      await service.evidence(f.site, created.resource.id, f.ids.safety!, evidenceId),
      buffer,
    );
    await assert.rejects(service.evidence(f.other, created.resource.id, f.ids.safety!, evidenceId));
    await assert.rejects(
      service.evidence(f.site, created.resource.id, f.ids.security!, evidenceId),
      failure('FORBIDDEN'),
    );
    assert.equal(
      (await service.createIncident(f.site, f.ids.safety!, f.create, file)).replayed,
      true,
    );
    const retryInput = { ...f.create, commandId: randomUUID() };
    const retries = await Promise.all([
      service.createIncident(f.site, f.ids.safety!, retryInput, file),
      service.createIncident(f.site, f.ids.safety!, retryInput, file),
    ]);
    assert.deepEqual(retries.map((r) => r.replayed).sort(), [false, true]);
    assert.equal(
      retries[0]!.resource.initialEvidence!.id,
      retries[1]!.resource.initialEvidence!.id,
    );
    const stored = await readdir(root, { recursive: true });
    await assert.rejects(
      service.createIncident(
        f.site,
        f.ids.safety!,
        {
          ...f.create,
          commandId: randomUUID(),
          occurredAt: new Date(Date.now() + 60000).toISOString(),
        },
        file,
      ),
    );
    assert.deepEqual(await readdir(root, { recursive: true }), stored);
    await assert.rejects(
      service.createIncident(
        f.site,
        f.ids.safety!,
        { ...f.create, commandId: randomUUID() },
        { ...file, mimetype: 'image/png' },
      ),
      failure('UNSUPPORTED_MEDIA_TYPE'),
    );
    await assert.rejects(
      service.createIncident(
        f.site,
        f.ids.safety!,
        { ...f.create, commandId: randomUUID() },
        { buffer: Buffer.alloc(1048577), size: 1048577, mimetype: 'image/jpeg' },
      ),
      failure('PAYLOAD_TOO_LARGE'),
    );
    const changed = Buffer.from(buffer);
    changed[4] = 1;
    await assert.rejects(
      service.createIncident(f.site, f.ids.safety!, f.create, { ...file, buffer: changed }),
      failure('CONFLICT'),
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
test('MF08 incident end-to-end: scoping, immutable history, replay, rejection, closure and reopening', async () => {
  const f = await fixture(),
    { site, ids, service } = f;
  const create = {
    ...f.create,
    alertIds: [f.alert.id],
    initialAction: { assignedTo: ids.security!, description: 'Install barrier' },
  };
  const created = await service.createIncident(site, ids.safety!, create);
  const id = created.resource.id;
  assert.equal(created.resource.alerts[0]?.candidateWorkerId, 'unverified-tracker');
  assert.equal((await service.createIncident(site, ids.safety!, create)).replayed, true);
  await assert.rejects(
    service.createIncident(site, ids.safety!, { ...create, title: 'Different' }),
    failure('CONFLICT'),
  );
  await assert.rejects(
    service.createIncident(site, ids.safety!, { ...create, commandId: randomUUID() }),
    failure('CONFLICT'),
  );
  await assert.rejects(
    service.createIncident(site, ids.admin!, { ...create, commandId: randomUUID(), alertIds: [] }),
    failure('FORBIDDEN'),
  );
  await assert.rejects(service.getIncident(site, id, ids.outsider!), failure('FORBIDDEN'));
  await assert.rejects(service.getIncident(site, id, ids.none!), failure('FORBIDDEN'));
  await assert.rejects(
    service.incidentCommand(site, id, ids.safety!, 'close', {
      commandId: randomUUID(),
      expectedVersion: 1,
      reason: 'Done',
    }),
    failure('CONFLICT'),
  );
  let detail = created.resource;
  const action = detail.actions[0]!;
  await assert.rejects(
    service.incidentCommand(site, id, ids.safety!, 'assign', {
      commandId: randomUUID(),
      expectedVersion: detail.version,
      assignedTo: ids.outsider!,
      description: 'No',
    }),
    failure('FORBIDDEN'),
  );
  await assert.rejects(
    service.incidentCommand(
      site,
      id,
      ids.multi!,
      'start',
      { commandId: randomUUID(), expectedVersion: 1 },
      action.id,
    ),
    failure('FORBIDDEN'),
  );
  detail = (
    await service.incidentCommand(
      site,
      id,
      ids.security!,
      'start',
      { commandId: randomUUID(), expectedVersion: 1 },
      action.id,
    )
  ).resource;
  assert.equal(detail.actions[0]?.status, 'IN_PROGRESS');
  detail = (
    await service.incidentCommand(
      site,
      id,
      ids.security!,
      'submit',
      { commandId: randomUUID(), expectedVersion: 2, resultDescription: 'Barrier installed' },
      action.id,
    )
  ).resource;
  assert.equal(detail.actions[0]?.status, 'SUBMITTED');
  await assert.rejects(
    service.incidentCommand(
      site,
      id,
      ids.security!,
      'submit',
      { commandId: randomUUID(), expectedVersion: 3, resultDescription: 'Duplicate' },
      action.id,
    ),
    failure('CONFLICT'),
  );
  const submission = detail.actions[0]!.submissions[0]!;
  await assert.rejects(
    dataSource.getRepository(CorrectiveActionSubmissionEntity).save({
      id: randomUUID(),
      correctiveActionId: action.id,
      submittedBy: ids.security,
      resultDescription: 'Duplicate pending',
      evidenceId: null,
      submittedAt: new Date(),
      status: 'PENDING',
      reviewedBy: null,
      reviewedAt: null,
      reviewNote: null,
    }),
  );
  await assert.rejects(
    dataSource.getRepository(CorrectiveActionSubmissionEntity).update(submission.id, {
      status: 'APPROVED',
      reviewedBy: ids.safety,
      reviewedAt: new Date(),
      reviewNote: null,
    }),
  );
  detail = (
    await service.incidentCommand(
      site,
      id,
      ids.safety!,
      'review',
      {
        commandId: randomUUID(),
        expectedVersion: 3,
        submissionId: submission.id,
        decision: 'REJECTED',
        reason: 'Incomplete',
      },
      action.id,
    )
  ).resource;
  assert.equal(detail.actions[0]?.status, 'IN_PROGRESS');
  detail = (
    await service.incidentCommand(
      site,
      id,
      ids.security!,
      'submit',
      { commandId: randomUUID(), expectedVersion: 4, resultDescription: 'Barrier repaired' },
      action.id,
    )
  ).resource;
  assert.equal(detail.actions[0]?.submissions.length, 2);
  const latest = detail.actions[0]!.submissions.find((s) => s.status === 'PENDING')!;
  detail = (
    await service.incidentCommand(
      site,
      id,
      ids.safety!,
      'review',
      {
        commandId: randomUUID(),
        expectedVersion: 5,
        submissionId: latest.id,
        decision: 'APPROVED',
        reason: 'Checked',
      },
      action.id,
    )
  ).resource;
  const closed = detail;
  assert.equal(closed.alerts[0]?.status, AlertStatus.CLOSED);
  const closedAlert = await dataSource
    .getRepository(SafetyAlertEntity)
    .findOneByOrFail({ id: f.alert.id });
  assert.equal(closedAlert.revision, f.alert.revision + 1);
  const closureHistory = await dataSource
    .getRepository(SafetyAlertReviewEntity)
    .findBy({ alertId: f.alert.id });
  assert.equal(closureHistory.length, 1);
  assert.equal(closureHistory[0]!.fromStatus, AlertStatus.CONFIRMED);
  assert.equal(closureHistory[0]!.toStatus, AlertStatus.CLOSED);
  assert.equal(closureHistory[0]!.alertRevision, closedAlert.revision);
  assert.equal(closureHistory[0]!.actorUserId, ids.safety!);
  assert.equal(closed.status, 'CLOSED');
  assert.equal(closed.actions[0]?.status, 'CLOSED');
  const groupingCameraId = randomUUID();
  await dataSource.getRepository(CameraEntity).save({
    type: 'ZONE' as const,
    gateId: null,
    id: groupingCameraId,
    siteId: site,
    externalId: groupingCameraId,
    code: groupingCameraId,
    name: 'Synthetic grouping camera',
  });
  const grouping = new DurableGroupingService(
    new ConfigService(validateEnvironment({ NODE_ENV: 'test' })),
    new SchedulingNotificationService(dataSource),
  );
  const observed = await dataSource.transaction((manager) =>
    grouping.groupCandidate(
      manager,
      site,
      {
        alertType: 'PPE_VIOLATION',
        candidateSubtype: 'PPE_HARD_HAT_MISSING',
        groupingKey: f.alert.groupingKey,
        cameraId: groupingCameraId,
        streamSessionId: randomUUID(),
        trackId: 1,
        details: {},
      },
      new Date(),
    ),
  );
  assert.notEqual(observed.id, f.alert.id);
  assert.equal(observed.status, AlertStatus.PENDING_REVIEW);
  await dataSource.getRepository(CameraEntity).delete(groupingCameraId);
  const reopened = (
    await service.incidentCommand(site, id, ids.safety!, 'reopen', {
      commandId: randomUUID(),
      expectedVersion: closed.version,
      reason: 'New hazard',
      assignedTo: ids.security!,
      description: 'Fix new hazard',
    })
  ).resource;
  assert.equal(reopened.status, 'REOPENED');
  assert.equal(reopened.alerts[0]?.status, AlertStatus.CONFIRMED);
  assert.equal(
    (await dataSource.getRepository(SafetyAlertEntity).findOneByOrFail({ id: f.alert.id }))
      .revision,
    closedAlert.revision + 1,
  );
  assert.equal(
    await dataSource.getRepository(SafetyAlertReviewEntity).countBy({ alertId: f.alert.id }),
    2,
  );
  assert.equal(reopened.actions.length, 2);
  await assert.rejects(
    service.incidentCommand(site, id, ids.safety!, 'close', {
      commandId: randomUUID(),
      expectedVersion: reopened.version,
      reason: 'Cannot reuse old results',
    }),
    failure('CONFLICT'),
  );
  assert.ok(reopened.audit.some((a) => a.action === 'review' && a.reason === 'Incomplete'));
  await assert.rejects(
    dataSource
      .getRepository(CorrectiveActionSubmissionEntity)
      .update(submission.id, { reviewNote: 'edit history' }),
  );
  await assert.rejects(
    dataSource
      .getRepository(SafetyWorkflowAuditEntity)
      .update(reopened.audit[0]!.id, { reason: 'edit audit' }),
  );
  await dataSource.getRepository(UserEntity).update(ids.security!, { isActive: false });
  await assert.rejects(service.getIncident(site, id, ids.security!), failure('FORBIDDEN'));
});
test('handover requires a first action and final verification rolls back until closure guards pass', async () => {
  const { site, ids, service, create, alert } = await fixture();
  await assert.rejects(
    service.createIncident(site, ids.safety!, { ...create, alertIds: [alert.id] }),
    failure('VALIDATION_FAILED'),
  );
  assert.equal(
    (await dataSource.getRepository(SafetyAlertEntity).findOneByOrFail({ id: alert.id }))
      .incidentId,
    null,
  );
  const input = {
    ...create,
    alertIds: [alert.id],
    initialAction: { assignedTo: ids.security!, description: 'Fix hazard' },
  };
  let detail = (await service.createIncident(site, ids.safety!, input)).resource;
  assert.equal(detail.status, 'ASSIGNED');
  assert.equal(detail.actions.length, 1);
  const first = detail.actions[0]!;
  detail = (
    await service.incidentCommand(site, detail.id, ids.safety!, 'assign', {
      commandId: randomUUID(),
      expectedVersion: detail.version,
      assignedTo: ids.security!,
      description: 'Second fix',
    })
  ).resource;
  const second = detail.actions.find((a) => a.id !== first.id)!;
  async function submit(actionId: string) {
    detail = (
      await service.incidentCommand(
        site,
        detail.id,
        ids.security!,
        'start',
        {
          commandId: randomUUID(),
          expectedVersion: 1,
        },
        actionId,
      )
    ).resource;
    detail = (
      await service.incidentCommand(
        site,
        detail.id,
        ids.security!,
        'submit',
        {
          commandId: randomUUID(),
          expectedVersion: 2,
          resultDescription: 'Fixed and checked',
        },
        actionId,
      )
    ).resource;
    return detail.actions
      .find((a) => a.id === actionId)!
      .submissions.find((v) => v.status === 'PENDING')!;
  }
  const submitted = await submit(first.id);
  detail = (
    await service.incidentCommand(
      site,
      detail.id,
      ids.safety!,
      'review',
      {
        commandId: randomUUID(),
        expectedVersion: 3,
        submissionId: submitted.id,
        decision: 'APPROVED',
        reason: 'Verified result',
      },
      first.id,
    )
  ).resource;
  assert.equal(detail.status, 'IN_PROGRESS');
  assert.equal(detail.alerts[0]!.status, AlertStatus.CONFIRMED);
  assert.equal(detail.actions.find((a) => a.id === first.id)!.status, 'CLOSED');
  const last = await submit(second.id);
  await dataSource.getRepository(IncidentEntity).update(detail.id, {
    contractorId: null,
    responsibilityReason: null,
    responsibilityConfirmedBy: null,
    responsibilityConfirmedAt: null,
  });
  const review = {
    commandId: randomUUID(),
    expectedVersion: 3,
    submissionId: last.id,
    decision: 'APPROVED',
    reason: 'x'.repeat(2000),
  };
  await assert.rejects(
    service.incidentCommand(site, detail.id, ids.safety!, 'review', review, second.id),
    failure('CONFLICT'),
  );
  assert.equal(
    (
      await dataSource
        .getRepository(CorrectiveActionSubmissionEntity)
        .findOneByOrFail({ id: last.id })
    ).status,
    'PENDING',
  );
  assert.equal(
    (await dataSource.getRepository(CorrectiveActionEntity).findOneByOrFail({ id: second.id }))
      .status,
    'SUBMITTED',
  );
  await dataSource.getRepository(IncidentEntity).update(detail.id, {
    contractorId: create.contractorId,
    responsibilityReason: create.responsibilityReason,
    responsibilityConfirmedBy: ids.safety!,
    responsibilityConfirmedAt: new Date(),
  });
  detail = (
    await service.incidentCommand(site, detail.id, ids.safety!, 'review', review, second.id)
  ).resource;
  assert.equal(detail.status, 'CLOSED');
  assert.equal(detail.alerts[0]!.status, AlertStatus.CLOSED);
  assert.equal(
    (await service.incidentCommand(site, detail.id, ids.safety!, 'review', review, second.id))
      .replayed,
    true,
  );
  const beforeCorrection = await dataSource
    .getRepository(SafetyAlertEntity)
    .findOneByOrFail({ id: alert.id });
  const correction = {
    commandId: randomUUID(),
    expectedVersion: detail.version,
    contractorId: create.contractorId,
    workerIds: [],
    assignedTo: ids.security!,
    description: 'Follow up corrected responsibility',
    reason: 'Safety corrected the closed handover',
  };
  detail = (
    await service.incidentCommand(
      site,
      detail.id,
      ids.safety!,
      'correct-responsibility',
      correction,
    )
  ).resource;
  assert.equal(detail.status, 'REOPENED');
  const restored = await dataSource
    .getRepository(SafetyAlertEntity)
    .findOneByOrFail({ id: alert.id });
  assert.equal(restored.status, AlertStatus.CONFIRMED);
  assert.equal(restored.revision, beforeCorrection.revision + 1);
  const histories = await dataSource
    .getRepository(SafetyAlertReviewEntity)
    .findBy({ alertId: alert.id });
  assert.equal(histories.length, 2);
  assert.ok(
    histories.some(
      (h) =>
        h.fromStatus === AlertStatus.CLOSED &&
        h.toStatus === AlertStatus.CONFIRMED &&
        h.alertRevision === restored.revision,
    ),
  );
  assert.equal(
    (
      await service.incidentCommand(
        site,
        detail.id,
        ids.safety!,
        'correct-responsibility',
        correction,
      )
    ).replayed,
    true,
  );
  assert.equal(
    await dataSource.getRepository(SafetyAlertReviewEntity).countBy({ alertId: alert.id }),
    2,
  );
});

test(
  'final approval and reopening serialize with concurrent AI grouping',
  { timeout: 20000 },
  async () => {
    const { site, ids, service, create, alert } = await fixture();
    let detail = (
      await service.createIncident(site, ids.safety!, {
        ...create,
        alertIds: [alert.id],
        initialAction: { assignedTo: ids.security!, description: 'Fix hazard' },
      })
    ).resource;
    const action = detail.actions[0]!;
    await service.incidentCommand(
      site,
      detail.id,
      ids.security!,
      'start',
      {
        commandId: randomUUID(),
        expectedVersion: 1,
      },
      action.id,
    );
    detail = (
      await service.incidentCommand(
        site,
        detail.id,
        ids.security!,
        'submit',
        {
          commandId: randomUUID(),
          expectedVersion: 2,
          resultDescription: 'Hazard fixed',
        },
        action.id,
      )
    ).resource;
    const submission = detail.actions[0]!.submissions[0]!;
    const grouping = new DurableGroupingService(
      new ConfigService(validateEnvironment({ NODE_ENV: 'test' })),
      new SchedulingNotificationService(dataSource),
    );
    const cameraId = randomUUID();
    await dataSource.getRepository(CameraEntity).save({
      type: 'ZONE' as const,
      gateId: null,
      id: cameraId,
      siteId: site,
      externalId: cameraId,
      code: cameraId,
      name: 'Synthetic concurrency camera',
    });
    const candidate = {
      alertType: 'PPE_VIOLATION' as const,
      candidateSubtype: 'PPE_HARD_HAT_MISSING' as const,
      groupingKey: alert.groupingKey,
      cameraId,
      streamSessionId: randomUUID(),
      trackId: 1,
      details: {},
    };
    const key = site + ':' + alert.groupingKey;
    async function waitForWaiters(expected: number) {
      for (let attempt = 0; attempt < 100; attempt++) {
        const [row] = (await dataSource.query(
          "SELECT count(*)::int AS count FROM pg_locks WHERE locktype='advisory' AND objid=(hashtext($1)::bigint & 4294967295)::oid AND NOT granted",
          [key],
        )) as { count: number }[];
        if (row!.count >= expected) return;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      assert.fail('Expected both business command and ingestion to wait for the grouping lock');
    }
    async function race(command: () => Promise<unknown>) {
      const runner = dataSource.createQueryRunner();
      await runner.connect();
      await runner.startTransaction();
      const pending: Promise<unknown>[] = [];
      try {
        await runner.query('SELECT pg_advisory_xact_lock(hashtext($1))', [key]);
        pending.push(command());
        await waitForWaiters(1);
        pending.push(
          dataSource.transaction((manager) =>
            grouping.groupCandidate(manager, site, candidate, new Date()),
          ),
        );
        await waitForWaiters(2);
        await runner.commitTransaction();
        // Both exclusive waiters queue on the same real PostgreSQL lock: the business command goes first.
        return await Promise.all(pending);
      } finally {
        if (runner.isTransactionActive) await runner.rollbackTransaction();
        await runner.release();
        await Promise.allSettled(pending);
      }
    }
    const [, observed] = await race(() =>
      service.incidentCommand(
        site,
        detail.id,
        ids.safety!,
        'review',
        {
          commandId: randomUUID(),
          expectedVersion: 3,
          submissionId: submission.id,
          decision: 'APPROVED',
          reason: 'Safety verified closure',
        },
        action.id,
      ),
    );
    const afterClosure = await service.getIncident(site, detail.id, ids.safety!);
    assert.equal(afterClosure.status, 'CLOSED');
    assert.equal(afterClosure.alerts[0]!.status, AlertStatus.CLOSED);
    const newAlert = observed as SafetyAlertEntity;
    assert.notEqual(newAlert.id, alert.id);
    assert.equal(newAlert.status, AlertStatus.PENDING_REVIEW);
    assert.equal(newAlert.incidentId, null);
    const original = await dataSource
      .getRepository(SafetyAlertEntity)
      .findOneByOrFail({ id: alert.id });
    assert.equal(original.detectionCount, alert.detectionCount);
    // Remove the separate new episode so the next grouping call tests the reopened original episode.
    await dataSource.getRepository(SafetyAlertEntity).delete({ id: newAlert.id });
    const [, duringReopen] = await race(() =>
      service.incidentCommand(site, detail.id, ids.safety!, 'reopen', {
        commandId: randomUUID(),
        expectedVersion: afterClosure.version,
        assignedTo: ids.security!,
        description: 'Follow up hazard',
        reason: 'Safety reopened the case',
      }),
    );
    assert.equal((duringReopen as SafetyAlertEntity).id, alert.id);
    const restored = await dataSource
      .getRepository(SafetyAlertEntity)
      .findOneByOrFail({ id: alert.id });
    assert.equal(restored.status, AlertStatus.CONFIRMED);
    assert.equal(restored.revision, original.revision + 1);
    assert.equal(restored.detectionCount, alert.detectionCount + 1);
    assert.equal(
      await dataSource.getRepository(SafetyAlertReviewEntity).countBy({ alertId: alert.id }),
      2,
    );
    await dataSource.getRepository(CameraEntity).delete(cameraId);
  },
);
test('MF08 row locks admit only one concurrent version and alert linking rolls back fully', async () => {
  const { site, ids, service, create, alert } = await fixture();
  const manual = { ...create, commandId: randomUUID(), alertIds: [] };
  const incident = (await service.createIncident(site, ids.safety!, manual)).resource;
  const results = await Promise.allSettled(
    [1, 2].map((i) =>
      service.incidentCommand(site, incident.id, ids.safety!, 'assign', {
        commandId: randomUUID(),
        expectedVersion: 1,
        assignedTo: ids.security!,
        description: 'Action ' + i,
      }),
    ),
  );
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
  const second = (
    await service.createIncident(site, ids.safety!, { ...manual, commandId: randomUUID() })
  ).resource;
  await assert.rejects(
    service.incidentCommand(site, second.id, ids.safety!, 'link', {
      commandId: randomUUID(),
      expectedVersion: 1,
      alertIds: [alert.id, randomUUID()],
    }),
    failure('NOT_FOUND'),
  );
  assert.equal(
    (await dataSource.getRepository(SafetyAlertEntity).findOneByOrFail({ id: alert.id }))
      .incidentId,
    null,
  );
  const commands = [incident.id, second.id].map((id, i) =>
    service.incidentCommand(site, id, ids.safety!, 'link', {
      commandId: randomUUID(),
      expectedVersion: i ? 1 : 2,
      alertIds: [alert.id],
    }),
  );
  const links = await Promise.allSettled(commands);
  assert.equal(links.filter((r) => r.status === 'fulfilled').length, 1);
});

test('MF08 authenticated HTTP multipart, no-store, Site boundaries and file cleanup', async () => {
  const f = await fixture(),
    { site, other, ids, service } = f;
  const root = await mkdtemp(join(tmpdir(), 'mf08-http-'));
  const environment = validateEnvironment({
    NODE_ENV: 'test',
    DATABASE_URL: process.env.TEST_DATABASE_URL,
    SAFETY_UPLOAD_LOCAL_ROOT: root,
    HTTP_RATE_LIMIT_LIMIT: '1000',
  });
  const config = new ConfigService<ReturnType<typeof validateEnvironment>, true>(environment);
  const module = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(ConfigService)
    .useValue(config)
    .overrideProvider(PARAMS_PROVIDER_TOKEN)
    .useValue(createLoggerParams(config, { write: () => undefined }))
    .overrideProvider(getDataSourceToken())
    .useValue(dataSource)
    .overrideProvider(DataSource)
    .useValue(dataSource)
    .compile();
  const app = module.createNestApplication<NestExpressApplication>({
    logger: false,
    bodyParser: false,
  });
  await configureApplication(app);
  await app.listen(0, '127.0.0.1');
  try {
    const docs = SwaggerModule.createDocument(
      app,
      new DocumentBuilder().addBearerAuth({ type: 'http', scheme: 'bearer' }, 'user-token').build(),
      { autoTagControllers: false },
    );
    const swaggerPath = '/api/v1/sites/{siteId}/incidents/{id}/actions/{actionId}/submissions';
    assert.deepEqual(docs.paths[swaggerPath]?.post?.tags, ['Corrective Actions']);
    assert.deepEqual(
      docs.paths['/api/v1/sites/{siteId}/incidents/{id}/responsibility']?.post?.tags,
      ['Incidents'],
    );
    assert.deepEqual(docs.paths['/api/v1/sites/{siteId}/safety-assignees']?.get?.tags, [
      'Safety Lookups',
    ]);
    assert.ok(
      JSON.stringify(docs.paths[swaggerPath]?.post?.requestBody).includes('multipart/form-data'),
    );
    assert.equal(JSON.stringify(docs).includes('MF08 safety workflow'), false);
    const url = (await app.getUrl()) + '/api/v1';
    const post = (path: string, token: string, input: unknown) =>
      fetch(url + path, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      });
    const get = (path: string, token: string) =>
      fetch(url + path, { headers: { Authorization: 'Bearer ' + token } });
    const jpeg = Buffer.from([255, 216, 255, 224, 0, 2, 255, 217]);
    const password = 'Mf08Test123!';
    const tokens: Record<string, string> = {};
    for (const name of ['safety', 'security', 'outsider', 'admin']) {
      const response = await fetch(url + '/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: ids[name], password, clientType: 'MOBILE' }),
      });
      assert.equal(response.status, 200);
      tokens[name] = (await response.json()).accessToken;
    }
    assert.equal((await get('/sites/' + site + '/incidents', tokens.outsider!)).status, 403);
    assert.equal(
      (
        await get(
          '/sites/' + site + '/safety-assignees?role=CONTRACTOR_REPRESENTATIVE',
          tokens.safety!,
        )
      ).status,
      200,
    );
    assert.equal((await get('/users', tokens.safety!)).status, 403);
    const creation = await post('/sites/' + site + '/incidents', tokens.safety!, {
      ...f.create,
      alertIds: [],
    });
    assert.equal(creation.status, 201);
    const id = (await creation.json()).resource.id;
    const assigned = await post(
      '/sites/' + site + '/incidents/' + id + '/actions',
      tokens.safety!,
      {
        commandId: randomUUID(),
        expectedVersion: 1,
        assignedTo: ids.security,
        description: 'HTTP action',
      },
    );
    assert.equal(assigned.status, 201);
    const action = (await assigned.json()).resource.actions[0];
    const path = '/sites/' + site + '/incidents/' + id + '/actions/' + action.id;
    assert.equal(
      (
        await post(path + '/start', tokens.security!, {
          commandId: randomUUID(),
          expectedVersion: 1,
        })
      ).status,
      201,
    );
    const send = (bytes: Uint8Array, type: string, commandId = randomUUID()) => {
      const form = new FormData();
      form.set('commandId', commandId);
      form.set('expectedVersion', '2');
      form.set('resultDescription', 'Synthetic result');
      form.set('file', new Blob([bytes as Uint8Array<ArrayBuffer>], { type }), 'synthetic.jpg');
      return fetch(url + path + '/submissions', {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + tokens.security },
        body: form,
      });
    };
    assert.equal((await send(jpeg, 'image/png')).status, 415);
    assert.equal((await send(Buffer.alloc(1048577), 'image/jpeg')).status, 413);
    const stagedStore = module.get(SafetyUploadService),
      realSave = stagedStore.save.bind(stagedStore);
    let staged = 0;
    let releaseGate!: () => void, rejectGate!: (error: Error) => void;
    const gate = new Promise<void>((resolve, reject) => {
      releaseGate = resolve;
      rejectGate = reject;
    });
    const deadline = setTimeout(
      () => rejectGate(new Error('Concurrent upload staging blocked')),
      5000,
    );
    stagedStore.save = async (file) => {
      const ref = await realSave(file);
      if (++staged === 2) releaseGate();
      await gate;
      return ref;
    };
    const commandId = randomUUID();
    const simultaneous = await Promise.all([
      send(jpeg, 'image/jpeg', commandId),
      send(jpeg, 'image/jpeg', commandId),
    ]);
    clearTimeout(deadline);
    stagedStore.save = realSave;
    assert.equal(staged, 2);
    assert.equal(simultaneous[0]?.status, 201);
    assert.equal(simultaneous[1]?.status, 201);
    const submitted = simultaneous[0]!;
    assert.equal(submitted.status, 201);
    const response = await submitted.json();
    assert.ok(submitted.headers.get('cache-control')?.includes('no-store'));
    assert.equal(JSON.stringify(response).includes('storageKey'), false);
    assert.equal((await send(jpeg, 'image/jpeg', commandId)).status, 201);
    assert.equal((await readdir(root)).length, 1);
    const evidenceId = response.resource.actions[0].submissions[0].evidence.id;
    const evidencePath = '/sites/' + site + '/incidents/' + id + '/evidence/' + evidenceId;
    assert.equal((await get(evidencePath, tokens.outsider!)).status, 403);
    assert.equal(
      (
        await get(
          '/sites/' + other + '/incidents/' + id + '/evidence/' + evidenceId,
          tokens.outsider!,
        )
      ).status,
      404,
    );
    const read = await get(evidencePath, tokens.security!);
    assert.equal(read.status, 200);
    assert.ok(read.headers.get('cache-control')?.includes('no-store'));
    assert.equal(read.headers.get('content-type'), 'image/jpeg');
    assert.deepEqual(Buffer.from(await read.arrayBuffer()), jpeg);
    const files = await readdir(root);
    await unlink(join(root, files[0]!));
    assert.equal((await get(evidencePath, tokens.safety!)).status, 503);
    const draft = (
      await service.createIncident(site, ids.safety!, {
        ...f.create,
        commandId: randomUUID(),
        alertIds: [],
      })
    ).resource;
    const added = (
      await service.incidentCommand(site, draft.id, ids.safety!, 'assign', {
        commandId: randomUUID(),
        expectedVersion: 1,
        assignedTo: ids.security,
        description: 'Rollback upload',
      })
    ).resource;
    const next = added.actions[0]!;
    await service.incidentCommand(
      site,
      draft.id,
      ids.security!,
      'start',
      { commandId: randomUUID(), expectedVersion: 1 },
      next.id,
    );
    const store = module.get(SafetyUploadService),
      original = store.save.bind(store);
    store.save = async (file) => {
      const active = (await dataSource.query(
        "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND state='idle in transaction'",
      )) as { n: number }[];
      assert.equal(active[0]?.n, 0, 'Object I/O must run after preflight transaction commits');
      return { ...(await original(file)), sha256: 'invalid-hash-for-db-regression' };
    };
    const configured = module.get(SafetyWorkflowService);
    await assert.rejects(
      configured.incidentCommand(
        site,
        draft.id,
        ids.security!,
        'submit',
        { commandId: randomUUID(), expectedVersion: 2, resultDescription: 'Rollback' },
        next.id,
        { buffer: jpeg, mimetype: 'image/jpeg', size: jpeg.length },
      ),
    );
    store.save = original;
    assert.equal((await readdir(root)).length, 0);
    assert.equal(
      await dataSource
        .getRepository(CorrectiveActionSubmissionEntity)
        .countBy({ correctiveActionId: next.id }),
      0,
    );
    const initial = new FormData();
    initial.set('command', JSON.stringify({ ...f.create, commandId: randomUUID(), alertIds: [] }));
    initial.set('file', new Blob([jpeg], { type: 'image/jpeg' }), 'initial.jpg');
    const uploaded = await fetch(url + '/sites/' + site + '/incidents', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + tokens.safety },
      body: initial,
    });
    assert.equal(uploaded.status, 201);
    const uploadedBody = await uploaded.json();
    assert.ok(uploadedBody.resource.initialEvidence.id);
    const clock = await get('/sites/' + site + '/safety-server-time', tokens.safety!);
    assert.equal(clock.status, 200);
    assert.ok(Number.isFinite(Date.parse((await clock.json()).now)));
  } finally {
    await app.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('MF08 migration reverses and re-applies inside an isolated PostgreSQL transaction', async () => {
  if (!dataSource.isInitialized) await dataSource.initialize();
  const runner = dataSource.createQueryRunner();
  await runner.connect();
  await runner.startTransaction();
  try {
    const migration = new Mf08SafetyWorkflow1791000000000();
    // Test-only rollback: fixtures are disposable and the outer transaction restores them.
    await runner.query(
      'TRUNCATE incident_worker, safety_workflow_audit, corrective_action_submission, corrective_action, safety_evidence, incident CASCADE',
    );
    const handovers = new SafetyHandoverNotifications1791590400000();
    await runner.query('TRUNCATE safety_checklist_assignment CASCADE');
    await runner.query(
      "DELETE FROM user_notification WHERE request_type IN ('SAFETY','CHECKLIST','SCHEDULE','ATTENDANCE','SAFETY_ALERT')",
    );
    const checklists = new SafetyChecklists1792195200000();
    await new RetireLegacySafetyTasks1796256000001().down(runner);
    await new SafetyIncidentChecklist1796256000000().down(runner);
    await checklists.down(runner);
    await handovers.down(runner);
    const responsibility = new IncidentContractorResponsibility1791504000000();
    await responsibility.down(runner);
    await migration.down(runner);
    assert.equal(
      (
        await runner.query(
          "SELECT count(*) AS n FROM information_schema.columns WHERE table_name='safety_alert' AND column_name='incident_id'",
        )
      )[0].n,
      '0',
    );
    await migration.up(runner);
    await responsibility.up(runner);
    await handovers.up(runner);
    await checklists.up(runner);
    await new SafetyIncidentChecklist1796256000000().up(runner);
    await new RetireLegacySafetyTasks1796256000001().up(runner);
    const coexist = await runner.query('SELECT name FROM migrations WHERE timestamp=1791504000000');
    assert.deepEqual(
      coexist.map((row: { name: string }) => row.name).sort(),
      [
        'ErdVisitorAccess1791504000000',
        'IncidentContractorResponsibility1791504000000',
        'Mf07NotificationDeletion1791504000000',
      ].sort(),
    );
    assert.equal(
      (
        await runner.query(
          "SELECT count(*) AS n FROM information_schema.columns WHERE table_name='safety_alert' AND column_name='incident_id'",
        )
      )[0].n,
      '1',
    );
    const indexes = await runner.query(
      "SELECT indexname FROM pg_indexes WHERE tablename='corrective_action_submission'",
    );
    assert.ok(
      indexes.some(
        (row: { indexname: string }) => row.indexname === 'uq_action_pending_submission',
      ),
    );
  } finally {
    await runner.rollbackTransaction();
    await runner.release();
  }
});

test('MF08 retry after role removal filters a recorded snapshot to current own actions', async () => {
  const { site, ids, service, create } = await fixture();
  let incident = (await service.createIncident(site, ids.safety!, { ...create, alertIds: [] }))
    .resource;
  incident = (
    await service.incidentCommand(site, incident.id, ids.safety!, 'assign', {
      commandId: randomUUID(),
      expectedVersion: incident.version,
      assignedTo: ids.security,
      description: 'Other officer work',
    })
  ).resource;
  const otherAction = incident.actions[0]!;
  incident = (
    await service.incidentCommand(site, incident.id, ids.safety!, 'assign', {
      commandId: randomUUID(),
      expectedVersion: incident.version,
      assignedTo: ids.multi,
      description: 'Own work',
    })
  ).resource;
  const own = incident.actions.find((a) => a.assignedTo === ids.multi)!;
  await service.incidentCommand(
    site,
    incident.id,
    ids.security!,
    'start',
    { commandId: randomUUID(), expectedVersion: 1 },
    otherAction.id,
  );
  await service.incidentCommand(
    site,
    incident.id,
    ids.security!,
    'submit',
    {
      commandId: randomUUID(),
      expectedVersion: 2,
      resultDescription: 'Other officer private result',
    },
    otherAction.id,
  );
  const input = { commandId: randomUUID(), expectedVersion: 1 };
  const first = await service.incidentCommand(
    site,
    incident.id,
    ids.multi!,
    'start',
    input,
    own.id,
  );
  assert.equal(first.resource.actions.length, 2);
  await dataSource
    .getRepository(UserRoleAssignmentEntity)
    .delete({ userId: ids.multi, role: In([UserRole.SAFETY_OFFICER, UserRole.SITE_MANAGER]) });
  const replay = await service.incidentCommand(
    site,
    incident.id,
    ids.multi!,
    'start',
    input,
    own.id,
  );
  assert.equal(replay.replayed, true);
  assert.deepEqual(
    replay.resource.actions.map((a) => a.id),
    [own.id],
  );
  assert.equal(JSON.stringify(replay.resource).includes('Other officer private result'), false);
  assert.equal(
    replay.resource.audit.some((a) => a.changes.actionId === otherAction.id),
    false,
  );
});

test('Incident responsibility must be confirmed before assigning; Security cannot receive corrective work', async () => {
  const { site, ids, service, create } = await fixture();
  const { contractorId, workerIds, responsibilityReason, ...unresolved } = create;
  void contractorId;
  void workerIds;
  void responsibilityReason;
  const incident = (await service.createIncident(site, ids.safety!, unresolved)).resource;
  await assert.rejects(
    service.incidentCommand(site, incident.id, ids.safety!, 'assign', {
      commandId: randomUUID(),
      expectedVersion: incident.version,
      assignedTo: ids.legacy!,
      description: 'Resolve violation',
    }),
    failure('CONFLICT'),
  );
});

test('Responsibility scoping, unresolved Worker, legacy transfer, immutable history and revoked grant replay', async () => {
  const f = await fixture(),
    { site, ids, service, create } = f;
  let detail = (await service.createIncident(site, ids.safety!, create)).resource;
  assert.equal(detail.contractorId, f.contractor);
  assert.deepEqual(detail.workerIds, []);
  await assert.rejects(
    service.incidentCommand(site, detail.id, ids.safety!, 'assign', {
      commandId: randomUUID(),
      expectedVersion: 1,
      assignedTo: ids.legacy!,
      description: 'Not Security',
    }),
    failure('FORBIDDEN'),
  );
  const wrong = await dataSource.getRepository(WorkerEntity).save({
    id: randomUUID(),
    siteId: site,
    contractorId: f.otherContractor,
    externalId: randomUUID(),
    displayName: 'Worker B',
    isActive: true,
  });
  await assert.rejects(
    service.incidentCommand(site, detail.id, ids.safety!, 'responsibility', {
      commandId: randomUUID(),
      expectedVersion: 1,
      contractorId: f.contractor,
      workerIds: [wrong.id],
      reason: 'Wrong contractor',
    }),
    failure('CONFLICT'),
  );
  const legacy = await dataSource.getRepository(CorrectiveActionEntity).save({
    id: randomUUID(),
    incidentId: detail.id,
    assignedTo: ids.legacy!,
    assignedBy: ids.safety!,
    description: 'Old local work',
    status: 'IN_PROGRESS',
    version: 1,
    dueAt: null,
  });
  await assert.rejects(
    service.incidentCommand(
      site,
      detail.id,
      ids.legacy!,
      'submit',
      { commandId: randomUUID(), expectedVersion: 1, resultDescription: 'No longer authorized' },
      legacy.id,
    ),
    failure('FORBIDDEN'),
  );
  detail = (
    await service.incidentCommand(
      site,
      detail.id,
      ids.safety!,
      'transfer',
      {
        commandId: randomUUID(),
        expectedVersion: 1,
        assignedTo: ids.security!,
        reason: 'Assign responsible contractor',
      },
      legacy.id,
    )
  ).resource;
  assert.equal(detail.actions[0]?.status, 'ASSIGNED');
  assert.equal(detail.audit.at(-1)?.changes.previousAssignedTo, ids.legacy);
  const start = { commandId: randomUUID(), expectedVersion: 2 };
  detail = (
    await service.incidentCommand(site, detail.id, ids.security!, 'start', start, legacy.id)
  ).resource;
  assert.equal(detail.actions[0]?.status, 'IN_PROGRESS');
  detail = (
    await service.incidentCommand(
      site,
      detail.id,
      ids.security!,
      'submit',
      { commandId: randomUUID(), expectedVersion: 3, resultDescription: 'Completed' },
      legacy.id,
    )
  ).resource;
  await assert.rejects(
    service.incidentCommand(
      site,
      detail.id,
      ids.safety!,
      'transfer',
      {
        commandId: randomUUID(),
        expectedVersion: 4,
        assignedTo: ids.multi!,
        reason: 'Cannot transfer pending',
      },
      legacy.id,
    ),
    failure('CONFLICT'),
  );
  await dataSource
    .getRepository(ContractorRepresentativeAssignmentEntity)
    .delete({ userId: ids.security!, contractorId: f.contractor, siteId: site });
  await assert.rejects(service.getIncident(site, detail.id, ids.security!), failure('FORBIDDEN'));
  await assert.rejects(
    service.incidentCommand(site, detail.id, ids.security!, 'start', start, legacy.id),
    failure('FORBIDDEN'),
  );
  assert.equal((await service.listIncidents(site, ids.security!)).total, 0);
  assert.equal(
    (await dataSource.getRepository(IncidentEntity).findOneByOrFail({ id: detail.id }))
      .contractorId,
    f.contractor,
  );
});

test('Migration retains unresolved history, requires complete responsibility and records storage provider', async () => {
  const f = await fixture();
  const detail = (await f.service.createIncident(f.site, f.ids.safety!, f.create)).resource;
  await assert.rejects(
    dataSource.query('UPDATE incident SET responsibility_reason=NULL WHERE id=$1', [detail.id]),
  );
  await assert.rejects(
    dataSource.query('UPDATE incident SET responsibility_confirmed_by=NULL WHERE id=$1', [
      detail.id,
    ]),
  );
  const rows = (await dataSource.query(
    "SELECT column_default FROM information_schema.columns WHERE table_name='safety_evidence' AND column_name='storage_provider'",
  )) as { column_default: string }[];
  assert.ok(rows[0]?.column_default.includes('LOCAL'));
});

test('Legacy closed Incident can confirm responsibility without rewriting closed results before reopening', async () => {
  const f = await fixture();
  const { contractorId, workerIds, responsibilityReason, ...create } = f.create;
  void contractorId;
  void workerIds;
  void responsibilityReason;
  let detail = (await f.service.createIncident(f.site, f.ids.safety!, create)).resource;
  await dataSource
    .getRepository(IncidentEntity)
    .update(detail.id, { status: 'CLOSED', closedBy: f.ids.safety!, closedAt: new Date() });
  const old = await dataSource.getRepository(CorrectiveActionEntity).save({
    id: randomUUID(),
    incidentId: detail.id,
    assignedTo: f.ids.legacy!,
    assignedBy: f.ids.safety!,
    description: 'Preserved historical action',
    status: 'CLOSED',
    version: 4,
    dueAt: null,
  });
  detail = (
    await f.service.incidentCommand(f.site, detail.id, f.ids.safety!, 'responsibility', {
      commandId: randomUUID(),
      expectedVersion: 1,
      contractorId: f.contractor,
      workerIds: [],
      reason: 'Confirm responsible contractor for legacy reopening',
    })
  ).resource;
  assert.equal(detail.status, 'CLOSED');
  assert.equal(detail.actions[0]?.assignedTo, f.ids.legacy);
  detail = (
    await f.service.incidentCommand(f.site, detail.id, f.ids.safety!, 'reopen', {
      commandId: randomUUID(),
      expectedVersion: 2,
      assignedTo: f.ids.security!,
      description: 'New work',
      reason: 'New related issue',
    })
  ).resource;
  assert.equal(detail.status, 'REOPENED');
  assert.equal(detail.actions.find((a) => a.id === old.id)?.version, 4);
});

test('Incident source subjects use verified identity, reject mixed contractors and preserve candidates', async () => {
  const f = await observationIdentityFixture();
  const contractors = [randomUUID(), randomUUID()];
  const actor = f.actorIds[0]!;
  try {
    await dataSource.getRepository(ContractorEntity).save(
      contractors.map((id) => ({
        id,
        code: id,
        name: 'Synthetic subject contractor',
        isActive: true,
      })),
    );
    await dataSource.getRepository(ContractorSiteParticipationEntity).save(
      contractors.map((contractorId) => ({
        id: randomUUID(),
        siteId: f.siteId,
        contractorId,
        validFrom: new Date('2026-01-01'),
        validUntil: null,
        isActive: true,
      })),
    );
    await dataSource
      .getRepository(UserRoleAssignmentEntity)
      .save({ id: randomUUID(), userId: actor, siteId: f.siteId, role: UserRole.SAFETY_OFFICER });
    const event = await dataSource
      .getRepository(AiObservationEventEntity)
      .findOneByOrFail({ eventId: f.eventId });
    for (let index = 0; index < 2; index++) {
      await dataSource
        .getRepository(WorkerEntity)
        .update(f.workerIds[index]!, { contractorId: contractors[index]! });
      await dataSource.getRepository(SafetyAlertEntity).update(f.alertIds[index]!, {
        status: AlertStatus.CONFIRMED,
        candidateWorkerId: 'unverified-candidate',
        groupingKey: buildGroupingKey(
          'PPE_HARD_HAT_MISSING',
          event.resolvedCameraId!,
          f.raw.streamSessionId,
          undefined,
          7 + index,
        ),
      });
      await f.decide(f.resolve(0, f.workerIds[index]!), index, actor, f.alertIds[index]!);
    }
    const service = new SafetyWorkflowService(
      dataSource,
      new UsersService(dataSource, new SiteConfigurationService(dataSource)),
      new ZoneConfigurationService(dataSource, new SiteConfigurationService(dataSource)),
      new SafetyUploadService(new StorageService(new ConfigService({}))),
      new WorkforceConfigurationService(dataSource),
    );
    const create = {
      commandId: randomUUID(),
      title: 'Verified subject',
      description: 'Synthetic source verification',
      severity: 'HIGH',
      occurredAt: f.raw.capturedAt,
      alertIds: f.alertIds,
    };
    const manual = (await service.createIncident(f.siteId, actor, { ...create, alertIds: [] }))
      .resource;
    await assert.rejects(
      service.incidentCommand(f.siteId, manual.id, actor, 'link', {
        commandId: randomUUID(),
        expectedVersion: manual.version,
        alertIds: f.alertIds,
      }),
      failure('CONFLICT'),
    );
    const incident = (
      await service.incidentCommand(f.siteId, manual.id, actor, 'link', {
        commandId: randomUUID(),
        expectedVersion: manual.version,
        alertIds: [f.alertIds[0]!],
      })
    ).resource;
    const responsibility = {
      commandId: randomUUID(),
      expectedVersion: incident.version,
      contractorId: contractors[1]!,
      workerIds: [],
      reason: 'Synthetic responsibility verification',
    };
    await assert.rejects(
      service.incidentCommand(f.siteId, incident.id, actor, 'responsibility', responsibility),
      failure('CONFLICT'),
    );
    const confirmed = (
      await service.incidentCommand(f.siteId, incident.id, actor, 'responsibility', {
        ...responsibility,
        commandId: randomUUID(),
        contractorId: contractors[0]!,
      })
    ).resource;
    assert.deepEqual(confirmed.workerIds, [f.workerIds[0]!]);
    assert.equal(confirmed.alerts[0]?.candidateWorkerId, 'unverified-candidate');
    await f.decide(
      {
        commandId: randomUUID(),
        expectedRevision: 1,
        expectedEventHash: f.hash,
        action: 'CLEAR',
        reason: 'Synthetic source correction',
      },
      0,
      actor,
      f.alertIds[0]!,
    );
    await assert.rejects(
      service.incidentCommand(f.siteId, incident.id, actor, 'assign', {
        commandId: randomUUID(),
        expectedVersion: confirmed.version,
        assignedTo: actor,
        description: 'Must re-confirm changed source',
        dueAt: null,
      }),
      (e) =>
        failure('CONFLICT')(e) &&
        /Source identity changed/.test((e as PublicHttpException).publicPayload.message),
    );
  } finally {
    // Owned synthetic fixtures in the dedicated ephemeral test DB only.
    await dataSource.query(
      'TRUNCATE safety_workflow_audit, corrective_action_submission, corrective_action, safety_evidence, incident CASCADE',
    );
    await dataSource.getRepository(UserRoleAssignmentEntity).delete({ userId: In(f.actorIds) });
    await dataSource.getRepository(ContractorSiteParticipationEntity).delete({ siteId: f.siteId });
    await f.cleanup();
    await dataSource.getRepository(ContractorEntity).delete(contractors);
  }
});

test('handover correction preserves reports, revokes old scope and deduplicates shared notifications', async () => {
  const f = await fixture(),
    { site, ids, service } = f;
  let detail = (await service.createIncident(site, ids.safety!, { ...f.create, alertIds: [] }))
    .resource;
  assert.equal(detail.reportedByName, 'safety');
  const notificationService = new SchedulingNotificationService(dataSource);
  const oldActor = await dataSource.transaction((manager) =>
    new UsersService(dataSource, new SiteConfigurationService(dataSource)).safetyActor(
      manager,
      ids.security!,
    ),
  );
  detail = (
    await service.incidentCommand(site, detail.id, ids.safety!, 'assign', {
      commandId: randomUUID(),
      expectedVersion: detail.version,
      assignedTo: ids.security!,
      description: 'Initial handover',
    })
  ).resource;
  const oldAction = detail.actions[0]!;
  assert.equal((await notificationService.list(oldActor)).unreadCount, 1);
  detail = (
    await service.incidentCommand(
      site,
      detail.id,
      ids.security!,
      'start',
      { commandId: randomUUID(), expectedVersion: 1 },
      oldAction.id,
    )
  ).resource;
  detail = (
    await service.incidentCommand(
      site,
      detail.id,
      ids.security!,
      'submit',
      { commandId: randomUUID(), expectedVersion: 2, resultDescription: 'Original report' },
      oldAction.id,
    )
  ).resource;
  const oldReport = detail.actions[0]!.submissions[0]!;
  await dataSource.getRepository(UserRoleAssignmentEntity).save({
    id: randomUUID(),
    userId: ids.outsider!,
    siteId: site,
    role: UserRole.CONTRACTOR_REPRESENTATIVE,
  });
  await dataSource.getRepository(ContractorSiteParticipationEntity).save({
    id: randomUUID(),
    contractorId: f.otherContractor,
    siteId: site,
    validFrom: new Date('2026-01-01'),
    validUntil: null,
    isActive: true,
  });
  await dataSource.getRepository(ContractorRepresentativeAssignmentEntity).save({
    id: randomUUID(),
    siteId: site,
    contractorId: f.otherContractor,
    userId: ids.outsider!,
  });
  const correction = {
    commandId: randomUUID(),
    expectedVersion: detail.version,
    contractorId: f.otherContractor,
    workerIds: [],
    reason: 'Corrected contractor from verified evidence',
    assignedTo: ids.outsider!,
    description: 'New contractor handles violation',
  };
  const op = 'correct-responsibility' as Parameters<SafetyWorkflowService['incidentCommand']>[3];
  await assert.rejects(
    service.incidentCommand(site, detail.id, ids.safety!, op, {
      ...correction,
      commandId: randomUUID(),
      assignedTo: ids.none,
    }),
    failure('FORBIDDEN'),
  );
  assert.equal(
    (await service.getIncident(site, detail.id, ids.safety!)).contractorId,
    f.contractor,
  );
  detail = (await service.incidentCommand(site, detail.id, ids.safety!, op, correction)).resource;
  assert.equal(detail.status, 'ASSIGNED');
  assert.equal(detail.actions.length, 2);
  assert.equal(
    detail.actions.find((a) => a.id === oldAction.id)?.submissions[0]?.status,
    'PENDING',
  );
  assert.equal(
    (await service.incidentCommand(site, detail.id, ids.safety!, op, correction)).replayed,
    true,
  );
  await assert.rejects(
    service.incidentCommand(site, detail.id, ids.safety!, op, {
      ...correction,
      commandId: randomUUID(),
    }),
    failure('CONFLICT'),
  );
  await assert.rejects(service.getIncident(site, detail.id, ids.security!), failure('FORBIDDEN'));
  assert.equal((await notificationService.list(oldActor)).unreadCount, 0);
  const newActor = await dataSource.transaction((manager) =>
    new UsersService(dataSource, new SiteConfigurationService(dataSource)).safetyActor(
      manager,
      ids.outsider!,
    ),
  );
  const notices = await notificationService.list(newActor);
  assert.equal(notices.items.length, 1);
  assert.equal(notices.items[0]?.event, 'SAFETY_HANDOVER');
  assert.equal(
    (notices.items[0]!.target as unknown as { incidentId: string }).incidentId,
    detail.id,
  );
  const mine = await service.getIncident(site, detail.id, ids.outsider!);
  assert.equal(mine.actions.length, 1);
  const current = mine.actions[0]!;
  await assert.rejects(
    service.incidentCommand(site, detail.id, ids.safety!, 'close', {
      commandId: randomUUID(),
      expectedVersion: detail.version,
      reason: 'Old result cannot close new handover',
    }),
    failure('CONFLICT'),
  );
  await service.incidentCommand(
    site,
    detail.id,
    ids.outsider!,
    'start',
    { commandId: randomUUID(), expectedVersion: 1 },
    current.id,
  );
  detail = (
    await service.incidentCommand(
      site,
      detail.id,
      ids.outsider!,
      'submit',
      {
        commandId: randomUUID(),
        expectedVersion: 2,
        resultDescription: 'Contractor independently handled case',
      },
      current.id,
    )
  ).resource;
  const reported = detail.actions[0]!.submissions[0]!;
  detail = (
    await service.incidentCommand(
      site,
      detail.id,
      ids.safety!,
      'review',
      {
        commandId: randomUUID(),
        expectedVersion: 3,
        submissionId: reported.id,
        decision: 'APPROVED',
        reason: 'Handling outcome recorded',
      },
      current.id,
    )
  ).resource;
  assert.equal(detail.status, 'CLOSED');
  assert.equal(
    (
      await dataSource
        .getRepository(CorrectiveActionSubmissionEntity)
        .findOneByOrFail({ id: oldReport.id })
    ).status,
    'PENDING',
  );
  await notificationService.read(newActor, notices.items[0]!.id);
  assert.equal((await notificationService.deleteRead(newActor)).deleted, 1);
  assert.equal((await notificationService.list(newActor)).items.length, 0);
  assert.equal((await service.getIncident(site, detail.id, ids.safety!)).status, 'CLOSED');
  detail = (
    await service.incidentCommand(site, detail.id, ids.safety!, op, {
      ...correction,
      commandId: randomUUID(),
      expectedVersion: detail.version,
      reason: 'Closed case needs corrected handover',
    })
  ).resource;
  assert.equal(detail.status, 'REOPENED');
  assert.equal(detail.actions.filter((a) => !a.supersededAt).length, 1);
  await assert.rejects(
    service.incidentCommand(site, detail.id, ids.safety!, 'close', {
      commandId: randomUUID(),
      expectedVersion: detail.version,
      reason: 'Old outcomes cannot close reopened case',
    }),
    failure('CONFLICT'),
  );
  await dataSource.getRepository(UserEntity).update(ids.safety!, { isActive: false });
  assert.equal((await service.getIncident(site, detail.id, ids.manager!)).reportedByName, 'safety');
});
