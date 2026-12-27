import { describe, expect, it } from 'vitest';
import type { LiveOverlayAlignmentResult } from '../cameras/liveOverlayAlignment';
import {
  buildLiveUiContinuitySnapshot,
  isSameLiveUiContinuitySource,
  LIVE_ACTIVE_PEOPLE_CAPTURE_GAP_MS,
  LIVE_ACTIVE_PEOPLE_GRACE_MS,
  LIVE_EMPTY_SCENE_CAPTURE_GAP_MS,
  LIVE_EMPTY_SCENE_GRACE_MS,
  LIVE_TRACKING_PENDING_GRACE_MS,
  quantizeLiveLagMs,
  resolveLiveUiGapBridge,
} from './focusedLiveUiStability';

const ZONE_V1 = [
  {
    regionId: 'region-1',
    geometryVersion: 1,
    coordinates: [
      [0.1, 0.1],
      [0.9, 0.1],
      [0.5, 0.9],
    ] as [number, number][],
  },
];

const ZONE_V2 = [{ ...ZONE_V1[0]!, geometryVersion: 2 }];

function makeAlignment(
  status: LiveOverlayAlignmentResult['status'],
  zonePolygons = ZONE_V1,
): LiveOverlayAlignmentResult {
  if (status === 'STALE_TIME_ALIGNMENT' || status === 'PREVIEW_AHEAD_OF_RAW') {
    return {
      status,
      overlay: null,
      staticGeometry: {
        cameraExternalId: 'cam-1',
        sessionId: 'sess-1',
        width: 640,
        height: 480,
        zonePolygons,
      },
      timeDeltaMs: 600,
      signedLagMs: 600,
    };
  }
  return {
    status: status as Exclude<
      LiveOverlayAlignmentResult['status'],
      'ALIGNED_EXACT' | 'ALIGNED_APPROXIMATE' | 'STALE_TIME_ALIGNMENT' | 'PREVIEW_AHEAD_OF_RAW'
    >,
    overlay: null,
    staticGeometry: null,
  };
}

describe('focusedLiveUiStability', () => {
  it('assigns tighter grace and capture bounds for active people than empty scenes, and supports tracking pending', () => {
    const empty = buildLiveUiContinuitySnapshot({
      scopeKey: 'scope-1',
      sequenceNumber: '10',
      capturedAt: '2026-11-22T16:10:00.000Z',
      geometrySignature: 'region-1:1',
      trackingPending: false,
      isPreliminaryWithTracked: false,
      peopleState: { kind: 'ZERO_CLEAR_FRAME' },
    });
    expect(empty?.kind).toBe('SYNCED');
    expect(empty?.graceMs).toBe(LIVE_EMPTY_SCENE_GRACE_MS);
    expect(empty?.maxCaptureGapMs).toBe(LIVE_EMPTY_SCENE_CAPTURE_GAP_MS);

    const active = buildLiveUiContinuitySnapshot({
      scopeKey: 'scope-1',
      sequenceNumber: '11',
      capturedAt: '2026-11-22T16:10:00.500Z',
      geometrySignature: 'region-1:1',
      trackingPending: false,
      isPreliminaryWithTracked: false,
      peopleState: { kind: 'ACTIVE_COUNT', count: 2 },
    });
    expect(active?.kind).toBe('SYNCED');
    expect(active?.graceMs).toBe(LIVE_ACTIVE_PEOPLE_GRACE_MS);
    expect(active?.maxCaptureGapMs).toBe(LIVE_ACTIVE_PEOPLE_CAPTURE_GAP_MS);

    const pending = buildLiveUiContinuitySnapshot({
      scopeKey: 'scope-1',
      sequenceNumber: '12',
      capturedAt: '2026-11-22T16:10:00.700Z',
      geometrySignature: 'region-1:1',
      trackingPending: true,
      isPreliminaryWithTracked: false,
      peopleState: null,
    });
    expect(pending?.kind).toBe('TRACKING_PENDING');
    expect(pending?.graceMs).toBe(LIVE_TRACKING_PENDING_GRACE_MS);

    expect(
      isSameLiveUiContinuitySource(
        active,
        buildLiveUiContinuitySnapshot({
          scopeKey: 'scope-1',
          sequenceNumber: '11',
          capturedAt: '2026-11-22T16:10:00.500Z',
          geometrySignature: 'region-1:1',
          trackingPending: false,
          isPreliminaryWithTracked: false,
          peopleState: { kind: 'ACTIVE_COUNT', count: 2 },
        }),
      ),
    ).toBe(true);
    expect(isSameLiveUiContinuitySource(active, empty)).toBe(false);
  });

  it('bridges only benign live gaps within capture bounds and fails closed immediately on errors, geometry changes, mismatches, or clock rewind', () => {
    const snapshot = buildLiveUiContinuitySnapshot({
      scopeKey: 'scope-1',
      sequenceNumber: '10',
      capturedAt: '2026-11-22T16:10:00.000Z',
      geometrySignature: 'region-1:1',
      trackingPending: false,
      isPreliminaryWithTracked: false,
      peopleState: { kind: 'ACTIVE_COUNT', count: 1 },
    });
    const baseInput = {
      snapshot,
      scopeKey: 'scope-1',
      mode: 'live' as const,
      aiPaused: false,
      showLocalFallback: false,
      effectiveErrorStatus: null,
      zonesErrorStatus: null,
      rawStatus: 'LIVE' as const,
      present: true,
      rawReady: true,
      isPresentationLatched: true,
      expectedCameraExternalId: 'cam-1',
      frameCameraExternalId: 'cam-1',
      frameCapturedAt: '2026-11-22T16:10:00.600Z',
      overlayAlignment: makeAlignment('STALE_TIME_ALIGNMENT'),
    };

    expect(resolveLiveUiGapBridge(baseInput)).toBe(snapshot);
    expect(
      resolveLiveUiGapBridge({
        ...baseInput,
        overlayAlignment: makeAlignment('PREVIEW_AHEAD_OF_RAW'),
      }),
    ).toBe(snapshot);
    expect(
      resolveLiveUiGapBridge({
        ...baseInput,
        overlayAlignment: makeAlignment('UNAVAILABLE'),
      }),
    ).toBe(snapshot);
    expect(
      resolveLiveUiGapBridge({
        ...baseInput,
        isPresentationLatched: false,
        overlayAlignment: makeAlignment('UNAVAILABLE'),
      }),
    ).toBeNull();

    // Immediate 0ms fail-closed checks
    expect(resolveLiveUiGapBridge({ ...baseInput, scopeKey: 'scope-2' })).toBeNull();
    expect(resolveLiveUiGapBridge({ ...baseInput, mode: 'ai' })).toBeNull();
    expect(resolveLiveUiGapBridge({ ...baseInput, aiPaused: true })).toBeNull();
    expect(resolveLiveUiGapBridge({ ...baseInput, showLocalFallback: true })).toBeNull();
    expect(resolveLiveUiGapBridge({ ...baseInput, effectiveErrorStatus: 403 })).toBeNull();
    expect(resolveLiveUiGapBridge({ ...baseInput, effectiveErrorStatus: 401 })).toBeNull();
    expect(resolveLiveUiGapBridge({ ...baseInput, effectiveErrorStatus: 429 })).toBeNull();
    expect(resolveLiveUiGapBridge({ ...baseInput, effectiveErrorStatus: 503 })).toBeNull();
    expect(resolveLiveUiGapBridge({ ...baseInput, zonesErrorStatus: 409 })).toBeNull();
    expect(resolveLiveUiGapBridge({ ...baseInput, rawStatus: 'STALLED' })).toBeNull();
    expect(resolveLiveUiGapBridge({ ...baseInput, rawStatus: 'UNAVAILABLE' })).toBeNull();
    expect(resolveLiveUiGapBridge({ ...baseInput, rawStatus: 'CONNECTING' })).toBeNull();
    expect(resolveLiveUiGapBridge({ ...baseInput, rawStatus: 'HALTED' })).toBeNull();
    expect(resolveLiveUiGapBridge({ ...baseInput, frameCameraExternalId: 'cam-other' })).toBeNull();
    expect(
      resolveLiveUiGapBridge({
        ...baseInput,
        overlayAlignment: makeAlignment('STALE_TIME_ALIGNMENT', ZONE_V2),
      }),
    ).toBeNull();

    for (const hardStatus of [
      'STALE_GEOMETRY_REVISION',
      'ACCESS_RESTRICTED',
      'MISMATCH_CAMERA',
      'MISMATCH_SESSION',
      'MISMATCH_DIMENSIONS',
      'REGRESSING_SEQUENCE',
      'UNSUPPORTED_SOURCE',
      'PAUSED',
    ] as const) {
      expect(
        resolveLiveUiGapBridge({
          ...baseInput,
          overlayAlignment: makeAlignment(hardStatus),
        }),
      ).toBeNull();
    }

    // Capture-clock jump past bound or backward rewind -> immediate null
    expect(
      resolveLiveUiGapBridge({
        ...baseInput,
        frameCapturedAt: '2026-11-22T16:10:02.500Z',
      }),
    ).toBeNull();
    expect(
      resolveLiveUiGapBridge({
        ...baseInput,
        frameCapturedAt: '2026-11-22T16:09:59.500Z',
      }),
    ).toBeNull();
  });

  it('quantizes sustained lag readouts cleanly to avoid per-frame DOM churn', () => {
    expect(quantizeLiveLagMs(undefined)).toBe(1);
    expect(quantizeLiveLagMs(0)).toBe(1);
    expect(quantizeLiveLagMs(180)).toBe(180);
    expect(quantizeLiveLagMs(612)).toBe(600);
    expect(quantizeLiveLagMs(1180)).toBe(1250);
    expect(quantizeLiveLagMs(2610)).toBe(2500);
  });
});
