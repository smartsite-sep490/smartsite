// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, type SmartSiteManagementClient } from '@smartsite/api-client';
import type {
  CameraMediaFrame,
  CameraOverlayMetadataFrame,
} from '@smartsite/contracts/camera-preview';
import { useScopedCameraMedia } from './useScopedCameraMedia';

const SESSION_1 = '11111111-1111-4111-8111-111111111111';
const SESSION_2 = '22222222-2222-4222-8222-222222222222';

function makeMediaFrame(seq: string, capturedAt: string, sessionId = SESSION_1): CameraMediaFrame {
  return {
    type: 'media-frame',
    mediaVersion: 1,
    cameraExternalId: 'cam-ext-1',
    sessionId,
    sequenceNumber: seq,
    capturedAt,
    width: 640,
    height: 360,
    imageDataUrl: 'data:image/jpeg;base64,/9j/2Q==',
  };
}

function makeOverlay(
  seq: string,
  capturedAt: string,
  sessionId = SESSION_1,
): CameraOverlayMetadataFrame {
  return {
    type: 'overlay-metadata',
    overlayVersion: 1,
    sourceKind: 'LIVE',
    cameraExternalId: 'cam-ext-1',
    sessionId,
    sequenceNumber: seq,
    capturedAt,
    width: 1280,
    height: 720,
    zonePolygons: [],
    detections: [],
    zoneDetections: [],
  };
}

describe('useScopedCameraMedia opt-in overlayMetadataVersion=1', () => {
  const OriginalImage = globalThis.Image;

  beforeEach(() => {
    vi.useFakeTimers();
    class FakeImage {
      src = '';
      naturalWidth = 640;
      naturalHeight = 360;
      decode() {
        return Promise.resolve();
      }
    }
    vi.stubGlobal('Image', FakeImage);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.stubGlobal('Image', OriginalImage);
    vi.restoreAllMocks();
  });

  it('forwards overlayMetadataVersion=1, retains bounded 4-item candidates, expires at capture TTL, and purges on session or scope change', async () => {
    let nowMs = Date.parse('2026-12-01T10:00:00.000Z');
    const now = () => nowMs;
    let onFrameCb: ((frame: CameraMediaFrame) => void) | null = null;
    let onOverlayCb: ((frame: CameraOverlayMetadataFrame) => void) | null = null;
    let rejectStream: ((err: unknown) => void) | null = null;

    const streamCameraVideo = vi.fn(
      (
        _token: string,
        _siteId: string,
        _cameraId: string,
        onFrame: (frame: CameraMediaFrame) => void,
        options?: {
          overlayMetadataVersion?: 1;
          onOverlayMetadata?: (frame: CameraOverlayMetadataFrame) => void;
        },
      ) => {
        onFrameCb = onFrame;
        onOverlayCb = options?.onOverlayMetadata ?? null;
        return new Promise<void>((_resolve, reject) => {
          rejectStream = reject;
        });
      },
    );

    const client = { streamCameraVideo } as unknown as SmartSiteManagementClient;
    const { result, rerender } = renderHook(
      ({ cameraId }: { cameraId: string }) =>
        useScopedCameraMedia({
          client,
          token: 'tok',
          sessionScope: 'sess',
          siteId: 'site-1',
          cameraId,
          cameraExternalId: 'cam-ext-1',
          isLive: true,
          enabled: true,
          overlayMetadataVersion: 1,
          now,
        }),
      { initialProps: { cameraId: 'cam-1' } },
    );

    expect(streamCameraVideo).toHaveBeenCalledTimes(1);
    expect(streamCameraVideo.mock.calls[0]?.[4]?.overlayMetadataVersion).toBe(1);
    expect(typeof streamCameraVideo.mock.calls[0]?.[4]?.onOverlayMetadata).toBe('function');

    await act(async () => {
      onFrameCb?.(makeMediaFrame('1', new Date(nowMs).toISOString()));
      await Promise.resolve();
    });
    expect(result.current.status).toBe('LIVE');

    // Emit 5 overlays -> bounded ring retains newest 4 only.
    for (let i = 1; i <= 5; i += 1) {
      await act(async () => {
        onOverlayCb?.(makeOverlay(String(i), new Date(nowMs).toISOString()));
      });
    }
    expect(result.current.overlayMetadata?.sequenceNumber).toBe('5');
    expect(result.current.overlayCandidates.map((c) => c.sequenceNumber)).toEqual([
      '2',
      '3',
      '4',
      '5',
    ]);

    // Switching raw session purges old-session overlays immediately.
    await act(async () => {
      onFrameCb?.(makeMediaFrame('1', new Date(nowMs).toISOString(), SESSION_2));
      await Promise.resolve();
    });
    expect(result.current.overlayMetadata).toBeNull();
    expect(result.current.overlayCandidates).toEqual([]);

    // Emit fresh overlay in session 2, then let capture TTL (2000ms) expire.
    await act(async () => {
      onOverlayCb?.(makeOverlay('1', new Date(nowMs - 500).toISOString(), SESSION_2));
    });
    expect(result.current.overlayMetadata?.sequenceNumber).toBe('1');
    // A late packet from the retired stream must not evict the current
    // candidate or extend its capture deadline, even with a higher sequence.
    await act(async () => {
      onOverlayCb?.(makeOverlay('99', new Date(nowMs).toISOString(), SESSION_1));
    });
    expect(result.current.overlayCandidates.map((item) => item.sessionId)).toEqual([SESSION_2]);
    expect(result.current.overlayMetadata?.sessionId).toBe(SESSION_2);
    await act(async () => {
      nowMs += 1500;
      vi.advanceTimersByTime(1500);
    });
    expect(result.current.overlayMetadata).toBeNull();

    // Emit another fresh overlay then trigger 403 HALT -> immediately cleared.
    await act(async () => {
      onFrameCb?.(makeMediaFrame('2', new Date(nowMs).toISOString(), SESSION_2));
      await Promise.resolve();
      onOverlayCb?.(makeOverlay('2', new Date(nowMs).toISOString(), SESSION_2));
    });
    expect(result.current.overlayMetadata?.sequenceNumber).toBe('2');

    // Synchronous scope guard on camera switch clears overlay before effect runs.
    rerender({ cameraId: 'cam-2' });
    expect(result.current.overlayMetadata).toBeNull();
    expect(result.current.overlayCandidates).toEqual([]);

    // 403 HALT on new scope also leaves zero retained overlay state.
    await act(async () => {
      rejectStream?.(new ApiError('http', 'Forbidden', 403));
      await Promise.resolve();
    });
    expect(result.current.status).toBe('HALTED');
    expect(result.current.overlayMetadata).toBeNull();
  });
});
