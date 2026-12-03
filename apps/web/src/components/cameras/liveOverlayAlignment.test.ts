import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MAX_MOVING_OVERLAY_LAG_MS,
  DEFAULT_MAX_PREVIEW_AHEAD_MS,
  areLiveOverlayDimensionsAligned,
  resolveLiveOverlayAlignment,
} from './liveOverlayAlignment';
import { parseScopedRealtimePreview, type ScopedDecodedPreview } from './scopedRealtimePreview';

const SESSION_A = '11111111-1111-4111-8111-111111111111';
const SESSION_B = '22222222-2222-4222-8222-222222222222';

function makePreview(overrides?: {
  cameraExternalId?: string;
  sessionId?: string;
  sequenceNumber?: string;
  capturedAt?: string;
  width?: number;
  height?: number;
  naturalWidth?: number;
  naturalHeight?: number;
  zoneAnchor?: 'BOTTOM_CENTER' | 'BOX_CENTER';
  personX1?: number;
}): ScopedDecodedPreview {
  const width = overrides?.width ?? 640;
  const height = overrides?.height ?? 360;
  const x1 = overrides?.personX1 ?? 0.2;
  const frame = parseScopedRealtimePreview({
    type: 'frame',
    previewVersion: 1,
    cameraExternalId: overrides?.cameraExternalId ?? 'cam-north-01',
    sessionId: overrides?.sessionId ?? SESSION_A,
    sequenceNumber: overrides?.sequenceNumber ?? '42',
    capturedAt: overrides?.capturedAt ?? '2026-11-26T10:00:00.000Z',
    width,
    height,
    imageDataUrl: 'data:image/jpeg;base64,/9j/2Q==',
    ...(overrides?.zoneAnchor ? { zoneAnchor: overrides.zoneAnchor } : {}),
    zonePolygons: [
      {
        regionId: 'zone-crane-01',
        geometryVersion: 3,
        coordinates: [
          [0.1, 0.2],
          [0.8, 0.2],
          [0.8, 0.9],
          [0.1, 0.9],
        ],
      },
    ],
    detections: [
      {
        trackId: 7,
        confidence: 0.93,
        active: true,
        label: 'MISSING HARD HAT',
        boundingBox: {
          x1,
          y1: 0.25,
          x2: Math.min(0.95, x1 + 0.15),
          y2: 0.75,
          coordinateSpace: 'NORMALIZED_0_1',
        },
        ppeStatus: { HARD_HAT: 'MISSING', SAFETY_VEST: 'PRESENT' },
        alertState: 'CONFIRMED',
        confirmedMissingItems: ['HARD_HAT'],
        regionId: 'zone-crane-01',
      },
    ],
    zoneDetections: [
      {
        trackId: 7,
        confidence: 0.93,
        active: true,
        label: 'ZONE ENTRY',
        boundingBox: {
          x1,
          y1: 0.25,
          x2: Math.min(0.95, x1 + 0.15),
          y2: 0.75,
          coordinateSpace: 'NORMALIZED_0_1',
        },
        ppeStatus: { HARD_HAT: 'MISSING', SAFETY_VEST: 'PRESENT' },
        alertState: 'CONFIRMED',
        regionId: 'zone-crane-01',
      },
    ],
  });
  const image = {
    naturalWidth: overrides?.naturalWidth ?? width,
    naturalHeight: overrides?.naturalHeight ?? height,
  } as HTMLImageElement;
  return { frame, image };
}

function makeRawFrame(overrides?: {
  cameraExternalId?: string;
  sessionId?: string;
  sequenceNumber?: string;
  capturedAt?: string;
  width?: number;
  height?: number;
}) {
  return {
    type: 'media-frame' as const,
    mediaVersion: 1 as const,
    cameraExternalId: overrides?.cameraExternalId ?? 'cam-north-01',
    sessionId: overrides?.sessionId ?? SESSION_A,
    sequenceNumber: overrides?.sequenceNumber ?? '42',
    capturedAt: overrides?.capturedAt ?? '2026-11-26T10:00:00.000Z',
    width: overrides?.width ?? 640,
    height: overrides?.height ?? 360,
    imageDataUrl: 'data:image/jpeg;base64,/9j/2Q==',
  };
}

describe('areLiveOverlayDimensionsAligned', () => {
  it('accepts exact matching dimensions within media bounds', () => {
    expect(areLiveOverlayDimensionsAligned(640, 480, 640, 480)).toBe(true);
    expect(areLiveOverlayDimensionsAligned(640, 360, 640, 360)).toBe(true);
    expect(areLiveOverlayDimensionsAligned(320, 240, 320, 240)).toBe(true);
  });

  it('accepts proportional 640px-capped raw media frames derived from HD (>640px) analyzed previews', () => {
    expect(areLiveOverlayDimensionsAligned(640, 360, 1280, 720)).toBe(true);
    expect(areLiveOverlayDimensionsAligned(640, 480, 1280, 960)).toBe(true);
    expect(areLiveOverlayDimensionsAligned(360, 640, 720, 1280)).toBe(true);
    expect(areLiveOverlayDimensionsAligned(640, 360, 1000, 563)).toBe(true);
  });

  it('rejects aspect-ratio mismatches, rotations, unexpected resizes, and non-positive values', () => {
    expect(areLiveOverlayDimensionsAligned(640, 360, 640, 480)).toBe(false);
    expect(areLiveOverlayDimensionsAligned(640, 480, 1280, 720)).toBe(false);
    expect(areLiveOverlayDimensionsAligned(360, 640, 1280, 720)).toBe(false);
    expect(areLiveOverlayDimensionsAligned(640, 360, 720, 1280)).toBe(false);
    expect(areLiveOverlayDimensionsAligned(320, 180, 640, 360)).toBe(false);
    expect(areLiveOverlayDimensionsAligned(480, 270, 1280, 720)).toBe(false);
    expect(areLiveOverlayDimensionsAligned(0, 360, 640, 360)).toBe(false);
    expect(areLiveOverlayDimensionsAligned(640, -1, 640, 360)).toBe(false);
    expect(areLiveOverlayDimensionsAligned(640.5, 360, 640, 360)).toBe(false);
  });
});

describe('resolveLiveOverlayAlignment (tight motion sync, static zone geometry, exact vs approximate)', () => {
  it('uses a tight default moving-overlay sync window (<=250ms) and strict ahead guard (<=50ms)', () => {
    expect(DEFAULT_MAX_MOVING_OVERLAY_LAG_MS).toBe(250);
    expect(DEFAULT_MAX_PREVIEW_AHEAD_MS).toBe(50);
  });

  it('returns ALIGNED_EXACT only when capture sequenceNumber and capturedAt match identically', () => {
    const rawFrame = makeRawFrame({
      sequenceNumber: '42',
      capturedAt: '2026-11-26T10:00:00.000Z',
    });
    const rawImage = { naturalWidth: 640, naturalHeight: 360 } as HTMLImageElement;
    const preview = makePreview({
      sequenceNumber: '42',
      capturedAt: '2026-11-26T10:00:00.000Z',
      width: 1280,
      height: 720,
      zoneAnchor: 'BOX_CENTER',
    });

    const result = resolveLiveOverlayAlignment({
      aiPaused: false,
      observationMode: 'zone',
      expectedCameraExternalId: 'cam-north-01',
      rawStatus: 'LIVE',
      rawImage,
      rawFrame,
      preview,
      previewStatus: 'LIVE',
      previewSourceKind: 'LIVE',
      previewErrorStatus: null,
      previewIsLoading: false,
    });

    expect(result.status).toBe('ALIGNED_EXACT');
    if (result.status !== 'ALIGNED_EXACT') throw new Error('Expected ALIGNED_EXACT');
    expect(result.overlay.syncPrecision).toBe('EXACT');
    expect(result.overlay.timeDeltaMs).toBe(0);
    expect(result.overlay.zoneAnchor).toBe('BOX_CENTER');
    expect(result.staticGeometry?.zonePolygons).toHaveLength(1);
  });

  it('prefers an exact same-sequence/same-time candidate over an approximate newer/older preview when available', () => {
    const rawImage = { naturalWidth: 640, naturalHeight: 360 } as HTMLImageElement;
    const rawFrame = makeRawFrame({
      sequenceNumber: '101',
      capturedAt: '2026-11-26T10:00:00.100Z',
    });
    const exactCandidate = makePreview({
      sequenceNumber: '101',
      capturedAt: '2026-11-26T10:00:00.100Z',
      personX1: 0.35,
    }).frame;
    const latestPreview = makePreview({
      sequenceNumber: '102',
      capturedAt: '2026-11-26T10:00:00.200Z',
      personX1: 0.45,
    });

    const result = resolveLiveOverlayAlignment({
      aiPaused: false,
      observationMode: 'ppe',
      expectedCameraExternalId: 'cam-north-01',
      rawStatus: 'LIVE',
      rawImage,
      rawFrame,
      preview: latestPreview,
      candidatePreviews: [exactCandidate, latestPreview.frame],
      previewStatus: 'LIVE',
      previewSourceKind: 'LIVE',
      previewErrorStatus: null,
      previewIsLoading: false,
    });

    expect(result.status).toBe('ALIGNED_EXACT');
    if (result.status !== 'ALIGNED_EXACT') throw new Error('Expected ALIGNED_EXACT');
    expect(result.overlay.syncPrecision).toBe('EXACT');
    expect(result.overlay.sequenceNumber).toBe('101');
    expect(result.overlay.detections[0]?.boundingBox?.x1).toBe(0.35);
  });

  it('classifies short lag (<=250ms) on a different capture sequence as ALIGNED_APPROXIMATE, never EXACT', () => {
    const rawImage = { naturalWidth: 640, naturalHeight: 360 } as HTMLImageElement;
    const preview = makePreview({
      sequenceNumber: '100',
      capturedAt: '2026-11-26T10:00:00.000Z',
      width: 1280,
      height: 720,
    });

    const at250 = resolveLiveOverlayAlignment({
      aiPaused: false,
      observationMode: 'ppe',
      expectedCameraExternalId: 'cam-north-01',
      rawStatus: 'LIVE',
      rawImage,
      rawFrame: makeRawFrame({
        sequenceNumber: '102',
        capturedAt: '2026-11-26T10:00:00.250Z',
      }),
      preview,
      previewStatus: 'LIVE',
      previewSourceKind: 'LIVE',
      previewErrorStatus: null,
      previewIsLoading: false,
    });

    expect(at250.status).toBe('ALIGNED_APPROXIMATE');
    if (at250.status !== 'ALIGNED_APPROXIMATE') throw new Error('Expected ALIGNED_APPROXIMATE');
    expect(at250.overlay.syncPrecision).toBe('APPROXIMATE');
    expect(at250.overlay.timeDeltaMs).toBe(250);
    expect(at250.staticGeometry?.zonePolygons).toHaveLength(1);
  });

  it('withholds moving person/PPE/zone-event overlays when motion lag exceeds 250ms (e.g. 251ms..1900ms) while preserving static validated zone geometry', () => {
    const rawImage = { naturalWidth: 640, naturalHeight: 360 } as HTMLImageElement;
    const preview = makePreview({
      sequenceNumber: '100',
      capturedAt: '2026-11-26T10:00:00.000Z',
      width: 1280,
      height: 720,
    });

    for (const [seq, iso, expectedDelta] of [
      ['103', '2026-11-26T10:00:00.251Z', 251],
      ['105', '2026-11-26T10:00:00.500Z', 500],
      ['118', '2026-11-26T10:00:01.800Z', 1800],
    ] as const) {
      const res = resolveLiveOverlayAlignment({
        aiPaused: false,
        observationMode: 'zone',
        expectedCameraExternalId: 'cam-north-01',
        rawStatus: 'LIVE',
        rawImage,
        rawFrame: makeRawFrame({ sequenceNumber: seq, capturedAt: iso }),
        preview,
        previewStatus: 'LIVE',
        previewSourceKind: 'LIVE',
        previewErrorStatus: null,
        previewIsLoading: false,
      });

      expect(res.status).toBe('STALE_TIME_ALIGNMENT');
      expect(res.overlay).toBeNull();
      expect(res.timeDeltaMs).toBe(expectedDelta);
      // Static validated zone geometry stays intact on continuous raw video
      expect(res.staticGeometry).not.toBeNull();
      expect(res.staticGeometry?.zonePolygons).toHaveLength(1);
    }
  });

  it('rejects preview timestamps materially ahead of raw (>50ms) for moving overlays while keeping static zone geometry', () => {
    const rawImage = { naturalWidth: 640, naturalHeight: 360 } as HTMLImageElement;
    const result = resolveLiveOverlayAlignment({
      aiPaused: false,
      observationMode: 'ppe',
      expectedCameraExternalId: 'cam-north-01',
      rawStatus: 'LIVE',
      rawImage,
      rawFrame: makeRawFrame({
        sequenceNumber: '100',
        capturedAt: '2026-11-26T10:00:00.000Z',
      }),
      preview: makePreview({
        sequenceNumber: '101',
        capturedAt: '2026-11-26T10:00:00.120Z',
      }),
      previewStatus: 'LIVE',
      previewSourceKind: 'LIVE',
      previewErrorStatus: null,
      previewIsLoading: false,
    });

    expect(result.status).toBe('PREVIEW_AHEAD_OF_RAW');
    expect(result.overlay).toBeNull();
    expect(result.timeDeltaMs).toBe(120);
    expect(result.staticGeometry?.zonePolygons).toHaveLength(1);
  });

  it('rejects regressing preview sequence numbers completely (drops both moving overlays and static geometry)', () => {
    const rawImage = { naturalWidth: 640, naturalHeight: 360 } as HTMLImageElement;
    const regressed = resolveLiveOverlayAlignment({
      aiPaused: false,
      observationMode: 'zone',
      expectedCameraExternalId: 'cam-north-01',
      rawStatus: 'LIVE',
      rawImage,
      rawFrame: makeRawFrame({
        sequenceNumber: '105',
        capturedAt: '2026-11-26T10:00:00.500Z',
      }),
      preview: makePreview({
        sequenceNumber: '103',
        capturedAt: '2026-11-26T10:00:00.400Z',
      }),
      previousPreviewSequence: 104n,
      previewStatus: 'LIVE',
      previewSourceKind: 'LIVE',
      previewErrorStatus: null,
      previewIsLoading: false,
    });

    expect(regressed.status).toBe('REGRESSING_SEQUENCE');
    expect(regressed.overlay).toBeNull();
    expect(regressed.staticGeometry).toBeNull();
  });

  it('rejects sequence-vs-timestamp contradictions (same sequence with different time, or older sequence with newer time)', () => {
    const rawImage = { naturalWidth: 640, naturalHeight: 360 } as HTMLImageElement;

    const sameSeqDiffTime = resolveLiveOverlayAlignment({
      aiPaused: false,
      observationMode: 'ppe',
      expectedCameraExternalId: 'cam-north-01',
      rawStatus: 'LIVE',
      rawImage,
      rawFrame: makeRawFrame({
        sequenceNumber: '50',
        capturedAt: '2026-11-26T10:00:00.000Z',
      }),
      preview: makePreview({
        sequenceNumber: '50',
        capturedAt: '2026-11-26T10:00:00.050Z',
      }),
      previewStatus: 'LIVE',
      previewSourceKind: 'LIVE',
      previewErrorStatus: null,
      previewIsLoading: false,
    });
    expect(sameSeqDiffTime.status).toBe('REGRESSING_SEQUENCE');
    expect(sameSeqDiffTime.overlay).toBeNull();
    expect(sameSeqDiffTime.staticGeometry).toBeNull();

    const olderSeqNewerTime = resolveLiveOverlayAlignment({
      aiPaused: false,
      observationMode: 'ppe',
      expectedCameraExternalId: 'cam-north-01',
      rawStatus: 'LIVE',
      rawImage,
      rawFrame: makeRawFrame({
        sequenceNumber: '52',
        capturedAt: '2026-11-26T10:00:00.100Z',
      }),
      preview: makePreview({
        sequenceNumber: '50',
        capturedAt: '2026-11-26T10:00:00.140Z',
      }),
      previewStatus: 'LIVE',
      previewSourceKind: 'LIVE',
      previewErrorStatus: null,
      previewIsLoading: false,
    });
    expect(olderSeqNewerTime.status).toBe('REGRESSING_SEQUENCE');
    expect(olderSeqNewerTime.overlay).toBeNull();
    expect(olderSeqNewerTime.staticGeometry).toBeNull();
  });

  it('tracks a fast-moving synthetic person across exact -> approximate (<=250ms) -> static-only (>250ms) -> exact recovery', () => {
    const rawImage = { naturalWidth: 640, naturalHeight: 360 } as HTMLImageElement;
    const preview100 = makePreview({
      sequenceNumber: '100',
      capturedAt: '2026-11-26T10:00:00.000Z',
      personX1: 0.15,
    });
    const preview104 = makePreview({
      sequenceNumber: '104',
      capturedAt: '2026-11-26T10:00:00.400Z',
      personX1: 0.47,
    });

    // t=0ms (seq 100): exact match
    const r0 = resolveLiveOverlayAlignment({
      aiPaused: false,
      observationMode: 'ppe',
      expectedCameraExternalId: 'cam-north-01',
      rawStatus: 'LIVE',
      rawImage,
      rawFrame: makeRawFrame({ sequenceNumber: '100', capturedAt: '2026-11-26T10:00:00.000Z' }),
      preview: preview100,
      previewStatus: 'LIVE',
      previewSourceKind: 'LIVE',
      previewErrorStatus: null,
      previewIsLoading: false,
    });
    expect(r0.status).toBe('ALIGNED_EXACT');

    // t=200ms (seq 102): approximate sync (200ms <= 250ms)
    const r2 = resolveLiveOverlayAlignment({
      aiPaused: false,
      observationMode: 'ppe',
      expectedCameraExternalId: 'cam-north-01',
      rawStatus: 'LIVE',
      rawImage,
      rawFrame: makeRawFrame({ sequenceNumber: '102', capturedAt: '2026-11-26T10:00:00.200Z' }),
      preview: preview100,
      previewStatus: 'LIVE',
      previewSourceKind: 'LIVE',
      previewErrorStatus: null,
      previewIsLoading: false,
    });
    expect(r2.status).toBe('ALIGNED_APPROXIMATE');

    // t=300ms (seq 103): fast-moving person shifted too far (>250ms) -> drop moving box, KEEP static zone geometry
    const r3 = resolveLiveOverlayAlignment({
      aiPaused: false,
      observationMode: 'ppe',
      expectedCameraExternalId: 'cam-north-01',
      rawStatus: 'LIVE',
      rawImage,
      rawFrame: makeRawFrame({ sequenceNumber: '103', capturedAt: '2026-11-26T10:00:00.300Z' }),
      preview: preview100,
      previewStatus: 'LIVE',
      previewSourceKind: 'LIVE',
      previewErrorStatus: null,
      previewIsLoading: false,
    });
    expect(r3.status).toBe('STALE_TIME_ALIGNMENT');
    expect(r3.overlay).toBeNull();
    expect(r3.staticGeometry?.zonePolygons).toHaveLength(1);

    // t=400ms (seq 104): fresh preview arrives on exact frame -> exact match resumes
    const r4 = resolveLiveOverlayAlignment({
      aiPaused: false,
      observationMode: 'ppe',
      expectedCameraExternalId: 'cam-north-01',
      rawStatus: 'LIVE',
      rawImage,
      rawFrame: makeRawFrame({ sequenceNumber: '104', capturedAt: '2026-11-26T10:00:00.400Z' }),
      preview: preview104,
      previousPreviewSequence: 100n,
      previewStatus: 'LIVE',
      previewSourceKind: 'LIVE',
      previewErrorStatus: null,
      previewIsLoading: false,
    });
    expect(r4.status).toBe('ALIGNED_EXACT');
    if (r4.status !== 'ALIGNED_EXACT') throw new Error('Expected ALIGNED_EXACT');
    expect(r4.overlay.detections[0]?.boundingBox?.x1).toBe(0.47);
  });

  it('rejects REPLAY, camera/session/dimension mismatches, PAUSED, RAW_NOT_READY, ACCESS_RESTRICTED, CONNECTING, and UNAVAILABLE with null staticGeometry', () => {
    const rawImage = { naturalWidth: 640, naturalHeight: 360 } as HTMLImageElement;
    const rawFrame = makeRawFrame();

    const replay = resolveLiveOverlayAlignment({
      aiPaused: false,
      observationMode: 'ppe',
      expectedCameraExternalId: 'cam-north-01',
      rawStatus: 'LIVE',
      rawImage,
      rawFrame,
      preview: makePreview(),
      previewStatus: 'REPLAY',
      previewSourceKind: 'REPLAY',
      previewErrorStatus: null,
      previewIsLoading: false,
    });
    expect(replay.status).toBe('UNSUPPORTED_SOURCE');
    expect(replay.staticGeometry).toBeNull();

    const wrongCamera = resolveLiveOverlayAlignment({
      aiPaused: false,
      observationMode: 'ppe',
      expectedCameraExternalId: 'cam-north-01',
      rawStatus: 'LIVE',
      rawImage,
      rawFrame,
      preview: makePreview({ cameraExternalId: 'cam-south-02' }),
      previewStatus: 'LIVE',
      previewSourceKind: 'LIVE',
      previewErrorStatus: null,
      previewIsLoading: false,
    });
    expect(wrongCamera.status).toBe('MISMATCH_CAMERA');
    expect(wrongCamera.staticGeometry).toBeNull();

    const wrongSession = resolveLiveOverlayAlignment({
      aiPaused: false,
      observationMode: 'zone',
      expectedCameraExternalId: 'cam-north-01',
      rawStatus: 'LIVE',
      rawImage,
      rawFrame: makeRawFrame({ sessionId: SESSION_A }),
      preview: makePreview({ sessionId: SESSION_B }),
      previewStatus: 'LIVE',
      previewSourceKind: 'LIVE',
      previewErrorStatus: null,
      previewIsLoading: false,
    });
    expect(wrongSession.status).toBe('MISMATCH_SESSION');
    expect(wrongSession.staticGeometry).toBeNull();

    const wrongAspect = resolveLiveOverlayAlignment({
      aiPaused: false,
      observationMode: 'ppe',
      expectedCameraExternalId: 'cam-north-01',
      rawStatus: 'LIVE',
      rawImage,
      rawFrame,
      preview: makePreview({ width: 640, height: 480 }),
      previewStatus: 'LIVE',
      previewSourceKind: 'LIVE',
      previewErrorStatus: null,
      previewIsLoading: false,
    });
    expect(wrongAspect.status).toBe('MISMATCH_DIMENSIONS');
    expect(wrongAspect.staticGeometry).toBeNull();

    expect(
      resolveLiveOverlayAlignment({
        aiPaused: true,
        observationMode: 'ppe',
        expectedCameraExternalId: 'cam-north-01',
        rawStatus: 'LIVE',
        rawImage,
        rawFrame,
        preview: makePreview(),
        previewStatus: 'LIVE',
        previewSourceKind: 'LIVE',
        previewErrorStatus: null,
        previewIsLoading: false,
      }).status,
    ).toBe('PAUSED');

    expect(
      resolveLiveOverlayAlignment({
        aiPaused: false,
        observationMode: 'ppe',
        expectedCameraExternalId: 'cam-north-01',
        rawStatus: 'CONNECTING',
        rawImage: null,
        rawFrame: null,
        preview: makePreview(),
        previewStatus: 'LIVE',
        previewSourceKind: 'LIVE',
        previewErrorStatus: null,
        previewIsLoading: false,
      }).status,
    ).toBe('RAW_NOT_READY');

    expect(
      resolveLiveOverlayAlignment({
        aiPaused: false,
        observationMode: 'ppe',
        expectedCameraExternalId: 'cam-north-01',
        rawStatus: 'LIVE',
        rawImage,
        rawFrame,
        preview: null,
        previewStatus: 'UNAVAILABLE',
        previewSourceKind: null,
        previewErrorStatus: 403,
        previewIsLoading: false,
      }).status,
    ).toBe('ACCESS_RESTRICTED');

    expect(
      resolveLiveOverlayAlignment({
        aiPaused: false,
        observationMode: 'ppe',
        expectedCameraExternalId: 'cam-north-01',
        rawStatus: 'LIVE',
        rawImage,
        rawFrame,
        preview: null,
        previewStatus: 'CONNECTING',
        previewSourceKind: null,
        previewErrorStatus: null,
        previewIsLoading: true,
      }).status,
    ).toBe('CONNECTING');

    expect(
      resolveLiveOverlayAlignment({
        aiPaused: false,
        observationMode: 'ppe',
        expectedCameraExternalId: 'cam-north-01',
        rawStatus: 'LIVE',
        rawImage,
        rawFrame,
        preview: null,
        previewStatus: 'UNAVAILABLE',
        previewSourceKind: null,
        previewErrorStatus: 503,
        previewIsLoading: false,
      }).status,
    ).toBe('UNAVAILABLE');
  });

  it('preserves modelObjects only from the exact aligned candidate and withholds them on stale, foreign-camera, or mismatched-session frames', () => {
    const rawImage = { naturalWidth: 640, naturalHeight: 360 } as HTMLImageElement;
    const rawFrame = makeRawFrame({
      sequenceNumber: '100',
      capturedAt: '2026-11-26T10:00:00.000Z',
    });
    const hookObjects = {
      modelFamily: 'yolo11s' as const,
      experimental: true as const,
      scope: 'OBJECT_DETECTION_ONLY' as const,
      artifactId: 'person-anchored-ppe',
      artifactSha256: 'a'.repeat(64),
      detections: [
        {
          classId: 11,
          className: 'Mask' as const,
          confidence: 0.78,
          boundingBox: {
            x1: 0.3,
            y1: 0.2,
            x2: 0.4,
            y2: 0.3,
            coordinateSpace: 'NORMALIZED_0_1' as const,
          },
        },
        {
          classId: 14,
          className: 'Lanyard-Hook' as const,
          confidence: 0.85,
          boundingBox: {
            x1: 0.5,
            y1: 0.5,
            x2: 0.6,
            y2: 0.6,
            coordinateSpace: 'NORMALIZED_0_1' as const,
          },
        },
      ],
    };
    const exactCandidate = {
      ...makePreview({
        sequenceNumber: '100',
        capturedAt: '2026-11-26T10:00:00.000Z',
      }).frame,
      modelObjects: hookObjects,
    };
    const aheadOverlay = {
      ...makePreview({
        sequenceNumber: '102',
        capturedAt: '2026-11-26T10:00:00.200Z',
      }).frame,
      modelObjects: undefined,
    };

    const aligned = resolveLiveOverlayAlignment({
      aiPaused: false,
      observationMode: 'ppe',
      expectedCameraExternalId: 'cam-north-01',
      rawStatus: 'LIVE',
      rawImage,
      rawFrame,
      preview: null,
      overlayMetadata: aheadOverlay,
      candidatePreviews: [exactCandidate, aheadOverlay],
      previewStatus: 'LIVE',
      previewSourceKind: 'LIVE',
      previewErrorStatus: null,
      previewIsLoading: false,
    });
    expect(aligned.status).toBe('ALIGNED_EXACT');
    expect(aligned.overlay?.modelObjects).toEqual(hookObjects);

    const stale = resolveLiveOverlayAlignment({
      aiPaused: false,
      observationMode: 'ppe',
      expectedCameraExternalId: 'cam-north-01',
      rawStatus: 'LIVE',
      rawImage,
      rawFrame: makeRawFrame({
        sequenceNumber: '106',
        capturedAt: '2026-11-26T10:00:00.700Z',
      }),
      preview: null,
      overlayMetadata: exactCandidate,
      candidatePreviews: [exactCandidate],
      previewStatus: 'LIVE',
      previewSourceKind: 'LIVE',
      previewErrorStatus: null,
      previewIsLoading: false,
    });
    expect(stale.status).toBe('STALE_TIME_ALIGNMENT');
    expect(stale.overlay).toBeNull();

    const foreignCamera = resolveLiveOverlayAlignment({
      aiPaused: false,
      observationMode: 'ppe',
      expectedCameraExternalId: 'cam-north-01',
      rawStatus: 'LIVE',
      rawImage,
      rawFrame,
      preview: null,
      overlayMetadata: { ...exactCandidate, cameraExternalId: 'cam-foreign-99' },
      candidatePreviews: [],
      previewStatus: 'LIVE',
      previewSourceKind: 'LIVE',
      previewErrorStatus: null,
      previewIsLoading: false,
    });
    expect(foreignCamera.status).toBe('MISMATCH_CAMERA');
    expect(foreignCamera.overlay).toBeNull();

    const wrongSession = resolveLiveOverlayAlignment({
      aiPaused: false,
      observationMode: 'ppe',
      expectedCameraExternalId: 'cam-north-01',
      rawStatus: 'LIVE',
      rawImage,
      rawFrame,
      preview: null,
      overlayMetadata: { ...exactCandidate, sessionId: SESSION_B },
      candidatePreviews: [],
      previewStatus: 'LIVE',
      previewSourceKind: 'LIVE',
      previewErrorStatus: null,
      previewIsLoading: false,
    });
    expect(wrongSession.status).toBe('MISMATCH_SESSION');
    expect(wrongSession.overlay).toBeNull();
  });

  it('rejects approximate moving overlays (even <=250ms lag) when allowApproximate is false or forbidMovingOverlay is true while preserving static zone geometry', () => {
    const rawImage = { naturalWidth: 640, naturalHeight: 360 } as HTMLImageElement;
    const rawFrame = makeRawFrame({
      sequenceNumber: '105',
      capturedAt: '2026-11-26T10:00:00.100Z',
    });
    const olderOverlay = makePreview({
      sequenceNumber: '100',
      capturedAt: '2026-11-26T10:00:00.000Z',
    }).frame;

    const exactOnly = resolveLiveOverlayAlignment({
      aiPaused: false,
      observationMode: 'ppe',
      expectedCameraExternalId: 'cam-north-01',
      rawStatus: 'LIVE',
      rawImage,
      rawFrame,
      preview: null,
      overlayMetadata: olderOverlay,
      candidatePreviews: [olderOverlay],
      previewStatus: 'LIVE',
      previewSourceKind: 'LIVE',
      previewErrorStatus: null,
      previewIsLoading: false,
      maxMovingLagMs: 0,
      maxPreviewAheadMs: 0,
      allowApproximate: false,
    });
    expect(exactOnly.status).toBe('STALE_TIME_ALIGNMENT');
    expect(exactOnly.overlay).toBeNull();
    expect(exactOnly.staticGeometry?.zonePolygons).toHaveLength(1);

    const forbiddenMoving = resolveLiveOverlayAlignment({
      aiPaused: false,
      observationMode: 'ppe',
      expectedCameraExternalId: 'cam-north-01',
      rawStatus: 'LIVE',
      rawImage,
      rawFrame: makeRawFrame({
        sequenceNumber: '100',
        capturedAt: '2026-11-26T10:00:00.000Z',
      }),
      preview: null,
      overlayMetadata: olderOverlay,
      candidatePreviews: [],
      previewStatus: 'LIVE',
      previewSourceKind: 'LIVE',
      previewErrorStatus: null,
      previewIsLoading: false,
      maxMovingLagMs: 0,
      maxPreviewAheadMs: 0,
      allowApproximate: false,
      forbidMovingOverlay: true,
    });
    expect(forbiddenMoving.status).toBe('STALE_TIME_ALIGNMENT');
    expect(forbiddenMoving.overlay).toBeNull();
    expect(forbiddenMoving.staticGeometry?.zonePolygons).toHaveLength(1);
  });
});
