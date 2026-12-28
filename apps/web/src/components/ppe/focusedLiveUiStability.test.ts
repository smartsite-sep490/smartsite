import { describe, expect, it } from 'vitest';
import {
  DEFAULT_MAX_STATIC_GEOMETRY_AGE_MS,
  type LiveOverlayAlignmentResult,
} from '../cameras/liveOverlayAlignment';
import {
  buildLiveUiContinuitySnapshot,
  isSameLiveUiContinuitySource,
  LIVE_ACTIVE_PEOPLE_CAPTURE_GAP_MS,
  LIVE_ACTIVE_PEOPLE_GRACE_MS,
  LIVE_EMPTY_SCENE_CAPTURE_GAP_MS,
  LIVE_EMPTY_SCENE_GRACE_MS,
  LIVE_OPENING_AWAITING_AI_LAG_GRACE_MS,
  LIVE_OPENING_REVEAL_MAX_WAIT_MS,
  LIVE_OPENING_REVEAL_MIN_TTL_MS,
  LIVE_OPENING_REVEAL_UNBROKEN_MIN_TTL_MS,
  LIVE_STALLED_REBUFFER_GRACE_MS,
  LIVE_TRACKING_PENDING_GRACE_MS,
  quantizeLiveLagMs,
  resolveLiveUiGapBridge,
  resolveOpeningAwaitingAiState,
  resolveOpeningRevealState,
  resolveRetainedStaticGeometry,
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
  if (status === 'ALIGNED_EXACT') {
    const staticGeometry = {
      cameraExternalId: 'cam-1',
      sessionId: 'sess-1',
      width: 640,
      height: 480,
      zonePolygons,
    };
    return {
      status: 'ALIGNED_EXACT',
      overlay: {
        mode: 'ppe',
        overlayStage: 'PRELIMINARY_OBJECT_PREVIEW',
        syncPrecision: 'EXACT',
        cameraExternalId: 'cam-1',
        sessionId: 'sess-1',
        sequenceNumber: '12',
        capturedAt: '2026-11-22T16:10:00.600Z',
        width: 640,
        height: 480,
        timeDeltaMs: 0,
        signedLagMs: 0,
        zoneAnchor: 'BOTTOM_CENTER',
        zonePolygons,
        detections: [],
        zoneDetections: [],
      },
      staticGeometry,
      timeDeltaMs: 0,
      signedLagMs: 0,
    };
  }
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
      baseScopeKey: 'base-1',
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
      baseScopeKey: 'base-1',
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
      baseScopeKey: 'base-1',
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
          baseScopeKey: 'base-1',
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

  it('bridges only benign live gaps, preliminary tracked dips, and brief error-free STALLED rebuffers, failing closed at 0ms on errors, geometry changes, mismatches, or clock rewind', () => {
    const snapshot = buildLiveUiContinuitySnapshot({
      baseScopeKey: 'base-1',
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
      baseScopeKey: 'base-1',
      scopeKey: 'scope-1',
      mode: 'live' as const,
      aiPaused: false,
      showLocalFallback: false,
      effectiveErrorStatus: null,
      rawError: null,
      zonesErrorStatus: null,
      rawStatus: 'LIVE' as const,
      present: true,
      rawReady: true,
      hasCommittedStage: true,
      isPresentationLatched: true,
      expectedCameraExternalId: 'cam-1',
      frameCameraExternalId: 'cam-1',
      frameCapturedAt: '2026-11-22T16:10:00.600Z',
      overlayAlignment: makeAlignment('STALE_TIME_ALIGNMENT'),
    };

    expect(resolveLiveUiGapBridge(baseInput)).toEqual({
      snapshot,
      reason: 'INTER_FRAME_GAP',
      graceMs: LIVE_ACTIVE_PEOPLE_GRACE_MS,
    });
    expect(
      resolveLiveUiGapBridge({
        ...baseInput,
        overlayAlignment: makeAlignment('PREVIEW_AHEAD_OF_RAW'),
      })?.snapshot,
    ).toBe(snapshot);
    expect(
      resolveLiveUiGapBridge({
        ...baseInput,
        overlayAlignment: makeAlignment('UNAVAILABLE'),
      })?.snapshot,
    ).toBe(snapshot);
    expect(
      resolveLiveUiGapBridge({
        ...baseInput,
        isPresentationLatched: false,
        overlayAlignment: makeAlignment('UNAVAILABLE'),
      }),
    ).toBeNull();

    // Preliminary tracked dip on identical geometry bridges cleanly; geometry change fails closed
    expect(
      resolveLiveUiGapBridge({
        ...baseInput,
        preliminaryAwaitingTracked: true,
        overlayAlignment: makeAlignment('ALIGNED_EXACT', ZONE_V1),
      }),
    ).toEqual({
      snapshot,
      reason: 'PRELIMINARY_TRACK_DIP',
      graceMs: LIVE_ACTIVE_PEOPLE_GRACE_MS,
    });
    expect(
      resolveLiveUiGapBridge({
        ...baseInput,
        preliminaryAwaitingTracked: true,
        overlayAlignment: makeAlignment('ALIGNED_EXACT', ZONE_V2),
      }),
    ).toBeNull();

    // Brief error-free post-live STALLED tick bridges ONLY for LIVE_STALLED_REBUFFER_GRACE_MS
    expect(
      resolveLiveUiGapBridge({
        ...baseInput,
        rawStatus: 'STALLED',
        present: false,
        rawReady: false,
        scopeKey: 'scope-stalled-empty-frame',
        frameCameraExternalId: undefined,
        frameCapturedAt: undefined,
        overlayAlignment: makeAlignment('RAW_NOT_READY'),
      }),
    ).toEqual({
      snapshot,
      reason: 'STALLED_REBUFFER',
      graceMs: LIVE_STALLED_REBUFFER_GRACE_MS,
    });
    // STALLED fails closed immediately if uncommitted, errored, scope-changed, 403, or 409
    expect(
      resolveLiveUiGapBridge({
        ...baseInput,
        rawStatus: 'STALLED',
        hasCommittedStage: false,
        present: false,
        rawReady: false,
        overlayAlignment: makeAlignment('RAW_NOT_READY'),
      }),
    ).toBeNull();
    expect(
      resolveLiveUiGapBridge({
        ...baseInput,
        rawStatus: 'STALLED',
        rawError: 'Camera connection did not supply a fresh video frame.',
        present: false,
        rawReady: false,
        overlayAlignment: makeAlignment('RAW_NOT_READY'),
      }),
    ).toBeNull();
    expect(
      resolveLiveUiGapBridge({
        ...baseInput,
        rawStatus: 'STALLED',
        baseScopeKey: 'base-other-cam',
        present: false,
        rawReady: false,
        overlayAlignment: makeAlignment('RAW_NOT_READY'),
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

  it('retains validated static zone geometry only across benign overlayMetadata null dips in zone mode within 5s overlay capture age and clears at 0ms on errors, 409, STALLED, or mismatch', () => {
    const baseInput = {
      previous: null,
      scopeKey: 'scope-1',
      observationMode: 'zone' as const,
      mode: 'live' as const,
      aiPaused: false,
      showLocalFallback: false,
      effectiveErrorStatus: null,
      zonesErrorStatus: null,
      rawStatus: 'LIVE' as const,
      present: true,
      rawReady: true,
      expectedCameraExternalId: 'cam-1',
      frameCameraExternalId: 'cam-1',
      frameCapturedAt: '2026-11-22T16:10:01.000Z',
      overlayCapturedAt: '2026-11-22T16:10:00.000Z',
      overlayAlignment: makeAlignment('STALE_TIME_ALIGNMENT', ZONE_V1),
    };

    const recorded = resolveRetainedStaticGeometry(baseInput);
    expect(recorded.isBridging).toBe(false);
    expect(recorded.retained?.capturedMs).toBe(Date.parse('2026-11-22T16:10:00.000Z'));

    // Benign overlayMetadata === null dip within 5s from overlayCapturedAt bridges static polygons
    const bridged = resolveRetainedStaticGeometry({
      ...baseInput,
      previous: recorded.retained,
      frameCapturedAt: '2026-11-22T16:10:04.500Z',
      overlayCapturedAt: null,
      overlayAlignment: makeAlignment('UNAVAILABLE'),
    });
    expect(bridged.isBridging).toBe(true);
    expect(bridged.retained).toBe(recorded.retained);

    // Strictly bounded by DEFAULT_MAX_STATIC_GEOMETRY_AGE_MS from overlayCapturedAt (zero TTL extension)
    const expired = resolveRetainedStaticGeometry({
      ...baseInput,
      previous: recorded.retained,
      frameCapturedAt: new Date(
        Date.parse('2026-11-22T16:10:00.000Z') + DEFAULT_MAX_STATIC_GEOMETRY_AGE_MS + 1,
      ).toISOString(),
      overlayCapturedAt: null,
      overlayAlignment: makeAlignment('UNAVAILABLE'),
    });
    expect(expired.retained).toBeNull();

    // Fails closed immediately at 0ms on 409, 403, STALLED, aiPaused, mismatch, or scope switch
    expect(
      resolveRetainedStaticGeometry({
        ...baseInput,
        previous: recorded.retained,
        zonesErrorStatus: 409,
        overlayCapturedAt: null,
        overlayAlignment: makeAlignment('STALE_GEOMETRY_REVISION'),
      }).retained,
    ).toBeNull();
    expect(
      resolveRetainedStaticGeometry({
        ...baseInput,
        previous: recorded.retained,
        effectiveErrorStatus: 403,
        overlayCapturedAt: null,
        overlayAlignment: makeAlignment('ACCESS_RESTRICTED'),
      }).retained,
    ).toBeNull();
    expect(
      resolveRetainedStaticGeometry({
        ...baseInput,
        previous: recorded.retained,
        rawStatus: 'STALLED',
        present: false,
        rawReady: false,
        overlayCapturedAt: null,
        overlayAlignment: makeAlignment('RAW_NOT_READY'),
      }).retained,
    ).toBeNull();
    expect(
      resolveRetainedStaticGeometry({
        ...baseInput,
        previous: recorded.retained,
        overlayCapturedAt: null,
        overlayAlignment: makeAlignment('MISMATCH_SESSION'),
      }).retained,
    ).toBeNull();
    expect(
      resolveRetainedStaticGeometry({
        ...baseInput,
        previous: recorded.retained,
        scopeKey: 'scope-other-session',
        overlayCapturedAt: null,
        overlayAlignment: makeAlignment('UNAVAILABLE'),
      }).retained,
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

  it('holds near-expiry cached openers behind truthful connecting until healthy TTL, 2 unbroken frames, or bounded timeout, resetting on STALLED and bypassing real errors at 0ms', () => {
    const baseInput = {
      previous: null,
      scopeKey: 'stage-1',
      mode: 'live' as const,
      aiPaused: false,
      denied: false,
      showLocalFallback: false,
      effectiveErrorStatus: null,
      zonesErrorStatus: null,
      rawStatus: 'LIVE' as const,
      rawError: null,
      hasLivePixelFrame: true,
      frameSessionId: 'sess-1',
      frameSequenceNumber: '10',
      committedFrameRemainingTtlMs: LIVE_OPENING_REVEAL_MIN_TTL_MS as number | null | undefined,
    };

    // Healthy TTL (>= 550ms) and undefined mock metadata reveal immediately at 0ms
    expect(resolveOpeningRevealState(baseInput).holdOpeningReveal).toBe(false);
    expect(resolveOpeningRevealState(baseInput).state?.revealed).toBe(true);
    expect(
      resolveOpeningRevealState({ ...baseInput, committedFrameRemainingTtlMs: undefined })
        .holdOpeningReveal,
    ).toBe(false);

    // Near-expiry opener (280ms) stays behind connecting; STALLED resets unbroken count to 0
    const opener1 = resolveOpeningRevealState({
      ...baseInput,
      committedFrameRemainingTtlMs: 280,
    });
    expect(opener1.holdOpeningReveal).toBe(true);
    expect(opener1.state?.waiting).toBe(true);
    expect(opener1.state?.unbrokenLiveCount).toBe(1);

    const delayed = resolveOpeningRevealState({ ...baseInput, previous: opener1.state });
    expect(delayed.state?.sessionId).toBe('sess-1');
    for (const previous of [opener1.state, delayed.state]) {
      const paired = resolveOpeningRevealState({ ...baseInput, previous, hasExactAlignment: true });
      expect(paired.state?.sessionId).toBeNull();
      const interruption = resolveOpeningRevealState({
        ...baseInput,
        previous: paired.state,
        rawStatus: 'STALLED',
        hasLivePixelFrame: false,
      });
      const recovered = resolveOpeningRevealState({ ...baseInput, previous: interruption.state });
      expect(recovered.state?.sessionId).toBeNull();
      expect(recovered.holdOpeningReveal).toBe(false);
    }

    const stalled1 = resolveOpeningRevealState({
      ...baseInput,
      previous: opener1.state,
      rawStatus: 'STALLED',
      hasLivePixelFrame: false,
      frameSessionId: undefined,
      frameSequenceNumber: undefined,
      committedFrameRemainingTtlMs: null,
    });
    expect(stalled1.holdOpeningReveal).toBe(true);
    expect(stalled1.state?.waiting).toBe(true);
    expect(stalled1.state?.unbrokenLiveCount).toBe(0);

    // Frame #2 after STALLED with only 120ms TTL stays hidden; 2nd unbroken with >= 300ms reveals
    const frame2 = resolveOpeningRevealState({
      ...baseInput,
      previous: stalled1.state,
      frameSequenceNumber: '11',
      committedFrameRemainingTtlMs: 120,
    });
    expect(frame2.holdOpeningReveal).toBe(true);
    expect(frame2.state?.unbrokenLiveCount).toBe(1);

    // Re-rendering identical sequence does not falsely increment unbrokenLiveCount
    const sameSeq = resolveOpeningRevealState({
      ...baseInput,
      previous: frame2.state,
      frameSequenceNumber: '11',
      committedFrameRemainingTtlMs: 120,
    });
    expect(sameSeq.holdOpeningReveal).toBe(true);
    expect(sameSeq.state?.unbrokenLiveCount).toBe(1);

    // 2nd unbroken frame with < 300ms TTL still waits; >= 300ms reveals and latches permanently
    const tooShortSecond = resolveOpeningRevealState({
      ...baseInput,
      previous: frame2.state,
      frameSequenceNumber: '12',
      committedFrameRemainingTtlMs: LIVE_OPENING_REVEAL_UNBROKEN_MIN_TTL_MS - 1,
    });
    expect(tooShortSecond.holdOpeningReveal).toBe(true);
    expect(tooShortSecond.state?.unbrokenLiveCount).toBe(2);

    const steadyReveal = resolveOpeningRevealState({
      ...baseInput,
      previous: tooShortSecond.state,
      frameSequenceNumber: '13',
      committedFrameRemainingTtlMs: LIVE_OPENING_REVEAL_UNBROKEN_MIN_TTL_MS,
    });
    expect(steadyReveal.holdOpeningReveal).toBe(false);
    expect(steadyReveal.state?.revealed).toBe(true);

    // Once revealed, never re-engages on later low-TTL frames or STALLED
    expect(
      resolveOpeningRevealState({
        ...baseInput,
        previous: steadyReveal.state,
        frameSequenceNumber: '14',
        committedFrameRemainingTtlMs: 80,
      }).holdOpeningReveal,
    ).toBe(false);

    // Bounded timeout reveals LIVE frame immediately and stops holding STALLED
    const timedOutState = { ...opener1.state!, timedOut: true };
    expect(LIVE_OPENING_REVEAL_MAX_WAIT_MS).toBeGreaterThan(0);
    expect(
      resolveOpeningRevealState({
        ...baseInput,
        previous: timedOutState,
        committedFrameRemainingTtlMs: 120,
      }).holdOpeningReveal,
    ).toBe(false);
    expect(
      resolveOpeningRevealState({
        ...baseInput,
        previous: timedOutState,
        rawStatus: 'STALLED',
        hasLivePixelFrame: false,
        committedFrameRemainingTtlMs: null,
      }).holdOpeningReveal,
    ).toBe(false);

    // 0ms fail-closed bypass on real errors, 409, UNAVAILABLE, HALTED, aiPaused, or local fallback
    for (const override of [
      { denied: true, effectiveErrorStatus: 403 },
      { effectiveErrorStatus: 503, rawStatus: 'UNAVAILABLE' as const },
      { zonesErrorStatus: 409 },
      { rawError: 'Camera connection did not supply a fresh video frame.' },
      { aiPaused: true },
      { showLocalFallback: true },
    ]) {
      expect(
        resolveOpeningRevealState({
          ...baseInput,
          previous: opener1.state,
          committedFrameRemainingTtlMs: 150,
          ...override,
        }),
      ).toEqual({ state: null, holdOpeningReveal: false });
    }
  });

  it('holds truthful awaiting AI across brief pre-first-match lag within bounded wait, never extends on null oscillation, latches off after first match, and clears at 0ms on real errors', () => {
    const baseInput = {
      previous: null,
      scopeKey: 'scope-open',
      mode: 'live' as const,
      aiPaused: false,
      showLocalFallback: false,
      effectiveErrorStatus: null,
      zonesErrorStatus: null,
      rawStatus: 'LIVE' as const,
      present: true,
      rawReady: true,
      hasVisibleAlignedLiveOverlay: false,
      isPresentationLatched: false,
      liveOverlayWithheldForLag: false,
      frameCapturedAt: '2026-11-22T16:10:00.000Z',
    };

    expect(resolveOpeningAwaitingAiState(baseInput)).toEqual({ state: null, holdAwaitingAi: false });

    const lagStart = resolveOpeningAwaitingAiState({
      ...baseInput,
      liveOverlayWithheldForLag: true,
      frameCapturedAt: '2026-11-22T16:10:01.000Z',
    });
    expect(lagStart.holdAwaitingAi).toBe(true);
    expect(lagStart.state?.lagStartedCapturedMs).toBe(Date.parse('2026-11-22T16:10:01.000Z'));

    const nullDip = resolveOpeningAwaitingAiState({
      ...baseInput,
      previous: lagStart.state,
      liveOverlayWithheldForLag: false,
      frameCapturedAt: '2026-11-22T16:10:01.300Z',
    });
    expect(nullDip.state).toBe(lagStart.state);
    // Deployed openers took 1048 to 1341 ms to produce their first pair.
    // Nothing has been drawn yet, so announcing a pause here would flash.
    for (const elapsed of [1048, 1341]) {
      const opening = resolveOpeningAwaitingAiState({
        ...baseInput,
        previous: nullDip.state,
        liveOverlayWithheldForLag: true,
        frameCapturedAt: new Date(Date.parse('2026-11-22T16:10:01.000Z') + elapsed).toISOString(),
      });
      expect(opening.holdAwaitingAi).toBe(true);
      expect(opening.state?.matched).toBe(false);
    }
    expect(nullDip.holdAwaitingAi).toBe(false);

    const expired = resolveOpeningAwaitingAiState({
      ...baseInput,
      previous: nullDip.state,
      liveOverlayWithheldForLag: true,
      frameCapturedAt: new Date(
        Date.parse('2026-11-22T16:10:01.000Z') + LIVE_OPENING_AWAITING_AI_LAG_GRACE_MS,
      ).toISOString(),
    });
    expect(expired.holdAwaitingAi).toBe(false);
    expect(expired.state?.lagGraceExpired).toBe(true);

    const matched = resolveOpeningAwaitingAiState({
      ...baseInput,
      previous: lagStart.state,
      hasVisibleAlignedLiveOverlay: true,
      frameCapturedAt: '2026-11-22T16:10:01.350Z',
    });
    expect(matched.state?.matched).toBe(true);
    expect(matched.holdAwaitingAi).toBe(false);
    expect(
      resolveOpeningAwaitingAiState({
        ...baseInput,
        previous: matched.state,
        liveOverlayWithheldForLag: true,
        frameCapturedAt: '2026-11-22T16:10:01.500Z',
      }).holdAwaitingAi,
    ).toBe(false);
    // The transport can pair a JPEG while the opener is still hidden.
    // Neither this internal latch nor a later raw frame proves the user saw AI.
    const hiddenPair = resolveOpeningAwaitingAiState({
      ...baseInput,
      isPresentationLatched: true,
      deferredOpener: true,
    });
    expect(hiddenPair.state?.matched).not.toBe(true);
    expect(
      resolveOpeningAwaitingAiState({
        ...baseInput,
        previous: hiddenPair.state,
        isPresentationLatched: true,
        deferredOpener: true,
        liveOverlayWithheldForLag: true,
        frameCapturedAt: '2026-11-22T16:10:01.500Z',
      }).holdAwaitingAi,
    ).toBe(true);

    for (const override of [
      { effectiveErrorStatus: 403 },
      { zonesErrorStatus: 409 },
      { rawStatus: 'STALLED' as const, present: false, rawReady: false },
      { aiPaused: true },
    ]) {
      expect(
        resolveOpeningAwaitingAiState({
          ...baseInput,
          previous: lagStart.state,
          liveOverlayWithheldForLag: true,
          ...override,
        }),
      ).toEqual({ state: null, holdAwaitingAi: false });
    }
  });
});
