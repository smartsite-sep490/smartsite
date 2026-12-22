// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, type SmartSiteManagementClient } from '@smartsite/api-client';
import type {
  CameraMediaFrame,
  CameraOverlayMetadataFrame,
  CameraOverlayV2Frame,
} from '@smartsite/contracts/camera-preview';
import { useScopedCameraMedia } from './useScopedCameraMedia';

const SESSION_1 = '11111111-1111-4111-8111-111111111111';
const SESSION_2 = '22222222-2222-4222-8222-222222222222';
const BASE_MS = Date.parse('2026-12-03T10:00:00.000Z');

function makeMediaFrame(
  seq: string,
  capturedAtMs: number,
  overrides: Partial<CameraMediaFrame> = {},
): CameraMediaFrame {
  return {
    type: 'media-frame',
    mediaVersion: 1,
    cameraExternalId: 'cam-ext-1',
    sessionId: SESSION_1,
    sequenceNumber: seq,
    capturedAt: new Date(capturedAtMs).toISOString(),
    width: 640,
    height: 360,
    imageDataUrl: `data:image/jpeg;base64,seq-${seq}`,
    ...overrides,
  };
}

function makeOverlay(
  seq: string,
  capturedAtMs: number,
  overrides: Partial<CameraOverlayMetadataFrame> = {},
): CameraOverlayMetadataFrame {
  return {
    type: 'overlay-metadata',
    overlayVersion: 1,
    sourceKind: 'LIVE',
    cameraExternalId: 'cam-ext-1',
    sessionId: SESSION_1,
    sequenceNumber: seq,
    capturedAt: new Date(capturedAtMs).toISOString(),
    width: 1280,
    height: 720,
    zonePolygons: [],
    detections: [],
    zoneDetections: [],
    ...overrides,
  };
}

function visibility(hidden: boolean) {
  Object.defineProperty(document, 'hidden', { value: hidden, configurable: true });
  act(() => document.dispatchEvent(new Event('visibilitychange')));
}

describe('useScopedCameraMedia exact matchedPresentation', () => {
  const OriginalImage = globalThis.Image;
  const decodedImagesByUrl = new Map<string, HTMLImageElement>();
  const deferredDecodes = new Map<string, () => void>();

  beforeEach(() => {
    vi.useFakeTimers();
    visibility(false);
    decodedImagesByUrl.clear();
    deferredDecodes.clear();

    class FakeImage {
      src = '';
      naturalWidth = 640;
      naturalHeight = 360;
      decode() {
        decodedImagesByUrl.set(this.src, this as unknown as HTMLImageElement);
        const manualKey = this.src;
        if (manualKey.includes('four-three')) this.naturalHeight = 480;
        if (manualKey.includes('defer-decode')) {
          return new Promise<void>((resolve, reject) => {
            deferredDecodes.set(
              manualKey,
              manualKey.endsWith('-fail') ? () => reject(new Error('bad jpeg')) : resolve,
            );
          });
        }
        return Promise.resolve();
      }
    }
    vi.stubGlobal('Image', FakeImage);
  });

  afterEach(() => {
    cleanupAll();
  });

  function cleanupAll() {
    visibility(false);
    vi.useRealTimers();
    vi.stubGlobal('Image', OriginalImage);
    vi.restoreAllMocks();
  }

  function createHarness(
    initialCameraId = 'cam-1',
    initialToken = 'tok-1',
    version: 1 | 2 = 1,
    livePlayback = false,
  ) {
    let nowMs = BASE_MS;
    const now = vi.fn(() => nowMs);
    const callbacks: {
      onFrame: ((frame: CameraMediaFrame) => void) | null;
      onOverlay: ((frame: CameraOverlayMetadataFrame) => void) | null;
      onOverlayV2?: (frame: CameraOverlayV2Frame) => void;
      rejectStream: ((err: unknown) => void) | null;
      resolveStream: (() => void) | null;
    } = {
      onFrame: null,
      onOverlay: null,
      rejectStream: null,
      resolveStream: null,
    };

    const streamCameraVideo = vi.fn(
      (
        _token: string,
        _siteId: string,
        _cameraId: string,
        onFrame: (frame: CameraMediaFrame) => void,
        options?: {
          overlayMetadataVersion?: 1 | 2;
          onOverlayMetadata?: (frame: CameraOverlayMetadataFrame) => void;
          onOverlayV2Metadata?: (frame: CameraOverlayV2Frame) => void;
        },
      ) => {
        callbacks.onFrame = onFrame;
        callbacks.onOverlay = options?.onOverlayMetadata ?? null;
        callbacks.onOverlayV2 = options?.onOverlayV2Metadata;
        return new Promise<void>((resolve, reject) => {
          callbacks.resolveStream = resolve;
          callbacks.rejectStream = reject;
        });
      },
    );

    const client = { streamCameraVideo } as unknown as SmartSiteManagementClient;
    const hook = renderHook(
      ({ cameraId, token }: { cameraId: string; token: string }) =>
        useScopedCameraMedia({
          client,
          token,
          sessionScope: 'sess',
          siteId: 'site-1',
          cameraId,
          cameraExternalId: 'cam-ext-1',
          isLive: true,
          enabled: true,
          overlayMetadataVersion: version,
          livePlayback,
          now,
        }),
      { initialProps: { cameraId: initialCameraId, token: initialToken } },
    );

    return {
      hook,
      callbacks,
      streamCameraVideo,
      advanceClock: (deltaMs: number) => {
        nowMs += deltaMs;
        vi.advanceTimersByTime(deltaMs);
      },
      now,
      getNowMs: () => nowMs,
    };
  }

  const preliminary = (seq: string, time: number): CameraOverlayV2Frame => {
    const { detections: _detections, zoneDetections: _zones, ...base } = makeOverlay(seq, time);
    void _detections;
    void _zones;
    return {
      ...base,
      overlayVersion: 2,
      overlayStage: 'PRELIMINARY_OBJECT_PREVIEW',
      modelObjects: {
        modelFamily: 'yolo11s',
        experimental: true,
        scope: 'OBJECT_DETECTION_ONLY',
        artifactId: 'synthetic-preview',
        artifactSha256: 'a'.repeat(64),
        detections: [],
      },
    };
  };
  it('expires tracked evidence when the general overlay timer wins by one millisecond', async () => {
    const h = createHarness('cam-1', 'tok-1', 2);
    await act(async () => {
      h.callbacks.onFrame?.(makeMediaFrame('1', BASE_MS));
    });
    act(() => {
      h.now.mockReturnValueOnce(BASE_MS).mockReturnValueOnce(BASE_MS + 1);
      h.callbacks.onOverlayV2?.({
        ...makeOverlay('1', BASE_MS),
        overlayVersion: 2,
        overlayStage: 'TRACKED_ANALYSIS',
      });
    });
    expect(h.hook.result.current.trackedPresentation).not.toBeNull();
    await act(async () => {
      h.advanceClock(1500);
      h.callbacks.onFrame?.(makeMediaFrame('2', h.getNowMs()));
    });
    act(() => h.advanceClock(501));
    expect(h.hook.result.current.frame?.sequenceNumber).toBe('2');
    expect(h.hook.result.current.trackedOverlayMetadata).toBeNull();
    expect(h.hook.result.current.trackedPresentation).toBeNull();
  });
  it.each(['detections', 'zoneDetections'] as const)(
    'releases a queued exact preview after the tracked hold for %s without another packet',
    async (channel) => {
      const h = createHarness('cam-1', 'tok-1', 2);
      await act(async () => {
        h.callbacks.onFrame?.(makeMediaFrame('1', BASE_MS));
        h.callbacks.onOverlayV2?.({
          ...makeOverlay('1', BASE_MS),
          overlayVersion: 2,
          overlayStage: 'TRACKED_ANALYSIS',
          [channel]: [
            {
              trackId: 7,
              confidence: 0.94,
              active: true,
              label: channel === 'zoneDetections' ? 'ZONE ENTRY' : 'MISSING HARD HAT',
              regionId: 'region-crane-01',
              confirmedMissingItems: channel === 'zoneDetections' ? [] : ['HARD_HAT'],
              boundingBox: { x1: 0.25, y1: 0.25, x2: 0.5, y2: 0.75 },
            },
          ],
        });
      });
      await act(async () => {
        h.advanceClock(50);
        h.callbacks.onFrame?.(makeMediaFrame('2', h.getNowMs()));
        h.callbacks.onOverlayV2?.(preliminary('2', h.getNowMs()));
      });
      act(() => h.advanceClock(149));
      expect(h.hook.result.current.matchedPresentation?.frame.sequenceNumber).toBe('1');
      act(() => h.advanceClock(1));
      expect(h.hook.result.current.matchedPresentation?.frame.sequenceNumber).toBe('2');
      expect(h.hook.result.current.matchedPresentation?.overlayMetadata.detections).toEqual([]);
      h.hook.unmount();
    },
  );

  it('keeps late tracked summaries separate from newer matched preliminary pixels and expires/reset both', async () => {
    const h = createHarness('cam-1', 'tok-1', 2);
    await act(async () => {
      h.callbacks.onFrame?.(makeMediaFrame('1', BASE_MS));
      await Promise.resolve();
      h.callbacks.onOverlayV2?.(preliminary('1', BASE_MS));
    });
    expect(h.hook.result.current.matchedPresentation?.frame.sequenceNumber).toBe('1');
    await act(async () => {
      h.advanceClock(100);
      h.callbacks.onFrame?.(makeMediaFrame('2', h.getNowMs()));
      await Promise.resolve();
      h.callbacks.onOverlayV2?.(preliminary('2', h.getNowMs()));
      h.callbacks.onOverlayV2?.({
        ...makeOverlay('1', BASE_MS),
        overlayVersion: 2,
        overlayStage: 'TRACKED_ANALYSIS',
      });
    });
    expect(h.hook.result.current.matchedPresentation?.frame.sequenceNumber).toBe('2');
    expect(h.hook.result.current.trackedOverlayMetadata?.sequenceNumber).toBe('1');
    expect(h.hook.result.current.trackedPresentation?.frame.sequenceNumber).toBe('1');
    expect(h.hook.result.current.trackedPresentation?.image).toBe(
      decodedImagesByUrl.get('data:image/jpeg;base64,seq-1'),
    );
    act(() => h.advanceClock(1900));
    expect(h.hook.result.current.trackedOverlayMetadata).toBeNull();
    expect(h.hook.result.current.trackedPresentation).toBeNull();
    expect(h.hook.result.current.matchedPresentation?.frame.sequenceNumber).toBe('2');
    act(() => h.callbacks.onFrame?.(makeMediaFrame('1', h.getNowMs(), { sessionId: SESSION_2 })));
    expect(h.hook.result.current.matchedPresentation).toBeNull();
    expect(h.hook.result.current.trackedOverlayMetadata).toBeNull();
  });

  it('probes v1 after repeated pre-frame WebSocket 503s and restores v2 if it fails', async () => {
    const h = createHarness('cam-1', 'tok-1', 2);
    const fail = () => h.callbacks.rejectStream?.(new ApiError('http', 'Unavailable', 503));
    await act(async () => fail());
    await act(async () => h.advanceClock(1999));
    expect(h.streamCameraVideo).toHaveBeenCalledTimes(1);
    await act(async () => h.advanceClock(1));
    expect(h.streamCameraVideo.mock.lastCall?.[4]?.overlayMetadataVersion).toBe(2);
    await act(async () => fail());
    await act(async () => h.advanceClock(4000));
    expect(h.streamCameraVideo.mock.lastCall?.[4]).toMatchObject({ transport: 'websocket' });
    expect(h.streamCameraVideo.mock.lastCall?.[4]?.overlayMetadataVersion).toBe(1);
    await act(async () => fail());
    await act(async () => h.advanceClock(8000));
    expect(h.streamCameraVideo.mock.lastCall?.[4]?.overlayMetadataVersion).toBe(2);
  });

  it('keeps v2 on a 503 after media has already started', async () => {
    const h = createHarness('cam-1', 'tok-1', 2);
    await act(async () => {
      h.callbacks.onFrame?.(makeMediaFrame('1', BASE_MS));
    });
    await act(async () => h.callbacks.rejectStream?.(new ApiError('http', 'Unavailable', 503)));
    await act(async () => h.advanceClock(2000));
    expect(h.streamCameraVideo).toHaveBeenCalledTimes(2);
    expect(h.streamCameraVideo.mock.lastCall?.[4]?.overlayMetadataVersion).toBe(2);
  });

  it('pins v1 for the explicit unsupported-v2 error, never on access denial', async () => {
    const h = createHarness('cam-1', 'tok-1', 2);
    await act(async () =>
      h.callbacks.rejectStream?.(
        new ApiError('http', 'Unsupported camera stream query configuration', 400),
      ),
    );
    await act(async () => h.advanceClock(2000));
    expect(h.streamCameraVideo.mock.lastCall?.[4]?.overlayMetadataVersion).toBe(1);
    h.hook.unmount();
    const denied = createHarness('cam-1', 'tok-2', 2);
    await act(async () => denied.callbacks.rejectStream?.(new ApiError('http', 'Forbidden', 403)));
    await act(async () => denied.advanceClock(5000));
    expect(denied.streamCameraVideo).toHaveBeenCalledTimes(1);
    expect(denied.hook.result.current.status).toBe('HALTED');
  });

  it.each(['ok', 'fail'])(
    'retires a pending legacy decode (%s) on source handoff',
    async (outcome) => {
      const h = createHarness();
      const oldUrl = 'data:image/jpeg;base64,defer-decode-legacy-' + outcome;
      const newUrl = 'data:image/jpeg;base64,defer-decode-replacement';
      await act(async () => {
        h.callbacks.onFrame?.(makeMediaFrame('1', h.getNowMs()));
        await Promise.resolve();
      });
      act(() => {
        h.callbacks.onFrame?.(makeMediaFrame('2', h.getNowMs(), { imageDataUrl: oldUrl }));
        h.callbacks.onFrame?.(
          makeMediaFrame('1', h.getNowMs(), {
            sessionId: SESSION_2,
            imageDataUrl: newUrl,
          }),
        );
      });
      await act(async () => {
        deferredDecodes.get(oldUrl)?.();
        await Promise.resolve();
      });
      expect(h.hook.result.current.frame?.sequenceNumber).toBe('1');
      expect(deferredDecodes.has(newUrl)).toBe(true);
      await act(async () => {
        deferredDecodes.get(newUrl)?.();
        await Promise.resolve();
      });
      expect(h.hook.result.current.frame?.sessionId).toBe(SESSION_2);
      expect(h.streamCameraVideo).toHaveBeenCalledTimes(1);
    },
  );

  it('expires the legacy image without cancelling a fresh replacement or its overlay', async () => {
    const h = createHarness();
    await act(async () => {
      h.callbacks.onFrame?.(makeMediaFrame('1', BASE_MS));
      await Promise.resolve();
    });
    const url = 'data:image/jpeg;base64,defer-decode-new-legacy';
    act(() => {
      h.advanceClock(1900);
      h.callbacks.onFrame?.(
        makeMediaFrame('1', h.getNowMs(), { sessionId: SESSION_2, imageDataUrl: url }),
      );
      h.callbacks.onOverlay?.(makeOverlay('1', h.getNowMs(), { sessionId: SESSION_2 }));
      h.advanceClock(200);
    });
    expect(h.hook.result.current.frame).toBeNull();
    await act(async () => {
      deferredDecodes.get(url)?.();
      await Promise.resolve();
    });
    expect(h.hook.result.current.matchedPresentation?.frame.sessionId).toBe(SESSION_2);
    expect(h.hook.result.current.overlayMetadata?.sessionId).toBe(SESSION_2);
    expect(h.hook.result.current.overlayCandidates.map((p) => p.sessionId)).toEqual([SESSION_2]);
  });

  it('keeps raw video and retires old matched pixels on a same-session aspect change', async () => {
    const h = createHarness();
    await act(async () => {
      h.callbacks.onFrame?.(makeMediaFrame('1', BASE_MS));
      await Promise.resolve();
      h.callbacks.onOverlay?.(makeOverlay('1', BASE_MS));
    });
    expect(h.hook.result.current.matchedPresentation?.frame.sequenceNumber).toBe('1');
    await act(async () => {
      h.advanceClock(100);
      h.callbacks.onFrame?.(
        makeMediaFrame('2', h.getNowMs(), {
          height: 480,
          imageDataUrl: 'data:image/jpeg;base64,four-three',
        }),
      );
      await Promise.resolve();
    });
    expect(h.hook.result.current.status).toBe('LIVE');
    expect(h.hook.result.current.frame?.height).toBe(480);
    expect(h.hook.result.current.matchedPresentation).toBeNull();
    expect(h.hook.result.current.overlayMetadata).toBeNull();
    await act(async () => {
      h.callbacks.onOverlay?.(makeOverlay('1', BASE_MS));
    });
    expect(h.hook.result.current.overlayMetadata).toBeNull();
    await act(async () => {
      h.callbacks.onOverlay?.(makeOverlay('2', h.getNowMs(), { height: 960 }));
    });
    expect(h.hook.result.current.matchedPresentation?.frame.sequenceNumber).toBe('2');
    expect(h.streamCameraVideo).toHaveBeenCalledTimes(1);
  });

  it('retains early v2 metadata for a resized frame and drops old tracked summaries', async () => {
    const h = createHarness('cam-1', 'tok-1', 2);
    const tracked = (seq: string) => ({
      ...makeOverlay(seq, BASE_MS),
      overlayVersion: 2 as const,
      overlayStage: 'TRACKED_ANALYSIS' as const,
    });
    await act(async () => {
      h.callbacks.onFrame?.(makeMediaFrame('1', BASE_MS));
      await Promise.resolve();
      h.callbacks.onOverlayV2?.(tracked('1'));
    });
    expect(h.hook.result.current.trackedPresentation?.frame.sequenceNumber).toBe('1');
    const url = 'data:image/jpeg;base64,four-three-defer-decode';
    await act(async () => {
      h.advanceClock(100);
      h.callbacks.onFrame?.(makeMediaFrame('3', h.getNowMs(), { height: 480, imageDataUrl: url }));
      h.callbacks.onOverlayV2?.({ ...preliminary('3', h.getNowMs()), height: 960 });
      deferredDecodes.get(url)?.();
      await Promise.resolve();
    });
    expect(h.hook.result.current.matchedPresentation?.frame.sequenceNumber).toBe('3');
    expect(h.hook.result.current.trackedOverlayMetadata).toBeNull();
    act(() => h.callbacks.onOverlayV2?.(tracked('2')));
    expect(h.hook.result.current.trackedOverlayMetadata).toBeNull();
    expect(h.hook.result.current.overlayCandidates.map((row) => row.sequenceNumber)).toEqual(['3']);
  });

  it('does not let the old session expiry discard a still-fresh new-session decode', async () => {
    const h = createHarness('cam-1', 'tok-1', 2);
    await act(async () => {
      h.callbacks.onFrame?.(makeMediaFrame('1', BASE_MS));
      await Promise.resolve();
    });
    const url = 'data:image/jpeg;base64,defer-decode-new-session';
    act(() => {
      h.advanceClock(1900);
      h.callbacks.onFrame?.(
        makeMediaFrame('1', h.getNowMs(), { sessionId: SESSION_2, imageDataUrl: url }),
      );
      h.callbacks.onOverlayV2?.({
        ...makeOverlay('1', h.getNowMs(), { sessionId: SESSION_2 }),
        overlayVersion: 2,
        overlayStage: 'TRACKED_ANALYSIS',
      });
    });
    await act(async () => {
      h.advanceClock(200);
    });
    expect(h.hook.result.current.frame).toBeNull();
    expect(h.hook.result.current.image).toBeNull();
    await act(async () => {
      deferredDecodes.get(url)?.();
      await Promise.resolve();
    });
    expect(h.hook.result.current.frame?.sessionId).toBe(SESSION_2);
    expect(h.hook.result.current.matchedPresentation?.frame.sessionId).toBe(SESSION_2);
    expect(h.hook.result.current.trackedPresentation?.frame.sessionId).toBe(SESSION_2);
  });

  it('pairs a 650ms-old analyzed frame without regressing live pixels and expires it at the existing 2s deadline', async () => {
    const h = createHarness();
    await act(async () => {
      h.callbacks.onFrame?.(makeMediaFrame('1', BASE_MS));
      await Promise.resolve();
    });
    await act(async () => {
      h.advanceClock(650);
      h.callbacks.onFrame?.(makeMediaFrame('2', h.getNowMs()));
      await Promise.resolve();
      h.callbacks.onOverlay?.(makeOverlay('1', BASE_MS));
    });
    expect(h.hook.result.current.frame?.sequenceNumber).toBe('2');
    expect(h.hook.result.current.matchedPresentation?.frame.sequenceNumber).toBe('1');
    expect(h.hook.result.current.matchedPresentation?.image).toBe(
      decodedImagesByUrl.get('data:image/jpeg;base64,seq-1'),
    );
    act(() => h.advanceClock(1350));
    expect(h.hook.result.current.matchedPresentation).toBeNull();
    expect(h.hook.result.current.hasMatchedPresentation).toBe(true);
  });

  it('pairs delayed metadata with its exact historical decoded pixels instead of newest raw frames', async () => {
    const h = createHarness();

    for (let seq = 1; seq <= 4; seq += 1) {
      await act(async () => {
        h.advanceClock(33);
        h.callbacks.onFrame?.(makeMediaFrame(String(seq), h.getNowMs()));
        await Promise.resolve();
      });
    }

    expect(h.hook.result.current.frame?.sequenceNumber).toBe('4');
    expect(h.hook.result.current.matchedPresentation).toBeNull();
    expect(h.hook.result.current.hasMatchedPresentation).toBe(false);

    // Delayed AI metadata for seq 2 arrives after seq 4 raw pixels are already displayed
    const seq2CapturedAtMs = BASE_MS + 66;
    await act(async () => {
      h.callbacks.onOverlay?.(makeOverlay('2', seq2CapturedAtMs));
    });

    expect(h.hook.result.current.frame?.sequenceNumber).toBe('4');
    expect(h.hook.result.current.hasMatchedPresentation).toBe(true);
    expect(h.hook.result.current.matchedPresentation?.frame.sequenceNumber).toBe('2');
    expect(h.hook.result.current.matchedPresentation?.overlayMetadata.sequenceNumber).toBe('2');
    expect(h.hook.result.current.matchedPresentation?.image).toBe(
      decodedImagesByUrl.get('data:image/jpeg;base64,seq-2'),
    );
    expect(h.hook.result.current.matchedPresentation?.image).not.toBe(h.hook.result.current.image);

    // Advance to match seq 4, then verify older metadata (seq 3) cannot regress matchedPresentation
    await act(async () => {
      h.callbacks.onOverlay?.(makeOverlay('4', BASE_MS + 132));
    });
    expect(h.hook.result.current.matchedPresentation?.frame.sequenceNumber).toBe('4');

    await act(async () => {
      h.callbacks.onOverlay?.(makeOverlay('3', BASE_MS + 99));
    });
    expect(h.hook.result.current.matchedPresentation?.frame.sequenceNumber).toBe('4');
  });

  it('supports overlay-first arrival while raw frame is still decoding, enforces same-session monotonic expiry at 2s while keeping hasMatchedPresentation latch true, and resets across sessions', async () => {
    const h = createHarness();

    // Session 1 matched at seq 1
    await act(async () => {
      h.callbacks.onFrame?.(makeMediaFrame('1', h.getNowMs()));
      await Promise.resolve();
      h.callbacks.onOverlay?.(makeOverlay('1', h.getNowMs()));
    });
    expect(h.hook.result.current.matchedPresentation?.frame.sessionId).toBe(SESSION_1);
    expect(h.hook.result.current.hasMatchedPresentation).toBe(true);

    // Session 2 frame 1 begins decoding while Session 2 overlay 1 arrives first
    const s2Url = 'data:image/jpeg;base64,defer-decode-s2-1';
    let s2CapturedMs = 0;
    act(() => {
      h.advanceClock(33);
      s2CapturedMs = h.getNowMs();
      h.callbacks.onFrame?.(
        makeMediaFrame('1', s2CapturedMs, { sessionId: SESSION_2, imageDataUrl: s2Url }),
      );
      h.callbacks.onOverlay?.(makeOverlay('1', s2CapturedMs, { sessionId: SESSION_2 }));
    });
    expect(h.hook.result.current.overlayMetadata?.sessionId).toBe(SESSION_1);
    expect(h.hook.result.current.overlayCandidates.map((o) => o.sessionId)).toEqual([SESSION_1]);
    // Not committed until frame 1 finishes decoding
    expect(h.hook.result.current.matchedPresentation?.frame.sessionId).toBe(SESSION_1);

    await act(async () => {
      deferredDecodes.get(s2Url)?.();
      await Promise.resolve();
    });

    expect(h.hook.result.current.matchedPresentation?.frame.sessionId).toBe(SESSION_2);
    expect(h.hook.result.current.matchedPresentation?.frame.sequenceNumber).toBe('1');
    expect(h.hook.result.current.matchedPresentation?.image).toBe(decodedImagesByUrl.get(s2Url));
    expect(h.hook.result.current.hasMatchedPresentation).toBe(true);

    // Overlay-first match expires at exact 2s capture age while feeding fresh raw <2s keeps raw LIVE
    // and keeps hasMatchedPresentation latched true for the session.
    await act(async () => {
      h.advanceClock(900);
      h.callbacks.onFrame?.(makeMediaFrame('2', h.getNowMs(), { sessionId: SESSION_2 }));
      await Promise.resolve();
    });
    const remainingTo2000 = 2000 - (h.getNowMs() - s2CapturedMs);
    expect(remainingTo2000).toBe(1100);
    await act(async () => {
      h.advanceClock(remainingTo2000 - 1);
    });
    expect(h.hook.result.current.matchedPresentation?.frame.sequenceNumber).toBe('1');
    expect(h.hook.result.current.hasMatchedPresentation).toBe(true);

    await act(async () => {
      h.advanceClock(1);
    });
    expect(h.hook.result.current.matchedPresentation).toBeNull();
    expect(h.hook.result.current.hasMatchedPresentation).toBe(true);
    expect(h.hook.result.current.status).toBe('LIVE');
    expect(h.hook.result.current.frame?.sequenceNumber).toBe('2');

    // Old watermark (seq 1) must NOT resurrect after 2s TTL expiry; fresh seq 3 matches cleanly
    await act(async () => {
      h.callbacks.onOverlay?.(makeOverlay('1', s2CapturedMs, { sessionId: SESSION_2 }));
    });
    expect(h.hook.result.current.matchedPresentation).toBeNull();
    expect(h.hook.result.current.hasMatchedPresentation).toBe(true);

    await act(async () => {
      h.callbacks.onFrame?.(makeMediaFrame('3', h.getNowMs(), { sessionId: SESSION_2 }));
      await Promise.resolve();
      h.callbacks.onOverlay?.(makeOverlay('3', h.getNowMs(), { sessionId: SESSION_2 }));
    });
    expect(h.hook.result.current.matchedPresentation?.frame.sequenceNumber).toBe('3');
    expect(h.hook.result.current.hasMatchedPresentation).toBe(true);

    // Camera/session/dimension exact-match guard test on incoming frame vs overlay in session 2
    await act(async () => {
      h.advanceClock(30);
      const badDimsMs = h.getNowMs();
      h.callbacks.onFrame?.(makeMediaFrame('4', badDimsMs, { sessionId: SESSION_2 }));
      await Promise.resolve();
      h.callbacks.onOverlay?.(
        makeOverlay('4', badDimsMs, { sessionId: SESSION_2, width: 720, height: 1280 }),
      );
    });
    // Must keep valid seq 3 instead of pairing mismatched dimensions on seq 4
    expect(h.hook.result.current.matchedPresentation?.frame.sequenceNumber).toBe('3');
  });

  it('does not rewind raw video for the first late result of a session', async () => {
    const h = createHarness('cam-1', 'tok-1', 1, true);
    const start = h.getNowMs();
    await act(async () => {
      h.callbacks.onFrame?.(makeMediaFrame('1', start));
      await Promise.resolve();
      h.advanceClock(100);
      h.callbacks.onFrame?.(makeMediaFrame('2', start + 100));
      await Promise.resolve();
    });
    expect(h.hook.result.current.frame?.sequenceNumber).toBe('2');
    await act(async () => h.callbacks.onOverlay?.(makeOverlay('1', start)));
    expect(h.hook.result.current.matchedPresentation).toBeNull();
    await act(async () => h.callbacks.onOverlay?.(makeOverlay('2', start + 100)));
    expect(h.hook.result.current.matchedPresentation?.frame.sequenceNumber).toBe('2');
  });

  it.each([true, false])(
    'recovers one-frame-late live AI without rewinding or stalling raw video (AI returns %s)',
    async (returns) => {
      const h = createHarness('cam-1', 'tok-1', 1, true);
      const start = h.getNowMs();
      const send = async (seq: number) =>
        act(async () => {
          h.advanceClock(seq === 1 ? 0 : 100);
          h.callbacks.onFrame?.(makeMediaFrame(String(seq), h.getNowMs()));
        });
      await send(1);
      await send(2);
      await act(async () => h.callbacks.onOverlay?.(makeOverlay('1', start)));
      expect(h.hook.result.current.matchedPresentation).toBeNull();
      await send(3);
      expect(h.hook.result.current.frame?.sequenceNumber).toBe('2');
      if (returns) {
        await act(async () => h.callbacks.onOverlay?.(makeOverlay('2', start + 100)));
        expect(h.hook.result.current.matchedPresentation?.frame.sequenceNumber).toBe('2');
        expect(h.hook.result.current.frame?.sequenceNumber).toBe('3');
        await send(4);
        await act(async () => h.callbacks.onOverlay?.(makeOverlay('3', start + 200)));
        expect(h.hook.result.current.matchedPresentation?.frame.sequenceNumber).toBe('3');
      } else {
        await send(4);
        await act(async () => h.advanceClock(51));
        expect(h.hook.result.current.frame?.sequenceNumber).toBe('4');
        expect(h.hook.result.current.matchedPresentation).toBeNull();
      }
    },
  );

  it('immediately decodes a queued V2 JPEG when its tracked result beats the visible frame', async () => {
    const h = createHarness('cam-1', 'tok-1', 2, true);
    const raw = async (seq: number) =>
      act(async () => {
        h.callbacks.onFrame?.(makeMediaFrame(String(seq), h.getNowMs()));
      });
    const tracked = async (seq: number) =>
      act(async () =>
        h.callbacks.onOverlayV2?.({
          ...makeOverlay(String(seq), BASE_MS + (seq - 1) * 60),
          overlayVersion: 2,
          overlayStage: 'TRACKED_ANALYSIS',
        }),
      );
    await raw(1);
    act(() => h.advanceClock(60));
    await raw(2);
    await tracked(1);
    act(() => h.advanceClock(60));
    await raw(3);
    expect(h.hook.result.current.frame?.sequenceNumber).toBe('2');
    await tracked(3);
    expect(h.hook.result.current.frame?.sequenceNumber).toBe('3');
    expect(h.hook.result.current.matchedPresentation?.frame.sequenceNumber).toBe('3');
    expect(h.hook.result.current.trackedPresentation?.frame.sequenceNumber).toBe('3');
    act(() => h.advanceClock(60));
    await raw(4);
    await tracked(2);
    await act(async () => h.advanceClock(150));
    expect(h.hook.result.current.frame?.sequenceNumber).toBe('4');
    expect(h.hook.result.current.matchedPresentation?.frame.sequenceNumber).toBe('3');
  });

  it('drops the queued JPEG when a new V2 session replaces a live catch-up wait', async () => {
    const h = createHarness('cam-1', 'tok-1', 2, true);
    for (const seq of ['1', '2']) {
      await act(async () => {
        h.callbacks.onFrame?.(makeMediaFrame(seq, h.getNowMs()));
      });
      act(() => h.advanceClock(80));
    }
    act(() =>
      h.callbacks.onOverlayV2?.({
        ...makeOverlay('1', BASE_MS),
        overlayVersion: 2,
        overlayStage: 'TRACKED_ANALYSIS',
      }),
    );
    await act(async () => h.callbacks.onFrame?.(makeMediaFrame('3', h.getNowMs())));
    expect(h.hook.result.current.frame?.sequenceNumber).toBe('2');
    await act(async () =>
      h.callbacks.onFrame?.(makeMediaFrame('1', h.getNowMs(), { sessionId: 'replacement' })),
    );
    expect(h.hook.result.current.frame?.sessionId).toBe('replacement');
    await act(async () => h.advanceClock(300));
    expect(h.hook.result.current.frame?.sessionId).toBe('replacement');
    expect(h.hook.result.current.trackedPresentation).toBeNull();
    expect(h.hook.result.current.matchedPresentation).toBeNull();
  });

  it('drops moving overlays on delayed AI and restores only the matching track', async () => {
    const h = createHarness('cam-1', 'tok-1', 1, true);
    const start = h.getNowMs();
    const rawSequences: number[] = [];
    for (const [seq, step] of [
      [10, 0],
      [11, 100],
      [12, 151],
    ] as const) {
      await act(async () => {
        h.advanceClock(step);
        h.callbacks.onFrame?.(makeMediaFrame(String(seq), h.getNowMs()));
        await Promise.resolve();
        if (seq === 10) h.callbacks.onOverlay?.(makeOverlay('10', start));
      });
      rawSequences.push(Number(h.hook.result.current.frame?.sequenceNumber));
      if (seq < 12)
        expect(h.hook.result.current.matchedPresentation?.frame.sequenceNumber).toBe('10');
    }
    expect(rawSequences).toEqual([10, 11, 12]);
    expect(h.hook.result.current.matchedPresentation).toBeNull();
    await act(async () => h.callbacks.onOverlay?.(makeOverlay('11', start + 100)));
    expect(h.hook.result.current.matchedPresentation).toBeNull();
    await act(async () => h.callbacks.onOverlay?.(makeOverlay('12', start + 251)));
    expect(h.hook.result.current.matchedPresentation?.frame.sequenceNumber).toBe('12');
    await act(async () => {
      h.advanceClock(1);
      h.callbacks.onFrame?.(
        makeMediaFrame('13', h.getNowMs(), {
          width: 640,
          height: 480,
          imageDataUrl: 'data:image/jpeg;base64,four-three',
        }),
      );
    });
    expect(h.hook.result.current.matchedPresentation).toBeNull();
  });

  it('does not rewind recovered raw pixels for delayed analysis after matched expiry', async () => {
    const h = createHarness();
    await act(async () => {
      h.callbacks.onFrame?.(makeMediaFrame('12', h.getNowMs()));
      await Promise.resolve();
      h.callbacks.onOverlay?.(makeOverlay('12', h.getNowMs()));
    });
    let frame13Ms = 0;
    let frame15Ms = 0;
    await act(async () => {
      h.advanceClock(1000);
      frame13Ms = h.getNowMs();
      h.callbacks.onFrame?.(makeMediaFrame('13', frame13Ms));
      await Promise.resolve();
      h.advanceClock(900);
      frame15Ms = h.getNowMs();
      h.callbacks.onFrame?.(makeMediaFrame('15', frame15Ms));
      await Promise.resolve();
      h.advanceClock(100);
    });
    expect(h.hook.result.current.matchedPresentation).toBeNull();
    expect(h.hook.result.current.frame?.sequenceNumber).toBe('15');
    await act(async () => {
      h.callbacks.onOverlay?.(makeOverlay('13', frame13Ms));
    });
    expect(h.hook.result.current.matchedPresentation).toBeNull();
    await act(async () => {
      h.callbacks.onFrame?.(makeMediaFrame('16', h.getNowMs()));
      await Promise.resolve();
    });
    expect(h.hook.result.current.frame?.sequenceNumber).toBe('16');
    await act(async () => {
      h.callbacks.onOverlay?.(makeOverlay('15', frame15Ms));
    });
    expect(h.hook.result.current.frame?.sequenceNumber).toBe('16');
    expect(h.hook.result.current.matchedPresentation).toBeNull();
    await act(async () => {
      h.callbacks.onOverlay?.(makeOverlay('16', h.getNowMs()));
    });
    expect(h.hook.result.current.matchedPresentation?.frame.sequenceNumber).toBe('16');
  });

  it('refuses mismatches, enforces 16-frame retention without approximate fallback, and expires matched pairs at 2s while preserving raw LIVE stream, latch, and watermark', async () => {
    const h = createHarness();

    // Emit 17 fresh frames within 255ms -> seq 1 is evicted by 16-frame cap
    for (let seq = 1; seq <= 17; seq += 1) {
      await act(async () => {
        h.advanceClock(15);
        h.callbacks.onFrame?.(makeMediaFrame(String(seq), h.getNowMs()));
        await Promise.resolve();
      });
    }
    expect(h.hook.result.current.hasMatchedPresentation).toBe(false);

    // Mismatched capturedAt for seq 17 -> stays null and unlatched
    await act(async () => {
      h.callbacks.onOverlay?.(makeOverlay('17', h.getNowMs() - 1));
    });
    expect(h.hook.result.current.matchedPresentation).toBeNull();
    expect(h.hook.result.current.hasMatchedPresentation).toBe(false);

    // Evicted seq 1 overlay -> stays null (zero approximate fallback to latest raw frame)
    await act(async () => {
      h.callbacks.onOverlay?.(makeOverlay('1', BASE_MS + 15));
    });
    expect(h.hook.result.current.matchedPresentation).toBeNull();
    expect(h.hook.result.current.hasMatchedPresentation).toBe(false);

    // Exact match on seq 17 works and latches hasMatchedPresentation true
    const seq17Ms = h.getNowMs();
    await act(async () => {
      h.callbacks.onOverlay?.(makeOverlay('17', seq17Ms));
    });
    expect(h.hook.result.current.matchedPresentation?.frame.sequenceNumber).toBe('17');
    expect(h.hook.result.current.hasMatchedPresentation).toBe(true);

    // A delayed older overlay cannot regress the matched watermark while fresh raw pixels advance.
    await act(async () => {
      h.advanceClock(600);
      h.callbacks.onFrame?.(makeMediaFrame('18', h.getNowMs()));
      await Promise.resolve();
      h.callbacks.onOverlay?.(makeOverlay('16', BASE_MS + 240));
    });
    expect(h.hook.result.current.matchedPresentation?.frame.sequenceNumber).toBe('17');

    // At exactly 2000ms from seq 17 capture, matchedPresentation clears to null while raw stays LIVE
    // (raw seq 18 is only 1400ms old) and hasMatchedPresentation stays latched true
    const remainingTo2000 = 2000 - (h.getNowMs() - seq17Ms);
    expect(remainingTo2000).toBe(1400);
    await act(async () => {
      h.advanceClock(remainingTo2000 - 1);
    });
    expect(h.hook.result.current.matchedPresentation?.frame.sequenceNumber).toBe('17');
    expect(h.hook.result.current.hasMatchedPresentation).toBe(true);

    await act(async () => {
      h.advanceClock(1);
    });
    expect(h.hook.result.current.matchedPresentation).toBeNull();
    expect(h.hook.result.current.hasMatchedPresentation).toBe(true);
    expect(h.hook.result.current.status).toBe('LIVE');
    expect(h.hook.result.current.frame?.sequenceNumber).toBe('18');

    // Retained watermark prevents regressing/resurrecting seq 16 or seq 17 after 2s TTL expiry
    await act(async () => {
      h.callbacks.onOverlay?.(makeOverlay('16', BASE_MS + 240));
      h.callbacks.onOverlay?.(makeOverlay('17', seq17Ms));
    });
    expect(h.hook.result.current.matchedPresentation).toBeNull();
    expect(h.hook.result.current.hasMatchedPresentation).toBe(true);

    // A fresh seq 19 pair advances matchedPresentation cleanly after 2s expiry.
    await act(async () => {
      h.callbacks.onFrame?.(makeMediaFrame('19', h.getNowMs()));
      await Promise.resolve();
      h.callbacks.onOverlay?.(makeOverlay('19', h.getNowMs()));
    });
    expect(h.hook.result.current.matchedPresentation?.frame.sequenceNumber).toBe('19');
    expect(h.hook.result.current.hasMatchedPresentation).toBe(true);
  });

  it('clears matchedPresentation and resets hasMatchedPresentation latch fail-closed on session switch, scope switch, hidden tab, EOF, and 403/503 disconnect', async () => {
    const h = createHarness();

    await act(async () => {
      h.callbacks.onFrame?.(makeMediaFrame('1', h.getNowMs()));
      await Promise.resolve();
      h.callbacks.onOverlay?.(makeOverlay('1', h.getNowMs()));
    });
    expect(h.hook.result.current.matchedPresentation).not.toBeNull();
    expect(h.hook.result.current.hasMatchedPresentation).toBe(true);

    // New raw session without matching overlay clears BOTH matchedPresentation and latch immediately
    await act(async () => {
      h.advanceClock(30);
      h.callbacks.onFrame?.(makeMediaFrame('1', h.getNowMs(), { sessionId: SESSION_2 }));
      await Promise.resolve();
    });
    expect(h.hook.result.current.matchedPresentation).toBeNull();
    expect(h.hook.result.current.hasMatchedPresentation).toBe(false);

    // Match in session 2 re-latches true, then switching camera scope synchronously clears both
    await act(async () => {
      h.callbacks.onOverlay?.(makeOverlay('1', h.getNowMs(), { sessionId: SESSION_2 }));
    });
    expect(h.hook.result.current.matchedPresentation?.frame.sessionId).toBe(SESSION_2);
    expect(h.hook.result.current.hasMatchedPresentation).toBe(true);

    h.hook.rerender({ cameraId: 'cam-2', token: 'tok-1' });
    expect(h.hook.result.current.matchedPresentation).toBeNull();
    expect(h.hook.result.current.hasMatchedPresentation).toBe(false);

    // Match on cam-2 then hide tab -> clears both immediately
    await act(async () => {
      h.advanceClock(30);
      h.callbacks.onFrame?.(makeMediaFrame('2', h.getNowMs(), { sessionId: SESSION_2 }));
      await Promise.resolve();
      h.callbacks.onOverlay?.(makeOverlay('2', h.getNowMs(), { sessionId: SESSION_2 }));
    });
    expect(h.hook.result.current.matchedPresentation).not.toBeNull();
    expect(h.hook.result.current.hasMatchedPresentation).toBe(true);
    visibility(true);
    expect(h.hook.result.current.matchedPresentation).toBeNull();
    expect(h.hook.result.current.hasMatchedPresentation).toBe(false);

    // Restore visibility, match again, then verify EOF clears both
    visibility(false);
    await act(async () => {
      h.advanceClock(30);
      h.callbacks.onFrame?.(makeMediaFrame('3', h.getNowMs(), { sessionId: SESSION_2 }));
      await Promise.resolve();
      h.callbacks.onOverlay?.(makeOverlay('3', h.getNowMs(), { sessionId: SESSION_2 }));
    });
    expect(h.hook.result.current.matchedPresentation).not.toBeNull();
    expect(h.hook.result.current.hasMatchedPresentation).toBe(true);

    await act(async () => {
      h.callbacks.resolveStream?.();
      await Promise.resolve();
    });
    expect(h.hook.result.current.matchedPresentation).toBeNull();
    expect(h.hook.result.current.hasMatchedPresentation).toBe(false);

    // Token change + 403 HALT keeps both null/false
    h.hook.rerender({ cameraId: 'cam-2', token: 'tok-2' });
    await act(async () => {
      h.callbacks.rejectStream?.(new ApiError('http', 'Forbidden', 403));
      await Promise.resolve();
    });
    expect(h.hook.result.current.status).toBe('HALTED');
    expect(h.hook.result.current.matchedPresentation).toBeNull();
    expect(h.hook.result.current.hasMatchedPresentation).toBe(false);
  });

  it('deduplicates repeated (sequenceNumber, capturedAt) overlays, keeps metadata head on newest candidate, and prevents older 1950ms overlay from shortening newer TTL', async () => {
    const h = createHarness();

    await act(async () => {
      h.advanceClock(1950);
    });
    const freshMs = h.getNowMs();
    const oldPacketMs = BASE_MS; // 1950ms old (< 2000ms limit -> accepted into sorted ring)

    // Decode seq 10 and match seq 10
    await act(async () => {
      h.callbacks.onFrame?.(makeMediaFrame('10', freshMs));
      await Promise.resolve();
      h.callbacks.onOverlay?.(makeOverlay('10', freshMs));
    });
    expect(h.hook.result.current.matchedPresentation?.frame.sequenceNumber).toBe('10');

    // Start deferred decode for seq 11 while overlay 11 and overlay 12 arrive
    const seq11Url = 'data:image/jpeg;base64,defer-decode-pending-11';
    act(() => {
      h.callbacks.onFrame?.(makeMediaFrame('11', freshMs, { imageDataUrl: seq11Url }));
      h.callbacks.onOverlay?.(makeOverlay('11', freshMs));
      h.callbacks.onOverlay?.(makeOverlay('12', freshMs));
    });
    expect(h.hook.result.current.overlayMetadata?.sequenceNumber).toBe('12');
    expect(h.hook.result.current.overlayCandidates.map((c) => c.sequenceNumber)).toEqual([
      '10',
      '11',
      '12',
    ]);

    // 5 duplicate emissions of overlay 12 must NOT evict pending distinct seq 11
    for (let dup = 0; dup < 5; dup += 1) {
      await act(async () => {
        h.callbacks.onOverlay?.(makeOverlay('12', freshMs));
      });
    }
    expect(h.hook.result.current.overlayCandidates.map((c) => c.sequenceNumber)).toEqual([
      '10',
      '11',
      '12',
    ]);

    // Older 1950ms overlay 1 enters sorted candidates without moving head off newest ('12')
    await act(async () => {
      h.callbacks.onOverlay?.(makeOverlay('1', oldPacketMs));
    });
    expect(h.hook.result.current.overlayMetadata?.sequenceNumber).toBe('12');
    expect(h.hook.result.current.overlayCandidates.map((c) => c.sequenceNumber)).toEqual([
      '1',
      '10',
      '11',
      '12',
    ]);

    // Advancing 100ms (past overlay 1's 2s expiry, while seq 10 matched pair is only 100ms old)
    // must NOT prematurely expire newer overlayMetadata head or newer matchedPresentation
    await act(async () => {
      h.advanceClock(100);
    });
    expect(h.hook.result.current.overlayMetadata?.sequenceNumber).toBe('12');
    expect(h.hook.result.current.matchedPresentation?.frame.sequenceNumber).toBe('10');

    // Pending seq 11 finishes decoding -> matches cleanly and advances matchedPresentation
    await act(async () => {
      deferredDecodes.get(seq11Url)?.();
      await Promise.resolve();
    });
    expect(h.hook.result.current.matchedPresentation?.frame.sequenceNumber).toBe('11');
  });

  it('reproduces slow raw(1) decode -> pending raw(2) overwritten by raw(3) -> late tracked(2) leaves matchedPresentation null fail-closed', async () => {
    const h = createHarness('cam-1', 'tok-1', 2);
    const seq1Url = 'data:image/jpeg;base64,defer-decode-seq-1';

    act(() => {
      h.callbacks.onFrame?.(makeMediaFrame('1', h.getNowMs(), { imageDataUrl: seq1Url }));
    });

    let seq2Ms = h.getNowMs();
    act(() => {
      h.advanceClock(100);
      seq2Ms = h.getNowMs();
      h.callbacks.onFrame?.(makeMediaFrame('2', seq2Ms));

      h.advanceClock(100);
      const seq3Ms = h.getNowMs();
      h.callbacks.onFrame?.(makeMediaFrame('3', seq3Ms));

      h.callbacks.onOverlayV2?.({
        ...makeOverlay('2', seq2Ms),
        overlayVersion: 2,
        overlayStage: 'TRACKED_ANALYSIS',
      });
    });

    await act(async () => {
      deferredDecodes.get(seq1Url)?.();
      for (let i = 0; i < 8; i += 1) {
        await Promise.resolve();
      }
    });

    expect(decodedImagesByUrl.has('data:image/jpeg;base64,seq-2')).toBe(false);
    expect(decodedImagesByUrl.has('data:image/jpeg;base64,seq-3')).toBe(true);
    expect(h.hook.result.current.status).toBe('LIVE');
    expect(h.hook.result.current.frame?.sequenceNumber).toBe('3');
    expect(h.hook.result.current.trackedOverlayMetadata?.sequenceNumber).toBe('2');
    expect(h.hook.result.current.overlayMetadata?.sequenceNumber).toBe('2');
    expect(h.hook.result.current.matchedPresentation).toBeNull();
    expect(h.hook.result.current.trackedPresentation).toBeNull();
    expect(h.hook.result.current.hasMatchedPresentation).toBe(false);
  });

  it('retains exact-pair [raw(2), tracked(2)] across slow raw(1) decode even when raw(3) arrives, while advancing live frame to raw(3) and expiring matched pair at 2s', async () => {
    const h1 = createHarness('cam-1', 'tok-1', 2);
    const seq1Url = 'data:image/jpeg;base64,defer-decode-seq-1-pair';

    act(() => {
      h1.callbacks.onFrame?.(makeMediaFrame('1', h1.getNowMs(), { imageDataUrl: seq1Url }));
    });

    act(() => {
      h1.advanceClock(100);
      const seq2Ms = h1.getNowMs();
      h1.callbacks.onFrame?.(makeMediaFrame('2', seq2Ms));
      // Atomic exact-pair arrival: tracked(2) arrives right after raw(2), BEFORE raw(3) overwrites pendingFrame
      h1.callbacks.onOverlayV2?.({
        ...makeOverlay('2', seq2Ms),
        overlayVersion: 2,
        overlayStage: 'TRACKED_ANALYSIS',
      });

      h1.advanceClock(100);
      h1.callbacks.onFrame?.(makeMediaFrame('3', h1.getNowMs()));
    });

    await act(async () => {
      deferredDecodes.get(seq1Url)?.();
      for (let i = 0; i < 12; i += 1) {
        await Promise.resolve();
      }
    });

    expect(decodedImagesByUrl.has('data:image/jpeg;base64,seq-2')).toBe(true);
    expect(decodedImagesByUrl.has('data:image/jpeg;base64,seq-3')).toBe(true);
    expect(h1.hook.result.current.status).toBe('LIVE');
    expect(h1.hook.result.current.frame?.sequenceNumber).toBe('3');
    expect(h1.hook.result.current.matchedPresentation?.frame.sequenceNumber).toBe('2');
    expect(h1.hook.result.current.trackedPresentation?.frame.sequenceNumber).toBe('2');
    expect(h1.hook.result.current.matchedPresentation?.image).toBe(
      decodedImagesByUrl.get('data:image/jpeg;base64,seq-2'),
    );
    expect(h1.hook.result.current.hasMatchedPresentation).toBe(true);

    // At 2s age of raw(2) (t + 2100 = BASE_MS + 100 + 2000), matched pair expires while live raw(3) (1900ms old) stays LIVE
    act(() => {
      h1.advanceClock(1900);
    });
    expect(h1.hook.result.current.matchedPresentation).toBeNull();
    expect(h1.hook.result.current.trackedPresentation).toBeNull();
    expect(h1.hook.result.current.trackedOverlayMetadata).toBeNull();
    expect(h1.hook.result.current.status).toBe('LIVE');
    expect(h1.hook.result.current.frame?.sequenceNumber).toBe('3');

    h1.hook.unmount();
    decodedImagesByUrl.clear();
    deferredDecodes.clear();

    // Control: when raw(2) finishes decoding before raw(3) arrives, late tracked(2) pairs cleanly with retained raw(2)
    const h2 = createHarness('cam-1', 'tok-2', 2);
    await act(async () => {
      h2.callbacks.onFrame?.(makeMediaFrame('1', h2.getNowMs()));
      for (let i = 0; i < 4; i += 1) {
        await Promise.resolve();
      }
    });

    let controlSeq2Ms = h2.getNowMs();
    await act(async () => {
      h2.advanceClock(100);
      controlSeq2Ms = h2.getNowMs();
      h2.callbacks.onFrame?.(makeMediaFrame('2', controlSeq2Ms));
      for (let i = 0; i < 4; i += 1) {
        await Promise.resolve();
      }
    });

    await act(async () => {
      h2.advanceClock(100);
      h2.callbacks.onFrame?.(makeMediaFrame('3', h2.getNowMs()));
      for (let i = 0; i < 4; i += 1) {
        await Promise.resolve();
      }
      h2.callbacks.onOverlayV2?.({
        ...makeOverlay('2', controlSeq2Ms),
        overlayVersion: 2,
        overlayStage: 'TRACKED_ANALYSIS',
      });
    });

    expect(h2.hook.result.current.frame?.sequenceNumber).toBe('3');
    expect(h2.hook.result.current.matchedPresentation?.frame.sequenceNumber).toBe('2');
    expect(h2.hook.result.current.trackedPresentation?.frame.sequenceNumber).toBe('2');
    expect(h2.hook.result.current.matchedPresentation?.image).toBe(
      decodedImagesByUrl.get('data:image/jpeg;base64,seq-2'),
    );
    expect(h2.hook.result.current.hasMatchedPresentation).toBe(true);
  });

  it('drops pinned pendingTrackedFrame when it becomes stale (>= 2000ms) before decoding or when capturedAt identity does not match exactly', async () => {
    const h1 = createHarness('cam-1', 'tok-1', 2);
    const seq1MismatchUrl = 'data:image/jpeg;base64,defer-decode-mismatch';

    act(() => {
      h1.callbacks.onFrame?.(makeMediaFrame('1', h1.getNowMs(), { imageDataUrl: seq1MismatchUrl }));
    });

    act(() => {
      h1.advanceClock(100);
      const seq2Ms = h1.getNowMs();
      h1.callbacks.onFrame?.(makeMediaFrame('2', seq2Ms));
      // Mismatched capturedAt (+1ms) must NOT pin pending raw(2)
      h1.callbacks.onOverlayV2?.({
        ...makeOverlay('2', seq2Ms + 1),
        overlayVersion: 2,
        overlayStage: 'TRACKED_ANALYSIS',
      });
      h1.advanceClock(100);
      h1.callbacks.onFrame?.(makeMediaFrame('3', h1.getNowMs()));
    });

    await act(async () => {
      deferredDecodes.get(seq1MismatchUrl)?.();
      for (let i = 0; i < 12; i += 1) {
        await Promise.resolve();
      }
    });

    expect(decodedImagesByUrl.has('data:image/jpeg;base64,seq-2')).toBe(false);
    expect(decodedImagesByUrl.has('data:image/jpeg;base64,seq-3')).toBe(true);
    expect(h1.hook.result.current.frame?.sequenceNumber).toBe('3');
    expect(h1.hook.result.current.matchedPresentation).toBeNull();

    h1.hook.unmount();
    decodedImagesByUrl.clear();
    deferredDecodes.clear();

    const h2 = createHarness('cam-1', 'tok-2', 2);
    const seq1StaleUrl = 'data:image/jpeg;base64,defer-decode-stale';

    act(() => {
      h2.callbacks.onFrame?.(makeMediaFrame('1', h2.getNowMs(), { imageDataUrl: seq1StaleUrl }));
    });

    act(() => {
      h2.advanceClock(100);
      const seq2Ms = h2.getNowMs();
      h2.callbacks.onFrame?.(makeMediaFrame('2', seq2Ms));
      h2.callbacks.onOverlayV2?.({
        ...makeOverlay('2', seq2Ms),
        overlayVersion: 2,
        overlayStage: 'TRACKED_ANALYSIS',
      });
      // Advance 2000ms so seq 2 reaches >= 2000ms stale boundary while fresh raw(3) arrives
      h2.advanceClock(2000);
      h2.callbacks.onFrame?.(makeMediaFrame('3', h2.getNowMs()));
    });

    await act(async () => {
      deferredDecodes.get(seq1StaleUrl)?.();
      for (let i = 0; i < 12; i += 1) {
        await Promise.resolve();
      }
    });

    expect(decodedImagesByUrl.has('data:image/jpeg;base64,seq-2')).toBe(false);
    expect(decodedImagesByUrl.has('data:image/jpeg;base64,seq-3')).toBe(true);
    expect(h2.hook.result.current.status).toBe('LIVE');
    expect(h2.hook.result.current.frame?.sequenceNumber).toBe('3');
    expect(h2.hook.result.current.matchedPresentation).toBeNull();
  });

  it('holds only fresh raw pixels until the replacement session decodes', async () => {
    const h = createHarness('cam-1', 'tok-2', 2);
    await act(async () => {
      h.callbacks.onFrame?.(makeMediaFrame('10', h.getNowMs()));
    });
    expect(h.hook.result.current.status).toBe('LIVE');
    const imageDataUrl = 'data:image/jpeg;base64,defer-decode-replacement';
    act(() => {
      h.callbacks.onFrame?.(
        makeMediaFrame('1', h.getNowMs(), { sessionId: SESSION_2, imageDataUrl }),
      );
    });
    expect(h.hook.result.current.status).toBe('LIVE');
    expect(h.hook.result.current.image).not.toBeNull();
    expect(h.hook.result.current.frame?.sequenceNumber).toBe('10');
    expect(h.hook.result.current.matchedPresentation).toBeNull();
    expect(h.hook.result.current.trackedPresentation).toBeNull();
    await act(async () => {
      deferredDecodes.get(imageDataUrl)?.();
    });
    expect(h.hook.result.current.status).toBe('LIVE');
    expect(h.hook.result.current.frame?.sessionId).toBe(SESSION_2);
    h.hook.unmount();
  });

  it('ignores expired session switches and delayed frames from the previous session', async () => {
    const h = createHarness('cam-1', 'tok-2', 2);
    const start = h.getNowMs();
    await act(async () => {
      h.callbacks.onFrame?.(makeMediaFrame('10', start));
    });
    await act(async () => {
      h.callbacks.onFrame?.(makeMediaFrame('1', start - 2000, { sessionId: SESSION_2 }));
    });
    expect(h.hook.result.current.frame?.sequenceNumber).toBe('10');
    await act(async () => {
      h.advanceClock(50);
      h.callbacks.onFrame?.(makeMediaFrame('1', h.getNowMs(), { sessionId: SESSION_2 }));
    });
    await act(async () => {
      h.callbacks.onFrame?.(makeMediaFrame('11', start + 20));
    });
    expect(h.hook.result.current.frame?.sessionId).toBe(SESSION_2);
    h.hook.unmount();
  });

  it('rejects a retired source even after nine fast handoffs on one subscription', async () => {
    const h = createHarness('cam-1', 'tok-2', 2);
    await act(async () => h.callbacks.onFrame?.(makeMediaFrame('1', BASE_MS)));
    for (let i = 2; i <= 10; i++) {
      const sessionId = SESSION_2.slice(0, -2) + String(i).padStart(2, '0');
      await act(async () => {
        h.advanceClock(30);
        h.callbacks.onFrame?.(makeMediaFrame('1', h.getNowMs(), { sessionId }));
      });
      expect(h.hook.result.current.frame?.sessionId).toBe(sessionId);
    }
    const active = h.hook.result.current.frame;
    await act(async () => h.callbacks.onFrame?.(makeMediaFrame('2', BASE_MS + 20)));
    expect(h.hook.result.current.frame).toBe(active);
    h.hook.unmount();
  });

  it('recovers a corrupt live JPEG without manual retry and backs off repeated failures', async () => {
    const h = createHarness('cam-1', 'tok-2', 2);
    await act(async () => h.callbacks.onFrame?.(makeMediaFrame('1', h.getNowMs())));
    expect(h.hook.result.current.status).toBe('LIVE');
    for (const [attempt, delay] of [3000, 6000].entries()) {
      const url = 'data:image/jpeg;base64,defer-decode-' + attempt + '-fail';
      await act(async () => {
        h.callbacks.onFrame?.(makeMediaFrame('2', h.getNowMs(), { imageDataUrl: url }));
        deferredDecodes.get(url)!();
      });
      expect(h.hook.result.current.image).toBeNull();
      expect(h.hook.result.current.matchedPresentation).toBeNull();
      await act(async () => h.advanceClock(delay - 1));
      expect(h.streamCameraVideo).toHaveBeenCalledTimes(attempt + 1);
      await act(async () => h.advanceClock(1));
      expect(h.streamCameraVideo).toHaveBeenCalledTimes(attempt + 2);
    }
    await act(async () => h.callbacks.onFrame?.(makeMediaFrame('3', h.getNowMs())));
    expect(h.hook.result.current.status).toBe('LIVE');
    expect(h.hook.result.current.frame?.sequenceNumber).toBe('3');
    h.hook.unmount();
  });

  it('continues decoding a replacement session after a retired JPEG fails', async () => {
    const h = createHarness('cam-1', 'tok-2', 2);
    const url = 'data:image/jpeg;base64,defer-decode-old-fail';
    await act(async () => {
      h.callbacks.onFrame?.(makeMediaFrame('10', h.getNowMs(), { imageDataUrl: url }));
      h.advanceClock(80);
      h.callbacks.onFrame?.(makeMediaFrame('1', h.getNowMs(), { sessionId: SESSION_2 }));
      deferredDecodes.get(url)!();
    });
    expect(h.hook.result.current.frame?.sessionId).toBe(SESSION_2);
    h.hook.unmount();
  });

  it('keeps the newest queued video when older packets arrive during decode', async () => {
    const h = createHarness('cam-1', 'tok-2', 2);
    const url = 'data:image/jpeg;base64,defer-decode-order';
    await act(async () => {
      h.callbacks.onFrame?.(makeMediaFrame('1', h.getNowMs(), { imageDataUrl: url }));
      h.callbacks.onFrame?.(makeMediaFrame('3', h.getNowMs()));
      h.callbacks.onFrame?.(makeMediaFrame('2', h.getNowMs()));
      deferredDecodes.get(url)!();
    });
    expect(h.hook.result.current.frame?.sequenceNumber).toBe('3');
    h.hook.unmount();
  });

  it('keeps pendingTrackedFrame bounded to 1 newest tracked slot and clears it on session change or EOF', async () => {
    const h1 = createHarness('cam-1', 'tok-1', 2);
    const seq1BoundedUrl = 'data:image/jpeg;base64,defer-decode-bounded';

    act(() => {
      h1.callbacks.onFrame?.(makeMediaFrame('1', h1.getNowMs(), { imageDataUrl: seq1BoundedUrl }));
    });

    act(() => {
      h1.advanceClock(100);
      const seq2Ms = h1.getNowMs();
      h1.callbacks.onFrame?.(makeMediaFrame('2', seq2Ms));
      h1.callbacks.onOverlayV2?.({
        ...makeOverlay('2', seq2Ms),
        overlayVersion: 2,
        overlayStage: 'TRACKED_ANALYSIS',
      });

      h1.advanceClock(100);
      h1.callbacks.onFrame?.(makeMediaFrame('3', h1.getNowMs()));

      h1.advanceClock(100);
      const seq4Ms = h1.getNowMs();
      h1.callbacks.onFrame?.(makeMediaFrame('4', seq4Ms));
      h1.callbacks.onOverlayV2?.({
        ...makeOverlay('4', seq4Ms),
        overlayVersion: 2,
        overlayStage: 'TRACKED_ANALYSIS',
      });

      h1.advanceClock(100);
      h1.callbacks.onFrame?.(makeMediaFrame('5', h1.getNowMs()));
    });

    await act(async () => {
      deferredDecodes.get(seq1BoundedUrl)?.();
      for (let i = 0; i < 16; i += 1) {
        await Promise.resolve();
      }
    });

    expect(decodedImagesByUrl.has('data:image/jpeg;base64,seq-2')).toBe(false);
    expect(decodedImagesByUrl.has('data:image/jpeg;base64,seq-4')).toBe(true);
    expect(decodedImagesByUrl.has('data:image/jpeg;base64,seq-5')).toBe(true);
    expect(h1.hook.result.current.frame?.sequenceNumber).toBe('5');
    expect(h1.hook.result.current.matchedPresentation?.frame.sequenceNumber).toBe('4');
    expect(h1.hook.result.current.trackedPresentation?.frame.sequenceNumber).toBe('4');

    h1.hook.unmount();
    decodedImagesByUrl.clear();
    deferredDecodes.clear();

    // Session change clears any pendingTrackedFrame from the prior session
    const h2 = createHarness('cam-1', 'tok-2', 2);
    const seq1SessionUrl = 'data:image/jpeg;base64,defer-decode-session-change';

    act(() => {
      h2.callbacks.onFrame?.(makeMediaFrame('1', h2.getNowMs(), { imageDataUrl: seq1SessionUrl }));
    });

    act(() => {
      h2.advanceClock(100);
      const seq2Ms = h2.getNowMs();
      h2.callbacks.onFrame?.(makeMediaFrame('2', seq2Ms));
      h2.callbacks.onOverlayV2?.({
        ...makeOverlay('2', seq2Ms),
        overlayVersion: 2,
        overlayStage: 'TRACKED_ANALYSIS',
      });

      h2.advanceClock(100);
      h2.callbacks.onFrame?.(makeMediaFrame('1', h2.getNowMs(), { sessionId: SESSION_2 }));
    });

    await act(async () => {
      deferredDecodes.get(seq1SessionUrl)?.();
      for (let i = 0; i < 12; i += 1) {
        await Promise.resolve();
      }
    });

    expect(decodedImagesByUrl.has('data:image/jpeg;base64,seq-2')).toBe(false);
    expect(h2.hook.result.current.frame?.sessionId).toBe(SESSION_2);
    expect(h2.hook.result.current.frame?.sequenceNumber).toBe('1');
    expect(h2.hook.result.current.matchedPresentation).toBeNull();
    expect(h2.hook.result.current.trackedOverlayMetadata).toBeNull();

    h2.hook.unmount();
    decodedImagesByUrl.clear();
    deferredDecodes.clear();

    // Stream EOF clears any pendingTrackedFrame before late decode resolution
    const h3 = createHarness('cam-1', 'tok-3', 2);
    const seq1EofUrl = 'data:image/jpeg;base64,defer-decode-eof';

    act(() => {
      h3.callbacks.onFrame?.(makeMediaFrame('1', h3.getNowMs(), { imageDataUrl: seq1EofUrl }));
    });

    act(() => {
      h3.advanceClock(100);
      const seq2Ms = h3.getNowMs();
      h3.callbacks.onFrame?.(makeMediaFrame('2', seq2Ms));
      h3.callbacks.onOverlayV2?.({
        ...makeOverlay('2', seq2Ms),
        overlayVersion: 2,
        overlayStage: 'TRACKED_ANALYSIS',
      });
    });

    await act(async () => {
      h3.callbacks.resolveStream?.();
      await Promise.resolve();
    });

    await act(async () => {
      deferredDecodes.get(seq1EofUrl)?.();
      for (let i = 0; i < 12; i += 1) {
        await Promise.resolve();
      }
    });

    expect(decodedImagesByUrl.has('data:image/jpeg;base64,seq-2')).toBe(false);
    expect(h3.hook.result.current.status).toBe('UNAVAILABLE');
    expect(h3.hook.result.current.matchedPresentation).toBeNull();
  });
});
