import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DatabaseService } from '../src/database/database.service.js';
import { HealthController } from '../src/modules/health/health.controller.js';
import type { Mf06ReleaseAdmissionService } from '../src/modules/zones/mf06-release-admission.service.js';

test('a reachable database cannot make an incompatible MF06 release ready for traffic', async () => {
  const controller = new HealthController(
    { isReachable: async () => true } as DatabaseService,
    {
      checkHealth: async () => ({ ready: false, code: 'MF06_EPOCH_MANIFEST_MISMATCH' }),
    } as Mf06ReleaseAdmissionService,
  );
  await assert.rejects(controller.ready(), (error: unknown) => {
    assert(error instanceof Error && 'getStatus' in error && 'getResponse' in error);
    assert.equal((error.getStatus as () => number)(), 503);
    const response = (error.getResponse as () => { code: string; message: string })();
    assert.equal(response.code, 'SERVICE_UNAVAILABLE');
    assert.match(response.message, /MF06_EPOCH_MANIFEST_MISMATCH/);
    return true;
  });
  assert.deepEqual(controller.live(), { status: 'ok', service: 'smartsite-backend' });
});

test('a qualified release preserves the existing successful readiness response', async () => {
  const controller = new HealthController(
    { isReachable: async () => true } as DatabaseService,
    { checkHealth: async () => ({ ready: true }) } as Mf06ReleaseAdmissionService,
  );
  assert.deepEqual(await controller.ready(), {
    status: 'ok',
    service: 'smartsite-backend',
    database: 'up',
  });
});
