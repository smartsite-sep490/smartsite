import { describe, expect, it } from 'vitest';
import type {
  CameraMediaFrame,
  CameraOverlayMetadataFrame,
} from '@smartsite/contracts/camera-preview';
import {
  estimateDecodedPixelBytes,
  findNewestExactMatchedPresentation,
  isExactCameraPresentationMatch,
  MAX_MATCHED_PRESENTATION_AGE_MS,
  MAX_RETAINED_DECODED_FRAMES,
  MAX_RETAINED_FRAME_AGE_MS,
  MAX_RETAINED_PIXEL_BYTES,
  pruneDecodedRawFrames,
  retainDecodedRawFrame,
  type DecodedRawFrameEntry,
} from './matchedCameraPresentation';

const SESSION_A = '11111111-1111-4111-8111-111111111111';
const SESSION_B = '22222222-2222-4222-8222-222222222222';
const BASE_MS = Date.parse('2026-12-03T10:00:00.000Z');

function makeImage(width = 640, height = 360, label = 'img'): HTMLImageElement {
  return {
    naturalWidth: width,
    naturalHeight: height,
    alt: label,
  } as unknown as HTMLImageElement;
}

function makeFrame(
  seq: string,
  capturedOffsetMs: number,
  overrides: Partial<CameraMediaFrame> = {},
): CameraMediaFrame {
  return {
    type: 'media-frame',
    mediaVersion: 1,
    cameraExternalId: 'cam-01',
    sessionId: SESSION_A,
    sequenceNumber: seq,
    capturedAt: new Date(BASE_MS + capturedOffsetMs).toISOString(),
    width: 640,
    height: 360,
    imageDataUrl: `data:image/jpeg;base64,${seq}`,
    ...overrides,
  };
}

function makeOverlay(
  seq: string,
  capturedOffsetMs: number,
  overrides: Partial<CameraOverlayMetadataFrame> = {},
): CameraOverlayMetadataFrame {
  return {
    type: 'overlay-metadata',
    overlayVersion: 1,
    sourceKind: 'LIVE',
    cameraExternalId: 'cam-01',
    sessionId: SESSION_A,
    sequenceNumber: seq,
    capturedAt: new Date(BASE_MS + capturedOffsetMs).toISOString(),
    width: 1280,
    height: 720,
    zonePolygons: [],
    detections: [],
    zoneDetections: [],
    ...overrides,
  };
}

describe('matchedCameraPresentation helper', () => {
  it('upgrades preliminary boxes on the same exact pixels without replaying or regressing frames', () => {
    const entries = retainDecodedRawFrame(
      [],
      {
        image: makeImage(),
        frame: makeFrame('5', 100),
      },
      { expectedCameraExternalId: 'cam-01', nowMs: BASE_MS + 150 },
    );
    const preliminary = {
      ...makeOverlay('5', 100),
      overlayStage: 'PRELIMINARY_OBJECT_PREVIEW' as const,
    };
    const tracked = { ...makeOverlay('5', 100), overlayStage: 'TRACKED_ANALYSIS' as const };
    const options = {
      expectedCameraExternalId: 'cam-01',
      nowMs: BASE_MS + 150,
      previousMatched: {
        sessionId: SESSION_A,
        sequence: 5n,
        overlayStage: preliminary.overlayStage,
      },
    };
    expect(
      findNewestExactMatchedPresentation(entries, [tracked], options)?.presentation.overlayMetadata,
    ).toBe(tracked);
    expect(findNewestExactMatchedPresentation(entries, [preliminary], options)).toBeNull();
    const recent = {
      ...options,
      previousMatched: {
        sessionId: SESSION_A,
        sequence: 4n,
        overlayStage: tracked.overlayStage,
        matchedAt: BASE_MS,
      },
    };
    expect(findNewestExactMatchedPresentation(entries, [preliminary], recent)).toBeNull();
    expect(findNewestExactMatchedPresentation(entries, [tracked], recent)?.sequence).toBe(5n);
    expect(
      findNewestExactMatchedPresentation(entries, [preliminary], {
        ...recent,
        nowMs: BASE_MS + 200,
      })?.sequence,
    ).toBe(5n);
    expect(
      findNewestExactMatchedPresentation(entries, [tracked], {
        ...options,
        previousMatched: { ...options.previousMatched, sequence: 6n },
      }),
    ).toBeNull();
    expect(
      findNewestExactMatchedPresentation(entries, [preliminary, tracked], {
        ...options,
        previousMatched: { ...options.previousMatched, overlayStage: 'TRACKED_ANALYSIS' as const },
      }),
    ).toBeNull();
    expect(
      findNewestExactMatchedPresentation(entries, [tracked, preliminary], {
        expectedCameraExternalId: 'cam-01',
        nowMs: BASE_MS + 150,
      })?.presentation.overlayMetadata,
    ).toBe(tracked);
  });
  it.each([
    [640, 360, 3840, 2160],
    [640, 360, 1920, 1080],
    [320, 240, 320, 240],
    [360, 640, 2160, 3840],
  ])(
    'keeps exact %ix%i pixels for delayed metadata within the existing presentation lifetime',
    (width, height, overlayWidth, overlayHeight) => {
      const original = makeImage(width, height, 'original');
      const frame = makeFrame('10', 0, { width, height });
      let entries = retainDecodedRawFrame(
        [],
        { image: original, frame },
        {
          expectedCameraExternalId: 'cam-01',
          nowMs: BASE_MS + 100,
        },
      );
      entries = retainDecodedRawFrame(
        entries,
        {
          image: makeImage(width, height, 'newer'),
          frame: makeFrame('11', 600, { width, height }),
        },
        { expectedCameraExternalId: 'cam-01', nowMs: BASE_MS + 650 },
      );
      const overlays = [makeOverlay('10', 0, { width: overlayWidth, height: overlayHeight })];
      const match = findNewestExactMatchedPresentation(entries, overlays, {
        expectedCameraExternalId: 'cam-01',
        nowMs: BASE_MS + 650,
      });
      expect(match?.presentation.image).toBe(original);
      expect(match?.presentation.frame.sequenceNumber).toBe('10');
      expect(
        findNewestExactMatchedPresentation(entries, overlays, {
          expectedCameraExternalId: 'cam-01',
          nowMs: BASE_MS + 2000,
        }),
      ).toBeNull();
    },
  );

  it('retains up to 16 fresh frames and evicts oldest on count overflow', () => {
    let entries: DecodedRawFrameEntry[] = [];
    const nowMs = BASE_MS + 400;
    for (let i = 1; i <= 20; i += 1) {
      const offsetMs = i * 20;
      entries = retainDecodedRawFrame(
        entries,
        { image: makeImage(640, 360, `img-${i}`), frame: makeFrame(String(i), offsetMs) },
        { expectedCameraExternalId: 'cam-01', nowMs },
      );
    }

    expect(entries).toHaveLength(MAX_RETAINED_DECODED_FRAMES);
    expect(entries[0]?.frame.sequenceNumber).toBe('5');
    expect(entries[entries.length - 1]?.frame.sequenceNumber).toBe('20');
  });

  it('evicts expired entries and rejects entries outside the 20 MiB pixel byte budget', () => {
    let entries: DecodedRawFrameEntry[] = [];
    for (let i = 1; i <= 15; i += 1) {
      entries = retainDecodedRawFrame(
        entries,
        {
          image: makeImage(640, 640, `img-${i}`),
          frame: makeFrame(String(i), i * 10, { width: 640, height: 640 }),
        },
        { expectedCameraExternalId: 'cam-01', nowMs: BASE_MS + 200 },
      );
    }

    const bytesPerFrame = estimateDecodedPixelBytes(640, 640);
    expect(bytesPerFrame).toBe(640 * 640 * 4);
    const maxFits = Math.floor(MAX_RETAINED_PIXEL_BYTES / bytesPerFrame);
    expect(entries.length).toBe(maxFits);
    expect(entries.reduce((sum, entry) => sum + entry.pixelBytes, 0)).toBeLessThanOrEqual(
      MAX_RETAINED_PIXEL_BYTES,
    );

    // Advance time so earlier entries exceed the bounded capture lifetime.
    const pruned = pruneDecodedRawFrames(entries, {
      expectedSessionId: SESSION_A,
      nowMs: BASE_MS + MAX_RETAINED_FRAME_AGE_MS + 110,
    });
    expect(pruned.every((entry) => Number(entry.frame.sequenceNumber) > 10)).toBe(true);
  });

  it('clears prior session entries immediately when a new session frame is retained', () => {
    let entries = retainDecodedRawFrame(
      [],
      { image: makeImage(), frame: makeFrame('10', 100, { sessionId: SESSION_A }) },
      { expectedCameraExternalId: 'cam-01', nowMs: BASE_MS + 150 },
    );
    expect(entries).toHaveLength(1);

    entries = retainDecodedRawFrame(
      entries,
      { image: makeImage(), frame: makeFrame('1', 200, { sessionId: SESSION_B }) },
      { expectedCameraExternalId: 'cam-01', nowMs: BASE_MS + 220 },
    );
    expect(entries).toHaveLength(1);
    expect(entries[0]?.frame.sessionId).toBe(SESSION_B);
    expect(entries[0]?.frame.sequenceNumber).toBe('1');
  });

  it('selects exact original frame pixels even when newer raw frames arrived before metadata, and never approximates', () => {
    const img2 = makeImage(640, 360, 'frame-2');
    const img3 = makeImage(640, 360, 'frame-3');
    const img4 = makeImage(640, 360, 'frame-4');
    let entries: DecodedRawFrameEntry[] = [];
    const nowMs = BASE_MS + 120;

    for (const [seq, off, img] of [
      ['2', 40, img2],
      ['3', 80, img3],
      ['4', 120, img4],
    ] as const) {
      entries = retainDecodedRawFrame(
        entries,
        { image: img, frame: makeFrame(seq, off) },
        { expectedCameraExternalId: 'cam-01', nowMs },
      );
    }

    // Metadata for seq 2 arrives after seq 4 is already in buffer -> must pair with img2, NOT img4
    const match = findNewestExactMatchedPresentation(entries, [makeOverlay('2', 40)], {
      expectedCameraExternalId: 'cam-01',
      nowMs,
    });
    expect(match).not.toBeNull();
    expect(match?.presentation.image).toBe(img2);
    expect(match?.presentation.frame.sequenceNumber).toBe('2');
    expect(match?.presentation.overlayMetadata.sequenceNumber).toBe('2');

    // Overlay whose sequence is missing in buffer returns null (no approximate fallback to seq 4)
    expect(
      findNewestExactMatchedPresentation(entries, [makeOverlay('1', 0)], {
        expectedCameraExternalId: 'cam-01',
        nowMs,
      }),
    ).toBeNull();
  });

  it('rejects camera, session, sequence, capturedAt, dimension, and 2s TTL mismatches, and enforces monotonic progression', () => {
    expect(MAX_MATCHED_PRESENTATION_AGE_MS).toBe(2000);

    const rawImg = makeImage(640, 360, 'raw-5');
    const rawFrame = makeFrame('5', 100);

    expect(
      isExactCameraPresentationMatch(
        { image: rawImg, frame: rawFrame },
        makeOverlay('5', 100),
        'cam-01',
        BASE_MS + 2099, // 1999ms age (< 2000ms) -> still valid
      ),
    ).toBe(true);
    expect(
      isExactCameraPresentationMatch(
        { image: rawImg, frame: rawFrame },
        makeOverlay('5', 100),
        'cam-01',
        BASE_MS + 2100, // 2000ms age (>= MAX_MATCHED_PRESENTATION_AGE_MS) -> expired
      ),
    ).toBe(false);
    expect(
      isExactCameraPresentationMatch(
        { image: rawImg, frame: rawFrame },
        makeOverlay('5', 100, { cameraExternalId: 'cam-02' }),
        'cam-01',
        BASE_MS + 150,
      ),
    ).toBe(false);
    expect(
      isExactCameraPresentationMatch(
        { image: rawImg, frame: rawFrame },
        makeOverlay('5', 100, { sessionId: SESSION_B }),
        'cam-01',
        BASE_MS + 150,
      ),
    ).toBe(false);
    expect(
      isExactCameraPresentationMatch(
        { image: rawImg, frame: rawFrame },
        makeOverlay('5', 101), // capturedAt differs by 1ms
        'cam-01',
        BASE_MS + 150,
      ),
    ).toBe(false);
    expect(
      isExactCameraPresentationMatch(
        { image: rawImg, frame: rawFrame },
        makeOverlay('5', 100, { width: 720, height: 1280 }), // aspect mismatch
        'cam-01',
        BASE_MS + 150,
      ),
    ).toBe(false);
    expect(
      isExactCameraPresentationMatch(
        { image: makeImage(320, 180), frame: rawFrame }, // bitmap disagrees with metadata
        makeOverlay('5', 100),
        'cam-01',
        BASE_MS + 150,
      ),
    ).toBe(false);

    // Monotonic guard prevents regression to seq <= previousMatched.sequence even for fresh <500ms frames
    const seq4And5Entries = retainDecodedRawFrame(
      retainDecodedRawFrame(
        [],
        { image: makeImage(640, 360, 'raw-4'), frame: makeFrame('4', 110) },
        { expectedCameraExternalId: 'cam-01', nowMs: BASE_MS + 150 },
      ),
      { image: rawImg, frame: makeFrame('5', 120) },
      { expectedCameraExternalId: 'cam-01', nowMs: BASE_MS + 150 },
    );
    expect(
      findNewestExactMatchedPresentation(
        seq4And5Entries,
        [makeOverlay('4', 110), makeOverlay('5', 120)],
        {
          expectedCameraExternalId: 'cam-01',
          nowMs: BASE_MS + 150,
          expectedSessionId: SESSION_A,
          previousMatched: { sessionId: SESSION_A, sequence: 5n },
        },
      ),
    ).toBeNull();
  });
});
