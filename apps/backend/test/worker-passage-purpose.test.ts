import 'reflect-metadata';
import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { command } from '../src/common/configuration/commands.js';
import { ConfirmPassageCommand } from '../src/modules/workforce/access/qr-access.commands.js';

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
