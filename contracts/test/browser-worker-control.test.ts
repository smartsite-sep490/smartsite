import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';

test('private browser worker handoff schema has strict nested boundaries and bounded credentials', () => {
  const ajv = new Ajv2020.default({ strict: true });
  addFormats.default(ajv);
  const validate = ajv.compile(
    JSON.parse(
      readFileSync(new URL('../schemas/v1/browser-worker-start.json', import.meta.url), 'utf8'),
    ),
  );
  const id = '11111111-1111-4111-8111-111111111111';
  const value = {
    cameraExternalId: 'synthetic',
    reader: { siteId: id, cameraId: id, leaseId: id, readerSecret: 'r'.repeat(43) },
    generation: {
      workerGenerationId: id,
      streamSessionId: id,
      secret: 'g'.repeat(43),
      expiresAt: '2030-01-01T00:01:00.000Z',
    },
  };
  assert.equal(validate(value), true);
  for (const invalid of [
    { ...value, command: 'untrusted' },
    { ...value, reader: { ...value.reader, backendUrl: 'https://untrusted.example' } },
    { ...value, generation: { ...value.generation, secret: 'short' } },
    { ...value, generation: { ...value.generation, expiresAt: 'tomorrow' } },
    { ...value, cameraExternalId: 'x'.repeat(129) },
  ])
    assert.equal(validate(invalid), false);
});
