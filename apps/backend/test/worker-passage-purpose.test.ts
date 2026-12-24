import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { command } from '../src/common/configuration/commands.js';
import { ConfirmPassageCommand } from '../src/modules/workforce/access/qr-access.commands.js';
import type { EntityManager } from 'typeorm';
import { WorkerEntity, WorkerScheduleEntity, ShiftEntity } from '../src/database/entities/index.js';
import { evaluateWorkerAccess } from '../src/modules/workforce/access/worker-access-evaluation.js';

test('entry purpose distinguishes remaining shifts, the exact end boundary and an active overnight shift without granting permission', async () => {
  const siteId = randomUUID();
  const at = new Date('2030-01-16T00:30:00Z');
  for (const scenario of [
    {
      start: '2030-01-16T01:00:00Z',
      end: '2030-01-16T02:00:00Z',
      date: '2030-01-16',
      expected: 'OUTSIDE_SHIFT',
    },
    {
      start: '2030-01-16T00:00:00Z',
      end: '2030-01-16T00:30:00Z',
      date: '2030-01-16',
      expected: 'SHIFTS_ENDED',
    },
    {
      start: '2030-01-15T23:00:00Z',
      end: '2030-01-16T01:00:00Z',
      date: '2030-01-15',
      expected: 'SCHEDULED',
    },
    {
      start: '2030-01-17T01:00:00Z',
      end: '2030-01-17T02:00:00Z',
      date: '2030-01-17',
      expected: 'NO_SCHEDULE',
    },
    { start: null, end: null, date: null, expected: 'NO_SCHEDULE' },
  ]) {
    const shift = {
      startsAt: new Date(scenario.start ?? at),
      endsAt: new Date(scenario.end ?? at),
      timezone: 'UTC',
    };
    const manager = {
      getRepository(entity: unknown) {
        return {
          find: async () =>
            entity === WorkerScheduleEntity && scenario.date ? [{ workDate: scenario.date }] : [],
          findOne: async () => (entity === ShiftEntity ? shift : null),
          createQueryBuilder() {
            return {
              innerJoin() {
                return this;
              },
              where() {
                return this;
              },
              getExists: async () => false,
            };
          },
        };
      },
    } as unknown as EntityManager;
    const result = await evaluateWorkerAccess(
      manager,
      { id: randomUUID(), siteId, isActive: false } as WorkerEntity,
      siteId,
      randomUUID(),
      'IN',
      at,
    );
    assert.equal(result.scheduleStatus, scenario.expected);
    assert.equal(result.decision.authorization, 'DENIED');
    assert.equal(result.decision.reasonCode, 'WORKER_INACTIVE');
  }
});

test('passage purpose accepts the additive contract and rejects null, forged purpose and payroll fields', () => {
  for (const passagePurpose of [undefined, 'WORK', 'OTHER'])
    assert.doesNotThrow(() =>
      command(ConfirmPassageCommand, {
        idempotencyKey: randomUUID(),
        ...(passagePurpose ? { passagePurpose } : {}),
      }),
    );
  for (const fields of [
    { passagePurpose: null },
    { passagePurpose: 'PERSONAL' },
    { workedMinutes: 60 },
    { workerId: randomUUID() },
  ])
    assert.throws(() =>
      command(ConfirmPassageCommand, { idempotencyKey: randomUUID(), ...fields }),
    );
});
