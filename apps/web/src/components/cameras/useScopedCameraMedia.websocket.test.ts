// @vitest-environment jsdom
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  SmartSiteManagementClient,
  type CameraPreviewWebSocketLike,
  type CameraVideoStreamOptions,
} from '@smartsite/api-client';
import type { CameraMediaFrame, CameraOverlayV2Frame } from '@smartsite/contracts/camera-preview';
import { useScopedCameraMedia } from './useScopedCameraMedia';

const SITE_ID = '11111111-1111-4111-8111-111111111111';
const CAMERA_A = '22222222-2222-4222-8222-222222222222';
const CAMERA_B = '33333333-3333-4333-8333-333333333333';
const SESSION_1 = '44444444-4444-4444-8444-444444444444';
const BASE_NOW_MS = Date.parse('2026-12-07T02:00:00.000Z');

class FakeGlobalWebSocket implements CameraPreviewWebSocketLike {
  static instances: FakeGlobalWebSocket[] = [];
  readyState = 0;
  binaryType = 'blob';
  readonly sent: string[] = [];
  closeCalls: Array<{ code?: number; reason?: string }> = [];
  private readonly listeners = new Map<string, Set<(event: unknown) => void>>();

  constructor(readonly url: string) {
    FakeGlobalWebSocket.instances.push(this);
  }

  addEventListener(type: string, listener: (event: unknown) => void): void {
    const set = this.listeners.get(type) ?? new Set();
    set.add(listener);
    this.listeners.set(type, set);
  }

  removeEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(code?: number, reason?: string): void {
    this.closeCalls.push({ code, reason });
    this.readyState = 3;
  }

  emit(type: string, event: unknown = {}): void {
    if (type === 'open') this.readyState = 1;
    if (type === 'close') this.readyState = 3;
    for (const listener of [...(this.listeners.get(type) ?? [])]) {
      listener(event);
    }
  }
}

function makeFrame(seq: string, capturedAtMs = BASE_NOW_MS): CameraMediaFrame {
  return {
    type: 'media-frame',
    mediaVersion: 1,
    cameraExternalId: 'zone-cam-1',
    sessionId: SESSION_1,
    sequenceNumber: seq,
    capturedAt: new Date(capturedAtMs).toISOString(),
    width: 640,
    height: 360,
    imageDataUrl: 'data:image/jpeg;base64,/9j/2Q==',
  };
}

function makeOverlayV2(seq: string, capturedAtMs = BASE_NOW_MS): CameraOverlayV2Frame {
  return {
    type: 'overlay-metadata',
    overlayVersion: 2,
    overlayStage: 'TRACKED_ANALYSIS',
    sourceKind: 'LIVE',
    cameraExternalId: 'zone-cam-1',
    sessionId: SESSION_1,
    sequenceNumber: seq,
    capturedAt: new Date(capturedAtMs).toISOString(),
    width: 640,
    height: 360,
    zonePolygons: [],
    detections: [],
    zoneDetections: [],
  };
}

describe('useScopedCameraMedia WebSocket transport opt-in', () => {
  const OriginalImage = globalThis.Image;
  const OriginalWebSocket = globalThis.WebSocket;
  const OriginalFetch = globalThis.fetch;

  beforeEach(() => {
    vi.useFakeTimers();
    FakeGlobalWebSocket.instances = [];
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
    cleanup();
    vi.useRealTimers();
    vi.stubGlobal('Image', OriginalImage);
    vi.stubGlobal('WebSocket', OriginalWebSocket);
    vi.stubGlobal('fetch', OriginalFetch);
    vi.restoreAllMocks();
    Object.defineProperty(document, 'hidden', { value: false, configurable: true });
  });

  it('opts into transport=websocket for overlayMetadataVersion 1 and 2, while preserving default transport when omitted', () => {
    const client = new SmartSiteManagementClient('https://api.smartsite.test');
    const streamSpy = vi
      .spyOn(client, 'streamCameraVideo')
      .mockImplementation(() => new Promise(() => {}));

    const hookV1 = renderHook(() =>
      useScopedCameraMedia({
        client,
        token: 'tok-v1',
        sessionScope: 'sess-1',
        siteId: SITE_ID,
        cameraId: CAMERA_A,
        cameraExternalId: 'zone-cam-1',
        isLive: true,
        enabled: true,
        overlayMetadataVersion: 1,
      }),
    );
    expect(streamSpy.mock.calls[0]?.[4]).toMatchObject({
      transport: 'websocket',
      overlayMetadataVersion: 1,
    });
    hookV1.unmount();

    const hookV2 = renderHook(() =>
      useScopedCameraMedia({
        client,
        token: 'tok-v2',
        sessionScope: 'sess-1',
        siteId: SITE_ID,
        cameraId: CAMERA_A,
        cameraExternalId: 'zone-cam-1',
        isLive: true,
        enabled: true,
        overlayMetadataVersion: 2,
      }),
    );
    expect(streamSpy.mock.calls[1]?.[4]).toMatchObject({
      transport: 'websocket',
      overlayMetadataVersion: 2,
    });
    hookV2.unmount();

    const hookRawOnly = renderHook(() =>
      useScopedCameraMedia({
        client,
        token: 'tok-raw',
        sessionScope: 'sess-1',
        siteId: SITE_ID,
        cameraId: CAMERA_A,
        cameraExternalId: 'zone-cam-1',
        isLive: true,
        enabled: true,
      }),
    );
    expect(streamSpy.mock.calls[2]?.[4]?.transport).toBeUndefined();
    hookRawOnly.unmount();
  });

  it('never falls back to HTTP on WebSocket failures, preserves readable unavailable/retry states, and halts on 401/403', async () => {
    const client = new SmartSiteManagementClient('https://api.smartsite.test');
    const observedOptions: Array<CameraVideoStreamOptions | undefined> = [];
    let attempt = 0;

    vi.spyOn(client, 'streamCameraVideo').mockImplementation((_t, _s, _c, _onFrame, options) => {
      observedOptions.push(options);
      attempt += 1;
      if (attempt === 1) {
        return Promise.reject(new ApiError('network', 'Camera video WebSocket connection error.'));
      }
      if (attempt === 2) {
        return Promise.reject(new ApiError('http', 'Camera video stream unavailable.', 503));
      }
      if (attempt === 3) {
        return Promise.reject(new ApiError('http', 'Camera video stream rate limited.', 429));
      }
      if (attempt === 4) {
        return Promise.resolve(); // EOF
      }
      return Promise.reject(new ApiError('http', 'Forbidden camera video stream.', 403));
    });

    const { result } = renderHook(() =>
      useScopedCameraMedia({
        client,
        token: 'tok-ws',
        sessionScope: 'sess-1',
        siteId: SITE_ID,
        cameraId: CAMERA_A,
        cameraExternalId: 'zone-cam-1',
        isLive: true,
        enabled: true,
        overlayMetadataVersion: 2,
      }),
    );

    // Attempt 1: network error -> UNAVAILABLE, retry after 2000ms
    await act(async () => {});
    expect(result.current.status).toBe('UNAVAILABLE');
    expect(result.current.error).toContain('WebSocket');

    // Attempt 2: 503 -> UNAVAILABLE (status 503), retry after 2000ms
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(result.current.status).toBe('UNAVAILABLE');
    expect(result.current.errorStatus).toBe(503);

    // Attempt 3: 429 -> UNAVAILABLE (status 429), retry after 2000ms
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(result.current.status).toBe('UNAVAILABLE');
    expect(result.current.errorStatus).toBe(429);

    // Attempt 4: EOF -> UNAVAILABLE, retry after 1000ms
    await act(async () => vi.advanceTimersByTimeAsync(2000));
    expect(result.current.status).toBe('UNAVAILABLE');
    expect(result.current.error).toContain('EOF');

    // Attempt 5: 403 -> HALTED permanently
    await act(async () => vi.advanceTimersByTimeAsync(1000));
    expect(result.current.status).toBe('HALTED');
    expect(result.current.errorStatus).toBe(403);

    // Ensure no further retries after 403 HALT
    await act(async () => vi.advanceTimersByTimeAsync(30_000));
    expect(observedOptions).toHaveLength(5);
    // Every single attempt MUST use WebSocket (never HTTP fallback)
    for (const opts of observedOptions) {
      expect(opts?.transport).toBe('websocket');
      expect(opts?.overlayMetadataVersion).toBe(2);
    }
  });

  it('uses real SmartSiteManagementClient over native WebSocket without calling fetch, and closes socket synchronously on navigation/unmount', async () => {
    vi.stubGlobal('WebSocket', FakeGlobalWebSocket);
    const fetchSpy = vi.fn(() => {
      throw new Error('HTTP fetch must not be called for WebSocket preview');
    });
    vi.stubGlobal('fetch', fetchSpy);

    const client = new SmartSiteManagementClient('https://api.smartsite.test');
    const now = () => BASE_NOW_MS;

    const { result, rerender, unmount } = renderHook(
      ({ cameraId }: { cameraId: string }) =>
        useScopedCameraMedia({
          client,
          token: 'bearer-live-token',
          sessionScope: 'sess-live',
          siteId: SITE_ID,
          cameraId,
          cameraExternalId: 'zone-cam-1',
          isLive: true,
          enabled: true,
          overlayMetadataVersion: 2,
          now,
        }),
      { initialProps: { cameraId: CAMERA_A } },
    );

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(FakeGlobalWebSocket.instances).toHaveLength(1);
    const ws1 = FakeGlobalWebSocket.instances[0]!;
    expect(ws1.url).toBe(
      `wss://api.smartsite.test/api/v1/sites/${SITE_ID}/cameras/${CAMERA_A}/video-stream/ws`,
    );
    expect(ws1.url).not.toContain('bearer-live-token');

    await act(async () => {
      ws1.emit('open');
      ws1.emit('message', { data: JSON.stringify({ type: 'ready', metadataVersion: 2 }) });
      await Promise.resolve();
      ws1.emit('message', { data: JSON.stringify(makeFrame('1', BASE_NOW_MS)) });
      ws1.emit('message', { data: JSON.stringify(makeOverlayV2('1', BASE_NOW_MS)) });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(ws1.sent).toEqual([
      JSON.stringify({
        type: 'authenticate',
        accessToken: 'bearer-live-token',
        metadataVersion: 2,
        liveFace: true,
      }),
    ]);
    expect(result.current.status).toBe('LIVE');
    expect(result.current.frame?.sequenceNumber).toBe('1');
    expect(result.current.trackedOverlayMetadata?.sequenceNumber).toBe('1');
    expect(result.current.matchedPresentation?.frame.sequenceNumber).toBe('1');
    expect(result.current.matchedPresentation?.overlayMetadata.sequenceNumber).toBe('1');
    expect(result.current.trackedPresentation?.overlayMetadata.sequenceNumber).toBe('1');
    // A replacement lease can reset sequence numbers while the socket stays open.
    let finishDecode!: () => void;
    const slowDecode = new Promise<void>((resolve) => {
      finishDecode = resolve;
    });
    vi.spyOn(Image.prototype, 'decode').mockReturnValueOnce(slowDecode);
    const replacement = {
      ...makeFrame('1', BASE_NOW_MS),
      sessionId: '12fc004a-1c77-4128-aeda-d40889a647c3',
    };
    await act(async () => {
      ws1.emit('message', { data: JSON.stringify(replacement) });
      await Promise.resolve();
    });
    expect(result.current.frame?.sessionId).toBe(SESSION_1);
    expect(result.current.image).not.toBeNull();
    expect(result.current.trackedPresentation).toBeNull();
    expect(result.current.matchedPresentation).toBeNull();
    await act(async () => {
      finishDecode();
      await slowDecode;
    });
    expect(result.current.frame?.sessionId).toBe(replacement.sessionId);
    expect(result.current.trackedOverlayMetadata).toBeNull();

    // Switch camera (simulating PPE -> Zone navigation): first socket must close immediately!
    rerender({ cameraId: CAMERA_B });
    expect(ws1.closeCalls.length).toBeGreaterThanOrEqual(1);
    expect(FakeGlobalWebSocket.instances).toHaveLength(2);
    const ws2 = FakeGlobalWebSocket.instances[1]!;
    expect(ws2.url).toBe(
      `wss://api.smartsite.test/api/v1/sites/${SITE_ID}/cameras/${CAMERA_B}/video-stream/ws`,
    );

    // Unmount closes second socket immediately
    unmount();
    expect(ws2.closeCalls.length).toBeGreaterThanOrEqual(1);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('refreshes once without logout or session-expired on post-ready 401 with ManagementSession, and halts if refresh rejects', async () => {
    vi.stubGlobal('WebSocket', FakeGlobalWebSocket);
    const fetchSpy = vi.fn(() => {
      throw new Error('HTTP fetch must not be called for WebSocket preview');
    });
    vi.stubGlobal('fetch', fetchSpy);

    const fixedNow = () => BASE_NOW_MS;
    const expiredEvents: Event[] = [];
    const onExpired = (e: Event) => expiredEvents.push(e);
    window.addEventListener('smartsite:session-expired', onExpired);

    try {
      const sessionAbort = new AbortController();
      const refreshAccessToken = vi.fn().mockResolvedValue('refreshed-tok-2');
      const onUnauthorized = vi.fn();
      const sessionClient = new SmartSiteManagementClient('https://api.smartsite.test', {
        signal: sessionAbort.signal,
        getAccessToken: (t) => t,
        refreshAccessToken,
        onUnauthorized,
      });

      const { result, unmount } = renderHook(() =>
        useScopedCameraMedia({
          client: sessionClient,
          token: 'initial-tok-1',
          sessionScope: 'sess-refresh',
          siteId: SITE_ID,
          cameraId: CAMERA_A,
          cameraExternalId: 'zone-cam-1',
          isLive: true,
          enabled: true,
          overlayMetadataVersion: 2,
          now: fixedNow,
        }),
      );

      expect(FakeGlobalWebSocket.instances).toHaveLength(1);
      const ws1 = FakeGlobalWebSocket.instances[0]!;
      await act(async () => {
        ws1.emit('open');
        ws1.emit('message', { data: JSON.stringify({ type: 'ready', metadataVersion: 2 }) });
        await Promise.resolve();
        ws1.emit('message', { data: JSON.stringify(makeFrame('1', BASE_NOW_MS)) });
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(result.current.status).toBe('LIVE');
      expect(result.current.frame?.sequenceNumber).toBe('1');

      // Post-ready 401 -> refresh once and reconnect cleanly on ws2
      await act(async () => {
        ws1.emit('message', {
          data: JSON.stringify({ type: 'error', status: 401, code: 'UNAUTHORIZED' }),
        });
        for (let i = 0; i < 6; i++) await Promise.resolve();
      });
      expect(refreshAccessToken).toHaveBeenCalledTimes(1);
      expect(refreshAccessToken).toHaveBeenCalledWith('initial-tok-1');
      expect(ws1.closeCalls.length).toBeGreaterThanOrEqual(1);
      expect(onUnauthorized).not.toHaveBeenCalled();
      expect(expiredEvents).toHaveLength(0);
      expect(FakeGlobalWebSocket.instances).toHaveLength(2);

      const ws2 = FakeGlobalWebSocket.instances[1]!;
      await act(async () => {
        ws2.emit('open');
        ws2.emit('message', { data: JSON.stringify({ type: 'ready', metadataVersion: 2 }) });
        await Promise.resolve();
        ws2.emit('message', { data: JSON.stringify(makeFrame('2', BASE_NOW_MS)) });
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(ws2.sent).toEqual([
        JSON.stringify({
          type: 'authenticate',
          accessToken: 'refreshed-tok-2',
          metadataVersion: 2,
          liveFace: true,
        }),
      ]);
      expect(result.current.status).toBe('LIVE');
      expect(result.current.frame?.sequenceNumber).toBe('2');
      expect(onUnauthorized).not.toHaveBeenCalled();
      expect(expiredEvents).toHaveLength(0);
      unmount();

      // Rejected refresh fails closed -> onUnauthorized called and hook enters HALTED
      FakeGlobalWebSocket.instances = [];
      const rejectRefresh = vi
        .fn()
        .mockRejectedValue(new ApiError('http', 'Refresh token expired', 401));
      const rejectOnUnauthorized = vi.fn();
      const rejectClient = new SmartSiteManagementClient('https://api.smartsite.test', {
        signal: sessionAbort.signal,
        getAccessToken: (t) => t,
        refreshAccessToken: rejectRefresh,
        onUnauthorized: rejectOnUnauthorized,
      });
      const rejectedHook = renderHook(() =>
        useScopedCameraMedia({
          client: rejectClient,
          token: 'initial-tok-1',
          sessionScope: 'sess-reject',
          siteId: SITE_ID,
          cameraId: CAMERA_A,
          cameraExternalId: 'zone-cam-1',
          isLive: true,
          enabled: true,
          overlayMetadataVersion: 2,
          now: fixedNow,
        }),
      );
      const rejectWs = FakeGlobalWebSocket.instances[0]!;
      await act(async () => {
        rejectWs.emit('open');
        rejectWs.emit('message', { data: JSON.stringify({ type: 'ready', metadataVersion: 2 }) });
        await Promise.resolve();
        rejectWs.emit('message', {
          data: JSON.stringify({ type: 'error', status: 401, code: 'UNAUTHORIZED' }),
        });
        for (let i = 0; i < 6; i++) await Promise.resolve();
      });
      expect(rejectRefresh).toHaveBeenCalledWith('initial-tok-1');
      expect(rejectOnUnauthorized).toHaveBeenCalledWith('initial-tok-1');
      expect(FakeGlobalWebSocket.instances).toHaveLength(1);
      expect(rejectedHook.result.current.status).toBe('HALTED');
      expect(rejectedHook.result.current.errorStatus).toBe(401);
      rejectedHook.unmount();
    } finally {
      window.removeEventListener('smartsite:session-expired', onExpired);
    }
  });
});
