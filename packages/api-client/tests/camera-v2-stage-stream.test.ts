import { expect, it, vi } from 'vitest';
import {
  createCameraMediaStreamValidationState,
  processCameraMediaNdjsonStream,
  validateCameraMediaFrameEnvelope,
  validateCameraOverlayMetadataEnvelope,
} from '../src/camera-media-stream';
import type { CameraMediaFrame, CameraOverlayV2Frame } from '@smartsite/contracts/camera-preview';

const at = Date.parse('2026-12-05T00:00:00Z');
const session = '11111111-1111-4111-8111-111111111111';
const raw = (seq: number): CameraMediaFrame => ({
  type: 'media-frame',
  mediaVersion: 1,
  cameraExternalId: 'cam-1',
  sessionId: session,
  sequenceNumber: String(seq),
  capturedAt: new Date(at + seq).toISOString(),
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
const preliminary = (seq: number): CameraOverlayV2Frame => {
  const base = tracked(seq) as Extract<CameraOverlayV2Frame, { overlayStage: 'TRACKED_ANALYSIS' }>;
  const copy: Record<string, unknown> = { ...base };
  delete copy.detections;
  delete copy.zoneDetections;
  return {
    ...copy,
    type: 'overlay-metadata',
    overlayVersion: 2,
    overlayStage: 'PRELIMINARY_OBJECT_PREVIEW',
    sourceKind: 'LIVE',
    cameraExternalId: 'cam-1',
    sessionId: session,
    sequenceNumber: String(seq),
    capturedAt: raw(seq).capturedAt,
    width: 1280,
    height: 720,
    zonePolygons: [],
    modelObjects: {
      modelFamily: 'yolo11s',
      experimental: true,
      scope: 'OBJECT_DETECTION_ONLY',
      artifactId: 'fake',
      artifactSha256: 'a'.repeat(64),
      detections: [],
    },
  };
};
const body = (packets: unknown[]) =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(
        new TextEncoder().encode(packets.map((packet) => JSON.stringify(packet)).join('\n') + '\n'),
      );
      controller.close();
    },
  });

it('accepts late tracked metadata after newer preliminary without polluting v1 callback', async () => {
  const observed: CameraOverlayV2Frame[] = [];
  const legacy = vi.fn();
  const frames = vi.fn();
  await processCameraMediaNdjsonStream(
    body([raw(1), raw(5), preliminary(5), tracked(1), tracked(5)]),
    frames,
    {
      overlayMetadataVersion: 2,
      onOverlayV2Metadata: (metadata) => observed.push(metadata),
      onOverlayMetadata: legacy,
      now: () => at + 100,
    },
  );
  expect(observed.map((packet) => [packet.overlayStage, packet.sequenceNumber])).toEqual([
    ['PRELIMINARY_OBJECT_PREVIEW', '5'],
    ['TRACKED_ANALYSIS', '1'],
    ['TRACKED_ANALYSIS', '5'],
  ]);
  expect(frames).toHaveBeenCalledTimes(2);
  expect(legacy).not.toHaveBeenCalled();
});

it('rejects per-stage replay and mismatched camera, session or raw capture identity', async () => {
  for (const bad of [
    preliminary(5),
    { ...tracked(1), cameraExternalId: 'other' },
    { ...tracked(1), sessionId: '22222222-2222-4222-8222-222222222222' },
    { ...tracked(1), capturedAt: raw(2).capturedAt },
  ]) {
    await expect(
      processCameraMediaNdjsonStream(body([raw(1), raw(5), preliminary(5), bad]), vi.fn(), {
        overlayMetadataVersion: 2,
        onOverlayV2Metadata: vi.fn(),
        now: () => at + 100,
      }),
    ).rejects.toThrow();
  }
});

it('resets both stage frontiers on session replacement and keeps v1 opt-in closed', async () => {
  const next = '22222222-2222-4222-8222-222222222222';
  const output = vi.fn();
  await processCameraMediaNdjsonStream(
    body([
      raw(5),
      preliminary(5),
      tracked(5),
      { ...raw(1), sessionId: next },
      { ...preliminary(1), sessionId: next },
      { ...tracked(1), sessionId: next },
    ]),
    vi.fn(),
    {
      overlayMetadataVersion: 2,
      onOverlayV2Metadata: output,
      now: () => at + 100,
    },
  );
  expect(output).toHaveBeenCalledTimes(4);
  await expect(
    processCameraMediaNdjsonStream(body([raw(1), tracked(1)]), vi.fn(), {
      overlayMetadataVersion: 1,
      now: () => at + 100,
    }),
  ).rejects.toThrow();
});

it('rejects v2 retired raw sessions, backwards capture time and preliminary downgrade', async () => {
  const next = '22222222-2222-4222-8222-222222222222';
  for (const packets of [
    [raw(1), { ...raw(1), sessionId: next }, raw(2)],
    [raw(5), { ...raw(6), capturedAt: raw(4).capturedAt }],
    [raw(5), tracked(5), preliminary(5)],
  ])
    await expect(
      processCameraMediaNdjsonStream(body(packets), vi.fn(), {
        overlayMetadataVersion: 2,
        onOverlayV2Metadata: vi.fn(),
        now: () => at + 100,
      }),
    ).rejects.toThrow();
});

it('drops expired v2 packets without advancing stage frontiers or retiring the active session', async () => {
  const nextSession = '22222222-2222-4222-8222-222222222222';
  const t26 = at + 121;
  const t27 = at + 793;
  const t28 = at + 825;
  const t29 = at + 2500;
  const rawTs = (seq: number, ts: number, sessionId = session): CameraMediaFrame => ({
    ...raw(seq),
    sessionId,
    capturedAt: new Date(ts).toISOString(),
  });
  const trackedTs = (seq: number, ts: number, sessionId = session): CameraOverlayV2Frame => ({
    ...tracked(seq),
    sessionId,
    capturedAt: new Date(ts).toISOString(),
  });

  // 1. Standalone v2 overlay validator still throws stale and leaves overlayV2Frontiers untouched.
  const state = createCameraMediaStreamValidationState();
  const r27 = rawTs(27, t27);
  const r28 = rawTs(28, t28);
  const t26Expired = trackedTs(26, t26);
  validateCameraMediaFrameEnvelope(r27, state, { now: () => t27 + 1698 });
  validateCameraMediaFrameEnvelope(r28, state, { now: () => t28 + 1988 });
  expect(() =>
    validateCameraOverlayMetadataEnvelope(t26Expired, state, { now: () => t26 + 2709 }),
  ).toThrowError(/stale/);
  expect(state.overlayV2Frontiers?.size ?? 0).toBe(0);

  // 2. Startup paired expired [expiredRaw(A, 1), expiredOverlay(A, 1), freshRaw(A, 2), freshOverlay(A, 2)]
  const startupExpiredRaw = rawTs(1, t26, session);
  const startupExpiredTracked = trackedTs(1, t26, session);
  const startupFreshRaw = rawTs(2, t29, session);
  const startupFreshTracked = trackedTs(2, t29, session);
  const startupFrames: CameraMediaFrame[] = [];
  const startupOverlays: CameraOverlayV2Frame[] = [];
  await processCameraMediaNdjsonStream(
    body([startupExpiredRaw, startupExpiredTracked, startupFreshRaw, startupFreshTracked]),
    (frame) => startupFrames.push(frame),
    {
      overlayMetadataVersion: 2,
      onOverlayV2Metadata: (overlay) => startupOverlays.push(overlay),
      now: () => t29 + 400,
    },
  );
  expect(startupFrames.map((f) => [f.sessionId, f.sequenceNumber])).toEqual([[session, '2']]);
  expect(startupOverlays.map((o) => [o.sessionId, o.overlayStage, o.sequenceNumber])).toEqual([
    [session, 'TRACKED_ANALYSIS', '2'],
  ]);

  // 3. Stream consumer drops late tracked(26, age=2709ms) and dropped new-session paired
  // [expiredRaw(S2, 1), expiredOverlay(S2, 1)] without retiring active session S1 or advancing
  // frontiers, then delivers fresh S1 raw(29) + tracked(29).
  const expiredOtherSessionRaw = rawTs(1, t26, nextSession);
  const expiredOtherSessionTracked = trackedTs(1, t26, nextSession);
  const r29 = rawTs(29, t29);
  const t29Overlay = trackedTs(29, t29);
  const streamClocks = [
    t27 + 1698,
    t28 + 1988,
    t26 + 2709,
    t26 + 2750,
    t26 + 2760,
    t29 + 400,
    t29 + 400,
  ];
  let idx = 0;
  const deliveredFrames: CameraMediaFrame[] = [];
  const deliveredOverlays: CameraOverlayV2Frame[] = [];

  await processCameraMediaNdjsonStream(
    body([
      r27,
      r28,
      t26Expired,
      expiredOtherSessionRaw,
      expiredOtherSessionTracked,
      r29,
      t29Overlay,
    ]),
    (frame) => deliveredFrames.push(frame),
    {
      overlayMetadataVersion: 2,
      onOverlayV2Metadata: (overlay) => deliveredOverlays.push(overlay),
      now: () => streamClocks[Math.min(idx++, streamClocks.length - 1)]!,
    },
  );
  expect(deliveredFrames.map((f) => [f.sessionId, f.sequenceNumber])).toEqual([
    [session, '27'],
    [session, '28'],
    [session, '29'],
  ]);
  expect(deliveredOverlays.map((o) => [o.sessionId, o.overlayStage, o.sequenceNumber])).toEqual([
    [session, 'TRACKED_ANALYSIS', '29'],
  ]);

  // 4. Once a FRESH packet switches to S2, S1 IS retired and a fresh S1 replay rejects.
  const freshS1 = rawTs(27, t29 - 100, session);
  const freshS2 = rawTs(1, t29, nextSession);
  const freshRetiredS1 = rawTs(30, t29 + 50, session);
  await expect(
    processCameraMediaNdjsonStream(body([freshS1, freshS2, freshRetiredS1]), vi.fn(), {
      overlayMetadataVersion: 2,
      onOverlayV2Metadata: vi.fn(),
      now: () => t29 + 400,
    }),
  ).rejects.toThrowError(/Retired camera stream session/);
});

const liveFace = { displayName: 'Công Nhân A', expiresAt: new Date(at + 3000).toISOString() };
const person = {
  trackId: 21,
  active: true,
  label: 'Person',
  confidence: 0.95,
  boundingBox: { x1: 0.1, y1: 0.2, x2: 0.4, y2: 0.8 },
  ppeStatus: { HARD_HAT: 'PRESENT', SAFETY_VEST: 'PRESENT' },
  alertState: 'COMPLIANT',
  liveFace,
};
const named = {
  ...tracked(1),
  detections: [person],
  zoneDetections: [{ ...person, regionId: 'r1' }],
};
const view = (packet: unknown, onOverlayV2Metadata = vi.fn(), now = at + 100) =>
  processCameraMediaNdjsonStream(body([raw(1), packet]), vi.fn(), {
    transport: 'websocket',
    liveFaceRequested: true,
    overlayMetadataVersion: 2,
    onOverlayV2Metadata,
    now: () => now,
  });

it('delivers backend names on compliant tracked people only to websocket v2 viewers', async () => {
  const output = vi.fn();
  await view(named, output);
  expect(output).toHaveBeenCalledWith(named);
  await expect(
    processCameraMediaNdjsonStream(body([raw(1), named]), vi.fn(), {
      transport: 'websocket',
      liveFaceRequested: false,
      overlayMetadataVersion: 2,
      onOverlayV2Metadata: vi.fn(),
      now: () => at + 100,
    }),
  ).rejects.toThrow();
  await expect(
    processCameraMediaNdjsonStream(body([raw(1), named]), vi.fn(), {
      overlayMetadataVersion: 2,
      onOverlayV2Metadata: vi.fn(),
      now: () => at + 100,
    }),
  ).rejects.toThrow();
});

it.each([100, 3101])(
  'strips invalid viewer TTLs without losing the tracked packet (%i)',
  async (expiry) => {
    const output = vi.fn();
    await view(
      {
        ...named,
        detections: [
          { ...person, liveFace: { ...liveFace, expiresAt: new Date(at + expiry).toISOString() } },
        ],
        zoneDetections: [],
      },
      output,
      at + 100,
    );
    expect(output).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(output.mock.calls)).not.toContain('liveFace');
  },
);

it('rejects misplaced names, unknown keys, malformed detections and inconsistent names', async () => {
  for (const packet of [
    { ...raw(2), liveFace },
    { ...preliminary(1), liveFace },
    { ...tracked(1), liveFace },
    { ...named, detections: [{ ...person, workerId: 'fake' }] },
    { ...named, detections: [{ ...person, boundingBox: {} }] },
    { ...named, detections: [{ ...person, liveFace: { ...liveFace, displayName: 'Other' } }] },
    ...[
      null,
      {},
      { ...liveFace, workerId: 'fake' },
      { ...liveFace, displayName: ' ' },
      { ...liveFace, displayName: 'A\u202eB' },
      { ...liveFace, expiresAt: 'tomorrow' },
    ].map((face) => ({ ...named, detections: [{ ...person, liveFace: face }] })),
  ])
    await expect(view(packet)).rejects.toThrow();
});

it('rejects duplicate name keys on the original wire message', async () => {
  const line = JSON.stringify(named).replace(
    '"displayName":',
    '"displayName":"fake","displayName":',
  );
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      c.enqueue(new TextEncoder().encode(JSON.stringify(raw(1)) + '\n' + line + '\n'));
      c.close();
    },
  });
  await expect(
    processCameraMediaNdjsonStream(stream, vi.fn(), {
      transport: 'websocket',
      liveFaceRequested: true,
      overlayMetadataVersion: 2,
      onOverlayV2Metadata: vi.fn(),
      now: () => at + 100,
    }),
  ).rejects.toThrow();
});
