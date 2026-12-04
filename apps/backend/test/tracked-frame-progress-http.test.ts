import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DataSource } from 'typeorm';
import { TrackedFrameResultController } from '../src/integrations/ai/tracked-frame-result.controller.js';
import { TrackedFrameAdmission } from '../src/integrations/ai/tracked-frame-admission.js';
import { TrackedFrameRecovery } from '../src/integrations/ai/tracked-frame-recovery.js';
import { ServiceAuthGuard } from '../src/modules/auth/service-auth.guard.js';
import { HttpExceptionFilter } from '../src/common/http/http-exception.filter.js';

test('producer progress waits for admission and bounded recovery; GET remains read-only', async () => {
  const calls: string[] = [];
  const token = 'synthetic-progress-service';
  const secret = 'q'.repeat(43);
  const cameraId = '11111111-1111-4111-8111-111111111111';
  const generationId = '22222222-2222-4222-8222-222222222222';
  const streamSessionId = '33333333-3333-4333-8333-333333333333';
  const frameId = '44444444-4444-4444-8444-444444444444';
  const key = { cameraId, generationId, streamSessionId, frameId };
  let kind = 'PENDING_PARTS';
  const module = await Test.createTestingModule({
    controllers: [TrackedFrameResultController],
    providers: [
      ServiceAuthGuard,
      {
        provide: ConfigService,
        useValue: new ConfigService({
          SMARTSITE_AI_SERVICE_TOKEN: token,
          AI_TRACKED_FRAME_RUNTIME_POLICY: { recovery: { mode: 'REQUEST_DRIVEN' } },
        }),
      },
      { provide: DataSource, useValue: {} },
      {
        provide: TrackedFrameAdmission,
        useValue: {
          async processRequest(_db: unknown, received: unknown, credential: string) {
            assert.deepEqual(received, key);
            assert.equal(credential, secret);
            calls.push('admission');
            return { kind };
          },
          async readSealed() {
            calls.push('read');
            return null;
          },
        },
      },
      {
        provide: TrackedFrameRecovery,
        useValue: {
          isRequestDriven: true,
          async progressCamera(scope: unknown) {
            assert.deepEqual(scope, key);
            calls.push('recovery');
          },
        },
      },
    ],
  }).compile();
  const app = module.createNestApplication<NestExpressApplication>();
  app.setGlobalPrefix('api/v1');
  app.useGlobalFilters(new HttpExceptionFilter());
  await app.listen(0, '127.0.0.1');
  try {
    const base = `${await app.getUrl()}/api/v1/integrations/ai/cameras/${cameraId}/generations/${generationId}/sessions/${streamSessionId}/tracked-frames/${frameId}`;
    const headers = { authorization: `Bearer ${token}`, 'x-worker-generation-secret': secret };
    const post = (extra: RequestInit = {}, suffix = '') =>
      fetch(base + '/process' + suffix, { method: 'POST', headers, ...extra });
    assert.equal((await post({ headers: {} })).status, 401);
    assert.equal((await post({ headers: { authorization: headers.authorization } })).status, 401);
    assert.equal((await post({}, '?policy=forged')).status, 400);
    assert.equal(
      (
        await post({
          headers: { ...headers, 'content-type': 'application/json' },
          body: '{"allowed":true}',
        })
      ).status,
      400,
    );
    assert.equal(calls.length, 0);
    const response = await post();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await response.json(), { kind: 'TRACKED_FRAME_CHECKED' });
    assert.deepEqual(calls, ['admission', 'recovery']);
    kind = 'SEALED';
    calls.length = 0;
    const sealed = await post();
    assert.equal(sealed.status, 200);
    assert.deepEqual(await sealed.json(), { kind: 'TRACKED_FRAME_CHECKED' });
    assert.deepEqual(calls, ['admission']);
    kind = 'REVIEW_ONLY';
    calls.length = 0;
    const terminal = await post();
    assert.equal(terminal.status, 200);
    assert.equal(terminal.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await terminal.json(), {
      kind: 'TRACKED_FRAME_CHECKED',
      frame: { status: 'REVIEW_ONLY' },
    });
    assert.deepEqual(calls, ['admission']);
    calls.length = 0;
    assert.equal((await fetch(base + '/result', { headers })).status, 404);
    assert.deepEqual(calls, ['read']);
    kind = 'NOT_FOUND';
    calls.length = 0;
    assert.equal((await post()).status, 404);
    assert.deepEqual(calls, ['admission']);
    module.get<{ isRequestDriven: boolean }>(TrackedFrameRecovery).isRequestDriven = false;
    calls.length = 0;
    assert.equal((await post()).status, 404);
    assert.equal(calls.length, 0);
  } finally {
    await app.close();
  }
});
