import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import Ajv2020 from 'ajv/dist/2020.js';
import {
  parseSourceRuntimeStatus,
  parseSourceRuntimeStatusRequest,
} from '../src/source-runtime-status.js';

const binding = {
  cameraId: '11111111-1111-4111-8111-111111111111',
  workerGenerationId: '22222222-2222-4222-8222-222222222222',
  streamSessionId: '33333333-3333-4333-8333-333333333333',
};
const request = { expectedRevision: 1, generationBinding: binding };
const exited = {
  schemaVersion: '1.0.0',
  sourceRevision: 1,
  generationBinding: binding,
  state: 'EXITED',
  admissionConfigured: true,
  resourcesReady: true,
  resourceReason: 'READY',
};
const schema = JSON.parse(
  readFileSync(new URL('../schemas/v1.0/source-runtime-status.json', import.meta.url), 'utf8'),
);
const validate = new Ajv2020.default({ strict: true }).compile(schema);

test('runtime status canonical schema and parser agree on resource state, exact keys and pins', () => {
  const valid = [
    exited,
    ...['RUNNING', 'STOPPED', 'RECONCILIATION_REQUIRED'].map((state) => ({
      ...exited,
      state,
      resourcesReady: false,
      resourceReason: 'NOT_CHECKED',
    })),
    { ...exited, resourcesReady: false, resourceReason: 'MEMORY_LOW' },
    {
      ...exited,
      admissionConfigured: false,
      resourcesReady: false,
      resourceReason: 'NOT_CONFIGURED',
    },
  ];
  for (const value of valid) {
    assert.equal(validate(value), true);
    assert.deepEqual(parseSourceRuntimeStatus(value, request), value);
  }
  const invalid = [
    { ...exited, state: ['RUNNING'], resourcesReady: false, resourceReason: 'NOT_CHECKED' },
    { ...exited, resourceReason: ['MEMORY_LOW'], resourcesReady: false },
    { ...exited, resourcesReady: false },
    { ...exited, resourceReason: 'MEMORY_LOW' },
    { ...exited, admissionConfigured: false },
    { ...exited, state: 'STOPPED' },
    { ...exited, secret: 'forbidden' },
    { ...exited, sourceRevision: 0 },
    { ...exited, generationBinding: { ...binding, secret: 'forbidden' } },
  ];
  for (const value of invalid) {
    assert.equal(validate(value), false);
    assert.throws(() => parseSourceRuntimeStatus(value, request));
  }
  assert.throws(() => parseSourceRuntimeStatus({ ...exited, sourceRevision: 2 }, request));
  assert.throws(() =>
    parseSourceRuntimeStatus(
      { ...exited, generationBinding: { ...binding, workerGenerationId: binding.cameraId } },
      request,
    ),
  );
  for (const value of [
    { ...request, extra: true },
    { ...request, expectedRevision: 0 },
    { ...request, expectedRevision: Number.MAX_SAFE_INTEGER + 1 },
    { ...request, generationBinding: { ...binding, cameraId: 'invalid' } },
  ])
    assert.throws(() => parseSourceRuntimeStatusRequest(value));
});

test('guarded EXITED prepare canonical example rejects absent guard and foreign fields', () => {
  const guardedSchema = JSON.parse(
    readFileSync(
      new URL('../schemas/v1.0/source-runtime-exit-prepare.json', import.meta.url),
      'utf8',
    ),
  );
  const check = new Ajv2020.default({ strict: true }).compile(guardedSchema);
  const example = JSON.parse(
    readFileSync(
      new URL('../../examples/v1.0/source-runtime-exit-prepare.json', import.meta.url),
      'utf8',
    ),
  );
  assert.equal(check(example), true);
  assert.equal(check({ ...example, expectedRuntimeState: 'STOPPED' }), false);
  const missing = { ...example };
  delete missing.expectedRuntimeState;
  assert.equal(check(missing), false);
  assert.equal(check({ ...example, permission: 'allowed' }), false);
});

test('guarded running renewal prepare canonical example rejects absent guard and foreign fields', () => {
  const guardedSchema = JSON.parse(
    readFileSync(
      new URL('../schemas/v1.0/source-lease-renewal-prepare.json', import.meta.url),
      'utf8',
    ),
  );
  const check = new Ajv2020.default({ strict: true }).compile(guardedSchema);
  const example = JSON.parse(
    readFileSync(
      new URL('../../examples/v1.0/source-lease-renewal-prepare.json', import.meta.url),
      'utf8',
    ),
  );
  assert.equal(check(example), true);
  assert.equal(check({ ...example, expectedRuntimeState: 'STOPPED' }), false);
  assert.equal(check({ ...example, configuration: { mode: 'CAPTURE_ONLY' } }), true);
  assert.equal(check({ ...example, expectedRuntimeState: 'EXITED' }), false);
  assert.equal(check({ ...example, purpose: 'OTHER' }), false);
  const missing = { ...example };
  delete missing.expectedRuntimeState;
  assert.equal(check(missing), false);
  assert.equal(check({ ...example, permission: 'allowed' }), false);
});
