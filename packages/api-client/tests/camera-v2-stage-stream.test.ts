import { expect, it, vi } from 'vitest';
import { processCameraMediaNdjsonStream } from '../src/camera-media-stream';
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
