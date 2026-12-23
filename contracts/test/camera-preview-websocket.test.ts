import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  parseCameraPreviewWebSocketAuthentication,
  parseCameraPreviewWebSocketControl,
} from '../src/camera-preview-websocket.js';

test('preview WebSocket accepts only bounded explicit authentication versions', () => {
  for (const metadataVersion of [1, 2]) {
    const value = { type: 'authenticate', accessToken: 'opaque-token', metadataVersion };
    assert.deepEqual(parseCameraPreviewWebSocketAuthentication(JSON.stringify(value)), value);
  }
  const base = { type: 'authenticate', accessToken: 'token', metadataVersion: 1 };
  const live = { ...base, metadataVersion: 2, liveFace: true };
  assert.deepEqual(parseCameraPreviewWebSocketAuthentication(JSON.stringify(live)), live);
  for (const value of [
    { ...base, liveFace: true },
    { ...live, liveFace: false },
    { ...live, liveFace: 'true' },
    { ...live, extra: true },
    null,
    [],
    true,
    'token',
    {},
    { ...base, extra: true },
    { ...base, accessToken: '' },
    { ...base, accessToken: 'token\r\nsecret' },
    { ...base, accessToken: ' token' },
    { ...base, accessToken: 'a'.repeat(4097) },
    { ...base, metadataVersion: 0 },
    { ...base, metadataVersion: '1' },
    { ...base, type: 'ready' },
  ]) {
    assert.throws(
      () => parseCameraPreviewWebSocketAuthentication(JSON.stringify(value)),
      TypeError,
    );
  }
  assert.equal(
    parseCameraPreviewWebSocketAuthentication(
      JSON.stringify({ ...base, accessToken: 'a'.repeat(4096) }),
    ).accessToken.length,
    4096,
  );
});

test('preview WebSocket rejects malformed, duplicate and oversized control text', () => {
  for (const parse of [
    parseCameraPreviewWebSocketAuthentication,
    parseCameraPreviewWebSocketControl,
  ]) {
    for (const text of [
      '{',
      'null',
      '[]',
      '{"type":"authenticate","accessToken":"one","accessToken":"two","metadataVersion":1}',
      '{"type":"ready","metadataVersion":1,"metadataVersion":2}',
      ' '.repeat(8193),
      `{"padding":"${'é'.repeat(4096)}"}`,
    ])
      assert.throws(() => parse(text), TypeError);
  }
});

test('preview WebSocket enforces the control byte boundary on otherwise valid messages', () => {
  const valid = [
    [
      parseCameraPreviewWebSocketAuthentication,
      '{"type":"authenticate","accessToken":"token","metadataVersion":1}',
    ],
    [parseCameraPreviewWebSocketControl, '{"type":"ready","metadataVersion":1}'],
  ] as const;
  for (const [parse, raw] of valid) {
    assert.doesNotThrow(() => parse(raw.padEnd(8192)));
    assert.throws(() => parse(raw.padEnd(8193)), TypeError);
  }
});

test('preview WebSocket ready and error controls have exact safe shapes', () => {
  for (const metadataVersion of [1, 2]) {
    const ready = { type: 'ready', metadataVersion };
    assert.deepEqual(parseCameraPreviewWebSocketControl(JSON.stringify(ready)), ready);
  }
  for (const [status, code] of [
    [401, 'UNAUTHORIZED'],
    [403, 'FORBIDDEN'],
    [404, 'NOT_FOUND'],
    [429, 'RATE_LIMITED'],
    [503, 'UNAVAILABLE'],
  ] as const) {
    const error = { type: 'error', status, code };
    assert.deepEqual(parseCameraPreviewWebSocketControl(JSON.stringify(error)), error);
  }
  for (const value of [
    { type: 'ready', metadataVersion: 3 },
    { type: 'ready', metadataVersion: 1, token: 'secret' },
    { type: 'error', status: 403, code: 'UNAUTHORIZED' },
    { type: 'error', status: 500, code: 'INTERNAL' },
    { type: 'error', status: 503, code: 'UNAVAILABLE', message: 'driver credentials' },
    { type: 'authenticate', accessToken: 'token', metadataVersion: 1 },
    { type: 'media-frame' },
  ])
    assert.throws(() => parseCameraPreviewWebSocketControl(JSON.stringify(value)), TypeError);
});
