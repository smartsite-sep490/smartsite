import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  parseCameraOverlayV2Frame,
  type CameraMediaFrame,
  type CameraOverlayV2Frame,
} from '@smartsite/contracts/camera-preview';
import * as bufferApi from '../src/modules/cameras/camera-v2-pair-buffer.js';

const now = Date.parse('2026-12-05T00:00:00Z');
const session = '11111111-1111-4111-8111-111111111111';
const raw = (seq: number): CameraMediaFrame => ({
  type: 'media-frame',
  mediaVersion: 1,
  cameraExternalId: 'cam-1',
  sessionId: session,
  sequenceNumber: String(seq),
  capturedAt: new Date(now + seq).toISOString(),
  width: 640,
  height: 360,
  imageDataUrl: 'data:image/jpeg;base64,/9j/2Q==',
});
const tracked = (seq: number): CameraOverlayV2Frame => ({
  type: 'overlay-metadata',
  overlayVersion: 2,
  overlayStage: 'TRACKED_ANALYSIS',
  sourceKind: 'LIVE',
  cameraExternalId: 'cam-1',
  sessionId: session,
  sequenceNumber: String(seq),
  capturedAt: raw(seq).capturedAt,
  width: 1280,
  height: 720,
  zonePolygons: [],
  detections: [],
  zoneDetections: [],
});
const preview = (seq: number): CameraOverlayV2Frame => {
  const base: Record<string, unknown> = { ...tracked(seq) };
  delete base.detections;
  delete base.zoneDetections;
  return parseCameraOverlayV2Frame({
    ...base,
    overlayStage: 'PRELIMINARY_OBJECT_PREVIEW',
    modelObjects: {
      modelFamily: 'yolo11s',
      experimental: true,
      scope: 'OBJECT_DETECTION_ONLY',
      artifactId: 'fake',
      artifactSha256: 'a'.repeat(64),
      detections: [],
    },
  });
};

test('v2 emits an exact retained pair and preserves late tracked summary without raw regression', () => {
  const buffer = new bufferApi.CameraV2PairBuffer('cam-1');
  buffer.offer(raw(1), now + 10);
  buffer.offer(raw(5), now + 10);
  buffer.offer(preview(5), now + 10);
  assert.deepEqual(buffer.take(now + 10), [raw(5), preview(5)]);
  buffer.offer(tracked(1), now + 10);
  assert.deepEqual(buffer.take(now + 10), [tracked(1)]);
  buffer.offer(tracked(5), now + 10);
  assert.deepEqual(buffer.take(now + 10), [tracked(5)]);
  assert.equal(buffer.take(now + 10), undefined);
});

test('v2 rejects wrong raw identity/aspect, same-stage replay and retired sessions', () => {
  const buffer = new bufferApi.CameraV2PairBuffer('cam-1');
  buffer.offer(raw(1), now + 10);
  assert.throws(() => buffer.offer({ ...tracked(1), capturedAt: raw(2).capturedAt }, now + 10));
  assert.throws(() => buffer.offer({ ...tracked(1), width: 640, height: 480 }, now + 10));
  assert.throws(() => buffer.offer({ ...tracked(1), width: 640, height: 361 }, now + 10));
  assert.throws(() => buffer.offer({ ...tracked(1), cameraExternalId: 'other' }, now + 10));
  buffer.offer(tracked(1), now + 10);
  assert.throws(() => buffer.offer(tracked(1), now + 10));
  buffer.offer({ ...raw(2), sessionId: '22222222-2222-4222-8222-222222222222' }, now + 10);
  assert.throws(() => buffer.offer(raw(3), now + 10));
  assert.throws(() => buffer.offer(tracked(1), now + 10));
});

test('v2 preserves a short raw burst for tracked results arriving after the burst', () => {
  const buffer = new bufferApi.CameraV2PairBuffer('cam-1');
  buffer.offer(raw(1), now + 5);
  assert.deepEqual(buffer.take(now + 5), [raw(1)]);
  for (const seq of [2, 3, 4]) buffer.offer(raw(seq), now + 140);
  const delivered = [buffer.take(now + 140), buffer.take(now + 150), buffer.take(now + 160)];
  buffer.offer(tracked(2), now + 180);
  assert.deepEqual(delivered, [[raw(2)], [raw(3)], [raw(4)]]);
  assert.deepEqual(buffer.take(now + 180), [tracked(2)]);
  assert.equal(buffer.take(now + 180), undefined);
  assert.equal(buffer.retainedBytes, 0);
});

test('v2 keeps the leading JPEG of a five-frame authorization burst but jumps live under continued pressure', () => {
  const buffer = new bufferApi.CameraV2PairBuffer('cam-1');
  buffer.offer(raw(772), now + 780);
  assert.deepEqual(buffer.take(now + 780), [raw(772)]);
  for (let seq = 773; seq <= 777; seq++) buffer.offer(raw(seq), now + 1090);
  assert.deepEqual(buffer.take(now + 1090), [raw(773)]);
  buffer.offer(raw(778), now + 1100);
  assert.deepEqual(buffer.take(now + 1100), [raw(778)]);
  buffer.offer(tracked(773), now + 1140);
  assert.deepEqual(buffer.take(now + 1140), [tracked(773)]);
  assert.equal(buffer.take(now + 1140), undefined);
  for (let seq = 779; seq <= 783; seq++) buffer.offer(raw(seq), now + 1220);
  assert.deepEqual(buffer.take(now + 1220), [raw(783)]);
});

test('v2 preserves a fresh penultimate JPEG after one leading rescue without draining the burst', () => {
  const buffer = new bufferApi.CameraV2PairBuffer('cam-1');
  buffer.offer(raw(1), now + 5);
  assert.deepEqual(buffer.take(now + 5), [raw(1)]);
  for (let seq = 2; seq <= 6; seq++)
    buffer.offer({ ...raw(1 + (seq - 1) * 67), sequenceNumber: String(seq) }, now + 370);
  assert.equal(buffer.take(now + 370)?.[0].sequenceNumber, '2');
  buffer.offer({ ...raw(403), sequenceNumber: '7' }, now + 418);
  assert.equal(buffer.take(now + 418)?.[0].sequenceNumber, '6');
  assert.equal(buffer.take(now + 419)?.[0].sequenceNumber, '7');
  const late = { ...tracked(336), sequenceNumber: '6' };
  buffer.offer(late, now + 700);
  assert.deepEqual(buffer.take(now + 700), [late]);
  assert.equal(buffer.take(now + 701), undefined);
});
test('v2 skips backlog for a slow viewer and never replays skipped pixels', () => {
  const buffer = new bufferApi.CameraV2PairBuffer('cam-1');
  for (let seq = 1; seq <= 8; seq++) buffer.offer(raw(seq), now + 20);
  assert.deepEqual(buffer.take(now + 20), [raw(8)]);
  buffer.offer(raw(9), now + 25);
  buffer.offer(raw(10), now + 30);
  assert.deepEqual(buffer.take(now + 400), [raw(10)]);
  buffer.offer(tracked(9), now + 410);
  assert.deepEqual(buffer.take(now + 410), [tracked(9)]);
  assert.equal(buffer.take(now + 410), undefined);
});

test('v2 bounds retained JPEGs and never emits a stale pair', () => {
  const buffer = new bufferApi.CameraV2PairBuffer('cam-1');
  for (let seq = 1; seq <= 100; seq += 1) buffer.offer(raw(seq), now + 100);
  assert.ok(buffer.retainedFrameCount <= 16);
  assert.ok(buffer.retainedBytes <= 2 * 1024 * 1024);
  buffer.offer(tracked(100), now + 100);
  assert.equal(buffer.take(now + 2200), undefined);
});

test('v2 never lets old preliminary replace a tracked same-frame result', () => {
  const buffer = new bufferApi.CameraV2PairBuffer('cam-1');
  buffer.offer(raw(1), now + 10);
  buffer.offer(tracked(1), now + 10);
  assert.deepEqual(buffer.take(now + 10), [raw(1), tracked(1)]);
  buffer.offer(preview(1), now + 10);
  assert.equal(buffer.take(now + 10), undefined);
});

test('v2 preserves microsecond identity and rejects per-stage capture-time regression', () => {
  const buffer = new bufferApi.CameraV2PairBuffer('cam-1');
  const first = { ...raw(1), capturedAt: '2026-12-05T00:00:00.001999Z' };
  buffer.offer(first, now + 10);
  assert.throws(() =>
    buffer.offer({ ...tracked(1), capturedAt: '2026-12-05T00:00:00.001998Z' }, now + 10),
  );
  buffer.offer({ ...tracked(1), capturedAt: first.capturedAt }, now + 10);
  assert.throws(() =>
    buffer.offer({ ...raw(2), capturedAt: '2026-12-05T00:00:00.001998Z' }, now + 10),
  );
});

test('v2 byte bound applies before count bound and caller mutation cannot change retained identity', () => {
  const buffer = new bufferApi.CameraV2PairBuffer('cam-1');
  const first = raw(1);
  buffer.offer(first, now + 100);
  first.capturedAt = raw(99).capturedAt;
  buffer.offer(tracked(1), now + 100);
  assert.equal(buffer.take(now + 100)?.[0]?.capturedAt, raw(1).capturedAt);
  for (let seq = 2; seq <= 30; seq += 1) {
    buffer.offer(
      { ...raw(seq), imageDataUrl: 'data:image/jpeg;base64,' + 'A'.repeat(160000) },
      now + 100,
    );
  }
  assert.ok(buffer.retainedFrameCount < 16);
  assert.ok(buffer.retainedBytes <= 2 * 1024 * 1024);
});

test('v2 sends a newer raw before an evicted tracked summary at startup and after session replacement', () => {
  const buffer = new bufferApi.CameraV2PairBuffer('cam-1');
  for (const sessionId of [session, '22222222-2222-4222-8222-222222222222']) {
    for (let seq = 1; seq <= 25; seq += 1) buffer.offer({ ...raw(seq), sessionId }, now + 100);
    const summary = { ...tracked(1), sessionId };
    buffer.offer(summary, now + 100);
    assert.deepEqual(buffer.take(now + 100), [{ ...raw(25), sessionId }]);
    assert.deepEqual(buffer.take(now + 100), [summary]);
    assert.equal(buffer.take(now + 100), undefined);
  }
});

test('v2 keeps the exact head of a delayed three-frame burst for late person analysis', () => {
  const buffer = new bufferApi.CameraV2PairBuffer('cam-1');
  buffer.offer(raw(1), now + 2);
  buffer.take(now + 2);
  for (const seq of [68, 135, 202])
    buffer.offer({ ...raw(seq), sequenceNumber: String(1 + (seq - 1) / 67) }, now + 365);
  assert.equal(buffer.take(now + 365)?.[0].sequenceNumber, '2');
  const late = { ...tracked(68), sequenceNumber: '2' };
  buffer.offer(late, now + 400);
  assert.deepEqual(buffer.take(now + 400), [late]);
  assert.equal(buffer.take(now + 402)?.[0].sequenceNumber, '4');
});

test('v2 preserves a fresh runner-up across a six-frame jump but catches up on repeated stalls', () => {
  const buffer = new bufferApi.CameraV2PairBuffer('cam-1');
  const send = (seq: number) =>
    buffer.offer({ ...raw(seq * 67), sequenceNumber: String(seq) }, now + seq * 67);
  send(1);
  buffer.take(now + 67);
  for (let i = 2; i <= 7; i++) send(i);
  assert.equal(buffer.take(now + 500)?.[0].sequenceNumber, '6');
  const late = { ...tracked(402), sequenceNumber: '6' };
  buffer.offer(late, now + 530);
  assert.deepEqual(buffer.take(now + 530), [late]);
  for (let i = 8; i <= 12; i++) send(i);
  assert.equal(buffer.take(now + 850)?.[0].sequenceNumber, '12');
});

test('v2 does not let a newer preview evict the middle JPEG of a bounded live batch', () => {
  for (const withPreview of [true, false])
    for (const [gap, offset] of [
      [5, 2],
      [3, 2],
      [2, 1],
      [4, 3],
      [3, 1],
    ] as const) {
      const buffer = new bufferApi.CameraV2PairBuffer('cam-1');
      buffer.offer(raw(1), now + 1);
      buffer.take(now + 1);
      const end = gap * 67 + 1;
      for (let i = 1; i <= gap; i++)
        buffer.offer({ ...raw(i * 67 + 1), sequenceNumber: String(i + 1) }, now + end);
      if (withPreview)
        buffer.offer({ ...preview(end), sequenceNumber: String(gap + 1) }, now + end);
      const delivered = [];
      for (let i = 0; i < gap; i++) {
        const packet = buffer.take(now + end + 10 * i)?.[0];
        if (packet?.type === 'media-frame') delivered.push(Number(packet.sequenceNumber));
      }
      const analysis = { ...tracked(offset * 67 + 1), sequenceNumber: String(offset + 1) };
      buffer.offer(analysis, now + end + 100);
      assert.deepEqual(buffer.take(now + end + 100), [analysis]);
      assert.ok(delivered.includes(offset + 1));
      assert.deepEqual(
        delivered,
        Array.from({ length: gap }, (_, i) => i + 2),
      );
    }
});

test('v2 retains one recent runner-up on an eight-frame gap without draining repeated stalls', () => {
  for (const count of [7, 8, 9]) {
    const buffer = new bufferApi.CameraV2PairBuffer('cam-1');
    const send = (seq: number) =>
      buffer.offer({ ...raw(seq * 67), sequenceNumber: String(seq) }, now + seq * 67);
    send(1);
    buffer.take(now + 67);
    for (let i = 2; i <= count + 1; i++) send(i);
    assert.equal(
      buffer.take(now + (count + 1) * 67)?.[0].sequenceNumber,
      String(count > 8 ? count + 1 : count),
    );
    for (let i = count + 2; i <= count + 8; i++) send(i);
    assert.equal(buffer.take(now + (count + 8) * 67)?.[0].sequenceNumber, String(count + 8));
  }
});

test('established stream drains short transport stalls while delivery is catching up', () => {
  for (const count of [3, 5, 6, 7, 11]) {
    const buffer = new bufferApi.CameraV2PairBuffer('cam-1');
    const frame = (n: number) => ({ ...raw(n * 67), sequenceNumber: String(n) });
    for (let n = 1; n <= 3; n++) {
      buffer.offer(frame(n), now + n * 67);
      buffer.take(now + n * 67);
    }
    const at = now + (count + 3) * 67 + 270;
    for (let n = 4; n <= count + 3; n++) buffer.offer(frame(n), at);
    buffer.offer({ ...preview((count + 3) * 67), sequenceNumber: String(count + 3) }, at);
    for (let i = 0; i < count; i++) {
      assert.equal(buffer.take(at + i * 15)?.[0].sequenceNumber, String(i + 4));
      if (i === 1) buffer.offer(frame(count + 4), at + 20);
    }
    assert.ok(buffer.retainedFrameCount <= 1);
  }
});

test('a slow viewer cannot keep draining old frames after a second stall', () => {
  const buffer = new bufferApi.CameraV2PairBuffer('cam-1');
  for (let n = 1; n <= 14; n++) {
    buffer.offer({ ...raw(n * 67), sequenceNumber: String(n) }, now + n * 67);
    if (n <= 3) buffer.take(now + n * 67);
  }
  assert.equal(buffer.take(now + 950)?.[0].sequenceNumber, '4');
  assert.equal(buffer.take(now + 1250)?.[0].sequenceNumber, '14');
});

test('v2 keeps draining ordered JPEGs after an exact tracked pair skips one frame in a burst', () => {
  const buffer = new bufferApi.CameraV2PairBuffer('cam-1');
  const frame = (n: number) => ({ ...raw(n * 67), sequenceNumber: String(n) });
  for (let n = 1; n <= 3; n++) {
    buffer.offer(frame(n), now + n * 67);
    buffer.take(now + n * 67);
  }
  const at = now + 800;
  for (let n = 4; n <= 11; n++) buffer.offer(frame(n), at);
  const tracked5 = { ...tracked(5 * 67), sequenceNumber: '5' };
  const preview11 = { ...preview(11 * 67), sequenceNumber: '11' };
  buffer.offer(tracked5, at);
  buffer.offer(preview11, at);

  assert.deepEqual(buffer.take(at), [frame(5), tracked5]);

  const delivered: number[] = [];
  for (let i = 0; i < 6; i++) {
    const emission = buffer.take(at + (i + 1) * 15);
    if (emission?.[0]?.type === 'media-frame') {
      delivered.push(Number(emission[0].sequenceNumber));
    }
  }
  assert.deepEqual(delivered, [6, 7, 8, 9, 10, 11]);

  const late7 = { ...tracked(7 * 67), sequenceNumber: '7' };
  buffer.offer(late7, at + 110);
  assert.deepEqual(buffer.take(at + 110), [late7]);
  assert.equal(buffer.retainedFrameCount, 0);
});

test('v2 does not abandon ordered drain when a late tracked summary arrives mid-drain', () => {
  const buffer = new bufferApi.CameraV2PairBuffer('cam-1');
  const frame = (n: number) => ({ ...raw(n * 67), sequenceNumber: String(n) });
  for (let n = 1; n <= 3; n++) {
    buffer.offer(frame(n), now + n * 67);
    buffer.take(now + n * 67);
  }
  for (let n = 4; n <= 9; n++) buffer.offer(frame(n), now + 650);
  assert.deepEqual(buffer.take(now + 650), [frame(4)]);

  const late4 = { ...tracked(4 * 67), sequenceNumber: '4' };
  buffer.offer(late4, now + 680);
  assert.deepEqual(buffer.take(now + 690), [late4]);

  const delivered: number[] = [];
  for (let i = 0; i < 5; i++) {
    const emission = buffer.take(now + 730 + i * 40);
    if (emission?.[0]?.type === 'media-frame') {
      delivered.push(Number(emission[0].sequenceNumber));
    }
  }
  assert.deepEqual(delivered, [5, 6, 7, 8, 9]);

  const late6 = { ...tracked(6 * 67), sequenceNumber: '6' };
  buffer.offer(late6, now + 920);
  assert.deepEqual(buffer.take(now + 920), [late6]);
  assert.equal(buffer.retainedFrameCount, 0);
});

test('v2 discards expired exact metadata without disconnecting the next live frame', () => {
  const buffer = new bufferApi.CameraV2PairBuffer('cam-1');
  buffer.offer(raw(1), now + 1);
  buffer.take(now + 1);
  buffer.offer(raw(2001), now + 2001);
  assert.throws(() => buffer.offer({ ...tracked(1), width: 777 }, now + 2001));
  assert.throws(() => buffer.offer({ ...tracked(1), cameraExternalId: 'other' }, now + 2001));
  buffer.offer(tracked(1), now + 2001);
  assert.throws(() => buffer.offer(tracked(1), now + 2001));
  buffer.offer(tracked(2001), now + 2002);
  assert.deepEqual(buffer.take(now + 2003), [raw(2001), tracked(2001)]);
  assert.equal(buffer.take(now + 2004), undefined);
});

test('v2 avoids skipping a contiguous JPEG between recent tracked frames across non-established and single-slip bursts', () => {
  const frameAt = (seq: number, capOffsetMs: number) => ({
    ...raw(capOffsetMs),
    sequenceNumber: String(seq),
  });
  const trackedAt = (seq: number, capOffsetMs: number) => ({
    ...tracked(capOffsetMs),
    sequenceNumber: String(seq),
  });
  const previewAt = (seq: number, capOffsetMs: number) => ({
    ...preview(capOffsetMs),
    sequenceNumber: String(seq),
  });

  // Sub-case A: post-skip non-established burst (2522 between 2519 age 606ms and 2523 age 502ms;
  // tracked 2522 arrives at age 815ms, 237ms after 2523).
  const postSkip = new bufferApi.CameraV2PairBuffer('cam-1');
  postSkip.offer(frameAt(2516, 772), now + 1000);
  postSkip.take(now + 1000);
  postSkip.offer(frameAt(2517, 848), now + 1076);
  postSkip.take(now + 1076);
  postSkip.offer(frameAt(2518, 924), now + 1606);
  postSkip.offer(frameAt(2519, 1000), now + 1606);
  postSkip.offer(trackedAt(2519, 1000), now + 1606);
  assert.deepEqual(postSkip.take(now + 1606), [frameAt(2519, 1000), trackedAt(2519, 1000)]);

  for (const [seq, cap] of [
    [2520, 1076],
    [2521, 1152],
    [2522, 1228],
    [2523, 1304],
  ] as const) {
    postSkip.offer(frameAt(seq, cap), now + 1806);
  }
  postSkip.offer(previewAt(2523, 1304), now + 1806);

  const postSkipEmissions = [
    postSkip.take(now + 1806),
    postSkip.take(now + 1816),
    postSkip.take(now + 1826),
    postSkip.take(now + 1836),
  ];
  assert.deepEqual(postSkipEmissions, [
    [frameAt(2520, 1076)],
    [frameAt(2521, 1152)],
    [frameAt(2522, 1228)],
    [frameAt(2523, 1304), previewAt(2523, 1304)],
  ]);
  postSkip.offer(trackedAt(2522, 1228), now + 2043);
  assert.deepEqual(postSkip.take(now + 2043), [trackedAt(2522, 1228)]);
  assert.equal(postSkip.take(now + 2043), undefined);

  // Sub-case B: mid-drain single brief slip with the same measured ages.
  const midDrain = new bufferApi.CameraV2PairBuffer('cam-1');
  midDrain.offer(frameAt(2516, 772), now + 1000);
  midDrain.take(now + 1000);
  midDrain.offer(frameAt(2517, 848), now + 1076);
  midDrain.take(now + 1076);
  midDrain.offer(frameAt(2518, 924), now + 1152);
  midDrain.take(now + 1152);
  midDrain.offer(trackedAt(2518, 924), now + 1200);
  assert.deepEqual(midDrain.take(now + 1200), [trackedAt(2518, 924)]);

  for (const [seq, cap] of [
    [2519, 1000],
    [2520, 1076],
    [2521, 1152],
  ] as const) {
    midDrain.offer(frameAt(seq, cap), now + 1606);
  }
  assert.deepEqual(midDrain.take(now + 1606), [frameAt(2519, 1000)]);

  midDrain.offer(frameAt(2522, 1228), now + 1806);
  midDrain.offer(frameAt(2523, 1304), now + 1806);
  const midDrainDelivered = [
    midDrain.take(now + 1806),
    midDrain.take(now + 1816),
    midDrain.take(now + 1826),
    midDrain.take(now + 1836),
  ];
  assert.deepEqual(midDrainDelivered, [
    [frameAt(2520, 1076)],
    [frameAt(2521, 1152)],
    [frameAt(2522, 1228)],
    [frameAt(2523, 1304)],
  ]);
  midDrain.offer(trackedAt(2522, 1228), now + 2043);
  assert.deepEqual(midDrain.take(now + 2043), [trackedAt(2522, 1228)]);
  assert.equal(midDrain.take(now + 2043), undefined);
});

test('v2 preserves a contiguous JPEG across a five-frame burst near a recent tracked pair (2594 timing)', () => {
  const frameAt = (seq: number, capOffsetMs: number) => ({
    ...raw(capOffsetMs),
    sequenceNumber: String(seq),
  });
  const trackedAt = (seq: number, capOffsetMs: number) => ({
    ...tracked(capOffsetMs),
    sequenceNumber: String(seq),
  });

  // 2594 between 2593 (age 645ms) and 2598 (age 468ms); tracked 2594 arrives at age 1189ms, 452ms after 2598.
  const buffer = new bufferApi.CameraV2PairBuffer('cam-1');
  buffer.offer(frameAt(2590, 799), now + 1000);
  buffer.take(now + 1000);
  buffer.offer(frameAt(2591, 866), now + 1067);
  buffer.take(now + 1067);
  buffer.offer(frameAt(2592, 933), now + 1645);
  buffer.offer(frameAt(2593, 1000), now + 1645);
  buffer.offer(trackedAt(2593, 1000), now + 1645);
  assert.deepEqual(buffer.take(now + 1645), [frameAt(2593, 1000), trackedAt(2593, 1000)]);

  for (const [seq, cap] of [
    [2594, 1067],
    [2595, 1134],
    [2596, 1201],
    [2597, 1268],
    [2598, 1336],
  ] as const) {
    buffer.offer(frameAt(seq, cap), now + 1804);
  }
  const delivered = [
    buffer.take(now + 1804),
    buffer.take(now + 1814),
    buffer.take(now + 1824),
    buffer.take(now + 1834),
    buffer.take(now + 1844),
  ];
  assert.deepEqual(delivered, [
    [frameAt(2594, 1067)],
    [frameAt(2595, 1134)],
    [frameAt(2596, 1201)],
    [frameAt(2597, 1268)],
    [frameAt(2598, 1336)],
  ]);

  buffer.offer(trackedAt(2594, 1067), now + 2256);
  assert.deepEqual(buffer.take(now + 2256), [trackedAt(2594, 1067)]);
  assert.equal(buffer.take(now + 2256), undefined);
});

test('v2 bounds tracked recovery to tracked evidence, one slip, drain continuity, and the 2s TTL', () => {
  const frameAt = (seq: number, capOffsetMs: number) => ({
    ...raw(capOffsetMs),
    sequenceNumber: String(seq),
  });
  const trackedAt = (seq: number, capOffsetMs: number) => ({
    ...tracked(capOffsetMs),
    sequenceNumber: String(seq),
  });
  const previewAt = (seq: number, capOffsetMs: number) => ({
    ...preview(capOffsetMs),
    sequenceNumber: String(seq),
  });

  // 1. Drain continuity survives a tracked pair skipping a frame even while established is false.
  const continued = new bufferApi.CameraV2PairBuffer('cam-1');
  continued.offer(frameAt(1, 1000), now + 1005);
  continued.take(now + 1005);
  continued.offer(frameAt(2, 1067), now + 1072);
  continued.take(now + 1072);
  continued.offer(frameAt(3, 1134), now + 1139);
  continued.take(now + 1139);
  for (let seq = 4; seq <= 12; seq += 1) {
    continued.offer(frameAt(seq, 1000 + (seq - 1) * 67), now + 1900);
  }
  assert.deepEqual(continued.take(now + 1900), [frameAt(4, 1201)]);
  continued.offer(trackedAt(6, 1335), now + 1905);
  assert.deepEqual(continued.take(now + 1905), [frameAt(6, 1335), trackedAt(6, 1335)]);
  continued.offer(trackedAt(8, 1469), now + 1910);
  assert.deepEqual(continued.take(now + 1910), [frameAt(8, 1469), trackedAt(8, 1469)]);
  assert.deepEqual(
    [
      continued.take(now + 1920),
      continued.take(now + 1930),
      continued.take(now + 1940),
      continued.take(now + 1950),
    ],
    [[frameAt(9, 1536)], [frameAt(10, 1603)], [frameAt(11, 1670)], [frameAt(12, 1737)]],
  );

  // 2. Without recent TRACKED_ANALYSIS evidence, non-established burst still jumps to live.
  const noEvidence = new bufferApi.CameraV2PairBuffer('cam-1');
  noEvidence.offer(frameAt(2516, 772), now + 1000);
  noEvidence.take(now + 1000);
  noEvidence.offer(frameAt(2517, 848), now + 1076);
  noEvidence.take(now + 1076);
  noEvidence.offer(frameAt(2518, 924), now + 1606);
  noEvidence.offer(frameAt(2519, 1000), now + 1606);
  noEvidence.offer(previewAt(2519, 1000), now + 1606);
  assert.deepEqual(noEvidence.take(now + 1606), [frameAt(2519, 1000), previewAt(2519, 1000)]);
  for (const [seq, cap] of [
    [2520, 1076],
    [2521, 1152],
    [2522, 1228],
    [2523, 1304],
  ] as const) {
    noEvidence.offer(frameAt(seq, cap), now + 1806);
  }
  noEvidence.offer(previewAt(2523, 1304), now + 1806);
  assert.deepEqual(noEvidence.take(now + 1806), [frameAt(2523, 1304), previewAt(2523, 1304)]);

  // 3. A second stall during the same drain cancels recovery and jumps to live (bounded to one slip).
  const doubleStall = new bufferApi.CameraV2PairBuffer('cam-1');
  doubleStall.offer(frameAt(2516, 772), now + 1000);
  doubleStall.take(now + 1000);
  doubleStall.offer(frameAt(2517, 848), now + 1076);
  doubleStall.take(now + 1076);
  doubleStall.offer(frameAt(2518, 924), now + 1152);
  doubleStall.take(now + 1152);
  doubleStall.offer(trackedAt(2518, 924), now + 1200);
  assert.deepEqual(doubleStall.take(now + 1200), [trackedAt(2518, 924)]);
  for (const [seq, cap] of [
    [2519, 1000],
    [2520, 1076],
    [2521, 1152],
  ] as const) {
    doubleStall.offer(frameAt(seq, cap), now + 1606);
  }
  assert.deepEqual(doubleStall.take(now + 1606), [frameAt(2519, 1000)]);
  doubleStall.offer(frameAt(2522, 1228), now + 1806);
  doubleStall.offer(frameAt(2523, 1304), now + 1806);
  assert.deepEqual(doubleStall.take(now + 1806), [frameAt(2520, 1076)]);
  doubleStall.offer(frameAt(2524, 1380), now + 1900);
  assert.deepEqual(doubleStall.take(now + 1900), [frameAt(2524, 1380)]);

  // 4. The 2s TTL is never extended even with recent tracked evidence.
  const expiring = new bufferApi.CameraV2PairBuffer('cam-1');
  expiring.offer(frameAt(1, 1000), now + 1000);
  expiring.offer(trackedAt(1, 1000), now + 1000);
  assert.deepEqual(expiring.take(now + 1000), [frameAt(1, 1000), trackedAt(1, 1000)]);
  expiring.offer(frameAt(2, 1067), now + 2999);
  expiring.offer(trackedAt(2, 1067), now + 3067);
  assert.equal(expiring.take(now + 3067), undefined);
});

test('v2 clears aborted drain after a mid-buffer preview jump so following contiguous JPEGs are not skipped', () => {
  const frameAt = (seq: number, capOffsetMs: number) => ({
    ...raw(capOffsetMs),
    sequenceNumber: String(seq),
  });
  const trackedAt = (seq: number, capOffsetMs: number) => ({
    ...tracked(capOffsetMs),
    sequenceNumber: String(seq),
  });
  const previewAt = (seq: number, capOffsetMs: number) => ({
    ...preview(capOffsetMs),
    sequenceNumber: String(seq),
  });

  const buffer = new bufferApi.CameraV2PairBuffer('cam-1');
  buffer.offer(frameAt(1, 1000), now + 1005);
  buffer.take(now + 1005);
  buffer.offer(frameAt(2, 1067), now + 1072);
  buffer.take(now + 1072);
  buffer.offer(frameAt(3, 1134), now + 1139);
  buffer.take(now + 1139);
  buffer.offer(trackedAt(3, 1134), now + 1200);
  assert.deepEqual(buffer.take(now + 1200), [trackedAt(3, 1134)]);

  for (let seq = 4; seq <= 11; seq += 1) {
    buffer.offer(frameAt(seq, 1000 + (seq - 1) * 67), now + 2050);
  }
  assert.deepEqual(buffer.take(now + 2050), [frameAt(4, 1201)]);

  // Backlog grows to 9 (> MAX_TAIL_RESCUE_FRAMES) with head age 952 >= 849, aborting drain;
  // mid-buffer preview(8) jumps past stale 5..7 leaving 5 fresh contiguous frames (9..13).
  buffer.offer(frameAt(12, 1737), now + 2220);
  buffer.offer(frameAt(13, 1804), now + 2220);
  buffer.offer(previewAt(8, 1469), now + 2220);
  assert.deepEqual(buffer.take(now + 2220), [frameAt(8, 1469), previewAt(8, 1469)]);

  // A later preview(11) must not trigger a chained skip over 9 and 10.
  buffer.offer(previewAt(11, 1670), now + 2230);
  const delivered = [
    buffer.take(now + 2230),
    buffer.take(now + 2240),
    buffer.take(now + 2250),
    buffer.take(now + 2260),
    buffer.take(now + 2270),
  ];
  assert.deepEqual(delivered, [
    [frameAt(9, 1536)],
    [frameAt(10, 1603)],
    [frameAt(11, 1670), previewAt(11, 1670)],
    [frameAt(12, 1737)],
    [frameAt(13, 1804)],
  ]);

  buffer.offer(trackedAt(10, 1603), now + 2370);
  assert.deepEqual(buffer.take(now + 2370), [trackedAt(10, 1603)]);
  assert.equal(buffer.take(now + 2370), undefined);
});

test('v2 absorbs a bounded out-of-band tracked send cycle without burning the single drain slip', () => {
  const frameAt = (seq: number, capOffsetMs: number) => ({
    ...raw(capOffsetMs),
    sequenceNumber: String(seq),
  });
  const trackedAt = (seq: number, capOffsetMs: number) => ({
    ...tracked(capOffsetMs),
    sequenceNumber: String(seq),
  });

  const buffer = new bufferApi.CameraV2PairBuffer('cam-1');
  buffer.offer(frameAt(1, 1000), now + 1005);
  buffer.take(now + 1005);
  buffer.offer(frameAt(2, 1067), now + 1072);
  buffer.take(now + 1072);
  buffer.offer(frameAt(3, 1134), now + 1139);
  buffer.take(now + 1139);

  for (let seq = 4; seq <= 7; seq += 1) {
    buffer.offer(frameAt(seq, 1000 + (seq - 1) * 67), now + 1797);
  }
  assert.deepEqual(buffer.take(now + 1797), [frameAt(4, 1201)]);

  // Out-of-band tracked summary costs ~188ms until the next JPEG send (age 596 -> 717).
  buffer.offer(trackedAt(4, 1201), now + 1887);
  assert.deepEqual(buffer.take(now + 1887), [trackedAt(4, 1201)]);
  assert.deepEqual(buffer.take(now + 1985), [frameAt(5, 1268)]);

  // One subsequent short stall (head age 761 > 717, tail age 493 < 717) still fits in one slip.
  buffer.offer(frameAt(8, 1469), now + 2096);
  buffer.offer(frameAt(9, 1536), now + 2096);
  buffer.offer(frameAt(10, 1603), now + 2096);
  const delivered = [
    buffer.take(now + 2096),
    buffer.take(now + 2106),
    buffer.take(now + 2116),
    buffer.take(now + 2126),
    buffer.take(now + 2136),
  ];
  assert.deepEqual(delivered, [
    [frameAt(6, 1335)],
    [frameAt(7, 1402)],
    [frameAt(8, 1469)],
    [frameAt(9, 1536)],
    [frameAt(10, 1603)],
  ]);

  buffer.offer(trackedAt(8, 1469), now + 2160);
  assert.deepEqual(buffer.take(now + 2160), [trackedAt(8, 1469)]);
  assert.equal(buffer.take(now + 2160), undefined);
});

test('v2 absorbs a bounded out-of-band preview send cycle during established tracked drain without skipping later tracked JPEGs', () => {
  const frameAt = (seq: number, capOffsetMs: number) => ({
    ...raw(capOffsetMs),
    sequenceNumber: String(seq),
  });
  const trackedAt = (seq: number, capOffsetMs: number) => ({
    ...tracked(capOffsetMs),
    sequenceNumber: String(seq),
  });
  const previewAt = (seq: number, capOffsetMs: number) => ({
    ...preview(capOffsetMs),
    sequenceNumber: String(seq),
  });

  const buffer = new bufferApi.CameraV2PairBuffer('cam-1');
  buffer.offer(frameAt(1, 1000), now + 1005);
  buffer.take(now + 1005);
  buffer.offer(frameAt(2, 1067), now + 1072);
  buffer.take(now + 1072);
  buffer.offer(frameAt(3, 1134), now + 1139);
  buffer.take(now + 1139);
  buffer.offer(trackedAt(3, 1134), now + 1150);
  assert.deepEqual(buffer.take(now + 1150), [trackedAt(3, 1134)]);

  for (let seq = 4; seq <= 7; seq += 1) {
    buffer.offer(frameAt(seq, 1000 + (seq - 1) * 67), now + 1797);
  }
  assert.deepEqual(buffer.take(now + 1797), [frameAt(4, 1201)]);

  // Out-of-band preview for delivered frame 4 costs a send cycle before the next JPEG send
  // (mirroring the tracked slip timing: age 596 -> 717) without burning the single drain slip.
  buffer.offer(previewAt(4, 1201), now + 1887);
  const step1 = buffer.take(now + 1887);
  assert.deepEqual(step1, [previewAt(4, 1201)]);
  const step2 = buffer.take(now + 1985);

  // One subsequent short stall (head age 761 > 717, tail age 493 < 717) must still drain in order
  // so frame 8's exact JPEG is delivered before tracked(8) arrives.
  buffer.offer(frameAt(8, 1469), now + 2096);
  buffer.offer(frameAt(9, 1536), now + 2096);
  buffer.offer(frameAt(10, 1603), now + 2096);
  const burstEmissions = [
    buffer.take(now + 2096),
    buffer.take(now + 2106),
    buffer.take(now + 2116),
    buffer.take(now + 2126),
    buffer.take(now + 2136),
  ];

  const deliveredRaw: CameraMediaFrame[] = [];
  for (const emission of [step1, step2, ...burstEmissions]) {
    for (const packet of emission ?? []) {
      if (packet.type === 'media-frame') deliveredRaw.push(packet);
    }
  }
  assert.deepEqual(deliveredRaw, [
    frameAt(5, 1268),
    frameAt(6, 1335),
    frameAt(7, 1402),
    frameAt(8, 1469),
    frameAt(9, 1536),
    frameAt(10, 1603),
  ]);

  buffer.offer(trackedAt(8, 1469), now + 2160);
  assert.deepEqual(buffer.take(now + 2160), [trackedAt(8, 1469)]);
  assert.equal(buffer.take(now + 2160), undefined);
  assert.equal(buffer.retainedFrameCount, 0);
});

test('v2 budgets a delayed already-delivered preview during tracked drain while rejecting superseded or skipped previews', () => {
  const frameAt = (seq: number, capOffsetMs: number) => ({
    ...raw(capOffsetMs),
    sequenceNumber: String(seq),
  });
  const trackedAt = (seq: number, capOffsetMs: number) => ({
    ...tracked(capOffsetMs),
    sequenceNumber: String(seq),
  });
  const previewAt = (seq: number, capOffsetMs: number) => ({
    ...preview(capOffsetMs),
    sequenceNumber: String(seq),
  });

  // 1. Delayed preview(4) arriving after raw(5) (deliveredSequence = 5, trackedFrontier = 3)
  //    must use the preview reservation without burning the single drain slip or dropping 7..9.
  const delayed = new bufferApi.CameraV2PairBuffer('cam-1');
  const capOf = (s: number) => 1000 + (s - 1) * 67;
  for (let s = 1; s <= 3; s += 1) {
    delayed.offer(frameAt(s, capOf(s)), now + capOf(s) + 5);
    delayed.take(now + capOf(s) + 5);
  }
  delayed.offer(trackedAt(3, capOf(3)), now + capOf(3) + 16);
  assert.deepEqual(delayed.take(now + capOf(3) + 16), [trackedAt(3, capOf(3))]);

  for (let s = 4; s <= 8; s += 1) delayed.offer(frameAt(s, capOf(s)), now + 1800);
  assert.deepEqual(delayed.take(now + 1800), [frameAt(4, capOf(4))]);
  assert.deepEqual(delayed.take(now + 1810), [frameAt(5, capOf(5))]);

  delayed.offer(previewAt(4, capOf(4)), now + 1880);
  assert.deepEqual(delayed.take(now + 1890), [previewAt(4, capOf(4))]);

  delayed.offer(frameAt(9, capOf(9)), now + 1970);
  delayed.offer(frameAt(10, capOf(10)), now + 1970);
  const drained = [
    delayed.take(now + 1970),
    delayed.take(now + 1980),
    delayed.take(now + 1990),
    delayed.take(now + 2000),
    delayed.take(now + 2010),
  ];
  assert.deepEqual(drained, [
    [frameAt(6, capOf(6))],
    [frameAt(7, capOf(7))],
    [frameAt(8, capOf(8))],
    [frameAt(9, capOf(9))],
    [frameAt(10, capOf(10))],
  ]);
  delayed.offer(trackedAt(8, capOf(8)), now + 2020);
  assert.deepEqual(delayed.take(now + 2020), [trackedAt(8, capOf(8))]);

  // 2. Superseded preview (seq <= trackedFrontier) must not trigger preview slip.
  const superseded = new bufferApi.CameraV2PairBuffer('cam-1');
  for (let s = 1; s <= 3; s += 1) {
    superseded.offer(frameAt(s, capOf(s)), now + capOf(s) + 5);
    superseded.take(now + capOf(s) + 5);
  }
  superseded.offer(trackedAt(3, capOf(3)), now + capOf(3) + 16);
  superseded.take(now + capOf(3) + 16);
  for (let s = 4; s <= 8; s += 1) superseded.offer(frameAt(s, capOf(s)), now + 1800);
  superseded.take(now + 1800);
  superseded.take(now + 1810);
  superseded.offer(previewAt(3, capOf(3)), now + 1880);
  assert.deepEqual(superseded.take(now + 1890), [frameAt(6, capOf(6))]);

  // 3. Preview for a skipped (undelivered) frame must not trigger preview slip or be emitted.
  const skipped = new bufferApi.CameraV2PairBuffer('cam-1');
  skipped.offer(frameAt(1, capOf(1)), now + capOf(1) + 5);
  skipped.take(now + capOf(1) + 5);
  skipped.offer(trackedAt(1, capOf(1)), now + capOf(1) + 16);
  skipped.take(now + capOf(1) + 16);
  for (let s = 2; s <= 11; s += 1) skipped.offer(frameAt(s, capOf(s)), now + capOf(11) + 5);
  assert.deepEqual(skipped.take(now + capOf(11) + 5), [frameAt(11, capOf(11))]);
  for (const s of [12, 13]) {
    skipped.offer(frameAt(s, capOf(s)), now + capOf(s) + 5);
    skipped.take(now + capOf(s) + 5);
  }
  for (let s = 14; s <= 18; s += 1) skipped.offer(frameAt(s, capOf(s)), now + 2470);
  assert.deepEqual(skipped.take(now + 2470), [frameAt(14, capOf(14))]);
  skipped.offer(previewAt(10, capOf(10)), now + 2550);
  assert.deepEqual(skipped.take(now + 2560), [frameAt(15, capOf(15))]);
});

test('v2 caps out-of-band preview slip to once per drain and resets after draining or session switch', () => {
  const frameAt = (seq: number, capOffsetMs: number, sessionId = session) => ({
    ...raw(capOffsetMs),
    sessionId,
    sequenceNumber: String(seq),
  });
  const trackedAt = (seq: number, capOffsetMs: number, sessionId = session) => ({
    ...tracked(capOffsetMs),
    sessionId,
    sequenceNumber: String(seq),
  });
  const previewAt = (seq: number, capOffsetMs: number, sessionId = session) => ({
    ...preview(capOffsetMs),
    sessionId,
    sequenceNumber: String(seq),
  });
  const capOf = (s: number) => 1000 + (s - 1) * 67;

  // 1. Repeated previews under sustained slow delivery (+90ms > 67ms cadence) must not climb
  //    into the 1000ms cliff via repeated preview slips.
  const repeated = new bufferApi.CameraV2PairBuffer('cam-1');
  for (let s = 1; s <= 3; s += 1) {
    repeated.offer(frameAt(s, capOf(s)), now + capOf(s) + 5);
    repeated.take(now + capOf(s) + 5);
  }
  repeated.offer(trackedAt(3, capOf(3)), now + capOf(3) + 16);
  repeated.take(now + capOf(3) + 16);
  for (let s = 4; s <= 7; s += 1) repeated.offer(frameAt(s, capOf(s)), now + 1800);

  let t = 1800;
  assert.deepEqual(repeated.take(now + t), [frameAt(4, capOf(4))]); // age 599
  const emitted: ReturnType<typeof repeated.take>[] = [];
  for (let k = 4; k <= 7; k += 1) {
    t += 90;
    repeated.offer(previewAt(k, capOf(k)), now + t);
    emitted.push(repeated.take(now + t));
    t += 90;
    repeated.offer(frameAt(k + 4, capOf(k + 4)), now + t);
    emitted.push(repeated.take(now + t));
  }
  assert.deepEqual(emitted, [
    [previewAt(4, capOf(4))],
    [frameAt(5, capOf(5))],
    [frameAt(6, capOf(6))],
    [previewAt(5, capOf(5))],
    [previewAt(6, capOf(6))],
    [frameAt(10, capOf(10))],
    undefined,
    [frameAt(11, capOf(11))],
  ]);

  // 2. After draining down to <= 1 retained frame, a later burst gets a fresh preview reservation.
  const resetAfterDrain = new bufferApi.CameraV2PairBuffer('cam-1');
  for (let s = 1; s <= 3; s += 1) {
    resetAfterDrain.offer(frameAt(s, capOf(s)), now + capOf(s) + 5);
    resetAfterDrain.take(now + capOf(s) + 5);
  }
  resetAfterDrain.offer(trackedAt(3, capOf(3)), now + capOf(3) + 16);
  resetAfterDrain.take(now + capOf(3) + 16);
  for (let s = 4; s <= 7; s += 1) resetAfterDrain.offer(frameAt(s, capOf(s)), now + 1800);
  resetAfterDrain.take(now + 1800); // raw(4)
  resetAfterDrain.offer(previewAt(4, capOf(4)), now + 1880);
  assert.deepEqual(resetAfterDrain.take(now + 1890), [previewAt(4, capOf(4))]); // uses first slip
  for (let step = 0; step < 3; step += 1) resetAfterDrain.take(now + 1900 + step * 5); // drains to 0
  assert.equal(resetAfterDrain.retainedFrameCount, 0);

  for (let s = 8; s <= 11; s += 1) resetAfterDrain.offer(frameAt(s, capOf(s)), now + 2200);
  assert.deepEqual(resetAfterDrain.take(now + 2200), [frameAt(8, capOf(8))]);
  resetAfterDrain.offer(previewAt(8, capOf(8)), now + 2280);
  assert.deepEqual(resetAfterDrain.take(now + 2290), [previewAt(8, capOf(8))]);

  // 3. Session switch clears previewSlipped cleanly.
  const session2 = '22222222-2222-4222-8222-222222222222';
  for (let s = 1; s <= 3; s += 1) {
    resetAfterDrain.offer(frameAt(s, 2300 + (s - 1) * 67, session2), now + 2305 + (s - 1) * 67);
    resetAfterDrain.take(now + 2305 + (s - 1) * 67);
  }
  resetAfterDrain.offer(trackedAt(3, 2434, session2), now + 2450);
  resetAfterDrain.take(now + 2450);
  for (let s = 4; s <= 7; s += 1) {
    resetAfterDrain.offer(frameAt(s, 2300 + (s - 1) * 67, session2), now + 3100);
  }
  assert.deepEqual(resetAfterDrain.take(now + 3100), [frameAt(4, 2501, session2)]);
  resetAfterDrain.offer(previewAt(4, 2501, session2), now + 3180);
  assert.deepEqual(resetAfterDrain.take(now + 3190), [previewAt(4, 2501, session2)]);
});

test('v2 allows one bounded slip up to tail-rescue size on established tracked streams while enforcing hard limits', () => {
  const frameAt = (seq: number, capOffsetMs: number) => ({
    ...raw(capOffsetMs),
    sequenceNumber: String(seq),
  });
  const trackedAt = (seq: number, capOffsetMs: number) => ({
    ...tracked(capOffsetMs),
    sequenceNumber: String(seq),
  });
  const previewAt = (seq: number, capOffsetMs: number) => ({
    ...preview(capOffsetMs),
    sequenceNumber: String(seq),
  });

  // 1. Established stream with recent tracked evidence absorbs one 6-frame slip (<= MAX_TAIL_RESCUE_FRAMES).
  const ok = new bufferApi.CameraV2PairBuffer('cam-1');
  for (let seq = 1; seq <= 3; seq += 1) {
    ok.offer(frameAt(seq, 1000 + (seq - 1) * 67), now + 1005 + (seq - 1) * 67);
    ok.take(now + 1005 + (seq - 1) * 67);
  }
  ok.offer(trackedAt(3, 1134), now + 1200);
  assert.deepEqual(ok.take(now + 1200), [trackedAt(3, 1134)]);
  for (let seq = 4; seq <= 6; seq += 1) {
    ok.offer(frameAt(seq, 1000 + (seq - 1) * 67), now + 1801);
  }
  assert.deepEqual(ok.take(now + 1801), [frameAt(4, 1201)]);
  for (let seq = 7; seq <= 10; seq += 1) {
    ok.offer(frameAt(seq, 1000 + (seq - 1) * 67), now + 2028);
  }
  ok.offer(previewAt(8, 1469), now + 2028);
  const delivered = [
    ok.take(now + 2028),
    ok.take(now + 2038),
    ok.take(now + 2048),
    ok.take(now + 2058),
    ok.take(now + 2068),
    ok.take(now + 2078),
  ];
  assert.deepEqual(delivered, [
    [frameAt(5, 1268)],
    [frameAt(6, 1335)],
    [frameAt(7, 1402)],
    [frameAt(8, 1469), previewAt(8, 1469)],
    [frameAt(9, 1536)],
    [frameAt(10, 1603)],
  ]);
  ok.offer(trackedAt(7, 1402), now + 2324);
  assert.deepEqual(ok.take(now + 2324), [trackedAt(7, 1402)]);

  // 2a. Backlog > MAX_TAIL_RESCUE_FRAMES (10 frames) still jumps live.
  const oversize = new bufferApi.CameraV2PairBuffer('cam-1');
  for (let seq = 1; seq <= 3; seq += 1) {
    oversize.offer(frameAt(seq, 1000 + (seq - 1) * 67), now + 1005 + (seq - 1) * 67);
    oversize.take(now + 1005 + (seq - 1) * 67);
  }
  oversize.offer(trackedAt(3, 1134), now + 1200);
  oversize.take(now + 1200);
  for (let seq = 4; seq <= 6; seq += 1) {
    oversize.offer(frameAt(seq, 1000 + (seq - 1) * 67), now + 1801);
  }
  assert.deepEqual(oversize.take(now + 1801), [frameAt(4, 1201)]);
  for (let seq = 7; seq <= 14; seq += 1) {
    oversize.offer(frameAt(seq, 1000 + (seq - 1) * 67), now + 2028);
  }
  assert.deepEqual(oversize.take(now + 2028), [frameAt(14, 1871)]);

  // 2b. Head age >= MAX_DRAIN_AGE_MS (1000ms) still jumps live.
  const tooOld = new bufferApi.CameraV2PairBuffer('cam-1');
  for (let seq = 1; seq <= 3; seq += 1) {
    tooOld.offer(frameAt(seq, 1000 + (seq - 1) * 67), now + 1005 + (seq - 1) * 67);
    tooOld.take(now + 1005 + (seq - 1) * 67);
  }
  tooOld.offer(trackedAt(3, 1134), now + 1200);
  tooOld.take(now + 1200);
  for (let seq = 4; seq <= 6; seq += 1) {
    tooOld.offer(frameAt(seq, 1000 + (seq - 1) * 67), now + 1801);
  }
  assert.deepEqual(tooOld.take(now + 1801), [frameAt(4, 1201)]);
  for (let seq = 7; seq <= 10; seq += 1) {
    tooOld.offer(frameAt(seq, 1000 + (seq - 1) * 67), now + 2268);
  }
  assert.deepEqual(tooOld.take(now + 2268), [frameAt(10, 1603)]);

  // 2c. Without tracked evidence, same 6-frame slip still jumps live.
  const noTracked = new bufferApi.CameraV2PairBuffer('cam-1');
  for (let seq = 1; seq <= 3; seq += 1) {
    noTracked.offer(frameAt(seq, 1000 + (seq - 1) * 67), now + 1005 + (seq - 1) * 67);
    noTracked.take(now + 1005 + (seq - 1) * 67);
  }
  for (let seq = 4; seq <= 6; seq += 1) {
    noTracked.offer(frameAt(seq, 1000 + (seq - 1) * 67), now + 1801);
  }
  assert.deepEqual(noTracked.take(now + 1801), [frameAt(4, 1201)]);
  for (let seq = 7; seq <= 10; seq += 1) {
    noTracked.offer(frameAt(seq, 1000 + (seq - 1) * 67), now + 2028);
  }
  noTracked.offer(previewAt(8, 1469), now + 2028);
  assert.deepEqual(noTracked.take(now + 2028), [frameAt(8, 1469), previewAt(8, 1469)]);

  // 2d. A second stall after the single slip still aborts and jumps live.
  const secondStall = new bufferApi.CameraV2PairBuffer('cam-1');
  for (let seq = 1; seq <= 3; seq += 1) {
    secondStall.offer(frameAt(seq, 1000 + (seq - 1) * 67), now + 1005 + (seq - 1) * 67);
    secondStall.take(now + 1005 + (seq - 1) * 67);
  }
  secondStall.offer(trackedAt(3, 1134), now + 1200);
  secondStall.take(now + 1200);
  for (let seq = 4; seq <= 6; seq += 1) {
    secondStall.offer(frameAt(seq, 1000 + (seq - 1) * 67), now + 1801);
  }
  assert.deepEqual(secondStall.take(now + 1801), [frameAt(4, 1201)]);
  for (let seq = 7; seq <= 10; seq += 1) {
    secondStall.offer(frameAt(seq, 1000 + (seq - 1) * 67), now + 2028);
  }
  assert.deepEqual(secondStall.take(now + 2028), [frameAt(5, 1268)]);
  secondStall.offer(frameAt(11, 1670), now + 2120);
  assert.deepEqual(secondStall.take(now + 2120), [frameAt(11, 1670)]);

  // 2e. 2s TTL stays enforced even with recent tracked evidence.
  const expired = new bufferApi.CameraV2PairBuffer('cam-1');
  expired.offer(frameAt(1, 1000), now + 1000);
  expired.offer(trackedAt(1, 1000), now + 1000);
  assert.deepEqual(expired.take(now + 1000), [frameAt(1, 1000), trackedAt(1, 1000)]);
  expired.offer(frameAt(2, 1067), now + 3000);
  expired.offer(trackedAt(2, 1067), now + 3067);
  assert.equal(expired.take(now + 3067), undefined);
});

test('v2 hasReadyEmission is non-destructive and ignores un-emittable overlays', () => {
  const buffer = new bufferApi.CameraV2PairBuffer('cam-1');
  assert.equal(buffer.hasReadyEmission(now + 10), false);

  // Skip 2..9 so seq 2 was never delivered; preview(2) is un-emittable and must not report ready.
  buffer.offer(raw(1), now + 10);
  assert.deepEqual(buffer.take(now + 10), [raw(1)]);
  for (let seq = 2; seq <= 10; seq += 1) buffer.offer(raw(seq), now + 10);
  assert.deepEqual(buffer.take(now + 10), [raw(10)]);
  buffer.offer(preview(2), now + 10);
  assert.equal(buffer.hasReadyEmission(now + 10), false);

  // Deliverable late tracked summary for already-delivered seq reports ready without consuming it.
  buffer.offer(tracked(1), now + 10);
  assert.equal(buffer.hasReadyEmission(now + 10), true);
  assert.deepEqual(buffer.take(now + 10), [tracked(1)]);
  assert.equal(buffer.hasReadyEmission(now + 10), false);

  // Offering raw frames reports ready without consuming JPEGs or blocking late exact pairing.
  for (let seq = 11; seq <= 22; seq += 1) buffer.offer(raw(seq), now + 10);
  assert.equal(buffer.hasReadyEmission(now + 10), true);
  assert.equal(buffer.retainedFrameCount, 12);
  buffer.offer(tracked(19), now + 10);
  assert.deepEqual(buffer.take(now + 10), [raw(19), tracked(19)]);

  // Stale preliminary behind the tracked frontier must not report ready.
  const supersededPreview = new bufferApi.CameraV2PairBuffer('cam-1');
  supersededPreview.offer(raw(1), now + 10);
  supersededPreview.offer(tracked(1), now + 10);
  assert.deepEqual(supersededPreview.take(now + 10), [raw(1), tracked(1)]);
  supersededPreview.offer(preview(1), now + 10);
  assert.equal(supersededPreview.hasReadyEmission(now + 10), false);
});

for (const gap of [200, 300]) {
  test('v2 preserves a late tracker JPEG after a preview jump and ' + gap + 'ms burst', () => {
    const q = new bufferApi.CameraV2PairBuffer('cam-1');
    const frame = (n: number) => ({ ...raw(n * 60), sequenceNumber: String(n) });
    const analysis = (n: number) => ({ ...tracked(n * 60), sequenceNumber: String(n) });
    const first = now + 600;
    q.offer(frame(1), first);
    q.offer(analysis(1), first);
    assert.deepEqual(q.take(first), [frame(1), analysis(1)]);
    const jump = first + 360;
    for (let n = 2; n <= 8; n++) q.offer(frame(n), jump);
    const preliminary = { ...preview(480), sequenceNumber: '8' };
    q.offer(preliminary, jump);
    assert.deepEqual(q.take(jump), [frame(8), preliminary]);

    const burst = jump + gap;
    for (let n = 9; n <= 13; n++) q.offer(frame(n), burst);
    assert.deepEqual(q.take(burst), [frame(9)]);
    q.offer(analysis(10), burst + 2);
    assert.deepEqual(q.take(burst + 3), [frame(10), analysis(10)]);
    for (let n = 11; n <= 13; n++) assert.deepEqual(q.take(burst + n), [frame(n)]);
    assert.equal(q.take(burst + 14), undefined);
  });
}

test('v2 does not drain the startup backlog when even the newest JPEG is falling behind', () => {
  const q = new bufferApi.CameraV2PairBuffer('cam-1');
  q.offer(raw(1), now + 10);
  q.offer(tracked(1), now + 10);
  assert.deepEqual(q.take(now + 10), [raw(1), tracked(1)]);
  q.offer(raw(2), now + 15);
  assert.deepEqual(q.take(now + 15), [raw(2)]);
  for (let n = 3; n <= 7; n++) q.offer(raw(n), now + 480);
  assert.deepEqual(q.take(now + 480), [raw(7)]);
  assert.equal(q.take(now + 481), undefined);
});

test('v2 does not let delayed preview preempt recoverable JPEGs under overload bounds', () => {
  const frameAt = (seq: number, capOffsetMs: number) => ({
    ...raw(capOffsetMs),
    sequenceNumber: String(seq),
  });
  const trackedAt = (seq: number, capOffsetMs: number) => ({
    ...tracked(capOffsetMs),
    sequenceNumber: String(seq),
  });
  const previewAt = (seq: number, capOffsetMs: number) => ({
    ...preview(capOffsetMs),
    sequenceNumber: String(seq),
  });
  const capOf = (seq: number) => 1000 + (seq - 1) * 67;

  // CASE 1: High-age cliff near MAX_DRAIN_AGE_MS (1000ms).
  // preview(4) (age 1017ms) must not push head raw(5) (age 950ms) over 1000ms and drop 5..7.
  const cliff = new bufferApi.CameraV2PairBuffer('cam-1');
  for (let s = 1; s <= 3; s += 1) {
    cliff.offer(frameAt(s, capOf(s)), now + capOf(s) + 5);
    cliff.take(now + capOf(s) + 5);
  }
  cliff.offer(trackedAt(3, capOf(3)), now + capOf(3) + 16);
  cliff.take(now + capOf(3) + 16);
  for (let s = 4; s <= 7; s += 1) cliff.offer(frameAt(s, capOf(s)), now + 2061);
  assert.deepEqual(cliff.take(now + 2061), [frameAt(4, capOf(4))]); // age 860
  cliff.offer(previewAt(4, capOf(4)), now + 2210);
  cliff.offer(frameAt(8, capOf(8)), now + 2218);
  assert.deepEqual(
    [
      cliff.take(now + 2218), // head raw(5) age 950, tail raw(8) age 749 < 860
      cliff.take(now + 2275), // +57ms
      cliff.take(now + 2332),
      cliff.take(now + 2389),
    ],
    [
      [frameAt(5, capOf(5))],
      [frameAt(6, capOf(6))],
      [frameAt(7, capOf(7))],
      [frameAt(8, capOf(8))],
    ],
  );

  // CASE 2: Ancient/distant preview(4) (age 1899ms, 22 frames behind deliveredSequence 26)
  // must not preempt fresh raw(27) (age 358ms).
  const ancient = new bufferApi.CameraV2PairBuffer('cam-1');
  for (let s = 1; s <= 25; s += 1) {
    ancient.offer(frameAt(s, capOf(s)), now + capOf(s) + 5);
    ancient.take(now + capOf(s) + 5);
    if (s === 3) {
      ancient.offer(trackedAt(3, capOf(3)), now + capOf(3) + 16);
      ancient.take(now + capOf(3) + 16);
    }
  }
  for (let s = 26; s <= 29; s += 1) ancient.offer(frameAt(s, capOf(s)), now + 3020);
  assert.deepEqual(ancient.take(now + 3020), [frameAt(26, capOf(26))]); // age 345
  ancient.offer(previewAt(4, capOf(4)), now + 3095);
  assert.deepEqual(ancient.take(now + 3100), [frameAt(27, capOf(27))]);

  // CASE 4: sentLeadingFrame=true must block preview slip budget and abort to live.
  const leading = new bufferApi.CameraV2PairBuffer('cam-1');
  leading.offer(frameAt(1, capOf(1)), now + capOf(1) + 5);
  leading.take(now + capOf(1) + 5);
  for (let s = 2; s <= 5; s += 1) leading.offer(frameAt(s, capOf(s)), now + capOf(2) + 300);
  assert.deepEqual(leading.take(now + capOf(2) + 300), [frameAt(2, capOf(2))]);
  assert.deepEqual(leading.take(now + capOf(3) + 260), [frameAt(3, capOf(3))]);
  assert.deepEqual(leading.take(now + capOf(4) + 260), [frameAt(4, capOf(4))]);
  leading.offer(trackedAt(4, capOf(4)), now + capOf(4) + 265);
  leading.take(now + capOf(4) + 265);
  for (let s = 6; s <= 8; s += 1) leading.offer(frameAt(s, capOf(s)), now + capOf(5) + 400);
  assert.deepEqual(leading.take(now + capOf(5) + 400), [frameAt(5, capOf(5))]);
  leading.offer(previewAt(5, capOf(5)), now + capOf(5) + 480);
  assert.deepEqual(leading.take(now + capOf(5) + 490), [previewAt(5, capOf(5))]);
  assert.deepEqual(leading.take(now + capOf(5) + 540), [frameAt(8, capOf(8))]);

  // CASE 5: Single stall > MAX_OUT_OF_BAND_SEND_MS (150ms) must not flip tailImproving
  // via a preview send and drop recoverable raw(5..7).
  const overStall = new bufferApi.CameraV2PairBuffer('cam-1');
  for (let s = 1; s <= 3; s += 1) {
    overStall.offer(frameAt(s, capOf(s)), now + capOf(s) + 5);
    overStall.take(now + capOf(s) + 5);
  }
  overStall.offer(trackedAt(3, capOf(3)), now + capOf(3) + 16);
  overStall.take(now + capOf(3) + 16);
  for (let s = 4; s <= 7; s += 1) overStall.offer(frameAt(s, capOf(s)), now + capOf(4) + 500);
  assert.deepEqual(overStall.take(now + capOf(4) + 500), [frameAt(4, capOf(4))]); // age 500
  overStall.offer(previewAt(4, capOf(4)), now + capOf(4) + 740);
  overStall.offer(frameAt(8, capOf(8)), now + capOf(4) + 750);
  assert.deepEqual(
    [
      overStall.take(now + capOf(4) + 750), // head raw(5) age 683 >= 500 + 150
      overStall.take(now + capOf(4) + 800), // +50ms
      overStall.take(now + capOf(4) + 850),
      overStall.take(now + capOf(4) + 900),
    ],
    [
      [frameAt(5, capOf(5))],
      [frameAt(6, capOf(6))],
      [frameAt(7, capOf(7))],
      [frameAt(8, capOf(8))],
    ],
  );
});

test('v2 keeps a short JPEG lead for later tracking instead of jumping to the latest preview', () => {
  const b = new bufferApi.CameraV2PairBuffer('cam-1');
  const at = (s: number) => 1000 + s * 67;
  const frame = (s: number) => ({ ...raw(at(s)), sequenceNumber: String(s) });
  b.offer(frame(1), now + 1100);
  b.take(now + 1100);
  b.offer({ ...tracked(at(1)), sequenceNumber: '1' }, now + 1110);
  b.take(now + 1110);
  for (let s = 2; s <= 5; s++) b.offer(frame(s), now + 1550);
  b.offer({ ...preview(at(5)), sequenceNumber: '5' }, now + 1550);
  assert.deepEqual(b.take(now + 1550), [frame(2)]);
  const result = { ...tracked(at(3)), sequenceNumber: '3' };
  b.offer(result, now + 1610);
  assert.deepEqual(b.take(now + 1610), [frame(3), result]);
});

test('v2 does not let a newer preview bypass startup falling-behind or aborted-drain live catch-up', () => {
  const frameAt = (seq: number, capOffsetMs: number) => ({
    ...raw(capOffsetMs),
    sequenceNumber: String(seq),
  });
  const trackedAt = (seq: number, capOffsetMs: number) => ({
    ...tracked(capOffsetMs),
    sequenceNumber: String(seq),
  });
  const previewAt = (seq: number, capOffsetMs: number) => ({
    ...preview(capOffsetMs),
    sequenceNumber: String(seq),
  });
  const capOf = (seq: number) => 1000 + (seq - 1) * 67;

  // Probe A: Startup backlog whose newest JPEG is falling behind must still jump live
  // even when preview(7) arrives with the burst.
  const startup = new bufferApi.CameraV2PairBuffer('cam-1');
  startup.offer(raw(1), now + 10);
  startup.offer(tracked(1), now + 10);
  assert.deepEqual(startup.take(now + 10), [raw(1), tracked(1)]);
  startup.offer(raw(2), now + 15);
  assert.deepEqual(startup.take(now + 15), [raw(2)]);
  for (let n = 3; n <= 7; n += 1) startup.offer(raw(n), now + 480);
  startup.offer(preview(7), now + 480);
  assert.deepEqual(startup.take(now + 480), [raw(7), preview(7)]);
  assert.equal(startup.take(now + 481), undefined);

  // Probe B: After two stalls abort drain (drainAgeMs === -Infinity), preview(9) must not
  // keep draining raw(6..8) while head raw(6) is still under 500ms.
  const aborted = new bufferApi.CameraV2PairBuffer('cam-1');
  for (let s = 1; s <= 3; s += 1) {
    aborted.offer(frameAt(s, capOf(s)), now + capOf(s) + 5);
    aborted.take(now + capOf(s) + 5);
  }
  aborted.offer(trackedAt(3, capOf(3)), now + capOf(3) + 16);
  aborted.take(now + capOf(3) + 16);
  for (let s = 4; s <= 7; s += 1) aborted.offer(frameAt(s, capOf(s)), now + capOf(4) + 300);
  assert.deepEqual(aborted.take(now + capOf(4) + 300), [frameAt(4, capOf(4))]); // drainAgeMs=300
  aborted.offer(frameAt(8, capOf(8)), now + capOf(4) + 420);
  assert.deepEqual(aborted.take(now + capOf(4) + 420), [frameAt(5, capOf(5))]); // consumes drainSlipped
  aborted.offer(frameAt(9, capOf(9)), now + capOf(4) + 540);
  aborted.offer(previewAt(9, capOf(9)), now + capOf(4) + 540);
  assert.deepEqual(aborted.take(now + capOf(4) + 540), [
    frameAt(9, capOf(9)),
    previewAt(9, capOf(9)),
  ]);
  assert.equal(aborted.take(now + capOf(4) + 541), undefined);
});

test('v2 keeps the first JPEG of a compressed pair after an established capture pause', () => {
  const buffer = new bufferApi.CameraV2PairBuffer('cam-1');
  // Observed capture spacing around frame 2977. A single slow send costs
  // more than the gap between the queued JPEGs, but both are still fresh.
  const capture = [0, 60, 123, 183, 288, 399, 408];
  const frame = (n: number) => ({ ...raw(capture[n]!), sequenceNumber: String(n) });
  const analysis = (n: number) => ({ ...tracked(capture[n]!), sequenceNumber: String(n) });
  for (let n = 1; n <= 3; n++) {
    buffer.offer(frame(n), now + 610);
    assert.deepEqual(buffer.take(now + 610), [frame(n)]);
  }
  buffer.offer(analysis(3), now + 625);
  assert.deepEqual(buffer.take(now + 625), [analysis(3)]);
  for (let n = 4; n <= 6; n++) buffer.offer(frame(n), now + 710);
  assert.deepEqual(buffer.take(now + 710), [frame(4)]);
  assert.deepEqual(buffer.take(now + 870), [frame(5)]);
  assert.deepEqual(buffer.take(now + 895), [frame(6)]);
  buffer.offer(analysis(5), now + 959);
  assert.deepEqual(buffer.take(now + 959), [analysis(5)]);
  assert.equal(buffer.take(now + 960), undefined);
});

test('v2 compressed pair recovery rejects equal timestamps, slow viewers and stale heads', () => {
  for (const [age, sendDelay, exact, tailCapture] of [
    [422, 160, true, 408],
    [400, 190, false, 408],
    [470, 160, false, 408],
    [422, 160, false, 399],
  ] as const) {
    const buffer = new bufferApi.CameraV2PairBuffer('cam-1');
    for (let n = 1; n <= 3; n++) {
      buffer.offer(raw(n), now + 10);
      buffer.take(now + 10);
    }
    buffer.offer(tracked(3), now + 20);
    buffer.take(now + 20);
    const first = { ...raw(288), sequenceNumber: '4' };
    const head = { ...raw(399), sequenceNumber: '5' };
    const tail = { ...raw(tailCapture), sequenceNumber: '6' };
    const analysis = { ...tracked(tailCapture), sequenceNumber: '6' };
    const start = now + 288 + age;
    for (const frame of [first, head, tail]) buffer.offer(frame, start);
    assert.deepEqual(buffer.take(start), [first]);
    if (exact) buffer.offer(analysis, start + sendDelay);
    assert.deepEqual(buffer.take(start + sendDelay), exact ? [tail, analysis] : [tail]);
    assert.equal(buffer.take(start + sendDelay + 1), undefined);
  }
});

for (const [depth, previousAge, tailAge, spacing, withPreview] of [
  [4, 599, 512, 61, true],
  [3, 633, 455, 67, false],
  [7, 889, 616, 65, true],
] as const) {
  test('v2 keeps a pending tracked JPEG across a recovering ' + depth + '-frame jump', () => {
    const b = new bufferApi.CameraV2PairBuffer('cam-1');
    const cap = (n: number) => (n === 1 ? 0 : 700 + (n - 5) * spacing);
    const f = (n: number) => ({ ...raw(cap(n)), sequenceNumber: String(n) });
    const t = (n: number) => ({ ...tracked(cap(n)), sequenceNumber: String(n) });
    b.offer(f(1), now + 200);
    b.offer(t(1), now + 200);
    b.take(now + 200);
    for (let n = 2; n <= 3; n++) {
      b.offer(f(n), now + cap(n) + previousAge - 80);
      b.take(now + cap(n) + previousAge - 80);
    }
    const begin = now + cap(4) + previousAge - 30;
    for (let n = 4; n <= 6; n++) b.offer(f(n), begin);
    assert.deepEqual(b.take(begin), [f(4)]);
    b.offer(f(7), now + cap(5) + previousAge);
    assert.deepEqual(b.take(now + cap(5) + previousAge), [f(5)]);
    const end = 5 + depth;
    const at = now + cap(end) + tailAge;
    for (let n = 8; n <= end; n++) b.offer(f(n), at);
    if (withPreview) b.offer({ ...preview(cap(end)), sequenceNumber: String(end) }, at);
    assert.deepEqual(b.take(at), [f(end - 2)]);
    b.offer(t(end - 2), at + 30);
    assert.deepEqual(b.take(at + 30), [t(end - 2)]);
  });
}

for (const repeat of [false, true]) {
  test('v2 congested lead ' + (repeat ? 'rearms after steady delivery' : 'abandons a growing backlog'), () => {
    const b = new bufferApi.CameraV2PairBuffer('cam-1');
    const send = (seq: number, time: number, at: number, analysis = false) => {
      b.offer({ ...raw(time), sequenceNumber: String(seq) }, now + at);
      if (analysis) b.offer({ ...tracked(time), sequenceNumber: String(seq) }, now + at);
    };
    const take = (at: number) => b.take(now + at)?.[0].sequenceNumber;
    const episode = (base: number, start: number) => {
      send(base + 1, start, start + 350, true);
      assert.equal(take(start + 350), String(base + 1));
      send(base + 2, start + 70, start + 420);
      assert.equal(take(start + 420), String(base + 2));
      send(base + 5, start + 390, start + 990);
      assert.equal(take(start + 990), String(base + 5));
      [460, 530, 600, 670, 810, 950].forEach((cap, i) => send(base + 6 + i, start + cap, start + 1500));
      assert.equal(take(start + 1500), String(base + 9));
    };
    episode(0, 0);
    if (!repeat) {
      send(12, 1010, 1720);
      assert.equal(take(1720), '12');
      return;
    }
    take(1510);
    take(1520);
    for (let i = 12; i <= 24; i++) {
      const cap = 1200 + (i - 12) * 67;
      send(i, cap, cap + 350);
      assert.equal(take(cap + 350), String(i));
    }
    episode(24, 2100);
  });
}

test('v2 skips the old lead when the camera has a capture gap inside a recovery burst', () => {
  const b = new bufferApi.CameraV2PairBuffer('cam-1');
  const send = (seq: number, time: number, at: number) =>
    b.offer({ ...raw(time), sequenceNumber: String(seq) }, now + at);
  send(1, 0, 350);
  b.offer({ ...tracked(0), sequenceNumber: '1' }, now + 350);
  assert.equal(b.take(now + 350)?.[0].sequenceNumber, '1');
  send(2, 70, 420);
  assert.equal(b.take(now + 420)?.[0].sequenceNumber, '2');
  send(5, 390, 990);
  assert.equal(b.take(now + 990)?.[0].sequenceNumber, '5');
  [460, 530, 600, 670, 1030, 1100].forEach((cap, i) => send(6 + i, cap, 1500));
  assert.equal(b.take(now + 1500)?.[0].sequenceNumber, '11');
});
