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
