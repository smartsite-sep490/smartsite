// @vitest-environment jsdom
import type { CameraMediaFrame } from '@smartsite/contracts/camera-preview';
import { StrictMode, createElement } from 'react';
import { act, cleanup, renderHook } from '@testing-library/react';
import { ApiError, SmartSiteManagementClient } from '@smartsite/api-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useScopedCameraMedia } from './useScopedCameraMedia';

function visibility(hidden: boolean) {
  Object.defineProperty(document, 'hidden', { value: hidden, configurable: true });
  act(() => document.dispatchEvent(new Event('visibilitychange')));
}

describe('raw camera retry boundaries', () => {
  const originalImage = globalThis.Image;

  beforeEach(() => {
    vi.useFakeTimers();
    visibility(false);

    class FakeImage {
      src = '';
      naturalWidth = 640;
      naturalHeight = 480;
      decode() {
        return Promise.resolve();
      }
    }
    globalThis.Image = FakeImage as unknown as typeof Image;
  });
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.restoreAllMocks();
    globalThis.Image = originalImage;
    visibility(false);
  });

  const scope = {
    token: 'test-token',
    sessionScope: 'test-session',
    siteId: 'site-a',
    cameraId: 'camera-a',
    cameraExternalId: 'CAM-A',
    isLive: true,
  };

  const createFreshFrame = (overrides?: Partial<CameraMediaFrame>): CameraMediaFrame => ({
    type: 'media-frame',
    mediaVersion: 1,
    cameraExternalId: scope.cameraExternalId,
    sessionId: '00000000-0000-4000-8000-000000000001',
    sequenceNumber: '1',
    capturedAt: new Date().toISOString(),
    width: 640,
    height: 480,
    imageDataUrl: 'data:image/jpeg;base64,/9j/2Q==',
    ...overrides,
  });

  it.each([401, 403])(
    'retains a %i denial through manual retry, visibility and enable changes',
    async (status) => {
      const client = new SmartSiteManagementClient('http://localhost:3000');
      const stream = vi
        .spyOn(client, 'streamCameraVideo')
        .mockRejectedValue(new ApiError('http', 'Access denied', status));
      const { result, rerender } = renderHook(
        ({ enabled }) => useScopedCameraMedia({ ...scope, client, enabled }),
        { initialProps: { enabled: true } },
      );
      await act(async () => {});
      expect(result.current.status).toBe('HALTED');
      act(() => result.current.retry());
      await act(async () => {});
      visibility(true);
      visibility(false);
      rerender({ enabled: false });
      rerender({ enabled: true });
      await act(async () => vi.advanceTimersByTimeAsync(5000));
      expect(stream).toHaveBeenCalledTimes(1);
      expect(result.current.status).toBe('HALTED');
      expect(result.current.errorStatus).toBe(status);
      expect(result.current.image).toBeNull();
    },
  );

  it('preserves Retry-After through manual retry and hidden/shown changes and retains UNAVAILABLE until a fresh frame arrives', async () => {
    const client = new SmartSiteManagementClient('http://localhost:3000');
    let attempt2OnFrame: ((frame: CameraMediaFrame) => void) | undefined;
    const stream = vi
      .spyOn(client, 'streamCameraVideo')
      .mockRejectedValueOnce(new ApiError('http', 'Rate limited', 429, undefined, 10))
      .mockImplementation((_token, _site, _camera, onFrame) => {
        attempt2OnFrame = onFrame;
        return new Promise(() => {});
      });
    const { result } = renderHook(() => useScopedCameraMedia({ ...scope, client }));
    await act(async () => {});
    act(() => result.current.retry());
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    visibility(true);
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    visibility(false);
    expect(result.current.errorStatus).toBe(429);
    await act(async () => vi.advanceTimersByTimeAsync(5999));
    expect(stream).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(stream).toHaveBeenCalledTimes(2);
    expect(result.current.status).toBe('UNAVAILABLE');
    expect(result.current.errorStatus).toBe(429);
    expect(result.current.error).toContain('Rate limited');

    await act(async () => {
      attempt2OnFrame!(createFreshFrame());
    });
    expect(result.current.status).toBe('LIVE');
    expect(result.current.errorStatus).toBeNull();
    expect(result.current.error).toBeNull();
  });

  it('resumes once after a deadline elapsed while hidden', async () => {
    const client = new SmartSiteManagementClient('http://localhost:3000');
    const stream = vi
      .spyOn(client, 'streamCameraVideo')
      .mockRejectedValueOnce(new ApiError('http', 'Rate limited', 429, undefined, 3))
      .mockImplementation(() => new Promise(() => {}));
    renderHook(() => useScopedCameraMedia({ ...scope, client }));
    await act(async () => {});
    visibility(true);
    await act(async () => vi.advanceTimersByTimeAsync(10000));
    expect(stream).toHaveBeenCalledTimes(1);
    visibility(false);
    expect(stream).toHaveBeenCalledTimes(2);
    await act(async () => vi.advanceTimersByTimeAsync(5000));
    expect(stream).toHaveBeenCalledTimes(2);
  });

  it('allows new credentials after a denial and clears old error while connecting', async () => {
    const client = new SmartSiteManagementClient('http://localhost:3000');
    const stream = vi
      .spyOn(client, 'streamCameraVideo')
      .mockRejectedValueOnce(new ApiError('http', 'Access denied', 403))
      .mockImplementation(() => new Promise(() => {}));
    const { result, rerender } = renderHook(
      ({ token }) => useScopedCameraMedia({ ...scope, client, token }),
      { initialProps: { token: scope.token } },
    );
    await act(async () => {});
    rerender({ token: 'replacement-token' });
    expect(stream).toHaveBeenCalledTimes(2);
    expect(result.current.status).toBe('CONNECTING');
    expect(result.current.errorStatus).toBeNull();
  });

  it('does not restart an already connecting stream on repeated retry clicks', () => {
    const client = new SmartSiteManagementClient('http://localhost:3000');
    const stream = vi
      .spyOn(client, 'streamCameraVideo')
      .mockImplementation(() => new Promise(() => {}));
    const { result } = renderHook(() => useScopedCameraMedia({ ...scope, client }));
    act(() => result.current.retry());
    act(() => result.current.retry());
    expect(stream).toHaveBeenCalledTimes(1);
  });

  it('keeps an unavailable camera visible during background reconnect instead of flashing Connecting', async () => {
    const client = new SmartSiteManagementClient('http://localhost:3000');
    const stream = vi
      .spyOn(client, 'streamCameraVideo')
      .mockRejectedValueOnce(new ApiError('http', 'Camera source is unavailable', 503))
      .mockImplementation(() => new Promise(() => {}));
    const { result } = renderHook(() => useScopedCameraMedia({ ...scope, client }));
    await act(async () => {});
    expect(result.current.status).toBe('UNAVAILABLE');
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(stream).toHaveBeenCalledTimes(2);
    expect(result.current.status).toBe('UNAVAILABLE');
    expect(result.current.errorStatus).toBe(503);
    act(() => result.current.retry());
    expect(stream).toHaveBeenCalledTimes(2);
  });

  it('recovers a live socket that stops sending frames, but lets late video cancel recovery', async () => {
    const client = new SmartSiteManagementClient('http://localhost:3000');
    let deliver!: (frame: CameraMediaFrame) => void;
    const signals: AbortSignal[] = [];
    const stream = vi
      .spyOn(client, 'streamCameraVideo')
      .mockImplementation((_token, _site, _cam, onFrame, options) => {
        signals.push(options!.signal!);
        deliver = onFrame;
        return new Promise<void>(() => {});
      });
    const { result, unmount } = renderHook(() => useScopedCameraMedia({ ...scope, client }));
    await act(async () => deliver(createFreshFrame()));
    expect(result.current.status).toBe('LIVE');
    await act(async () => vi.advanceTimersByTimeAsync(5999));
    expect(result.current.status).toBe('STALLED');
    expect(result.current.image).toBeNull();
    await act(async () => deliver(createFreshFrame({ sequenceNumber: '2' })));
    await act(async () => vi.advanceTimersByTimeAsync(1001));
    expect(result.current.status).toBe('LIVE');
    expect(stream).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTimeAsync(4999));
    expect(signals[0]?.aborted).toBe(true);
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(stream).toHaveBeenCalledTimes(2);
    await act(async () => deliver(createFreshFrame({ sequenceNumber: '3' })));
    expect(result.current.status).toBe('LIVE');
    unmount();
    await act(async () => vi.advanceTimersByTimeAsync(30000));
    expect(stream).toHaveBeenCalledTimes(2);
  });

  it('recovers a previously live viewer after a silent successor without bypassing access denial', async () => {
    const client = new SmartSiteManagementClient('http://localhost:3000');
    let finish!: () => void;
    const signals: AbortSignal[] = [];
    const stream = vi
      .spyOn(client, 'streamCameraVideo')
      .mockImplementation((_token, _site, _cam, onFrame, options) => {
        signals.push(options!.signal!);
        if (signals.length === 4) return Promise.reject(new ApiError('http', 'Denied', 403));
        if (signals.length !== 2)
          onFrame(createFreshFrame({ sequenceNumber: String(signals.length) }));
        return new Promise<void>((resolve) => {
          finish = resolve;
        });
      });
    const { result } = renderHook(() => useScopedCameraMedia({ ...scope, client }));
    await act(async () => {});
    expect(result.current.status).toBe('LIVE');
    await act(async () => finish());
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(stream).toHaveBeenCalledTimes(2);
    await act(async () => vi.advanceTimersByTimeAsync(6000));
    expect(signals[1]?.aborted).toBe(true);
    expect(result.current.status).toBe('UNAVAILABLE');
    expect(result.current.image).toBeNull();
    await act(async () => vi.advanceTimersByTimeAsync(999));
    expect(stream).toHaveBeenCalledTimes(2);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(stream).toHaveBeenCalledTimes(3);
    expect(result.current.status).toBe('LIVE');
    await act(async () => finish());
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(result.current.status).toBe('HALTED');
    await act(async () => vi.advanceTimersByTimeAsync(30000));
    expect(stream).toHaveBeenCalledTimes(4);
  });

  it('leaves Connecting when the stream never supplies a first frame and permits one explicit retry', async () => {
    const client = new SmartSiteManagementClient('http://localhost:3000');
    const signals: AbortSignal[] = [];
    const stream = vi
      .spyOn(client, 'streamCameraVideo')
      .mockImplementation((_token, _site, _camera, _onFrame, options) => {
        signals.push(options!.signal!);
        return new Promise(() => {});
      });
    const { result } = renderHook(() => useScopedCameraMedia({ ...scope, client }));
    await act(async () => vi.advanceTimersByTimeAsync(9999));
    expect(result.current.status).toBe('CONNECTING');
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(result.current.status).toBe('UNAVAILABLE');
    expect(signals[0]?.aborted).toBe(true);
    expect(result.current.image).toBeNull();
    await act(async () => vi.advanceTimersByTimeAsync(1999));
    expect(stream).toHaveBeenCalledTimes(1);
    act(() => result.current.retry());
    expect(result.current.status).toBe('CONNECTING');
    expect(stream).toHaveBeenCalledTimes(2);
    act(() => result.current.retry());
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(stream).toHaveBeenCalledTimes(2);
  });

  it('reopens a silent cold stream without a click after the initial backoff and stops on denial', async () => {
    const client = new SmartSiteManagementClient('http://localhost:3000');
    const stream = vi
      .spyOn(client, 'streamCameraVideo')
      .mockImplementationOnce(() => new Promise(() => {}))
      .mockRejectedValueOnce(new ApiError('http', 'Forbidden', 403));
    const { result } = renderHook(() => useScopedCameraMedia({ ...scope, client }));
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(result.current.status).toBe('UNAVAILABLE');
    await act(async () => vi.advanceTimersByTimeAsync(1_999));
    expect(stream).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(stream).toHaveBeenCalledTimes(2);
    expect(result.current.errorStatus).toBe(403);
    await act(async () => vi.advanceTimersByTimeAsync(120_000));
    expect(stream).toHaveBeenCalledTimes(2);
  });

  it('does not let a previous camera connection deadline terminate a replacement camera', async () => {
    const client = new SmartSiteManagementClient('http://localhost:3000');
    const signals: AbortSignal[] = [];
    vi.spyOn(client, 'streamCameraVideo').mockImplementation(
      (_token, _site, _camera, _onFrame, options) => {
        signals.push(options!.signal!);
        return new Promise(() => {});
      },
    );
    const { result, rerender } = renderHook(
      ({ cameraId }) => useScopedCameraMedia({ ...scope, client, cameraId }),
      { initialProps: { cameraId: 'camera-a' } },
    );
    await act(async () => vi.advanceTimersByTimeAsync(9000));
    rerender({ cameraId: 'camera-b' });
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(result.current.status).toBe('CONNECTING');
    expect(signals[0]?.aborted).toBe(true);
    expect(signals[1]?.aborted).toBe(false);
    await act(async () => vi.advanceTimersByTimeAsync(9000));
    expect(result.current.status).toBe('UNAVAILABLE');
    expect(signals[1]?.aborted).toBe(true);
  });

  it('backs off boundedly on repeated 429 without Retry-After, blocks manual/visibility bypass, does not reset on empty EOF, and resets after a valid frame', async () => {
    const client = new SmartSiteManagementClient('http://localhost:3000');
    let attempt9OnFrame: ((frame: CameraMediaFrame) => void) | undefined;
    let resolveAttempt9: (() => void) | undefined;
    let callCount = 0;

    const stream = vi
      .spyOn(client, 'streamCameraVideo')
      .mockImplementation((_token, _siteId, _cameraId, onFrame) => {
        callCount++;
        if (callCount <= 6 || callCount === 8 || callCount === 10) {
          return Promise.reject(new ApiError('http', 'Viewer cap reached', 429));
        }
        if (callCount === 7) {
          return Promise.resolve();
        }
        if (callCount === 9) {
          attempt9OnFrame = onFrame;
          return new Promise<void>((resolve) => {
            resolveAttempt9 = resolve;
          });
        }
        return new Promise(() => {});
      });

    const { result } = renderHook(() => useScopedCameraMedia({ ...scope, client }));
    await act(async () => {});
    expect(stream).toHaveBeenCalledTimes(1);
    expect(result.current.errorStatus).toBe(429);

    // 1st headerless 429 -> 2000ms
    await act(async () => vi.advanceTimersByTimeAsync(1999));
    expect(stream).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(stream).toHaveBeenCalledTimes(2);

    // 2nd headerless 429 -> 4000ms (manual retry + hidden/visible toggle must not bypass or duplicate)
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    act(() => result.current.retry());
    visibility(true);
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    visibility(false);
    await act(async () => vi.advanceTimersByTimeAsync(1999));
    expect(stream).toHaveBeenCalledTimes(2);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(stream).toHaveBeenCalledTimes(3);

    // 3rd -> 8000ms, 4th -> 15000ms, 5th -> 30000ms, 6th -> 30000ms cap
    for (const [expectedCallsBefore, expectedDelayMs] of [
      [3, 8000],
      [4, 15000],
      [5, 30000],
      [6, 30000],
    ] as const) {
      await act(async () => vi.advanceTimersByTimeAsync(expectedDelayMs - 1));
      expect(stream).toHaveBeenCalledTimes(expectedCallsBefore);
      await act(async () => vi.advanceTimersByTimeAsync(1));
      expect(stream).toHaveBeenCalledTimes(expectedCallsBefore + 1);
    }

    // Attempt 7 returned empty 200 EOF (no valid frame) -> 1000ms EOF reconnect -> Attempt 8 rejects with headerless 429
    await act(async () => vi.advanceTimersByTimeAsync(999));
    expect(stream).toHaveBeenCalledTimes(7);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(stream).toHaveBeenCalledTimes(8);

    // Backoff must remain at 30000ms cap (NOT reset by empty EOF)
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(stream).toHaveBeenCalledTimes(8);
    await act(async () => vi.advanceTimersByTimeAsync(27999));
    expect(stream).toHaveBeenCalledTimes(8);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(stream).toHaveBeenCalledTimes(9);

    // Attempt 9 commits a valid frame -> LIVE -> resets 429 backoff
    await act(async () => {
      attempt9OnFrame!(createFreshFrame());
    });
    expect(result.current.status).toBe('LIVE');

    await act(async () => {
      resolveAttempt9!();
    });
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(stream).toHaveBeenCalledTimes(10);

    // Attempt 10 headerless 429 -> starts back at 2000ms
    await act(async () => vi.advanceTimersByTimeAsync(1999));
    expect(stream).toHaveBeenCalledTimes(10);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(stream).toHaveBeenCalledTimes(11);
  });

  it('preserves explicit Retry-After on 429 even after headerless 429 failures', async () => {
    const client = new SmartSiteManagementClient('http://localhost:3000');
    const stream = vi
      .spyOn(client, 'streamCameraVideo')
      .mockRejectedValueOnce(new ApiError('http', 'Viewer cap reached', 429))
      .mockRejectedValueOnce(new ApiError('http', 'Rate limited', 429, undefined, 1))
      .mockRejectedValueOnce(new ApiError('http', 'Rate limited', 429, undefined, 7))
      .mockImplementation(() => new Promise(() => {}));

    renderHook(() => useScopedCameraMedia({ ...scope, client }));
    await act(async () => {});
    expect(stream).toHaveBeenCalledTimes(1);

    // Headerless 429 -> 2000ms
    await act(async () => vi.advanceTimersByTimeAsync(1999));
    expect(stream).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(stream).toHaveBeenCalledTimes(2);

    // Explicit Retry-After=1 -> 1000ms (must NOT be forced to 4000ms)
    await act(async () => vi.advanceTimersByTimeAsync(999));
    expect(stream).toHaveBeenCalledTimes(2);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(stream).toHaveBeenCalledTimes(3);

    // Explicit Retry-After=7 -> 7000ms
    await act(async () => vi.advanceTimersByTimeAsync(6999));
    expect(stream).toHaveBeenCalledTimes(3);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(stream).toHaveBeenCalledTimes(4);
  });

  it('applies separate bounded backoff on repeated 503 before a valid frame, preserves cooldown across visibility, isolates from 429, and resets on valid frame', async () => {
    const client = new SmartSiteManagementClient('http://localhost:3000');
    let attempt7OnFrame: ((frame: CameraMediaFrame) => void) | undefined;
    let resolveAttempt7: (() => void) | undefined;
    let callCount = 0;

    const stream = vi
      .spyOn(client, 'streamCameraVideo')
      .mockImplementation((_token, _siteId, _cameraId, onFrame) => {
        callCount++;
        if (callCount <= 5 || callCount === 8) {
          return Promise.reject(new ApiError('http', 'Camera unavailable', 503));
        }
        if (callCount === 6) {
          return Promise.reject(new ApiError('http', 'Viewer cap reached', 429));
        }
        if (callCount === 7) {
          attempt7OnFrame = onFrame;
          return new Promise<void>((resolve) => {
            resolveAttempt7 = resolve;
          });
        }
        return new Promise(() => {});
      });

    const { result } = renderHook(() => useScopedCameraMedia({ ...scope, client }));
    await act(async () => {});
    expect(stream).toHaveBeenCalledTimes(1);
    expect(result.current.errorStatus).toBe(503);

    // 1st 503 -> 2000ms
    await act(async () => vi.advanceTimersByTimeAsync(1999));
    expect(stream).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(stream).toHaveBeenCalledTimes(2);

    // 2nd 503 -> 4000ms; hidden/visible toggle preserves remaining cooldown without burst
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    visibility(true);
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    visibility(false);
    expect(stream).toHaveBeenCalledTimes(2);
    await act(async () => vi.advanceTimersByTimeAsync(1999));
    expect(stream).toHaveBeenCalledTimes(2);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(stream).toHaveBeenCalledTimes(3);

    // 3rd -> 8000ms, 4th -> 15000ms, 5th -> 15000ms cap
    for (const [expectedCallsBefore, expectedDelayMs] of [
      [3, 8000],
      [4, 15000],
      [5, 15000],
    ] as const) {
      await act(async () => vi.advanceTimersByTimeAsync(expectedDelayMs - 1));
      expect(stream).toHaveBeenCalledTimes(expectedCallsBefore);
      await act(async () => vi.advanceTimersByTimeAsync(1));
      expect(stream).toHaveBeenCalledTimes(expectedCallsBefore + 1);
    }

    // Attempt 6 is headerless 429 -> must start its own backoff at 2000ms (isolated from 503 counter)
    await act(async () => vi.advanceTimersByTimeAsync(1999));
    expect(stream).toHaveBeenCalledTimes(6);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(stream).toHaveBeenCalledTimes(7);

    // Attempt 7 delivers a valid frame -> LIVE -> resets 503 backoff
    await act(async () => {
      attempt7OnFrame!(createFreshFrame());
    });
    expect(result.current.status).toBe('LIVE');

    await act(async () => {
      resolveAttempt7!();
    });
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(stream).toHaveBeenCalledTimes(8);

    // Attempt 8 is 503 -> must restart at 2000ms (NOT 15000ms)
    await act(async () => vi.advanceTimersByTimeAsync(1999));
    expect(stream).toHaveBeenCalledTimes(8);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(stream).toHaveBeenCalledTimes(9);
  });

  it('cancels pending 503 backoff timer on manual retry and resets 503 backoff on scope change', async () => {
    const client = new SmartSiteManagementClient('http://localhost:3000');
    let callCount = 0;

    const stream = vi.spyOn(client, 'streamCameraVideo').mockImplementation(() => {
      callCount++;
      if (callCount <= 3 || callCount === 5) {
        return Promise.reject(new ApiError('http', 'Camera unavailable', 503));
      }
      return new Promise(() => {});
    });

    const { result, rerender } = renderHook(
      ({ cameraId }) => useScopedCameraMedia({ ...scope, client, cameraId }),
      { initialProps: { cameraId: 'camera-a' } },
    );

    await act(async () => {});
    expect(stream).toHaveBeenCalledTimes(1);

    // 1st 503 -> 2000ms, 2nd 503 -> 4000ms, 3rd 503 -> schedules 8000ms
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(stream).toHaveBeenCalledTimes(2);
    await act(async () => vi.advanceTimersByTimeAsync(4000));
    expect(stream).toHaveBeenCalledTimes(3);

    // Manual retry at +1000ms cancels the 8000ms timer and starts attempt 4 immediately
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    act(() => result.current.retry());
    expect(stream).toHaveBeenCalledTimes(4);

    // Past old remaining 7000ms deadline (before 10000ms first-frame timeout): zero duplicate timer fires
    await act(async () => vi.advanceTimersByTimeAsync(7500));
    expect(stream).toHaveBeenCalledTimes(4);

    // Scope change resets 503 backoff counter back to step 1 (2000ms)
    rerender({ cameraId: 'camera-b' });
    await act(async () => {});
    expect(stream).toHaveBeenCalledTimes(5);

    await act(async () => vi.advanceTimersByTimeAsync(1999));
    expect(stream).toHaveBeenCalledTimes(5);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(stream).toHaveBeenCalledTimes(6);
  });

  it('retries a silent first connection and stops on explicit denial', async () => {
    const client = new SmartSiteManagementClient('http://localhost:3000');
    const stream = vi
      .spyOn(client, 'streamCameraVideo')
      .mockImplementationOnce(() => new Promise(() => {}))
      .mockRejectedValue(new ApiError('http', 'Denied', 403));
    const { result } = renderHook(() => useScopedCameraMedia({ ...scope, client }));
    await act(async () => vi.advanceTimersByTimeAsync(10000));
    expect(result.current.status).toBe('UNAVAILABLE');
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(stream).toHaveBeenCalledTimes(2);
    await act(async () => vi.advanceTimersByTimeAsync(30000));
    expect(stream).toHaveBeenCalledTimes(2);
    expect(result.current.errorStatus).toBe(403);
  });
  it('retains UNAVAILABLE and startup no-image cause across visibility resume after first-frame deadline, while explicit retry or new camera resets to CONNECTING', async () => {
    const client = new SmartSiteManagementClient('http://localhost:3000');
    vi.spyOn(client, 'streamCameraVideo').mockImplementation(() => new Promise(() => {}));

    const renderedStatuses: string[] = [];
    const { result, rerender } = renderHook(
      ({ cameraId }) => {
        const media = useScopedCameraMedia({ ...scope, client, cameraId });
        renderedStatuses.push(media.status);
        return media;
      },
      { initialProps: { cameraId: 'camera-a' } },
    );

    await act(async () => vi.advanceTimersByTimeAsync(10000));
    expect(result.current.status).toBe('UNAVAILABLE');
    expect(result.current.error).toContain('fresh video frame');

    visibility(true);
    renderedStatuses.length = 0;
    visibility(false);

    expect(renderedStatuses).not.toContain('CONNECTING');
    expect(result.current.status).toBe('UNAVAILABLE');
    expect(result.current.error).toContain('fresh video frame');

    // Visibility resumes after backoff. Do not duplicate the in-flight attempt.
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    act(() => result.current.retry());
    expect(result.current.status).toBe('UNAVAILABLE');
    await act(async () => vi.advanceTimersByTimeAsync(10000));
    expect(result.current.status).toBe('UNAVAILABLE');
    act(() => result.current.retry());
    expect(result.current.status).toBe('CONNECTING');
    expect(result.current.error).toBeNull();

    // Switching to another camera also resets cleanly to CONNECTING.
    await act(async () => vi.advanceTimersByTimeAsync(10000));
    expect(result.current.status).toBe('UNAVAILABLE');
    rerender({ cameraId: 'camera-b' });
    expect(result.current.status).toBe('CONNECTING');
    expect(result.current.error).toBeNull();
  });

  it.each([
    [
      '503 unavailable',
      () => Promise.reject(new ApiError('http', 'Source unavailable', 503)),
      'UNAVAILABLE',
      503,
    ],
    ['EOF disconnect', () => Promise.resolve(), 'UNAVAILABLE', null],
    ['403 halted', () => Promise.reject(new ApiError('http', 'Access denied', 403)), 'HALTED', 403],
  ] as const)(
    'never flashes CONNECTING on synchronous visibility resume after %s on the same scope',
    async (_label, firstAttempt, expectedStatus, expectedErrorStatus) => {
      const client = new SmartSiteManagementClient('http://localhost:3000');
      let calls = 0;
      vi.spyOn(client, 'streamCameraVideo').mockImplementation(() => {
        calls += 1;
        if (calls === 1) return firstAttempt();
        return new Promise(() => {});
      });

      const renderedStatuses: string[] = [];
      const { result } = renderHook(() => {
        const media = useScopedCameraMedia({ ...scope, client });
        renderedStatuses.push(media.status);
        return media;
      });

      await act(async () => {});
      expect(result.current.status).toBe(expectedStatus);
      expect(result.current.errorStatus).toBe(expectedErrorStatus);

      visibility(true);
      renderedStatuses.length = 0;
      visibility(false);

      expect(renderedStatuses).not.toContain('CONNECTING');
      expect(result.current.status).toBe(expectedStatus);
      expect(result.current.errorStatus).toBe(expectedErrorStatus);
      expect(result.current.image).toBeNull();
    },
  );

  it('recovers via manual retry after a post-LIVE decode failure and prevents an armed 2s stall timer from overwriting UNAVAILABLE', async () => {
    let failNextDecode = false;
    class ControlledDecodeImage {
      src = '';
      naturalWidth = 640;
      naturalHeight = 480;
      decode() {
        if (failNextDecode) {
          return Promise.reject(new Error('Corrupted JPEG payload'));
        }
        return Promise.resolve();
      }
    }
    globalThis.Image = ControlledDecodeImage as unknown as typeof Image;

    const client = new SmartSiteManagementClient('http://localhost:3000');
    const handlers: Array<(frame: CameraMediaFrame) => void> = [];
    const signals: AbortSignal[] = [];
    const stream = vi
      .spyOn(client, 'streamCameraVideo')
      .mockImplementation((_token, _site, _camera, onFrame, options) => {
        handlers.push(onFrame);
        signals.push(options!.signal!);
        return new Promise(() => {});
      });

    const { result } = renderHook(() => useScopedCameraMedia({ ...scope, client }));

    // 1. Initial valid frame commits LIVE and arms the 2s stall timer.
    await act(async () => {
      handlers[0]!(createFreshFrame({ sequenceNumber: '1' }));
    });
    expect(result.current.status).toBe('LIVE');
    expect(result.current.image).not.toBeNull();

    // 2. 500ms later (while stall timer still has 1500ms left), next frame fails decode.
    await act(async () => vi.advanceTimersByTimeAsync(500));
    failNextDecode = true;
    await act(async () => {
      handlers[0]!(createFreshFrame({ sequenceNumber: '2' }));
    });
    expect(result.current.status).toBe('UNAVAILABLE');
    expect(result.current.error).toContain('Corrupted JPEG payload');
    expect(result.current.image).toBeNull();
    expect(result.current.frame).toBeNull();
    expect(signals[0]?.aborted).toBe(true);

    // 3. Advancing past the prior 2s stall deadline must NOT overwrite UNAVAILABLE with STALLED.
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(result.current.status).toBe('UNAVAILABLE');
    expect(result.current.error).toContain('Corrupted JPEG payload');
    expect(stream).toHaveBeenCalledTimes(1);

    // 4. Explicit manual retry starts a new stream and recovers to LIVE on fresh frame.
    failNextDecode = false;
    act(() => result.current.retry());
    expect(stream).toHaveBeenCalledTimes(2);
    expect(result.current.status).toBe('CONNECTING');
    expect(result.current.error).toBeNull();

    await act(async () => {
      handlers[1]!(createFreshFrame({ sequenceNumber: '3' }));
    });
    expect(result.current.status).toBe('LIVE');
    expect(result.current.image).not.toBeNull();
    expect(result.current.frame?.sequenceNumber).toBe('3');
  });

  it('retries promptly at 1500ms instead of 8000ms when an in-flight startup attempt gets 503 after startupUplinkReady turns true', async () => {
    const client = new SmartSiteManagementClient('http://localhost:3000');
    let rejectAttempt3: ((err: Error) => void) | undefined;
    let attempt4OnFrame: ((frame: CameraMediaFrame) => void) | undefined;
    let calls = 0;

    const stream = vi
      .spyOn(client, 'streamCameraVideo')
      .mockImplementation((_token, _siteId, _cameraId, onFrame) => {
        calls += 1;
        if (calls <= 2) {
          return Promise.reject(new ApiError('http', 'Camera video stream unavailable.', 503));
        }
        if (calls === 3) {
          return new Promise<void>((_resolve, reject) => {
            rejectAttempt3 = reject;
          });
        }
        attempt4OnFrame = onFrame;
        return new Promise(() => {});
      });

    const { result, rerender } = renderHook(
      ({ startupUplinkReady }) =>
        useScopedCameraMedia({
          ...scope,
          client,
          overlayMetadataVersion: 2,
          startupUplinkReady,
        }),
      { initialProps: { startupUplinkReady: false } },
    );

    // Attempt 1 -> 503 (2000ms), Attempt 2 -> 503 (4000ms), Attempt 3 starts in-flight.
    await act(async () => {});
    expect(stream).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(stream).toHaveBeenCalledTimes(2);
    await act(async () => vi.advanceTimersByTimeAsync(4000));
    expect(stream).toHaveBeenCalledTimes(3);

    // Uplink WSS becomes ready while Attempt 3 is in-flight: must NOT abort/duplicate Attempt 3.
    rerender({ startupUplinkReady: true });
    expect(stream).toHaveBeenCalledTimes(3);

    // Attempt 3 fails with 503 after uplink ready: must retry in 1500ms (NOT 8000ms) while keeping UNAVAILABLE.
    await act(async () => {
      rejectAttempt3!(new ApiError('http', 'Camera video stream unavailable.', 503));
    });
    expect(result.current.status).toBe('UNAVAILABLE');
    expect(result.current.errorStatus).toBe(503);

    await act(async () => vi.advanceTimersByTimeAsync(1499));
    expect(stream).toHaveBeenCalledTimes(3);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(stream).toHaveBeenCalledTimes(4);
    expect(result.current.status).toBe('UNAVAILABLE');

    await act(async () => {
      attempt4OnFrame!(createFreshFrame());
    });
    expect(result.current.status).toBe('LIVE');
    expect(result.current.errorStatus).toBeNull();
  });

  it('wakes a sleeping 8000ms 503 backoff once on startupUplinkReady with >=1500ms spacing, bounds warmup retries to 4, escalates back to 503 backoff, and ignores flapping', async () => {
    const client = new SmartSiteManagementClient('http://localhost:3000');
    const stream = vi
      .spyOn(client, 'streamCameraVideo')
      .mockRejectedValue(new ApiError('http', 'Camera video stream unavailable.', 503));

    const { rerender } = renderHook(
      ({ startupUplinkReady }) => useScopedCameraMedia({ ...scope, client, startupUplinkReady }),
      { initialProps: { startupUplinkReady: false } },
    );

    // Pre-ready: 503 #1 (2000ms), 503 #2 (4000ms), 503 #3 arms 8000ms timer.
    await act(async () => {});
    expect(stream).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(stream).toHaveBeenCalledTimes(2);
    await act(async () => vi.advanceTimersByTimeAsync(4000));
    expect(stream).toHaveBeenCalledTimes(3);

    // 500ms into the 8000ms cooldown, uplink WSS becomes ready -> must respect 1500ms spacing (fires at +1000ms, NOT immediately and NOT +7500ms).
    await act(async () => vi.advanceTimersByTimeAsync(500));
    rerender({ startupUplinkReady: true });
    expect(stream).toHaveBeenCalledTimes(3);

    await act(async () => vi.advanceTimersByTimeAsync(999));
    expect(stream).toHaveBeenCalledTimes(3);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(stream).toHaveBeenCalledTimes(4);

    // Bounded warmup budget: attempts 4, 5, 6, 7 each schedule 1500ms (4 prompt retries total).
    for (const expectedCallsBefore of [4, 5, 6, 7] as const) {
      await act(async () => vi.advanceTimersByTimeAsync(1499));
      expect(stream).toHaveBeenCalledTimes(expectedCallsBefore);
      await act(async () => vi.advanceTimersByTimeAsync(1));
      expect(stream).toHaveBeenCalledTimes(expectedCallsBefore + 1);
    }

    // Attempt 8 exhausts the 4-retry warmup budget and escalates back into standard 503 backoff (15000ms cap).
    // Flapping startupUplinkReady false -> true MUST NOT re-wake or reset the warmup budget.
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    rerender({ startupUplinkReady: false });
    rerender({ startupUplinkReady: true });
    expect(stream).toHaveBeenCalledTimes(8);

    await act(async () => vi.advanceTimersByTimeAsync(12999));
    expect(stream).toHaveBeenCalledTimes(8);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(stream).toHaveBeenCalledTimes(9);
  });

  it('never applies startup warmup after first LIVE frame, never bypasses 401/403/429/first-frame-timeout, and cancels wake timers on scope switch or hidden tab', async () => {
    // (a) Post-LIVE 503 uses standard [2000, 4000, 8000, 15000] even while startupUplinkReady=true.
    const clientLive = new SmartSiteManagementClient('http://localhost:3000');
    let onFrame1: ((frame: CameraMediaFrame) => void) | undefined;
    let resolve1: (() => void) | undefined;
    let liveCalls = 0;
    const liveStream = vi
      .spyOn(clientLive, 'streamCameraVideo')
      .mockImplementation((_t, _s, _c, onFrame) => {
        liveCalls += 1;
        if (liveCalls === 1) {
          onFrame1 = onFrame;
          return new Promise<void>((resolve) => {
            resolve1 = resolve;
          });
        }
        return Promise.reject(new ApiError('http', 'Camera unavailable', 503));
      });

    const liveHook = renderHook(() =>
      useScopedCameraMedia({ ...scope, client: clientLive, startupUplinkReady: true }),
    );
    await act(async () => {
      onFrame1!(createFreshFrame());
    });
    expect(liveHook.result.current.status).toBe('LIVE');
    await act(async () => {
      resolve1!();
    });
    // EOF -> 1000ms -> Attempt 2 fails 503 (2000ms) -> Attempt 3 fails 503 (4000ms) -> Attempt 4 fails 503 (8000ms, NOT 1500ms).
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(liveStream).toHaveBeenCalledTimes(2);
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(liveStream).toHaveBeenCalledTimes(3);
    await act(async () => vi.advanceTimersByTimeAsync(4000));
    expect(liveStream).toHaveBeenCalledTimes(4);
    await act(async () => vi.advanceTimersByTimeAsync(7999));
    expect(liveStream).toHaveBeenCalledTimes(4);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(liveStream).toHaveBeenCalledTimes(5);
    liveHook.unmount();

    // (b) 403 HALTED and 429 Retry-After are NEVER woken by startupUplinkReady.
    const client403 = new SmartSiteManagementClient('http://localhost:3000');
    const stream403 = vi
      .spyOn(client403, 'streamCameraVideo')
      .mockRejectedValue(new ApiError('http', 'Forbidden', 403));
    const hook403 = renderHook(
      ({ startupUplinkReady }) =>
        useScopedCameraMedia({ ...scope, client: client403, startupUplinkReady }),
      { initialProps: { startupUplinkReady: false } },
    );
    await act(async () => {});
    hook403.rerender({ startupUplinkReady: true });
    await act(async () => vi.advanceTimersByTimeAsync(10000));
    expect(stream403).toHaveBeenCalledTimes(1);
    expect(hook403.result.current.status).toBe('HALTED');
    hook403.unmount();

    const client429 = new SmartSiteManagementClient('http://localhost:3000');
    const stream429 = vi
      .spyOn(client429, 'streamCameraVideo')
      .mockRejectedValueOnce(new ApiError('http', 'Rate limited', 429, undefined, 10))
      .mockImplementation(() => new Promise(() => {}));
    const hook429 = renderHook(
      ({ startupUplinkReady }) =>
        useScopedCameraMedia({ ...scope, client: client429, startupUplinkReady }),
      { initialProps: { startupUplinkReady: false } },
    );
    await act(async () => {});
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    hook429.rerender({ startupUplinkReady: true });
    await act(async () => vi.advanceTimersByTimeAsync(7999));
    expect(stream429).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(stream429).toHaveBeenCalledTimes(2);
    hook429.unmount();

    // (c) Uplink readiness cannot shorten the silent handshake backoff.
    const clientTimeout = new SmartSiteManagementClient('http://localhost:3000');
    const streamTimeout = vi
      .spyOn(clientTimeout, 'streamCameraVideo')
      .mockImplementation(() => new Promise(() => {}));
    const hookTimeout = renderHook(
      ({ startupUplinkReady }) =>
        useScopedCameraMedia({ ...scope, client: clientTimeout, startupUplinkReady }),
      { initialProps: { startupUplinkReady: false } },
    );
    await act(async () => vi.advanceTimersByTimeAsync(10000));
    expect(hookTimeout.result.current.status).toBe('UNAVAILABLE');
    hookTimeout.rerender({ startupUplinkReady: true });
    await act(async () => vi.advanceTimersByTimeAsync(1999));
    expect(streamTimeout).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(streamTimeout).toHaveBeenCalledTimes(2);
    hookTimeout.unmount();

    // (d) Camera switch cancels pending shortened wake timer and never resurrects camera-a.
    const clientSwitch = new SmartSiteManagementClient('http://localhost:3000');
    const requestedCameras: string[] = [];
    vi.spyOn(clientSwitch, 'streamCameraVideo').mockImplementation((_t, _s, cameraId) => {
      requestedCameras.push(cameraId);
      if (cameraId === 'camera-a') {
        return Promise.reject(new ApiError('http', 'Unavailable', 503));
      }
      return new Promise(() => {});
    });
    const hookSwitch = renderHook(
      ({ cameraId, startupUplinkReady }) =>
        useScopedCameraMedia({ ...scope, client: clientSwitch, cameraId, startupUplinkReady }),
      { initialProps: { cameraId: 'camera-a', startupUplinkReady: false } },
    );
    await act(async () => {});
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    await act(async () => vi.advanceTimersByTimeAsync(4000));
    expect(requestedCameras).toEqual(['camera-a', 'camera-a', 'camera-a']);

    // Arm shortened wake timer (+1000ms left), then switch to camera-b before it fires.
    await act(async () => vi.advanceTimersByTimeAsync(500));
    hookSwitch.rerender({ cameraId: 'camera-a', startupUplinkReady: true });
    hookSwitch.rerender({ cameraId: 'camera-b', startupUplinkReady: false });
    await act(async () => vi.advanceTimersByTimeAsync(5000));
    expect(requestedCameras).toEqual(['camera-a', 'camera-a', 'camera-a', 'camera-b']);
    hookSwitch.unmount();

    // (e) Hidden tab never starts a stream on startupUplinkReady flip; resumes once when visible.
    const clientHidden = new SmartSiteManagementClient('http://localhost:3000');
    const streamHidden = vi
      .spyOn(clientHidden, 'streamCameraVideo')
      .mockRejectedValueOnce(new ApiError('http', 'Unavailable', 503))
      .mockRejectedValueOnce(new ApiError('http', 'Unavailable', 503))
      .mockRejectedValueOnce(new ApiError('http', 'Unavailable', 503))
      .mockImplementation(() => new Promise(() => {}));
    const hookHidden = renderHook(
      ({ startupUplinkReady }) =>
        useScopedCameraMedia({ ...scope, client: clientHidden, startupUplinkReady }),
      { initialProps: { startupUplinkReady: false } },
    );
    await act(async () => {});
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    await act(async () => vi.advanceTimersByTimeAsync(4000));
    expect(streamHidden).toHaveBeenCalledTimes(3);

    visibility(true);
    await act(async () => vi.advanceTimersByTimeAsync(500));
    hookHidden.rerender({ startupUplinkReady: true });
    await act(async () => vi.advanceTimersByTimeAsync(3000));
    expect(streamHidden).toHaveBeenCalledTimes(3);
    visibility(false);
    expect(streamHidden).toHaveBeenCalledTimes(4);
    hookHidden.unmount();
  });

  it('prevents escalated 503 backoff bypass after startup warmup exhaustion when startupUplinkReady started true (visibility, enabled toggle, and WSS flap)', async () => {
    const client = new SmartSiteManagementClient('http://localhost:3000');
    const stream = vi
      .spyOn(client, 'streamCameraVideo')
      .mockRejectedValue(new ApiError('http', 'Camera video stream unavailable.', 503));

    const { rerender, unmount } = renderHook(
      ({ startupUplinkReady, enabled }) =>
        useScopedCameraMedia({ ...scope, client, startupUplinkReady, enabled }),
      { initialProps: { startupUplinkReady: true, enabled: true } },
    );

    // Mounted with startupUplinkReady=true: 4 warmup retries at 1500ms each (attempts 1..4 -> calls 2..5).
    await act(async () => {});
    expect(stream).toHaveBeenCalledTimes(1);
    for (const expectedCallsBefore of [1, 2, 3, 4] as const) {
      await act(async () => vi.advanceTimersByTimeAsync(1499));
      expect(stream).toHaveBeenCalledTimes(expectedCallsBefore);
      await act(async () => vi.advanceTimersByTimeAsync(1));
      expect(stream).toHaveBeenCalledTimes(expectedCallsBefore + 1);
    }

    // Attempt 5 exhausts warmup -> escalates to standard REPEATED_503_BACKOFF_MS: 2000ms -> 4000ms -> 8000ms -> 15000ms.
    await act(async () => vi.advanceTimersByTimeAsync(1999));
    expect(stream).toHaveBeenCalledTimes(5);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(stream).toHaveBeenCalledTimes(6); // 2nd escalated -> 4000ms

    await act(async () => vi.advanceTimersByTimeAsync(3999));
    expect(stream).toHaveBeenCalledTimes(6);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(stream).toHaveBeenCalledTimes(7); // 3rd escalated -> 8000ms

    // 2000ms into the 8000ms escalated cooldown: visibility toggle, enabled toggle, and WSS flap MUST NOT wake early!
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    visibility(true);
    visibility(false);
    rerender({ startupUplinkReady: true, enabled: false });
    rerender({ startupUplinkReady: true, enabled: true });
    rerender({ startupUplinkReady: false, enabled: true });
    rerender({ startupUplinkReady: true, enabled: true });
    expect(stream).toHaveBeenCalledTimes(7);

    // Remaining 6000ms must be preserved intact.
    await act(async () => vi.advanceTimersByTimeAsync(5999));
    expect(stream).toHaveBeenCalledTimes(7);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(stream).toHaveBeenCalledTimes(8); // 4th escalated -> 15000ms

    await act(async () => vi.advanceTimersByTimeAsync(14999));
    expect(stream).toHaveBeenCalledTimes(8);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(stream).toHaveBeenCalledTimes(9);
    unmount();
  });

  it('wakes immediately when remainingDelayMs is 0 without flashing CONNECTING, honors hidden pre-floor spacing, cancels on manual retry/unmount, isolates 401/headerless-429/network errors, and works under StrictMode', async () => {
    // (1) remainingDelayMs === 0: flipping startupUplinkReady after >=1500ms into an 8000ms cooldown wakes immediately and stays UNAVAILABLE.
    const clientImm = new SmartSiteManagementClient('http://localhost:3000');
    const streamImm = vi
      .spyOn(clientImm, 'streamCameraVideo')
      .mockRejectedValueOnce(new ApiError('http', 'Unavailable', 503))
      .mockRejectedValueOnce(new ApiError('http', 'Unavailable', 503))
      .mockRejectedValueOnce(new ApiError('http', 'Unavailable', 503))
      .mockImplementation(() => new Promise(() => {}));
    const statusesImm: string[] = [];
    const hookImm = renderHook(
      ({ startupUplinkReady }) => {
        const media = useScopedCameraMedia({ ...scope, client: clientImm, startupUplinkReady });
        statusesImm.push(media.status);
        return media;
      },
      { initialProps: { startupUplinkReady: false } },
    );
    await act(async () => {});
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    await act(async () => vi.advanceTimersByTimeAsync(4000));
    expect(streamImm).toHaveBeenCalledTimes(3);

    await act(async () => vi.advanceTimersByTimeAsync(2500));
    statusesImm.length = 0;
    hookImm.rerender({ startupUplinkReady: true });
    expect(streamImm).toHaveBeenCalledTimes(4);
    expect(statusesImm).not.toContain('CONNECTING');
    expect(hookImm.result.current.status).toBe('UNAVAILABLE');
    hookImm.unmount();

    // (2) Hidden tab wakes before 1500ms floor -> visible resume waits exact remaining spacing without burst.
    const clientPreFloor = new SmartSiteManagementClient('http://localhost:3000');
    const streamPreFloor = vi
      .spyOn(clientPreFloor, 'streamCameraVideo')
      .mockRejectedValueOnce(new ApiError('http', 'Unavailable', 503))
      .mockRejectedValueOnce(new ApiError('http', 'Unavailable', 503))
      .mockRejectedValueOnce(new ApiError('http', 'Unavailable', 503))
      .mockImplementation(() => new Promise(() => {}));
    const hookPreFloor = renderHook(
      ({ startupUplinkReady }) =>
        useScopedCameraMedia({ ...scope, client: clientPreFloor, startupUplinkReady }),
      { initialProps: { startupUplinkReady: false } },
    );
    await act(async () => {});
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    await act(async () => vi.advanceTimersByTimeAsync(4000));
    visibility(true);
    await act(async () => vi.advanceTimersByTimeAsync(400));
    hookPreFloor.rerender({ startupUplinkReady: true });
    await act(async () => vi.advanceTimersByTimeAsync(300)); // total 700ms since 503 #3 -> 800ms left
    visibility(false);
    expect(streamPreFloor).toHaveBeenCalledTimes(3);
    await act(async () => vi.advanceTimersByTimeAsync(799));
    expect(streamPreFloor).toHaveBeenCalledTimes(3);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(streamPreFloor).toHaveBeenCalledTimes(4);
    hookPreFloor.unmount();

    // (3) Manual retry racing with pending shortened wake timer + unmount during pending wake timer.
    const clientRace = new SmartSiteManagementClient('http://localhost:3000');
    const streamRace = vi
      .spyOn(clientRace, 'streamCameraVideo')
      .mockRejectedValueOnce(new ApiError('http', 'Unavailable', 503))
      .mockRejectedValueOnce(new ApiError('http', 'Unavailable', 503))
      .mockRejectedValueOnce(new ApiError('http', 'Unavailable', 503))
      .mockImplementation(() => new Promise(() => {}));
    const hookRace = renderHook(
      ({ startupUplinkReady }) =>
        useScopedCameraMedia({ ...scope, client: clientRace, startupUplinkReady }),
      { initialProps: { startupUplinkReady: false } },
    );
    await act(async () => {});
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    await act(async () => vi.advanceTimersByTimeAsync(4000));
    await act(async () => vi.advanceTimersByTimeAsync(500));
    hookRace.rerender({ startupUplinkReady: true }); // shortened timer armed for +1000ms
    act(() => hookRace.result.current.retry());
    expect(streamRace).toHaveBeenCalledTimes(4);
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(streamRace).toHaveBeenCalledTimes(4); // zero duplicate timer fire
    hookRace.unmount();

    const clientUnmount = new SmartSiteManagementClient('http://localhost:3000');
    const streamUnmount = vi
      .spyOn(clientUnmount, 'streamCameraVideo')
      .mockRejectedValue(new ApiError('http', 'Unavailable', 503));
    const hookUnmount = renderHook(
      ({ startupUplinkReady }) =>
        useScopedCameraMedia({ ...scope, client: clientUnmount, startupUplinkReady }),
      { initialProps: { startupUplinkReady: false } },
    );
    await act(async () => {});
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    await act(async () => vi.advanceTimersByTimeAsync(4000));
    await act(async () => vi.advanceTimersByTimeAsync(500));
    hookUnmount.rerender({ startupUplinkReady: true });
    hookUnmount.unmount();
    await act(async () => vi.advanceTimersByTimeAsync(10000));
    expect(streamUnmount).toHaveBeenCalledTimes(3);

    // (4) 401 HALT, headerless 429 strictRetryAt, and network error are never woken by startupUplinkReady.
    const client401 = new SmartSiteManagementClient('http://localhost:3000');
    const stream401 = vi
      .spyOn(client401, 'streamCameraVideo')
      .mockRejectedValue(new ApiError('http', 'Unauthorized', 401));
    const hook401 = renderHook(
      ({ startupUplinkReady }) =>
        useScopedCameraMedia({ ...scope, client: client401, startupUplinkReady }),
      { initialProps: { startupUplinkReady: false } },
    );
    await act(async () => {});
    hook401.rerender({ startupUplinkReady: true });
    await act(async () => vi.advanceTimersByTimeAsync(10000));
    expect(stream401).toHaveBeenCalledTimes(1);
    expect(hook401.result.current.status).toBe('HALTED');
    hook401.unmount();

    const clientHeaderless429 = new SmartSiteManagementClient('http://localhost:3000');
    const streamHeaderless429 = vi
      .spyOn(clientHeaderless429, 'streamCameraVideo')
      .mockRejectedValueOnce(new ApiError('http', 'Viewer cap', 429))
      .mockRejectedValueOnce(new ApiError('http', 'Viewer cap', 429))
      .mockImplementation(() => new Promise(() => {}));
    const hookHeaderless429 = renderHook(
      ({ startupUplinkReady }) =>
        useScopedCameraMedia({ ...scope, client: clientHeaderless429, startupUplinkReady }),
      { initialProps: { startupUplinkReady: false } },
    );
    await act(async () => {});
    await act(async () => vi.advanceTimersByTimeAsync(2000)); // 2nd headerless 429 -> 4000ms strictRetryAt
    await act(async () => vi.advanceTimersByTimeAsync(1500));
    hookHeaderless429.rerender({ startupUplinkReady: true });
    await act(async () => vi.advanceTimersByTimeAsync(2499));
    expect(streamHeaderless429).toHaveBeenCalledTimes(2);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(streamHeaderless429).toHaveBeenCalledTimes(3);
    hookHeaderless429.unmount();

    const clientNet = new SmartSiteManagementClient('http://localhost:3000');
    const streamNet = vi
      .spyOn(clientNet, 'streamCameraVideo')
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockImplementation(() => new Promise(() => {}));
    const hookNet = renderHook(
      ({ startupUplinkReady }) =>
        useScopedCameraMedia({ ...scope, client: clientNet, startupUplinkReady }),
      { initialProps: { startupUplinkReady: false } },
    );
    await act(async () => {});
    await act(async () => vi.advanceTimersByTimeAsync(500));
    hookNet.rerender({ startupUplinkReady: true });
    await act(async () => vi.advanceTimersByTimeAsync(1499));
    expect(streamNet).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(streamNet).toHaveBeenCalledTimes(2);
    hookNet.unmount();

    // (5) React.StrictMode double-invoke preserves bounded 1500ms wake and single retry.
    const clientStrict = new SmartSiteManagementClient('http://localhost:3000');
    let strictAttempt = 0;
    const streamStrict = vi
      .spyOn(clientStrict, 'streamCameraVideo')
      .mockImplementation((_t, _s, _c, _onFrame, options) => {
        if (options?.signal?.aborted) {
          return Promise.reject(new ApiError('cancelled', 'Aborted'));
        }
        strictAttempt += 1;
        return Promise.reject(new ApiError('http', 'Unavailable', 503));
      });
    const hookStrict = renderHook(
      ({ startupUplinkReady }) =>
        useScopedCameraMedia({ ...scope, client: clientStrict, startupUplinkReady }),
      {
        initialProps: { startupUplinkReady: false },
        wrapper: ({ children }) => createElement(StrictMode, null, children),
      },
    );
    await act(async () => {});
    const callsAfter1 = streamStrict.mock.calls.length;
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    await act(async () => vi.advanceTimersByTimeAsync(4000));
    const callsAfter3 = streamStrict.mock.calls.length;
    expect(strictAttempt).toBeGreaterThanOrEqual(3);
    expect(callsAfter3).toBeGreaterThan(callsAfter1);
    await act(async () => vi.advanceTimersByTimeAsync(500));
    hookStrict.rerender({ startupUplinkReady: true });
    await act(async () => vi.advanceTimersByTimeAsync(999));
    expect(streamStrict.mock.calls.length).toBe(callsAfter3);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(streamStrict.mock.calls.length).toBe(callsAfter3 + 1);
    hookStrict.unmount();
  });

  it('recycles a post-LIVE stream that stalls silently during AI outage and recovers automatically with bounded backoff without HTTP fallback', async () => {
    const client = new SmartSiteManagementClient('http://localhost:3000');
    const handlers: Array<(frame: CameraMediaFrame) => void> = [];
    const signals: AbortSignal[] = [];
    const observedTransports: Array<string | undefined> = [];
    const observedVersions: Array<number | undefined> = [];
    const stream = vi
      .spyOn(client, 'streamCameraVideo')
      .mockImplementation((_token, _siteId, _cameraId, onFrame, options) => {
        handlers.push(onFrame);
        signals.push(options!.signal!);
        observedTransports.push(options?.transport);
        observedVersions.push(options?.overlayMetadataVersion);
        return new Promise(() => {});
      });

    const { result, unmount } = renderHook(() =>
      useScopedCameraMedia({ ...scope, client, overlayMetadataVersion: 2 }),
    );
    expect(stream).toHaveBeenCalledTimes(1);
    expect(signals[0]?.aborted).toBe(false);

    // Deliver initial valid frame -> LIVE.
    await act(async () => {
      handlers[0]!(
        createFreshFrame({
          sequenceNumber: '1',
          sessionId: '00000000-0000-4000-8000-000000000001',
        }),
      );
    });
    expect(result.current.status).toBe('LIVE');

    // Silent AI outage: no more frames arrive on open stream.
    // After 2000ms -> STALLED while keeping the stream open for transient in-place recovery.
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(result.current.status).toBe('STALLED');
    expect(signals[0]?.aborted).toBe(false);
    expect(stream).toHaveBeenCalledTimes(1);

    // Still open through +3999ms after entering STALLED; at +4000ms recycles hung stream -> UNAVAILABLE + 1000ms backoff.
    await act(async () => vi.advanceTimersByTimeAsync(3999));
    expect(result.current.status).toBe('STALLED');
    expect(signals[0]?.aborted).toBe(false);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(signals[0]?.aborted).toBe(true);
    expect(result.current.status).toBe('UNAVAILABLE');
    expect(result.current.error).toContain('fresh video frame');
    expect(stream).toHaveBeenCalledTimes(1);

    // Bounded backoff #1: 1000ms -> starts WebSocket attempt #2 (no HTTP fallback).
    await act(async () => vi.advanceTimersByTimeAsync(999));
    expect(stream).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(stream).toHaveBeenCalledTimes(2);
    expect(observedTransports).toEqual(['websocket', 'websocket']);
    expect(observedVersions).toEqual([2, 2]);

    // Attempt #2 also stalls for 6000ms without a fresh frame -> 2000ms backoff #2.
    await act(async () => vi.advanceTimersByTimeAsync(6000));
    expect(signals[1]?.aborted).toBe(true);
    expect(result.current.status).toBe('UNAVAILABLE');
    await act(async () => vi.advanceTimersByTimeAsync(1999));
    expect(stream).toHaveBeenCalledTimes(2);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(stream).toHaveBeenCalledTimes(3);

    // AI recovers on attempt #3 -> LIVE, clears error, and resets post-LIVE timeout backoff.
    await act(async () => {
      handlers[2]!(
        createFreshFrame({
          sequenceNumber: '2',
          sessionId: '00000000-0000-4000-8000-000000000002',
        }),
      );
    });
    expect(result.current.status).toBe('LIVE');
    expect(result.current.error).toBeNull();

    // Subsequent outage starts back at 1000ms backoff (not 4000ms).
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(result.current.status).toBe('STALLED');
    await act(async () => vi.advanceTimersByTimeAsync(4000));
    expect(signals[2]?.aborted).toBe(true);
    expect(result.current.status).toBe('UNAVAILABLE');
    await act(async () => vi.advanceTimersByTimeAsync(999));
    expect(stream).toHaveBeenCalledTimes(3);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(stream).toHaveBeenCalledTimes(4);
    expect(observedTransports).toEqual(['websocket', 'websocket', 'websocket', 'websocket']);
    expect(observedVersions).toEqual([2, 2, 2, 2]);
    unmount();
  });

  it('preserves post-LIVE deadline backoff across visibility resume, allows manual retry, halts on 403, and resets on camera switch', async () => {
    const client = new SmartSiteManagementClient('http://localhost:3000');
    let attempt = 0;
    let resolveAttempt1: (() => void) | undefined;
    let rejectAttempt4: ((err: Error) => void) | undefined;
    const handlers: Array<(frame: CameraMediaFrame) => void> = [];
    const signals: AbortSignal[] = [];

    const stream = vi
      .spyOn(client, 'streamCameraVideo')
      .mockImplementation((_token, _siteId, _cameraId, onFrame, options) => {
        attempt += 1;
        handlers.push(onFrame);
        signals.push(options!.signal!);
        if (attempt === 1) {
          return new Promise<void>((resolve) => {
            resolveAttempt1 = resolve;
          });
        }
        if (attempt === 4) {
          return new Promise<void>((_resolve, reject) => {
            rejectAttempt4 = reject;
          });
        }
        return new Promise(() => {});
      });

    const renderedStatuses: string[] = [];
    const { result, rerender, unmount } = renderHook(
      ({ cameraId }) => {
        const media = useScopedCameraMedia({
          ...scope,
          client,
          cameraId,
          overlayMetadataVersion: 2,
        });
        renderedStatuses.push(media.status);
        return media;
      },
      { initialProps: { cameraId: 'camera-a' } },
    );

    // Establish LIVE state on camera-a, then disconnect with EOF -> 1000ms reconnect.
    await act(async () => {
      handlers[0]!(createFreshFrame({ sequenceNumber: '1' }));
    });
    expect(result.current.status).toBe('LIVE');
    await act(async () => {
      resolveAttempt1!();
    });
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(stream).toHaveBeenCalledTimes(2);

    // Attempt #2 hangs 6000ms during AI restart -> aborts & schedules 1000ms backoff.
    await act(async () => vi.advanceTimersByTimeAsync(6000));
    expect(signals[1]?.aborted).toBe(true);
    expect(result.current.status).toBe('UNAVAILABLE');

    // Visibility hide/show during backoff must not flash CONNECTING or burst early.
    await act(async () => vi.advanceTimersByTimeAsync(250));
    visibility(true);
    renderedStatuses.length = 0;
    await act(async () => vi.advanceTimersByTimeAsync(250));
    visibility(false);
    expect(renderedStatuses).not.toContain('CONNECTING');
    expect(stream).toHaveBeenCalledTimes(2);

    await act(async () => vi.advanceTimersByTimeAsync(499));
    expect(stream).toHaveBeenCalledTimes(2);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(stream).toHaveBeenCalledTimes(3);

    // Attempt #3 hangs 6000ms -> schedules 2000ms backoff #2.
    await act(async () => vi.advanceTimersByTimeAsync(6000));
    expect(signals[2]?.aborted).toBe(true);
    expect(result.current.status).toBe('UNAVAILABLE');

    // Manual retry after 1000ms cancels the 2000ms backoff and connects immediately as CONNECTING.
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    act(() => result.current.retry());
    expect(stream).toHaveBeenCalledTimes(4);
    expect(result.current.status).toBe('CONNECTING');

    // Past remaining 1000ms of cancelled backoff: zero duplicate timer fire.
    await act(async () => vi.advanceTimersByTimeAsync(3500));
    expect(stream).toHaveBeenCalledTimes(4);

    // Attempt #4 receives 403 -> permanent HALTED, never retries again.
    await act(async () => {
      rejectAttempt4!(new ApiError('http', 'Forbidden camera access', 403));
    });
    expect(result.current.status).toBe('HALTED');
    expect(result.current.errorStatus).toBe(403);
    await act(async () => vi.advanceTimersByTimeAsync(30000));
    expect(stream).toHaveBeenCalledTimes(4);

    // Switching to camera-b resets policy cleanly to cold-start behavior (first retry after a 2s backoff).
    rerender({ cameraId: 'camera-b' });
    expect(result.current.status).toBe('CONNECTING');
    expect(stream).toHaveBeenCalledTimes(5);
    await act(async () => vi.advanceTimersByTimeAsync(10000));
    expect(signals[4]?.aborted).toBe(true);
    expect(result.current.status).toBe('UNAVAILABLE');
    await act(async () => vi.advanceTimersByTimeAsync(1999));
    expect(stream).toHaveBeenCalledTimes(5);
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(stream).toHaveBeenCalledTimes(6);
    unmount();
  });

  it('clears the stall recovery deadline on in-place frame recovery without reconnecting', async () => {
    const client = new SmartSiteManagementClient('http://localhost:3000');
    const handlers: Array<(frame: CameraMediaFrame) => void> = [];
    const signals: AbortSignal[] = [];

    const stream = vi
      .spyOn(client, 'streamCameraVideo')
      .mockImplementation((_token, _siteId, _cameraId, onFrame, options) => {
        handlers.push(onFrame);
        signals.push(options!.signal!);
        return new Promise(() => {});
      });

    const { result, unmount } = renderHook(() =>
      useScopedCameraMedia({ ...scope, client, overlayMetadataVersion: 2 }),
    );

    await act(async () => {
      handlers[0]!(createFreshFrame({ sequenceNumber: '1' }));
    });
    expect(result.current.status).toBe('LIVE');

    // Stall for 3500ms (< 4000ms deadline), then recover in-place on the same open stream.
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(result.current.status).toBe('STALLED');
    await act(async () => vi.advanceTimersByTimeAsync(3500));
    expect(result.current.status).toBe('STALLED');
    expect(signals[0]?.aborted).toBe(false);

    await act(async () => {
      handlers[0]!(createFreshFrame({ sequenceNumber: '2' }));
    });
    expect(result.current.status).toBe('LIVE');

    // Keep fresh frames arriving past the old 4000ms deadline -> original stream stays alive.
    for (let seq = 3; seq <= 7; seq += 1) {
      await act(async () => vi.advanceTimersByTimeAsync(1500));
      await act(async () => {
        handlers[0]!(createFreshFrame({ sequenceNumber: String(seq) }));
      });
      expect(result.current.status).toBe('LIVE');
      expect(signals[0]?.aborted).toBe(false);
    }

    expect(stream).toHaveBeenCalledTimes(1);
    unmount();
  });
});
