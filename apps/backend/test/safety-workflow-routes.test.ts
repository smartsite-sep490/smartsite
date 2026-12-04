import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ExecutionContext } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { SafetyWorkflowController } from '../src/modules/safety/safety-workflow.controller.js';
import { SafetyWorkflowService } from '../src/modules/safety/safety-workflow.service.js';
import { SafetyAlertQueryService } from '../src/modules/safety/alerts/safety-alert-query.service.js';
import { SafetyAlertEvidenceService } from '../src/modules/safety/alerts/safety-alert-evidence.service.js';
import { UserAuthGuard } from '../src/modules/auth/user-auth.guard.js';
import { PublicHttpException } from '../src/common/http/public-http-exception.js';
import type { AuthenticatedRequest } from '../src/modules/auth/auth.service.js';

test('Safety HTTP API keeps incidents available and rejects every retired task operation', async (t) => {
  const module = await Test.createTestingModule({
    controllers: [SafetyWorkflowController],
    providers: [
      {
        provide: SafetyWorkflowService,
        useValue: { listIncidents: async () => ({ items: [], total: 0 }) },
      },
      { provide: SafetyAlertQueryService, useValue: {} },
      { provide: SafetyAlertEvidenceService, useValue: {} },
    ],
  })
    .overrideGuard(UserAuthGuard)
    .useValue({
      canActivate(context: ExecutionContext) {
        context.switchToHttp().getRequest().user = { id: 'synthetic-safety' };
        return true;
      },
    })
    .compile();
  const app = module.createNestApplication({ logger: false });
  t.after(() => app.close());
  await app.listen(0, '127.0.0.1');
  const base = (await app.getUrl()) + '/sites/site';
  const incidents = await fetch(base + '/incidents');
  assert.equal(incidents.status, 200);
  assert.deepEqual(await incidents.json(), { items: [], total: 0 });
  for (const [method, path] of [
    ['GET', 'safety-tasks'],
    ['POST', 'safety-tasks'],
    ['GET', 'safety-tasks/task'],
    ...['start', 'submissions', 'verify', 'return', 'cancel'].map((operation) => [
      'POST',
      `safety-tasks/task/${operation}`,
    ]),
    ['GET', 'safety-tasks/task/evidence/photo'],
  ]) {
    const response = await fetch(base + '/' + path, { method });
    assert.equal(response.status, 404, `${method} ${path}`);
    await response.arrayBuffer();
  }
});

test('retired task evidence URLs are rejected before accessing storage', async () => {
  const controller = Object.create(SafetyWorkflowController.prototype) as SafetyWorkflowController;
  await assert.rejects(
    controller.evidence({} as AuthenticatedRequest, 'site', 'safety-tasks', 'task', 'photo'),
    (error: unknown) => error instanceof PublicHttpException && error.getStatus() === 404,
  );
});
