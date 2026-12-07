// @vitest-environment jsdom
import type { CameraMediaFrame } from '@smartsite/contracts/camera-preview';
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
    await act(async () => vi.advanceTimersByTimeAsync(30000));
    expect(stream).toHaveBeenCalledTimes(1);
    act(() => result.current.retry());
    expect(result.current.status).toBe('CONNECTING');
    expect(stream).toHaveBeenCalledTimes(2);
    act(() => result.current.retry());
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

    // Explicit manual retry resets to CONNECTING on the same camera once deadline expired.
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
    ['503 unavailable', () => Promise.reject(new ApiError('http', 'Source unavailable', 503)), 'UNAVAILABLE', 503],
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
});
