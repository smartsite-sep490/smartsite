import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'node:test';
import Ajv2020 from 'ajv/dist/2020.js';
import {
  TRACKED_FRAME_PENDING_REASONS,
  TRACKED_FRAME_REVIEW_ONLY_REASONS,
  parseTrackedPartDeliveryResponse,
} from '../src/tracked-part-delivery.js';

function artifact(path: string) {
  const local = new URL('../' + path, import.meta.url);
  return JSON.parse(
    readFileSync(existsSync(local) ? local : new URL('../../' + path, import.meta.url), 'utf8'),
  );
}

test('tracked part delivery response schema and parser accept canonical outcomes and fail closed on drift', () => {
  const validate = new Ajv2020.default({ strict: true }).compile(
    artifact('schemas/v1/tracked-part-delivery-response.json'),
  );
  const examples = artifact('examples/v1/tracked-part-delivery-responses.json') as Record<
    string,
    unknown
  >;

  assert.deepEqual(Object.keys(examples).sort(), [
    'pendingParts',
    'pendingSourceGap',
    'reviewOnlySourceReviewOnly',
    'sealed',
  ]);

  for (const [name, sample] of Object.entries(examples)) {
    assert.equal(validate(sample), true, `schema must accept example ${name}`);
    const parsed = parseTrackedPartDeliveryResponse(sample);
    assert.deepEqual(parsed, sample, `parser must accept example ${name}`);
  }

  const sealed = structuredClone(examples.sealed) as Record<string, unknown>;
  const pendingParts = structuredClone(examples.pendingParts) as Record<string, unknown>;
  const pendingSourceGap = structuredClone(examples.pendingSourceGap) as Record<string, unknown>;
  const reviewOnly = structuredClone(examples.reviewOnlySourceReviewOnly) as Record<
    string,
    unknown
  >;

  // Confirm every allowlisted pending and review-only reason is accepted and disjoint.
  for (const reason of TRACKED_FRAME_PENDING_REASONS) {
    assert.equal(
      (TRACKED_FRAME_REVIEW_ONLY_REASONS as readonly string[]).includes(reason),
      false,
      `pending reason ${reason} must not overlap review-only reasons`,
    );
    const candidate = { ...pendingParts, frame: { status: 'PENDING', reason } };
    assert.equal(validate(candidate), true);
    assert.deepEqual(parseTrackedPartDeliveryResponse(candidate), candidate);
  }
  for (const reason of TRACKED_FRAME_REVIEW_ONLY_REASONS) {
    const candidate = { ...reviewOnly, frame: { status: 'REVIEW_ONLY', reason } };
    assert.equal(validate(candidate), true);
    assert.deepEqual(parseTrackedPartDeliveryResponse(candidate), candidate);
  }

  const sealedFrame = sealed.frame as { status: 'SEALED'; result: Record<string, unknown> };
  const receipt = sealed.receipt as Record<string, unknown>;

  const schemaInvalid = [
    { ...sealed, schemaVersion: '1.1.0' },
    { ...sealed, kind: 'TRACKED_FRAME_CHECKED' },
    { ...sealed, allowed: true },
    { ...sealed, zoneId: '11111111-1111-4111-8111-111111111111' },
    { ...sealed, workerId: '22222222-2222-4222-8222-222222222222' },
    { ...sealed, receipt: { ...receipt, kind: 'EVIDENCE_STORED' } },
    { ...sealed, receipt: { ...receipt, eventId: 'A1111111-1111-4111-8111-111111111111' } },
    { ...sealed, receipt: { ...receipt, payloadHash: 'a'.repeat(63) } },
    { ...sealed, receipt: { ...receipt, bindingHash: 'B'.repeat(64) } },
    { ...sealed, receipt: { ...receipt, allowed: true } },
    { ...sealed, frame: { status: 'SEALED' } },
    { ...sealed, frame: { ...sealedFrame, reason: 'PENDING_PARTS' } },
    {
      ...sealed,
      frame: { status: 'SEALED', result: { ...sealedFrame.result, kind: 'RAW_STORED' } },
    },
    {
      ...sealed,
      frame: { status: 'SEALED', result: { ...sealedFrame.result, allowed: true } },
    },
    {
      ...sealed,
      frame: { status: 'SEALED', result: { ...sealedFrame.result, sequenceNumber: '01' } },
    },
    {
      ...sealed,
      frame: {
        status: 'SEALED',
        result: {
          ...sealedFrame.result,
          subjects: [
            {
              segmentId: '55555555-5555-4555-8555-555555555555',
              eventId: '11111111-1111-4111-8111-111111111111',
              personObservationIndex: -1,
            },
          ],
        },
      },
    },
    {
      ...sealed,
      frame: {
        status: 'SEALED',
        result: {
          ...sealedFrame.result,
          retiredSegmentIds: ['A6666666-6666-4666-8666-666666666666'],
        },
      },
    },
    {
      ...pendingSourceGap,
      frame: { status: 'PENDING', reason: 'SOURCE_GAP', result: sealedFrame.result },
    },
    { ...pendingSourceGap, frame: { status: 'PENDING', reason: 'SOURCE_REVIEW_ONLY' } },
    { ...pendingSourceGap, frame: { status: 'PENDING', reason: 'UNSPECIFIED' } },
    {
      ...reviewOnly,
      frame: { status: 'REVIEW_ONLY', reason: 'SOURCE_REVIEW_ONLY', result: sealedFrame.result },
    },
    { ...reviewOnly, frame: { status: 'REVIEW_ONLY', reason: 'SOURCE_GAP' } },
    { ...reviewOnly, frame: { status: 'REVIEW_ONLY', reason: 'UNSPECIFIED' } },
  ];

  for (const invalid of schemaInvalid) {
    assert.equal(validate(invalid), false, `schema must reject ${JSON.stringify(invalid)}`);
    assert.equal(
      parseTrackedPartDeliveryResponse(invalid),
      null,
      `parser must reject ${JSON.stringify(invalid)}`,
    );
  }

  // uint64 overflow is rejected by the runtime parser as well as non-object primitives.
  const overflowSequence = {
    ...sealed,
    frame: {
      status: 'SEALED',
      result: { ...sealedFrame.result, sequenceNumber: '18446744073709551616' },
    },
  };
  assert.equal(parseTrackedPartDeliveryResponse(overflowSequence), null);
  for (const primitive of [null, undefined, 'SEALED', 200, []])
    assert.equal(parseTrackedPartDeliveryResponse(primitive), null);
});
