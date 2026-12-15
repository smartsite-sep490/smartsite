import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HttpFaceEnrollmentAdapter } from '../src/modules/workforce/identity/face-enrollment.adapter.js';

test('Face verification sends private templates only to the configured endpoint without redirects or caching', async (t) => {
  const signal = new AbortController().signal;
  let called = false;
  t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
    called = true;
    assert.equal(String(url), 'https://identity.example.test/v1/identity/verifications/synthetic');
    assert.equal(init.redirect, 'error');
    assert.equal(init.cache, 'no-store');
    assert.equal(init.signal?.aborted, false);
    const body = JSON.parse(init.body as string);
    assert.equal(body.signal, undefined);
    assert.deepEqual(body.templates, [
      { profileReferenceHash: 'a'.repeat(64), encryptedTemplate: 'x'.repeat(128) },
    ]);
    return Response.json({
      status: 'MATCHED',
      modelVersion: 'synthetic-v1',
      candidateProfileReference: 'synthetic-profile',
      scoreBand: 'HIGH',
    });
  });
  const adapter = new HttpFaceEnrollmentAdapter(
    'https://identity.example.test',
    'synthetic-service-token-not-a-secret',
  );
  const result = await adapter.verify({
    verificationId: 'synthetic',
    jpeg: Buffer.from([0xff, 0xd8, 0xff]),
    templates: [{ profileReferenceHash: 'a'.repeat(64), encryptedTemplate: 'x'.repeat(128) }],
    signal,
  });
  assert.equal(called, true);
  assert.equal(result.status, 'MATCHED');
});
