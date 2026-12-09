import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  parseSafetyFaceDrainRequest,
  parseSafetyFaceDrainResponse,
} from '../src/safety-face-worker.js';

const request = {
  schemaVersion: '1.0.0',
  siteId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  context: {
    schemaVersion: '1.0.0',
    cameraId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
    workerGenerationId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    streamSessionId: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
    configurationVersion: 1,
    bundleSha256: 'a'.repeat(64),
    viewRevision: 1,
    receiptCommandId: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
    sourceKind: 'LIVE',
  },
};
test('automatic Face drain accepts only exact LIVE generation context, without caller-controlled worker identity', () => {
  assert.deepEqual(parseSafetyFaceDrainRequest(request), request);
  for (const input of [
    null,
    {},
    { ...request, workerId: request.siteId },
    { ...request, siteId: 'invalid' },
    { ...request, context: { ...request.context, sourceKind: 'REPLAY' } },
    { ...request, context: { ...request.context, secret: 'not-in-body' } },
  ])
    assert.equal(parseSafetyFaceDrainRequest(input), null);
});
test('drain response exposes no personal data and reports at most one job per request', () => {
  for (const state of ['DISABLED', 'IDLE', 'BUSY', 'PROCESSED']) {
    const response = { schemaVersion: '1.0.0', state, processed: state === 'PROCESSED' ? 1 : 0 };
    assert.deepEqual(parseSafetyFaceDrainResponse(response), response);
    assert.equal(parseSafetyFaceDrainResponse({ ...response, workerId: request.siteId }), null);
    assert.equal(parseSafetyFaceDrainResponse({ ...response, processed: 2 }), null);
    assert.equal(
      parseSafetyFaceDrainResponse({ ...response, processed: 1 - response.processed }),
      null,
    );
  }
});
