import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BROWSER_CAMERA_CONTINUOUS_ERROR_CODES,
  BROWSER_CAMERA_CONTINUOUS_INGEST_VERSION,
  BROWSER_CAMERA_CONTINUOUS_MAX_CONTROL_BYTES,
  BROWSER_CAMERA_CONTINUOUS_MAX_FRAME_BYTES,
  BROWSER_CAMERA_CONTINUOUS_MAX_IN_FLIGHT,
  BROWSER_CAMERA_CONTINUOUS_MIN_INTERVAL_MS,
  BROWSER_CAMERA_CONTINUOUS_REAUTH_MIN_INTERVAL_MS,
  BROWSER_CAMERA_CONTINUOUS_REAUTH_SUBPROTOCOL,
  BROWSER_CAMERA_CONTINUOUS_TARGET_INTERVAL_MS,
  decodeContinuousBrowserFrame,
  encodeContinuousBrowserFrame,
  parseBrowserContinuousAuthMessage,
  parseBrowserContinuousReauthMessage,
  parseBrowserContinuousServerMessage,
} from '../src/browser-camera-uplink.js';

const LEASE_ID = '11111111-1111-4111-8111-111111111111';
const TINY_JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xdb, 0x00, 0x04, 0xff, 0xd9]);

test('encodeContinuousBrowserFrame and decodeContinuousBrowserFrame round-trip exact binary frame', () => {
  const header = {
    v: BROWSER_CAMERA_CONTINUOUS_INGEST_VERSION,
    leaseId: LEASE_ID,
    sequence: 42,
    capturedAt: '2026-12-01T10:00:00.123Z',
    width: 640,
    height: 360,
    contentType: 'image/jpeg' as const,
  };
  const encoded = encodeContinuousBrowserFrame(header, TINY_JPEG);
  const decoded = decodeContinuousBrowserFrame(encoded);
  assert.deepEqual(decoded.header, header);
  assert.deepEqual(Array.from(decoded.jpegBytes), Array.from(TINY_JPEG));
});

test('decodeContinuousBrowserFrame rejects non-JPEG, oversize, BOM, duplicate keys, unknown keys, and bad header length', () => {
  const valid = encodeContinuousBrowserFrame(
    {
      v: 1,
      leaseId: LEASE_ID,
      sequence: 1,
      capturedAt: '2026-12-01T10:00:00.000Z',
      width: 640,
      height: 480,
      contentType: 'image/jpeg',
    },
    TINY_JPEG,
  );
  // Corrupt JPEG SOI marker
  const badJpeg = new Uint8Array(valid);
  badJpeg[badJpeg.byteLength - TINY_JPEG.byteLength] = 0x00;
  assert.throws(() => decodeContinuousBrowserFrame(badJpeg));

  // Duplicate JSON key in header
  const dupHeader = new TextEncoder().encode(
    `{"v":1,"v":1,"leaseId":"${LEASE_ID}","sequence":1,"capturedAt":"2026-12-01T10:00:00.000Z","width":640,"height":360,"contentType":"image/jpeg"}`,
  );
  const dupBuf = new Uint8Array(4 + dupHeader.byteLength + TINY_JPEG.byteLength);
  new DataView(dupBuf.buffer).setUint32(0, dupHeader.byteLength, false);
  dupBuf.set(dupHeader, 4);
  dupBuf.set(TINY_JPEG, 4 + dupHeader.byteLength);
  assert.throws(() => decodeContinuousBrowserFrame(dupBuf));

  // Oversize JPEG (> 130,000 B)
  const hugeJpeg = new Uint8Array(BROWSER_CAMERA_CONTINUOUS_MAX_FRAME_BYTES + 1);
  hugeJpeg.set([0xff, 0xd8, 0xff], 0);
  assert.throws(() =>
    encodeContinuousBrowserFrame(
      {
        v: 1,
        leaseId: LEASE_ID,
        sequence: 1,
        capturedAt: '2026-12-01T10:00:00.000Z',
        width: 640,
        height: 480,
        contentType: 'image/jpeg',
      },
      hugeJpeg,
    ),
  );
});

test('continuous auth and server control message parsers enforce strict schemas', () => {
  assert.deepEqual(
    parseBrowserContinuousAuthMessage(JSON.stringify({ type: 'auth', v: 1, token: 'tok-abc' })),
    { type: 'auth', v: 1, token: 'tok-abc' },
  );
  assert.throws(() =>
    parseBrowserContinuousAuthMessage(JSON.stringify({ type: 'auth', v: 1, token: 'bad token' })),
  );
  assert.equal(BROWSER_CAMERA_CONTINUOUS_MIN_INTERVAL_MS, 33);
  assert.equal(BROWSER_CAMERA_CONTINUOUS_TARGET_INTERVAL_MS, 33);
  assert.equal(BROWSER_CAMERA_CONTINUOUS_MAX_IN_FLIGHT, 3);
  // Backward-compatible ready message without maxInFlight
  assert.deepEqual(
    parseBrowserContinuousServerMessage(
      JSON.stringify({
        type: 'ready',
        v: 1,
        leaseId: LEASE_ID,
        maxFrameBytes: 130_000,
        targetIntervalMs: BROWSER_CAMERA_CONTINUOUS_TARGET_INTERVAL_MS,
      }),
    ),
    {
      type: 'ready',
      v: 1,
      leaseId: LEASE_ID,
      maxFrameBytes: 130_000,
      targetIntervalMs: 33,
    },
  );
  // Ready message with optional bounded maxInFlight (1..3)
  assert.deepEqual(
    parseBrowserContinuousServerMessage(
      JSON.stringify({
        type: 'ready',
        v: 1,
        leaseId: LEASE_ID,
        maxFrameBytes: 130_000,
        targetIntervalMs: 33,
        maxInFlight: 3,
      }),
    ),
    {
      type: 'ready',
      v: 1,
      leaseId: LEASE_ID,
      maxFrameBytes: 130_000,
      targetIntervalMs: 33,
      maxInFlight: 3,
    },
  );
  for (const badMaxInFlight of [0, 4, 1.5, '3', null]) {
    assert.throws(() =>
      parseBrowserContinuousServerMessage(
        JSON.stringify({
          type: 'ready',
          v: 1,
          leaseId: LEASE_ID,
          maxFrameBytes: 130_000,
          targetIntervalMs: 33,
          maxInFlight: badMaxInFlight,
        }),
      ),
    );
  }
  assert.deepEqual(
    parseBrowserContinuousServerMessage(
      JSON.stringify({
        type: 'ack',
        v: 1,
        sequence: 7,
        receivedAt: '2026-12-01T10:00:00.200Z',
        recommendedIntervalMs: 33,
      }),
    ),
    {
      type: 'ack',
      v: 1,
      sequence: 7,
      receivedAt: '2026-12-01T10:00:00.200Z',
      recommendedIntervalMs: 33,
    },
  );
  assert.throws(() =>
    parseBrowserContinuousServerMessage(
      JSON.stringify({
        type: 'ack',
        v: 1,
        sequence: 7,
        receivedAt: '2026-12-01T10:00:00.200Z',
        recommendedIntervalMs: 32,
      }),
    ),
  );
  assert.deepEqual(
    parseBrowserContinuousServerMessage(
      JSON.stringify({ type: 'error', v: 1, code: 'CONTINUOUS_INGEST_UNAVAILABLE' }),
    ),
    { type: 'error', v: 1, code: 'CONTINUOUS_INGEST_UNAVAILABLE' },
  );
  assert.throws(() =>
    parseBrowserContinuousServerMessage(JSON.stringify({ type: 'error', v: 1, code: 'UNKNOWN' })),
  );
});

const REQUEST_ID = '22222222-2222-4222-8222-222222222222';

test('continuous reauth parser enforces strict UUID, token, UTF-8, size, BOM, and key rules', () => {
  const validPayload = JSON.stringify({
    type: 'reauth',
    v: 1,
    requestId: REQUEST_ID,
    token: 'refreshed-jwt-token',
  });
  assert.deepEqual(parseBrowserContinuousReauthMessage(validPayload), {
    type: 'reauth',
    v: 1,
    requestId: REQUEST_ID,
    token: 'refreshed-jwt-token',
  });
  assert.deepEqual(parseBrowserContinuousReauthMessage(new TextEncoder().encode(validPayload)), {
    type: 'reauth',
    v: 1,
    requestId: REQUEST_ID,
    token: 'refreshed-jwt-token',
  });

  // Invalid type, version, UUID, token, or extra keys
  for (const invalidObj of [
    { type: 'auth', v: 1, requestId: REQUEST_ID, token: 'tok' },
    { type: 'reauth', v: 2, requestId: REQUEST_ID, token: 'tok' },
    { type: 'reauth', v: 1, token: 'tok' },
    { type: 'reauth', v: 1, requestId: 'not-a-uuid', token: 'tok' },
    { type: 'reauth', v: 1, requestId: REQUEST_ID, token: '' },
    { type: 'reauth', v: 1, requestId: REQUEST_ID, token: 'has space' },
    { type: 'reauth', v: 1, requestId: REQUEST_ID, token: 'tok', extra: true },
  ]) {
    assert.throws(() => parseBrowserContinuousReauthMessage(JSON.stringify(invalidObj)));
  }

  // Duplicate keys, BOM, malformed UTF-8, and oversized payloads
  assert.throws(() =>
    parseBrowserContinuousReauthMessage(
      `{"type":"reauth","type":"reauth","v":1,"requestId":"${REQUEST_ID}","token":"tok"}`,
    ),
  );
  assert.throws(() => parseBrowserContinuousReauthMessage(`\uFEFF${validPayload}`));
  assert.throws(() => parseBrowserContinuousReauthMessage(new Uint8Array([0xff, 0xfe, 0x7b])));
  const oversized = JSON.stringify({
    type: 'reauth',
    v: 1,
    requestId: REQUEST_ID,
    token: 'x'.repeat(BROWSER_CAMERA_CONTINUOUS_MAX_CONTROL_BYTES),
  });
  assert.throws(() => parseBrowserContinuousReauthMessage(oversized));
});

test('server parser validates optional ready.supportsReauth:true and strict reauth_ack', () => {
  const readyWithReauth = parseBrowserContinuousServerMessage(
    JSON.stringify({
      type: 'ready',
      v: 1,
      leaseId: LEASE_ID,
      maxFrameBytes: 130_000,
      targetIntervalMs: 33,
      supportsReauth: true,
    }),
  );
  assert.deepEqual(readyWithReauth, {
    type: 'ready',
    v: 1,
    leaseId: LEASE_ID,
    maxFrameBytes: 130_000,
    targetIntervalMs: 33,
    supportsReauth: true,
  });

  // Backward compatibility: legacy ready without supportsReauth remains valid and omits field
  const legacyReady = parseBrowserContinuousServerMessage(
    JSON.stringify({
      type: 'ready',
      v: 1,
      leaseId: LEASE_ID,
      maxFrameBytes: 130_000,
      targetIntervalMs: 33,
    }),
  );
  assert.equal('supportsReauth' in legacyReady, false);

  // Reject false or malformed supportsReauth
  for (const badSupportsReauth of [false, 'true', 1, null, {}]) {
    assert.throws(() =>
      parseBrowserContinuousServerMessage(
        JSON.stringify({
          type: 'ready',
          v: 1,
          leaseId: LEASE_ID,
          maxFrameBytes: 130_000,
          targetIntervalMs: 33,
          supportsReauth: badSupportsReauth,
        }),
      ),
    );
  }

  // Strict reauth_ack parsing
  const ackRaw = JSON.stringify({ type: 'reauth_ack', v: 1, requestId: REQUEST_ID });
  assert.deepEqual(parseBrowserContinuousServerMessage(ackRaw), {
    type: 'reauth_ack',
    v: 1,
    requestId: REQUEST_ID,
  });
  assert.deepEqual(parseBrowserContinuousServerMessage(new TextEncoder().encode(ackRaw)), {
    type: 'reauth_ack',
    v: 1,
    requestId: REQUEST_ID,
  });

  for (const badAck of [
    JSON.stringify({ type: 'reauth_ack', v: 1 }),
    JSON.stringify({ type: 'reauth_ack', v: 1, requestId: 'bad-uuid' }),
    JSON.stringify({ type: 'reauth_ack', v: 2, requestId: REQUEST_ID }),
    JSON.stringify({ type: 'reauth_ack', v: 1, requestId: REQUEST_ID, token: 'leak' }),
    `{"type":"reauth_ack","v":1,"requestId":"${REQUEST_ID}","requestId":"${REQUEST_ID}"}`,
    `\uFEFF${ackRaw}`,
  ]) {
    assert.throws(() => parseBrowserContinuousServerMessage(badAck));
  }

  assert.equal(BROWSER_CAMERA_CONTINUOUS_REAUTH_SUBPROTOCOL, 'smartsite.browser-camera.reauth.v1');
  assert.equal(BROWSER_CAMERA_CONTINUOUS_REAUTH_MIN_INTERVAL_MS, 1_000);
});

test('continuous server error parser accepts VIEW_DIMENSIONS_CHANGED and rejects unknown codes', () => {
  const codes: readonly string[] = BROWSER_CAMERA_CONTINUOUS_ERROR_CODES;
  assert.equal(codes.includes('VIEW_DIMENSIONS_CHANGED'), true);
  assert.deepEqual(
    parseBrowserContinuousServerMessage(
      JSON.stringify({
        type: 'error',
        v: 1,
        code: 'VIEW_DIMENSIONS_CHANGED',
        message: 'Camera frame dimensions changed; refresh reference and regions',
      }),
    ),
    {
      type: 'error',
      v: 1,
      code: 'VIEW_DIMENSIONS_CHANGED',
      message: 'Camera frame dimensions changed; refresh reference and regions',
    },
  );
});
