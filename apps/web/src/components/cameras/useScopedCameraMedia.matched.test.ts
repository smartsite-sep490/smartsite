// @vitest-environment jsdom
import {
  forLivePlayback,
  resolveLiveOverlayAlignment,
  selectLivePixels,
} from './liveOverlayAlignment';
import { toScopedOverlayMetadataPreview } from './scopedRealtimePreview';
import { AuthContext } from '../../features/auth/auth-session';
import { WebSession } from '../../features/auth/web-session';
import type { LoginResponse } from '@smartsite/api-client';
import {
  createElement,
  useContext,
  useSyncExternalStore,
  type ReactNode,
  useLayoutEffect,
} from 'react';
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, type SmartSiteManagementClient } from '@smartsite/api-client';
import type {
  CameraMediaFrame,
  CameraOverlayMetadataFrame,
  CameraOverlayV2Frame,
} from '@smartsite/contracts/camera-preview';
import { useScopedCameraMedia, type UseScopedCameraMediaResult } from './useScopedCameraMedia';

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
          signal?: AbortSignal;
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
  it('decodes bounded JPEG bitmaps and releases discarded frames', async () => {
    const images = Array.from({ length: 19 }, () => ({ width: 640, height: 360, close: vi.fn() }));
    let n = 0;
    const decode = vi.fn(async (blob: Blob) => {
      expect(blob.type).toBe('image/jpeg');
      return images[n++];
    });
    vi.stubGlobal('createImageBitmap', decode);
    const h = createHarness();
    try {
      for (let i = 0; i < 19; i++) {
        await act(async () => {
          h.callbacks.onFrame?.(
            makeMediaFrame(String(i + 1), h.getNowMs(), {
              imageDataUrl: 'data:image/jpeg;base64,/9j/2Q==',
            }),
          );
        });
      }
      expect(decode).toHaveBeenCalledTimes(19);
      expect(decode.mock.calls[0]?.[0]).toMatchObject({ type: 'image/jpeg', size: 4 });
      expect(decodedImagesByUrl.size).toBe(0);
      expect(h.hook.result.current.image).toBe(images[18]);
      expect(images[0]?.close).toHaveBeenCalledOnce();
      expect(images[18]?.close).not.toHaveBeenCalled();
    } finally {
      h.hook.unmount();
      vi.unstubAllGlobals();
    }
    for (const image of images) expect(image.close).toHaveBeenCalledOnce();
  });

  it('closes bitmaps rejected by dimensions or by unmount during decode', async () => {
    for (const stale of [false, true]) {
      const image = { width: stale ? 640 : 1280, height: 360, close: vi.fn() };
      let finish!: () => void;
      const pending = new Promise<typeof image>((resolve) => {
        finish = () => resolve(image);
      });
      vi.stubGlobal('createImageBitmap', () => pending);
      const h = createHarness();
      try {
        act(() => {
          h.callbacks.onFrame?.(
            makeMediaFrame('1', h.getNowMs(), {
              imageDataUrl: 'data:image/jpeg;base64,/9j/2Q==',
            }),
          );
        });
        if (stale) h.hook.unmount();
        await act(async () => {
          finish();
        });
        expect(image.close).toHaveBeenCalledOnce();
        expect(h.hook.result.current.image).toBeNull();
      } finally {
        if (!stale) h.hook.unmount();
        vi.unstubAllGlobals();
      }
    }
  });

  it.each([false, true])(
    'adopts a fresh frame on proactive renewal (slow first decode %s)',
    async (slow) => {
      const lateUrl = 'data:image/jpeg;base64,defer-decode-renewal';
      const streamCameraVideo = vi.fn<SmartSiteManagementClient['streamCameraVideo']>(
        (token, _site, _camera, onFrame, options) => {
          if (token === 'new' && !streamCameraVideo.mock.calls[0]![4]?.signal?.aborted) {
            return Promise.reject(new ApiError('http', 'Viewer capacity reached', 429));
          }
          // The replacement socket can replay an older exact packet before its live edge.
          onFrame(makeMediaFrame(token === 'old' ? '1' : '2', Date.now()));
          if (token === 'new') {
            onFrame(makeMediaFrame('5', Date.now(), slow ? { imageDataUrl: lateUrl } : {}));
            if (slow)
              setTimeout(() => {
                for (const seq of ['6', '7', '6']) {
                  onFrame(makeMediaFrame(seq, Date.now()));
                  options?.onOverlayV2Metadata?.({
                    ...makeOverlay(seq, Date.now()),
                    overlayVersion: 2,
                    overlayStage: 'TRACKED_ANALYSIS',
                  });
                }
              }, 10);
          }
          return new Promise<void>(() => {});
        },
      );
      const old: LoginResponse = {
        accessToken: 'old',
        tokenType: 'Bearer',
        accessTokenExpiresAt: new Date(Date.now() + 3000).toISOString(),
        refreshTokenExpiresAt: new Date(Date.now() + 600000).toISOString(),
        user: {
          id: '1',
          username: 'viewer',
          displayName: 'Viewer',
          isActive: true,
          mustChangePassword: false,
          roleAssignments: [{ role: 'SITE_MANAGER', siteId: 'site-1' }],
        },
      };
      const client = {
        streamCameraVideo,
        refresh: async () => ({ ...old, accessToken: 'new' }),
      } as unknown as SmartSiteManagementClient;
      const manager = new WebSession('http://localhost:3000', client);
      manager.accept(old);
      const Wrapper = ({ children }: { children: ReactNode }) =>
        createElement(
          AuthContext.Provider,
          { value: { ...useContext(AuthContext), manager, epoch: 0 } },
          children,
        );
      const hook = renderHook(
        () => {
          const { token } = useSyncExternalStore(manager.subscribe, manager.getSnapshot);
          return useScopedCameraMedia({
            client,
            token,
            sessionScope: 'sess',
            siteId: 'site-1',
            cameraId: 'cam-1',
            cameraExternalId: 'cam-ext-1',
            isLive: true,
            overlayMetadataVersion: 2,
          });
        },
        { wrapper: Wrapper },
      );
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(hook.result.current.frame?.sequenceNumber).toBe('1');
      for (let n = 0; n < 2; n++) {
        await act(async () => {
          streamCameraVideo.mock.calls[0]![3](makeMediaFrame(String(n + 3), Date.now()));
          await vi.advanceTimersByTimeAsync(750);
        });
      }
      if (slow) {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(20);
        });
        expect(manager.getSnapshot().token).toBe('new');
        expect(decodedImagesByUrl.has(makeMediaFrame('6', Date.now()).imageDataUrl)).toBe(false);
        expect(hook.result.current.frame?.sequenceNumber).toBe('7');
        expect(hook.result.current.trackedPresentation?.frame.sequenceNumber).toBe('7');
        expect(deferredDecodes.has(lateUrl)).toBe(true);
        const release = vi.fn();
        Object.assign(decodedImagesByUrl.get(lateUrl)!, { close: release });
        await act(async () => {
          deferredDecodes.get(lateUrl)?.();
        });
        expect(release).toHaveBeenCalledTimes(1);
        await act(async () => {
          await vi.advanceTimersByTimeAsync(390);
        });
      }
      expect(hook.result.current.frame?.sequenceNumber).toBe(slow ? '7' : '5');
      expect(streamCameraVideo.mock.calls.map((call) => call[0])).toEqual(['old', 'new']);
      expect(streamCameraVideo.mock.calls[0]![4]?.signal?.aborted).toBe(true);
      expect(streamCameraVideo.mock.calls[1]![4]?.signal?.aborted).toBe(false);
      hook.unmount();
      expect(streamCameraVideo.mock.calls[1]![4]?.signal?.aborted).toBe(true);
    },
  );
  it('starts fresh authentication before the first cleared paint on a managed token change', async () => {
    const streamCameraVideo = vi.fn<SmartSiteManagementClient['streamCameraVideo']>(
      () => new Promise<void>(() => {}),
    );
    const client = { streamCameraVideo } as unknown as SmartSiteManagementClient;
    const paints: Array<[string | undefined, string | undefined]> = [];
    const hook = renderHook(
      ({ token }) => {
        const media = useScopedCameraMedia({
          client,
          token,
          sessionScope: 'sess',
          siteId: 'site-1',
          cameraId: 'cam-1',
          cameraExternalId: 'cam-ext-1',
          enabled: true,
          isLive: true,
          overlayMetadataVersion: 2,
          now: clock,
        });
        useLayoutEffect(() => {
          paints.push([streamCameraVideo.mock.calls.at(-1)?.[0], media.frame?.sequenceNumber]);
        }, [token, media.frame]);
        return media;
      },
      { initialProps: { token: 'first' } },
    );
    function clock() {
      return BASE_MS;
    }
    const first = streamCameraVideo.mock.calls[0]!;
    await act(async () => first[3](makeMediaFrame('1', BASE_MS)));
    expect(hook.result.current.frame?.sequenceNumber).toBe('1');
    paints.length = 0;
    hook.rerender({ token: 'fresh' });
    expect(first[4]?.signal?.aborted).toBe(true);
    expect(paints[0]).toEqual(['fresh', undefined]);
    expect(streamCameraVideo).toHaveBeenCalledTimes(2);
    const replacement = streamCameraVideo.mock.calls[1]![3];
    await act(async () => replacement(makeMediaFrame('0', BASE_MS)));
    expect(hook.result.current.frame).toBeNull();
    await act(async () => replacement(makeMediaFrame('2', BASE_MS)));
    expect(hook.result.current.frame?.sequenceNumber).toBe('2');
    await act(async () => replacement(makeMediaFrame('0', BASE_MS, { sessionId: SESSION_2 })));
    expect(hook.result.current.frame?.sequenceNumber).toBe('0');
    expect(hook.result.current.frame?.sessionId).toBe(SESSION_2);
    hook.unmount();
  });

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
    h.hook.unmount();
  });
  it.each([80, 900])(
    'does not open a speculative viewer for a short burst or delayed feed (%i ms age)',
    async (age) => {
      const h = createHarness('cam-1', 'tok-1', 2, true);
      try {
        const count = age === 80 ? 12 : 30;
        for (let n = 1; n <= count; n++) {
          act(() => h.advanceClock(80));
          await act(async () => h.callbacks.onFrame?.(makeMediaFrame(String(n), h.getNowMs() - age)));
        }
        await act(async () => h.advanceClock(560));
        expect(h.streamCameraVideo).toHaveBeenCalledTimes(1);
      } finally {
        h.hook.unmount();
      }
    },
  );

  it('can recover a proven fast feed that goes silent during the first ten seconds', async () => {
    const h = createHarness('cam-1', 'tok-1', 2, true);
    try {
      const primary = h.callbacks.onFrame;
      const signal = h.streamCameraVideo.mock.calls[0]![4]?.signal;
      const reject = h.callbacks.rejectStream;
      signal?.addEventListener('abort', () => reject?.(new ApiError('cancelled', 'cancelled')));
      for (let n = 1; n <= 30; n++) {
        act(() => h.advanceClock(80));
        await act(async () => primary?.(makeMediaFrame(String(n), h.getNowMs() - 400)));
      }
      await act(async () => h.advanceClock(549));
      expect(h.streamCameraVideo).toHaveBeenCalledTimes(1);
      await act(async () => h.advanceClock(1));
      expect(h.streamCameraVideo).toHaveBeenCalledTimes(2);
      expect(signal?.aborted).toBe(false);
      expect(h.hook.result.current.image).not.toBeNull();
      await act(async () => h.callbacks.onFrame?.(makeMediaFrame('38', h.getNowMs() - 100)));
      expect(signal?.aborted).toBe(true);
      expect(h.hook.result.current.frame?.sequenceNumber).toBe('38');
      expect(h.hook.result.current.image).not.toBeNull();
    } finally {
      h.hook.unmount();
    }
  });

  it('retires a silent fast live socket before expiry, without extending pixels or bypassing denial', async () => {
    const h = createHarness('cam-1', 'tok-1', 2, true);
    for (let i = 1; i <= 110; i++) {
      act(() => h.advanceClock(100));
      await act(async () => h.callbacks.onFrame?.(makeMediaFrame(String(i), h.getNowMs())));
    }
    const signal = h.streamCameraVideo.mock.calls[0]![4]?.signal;
    const rejectOld = h.callbacks.rejectStream;
    signal?.addEventListener('abort', () => rejectOld?.(new ApiError('cancelled', 'cancelled')));
    await act(async () => h.advanceClock(400));
    expect(signal?.aborted).toBe(false);
    await act(async () => h.callbacks.onFrame?.(makeMediaFrame('111', h.getNowMs())));
    await act(async () => h.advanceClock(550));
    expect(signal?.aborted).toBe(false);
    expect(h.streamCameraVideo).toHaveBeenCalledTimes(2);
    expect(h.hook.result.current.frame?.sequenceNumber).toBe('111');
    act(() => h.advanceClock(1450));
    expect(h.hook.result.current.image).toBeNull();
    await act(async () => h.callbacks.rejectStream?.(new ApiError('http', 'Forbidden', 403)));
    act(() => h.advanceClock(10000));
    expect(h.hook.result.current.status).toBe('HALTED');
    expect(h.streamCameraVideo).toHaveBeenCalledTimes(2);
    h.hook.unmount();
  });
  it('resumes from a new live socket, ignores the old backlog and limits repeat reconnects', async () => {
    const h = createHarness('cam-1', 'tok-1', 2, true);
    const old = h.callbacks.onFrame;
    const signal = h.streamCameraVideo.mock.calls[0]![4]?.signal;
    const rejectOld = h.callbacks.rejectStream;
    signal?.addEventListener('abort', () => rejectOld?.(new ApiError('cancelled', 'cancelled')));
    for (let i = 1; i <= 110; i++) {
      act(() => h.advanceClock(100));
      await act(async () => old?.(makeMediaFrame(String(i), h.getNowMs())));
    }
    await act(async () => h.advanceClock(900));
    expect(h.streamCameraVideo).toHaveBeenCalledTimes(2);
    await act(async () => h.callbacks.onFrame?.(makeMediaFrame('126', h.getNowMs())));
    await act(async () => old?.(makeMediaFrame('127', h.getNowMs())));
    expect(h.hook.result.current.frame?.sequenceNumber).toBe('126');
    expect(h.hook.result.current.status).toBe('LIVE');
    await act(async () => h.advanceClock(1600));
    expect(h.streamCameraVideo.mock.calls[1]![4]?.signal?.aborted).toBe(false);
    h.hook.unmount();
  });

  it.each([true, false])(
    'does not mistake a late burst for recovery (candidate ahead: %s)',
    async (ahead) => {
      const h = createHarness('cam-1', 'tok-1', 2, true);
      const original = h.callbacks.onFrame;
      const signal = h.streamCameraVideo.mock.calls[0]![4]?.signal;
      const rejectOld = h.callbacks.rejectStream;
      signal?.addEventListener('abort', () => rejectOld?.(new ApiError('cancelled', 'cancelled')));
      for (let i = 1; i <= 110; i++) {
        act(() => h.advanceClock(100));
        await act(async () => original?.(makeMediaFrame(String(i), h.getNowMs())));
      }
      await act(async () => h.advanceClock(1950));
      const backup = h.callbacks.onFrame;
      await act(async () => original?.(makeMediaFrame('111', h.getNowMs() - 1850)));
      expect(h.streamCameraVideo.mock.calls[1]![4]?.signal?.aborted).toBe(false);
      await act(async () => original?.(makeMediaFrame('113', h.getNowMs() - 1650)));
      await act(async () =>
        backup?.(makeMediaFrame(ahead ? '128' : '112', h.getNowMs() - (ahead ? 150 : 1750))),
      );
      expect(signal?.aborted).toBe(ahead);
      expect(h.hook.result.current.frame?.sequenceNumber).toBe(ahead ? '128' : '113');
      expect(h.streamCameraVideo).toHaveBeenCalledTimes(2);
      h.hook.unmount();
    },
  );

  it('bounds a silent backup even when the old feed keeps delivering late frames', async () => {
    const h = createHarness('cam-1', 'tok-1', 2, true);
    const old = h.callbacks.onFrame;
    for (let i = 1; i <= 110; i++) {
      act(() => h.advanceClock(100));
      await act(async () => old?.(makeMediaFrame(String(i), h.getNowMs())));
    }
    await act(async () => h.advanceClock(1600));
    const backup = h.streamCameraVideo.mock.calls[1]![4]?.signal;
    for (let i = 111; i <= 163; i++) {
      act(() => h.advanceClock(100));
      await act(async () => old?.(makeMediaFrame(String(i), h.getNowMs() - 1500)));
    }
    expect(backup?.aborted).toBe(true);
    expect(h.streamCameraVideo.mock.calls[0]![4]?.signal?.aborted).toBe(false);
    h.hook.unmount();
  });
  it('keeps the original socket when it recovers before the replacement decodes', async () => {
    const h = createHarness('cam-1', 'tok-1', 2, true);
    const original = h.callbacks.onFrame;
    for (let i = 1; i <= 110; i++) {
      act(() => h.advanceClock(100));
      await act(async () => original?.(makeMediaFrame(String(i), h.getNowMs())));
    }
    await act(async () => h.advanceClock(900));
    expect(h.streamCameraVideo).toHaveBeenCalledTimes(2);
    await act(async () => original?.(makeMediaFrame('120', h.getNowMs())));
    expect(h.streamCameraVideo.mock.calls[0]![4]?.signal?.aborted).toBe(false);
    expect(h.streamCameraVideo.mock.calls[1]![4]?.signal?.aborted).toBe(true);
    expect(h.hook.result.current.frame?.sequenceNumber).toBe('120');
    h.hook.unmount();
  });
  it('closes both viewer sockets when a stalled camera leaves scope', async () => {
    const h = createHarness('cam-1', 'tok-1', 2, true);
    for (let i = 1; i <= 110; i++) {
      act(() => h.advanceClock(100));
      await act(async () => h.callbacks.onFrame?.(makeMediaFrame(String(i), h.getNowMs())));
    }
    await act(async () => h.advanceClock(900));
    expect(h.streamCameraVideo).toHaveBeenCalledTimes(2);
    h.hook.unmount();
    for (const call of h.streamCameraVideo.mock.calls) expect(call[4]?.signal?.aborted).toBe(true);
  });
  it('does not retire a naturally slow live feed between samples', async () => {
    const h = createHarness('cam-1', 'tok-1', 2, true);
    for (let i = 1; i <= 15; i++) {
      await act(async () => h.callbacks.onFrame?.(makeMediaFrame(String(i), h.getNowMs())));
      act(() => h.advanceClock(1700));
    }
    expect(h.streamCameraVideo.mock.calls[0]![4]?.signal?.aborted).toBe(false);
    expect(h.streamCameraVideo).toHaveBeenCalledTimes(1);
    h.hook.unmount();
  });
  it('reopens once immediately after a live v2 transport loss even if the tab paused past TTL', async () => {
    const h = createHarness('cam-1', 'tok-1', 2);
    await act(async () => h.callbacks.onFrame?.(makeMediaFrame('1', BASE_MS)));
    act(() => h.advanceClock(5990));
    expect(h.hook.result.current.image).toBeNull();
    const disconnect = () => h.callbacks.rejectStream?.(new ApiError('network', 'socket lost'));
    await act(async () => disconnect());
    expect(h.streamCameraVideo).toHaveBeenCalledTimes(2);
    expect(h.hook.result.current.image).toBeNull();
    await act(async () => disconnect());
    act(() => h.advanceClock(1999));
    expect(h.streamCameraVideo).toHaveBeenCalledTimes(2);
    act(() => h.advanceClock(1));
    expect(h.streamCameraVideo).toHaveBeenCalledTimes(3);
    h.hook.unmount();
  });

  it('keeps the original TTL on a live transport retry and honours access denial', async () => {
    const h = createHarness('cam-1', 'tok-1', 2);
    await act(async () => h.callbacks.onFrame?.(makeMediaFrame('1', BASE_MS)));
    act(() => h.advanceClock(1500));
    await act(async () => h.callbacks.rejectStream?.(new ApiError('network', 'socket lost')));
    expect(h.streamCameraVideo).toHaveBeenCalledTimes(2);
    expect(h.hook.result.current.frame?.sequenceNumber).toBe('1');
    act(() => h.advanceClock(500));
    expect(h.hook.result.current.image).toBeNull();
    await act(async () => h.callbacks.rejectStream?.(new ApiError('http', 'Forbidden', 403)));
    act(() => h.advanceClock(5000));
    expect(h.hook.result.current.status).toBe('HALTED');
    expect(h.streamCameraVideo).toHaveBeenCalledTimes(2);
    h.hook.unmount();
  });
  it('reopens a productive viewer on early clean EOF without extending pixels or looping', async () => {
    const h = createHarness('cam-1', 'tok-1', 2);
    for (let seq = 1; seq <= 317; seq++) {
      await act(async () => h.callbacks.onFrame?.(makeMediaFrame(String(seq), h.getNowMs())));
      act(() => h.advanceClock(1000));
    }
    await act(async () => h.callbacks.resolveStream?.());
    expect(h.streamCameraVideo).toHaveBeenCalledTimes(2);
    expect(h.hook.result.current.frame?.sequenceNumber).toBe('317');
    act(() => h.advanceClock(1000));
    expect(h.hook.result.current.image).toBeNull();
    await act(async () => h.callbacks.resolveStream?.());
    expect(h.streamCameraVideo).toHaveBeenCalledTimes(2);
    expect(h.hook.result.current.status).toBe('UNAVAILABLE');
    h.hook.unmount();
  });
  it('reauthenticates at scheduled viewer EOF while fresh pixels expire on their original deadline', async () => {
    const h = createHarness('cam-1', 'tok-1', 2);
    await act(async () => {
      h.callbacks.onFrame?.(makeMediaFrame('1', BASE_MS));
    });
    // Model a productive connection up to scheduled EOF. A silent socket
    // would already have been retired by the no-frame watchdog.
    for (let seq = 2; seq <= 600; seq++) {
      act(() => h.advanceClock(1000));
      await act(async () => h.callbacks.onFrame?.(makeMediaFrame(String(seq), h.getNowMs())));
    }
    expect(h.streamCameraVideo).toHaveBeenCalledTimes(1);
    act(() => h.advanceClock(500));
    await act(async () => {
      h.callbacks.onFrame?.(makeMediaFrame('601', h.getNowMs()));
    });
    await act(async () => {
      h.advanceClock(500);
      h.callbacks.resolveStream?.();
    });
    expect(h.streamCameraVideo).toHaveBeenCalledTimes(2);
    expect(h.hook.result.current.frame?.sequenceNumber).toBe('601');
    act(() => h.advanceClock(1500));
    expect(h.hook.result.current.image).toBeNull();
    await act(async () => h.callbacks.rejectStream?.(new ApiError('http', 'Forbidden', 403)));
    expect(h.hook.result.current.status).toBe('HALTED');
    expect(h.streamCameraVideo).toHaveBeenCalledTimes(2);
    h.hook.unmount();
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
    h.hook.unmount();
  });
  it.each([0, 400])(
    'keeps exact live pairs with 500ms AI lag and %i ms transport latency',
    async (transport) => {
      const h = createHarness('cam-1', 'tok-1', 2, true);
      const first = h.getNowMs() - transport;
      let visible = 0;
      const matched: string[] = [];
      for (let i = 1; i <= 32; i++) {
        await act(async () => {
          if (i > 1) h.advanceClock(100);
          h.callbacks.onFrame?.(makeMediaFrame(String(i), first + (i - 1) * 100));
          await Promise.resolve();
          if (i >= 6 && i <= 24)
            h.callbacks.onOverlayV2?.({
              ...makeOverlay(String(i - 5), first + (i - 6) * 100),
              detections: [
                {
                  trackId: 7,
                  confidence: 0.95,
                  active: true,
                  label: 'MISSING HARD HAT',
                  confirmedMissingItems: ['HARD_HAT'],
                  boundingBox: { x1: i / 100, y1: 0.2, x2: 0.7, y2: 0.9 },
                },
              ],
              overlayVersion: 2,
              overlayStage: 'TRACKED_ANALYSIS',
            });
        });
        const live = forLivePlayback(h.hook.result.current);
        const pair = live.matchedPresentation;
        const next = Number((pair?.frame ?? live.frame)?.sequenceNumber);
        expect(next).toBeGreaterThanOrEqual(visible);
        visible = next;
        if (i >= 12 && i <= 24 && pair) {
          expect(pair.frame.sequenceNumber).toBe(pair.overlayMetadata.sequenceNumber);
          expect(pair.frame.capturedAt).toBe(pair.overlayMetadata.capturedAt);
          expect(pair.overlayMetadata.detections[0]?.boundingBox.x1).toBe(i / 100);
          matched.push(pair.frame.sequenceNumber);
        }
      }
      expect(matched).toEqual(Array.from({ length: 13 }, (_, i) => String(i + 7)));
      expect(visible).toBe(32);
      expect(h.hook.result.current.matchedPresentation).toBeNull();
    },
  );
  it.each(['recover', 'timeout', 'second empty', 'zone', 'tenHz'] as const)(
    'keeps an exact video pair across an isolated empty sample then handles %s',
    async (outcome) => {
      const h = createHarness('cam-1', 'tok-1', 2, true);
      const zone = outcome === 'zone';
      const show = async (seq: string, present: boolean) => {
        const at = h.getNowMs() - 100;
        await act(async () => h.callbacks.onFrame?.(makeMediaFrame(seq, at)));
        await act(async () =>
          h.callbacks.onOverlayV2?.({
            ...makeOverlay(seq, at),
            overlayVersion: 2,
            overlayStage: 'TRACKED_ANALYSIS',
            [zone ? 'zoneDetections' : 'detections']: present
              ? [
                  {
                    regionId: zone ? 'region-crane-01' : undefined,
                    trackId: 7,
                    confidence: 0.95,
                    active: true,
                    label: 'Person',
                    boundingBox: { x1: 0.1, y1: 0.1, x2: 0.5, y2: 0.6 },
                  },
                ]
              : [],
          }),
        );
      };
      const pair = () => forLivePlayback(h.hook.result.current).matchedPresentation;
      await show('1', true);
      expect(pair()?.frame.sequenceNumber).toBe('1');
      act(() => h.advanceClock(outcome === 'tenHz' ? 100 : 60));
      await show('2', false);
      expect(pair()?.frame.sequenceNumber).toBe('1');
      expect(pair()?.overlayMetadata.sequenceNumber).toBe('1');
      act(() => h.advanceClock(outcome === 'tenHz' ? 100 : 50));
      if (outcome === 'tenHz') expect(pair()?.frame.sequenceNumber).toBe('1');
      if (outcome !== 'timeout') await show('3', outcome === 'recover' || outcome === 'tenHz' || zone);
      if (outcome === 'second empty') expect(pair()?.frame.sequenceNumber).toBe('3');
      act(() => h.advanceClock(100));
      expect(pair()?.frame.sequenceNumber).toBe(outcome === 'timeout' ? '2' : '3');
      expect(pair()?.overlayMetadata[zone ? 'zoneDetections' : 'detections']).toHaveLength(
        outcome === 'recover' || outcome === 'tenHz' || zone ? 1 : 0,
      );
    },
  );

  it('keeps the tracked person through faster preliminary packets and releases when analysis stops', async () => {
    const h = createHarness('cam-1', 'tok-1', 2, true);
    const start = h.getNowMs() - 350;
    let visible = 0;
    const painted: number[] = [];
    for (let i = 1; i <= 46; i++) {
      await act(async () => {
        if (i > 1) h.advanceClock(100);
        h.callbacks.onFrame?.(makeMediaFrame(String(i), start + (i - 1) * 100));
        await Promise.resolve();
        if (i % 2 === 1 && i >= 3)
          h.callbacks.onOverlayV2?.(preliminary(String(i - 1), start + (i - 2) * 100));
        if (i % 6 === 0 && i <= 36)
          h.callbacks.onOverlayV2?.({
            ...makeOverlay(String(i - 4), start + (i - 5) * 100),
            overlayVersion: 2,
            overlayStage: 'TRACKED_ANALYSIS',
            detections: [
              {
                trackId: 7,
                confidence: 0.95,
                active: true,
                label: 'Person',
                boundingBox: { x1: 0.1, y1: 0.2, x2: 0.7, y2: 0.9 },
              },
            ],
          });
      });
      const live = forLivePlayback(h.hook.result.current);
      const pair = live.matchedPresentation;
      const next = Number((pair?.frame ?? live.frame)?.sequenceNumber);
      expect(next).toBeGreaterThanOrEqual(visible);
      visible = next;
      if (pair?.overlayMetadata.detections.length) {
        expect(pair.frame.sequenceNumber).toBe(pair.overlayMetadata.sequenceNumber);
        if (painted.at(-1) !== next) painted.push(next);
      }
    }
    expect(painted).toEqual([8, 14, 20, 26, 32]);
    expect(visible).toBeGreaterThanOrEqual(44);
  });
  it('discards near-expiry startup pixels but still pairs the next delayed person', async () => {
    const h = createHarness('cam-1', 'tok-1', 2, true);
    const base = h.getNowMs() - 1875;
    const track = (seq: string, captured: number) =>
      h.callbacks.onOverlayV2?.({
        ...makeOverlay(seq, captured),
        overlayVersion: 2,
        overlayStage: 'TRACKED_ANALYSIS',
        detections: [
          {
            trackId: 1,
            confidence: 0.95,
            active: true,
            label: 'Person',
            boundingBox: { x1: 0.1, y1: 0.1, x2: 0.5, y2: 0.6 },
          },
        ],
      });
    await act(async () => h.callbacks.onFrame?.(makeMediaFrame('1', base)));
    await act(async () => track('1', base));
    act(() => h.advanceClock(130));
    expect(h.hook.result.current.image).toBeNull();
    expect(h.hook.result.current.matchedPresentation).toBeNull();
    // The feed catches up in a burst after the initial cached pair expires.
    let elapsed = 130;
    for (const [index, at] of [
      460, 620, 710, 795, 870, 970, 1040, 1070, 1120, 1160, 1205, 1240,
    ].entries()) {
      await act(async () => {
        h.advanceClock(at - elapsed);
        elapsed = at;
        h.callbacks.onFrame?.(makeMediaFrame(String(index + 16), base + 980 + index * 70));
      });
    }
    await act(async () => track('19', base + 1190));
    expect(forLivePlayback(h.hook.result.current).matchedPresentation?.frame.sequenceNumber).toBe(
      '19',
    );
    h.hook.unmount();
  });
  it.each([47, 49, 50, 51, 53, 54, 55])(
    'respects the exact live pairing budget without rewinding at frame %i',
    async (arrival) => {
      const h = createHarness('cam-1', 'tok-1', 2, true);
      const start = h.getNowMs() - 650;
      // 15 fps. The detector speeds up briefly, then takes 10–18 frames to reply.
      const arrivals = new Map([
        [8, 1],
        [17, 10],
        [26, 19],
        [33, 28],
        [arrival, 37],
      ]);
      let visible = 0;
      for (let i = 1; i <= arrival; i++) {
        await act(async () => {
          if (i > 1) h.advanceClock(67);
          h.callbacks.onFrame?.(makeMediaFrame(String(i), start + (i - 1) * 67));
          await Promise.resolve();
          if (i % 4 === 0)
            h.callbacks.onOverlayV2?.(preliminary(String(i - 2), start + (i - 3) * 67));
          const seq = arrivals.get(i);
          if (seq)
            h.callbacks.onOverlayV2?.({
              ...makeOverlay(String(seq), start + (seq - 1) * 67),
              overlayVersion: 2,
              overlayStage: 'TRACKED_ANALYSIS',
              detections: [
                {
                  trackId: 7,
                  confidence: 0.95,
                  active: true,
                  label: 'Person',
                  boundingBox: { x1: 0.1, y1: 0.1, x2: 0.5, y2: 0.6 },
                },
              ],
            });
        });
        const live = forLivePlayback(h.hook.result.current);
        const current = Number(
          live.matchedPresentation?.frame.sequenceNumber ?? live.frame?.sequenceNumber,
        );
        expect(current).toBeGreaterThanOrEqual(visible);
        visible = current;
      }
      const pair = forLivePlayback(h.hook.result.current).matchedPresentation;
      if (arrival === 55) {
        // 18 x 67 ms is beyond the 1.2 s exact live pairing budget.
        expect(pair?.frame.sequenceNumber).not.toBe('37');
        expect(pair?.overlayMetadata.sequenceNumber).not.toBe('37');
      } else {
        expect(pair?.frame.sequenceNumber).toBe('37');
        expect(pair?.overlayMetadata.sequenceNumber).toBe('37');
      }
      h.hook.unmount();
    },
  );
  it.each([
    [18, true],
    [21, true],
    [18, false],
    [21, false],
  ] as const)(
    'keeps the first person after empty analyses and a missed detector beat without rewinding at frame %i (preview %s)',
    async (firstPerson, previews) => {
      const h = createHarness('cam-1', 'tok-1', 2, true);
      const start = h.getNowMs() - 300;
      const trackedAt = new Map([
        [6, 3],
        [12, 9],
        [firstPerson, 15],
        [26, 21],
        [37, 33],
      ]);
      let last = 0;
      const painted = new Set<number>();
      for (let i = 1; i <= 52; i++) {
        await act(async () => {
          if (i > 1) h.advanceClock(100);
          h.callbacks.onFrame?.(makeMediaFrame(String(i), start + (i - 1) * 100));
          await Promise.resolve();
          if (previews && i % 2 === 1 && i >= 3)
            h.callbacks.onOverlayV2?.(preliminary(String(i - 1), start + (i - 2) * 100));
          const seq = trackedAt.get(i);
          if (seq)
            h.callbacks.onOverlayV2?.({
              ...makeOverlay(String(seq), start + (seq - 1) * 100),
              overlayVersion: 2,
              overlayStage: 'TRACKED_ANALYSIS',
              detections:
                i < 18
                  ? []
                  : [
                      {
                        trackId: 7,
                        confidence: 0.95,
                        active: true,
                        label: 'Person',
                        boundingBox: { x1: 0.1, y1: 0.2, x2: 0.7, y2: 0.9 },
                      },
                    ],
            });
        });
        const live = forLivePlayback(h.hook.result.current);
        const pair = live.matchedPresentation;
        const next = Number((pair?.frame ?? live.frame)?.sequenceNumber);
        expect(next).toBeGreaterThanOrEqual(last);
        last = next;
        if (pair?.overlayMetadata.detections.length) {
          expect(pair.frame.sequenceNumber).toBe(pair.overlayMetadata.sequenceNumber);
          expect(pair.frame.capturedAt).toBe(pair.overlayMetadata.capturedAt);
          painted.add(next);
        }
      }
      expect([...painted]).toEqual([15, 21, 33]);
      expect(last).toBeGreaterThanOrEqual(50);
    },
  );
  it('buffers previews that first arrive after an exact tracked person', async () => {
    const h = createHarness('cam-1', 'tok-1', 2, true);
    const start = h.getNowMs() - 300;
    const painted = new Set<number>();
    for (let i = 1; i <= 26; i++) {
      await act(async () => {
        if (i > 1) h.advanceClock(100);
        h.callbacks.onFrame?.(makeMediaFrame(String(i), start + (i - 1) * 100));
        await Promise.resolve();
        if (i >= 3 && i % 2 === 1)
          h.callbacks.onOverlayV2?.(preliminary(String(i - 1), start + (i - 2) * 100));
        if (i === 1 || i === 11) {
          const seq = i === 1 ? 1 : 7;
          h.callbacks.onOverlayV2?.({
            ...makeOverlay(String(seq), start + (seq - 1) * 100),
            overlayVersion: 2,
            overlayStage: 'TRACKED_ANALYSIS',
            detections: [
              {
                trackId: 7,
                confidence: 0.95,
                active: true,
                label: 'Person',
                boundingBox: { x1: 0.1, y1: 0.2, x2: 0.7, y2: 0.9 },
              },
            ],
          });
        }
      });
      const live = forLivePlayback(h.hook.result.current);
      const pair = live.matchedPresentation;
      if (pair?.overlayMetadata.detections.length) painted.add(Number(pair.frame.sequenceNumber));
      if (i === 26) expect(Number(live.frame?.sequenceNumber)).toBe(26);
    }
    expect([...painted]).toEqual([1, 7]);
  });
  it.each([true, false])(
    'skips a missing JPEG and recovers the next person after the previous pair expires (previews %s)',
    async (previews) => {
      const h = createHarness('cam-1', 'tok-1', 2, true);
      const start = h.getNowMs() - 700;
      const painted = new Set<number>();
      let previous = 0;
      for (let i = 1; i <= 22; i++) {
        await act(async () => {
          if (i > 1) h.advanceClock(100);
          if (i !== 7) h.callbacks.onFrame?.(makeMediaFrame(String(i), start + (i - 1) * 100));
          await Promise.resolve();
          if (previews && (i === 2 || i === 6 || i === 11 || i === 14))
            h.callbacks.onOverlayV2?.(preliminary(String(i - 1), start + (i - 2) * 100));
          const seq = i === 3 ? 2 : i === 9 ? 7 : i === 16 ? 12 : 0;
          if (seq)
            h.callbacks.onOverlayV2?.({
              ...makeOverlay(String(seq), start + (seq - 1) * 100),
              overlayVersion: 2,
              overlayStage: 'TRACKED_ANALYSIS',
              detections: [
                {
                  trackId: 7,
                  confidence: 0.95,
                  active: true,
                  label: 'Person',
                  boundingBox: { x1: 0.1, y1: 0.2, x2: 0.7, y2: 0.9 },
                },
              ],
            });
        });
        const live = forLivePlayback(h.hook.result.current);
        const pair = live.matchedPresentation;
        const selected = Number((pair?.frame ?? live.frame)?.sequenceNumber);
        expect(selected).toBeGreaterThanOrEqual(previous);
        previous = selected;
        if (pair?.overlayMetadata.detections.length) {
          expect(pair.frame.sequenceNumber).toBe(pair.overlayMetadata.sequenceNumber);
          painted.add(selected);
        }
      }
      expect([...painted]).toEqual([2, 12]);
    },
  );
  it('keeps fresh raw during a delayed empty tracker burst at startup', async () => {
    const h = createHarness('cam-1', 'tok-1', 2, true);
    const start = BASE_MS - 1535;
    const frames = new Map<number, number>();
    let time = 0;
    const events: [number, number, number | 'track' | 'pre'][] = [
      [0, 1, 0],
      [5, 1, 'track'],
      [317, 7, 400],
      [319, 7, 'pre'],
      [528, 10, 597],
      [655, 11, 684],
      [767, 12, 718],
      [880, 13, 807],
      [881, 11, 'pre'],
      [952, 14, 877],
      [1017, 15, 923],
      [1019, 10, 'track'],
      [1075, 16, 1001],
      [1124, 17, 1081],
      [1169, 18, 1125],
      [1216, 19, 1207],
      [1218, 18, 'pre'],
      [1267, 20, 1281],
      [1329, 21, 1317],
      [1330, 19, 'pre'],
      [1396, 22, 1407],
    ];
    for (const [at, seq, event] of events) {
      await act(async () => {
        h.advanceClock(at - time);
        time = at;
      });
      if (at) expect(forLivePlayback(h.hook.result.current).frame, String(at)).not.toBeNull();
      await act(async () => {
        if (typeof event === 'number') {
          frames.set(seq, start + event);
          h.callbacks.onFrame?.(makeMediaFrame(String(seq), start + event));
        } else if (event === 'pre')
          h.callbacks.onOverlayV2?.(preliminary(String(seq), frames.get(seq)!));
        else
          h.callbacks.onOverlayV2?.({
            ...makeOverlay(String(seq), frames.get(seq)!),
            overlayVersion: 2,
            overlayStage: 'TRACKED_ANALYSIS',
            detections: [],
          });
      });
    }
    h.hook.unmount();
  });
  async function assertStartupPairs(
    transit: number,
    events: [number, number, number | 'person' | 'empty' | 'preview'][],
    expected: number[],
    finalSequence = 34,
  ) {
    const h = createHarness('cam-1', 'tok-1', 2, true);
    const start = BASE_MS - transit;
    const frames = new Map<number, number>();
    let time = 0;
    let visible = 0;
    const painted = new Set<number>();
    for (const [at, seq, event] of events) {
      await act(async () => {
        h.advanceClock(at - time);
        time = at;
        if (typeof event === 'number') {
          frames.set(seq, start + event);
          h.callbacks.onFrame?.(makeMediaFrame(String(seq), start + event));
        } else if (event === 'preview') {
          h.callbacks.onOverlayV2?.(preliminary(String(seq), frames.get(seq)!));
        } else {
          h.callbacks.onOverlayV2?.({
            ...makeOverlay(String(seq), frames.get(seq)!),
            overlayVersion: 2,
            overlayStage: 'TRACKED_ANALYSIS',
            detections:
              event === 'person'
                ? [
                    {
                      trackId: 7,
                      confidence: 0.95,
                      active: true,
                      label: 'Person',
                      boundingBox: { x1: 0.1, y1: 0.1, x2: 0.5, y2: 0.6 },
                    },
                  ]
                : [],
          });
        }
      });
      const live = forLivePlayback(h.hook.result.current);
      const pair = live.matchedPresentation;
      const next = Number((pair?.frame ?? live.frame)?.sequenceNumber);
      expect(next).toBeGreaterThanOrEqual(visible);
      visible = next;
      if (pair?.overlayMetadata.detections.length) {
        expect(pair.frame.sequenceNumber).toBe(pair.overlayMetadata.sequenceNumber);
        expect(pair.frame.capturedAt).toBe(pair.overlayMetadata.capturedAt);
        painted.add(next);
      }
    }
    expect(visible).toBe(finalSequence);
    expect([...painted]).toEqual(expected);
    h.hook.unmount();
  }
  it.each([
    [false, 970, 610],
    [false, 930, 900],
    [true, 730, 300],
  ] as const)(
    'waits for the next person after empty=%s, interval=%i, capture gap=%i',
    async (empty, interval, gap) => {
      const events: [number, number, number | 'person' | 'empty' | 'preview'][] = [];
      for (let at = 0; at <= 1800 + interval + 180; at += 60) events.push([at, 1 + at / 60, at]);
      for (let at = 0; at <= 1800; at += 600)
        events.push([at === 0 ? 5 : at + 180, 1 + at / 60, empty ? 'empty' : 'person']);
      events.push([240, 4, 'preview']);
      if (empty) events.push([2200, 35, 'preview']);
      const next = 31 + Math.round(gap / 60);
      events.push([1980 + interval, next, 'person']);
      await assertStartupPairs(
        400,
        events.sort((a, b) => a[0] - b[0]),
        empty ? [next] : [1, 11, 21, 31, next],
        next,
      );
    },
  );
  it.each([1100, 1350])(
    'keeps the first person after an empty live analysis across burst delivery (%i ms transit)',
    async (transit) => {
      // Relative capture and delivery times only. The two late results arrive
      // 168 and 107 ms after their JPEGs, with a preview between detector cycles.
      const events: [number, number, number | 'empty' | 'person' | 'preview'][] = [
        [0, 1, 0],
        [4, 1, 'empty'],
        [272, 6, 322],
        [443, 8, 442],
        [600, 9, 526],
        [694, 10, 610],
        [773, 11, 666],
        [855, 12, 726],
        [862, 10, 'person'],
        [946, 13, 810],
        [1005, 14, 861],
        [1055, 15, 928],
        [1103, 16, 1010],
        [1140, 17, 1042],
        [1180, 18, 1120],
        [1217, 19, 1206],
        [1250, 20, 1241],
        [1287, 21, 1321],
        [1288, 19, 'preview'],
        [1314, 22, 1401],
        [1355, 23, 1444],
        [1401, 24, 1524],
        [1406, 18, 'person'],
        [1448, 25, 1604],
        [1492, 26, 1642],
        [1521, 27, 1722],
        [1524, 25, 'preview'],
        [1541, 28, 1803],
        [1566, 29, 1845],
        [1580, 30, 1923],
        [1595, 31, 2002],
        [1614, 32, 2047],
        [1627, 33, 2121],
        [1628, 27, 'person'],
        [3000, 34, 3000],
      ];
      await assertStartupPairs(transit, events, [10, 18, 27]);
    },
  );

  it('keeps the first late track when the opening JPEG has no preview', async () => {
    // Relative Zone delivery trace. No analysis is available until the fourth JPEG.
    await assertStartupPairs(
      958,
      [
        [0, 1, 0],
        [358, 2, 53],
        [571, 3, 114],
        [706, 4, 212],
        [716, 2, 'person'],
        [3100, 5, 3100],
      ],
      [2],
      5,
    );
  });
  it('keeps the opening PPE track through the next decode when JPEG delivery slows', async () => {
    await assertStartupPairs(
      974,
      [
        [0, 1, 0],
        [348, 2, 91],
        [549, 3, 115],
        [690, 4, 174],
        [808, 5, 233],
        [810, 2, 'person'],
        [3100, 6, 3100],
      ],
      [2],
      6,
    );
  });
  it('shows the opening image immediately and never renews the startup hold on raw traffic', async () => {
    await assertStartupPairs(958, [[0, 1, 0]], [], 1);
    await assertStartupPairs(
      958,
      [
        [0, 1, 0],
        [358, 2, 53],
        [571, 3, 114],
        [1108, 4, 450],
      ],
      [],
      4,
    );
    // Same delivery burst on a low-transit feed should not hold the newest image.
    await assertStartupPairs(
      100,
      [
        [0, 1, 0],
        [358, 2, 53],
        [571, 3, 114],
      ],
      [],
      3,
    );
  });
  it('does not restart the startup hold after expiry leaves one fresh JPEG', async () => {
    await assertStartupPairs(
      958,
      [
        [0, 1, 0],
        [358, 2, 53],
        [571, 3, 114],
        [1120, 4, 1000],
        [1170, 5, 1050],
      ],
      [],
      5,
    );
  });
  it('retains the opening PPE image through a sub-250ms transit increase', async () => {
    await assertStartupPairs(
      913,
      [
        [0, 1, 0],
        [326, 2, 79],
        [555, 3, 123],
        [672, 4, 199],
        [673, 1, 'person'],
        [3100, 5, 3100],
      ],
      [1],
      5,
    );
  });
  it('never repeats the opening delay after the entire raw buffer expires', async () => {
    await assertStartupPairs(
      958,
      [
        [0, 1, 0],
        [358, 2, 53],
        [571, 3, 114],
        [1800, 4, 1800],
        [2158, 5, 1853],
        [2371, 6, 1914],
      ],
      [],
      6,
    );
  });
  it.each([0, 4, 8, 12])('retains the next exact pair when a buffered raw JPEG expires between decodes (+%i ms)', async (delay) => {
    await assertStartupPairs(971 + delay, [
      [0, 1, 0], [360, 2, 61], [559, 3, 121], [561, 1, 'person'],
      [713, 4, 183], [716, 4, 'preview'], [831, 5, 303], [921, 6, 369],
      [998, 7, 428], [999, 5, 'person'], [1074, 8, 504], [1134, 9, 600],
      [1179, 10, 611], [1259, 11, 663], [1339, 12, 723], [1408, 13, 783],
      [1431, 14, 905], [1458, 15, 965], [1487, 16, 1023],
      [1489, 14, 'person'], [5500, 34, 5500],
    ], [1, 5, 14]);
  });
  it('resumes newer raw video if the preview never upgrades after a pause', async () => {
    await assertStartupPairs(399, [
      [0, 1, 0], [1, 1, 'person'], [340, 2, 345], [475, 3, 444],
      [481, 2, 'preview'], [825, 4, 749], [1728, 5, 813],
      [1950, 6, 1600], [2250, 7, 2100], [3000, 8, 3000],
    ], [1], 8);
  });
  it('does not overtake pending tracked pixels after a midstream delivery pause', async () => {
    await assertStartupPairs(399, [
      [700, 2, 700], [701, 2, 'person'], [822, 3, 780], [825, 4, 787], [831, 5, 841], [906, 6, 903],
      [1042, 7, 1046], [1116, 8, 1104], [1179, 9, 1144],
      [1181, 7, 'preview'], [1248, 10, 1227], [1318, 11, 1263], [1319, 9, 'preview'],
      [1387, 12, 1324], [1455, 11, 'preview'], [1457, 13, 1448], [1525, 14, 1449],
      [2428, 15, 1513], [2434, 7, 'person'], [2438, 16, 1655], [2440, 17, 1726],
      [2441, 18, 1752], [2442, 16, 'preview'], [2445, 19, 1805], [2449, 20, 1867],
      [2452, 18, 'preview'], [2453, 21, 1937], [2458, 22, 1995], [2460, 16, 'person'],
      [6200, 34, 6200],
    ], [2, 7, 16]);
  });
  it('preserves the first two Safety zones tracked frames through congested startup', async () => {
    await assertStartupPairs(
      921,
      [
        [0, 1, 0],
        [316, 2, 86],
        [543, 3, 123],
        [676, 4, 228],
        [789, 5, 295],
        [900, 6, 329],
        [980, 7, 404],
        [1048, 8, 481],
        [1052, 4, 'person'],
        [1109, 9, 519],
        [1162, 10, 610],
        [1208, 11, 681],
        [1253, 12, 727],
        [1256, 10, 'preview'],
        [1303, 13, 803],
        [1374, 14, 890],
        [1448, 15, 928],
        [1491, 16, 1005],
        [1510, 17, 1083],
        [1512, 13, 'person'],
        [5500, 100, 5500],
      ],
      [4, 13],
      100,
    );
  });

  it('preserves the first two Safety ppe tracked frames through congested startup', async () => {
    await assertStartupPairs(
      923,
      [
        [0, 1, 0],
        [323, 2, 82],
        [541, 3, 148],
        [664, 4, 199],
        [676, 1, 'preview'],
        [799, 5, 270],
        [898, 6, 365],
        [974, 7, 393],
        [1040, 8, 471],
        [1105, 9, 544],
        [1152, 10, 596],
        [1155, 8, 'preview'],
        [1214, 11, 668],
        [1245, 12, 750],
        [1249, 10, 'preview'],
        [1294, 13, 792],
        [1373, 14, 872],
        [1377, 8, 'person'],
        [1421, 15, 951],
        [1469, 16, 996],
        [1495, 17, 1071],
        [1497, 15, 'preview'],
        [1526, 18, 1146],
        [1553, 19, 1192],
        [1569, 20, 1266],
        [1588, 21, 1365],
        [1610, 22, 1389],
        [1612, 17, 'person'],
        [5500, 100, 5500],
      ],
      [8, 17],
      100,
    );
  });

  it('preserves the next fresh PPE pair after a stale track and a short JPEG gap', async () => {
    await assertStartupPairs(
      1767,
      [
        [0, 1, 0],
        [8, 1, 'person'],
        [314, 10, 594],
        [328, 10, 'preview'],
        [539, 12, 723],
        [665, 13, 798],
        [777, 14, 876],
        [778, 12, 'preview'],
        [898, 15, 922],
        [973, 16, 996],
        [974, 10, 'person'],
        [1034, 17, 1080],
        [1096, 18, 1123],
        [1146, 19, 1216],
        [1194, 20, 1287],
        [1237, 21, 1321],
        [1296, 22, 1406],
        [1359, 23, 1475],
        [1424, 24, 1518],
        [1466, 25, 1609],
        [1495, 26, 1680],
        [1518, 27, 1714],
        [1520, 23, 'person'],
        [5500, 100, 5500],
      ],
      [1, 23],
      100,
    );
  });

  it('returns to raw playback after analysis stops, even when transit stays high', async () => {
    await assertStartupPairs(
      200,
      [
        [0, 1, 0],
        [1, 1, 'person'],
        [1350, 2, 700],
        [1550, 3, 900],
      ],
      [1],
      3,
    );
  });

  it.each([
    300, 350, 400, 450, 500, 550, 600, 650, 700, 750, 800, 850, 900, 950, 1000, 1050, 1100, 1150,
    1200,
  ])(
    'keeps a fresh second tracked JPEG after a slow preview jump (%i ms transit)',
    async (transit) => {
      await assertStartupPairs(
        transit,
        [
          [0, 1, 0],
          [6, 1, 'person'],
          [369, 7, 360],
          [372, 7, 'preview'],
          [558, 9, 487],
          [700, 10, 607],
          [820, 11, 659],
          [906, 12, 717],
          [982, 13, 780],
          [1054, 14, 842],
          [1110, 15, 906],
          [1164, 16, 962],
          [1170, 13, 'preview'],
          [1232, 17, 1025],
          [1313, 18, 1083],
          [1322, 10, 'person'],
          [1373, 19, 1197],
          [1412, 20, 1260],
          [1437, 21, 1347],
          [1465, 22, 1385],
          [1491, 23, 1438],
          [1518, 24, 1495],
          [3000, 34, 3000],
        ],
        [1, 10],
      );
    },
  );

  it.each([1200, 1350, 1450, 1500, 1550, 1600, 1650, 1700])(
    'keeps the second person packet during stream startup (%i ms transit)',
    async (transit) => {
      // Relative arrivals only. The second tracked result trails its JPEG by 279 ms.
      const events: [number, number, number | 'person' | 'preview'][] = [
        [0, 1, 0],
        [17, 1, 'person'],
        [326, 9, 530],
        [534, 11, 646],
        [656, 12, 717],
        [659, 9, 'preview'],
        [767, 13, 803],
        [884, 15, 923],
        [959, 16, 997],
        [1031, 17, 1035],
        [1034, 12, 'preview'],
        [1077, 18, 1122],
        [1129, 19, 1200],
        [1175, 20, 1234],
        [1228, 21, 1328],
        [1276, 22, 1399],
        [1344, 23, 1435],
        [1406, 24, 1524],
        [1408, 19, 'person'],
        [1459, 25, 1594],
        [1479, 26, 1637],
        [1504, 27, 1715],
        [1527, 28, 1796],
        [1530, 25, 'preview'],
        [1549, 29, 1844],
        [1579, 30, 1926],
        [1582, 28, 'preview'],
        [1598, 31, 1998],
        [3000, 34, 3000],
      ];
      await assertStartupPairs(transit, events, [1, 19]);
    },
  );

  it('advances live video between empty analyses when delivery slows down', async () => {
    const h = createHarness('cam-1', 'tok-1', 2, true);
    const start = BASE_MS - 500;
    let previous = 0;
    const shown = new Set<number>();
    for (const [seq, capture, arrival] of [
      [1, 0, 0],
      [2, 71, 70],
      [3, 111, 109],
      [4, 191, 298],
      [5, 270, 462],
      [6, 312, 706],
      [9, 520, 740],
      [10, 602, 878],
      [11, 671, 1088],
    ] as const) {
      await act(async () => {
        h.advanceClock(arrival - previous);
        previous = arrival;
        h.callbacks.onFrame?.(makeMediaFrame(String(seq), start + capture));
        await Promise.resolve();
        if (seq === 3) {
          h.callbacks.onOverlayV2?.(preliminary('2', start + 71));
          h.callbacks.onOverlayV2?.({
            ...makeOverlay('1', start),
            overlayVersion: 2,
            overlayStage: 'TRACKED_ANALYSIS',
          });
        }
        if (seq === 9 || seq === 10)
          h.callbacks.onOverlayV2?.(preliminary(String(seq), start + capture));
      });
      const live = forLivePlayback(h.hook.result.current);
      if (seq >= 3)
        shown.add(Number((live.matchedPresentation?.frame ?? live.frame)?.sequenceNumber));
    }
    expect(shown.size).toBeGreaterThanOrEqual(3);
    expect([...shown].at(-1)).toBeGreaterThanOrEqual(5);
    h.hook.unmount();
  });

  it('reserves the next exact person after a cached opening pair arrives before decode', async () => {
    const h = createHarness('cam-1', 'tok-1', 2, true);
    const start = BASE_MS - 1290;
    const track = (seq: number, ms: number) =>
      h.callbacks.onOverlayV2?.({
        ...makeOverlay(String(seq), start + ms),
        overlayVersion: 2,
        overlayStage: 'TRACKED_ANALYSIS',
        detections: [
          {
            trackId: 7,
            confidence: 0.95,
            active: true,
            label: 'Person',
            boundingBox: { x1: 0.1, y1: 0.1, x2: 0.5, y2: 0.6 },
          },
        ],
      });
    await act(async () => {
      h.callbacks.onFrame?.(makeMediaFrame('1', start));
      track(1, 0);
    });
    let last = 0;
    for (const [seq, capture, at] of [
      [6, 309, 285],
      [7, 396, 463],
      [8, 472, 617],
      [9, 509, 711],
      [10, 587, 805],
      [11, 677, 895],
      [12, 710, 968],
      [13, 786, 1017],
      [14, 850, 1080],
      [15, 918, 1130],
      [16, 987, 1169],
      [17, 1070, 1207],
    ] as const) {
      await act(async () => {
        h.advanceClock(at - last);
        last = at;
        h.callbacks.onFrame?.(makeMediaFrame(String(seq), start + capture));
        if (seq === 12) h.callbacks.onOverlayV2?.(preliminary('10', start + 587));
      });
    }
    await act(async () => {
      h.advanceClock(34);
      track(10, 587);
    });
    expect(forLivePlayback(h.hook.result.current).matchedPresentation?.frame.sequenceNumber).toBe(
      '10',
    );
    h.hook.unmount();
  });

  it('reschedules raw stall expiry when an exact tracked match promotes a delayed frame', async () => {
    const h = createHarness('cam-1', 'tok-1', 2, true);
    const tracked = (
      seq: string,
      capturedMs: number,
      hasPerson: boolean,
    ): CameraOverlayV2Frame => ({
      ...makeOverlay(seq, capturedMs),
      overlayVersion: 2,
      overlayStage: 'TRACKED_ANALYSIS',
      detections: hasPerson
        ? [
            {
              trackId: 7,
              confidence: 0.95,
              active: true,
              label: 'Person',
              boundingBox: { x1: 0.1, y1: 0.1, x2: 0.5, y2: 0.6 },
            },
          ]
        : [],
    });

    // t = 0: empty opening pair arms delayed playout buffering (transit > 750ms).
    await act(async () => h.callbacks.onFrame?.(makeMediaFrame('1', BASE_MS - 1000)));
    await act(async () => h.callbacks.onOverlayV2?.(tracked('1', BASE_MS - 1000, false)));

    // t = 200..300: seq 3 decodes while delayed playout holds visible pixels at seq 2
    // (capturedAt = BASE_MS - 600 -> old stall deadline at BASE_MS + 1400).
    await act(async () => {
      h.advanceClock(200);
      h.callbacks.onFrame?.(makeMediaFrame('2', BASE_MS - 600));
    });
    await act(async () => {
      h.advanceClock(100);
      h.callbacks.onFrame?.(makeMediaFrame('3', BASE_MS - 200));
    });
    expect(h.hook.result.current.frame?.sequenceNumber).toBe('2');

    // t = 400: exact tracked analysis promotes visible frame/image from delayed seq 2 to seq 3
    // (capturedAt = BASE_MS - 200 -> true 2s capture deadline at BASE_MS + 1800).
    await act(async () => {
      h.advanceClock(100);
      h.callbacks.onOverlayV2?.(tracked('3', BASE_MS - 200, true));
    });
    const promoted = forLivePlayback(h.hook.result.current);
    expect(promoted.status).toBe('LIVE');
    expect(promoted.frame?.sequenceNumber).toBe('3');
    expect(promoted.matchedPresentation?.frame.sequenceNumber).toBe('3');

    // t = 1401: past superseded seq 2's 2s TTL (BASE_MS + 1400), but seq 3 still has 399ms left.
    act(() => h.advanceClock(1001));
    const afterSupersededExpiry = forLivePlayback(h.hook.result.current);
    expect(afterSupersededExpiry.status).toBe('LIVE');
    expect(afterSupersededExpiry.image).not.toBeNull();
    expect(afterSupersededExpiry.frame?.sequenceNumber).toBe('3');
    expect(afterSupersededExpiry.matchedPresentation?.frame.sequenceNumber).toBe('3');

    // t = 1800: expires cleanly at seq 3's own 2s capture deadline (never extends lifetime).
    act(() => h.advanceClock(399));
    expect(h.hook.result.current.status).toBe('STALLED');
    expect(h.hook.result.current.image).toBeNull();
    expect(h.hook.result.current.frame).toBeNull();
    expect(h.hook.result.current.matchedPresentation).toBeNull();
    h.hook.unmount();
  });

  it('keeps delayed playout buffering active after matched TTL expiry on low-transit streams', async () => {
    const h = createHarness('cam-1', 'tok-1', 2, true);
    const trackedPerson = (seq: string, capturedMs: number): CameraOverlayV2Frame => ({
      ...makeOverlay(seq, capturedMs),
      overlayVersion: 2,
      overlayStage: 'TRACKED_ANALYSIS',
      detections: [
        {
          trackId: 7,
          confidence: 0.95,
          active: true,
          label: 'Person',
          boundingBox: { x1: 0.1, y1: 0.1, x2: 0.5, y2: 0.6 },
        },
      ],
    });

    // t = 0: opening tracked person at 700ms transit (<= 750ms -> transitBufferUntil stays 0).
    await act(async () => h.callbacks.onFrame?.(makeMediaFrame('1', BASE_MS - 700)));
    await act(async () => h.callbacks.onOverlayV2?.(trackedPerson('1', BASE_MS - 700)));

    // t = 100..700: seq 2..8 arrive within seq 1's 750ms budget so recoverySequenceFloor stays null.
    for (let seq = 2; seq <= 8; seq += 1) {
      await act(async () => {
        h.advanceClock(100);
        h.callbacks.onFrame?.(makeMediaFrame(String(seq), BASE_MS - 700 + (seq - 1) * 100));
      });
    }

    // t = 700: late tracked person for seq 2 (1300ms old, rawLead = 600ms -> livePairBudgetMs = 1200,
    // bufferRawUntil = BASE_MS + 2150, matchedTtl fires at BASE_MS + 1400; transitBufferUntil still 0).
    await act(async () => h.callbacks.onOverlayV2?.(trackedPerson('2', BASE_MS - 600)));
    expect(forLivePlayback(h.hook.result.current).matchedPresentation?.frame.sequenceNumber).toBe(
      '2',
    );

    // t = 1400: seq 2 reaches its 2s capture TTL and expires matchedPresentation to null.
    act(() => h.advanceClock(700));
    expect(h.hook.result.current.matchedPresentation).toBeNull();
    expect(h.hook.result.current.frame?.sequenceNumber).toBe('8');

    // t = 1500: seq 9 arrives within expired seq 2's 1200ms lag budget (lag = 1100ms).
    // Expired lastMatched must not suppress resumeRaw/delayed playout buffering (hold seq 8).
    await act(async () => {
      h.advanceClock(100);
      h.callbacks.onFrame?.(makeMediaFrame('9', BASE_MS + 500));
    });
    expect(h.hook.result.current.frame?.sequenceNumber).toBe('8');

    // t = 1550: delayed tracked person for seq 8 arrives and must pair without being dropped.
    await act(async () => {
      h.advanceClock(50);
      h.callbacks.onOverlayV2?.(trackedPerson('8', BASE_MS));
    });
    const recovered = forLivePlayback(h.hook.result.current);
    expect(recovered.matchedPresentation?.frame.sequenceNumber).toBe('8');
    expect(recovered.matchedPresentation?.overlayMetadata.sequenceNumber).toBe('8');
    expect(recovered.matchedPresentation?.overlayMetadata.detections).toHaveLength(1);
    h.hook.unmount();
  });

  it('rejoins exact video after expiry when analysis stays 500ms behind raw', async () => {
    const h = createHarness();
    const first = h.getNowMs();
    await act(async () => {
      h.callbacks.onFrame?.(makeMediaFrame('1', first));
      await Promise.resolve();
      h.callbacks.onOverlay?.(makeOverlay('1', first));
    });
    const seen: string[] = [];
    let lastVisible = 0;
    for (let i = 2; i <= 38; i++) {
      await act(async () => {
        h.advanceClock(100);
        h.callbacks.onFrame?.(makeMediaFrame(String(i), h.getNowMs()));
        await Promise.resolve();
        if (i >= 26) h.callbacks.onOverlay?.(makeOverlay(String(i - 5), h.getNowMs() - 500));
      });
      const { matchedPresentation: pair, frame } = h.hook.result.current;
      const visible = pair?.frame ?? frame;
      if (i >= 26 && pair) seen.push(pair.frame.sequenceNumber);
      if (visible) expect(Number(visible.sequenceNumber)).toBeGreaterThanOrEqual(lastVisible);
      lastVisible = Number(visible?.sequenceNumber ?? lastVisible);
    }
    expect(seen.length).toBeGreaterThan(1);
    expect(seen.at(-1)).toBe('33');
  });

  it('resumes raw video after a bounded wait when delayed analysis stops', async () => {
    const h = createHarness();
    const first = h.getNowMs();
    await act(async () => {
      h.callbacks.onFrame?.(makeMediaFrame('1', first));
      await Promise.resolve();
      h.callbacks.onOverlay?.(makeOverlay('1', first));
    });
    let held: string | undefined;
    for (let i = 2; i <= 35; i++) {
      await act(async () => {
        h.advanceClock(100);
        h.callbacks.onFrame?.(makeMediaFrame(String(i), h.getNowMs()));
        await Promise.resolve();
        if (i === 26) h.callbacks.onOverlay?.(makeOverlay('21', h.getNowMs() - 500));
      });
      if (i === 26) held = h.hook.result.current.frame?.sequenceNumber;
      if (i === 28) expect(h.hook.result.current.frame?.sequenceNumber).toBe(held);
    }
    expect(h.hook.result.current.matchedPresentation).toBeNull();
    expect(h.hook.result.current.frame?.sequenceNumber).toBe('35');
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

  it('keeps only the live-session latch across a brief stall without retaining pixels or identity', async () => {
    const h = createHarness();
    await act(async () => {
      h.callbacks.onFrame?.(makeMediaFrame('1', h.getNowMs()));
      await Promise.resolve();
      h.callbacks.onOverlay?.(makeOverlay('1', h.getNowMs()));
    });
    expect(h.hook.result.current.hasMatchedPresentation).toBe(true);
    await act(async () => {
      h.advanceClock(2001);
    });
    expect(h.hook.result.current.status).toBe('STALLED');
    expect(h.hook.result.current.image).toBeNull();
    expect(h.hook.result.current.frame).toBeNull();
    expect(h.hook.result.current.matchedPresentation).toBeNull();
    expect(h.hook.result.current.overlayMetadata).toBeNull();
    expect(h.hook.result.current.hasMatchedPresentation).toBe(true);

    await act(async () => {
      h.callbacks.onFrame?.(makeMediaFrame('2', h.getNowMs()));
    });
    expect(h.hook.result.current.frame?.sequenceNumber).toBe('2');
    expect(h.hook.result.current.matchedPresentation).toBeNull();
    expect(h.hook.result.current.hasMatchedPresentation).toBe(true);
    await act(async () => {
      h.callbacks.onFrame?.(makeMediaFrame('1', h.getNowMs(), { sessionId: SESSION_2 }));
    });
    expect(h.hook.result.current.hasMatchedPresentation).toBe(false);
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

  async function establishPerson() {
    const h = createHarness('cam-1', 'tok-1', 2, true);
    const person = (seq: string, ms: number) =>
      h.callbacks.onOverlayV2?.({
        ...makeOverlay(seq, ms),
        overlayVersion: 2,
        overlayStage: 'TRACKED_ANALYSIS',
        detections: [
          {
            trackId: 7,
            confidence: 0.95,
            active: true,
            label: 'Person',
            boundingBox: { x1: 0.1, y1: 0.1, x2: 0.6, y2: 0.8 },
          },
        ],
      });
    await act(async () => {
      h.callbacks.onFrame?.(makeMediaFrame('1', BASE_MS));
    });
    act(() => person('1', BASE_MS));
    return { h, person };
  }
  it.each([false, true])(
    'bounds the seven-frame JPEG burst while pairing the second frame (oversized: %s)',
    async (oversized) => {
      const { h, person } = await establishPerson();
      const imageDataUrl = 'data:image/jpeg;base64,defer-decode-person';
      act(() => {
        h.advanceClock(940);
        h.callbacks.onFrame?.(makeMediaFrame('2', BASE_MS + 103, { imageDataUrl }));
        for (let i = 3; i <= 8; i++)
          h.callbacks.onFrame?.(
            makeMediaFrame(
              String(i),
              BASE_MS + 163 + 69 * (i - 3),
              oversized && i === 3
                ? { imageDataUrl: 'data:image/jpeg;base64,' + 'a'.repeat(1024 * 1024) }
                : {},
            ),
          );
        h.advanceClock(18);
        person('3', BASE_MS + 163);
      });
      await act(async () => deferredDecodes.get(imageDataUrl)?.());
      if (oversized)
        expect(h.hook.result.current.trackedPresentation?.frame.sequenceNumber).not.toBe('3');
      else expect(h.hook.result.current.trackedPresentation?.frame.sequenceNumber).toBe('3');
      expect(decodedImagesByUrl.has('data:image/jpeg;base64,seq-4')).toBe(oversized);
      expect(decodedImagesByUrl.has('data:image/jpeg;base64,seq-8')).toBe(true);
      h.hook.unmount();
    },
  );
  it.each([12, 45])(
    'handles delayed person analysis after a seven-frame burst with %i ms of decode time',
    async (decodeMs) => {
      const { h, person } = await establishPerson();
      const imageDataUrl = 'data:image/jpeg;base64,defer-decode-person';
      act(() => {
        h.advanceClock(847);
        h.callbacks.onFrame?.(makeMediaFrame('2', BASE_MS + 120, { imageDataUrl }));
        for (let i = 3; i <= 8; i++)
          h.callbacks.onFrame?.(makeMediaFrame(String(i), BASE_MS + 240 + (i - 3) * 60));
        h.advanceClock(decodeMs);
      });
      await act(async () => deferredDecodes.get(imageDataUrl)?.());
      act(() => {
        h.advanceClock(57 - decodeMs);
        person('3', BASE_MS + 240);
      });
      expect(decodedImagesByUrl.has('data:image/jpeg;base64,seq-8')).toBe(true);
      expect(decodedImagesByUrl.has('data:image/jpeg;base64,seq-3')).toBe(decodeMs < 40);
      if (decodeMs < 40)
        expect(h.hook.result.current.trackedPresentation?.frame.sequenceNumber).toBe('3');
      h.hook.unmount();
    },
  );
  it('pairs a middle JPEG when person analysis arrives after a short decode burst', async () => {
    const { h, person } = await establishPerson();
    const imageDataUrl = 'data:image/jpeg;base64,defer-decode-person';
    act(() => {
      h.advanceClock(400);
      h.callbacks.onFrame?.(makeMediaFrame('2', BASE_MS + 67, { imageDataUrl }));
      for (let i = 3; i <= 6; i++)
        h.callbacks.onFrame?.(makeMediaFrame(String(i), BASE_MS + 67 * (i - 1)));
    });
    await act(async () => deferredDecodes.get(imageDataUrl)?.());
    act(() => {
      h.advanceClock(280);
      person('4', BASE_MS + 201);
    });
    expect(h.hook.result.current.trackedPresentation?.frame.sequenceNumber).toBe('4');
    h.hook.unmount();
  });
  const resolveVisibleLivePair = (transport: UseScopedCameraMediaResult) => {
    const raw = forLivePlayback(transport);
    const matchedPresentation = raw.matchedPresentation ?? null;
    const presentationOverlayMetadata = matchedPresentation?.overlayMetadata ?? raw.overlayMetadata;
    const liveOverlayFrame = presentationOverlayMetadata
      ? toScopedOverlayMetadataPreview(presentationOverlayMetadata)
      : null;
    const presentationImage = matchedPresentation?.image ?? raw.image;
    const presentationFrame = matchedPresentation?.frame ?? raw.frame;
    const alignment = resolveLiveOverlayAlignment({
      aiPaused: false,
      observationMode: 'ppe',
      expectedCameraExternalId: 'cam-ext-1',
      rawStatus: raw.status,
      rawImage: presentationImage,
      rawFrame: presentationFrame,
      preview: null,
      overlayMetadata: liveOverlayFrame,
      candidatePreviews: matchedPresentation && liveOverlayFrame ? [liveOverlayFrame] : [],
      previewSourceKind: liveOverlayFrame ? 'LIVE' : null,
      previewStatus: liveOverlayFrame
        ? 'LIVE'
        : raw.status === 'CONNECTING'
          ? 'CONNECTING'
          : 'UNAVAILABLE',
      previewErrorStatus: raw.errorStatus,
      previewIsLoading: raw.status === 'CONNECTING',
      maxMovingLagMs: 0,
      maxPreviewAheadMs: 0,
      allowApproximate: false,
      forbidMovingOverlay: !matchedPresentation,
    });
    const pixels = selectLivePixels(
      raw,
      'cam-ext-1',
      alignment,
      alignment.status === 'ALIGNED_EXACT',
    );
    return {
      raw,
      alignment,
      pixels,
      displayLiveImage: pixels?.image ?? null,
      displayLiveFrame: pixels?.frame ?? null,
    };
  };

  const replaySeq3813UntilVisible3807Expires = async () => {
    const h = createHarness('cam-1', 'tok-1', 2, true);
    const person = (seq: string, ms: number, sessionId = SESSION_1) =>
      h.callbacks.onOverlayV2?.({
        ...makeOverlay(seq, ms, { sessionId }),
        overlayVersion: 2,
        overlayStage: 'TRACKED_ANALYSIS',
        detections: [
          {
            trackId: 7,
            confidence: 0.95,
            active: true,
            label: 'Person',
            boundingBox: { x1: 0.1, y1: 0.1, x2: 0.6, y2: 0.8 },
          },
        ],
      });

    // Replay the measured inter-arrival gaps, yielding to each JPEG decoder.
    let elapsed = 0;
    for (const [seq, captured, arrival] of [
      [3804, 0, 1562],
      [3805, 50, 1599],
      [3806, 116, 1629],
      [3807, 169, 1662],
      [3808, 297, 1691],
      [3809, 352, 1712],
      [3810, 411, 1740],
      [3811, 470, 1757],
      [3812, 531, 1782],
      [3813, 585, 1834],
      [3814, 662, 1910],
    ] as const) {
      await act(async () => {
        h.advanceClock(arrival - elapsed);
        elapsed = arrival;
        h.callbacks.onFrame?.(makeMediaFrame(String(seq), BASE_MS + captured));
      });
      if (seq === 3807) {
        act(() => {
          h.advanceClock(4);
          elapsed += 4;
          person('3804', BASE_MS);
        });
      }
    }
    // Delayed playback keeps near-expiry 3807 visible while 3812..3814 are already decoded.
    expect(h.hook.result.current.frame?.sequenceNumber).toBe('3807');

    act(() => {
      h.advanceClock(259); // t = BASE_MS + 2169: 3807 expires in the raw gap
    });
    const stalled = resolveVisibleLivePair(h.hook.result.current);
    expect(h.hook.result.current.status).toBe('STALLED');
    expect(h.hook.result.current.frame).toBeNull();
    expect(stalled.displayLiveImage).toBeNull();
    expect(stalled.displayLiveFrame).toBeNull();

    return { h, person };
  };

  it('retains fresher decoded frames for exact person pairing and visible live playback via selectLivePixels when a delayed visible frame expires during a short raw gap (#2 seq=3813)', async () => {
    const { h, person } = await replaySeq3813UntilVisible3807Expires();
    const gapFrameUrl = 'data:image/jpeg;base64,defer-decode-3815-gap';

    act(() => {
      h.advanceClock(119); // t = BASE_MS + 2288
      h.callbacks.onFrame?.(makeMediaFrame('3815', BASE_MS + 709, { imageDataUrl: gapFrameUrl }));
      h.advanceClock(13); // t = BASE_MS + 2301 (3813 is 1716ms old, 284ms TTL left)
      person('3813', BASE_MS + 585);
    });

    try {
      expect(h.hook.result.current.trackedPresentation?.frame.sequenceNumber).toBe('3813');
      expect(forLivePlayback(h.hook.result.current).matchedPresentation?.frame.sequenceNumber).toBe(
        '3813',
      );
      // Real FocusedCameraMedia / FourSourceWall playback path must render seq=3813 while 3815 decodes.
      const recovered = resolveVisibleLivePair(h.hook.result.current);
      expect(h.hook.result.current.status).toBe('LIVE');
      expect(h.hook.result.current.frame?.sequenceNumber).toBe('3813');
      expect(recovered.alignment.status).toBe('ALIGNED_EXACT');
      expect(recovered.displayLiveFrame?.sequenceNumber).toBe('3813');
      expect(recovered.displayLiveImage).toBe(
        decodedImagesByUrl.get('data:image/jpeg;base64,seq-3813'),
      );

      // Fresh TTL boundary: 1ms before cap(3813) + 2000ms remains visibly LIVE.
      act(() => {
        h.advanceClock(283); // t = BASE_MS + 2584 (1ms TTL left)
      });
      const beforeExpiry = resolveVisibleLivePair(h.hook.result.current);
      expect(h.hook.result.current.status).toBe('LIVE');
      expect(beforeExpiry.alignment.status).toBe('ALIGNED_EXACT');
      expect(beforeExpiry.displayLiveFrame?.sequenceNumber).toBe('3813');

      // Exact capture TTL expiry boundary: must re-expire cleanly to STALLED without extending lifetime.
      act(() => {
        h.advanceClock(1); // t = BASE_MS + 2585 (exact cap(3813) + 2000ms)
      });
      const expired = resolveVisibleLivePair(h.hook.result.current);
      expect(h.hook.result.current.matchedPresentation).toBeNull();
      expect(h.hook.result.current.status).toBe('STALLED');
      expect(h.hook.result.current.frame).toBeNull();
      expect(h.hook.result.current.image).toBeNull();
      expect(expired.displayLiveImage).toBeNull();
      expect(expired.displayLiveFrame).toBeNull();
    } finally {
      await act(async () => deferredDecodes.get(gapFrameUrl)?.());
      h.hook.unmount();
    }
  });

  it('enforces exact fresh TTL boundaries after display expiry: refuses expired retained frames and expires a recovered fresher frame at its exact capture deadline', async () => {
    const { h, person } = await replaySeq3813UntilVisible3807Expires();
    try {
      // Advance to t = BASE_MS + 2585: seq=3813 (cap +585) is exactly 2000ms old (expired),
      // while seq=3814 (cap +662) is 1923ms old (77ms TTL left).
      act(() => {
        h.advanceClock(416);
        person('3813', BASE_MS + 585);
      });
      const rejectedExpired = resolveVisibleLivePair(h.hook.result.current);
      expect(h.hook.result.current.status).toBe('STALLED');
      expect(h.hook.result.current.matchedPresentation).toBeNull();
      expect(h.hook.result.current.frame).toBeNull();
      expect(rejectedExpired.displayLiveImage).toBeNull();
      expect(rejectedExpired.displayLiveFrame).toBeNull();

      // Still-fresh seq=3814 recovers visible playback, then expires at exact cap(3814) + 2000ms.
      act(() => {
        person('3814', BASE_MS + 662);
      });
      const live3814 = resolveVisibleLivePair(h.hook.result.current);
      expect(h.hook.result.current.status).toBe('LIVE');
      expect(live3814.alignment.status).toBe('ALIGNED_EXACT');
      expect(live3814.displayLiveFrame?.sequenceNumber).toBe('3814');

      act(() => {
        h.advanceClock(76); // t = BASE_MS + 2661 (1ms left)
      });
      expect(resolveVisibleLivePair(h.hook.result.current).displayLiveFrame?.sequenceNumber).toBe(
        '3814',
      );

      act(() => {
        h.advanceClock(1); // t = BASE_MS + 2662 (exact cap(3814) + 2000ms)
      });
      const expired3814 = resolveVisibleLivePair(h.hook.result.current);
      expect(h.hook.result.current.status).toBe('STALLED');
      expect(h.hook.result.current.matchedPresentation).toBeNull();
      expect(h.hook.result.current.frame).toBeNull();
      expect(expired3814.displayLiveImage).toBeNull();
      expect(expired3814.displayLiveFrame).toBeNull();
    } finally {
      h.hook.unmount();
    }
  });

  it('never revives retired-session retained frames during a replacement-session handoff after display expiry', async () => {
    const { h, person } = await replaySeq3813UntilVisible3807Expires();
    const session2Url = 'data:image/jpeg;base64,defer-decode-session2-handoff';
    try {
      // Replacement SESSION_2 starts arriving while STALLED; old SESSION_1 must be retired immediately.
      act(() => {
        h.advanceClock(100); // t = BASE_MS + 2269 (3813 still fresh by capture time, but retired by handoff)
        h.callbacks.onFrame?.(
          makeMediaFrame('1', BASE_MS + 2200, {
            sessionId: SESSION_2,
            imageDataUrl: session2Url,
          }),
        );
        // Late retired SESSION_1 metadata must NOT recover old retained 3813.
        person('3813', BASE_MS + 585, SESSION_1);
        // Pending SESSION_2 metadata before SESSION_2 JPEG finishes decoding must NOT pair with SESSION_1 pixels.
        person('1', BASE_MS + 2200, SESSION_2);
      });
      const duringHandoff = resolveVisibleLivePair(h.hook.result.current);
      expect(h.hook.result.current.status).toBe('STALLED');
      expect(h.hook.result.current.matchedPresentation).toBeNull();
      expect(duringHandoff.displayLiveImage).toBeNull();
      expect(duringHandoff.displayLiveFrame).toBeNull();

      // Once SESSION_2 JPEG finishes decoding, exact SESSION_2 pair becomes visibly LIVE.
      await act(async () => deferredDecodes.get(session2Url)?.());
      const liveSession2 = resolveVisibleLivePair(h.hook.result.current);
      expect(h.hook.result.current.status).toBe('LIVE');
      expect(liveSession2.alignment.status).toBe('ALIGNED_EXACT');
      expect(liveSession2.displayLiveFrame?.sessionId).toBe(SESSION_2);
      expect(liveSession2.displayLiveFrame?.sequenceNumber).toBe('1');
    } finally {
      await act(async () => deferredDecodes.get(session2Url)?.());
      h.hook.unmount();
    }
  });
  it('drops only stale burst head entries so newer fresh burst frames still decode and pair exact person analysis (#3 seq=3822)', async () => {
    const h = createHarness('cam-1', 'tok-1', 2, true);
    const person = (seq: string, ms: number) =>
      h.callbacks.onOverlayV2?.({
        ...makeOverlay(seq, ms),
        overlayVersion: 2,
        overlayStage: 'TRACKED_ANALYSIS',
        detections: [
          {
            trackId: 7,
            confidence: 0.95,
            active: true,
            label: 'Person',
            boundingBox: { x1: 0.1, y1: 0.1, x2: 0.6, y2: 0.8 },
          },
        ],
      });
    const burstUrl = 'data:image/jpeg;base64,defer-decode-3815-burst';
    const T_BURST = BASE_MS + 1600;

    await act(async () => {
      h.callbacks.onFrame?.(makeMediaFrame('3804', BASE_MS));
    });
    act(() => {
      h.advanceClock(1000); // personBufferUntil = BASE_MS + 3000, bufferRawUntil = BASE_MS + 2200
      person('3804', BASE_MS);
      h.advanceClock(600); // t = T_BURST
      h.callbacks.onFrame?.(makeMediaFrame('3815', T_BURST - 1579, { imageDataUrl: burstUrl }));
      h.advanceClock(6);
      h.callbacks.onFrame?.(makeMediaFrame('3816', T_BURST - 1517));
      h.advanceClock(5);
      h.callbacks.onFrame?.(makeMediaFrame('3817', T_BURST - 1352));
      h.advanceClock(6);
      h.callbacks.onFrame?.(makeMediaFrame('3818', T_BURST - 1334)); // burst[0] after budget=4 splice
      h.advanceClock(3);
      h.callbacks.onFrame?.(makeMediaFrame('3820', T_BURST - 1220));
      h.advanceClock(2);
      h.callbacks.onFrame?.(makeMediaFrame('3821', T_BURST - 1135));
      h.advanceClock(4);
      h.callbacks.onFrame?.(makeMediaFrame('3822', T_BURST - 1094)); // 1125ms old at dt=+31ms
      h.advanceClock(3);
      h.callbacks.onFrame?.(makeMediaFrame('3823', T_BURST - 1039)); // pendingFrame
      h.advanceClock(2); // dt = +31ms (16 <= 31 < 40 -> budget=4)
    });

    await act(async () => deferredDecodes.get(burstUrl)?.());

    act(() => {
      h.advanceClock(16); // dt = +47ms (+21ms after raw 3822)
      person('3822', T_BURST - 1094);
    });

    try {
      expect(decodedImagesByUrl.has('data:image/jpeg;base64,seq-3818')).toBe(false);
      expect(decodedImagesByUrl.has('data:image/jpeg;base64,seq-3822')).toBe(true);
      expect(decodedImagesByUrl.has('data:image/jpeg;base64,seq-3823')).toBe(true);
      expect(h.hook.result.current.trackedPresentation?.frame.sequenceNumber).toBe('3822');
      expect(forLivePlayback(h.hook.result.current).matchedPresentation?.frame.sequenceNumber).toBe(
        '3822',
      );
    } finally {
      h.hook.unmount();
    }
  });
  it('recovers an exact superseded burst frame without decoding the entire backlog', async () => {
    const h = createHarness('cam-1', 'tok-1', 2, true);
    const imageDataUrl = 'data:image/jpeg;base64,defer-decode-burst';
    act(() => {
      h.callbacks.onFrame?.(makeMediaFrame('1', BASE_MS, { imageDataUrl }));
      for (let i = 2; i <= 6; i++) h.callbacks.onFrame?.(makeMediaFrame(String(i), BASE_MS));
      h.callbacks.onOverlayV2?.({
        ...makeOverlay('3', BASE_MS),
        overlayVersion: 2,
        overlayStage: 'TRACKED_ANALYSIS',
        detections: [
          {
            trackId: 1,
            confidence: 0.95,
            active: true,
            label: 'Person',
            boundingBox: { x1: 0.1, y1: 0.1, x2: 0.5, y2: 0.6 },
          },
        ],
      });
    });
    await act(async () => deferredDecodes.get(imageDataUrl)?.());
    expect(h.hook.result.current.trackedPresentation?.frame.sequenceNumber).toBe('3');
    expect(decodedImagesByUrl.has('data:image/jpeg;base64,seq-4')).toBe(false);
    expect(decodedImagesByUrl.has('data:image/jpeg;base64,seq-6')).toBe(true);
    h.hook.unmount();
  });
  it.each(['evicted', 'wrong capture', 'session switch'])(
    'rejects a superseded burst pair after %s',
    async (reason) => {
      const h = createHarness('cam-1', 'tok-1', 2, true);
      const imageDataUrl = 'data:image/jpeg;base64,defer-decode-burst';
      act(() => {
        h.callbacks.onFrame?.(makeMediaFrame('1', BASE_MS, { imageDataUrl }));
        for (let i = 2; i <= 8; i++) h.callbacks.onFrame?.(makeMediaFrame(String(i), BASE_MS));
        if (reason === 'session switch')
          h.callbacks.onFrame?.(makeMediaFrame('9', BASE_MS, { sessionId: SESSION_2 }));
        h.callbacks.onOverlayV2?.({
          ...makeOverlay(
            reason === 'evicted' ? '2' : '5',
            reason === 'wrong capture' ? BASE_MS - 1 : BASE_MS,
          ),
          overlayVersion: 2,
          overlayStage: 'TRACKED_ANALYSIS',
          detections: [
            {
              trackId: 1,
              confidence: 0.95,
              active: true,
              label: 'Person',
              boundingBox: { x1: 0.1, y1: 0.1, x2: 0.5, y2: 0.6 },
            },
          ],
        });
      });
      await act(async () => deferredDecodes.get(imageDataUrl)?.());
      expect(decodedImagesByUrl.has('data:image/jpeg;base64,seq-2')).toBe(false);
      expect(decodedImagesByUrl.has('data:image/jpeg;base64,seq-5')).toBe(false);
      expect(h.hook.result.current.trackedPresentation).toBeFalsy();
      h.hook.unmount();
    },
  );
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

  it.each([
    {
      label: 'deferred opening decode with preliminary previews',
      deferOpeningDecode: true,
      includeLatePreviews: true,
    },
    {
      label: 'fast opening decode with preliminary previews',
      deferOpeningDecode: false,
      includeLatePreviews: true,
    },
    {
      label: 'deferred opening decode without late previews (delayMs decay)',
      deferOpeningDecode: true,
      includeLatePreviews: false,
    },
  ])(
    'pairs the fresh second tracked person after a high-transit opening pair and stale gap without rewinding ($label, ppe seq 87346)',
    async ({ deferOpeningDecode, includeLatePreviews }) => {
      const h = createHarness('cam-1', 'tok-1', 2, true);
      const cap0 = h.getNowMs() - 1456;
      const openUrl = 'data:image/jpeg;base64,defer-decode-87328';
      const person = (seq: string, capOffset: number): CameraOverlayV2Frame => ({
        ...makeOverlay(seq, cap0 + capOffset, {
          detections: [
            {
              trackId: 1,
              confidence: 0.95,
              active: true,
              label: 'demo',
              boundingBox: { x1: 0.1, y1: 0.1, x2: 0.4, y2: 0.7 },
            },
          ],
        }),
        overlayVersion: 2,
        overlayStage: 'TRACKED_ANALYSIS',
      });

      let elapsed = 0;
      if (deferOpeningDecode) {
        act(() => {
          h.callbacks.onFrame?.(makeMediaFrame('87328', cap0, { imageDataUrl: openUrl }));
          h.advanceClock(6);
          elapsed = 6;
          h.callbacks.onOverlayV2?.(person('87328', 0));
        });
        await act(async () => {
          h.advanceClock(15);
          elapsed = 21;
          deferredDecodes.get(openUrl)?.();
          await Promise.resolve();
        });
      } else {
        await act(async () => {
          h.callbacks.onFrame?.(makeMediaFrame('87328', cap0));
          await Promise.resolve();
        });
        // Initial image must display immediately without waiting for metadata.
        expect(resolveVisibleLivePair(h.hook.result.current).displayLiveFrame?.sequenceNumber).toBe(
          '87328',
        );
        act(() => {
          h.advanceClock(6);
          elapsed = 6;
          h.callbacks.onOverlayV2?.(person('87328', 0));
        });
      }

      const openingVisible = resolveVisibleLivePair(h.hook.result.current);
      expect(openingVisible.alignment.status).toBe('ALIGNED_EXACT');
      expect(openingVisible.displayLiveFrame?.sequenceNumber).toBe('87328');

      const events: Array<[number, 'raw' | 'pre' | 'track', string, number]> = [
        [356, 'raw', '87336', 494],
        [552, 'raw', '87337', 598],
        [695, 'raw', '87338', 656],
        [831, 'raw', '87339', 718],
        [836, 'pre', '87336', 494],
        [920, 'raw', '87340', 778],
        [998, 'raw', '87341', 842],
        [1060, 'raw', '87342', 900],
        [1063, 'pre', '87339', 718],
        [1118, 'raw', '87343', 963],
        [1179, 'raw', '87344', 1036],
        [1183, 'track', '87337', 598], // age = 2041ms >= 2000ms -> stale, must drop fail-closed
        [1256, 'raw', '87345', 1136],
        [1337, 'raw', '87346', 1199],
        [1386, 'raw', '87347', 1259],
        [1420, 'raw', '87348', 1322],
        ...(includeLatePreviews
          ? ([[1424, 'pre', '87345', 1136]] as Array<
              [number, 'raw' | 'pre' | 'track', string, number]
            >)
          : []),
        [1451, 'raw', '87349', 1383],
        [1479, 'raw', '87350', 1480],
        [1505, 'raw', '87351', 1501],
        ...(includeLatePreviews
          ? ([[1507, 'pre', '87348', 1322]] as Array<
              [number, 'raw' | 'pre' | 'track', string, number]
            >)
          : []),
        [1532, 'raw', '87352', 1558],
        [1561, 'raw', '87353', 1617],
        [1580, 'raw', '87354', 1677],
        [1583, 'track', '87346', 1199], // fresh (age = 1840ms < 2000ms), raw 87346 decoded
        [1605, 'raw', '87355', 1809],
        [1653, 'raw', '87356', 1863],
        [1719, 'raw', '87357', 1969],
        [1742, 'raw', '87358', 1982],
        [1763, 'raw', '87359', 2045],
        [1786, 'raw', '87360', 2103],
        [1789, 'track', '87355', 1809],
      ];

      let lastVisibleSeq = 87328n;
      const paintedTracked = new Set<string>();
      for (const [atMs, kind, seq, capOffset] of events) {
        await act(async () => {
          h.advanceClock(atMs - elapsed);
          elapsed = atMs;
          if (kind === 'raw') h.callbacks.onFrame?.(makeMediaFrame(seq, cap0 + capOffset));
          else if (kind === 'pre') h.callbacks.onOverlayV2?.(preliminary(seq, cap0 + capOffset));
          else h.callbacks.onOverlayV2?.(person(seq, capOffset));
          await Promise.resolve();
        });
        const visible = resolveVisibleLivePair(h.hook.result.current);
        expect(visible.displayLiveFrame).not.toBeNull();
        const shownSeq = BigInt(visible.displayLiveFrame!.sequenceNumber);
        expect(shownSeq).toBeGreaterThanOrEqual(lastVisibleSeq);
        lastVisibleSeq = shownSeq;
        if (kind === 'track' && seq === '87337') {
          expect(h.hook.result.current.matchedPresentation).toBeNull();
          expect(h.hook.result.current.trackedOverlayMetadata?.sequenceNumber).not.toBe('87337');
        }
        if (
          visible.alignment.status === 'ALIGNED_EXACT' &&
          visible.raw.matchedPresentation?.overlayMetadata.overlayStage === 'TRACKED_ANALYSIS' &&
          visible.raw.matchedPresentation.overlayMetadata.detections.length > 0
        ) {
          paintedTracked.add(visible.displayLiveFrame!.sequenceNumber);
        }
      }

      expect([...paintedTracked]).toEqual(['87328', '87346', '87355']);
      h.hook.unmount();
    },
  );

  it.each([
    [1299, [[0,1,0],[19,-1,0],[350,5,217],[547,6,283],[670,7,343],[820,8,397],[902,9,456],[905,-6,283]]],
    [960, [[0,1,0],[370,2,39],[563,3,148],[716,4,214],[823,5,275],[915,6,358],[993,7,395],[1065,8,456],[1121,9,512],[1126,-3,148]]],
  ] as const)('pairs near-expiry opening bursts with %i ms initial transit', async (age, events) => {
    const h = createHarness('cam-1', 'tok-1', 2, true);
    const start = h.getNowMs() - age;
    let previous = 0;
    let shown = 0;
    // Negative sequence entries denote tracked metadata for the corresponding JPEG.
    for (const [at, id, offset] of events) {
      const seq = String(Math.abs(id));
      await act(async () => {
        h.advanceClock(at - previous);
        previous = at;
        if (id > 0) h.callbacks.onFrame?.(makeMediaFrame(seq, start + offset));
        else h.callbacks.onOverlayV2?.({
          ...makeOverlay(seq, start + offset),
          overlayVersion: 2,
          overlayStage: 'TRACKED_ANALYSIS',
          detections: [{ trackId: 7, confidence: 0.95, active: true, label: 'Person',
            boundingBox: { x1: 0.1, y1: 0.1, x2: 0.5, y2: 0.6 } }],
        });
        await Promise.resolve();
      });
      const pair = resolveVisibleLivePair(h.hook.result.current);
      expect(Number(pair.displayLiveFrame?.sequenceNumber)).toBeGreaterThanOrEqual(shown);
      shown = Number(pair.displayLiveFrame?.sequenceNumber);
      if (id < 0) {
        expect(shown).toBe(-id);
        expect(pair.alignment.status).toBe('ALIGNED_EXACT');
      }
    }
  });
  it.each([
    [1694, [
      [0, 1, 0, 'raw'], [11, 1, 0, 'track'], [349, 10, 625, 'raw'], [548, 11, 698, 'raw'],
      [705, 12, 733, 'raw'], [817, 13, 775, 'raw'], [911, 14, 837, 'raw'], [987, 15, 894, 'raw'],
      [1056, 16, 958, 'raw'], [1114, 17, 1015, 'raw'], [1166, 18, 1079, 'raw'], [1171, 10, 625, 'track'],
      [1250, 19, 1203, 'raw'], [1316, 20, 1256, 'raw'], [1393, 21, 1320, 'raw'], [1414, 22, 1375, 'raw'],
      [1444, 23, 1438, 'raw'], [1448, 19, 1203, 'pre'], [1474, 24, 1499, 'raw'], [1500, 25, 1559, 'raw'],
      [1536, 26, 1616, 'raw'], [1539, 22, 1375, 'pre'], [1550, 27, 1682, 'raw'], [1574, 28, 1800, 'raw'],
      [1601, 29, 1864, 'raw'], [1605, 19, 1203, 'track'], [1636, 30, 1954, 'raw'], [1732, 31, 2008, 'raw'],
      [1760, 32, 2037, 'raw'], [1773, 33, 2095, 'raw'], [1776, 28, 1800, 'track'],
    ]],
    [1494, [
      [0, 1, 0, 'raw'], [85, 1, 0, 'track'], [366, 3, 124, 'raw'], [372, 3, 124, 'pre'],
      [550, 7, 395, 'raw'], [689, 8, 495, 'raw'], [824, 9, 504, 'raw'], [915, 10, 604, 'raw'],
      [984, 11, 659, 'raw'], [987, 8, 495, 'pre'], [1049, 12, 718, 'raw'], [1108, 13, 781, 'raw'],
      [1159, 14, 842, 'raw'], [1163, 11, 659, 'pre'], [1233, 15, 899, 'raw'], [1238, 10, 604, 'track'],
      [1312, 16, 999, 'raw'], [1374, 17, 1025, 'raw'], [1417, 18, 1086, 'raw'], [1435, 19, 1200, 'raw'],
      [1439, 16, 999, 'pre'], [1462, 20, 1271, 'raw'], [1488, 21, 1322, 'raw'], [1514, 22, 1389, 'raw'],
      [1517, 19, 1200, 'pre'], [1538, 23, 1438, 'raw'], [1561, 24, 1499, 'raw'], [1585, 25, 1558, 'raw'],
      [1588, 21, 1322, 'pre'], [1630, 26, 1632, 'raw'], [1710, 27, 1690, 'raw'], [1718, 19, 1200, 'track'],
      [1733, 28, 1836, 'raw'], [1751, 29, 1861, 'raw'], [1774, 30, 1929, 'raw'], [1791, 31, 1984, 'raw'],
      [1810, 32, 2051, 'raw'], [1833, 33, 2112, 'raw'], [1844, 34, 2161, 'raw'], [1848, 28, 1836, 'track'],
    ]],
    [1018, [
      [0, 1, 0, 'raw'], [353, 2, 60, 'raw'], [566, 3, 110, 'raw'], [713, 4, 202, 'raw'],
      [834, 5, 242, 'raw'], [924, 6, 292, 'raw'], [932, 3, 110, 'pre'], [1013, 7, 353, 'raw'],
      [1070, 8, 417, 'raw'], [1075, 1, 0, 'track'], [1134, 9, 535, 'raw'], [1189, 10, 599, 'raw'],
      [1255, 11, 652, 'raw'], [1339, 12, 711, 'raw'], [1344, 9, 535, 'pre'], [1400, 13, 789, 'raw'],
      [1443, 14, 833, 'raw'], [1469, 15, 895, 'raw'], [1501, 16, 954, 'raw'], [1504, 12, 711, 'pre'],
      [1524, 17, 1015, 'raw'], [1547, 18, 1084, 'raw'], [1551, 10, 599, 'track'],
    ]],
  ] as const)('pairs the next valid person while draining an opening burst (%i ms)', async (age, events) => {
    const h = createHarness('cam-1', 'tok-1', 2, true);
    const start = h.getNowMs() - age;
    let previous = 0;
    let shown = 0;
    // Replay relative arrival times without recording images or identities.
    for (const [at, id, offset, kind] of events) {
      const seq = String(id);
      await act(async () => {
        // Advance the injected clock at actual expiry boundaries, even between packets.
        for (let tick = previous; tick < at; tick++) h.advanceClock(1);
        previous = at;
        if (kind === 'raw') h.callbacks.onFrame?.(makeMediaFrame(seq, start + offset));
        else if (kind === 'pre') h.callbacks.onOverlayV2?.(preliminary(seq, start + offset));
        else h.callbacks.onOverlayV2?.({
          ...makeOverlay(seq, start + offset),
          overlayVersion: 2,
          overlayStage: 'TRACKED_ANALYSIS',
          detections: [{ trackId: 7, confidence: 0.95, active: true, label: 'Person',
            boundingBox: { x1: 0.1, y1: 0.1, x2: 0.5, y2: 0.6 } }],
        });
        await Promise.resolve();
      });
      const pair = resolveVisibleLivePair(h.hook.result.current);
      expect(Number(pair.displayLiveFrame?.sequenceNumber ?? shown)).toBeGreaterThanOrEqual(shown);
      shown = Number(pair.displayLiveFrame?.sequenceNumber ?? shown);
      if (kind === 'track' && age + at - offset < 2000) {
        expect(shown).toBe(id);
        expect(pair.raw.matchedPresentation?.overlayMetadata.overlayStage).toBe('TRACKED_ANALYSIS');
      } else if (kind === 'track') {
        expect(pair.raw.matchedPresentation?.frame.sequenceNumber).not.toBe(seq);
      }
    }
    // Once analysis stops, return to moving raw video without retaining an old identity.
    for (let i = 1; i <= 34; i++) {
      await act(async () => {
        h.advanceClock(67);
        h.callbacks.onFrame?.(makeMediaFrame(String(100 + i), h.getNowMs()));
        await Promise.resolve();
      });
      const pair = resolveVisibleLivePair(h.hook.result.current);
      expect(Number(pair.displayLiveFrame?.sequenceNumber)).toBeGreaterThanOrEqual(shown);
      shown = Number(pair.displayLiveFrame?.sequenceNumber);
    }
    expect(shown).toBe(134);
    expect(h.hook.result.current.matchedPresentation).toBeFalsy();
    h.hook.unmount();
  });
  it('pairs the first and second fresh tracked people after a high-transit preliminary startup pair without delaying the opening frame or rewinding (zones seq 107821 & 107830)', async () => {
    const h = createHarness('cam-1', 'tok-1', 2, true);
    const cap0 = h.getNowMs() - 1260;
    const zonePerson = (seq: string, capOffset: number): CameraOverlayV2Frame => ({
      ...makeOverlay(seq, cap0 + capOffset, {
        zoneDetections: [
          {
            trackId: 1,
            confidence: 0.95,
            active: true,
            label: 'ZONE ENTRY',
            regionId: 'region-crane-01',
            boundingBox: { x1: 0.1, y1: 0.1, x2: 0.4, y2: 0.7 },
          },
        ],
      }),
      overlayVersion: 2,
      overlayStage: 'TRACKED_ANALYSIS',
    });

    // Opening raw frame must render immediately (zero startup delay).
    await act(async () => {
      h.callbacks.onFrame?.(makeMediaFrame('107806', cap0));
      await Promise.resolve();
    });
    expect(resolveVisibleLivePair(h.hook.result.current).displayLiveFrame?.sequenceNumber).toBe(
      '107806',
    );

    // Opening preliminary preview pairs immediately on the visible opening frame.
    await act(async () => {
      h.advanceClock(19);
      h.callbacks.onOverlayV2?.(preliminary('107806', cap0));
    });
    const openingPre = resolveVisibleLivePair(h.hook.result.current);
    expect(openingPre.alignment.status).toBe('ALIGNED_EXACT');
    expect(openingPre.displayLiveFrame?.sequenceNumber).toBe('107806');
    expect(openingPre.raw.matchedPresentation?.overlayMetadata.overlayStage).toBe(
      'PRELIMINARY_OBJECT_PREVIEW',
    );

    const events: Array<[number, 'raw' | 'pre' | 'track', string, number]> = [
      [362, 'raw', '107811', 288],
      [572, 'raw', '107812', 408],
      [711, 'raw', '107813', 474],
      [858, 'raw', '107814', 546],
      [949, 'raw', '107815', 594],
      [952, 'pre', '107813', 474],
      [1024, 'raw', '107816', 653],
      [1090, 'raw', '107817', 709],
      [1151, 'raw', '107818', 769],
      [1207, 'raw', '107819', 829],
      [1212, 'track', '107812', 408], // age = 2064ms >= 2000ms -> stale, must drop fail-closed
      [1281, 'raw', '107820', 891],
      [1358, 'raw', '107821', 1008],
      [1419, 'raw', '107822', 1067],
      [1451, 'raw', '107823', 1130],
      [1485, 'raw', '107825', 1254],
      [1510, 'raw', '107826', 1304],
      [1539, 'raw', '107827', 1371],
      [1542, 'track', '107821', 1008], // FIRST fresh tracked person (age = 1794ms < 2000ms)
      [1563, 'raw', '107828', 1443],
      [1590, 'raw', '107829', 1501],
      [1592, 'pre', '107828', 1443],
      [1616, 'raw', '107830', 1608],
      [1646, 'raw', '107831', 1680],
      [1682, 'raw', '107832', 1725],
      [1749, 'raw', '107833', 1792],
      [1751, 'pre', '107830', 1608],
      [1775, 'raw', '107834', 1873],
      [1778, 'pre', '107833', 1792],
      [1800, 'raw', '107837', 2029],
      [1804, 'track', '107830', 1608], // SECOND fresh tracked person (age = 1456ms)
      [1821, 'raw', '107839', 2216],
      [1840, 'raw', '107841', 2329],
      [1859, 'raw', '107842', 2393],
      [1880, 'raw', '107843', 2449],
      [1894, 'raw', '107844', 2516],
      [1913, 'raw', '107845', 2565],
      [1917, 'track', '107839', 2216], // THIRD fresh tracked person
    ];

    let elapsed = 19;
    let lastVisibleSeq = 107806n;
    const paintedTracked = new Set<string>();
    for (const [atMs, kind, seq, capOffset] of events) {
      await act(async () => {
        h.advanceClock(atMs - elapsed);
        elapsed = atMs;
        if (kind === 'raw') h.callbacks.onFrame?.(makeMediaFrame(seq, cap0 + capOffset));
        else if (kind === 'pre') h.callbacks.onOverlayV2?.(preliminary(seq, cap0 + capOffset));
        else h.callbacks.onOverlayV2?.(zonePerson(seq, capOffset));
        await Promise.resolve();
      });
      const visible = resolveVisibleLivePair(h.hook.result.current);
      expect(visible.displayLiveFrame).not.toBeNull();
      const shownSeq = BigInt(visible.displayLiveFrame!.sequenceNumber);
      expect(shownSeq).toBeGreaterThanOrEqual(lastVisibleSeq);
      lastVisibleSeq = shownSeq;
      if (kind === 'track' && seq === '107812') {
        expect(h.hook.result.current.matchedPresentation).toBeNull();
        expect(h.hook.result.current.trackedOverlayMetadata?.sequenceNumber).not.toBe('107812');
      }
      if (
        visible.alignment.status === 'ALIGNED_EXACT' &&
        visible.raw.matchedPresentation?.overlayMetadata.overlayStage === 'TRACKED_ANALYSIS' &&
        visible.raw.matchedPresentation.overlayMetadata.zoneDetections.length > 0
      ) {
        paintedTracked.add(visible.displayLiveFrame!.sequenceNumber);
      }
    }

    expect([...paintedTracked]).toEqual(['107821', '107830', '107839']);

    // When analysis stops afterwards, live video resumes to the newest frame without stalling.
    await act(async () => {
      h.advanceClock(4000 - elapsed);
      h.callbacks.onFrame?.(makeMediaFrame('107850', h.getNowMs() - 400));
      await Promise.resolve();
    });
    expect(resolveVisibleLivePair(h.hook.result.current).displayLiveFrame?.sequenceNumber).toBe(
      '107850',
    );
    h.hook.unmount();
  });

  it('releases a high-transit preliminary startup buffer when no tracked analysis arrives', async () => {
    const h = createHarness('cam-1', 'tok-1', 2, true);
    const cap0 = h.getNowMs() - 1260;
    await act(async () => {
      h.callbacks.onFrame?.(makeMediaFrame('1', cap0));
      await Promise.resolve();
      h.advanceClock(20);
      h.callbacks.onOverlayV2?.(preliminary('1', cap0));
    });
    expect(resolveVisibleLivePair(h.hook.result.current).displayLiveFrame?.sequenceNumber).toBe(
      '1',
    );

    // After the bounded startup window expires without TRACKED_ANALYSIS, raw and previews resume normally.
    await act(async () => {
      h.advanceClock(2100);
      const freshCap = h.getNowMs() - 200;
      h.callbacks.onFrame?.(makeMediaFrame('20', freshCap));
      await Promise.resolve();
      h.callbacks.onOverlayV2?.(preliminary('20', freshCap));
    });
    const resumed = resolveVisibleLivePair(h.hook.result.current);
    expect(resumed.displayLiveFrame?.sequenceNumber).toBe('20');
    expect(resumed.alignment.status).toBe('ALIGNED_EXACT');
    expect(resumed.raw.matchedPresentation?.overlayMetadata.overlayStage).toBe(
      'PRELIMINARY_OBJECT_PREVIEW',
    );
    h.hook.unmount();
  });

  it('keeps pairing subsequent exact v1 overlays during high-transit livePlayback startup (R1)', async () => {
    const h = createHarness('cam-1', 'tok-1', 1, true);
    const cap0 = h.getNowMs() - 1000;
    const v1Person = (seq: string, capturedMs: number): CameraOverlayMetadataFrame =>
      makeOverlay(seq, capturedMs, {
        detections: [
          {
            trackId: 1,
            confidence: 0.95,
            active: true,
            label: 'MISSING HARD HAT',
            confirmedMissingItems: ['HARD_HAT'],
            boundingBox: { x1: 0.1, y1: 0.1, x2: 0.4, y2: 0.7 },
          },
        ],
      });

    const painted: string[] = [];
    let elapsed = 0;
    let lastVisibleSeq = 0n;
    for (const [atMs, seq] of [
      [0, '1'],
      [400, '2'],
      [800, '3'],
      [1200, '4'],
    ] as const) {
      const capturedMs = cap0 + atMs;
      await act(async () => {
        if (atMs > elapsed) {
          h.advanceClock(atMs - elapsed);
          elapsed = atMs;
        }
        h.callbacks.onFrame?.(makeMediaFrame(seq, capturedMs));
        await Promise.resolve();
        h.callbacks.onOverlay?.(v1Person(seq, capturedMs));
      });
      const visible = resolveVisibleLivePair(h.hook.result.current);
      expect(visible.displayLiveFrame).not.toBeNull();
      const shownSeq = BigInt(visible.displayLiveFrame!.sequenceNumber);
      expect(shownSeq).toBeGreaterThanOrEqual(lastVisibleSeq);
      lastVisibleSeq = shownSeq;
      if (
        visible.alignment.status === 'ALIGNED_EXACT' &&
        visible.raw.matchedPresentation?.frame.sequenceNumber === seq
      ) {
        painted.push(seq);
      }
    }

    expect(painted).toEqual(['1', '2', '3', '4']);
    h.hook.unmount();
  });

  it('does not stall live video or wipe startup buffering across a normal 15 fps gap after a short burst during preliminary startup transit (R2)', async () => {
    const h = createHarness('cam-1', 'tok-1', 2, true);
    const cap0 = h.getNowMs() - 1260;

    await act(async () => {
      h.callbacks.onFrame?.(makeMediaFrame('1', cap0));
      await Promise.resolve();
      h.advanceClock(20);
      h.callbacks.onOverlayV2?.(preliminary('1', cap0));
    });
    expect(resolveVisibleLivePair(h.hook.result.current).displayLiveFrame?.sequenceNumber).toBe(
      '1',
    );

    let elapsed = 20;
    let lastVisibleSeq = 1n;
    const rawSchedule: Array<[number, string, number]> = [
      [350, '2', 300],
      [700, '3', 367],
      [820, '4', 434],
      [920, '5', 501],
      [980, '6', 568],
      [1015, '7', 635],
      [1047, '8', 702], // 32 ms burst interval; seq 3 is now 1940 ms old (60 ms TTL left)
    ];

    for (const [atMs, seq, capOffset] of rawSchedule) {
      await act(async () => {
        h.advanceClock(atMs - elapsed);
        elapsed = atMs;
        h.callbacks.onFrame?.(makeMediaFrame(seq, cap0 + capOffset));
        await Promise.resolve();
      });
      const visible = resolveVisibleLivePair(h.hook.result.current);
      expect(h.hook.result.current.status).toBe('LIVE');
      expect(visible.displayLiveFrame).not.toBeNull();
      const shownSeq = BigInt(visible.displayLiveFrame!.sequenceNumber);
      expect(shownSeq).toBeGreaterThanOrEqual(lastVisibleSeq);
      lastVisibleSeq = shownSeq;
    }

    // One normal 15 fps source interval (67 ms) passes before raw 9 arrives.
    // Buffered playback must stay LIVE rather than exposing a 60 ms-TTL frame that expires into STALLED.
    act(() => {
      h.advanceClock(67); // t = 1114
      elapsed += 67;
    });
    const beforeFrame9 = resolveVisibleLivePair(h.hook.result.current);
    expect(h.hook.result.current.status).toBe('LIVE');
    expect(beforeFrame9.displayLiveFrame).not.toBeNull();

    // raw 9 arrives at 15 fps, followed 4 ms later by the first fresh tracked person (seq 6, age 1806 ms).
    await act(async () => {
      h.callbacks.onFrame?.(makeMediaFrame('9', cap0 + 769));
      await Promise.resolve();
      h.advanceClock(4); // t = 1118
      h.callbacks.onOverlayV2?.({
        ...makeOverlay('6', cap0 + 568, {
          detections: [
            {
              trackId: 1,
              confidence: 0.95,
              active: true,
              label: 'Person',
              boundingBox: { x1: 0.1, y1: 0.1, x2: 0.4, y2: 0.7 },
            },
          ],
        }),
        overlayVersion: 2,
        overlayStage: 'TRACKED_ANALYSIS',
      });
    });

    const paired = resolveVisibleLivePair(h.hook.result.current);
    expect(paired.alignment.status).toBe('ALIGNED_EXACT');
    expect(paired.displayLiveFrame?.sequenceNumber).toBe('6');
    expect(BigInt(paired.displayLiveFrame!.sequenceNumber)).toBeGreaterThanOrEqual(lastVisibleSeq);
    h.hook.unmount();
  });

  it('uses a fresh decoded JPEG during an opening burst when the visible one expires', async () => {
    const h = createHarness('cam-1', 'tok-1', 2, true);
    const start = h.getNowMs() - 927;
    let previous = 0;
    for (const [at, id, offset, kind] of [
      [0, 1, 0], [310, 2, 69], [531, 3, 98], [654, 4, 178],
      [773, 5, 220], [879, 6, 297], [884, 1, 0, 'track'], [957, 7, 376],
      [1317, 8, 430], [1320, 9, 501], [1322, 10, 585], [1324, 11, 617],
      [1326, 12, 699], [1328, 7, 376, 'pre'], [1329, 13, 786],
    ] as const) {
      await act(async () => {
        for (; previous < at; previous++) h.advanceClock(1);
        const seq = String(id);
        if (kind === 'pre') h.callbacks.onOverlayV2?.(preliminary(seq, start + offset));
        else if (kind === 'track') h.callbacks.onOverlayV2?.({
          ...makeOverlay(seq, start + offset),
          overlayVersion: 2,
          overlayStage: 'TRACKED_ANALYSIS',
          detections: [],
        });
        else h.callbacks.onFrame?.(makeMediaFrame(seq, start + offset));
        await Promise.resolve();
      });
    }
    act(() => { for (; previous < 1600; previous++) h.advanceClock(1); });
    const visible = resolveVisibleLivePair(h.hook.result.current);
    expect(visible.displayLiveImage).not.toBeNull();
    expect(Number(visible.displayLiveFrame?.sequenceNumber)).toBeGreaterThan(9);
    expect(visible.raw.matchedPresentation).toBeNull();
    act(() => { for (; previous < 1858; previous++) h.advanceClock(1); });
    expect(resolveVisibleLivePair(h.hook.result.current).displayLiveFrame?.sequenceNumber).toBe('13');
    act(() => { h.advanceClock(1); });
    expect(resolveVisibleLivePair(h.hook.result.current).displayLiveImage).toBeNull();
    expect(h.hook.result.current.status).toBe('STALLED');
    expect(h.hook.result.current.committedFrameRemainingTtlMs).toBeNull();
    h.hook.unmount();
  });

  it('reports remaining capture TTL metadata on committed live frames without changing 2s expiry into STALLED', async () => {
    const h = createHarness('cam-1', 'tok-1', 2, true);
    const cap0 = h.getNowMs() - 1700;

    await act(async () => {
      h.callbacks.onFrame?.(makeMediaFrame('1', cap0));
      await Promise.resolve();
    });
    expect(h.hook.result.current.status).toBe('LIVE');
    expect(h.hook.result.current.committedFrameRemainingTtlMs).toBe(300);

    // Exact 2000ms capture TTL still expires to STALLED with null remaining TTL metadata
    act(() => {
      h.advanceClock(300);
    });
    expect(h.hook.result.current.status).toBe('STALLED');
    expect(h.hook.result.current.image).toBeNull();
    expect(h.hook.result.current.committedFrameRemainingTtlMs).toBeNull();

    // Fresh follow-up frame reports full remaining TTL cleanly
    const freshCap = h.getNowMs() - 250;
    await act(async () => {
      h.callbacks.onFrame?.(makeMediaFrame('2', freshCap));
      await Promise.resolve();
    });
    expect(h.hook.result.current.status).toBe('LIVE');
    expect(h.hook.result.current.committedFrameRemainingTtlMs).toBe(1750);
    h.hook.unmount();
  });
});
