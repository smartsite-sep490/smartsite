import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  CameraMediaFrame,
  CameraOverlayMetadataFrame,
  CameraOverlayV2Frame,
} from '@smartsite/contracts/camera-preview';
import {
  ApiError,
  MAX_CAMERA_PREVIEW_WS_QUEUE_BYTES,
  MAX_CAMERA_STREAM_LINE_BYTES,
  SmartSiteManagementClient,
  buildCameraPreviewWebSocketUrl,
  openCameraPreviewWebSocketStream,
  registerSessionCredential,
  streamCameraVideoViaWebSocket,
  unregisterSessionCredential,
  type CameraPreviewWebSocketLike,
} from '../src/index';

const SITE_ID = '11111111-1111-4111-8111-111111111111';
const CAMERA_ID = '22222222-2222-4222-8222-222222222222';
const SESSION_A = '33333333-3333-4333-8333-333333333333';
const SESSION_B = '44444444-4444-4444-8444-444444444444';
const BASE_NOW_MS = Date.parse('2026-12-07T01:30:01.000Z');

class FakeWebSocket implements CameraPreviewWebSocketLike {
  readyState = 0;
  binaryType = 'blob';
  readonly sent: string[] = [];
  closeCalls: Array<{ code?: number; reason?: string }> = [];
  private readonly listeners = new Map<string, Set<(event: unknown) => void>>();

  constructor(readonly url: string) {}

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

function makeMediaFrame(overrides?: Partial<CameraMediaFrame>): CameraMediaFrame {
  return {
    type: 'media-frame',
    mediaVersion: 1,
    cameraExternalId: 'zone-cam-01',
    sessionId: SESSION_A,
    sequenceNumber: '1',
    capturedAt: '2026-12-07T01:30:00.500Z',
    width: 640,
    height: 360,
    imageDataUrl: 'data:image/jpeg;base64,/9j/2Q==',
    ...overrides,
  };
}

function makeOverlayV1(
  overrides?: Partial<CameraOverlayMetadataFrame>,
): CameraOverlayMetadataFrame {
  return {
    type: 'overlay-metadata',
    overlayVersion: 1,
    sourceKind: 'LIVE',
    cameraExternalId: 'zone-cam-01',
    sessionId: SESSION_A,
    sequenceNumber: '1',
    capturedAt: '2026-12-07T01:30:00.500Z',
    width: 1280,
    height: 720,
    zonePolygons: [],
    detections: [],
    zoneDetections: [],
    ...overrides,
  };
}

function makeOverlayV2Tracked(seq: string, capturedAt: string): CameraOverlayV2Frame {
  return {
    type: 'overlay-metadata',
    overlayVersion: 2,
    overlayStage: 'TRACKED_ANALYSIS',
    sourceKind: 'LIVE',
    cameraExternalId: 'zone-cam-01',
    sessionId: SESSION_A,
    sequenceNumber: seq,
    capturedAt,
    width: 1280,
    height: 720,
    zonePolygons: [],
    detections: [],
    zoneDetections: [],
  };
}

function makeOverlayV2Preliminary(seq: string, capturedAt: string): CameraOverlayV2Frame {
  return {
    type: 'overlay-metadata',
    overlayVersion: 2,
    overlayStage: 'PRELIMINARY_OBJECT_PREVIEW',
    sourceKind: 'LIVE',
    cameraExternalId: 'zone-cam-01',
    sessionId: SESSION_A,
    sequenceNumber: seq,
    capturedAt,
    width: 1280,
    height: 720,
    zonePolygons: [],
    modelObjects: {
      modelFamily: 'yolo11s',
      experimental: true,
      scope: 'OBJECT_DETECTION_ONLY',
      artifactId: 'test-model',
      artifactSha256: 'a'.repeat(64),
      detections: [],
    },
  };
}

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('camera preview WebSocket URL construction', () => {
  it('builds ws/wss upgrade URLs without query parameters, fragments, or credentials', () => {
    const wssUrl = buildCameraPreviewWebSocketUrl(
      'https://api.smartsite.test/prefix/?token=leak#frag',
      SITE_ID,
      CAMERA_ID,
    );
    expect(wssUrl).toBe(
      `wss://api.smartsite.test/prefix/api/v1/sites/${SITE_ID}/cameras/${CAMERA_ID}/video-stream/ws`,
    );
    expect(wssUrl).not.toContain('?');
    expect(wssUrl).not.toContain('#');
    expect(wssUrl).not.toContain('leak');

    const wsUrl = buildCameraPreviewWebSocketUrl('http://127.0.0.1:3000', SITE_ID, CAMERA_ID);
    expect(wsUrl).toBe(
      `ws://127.0.0.1:3000/api/v1/sites/${SITE_ID}/cameras/${CAMERA_ID}/video-stream/ws`,
    );
  });

  it('fails closed on embedded URL credentials, unsupported protocols, or unsafe path segments', () => {
    expect(() =>
      buildCameraPreviewWebSocketUrl('https://user:pass@api.smartsite.test', SITE_ID, CAMERA_ID),
    ).toThrow(RangeError);
    expect(() =>
      buildCameraPreviewWebSocketUrl('ftp://api.smartsite.test', SITE_ID, CAMERA_ID),
    ).toThrow(RangeError);
    expect(() =>
      buildCameraPreviewWebSocketUrl('https://api.smartsite.test', '', CAMERA_ID),
    ).toThrow(RangeError);
    expect(() =>
      buildCameraPreviewWebSocketUrl('https://api.smartsite.test', '../evil', CAMERA_ID),
    ).toThrow(RangeError);
    expect(() =>
      buildCameraPreviewWebSocketUrl('https://api.smartsite.test', SITE_ID, 'cam/evil'),
    ).toThrow(RangeError);
  });
});

describe('SmartSiteManagementClient.streamCameraVideo transport validation and HTTP default', () => {
  it('keeps HTTP fetch as default and on explicit transport=http without invoking WebSocket factory', async () => {
    const client = new SmartSiteManagementClient('https://api.smartsite.test');
    const wsFactory = vi.fn(() => new FakeWebSocket('wss://unused'));
    const fetchSpy = vi.fn().mockImplementation(async () => {
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(`${JSON.stringify(makeMediaFrame())}\n`));
          controller.close();
        },
      });
      return new Response(body, {
        status: 200,
        headers: { 'Content-Type': 'application/x-ndjson' },
      });
    });
    vi.stubGlobal('fetch', fetchSpy);

    const defaultFrames: CameraMediaFrame[] = [];
    await client.streamCameraVideo('secret-tok', SITE_ID, CAMERA_ID, (f) => defaultFrames.push(f), {
      now: () => BASE_NOW_MS,
      webSocketFactory: wsFactory,
    });
    expect(defaultFrames).toHaveLength(1);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(wsFactory).not.toHaveBeenCalled();

    const explicitHttpFrames: CameraMediaFrame[] = [];
    await client.streamCameraVideo(
      'secret-tok',
      SITE_ID,
      CAMERA_ID,
      (f) => explicitHttpFrames.push(f),
      {
        transport: 'http',
        overlayMetadataVersion: 1,
        now: () => BASE_NOW_MS,
        webSocketFactory: wsFactory,
      },
    );
    expect(explicitHttpFrames).toHaveLength(1);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(wsFactory).not.toHaveBeenCalled();
  });

  it('fails closed before socket creation on missing metadataVersion, bad transport, bad timeout, bad token, or pre-aborted signal', async () => {
    const client = new SmartSiteManagementClient('https://api.smartsite.test');
    const wsFactory = vi.fn(() => new FakeWebSocket('wss://unused'));

    await expect(
      client.streamCameraVideo('secret-tok', SITE_ID, CAMERA_ID, () => {}, {
        transport: 'websocket',
        webSocketFactory: wsFactory,
      }),
    ).rejects.toBeInstanceOf(RangeError);

    await expect(
      client.streamCameraVideo('secret-tok', SITE_ID, CAMERA_ID, () => {}, {
        transport: 'sse' as unknown as 'websocket',
        overlayMetadataVersion: 1,
        webSocketFactory: wsFactory,
      }),
    ).rejects.toBeInstanceOf(RangeError);

    for (const timeoutMs of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      await expect(
        client.streamCameraVideo('secret-tok', SITE_ID, CAMERA_ID, () => {}, {
          transport: 'websocket',
          overlayMetadataVersion: 1,
          timeoutMs,
          webSocketFactory: wsFactory,
        }),
      ).rejects.toBeInstanceOf(RangeError);
    }

    const secretBadToken = 'secret token with space';
    await expect(
      client.streamCameraVideo(secretBadToken, SITE_ID, CAMERA_ID, () => {}, {
        transport: 'websocket',
        overlayMetadataVersion: 1,
        webSocketFactory: wsFactory,
      }),
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof RangeError && !err.message.includes(secretBadToken),
    );

    const hugeToken = 'x'.repeat(4097);
    await expect(
      client.streamCameraVideo(hugeToken, SITE_ID, CAMERA_ID, () => {}, {
        transport: 'websocket',
        overlayMetadataVersion: 1,
        webSocketFactory: wsFactory,
      }),
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof RangeError && !err.message.includes(hugeToken),
    );

    const aborted = new AbortController();
    aborted.abort();
    await expect(
      client.streamCameraVideo('secret-tok', SITE_ID, CAMERA_ID, () => {}, {
        transport: 'websocket',
        overlayMetadataVersion: 1,
        signal: aborted.signal,
        webSocketFactory: wsFactory,
      }),
    ).rejects.toMatchObject({ code: 'cancelled' });

    expect(wsFactory).not.toHaveBeenCalled();
  });
});

describe('camera preview WebSocket authentication, v1/v2 binding, and lifecycle', () => {
  it('authenticates with exact first JSON frame, pipes v1 packets through strict NDJSON parser, and drains cleanly on normal close', async () => {
    const client = new SmartSiteManagementClient('https://api.smartsite.test');
    let socket: FakeWebSocket | null = null;
    const frames: CameraMediaFrame[] = [];
    const overlays: CameraOverlayMetadataFrame[] = [];

    const pending = client.streamCameraVideo(
      'jwt-secret-token',
      SITE_ID,
      CAMERA_ID,
      (frame) => frames.push(frame),
      {
        transport: 'websocket',
        overlayMetadataVersion: 1,
        expectedCameraExternalId: 'zone-cam-01',
        onOverlayMetadata: (overlay) => overlays.push(overlay),
        now: () => BASE_NOW_MS,
        webSocketFactory: (url) => {
          socket = new FakeWebSocket(url);
          return socket;
        },
      },
    );

    expect(socket).not.toBeNull();
    expect(socket!.url).toBe(
      `wss://api.smartsite.test/api/v1/sites/${SITE_ID}/cameras/${CAMERA_ID}/video-stream/ws`,
    );
    expect(socket!.url).not.toContain('jwt-secret-token');
    expect(socket!.binaryType).toBe('arraybuffer');

    socket!.emit('open');
    expect(socket!.sent).toEqual([
      JSON.stringify({
        type: 'authenticate',
        accessToken: 'jwt-secret-token',
        metadataVersion: 1,
      }),
    ]);

    socket!.emit('message', { data: JSON.stringify({ type: 'ready', metadataVersion: 1 }) });
    await Promise.resolve();

    socket!.emit('message', { data: JSON.stringify(makeMediaFrame({ sequenceNumber: '1' })) });
    socket!.emit('message', { data: JSON.stringify(makeOverlayV1({ sequenceNumber: '1' })) });
    socket!.emit('message', {
      data: JSON.stringify(
        makeMediaFrame({
          sessionId: SESSION_B,
          sequenceNumber: '1',
          capturedAt: '2026-12-07T01:30:00.800Z',
        }),
      ),
    });
    socket!.emit('close', { code: 1000 });

    await expect(pending).resolves.toBeUndefined();
    expect(frames.map((f) => [f.sessionId, f.sequenceNumber])).toEqual([
      [SESSION_A, '1'],
      [SESSION_B, '1'],
    ]);
    expect(overlays.map((o) => o.sequenceNumber)).toEqual(['1']);
    // Client never sends any later message beyond authenticate.
    expect(socket!.sent).toHaveLength(1);
  });

  it('supports v2 preliminary and tracked overlays and closes socket when strict NDJSON parser rejects wrong camera/stale packet', async () => {
    const client = new SmartSiteManagementClient('https://api.smartsite.test');
    let socket: FakeWebSocket | null = null;
    const frames: CameraMediaFrame[] = [];
    const overlaysV2: CameraOverlayV2Frame[] = [];
    const legacyOverlay = vi.fn();

    const pending = client.streamCameraVideo(
      'jwt-v2-token',
      SITE_ID,
      CAMERA_ID,
      (frame) => frames.push(frame),
      {
        transport: 'websocket',
        overlayMetadataVersion: 2,
        expectedCameraExternalId: 'zone-cam-01',
        onOverlayV2Metadata: (overlay) => overlaysV2.push(overlay),
        onOverlayMetadata: legacyOverlay,
        now: () => BASE_NOW_MS,
        webSocketFactory: (url) => {
          socket = new FakeWebSocket(url);
          return socket;
        },
      },
    );

    socket!.emit('open');
    expect(socket!.sent).toEqual([
      JSON.stringify({
        type: 'authenticate',
        accessToken: 'jwt-v2-token',
        metadataVersion: 2,
        liveFace: true,
      }),
    ]);
    socket!.emit('message', { data: JSON.stringify({ type: 'ready', metadataVersion: 2 }) });
    await Promise.resolve();

    socket!.emit('message', {
      data: JSON.stringify(
        makeMediaFrame({ sequenceNumber: '1', capturedAt: '2026-12-07T01:30:00.200Z' }),
      ),
    });
    socket!.emit('message', {
      data: JSON.stringify(
        makeMediaFrame({ sequenceNumber: '2', capturedAt: '2026-12-07T01:30:00.500Z' }),
      ),
    });
    socket!.emit('message', {
      data: JSON.stringify(makeOverlayV2Preliminary('2', '2026-12-07T01:30:00.500Z')),
    });
    const liveFace = {
      displayName: 'Worker A',
      expiresAt: new Date(BASE_NOW_MS + 2500).toISOString(),
    };
    socket!.emit('message', {
      data: JSON.stringify({
        ...makeOverlayV2Tracked('1', '2026-12-07T01:30:00.200Z'),
        detections: [
          {
            trackId: 1,
            active: true,
            confidence: 0.99,
            label: 'Person',
            boundingBox: { x1: 0.1, y1: 0.2, x2: 0.5, y2: 0.9 },
            ppeStatus: { HARD_HAT: 'PRESENT', SAFETY_VEST: 'PRESENT' },
            liveFace,
          },
        ],
      }),
    });
    // Cross-camera packet must fail closed via existing strict parser and close socket.
    socket!.emit('message', {
      data: JSON.stringify(
        makeMediaFrame({
          cameraExternalId: 'wrong-camera',
          sequenceNumber: '3',
          capturedAt: '2026-12-07T01:30:00.700Z',
        }),
      ),
    });

    await expect(pending).rejects.toSatisfy(
      (err: unknown) => err instanceof ApiError && err.code === 'invalid-response',
    );
    expect(frames).toHaveLength(2);
    expect(overlaysV2.map((o) => [o.overlayStage, o.sequenceNumber])).toEqual([
      ['PRELIMINARY_OBJECT_PREVIEW', '2'],
      ['TRACKED_ANALYSIS', '1'],
    ]);
    expect(overlaysV2[1]).toMatchObject({ detections: [{ trackId: 1, liveFace }] });
    expect(legacyOverlay).not.toHaveBeenCalled();
    expect(socket!.closeCalls.length).toBeGreaterThanOrEqual(1);
  });

  it('keeps the WebSocket open across late expired overlay and initial expired raw packets then delivers fresh packets', async () => {
    const client = new SmartSiteManagementClient('https://api.smartsite.test');
    let socket: FakeWebSocket | null = null;
    const frames: CameraMediaFrame[] = [];
    const overlays: CameraOverlayMetadataFrame[] = [];
    const t25 = BASE_NOW_MS - 2036;
    const t26 = BASE_NOW_MS - 1900;
    const t27 = BASE_NOW_MS - 1200;
    const t28 = BASE_NOW_MS - 1168;
    const t29 = BASE_NOW_MS + 450;
    const clocks = [
      BASE_NOW_MS, // raw 25: age 2036ms (stale)
      BASE_NOW_MS, // overlay 25: age 2036ms (paired expired startup overlay, stale)
      t27 + 1698, // raw 27: age 1698ms (fresh)
      t28 + 1988, // raw 28: age 1988ms (fresh)
      t26 + 2709, // overlay 26: age 2709ms (stale)
      t29 + 400, // raw 29: age 400ms (fresh)
      t29 + 400, // overlay 29: age 400ms (fresh)
    ];
    let clockIdx = 0;

    const pending = client.streamCameraVideo(
      'jwt-v1-token',
      SITE_ID,
      CAMERA_ID,
      (frame) => frames.push(frame),
      {
        transport: 'websocket',
        overlayMetadataVersion: 1,
        expectedCameraExternalId: 'zone-cam-01',
        onOverlayMetadata: (overlay) => overlays.push(overlay),
        now: () => clocks[Math.min(clockIdx++, clocks.length - 1)]!,
        webSocketFactory: (url) => {
          socket = new FakeWebSocket(url);
          return socket;
        },
      },
    );

    socket!.emit('open');
    socket!.emit('message', { data: JSON.stringify({ type: 'ready', metadataVersion: 1 }) });
    await Promise.resolve();

    // Initial paired expired raw(25)+overlay(25) (2036ms) dropped -> fresh raw(27, 1698ms) & raw(28, 1988ms) ->
    // late expired overlay(26, 2709ms) dropped -> fresh raw(29, 400ms) + overlay(29, 400ms) delivered.
    socket!.emit('message', {
      data: JSON.stringify(
        makeMediaFrame({
          sequenceNumber: '25',
          capturedAt: new Date(t25).toISOString(),
        }),
      ),
    });
    socket!.emit('message', {
      data: JSON.stringify(
        makeOverlayV1({
          sequenceNumber: '25',
          capturedAt: new Date(t25).toISOString(),
        }),
      ),
    });
    socket!.emit('message', {
      data: JSON.stringify(
        makeMediaFrame({
          sequenceNumber: '27',
          capturedAt: new Date(t27).toISOString(),
        }),
      ),
    });
    socket!.emit('message', {
      data: JSON.stringify(
        makeMediaFrame({
          sequenceNumber: '28',
          capturedAt: new Date(t28).toISOString(),
        }),
      ),
    });
    socket!.emit('message', {
      data: JSON.stringify(
        makeOverlayV1({ sequenceNumber: '26', capturedAt: new Date(t26).toISOString() }),
      ),
    });
    const fresh29At = new Date(t29).toISOString();
    socket!.emit('message', {
      data: JSON.stringify(makeMediaFrame({ sequenceNumber: '29', capturedAt: fresh29At })),
    });
    socket!.emit('message', {
      data: JSON.stringify(makeOverlayV1({ sequenceNumber: '29', capturedAt: fresh29At })),
    });
    await Promise.resolve();
    expect(socket!.closeCalls).toEqual([]);

    socket!.emit('close', { code: 1000 });
    await pending;

    expect(frames.map((f) => f.sequenceNumber)).toEqual(['27', '28', '29']);
    expect(overlays.map((o) => o.sequenceNumber)).toEqual(['29']);
  });

  it('closes socket immediately on AbortSignal before ready, AbortSignal after ready, and direct reader.cancel()', async () => {
    const client = new SmartSiteManagementClient('https://api.smartsite.test');

    // 1. Abort before ready
    let preReadySocket: FakeWebSocket | null = null;
    const preAbort = new AbortController();
    const prePending = client.streamCameraVideo('tok', SITE_ID, CAMERA_ID, () => {}, {
      transport: 'websocket',
      overlayMetadataVersion: 1,
      signal: preAbort.signal,
      webSocketFactory: (url) => {
        preReadySocket = new FakeWebSocket(url);
        return preReadySocket;
      },
    });
    preReadySocket!.emit('open');
    preAbort.abort();
    await expect(prePending).rejects.toMatchObject({ code: 'cancelled' });
    expect(preReadySocket!.closeCalls.length).toBe(1);

    // 2. Abort after ready
    let postReadySocket: FakeWebSocket | null = null;
    const postAbort = new AbortController();
    const postFrames: CameraMediaFrame[] = [];
    const postPending = client.streamCameraVideo(
      'tok',
      SITE_ID,
      CAMERA_ID,
      (frame) => postFrames.push(frame),
      {
        transport: 'websocket',
        overlayMetadataVersion: 1,
        signal: postAbort.signal,
        now: () => BASE_NOW_MS,
        webSocketFactory: (url) => {
          postReadySocket = new FakeWebSocket(url);
          return postReadySocket;
        },
      },
    );
    postReadySocket!.emit('open');
    postReadySocket!.emit('message', {
      data: JSON.stringify({ type: 'ready', metadataVersion: 1 }),
    });
    await Promise.resolve();
    postReadySocket!.emit('message', {
      data: JSON.stringify(makeMediaFrame({ sequenceNumber: '1' })),
    });
    await vi.waitFor(() => {
      expect(postFrames.map((f) => f.sequenceNumber)).toEqual(['1']);
    });
    postAbort.abort();
    postReadySocket!.emit('message', {
      data: JSON.stringify(makeMediaFrame({ sequenceNumber: '2' })),
    });
    await expect(postPending).rejects.toMatchObject({ code: 'cancelled' });
    expect(postReadySocket!.closeCalls.length).toBe(1);
    expect(postFrames.map((f) => f.sequenceNumber)).toEqual(['1']);

    // 3. Direct reader.cancel() closes the WebSocket
    let cancelSocket: FakeWebSocket | null = null;
    const openPromise = openCameraPreviewWebSocketStream({
      apiUrl: 'https://api.smartsite.test',
      token: 'tok',
      siteId: SITE_ID,
      cameraId: CAMERA_ID,
      metadataVersion: 2,
      webSocketFactory: (url) => {
        cancelSocket = new FakeWebSocket(url);
        return cancelSocket;
      },
    });
    cancelSocket!.emit('open');
    cancelSocket!.emit('message', { data: JSON.stringify({ type: 'ready', metadataVersion: 2 }) });
    const opened = await openPromise;
    const reader = opened.stream.getReader();
    await reader.cancel();
    expect(cancelSocket!.closeCalls.length).toBe(1);
  });

  it('delivers packets and normal close emitted synchronously in the same turn as ready', async () => {
    const client = new SmartSiteManagementClient('https://api.smartsite.test');
    let socket: FakeWebSocket | null = null;
    const frames: CameraMediaFrame[] = [];
    const overlays: CameraOverlayMetadataFrame[] = [];

    const pending = client.streamCameraVideo(
      'same-turn-tok',
      SITE_ID,
      CAMERA_ID,
      (frame) => frames.push(frame),
      {
        transport: 'websocket',
        overlayMetadataVersion: 1,
        expectedCameraExternalId: 'zone-cam-01',
        onOverlayMetadata: (overlay) => overlays.push(overlay),
        now: () => BASE_NOW_MS,
        webSocketFactory: (url) => {
          socket = new FakeWebSocket(url);
          return socket;
        },
      },
    );

    // Emit entire handshake + packets + normal close in one synchronous turn with zero awaits
    socket!.emit('open');
    socket!.emit('message', { data: JSON.stringify({ type: 'ready', metadataVersion: 1 }) });
    socket!.emit('message', { data: JSON.stringify(makeMediaFrame({ sequenceNumber: '1' })) });
    socket!.emit('message', { data: JSON.stringify(makeOverlayV1({ sequenceNumber: '1' })) });
    socket!.emit('close', { code: 1000 });

    await expect(pending).resolves.toBeUndefined();
    expect(frames.map((f) => f.sequenceNumber)).toEqual(['1']);
    expect(overlays.map((o) => o.sequenceNumber)).toEqual(['1']);
  });

  it('settles a pending reader.read() when opened.close() or server close occurs on an empty queue', async () => {
    // 1. opened.close() resolves pending reader.read() with { done: true } and closes socket
    let closeSocket: FakeWebSocket | null = null;
    const openClosePromise = openCameraPreviewWebSocketStream({
      apiUrl: 'https://api.smartsite.test',
      token: 'tok',
      siteId: SITE_ID,
      cameraId: CAMERA_ID,
      metadataVersion: 1,
      webSocketFactory: (url) => {
        closeSocket = new FakeWebSocket(url);
        return closeSocket;
      },
    });
    closeSocket!.emit('open');
    closeSocket!.emit('message', { data: JSON.stringify({ type: 'ready', metadataVersion: 1 }) });
    const openedClose = await openClosePromise;
    const readerClose = openedClose.stream.getReader();
    const pendingReadOnClose = readerClose.read();
    openedClose.close();
    await expect(pendingReadOnClose).resolves.toEqual({ done: true, value: undefined });
    expect(closeSocket!.closeCalls).toHaveLength(1);

    // 2. Server close(1000) resolves pending reader.read(), close(1006) rejects pending reader.read() with network
    let eofSocket: FakeWebSocket | null = null;
    const openEofPromise = openCameraPreviewWebSocketStream({
      apiUrl: 'https://api.smartsite.test',
      token: 'tok',
      siteId: SITE_ID,
      cameraId: CAMERA_ID,
      metadataVersion: 1,
      webSocketFactory: (url) => {
        eofSocket = new FakeWebSocket(url);
        return eofSocket;
      },
    });
    eofSocket!.emit('open');
    eofSocket!.emit('message', { data: JSON.stringify({ type: 'ready', metadataVersion: 1 }) });
    const openedEof = await openEofPromise;
    const readerEof = openedEof.stream.getReader();
    const pendingEof = readerEof.read();
    eofSocket!.emit('close', { code: 1000 });
    await expect(pendingEof).resolves.toEqual({ done: true, value: undefined });

    let dropSocket: FakeWebSocket | null = null;
    const openDropPromise = openCameraPreviewWebSocketStream({
      apiUrl: 'https://api.smartsite.test',
      token: 'tok',
      siteId: SITE_ID,
      cameraId: CAMERA_ID,
      metadataVersion: 1,
      webSocketFactory: (url) => {
        dropSocket = new FakeWebSocket(url);
        return dropSocket;
      },
    });
    dropSocket!.emit('open');
    dropSocket!.emit('message', { data: JSON.stringify({ type: 'ready', metadataVersion: 1 }) });
    const openedDrop = await openDropPromise;
    const readerDrop = openedDrop.stream.getReader();
    const pendingDrop = readerDrop.read();
    dropSocket!.emit('close', { code: 1006 });
    await expect(pendingDrop).rejects.toMatchObject({ code: 'network' });
  });

  it('enforces pre-ready timeoutMs but cancels it upon ready so a healthy stream outlives timeoutMs', async () => {
    vi.useFakeTimers();
    const client = new SmartSiteManagementClient('https://api.smartsite.test');

    // 1. Pre-ready timeout closes socket and rejects with timeout
    let stalledSocket: FakeWebSocket | null = null;
    const stalled = client.streamCameraVideo('tok', SITE_ID, CAMERA_ID, () => {}, {
      transport: 'websocket',
      overlayMetadataVersion: 1,
      timeoutMs: 100,
      webSocketFactory: (url) => {
        stalledSocket = new FakeWebSocket(url);
        return stalledSocket;
      },
    });
    stalledSocket!.emit('open');
    const stalledResult = stalled.then(
      () => 'resolved',
      (err: unknown) => err,
    );
    await vi.advanceTimersByTimeAsync(100);
    const err = await stalledResult;
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).code).toBe('timeout');
    expect(stalledSocket!.closeCalls.length).toBe(1);

    // 2. Healthy stream after ready does NOT time out even long past timeoutMs
    let healthySocket: FakeWebSocket | null = null;
    const received: CameraMediaFrame[] = [];
    let settled = false;
    const healthy = client.streamCameraVideo(
      'tok',
      SITE_ID,
      CAMERA_ID,
      (frame) => received.push(frame),
      {
        transport: 'websocket',
        overlayMetadataVersion: 1,
        timeoutMs: 50,
        now: () => BASE_NOW_MS,
        webSocketFactory: (url) => {
          healthySocket = new FakeWebSocket(url);
          return healthySocket;
        },
      },
    );
    const observed = healthy.finally(() => {
      settled = true;
    });
    healthySocket!.emit('open');
    healthySocket!.emit('message', { data: JSON.stringify({ type: 'ready', metadataVersion: 1 }) });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(settled).toBe(false);
    expect(healthySocket!.closeCalls).toHaveLength(0);

    healthySocket!.emit('message', {
      data: JSON.stringify(makeMediaFrame({ sequenceNumber: '1' })),
    });
    healthySocket!.emit('close', { code: 1000 });
    await expect(observed).resolves.toBeUndefined();
    expect(received).toHaveLength(1);
  });
});

describe('camera preview WebSocket safe error controls and session refresh', () => {
  const errorCases = [
    [401, 'UNAUTHORIZED'],
    [403, 'FORBIDDEN'],
    [404, 'NOT_FOUND'],
    [429, 'RATE_LIMITED'],
    [503, 'UNAVAILABLE'],
  ] as const;

  it.each(errorCases)(
    'maps pre-ready and post-ready error control %i/%s to ApiError(http, status) and ignores trailing close',
    async (status, code) => {
      const client = new SmartSiteManagementClient('https://api.smartsite.test');

      // Pre-ready error control followed immediately by close
      let preSocket: FakeWebSocket | null = null;
      const prePromise = client.streamCameraVideo('tok', SITE_ID, CAMERA_ID, () => {}, {
        transport: 'websocket',
        overlayMetadataVersion: 1,
        webSocketFactory: (url) => {
          preSocket = new FakeWebSocket(url);
          return preSocket;
        },
      });
      preSocket!.emit('open');
      preSocket!.emit('message', { data: JSON.stringify({ type: 'error', status, code }) });
      preSocket!.emit('close', { code: 1000 });
      await expect(prePromise).rejects.toMatchObject({
        name: 'ApiError',
        code: 'http',
        status,
      });
      expect(preSocket!.closeCalls.length).toBe(1);

      // Post-ready error control (e.g. mid-stream revocation or unavailable) followed immediately by close
      let postSocket: FakeWebSocket | null = null;
      const postPromise = client.streamCameraVideo('tok', SITE_ID, CAMERA_ID, () => {}, {
        transport: 'websocket',
        overlayMetadataVersion: 1,
        now: () => BASE_NOW_MS,
        webSocketFactory: (url) => {
          postSocket = new FakeWebSocket(url);
          return postSocket;
        },
      });
      postSocket!.emit('open');
      postSocket!.emit('message', { data: JSON.stringify({ type: 'ready', metadataVersion: 1 }) });
      await Promise.resolve();
      postSocket!.emit('message', { data: JSON.stringify({ type: 'error', status, code }) });
      postSocket!.emit('close', { code: 1000 });
      await expect(postPromise).rejects.toMatchObject({
        name: 'ApiError',
        code: 'http',
        status,
      });
      expect(postSocket!.closeCalls.length).toBe(1);
    },
  );

  it('dispatches smartsite:session-expired on 401 without session, and preserves HTTP refresh-once semantics pre-ready and post-ready with ManagementSession', async () => {
    // 1. Without ManagementSession -> dispatches session-expired event (no refresh attempted)
    const events: Event[] = [];
    vi.stubGlobal('window', {
      dispatchEvent: (event: Event) => {
        events.push(event);
        return true;
      },
    });
    vi.stubGlobal(
      'CustomEvent',
      class FakeCustomEvent {
        constructor(
          readonly type: string,
          readonly detail?: unknown,
        ) {}
      },
    );
    registerSessionCredential('expired-tok', 'scope-ws-1');
    try {
      const clientNoSession = new SmartSiteManagementClient('https://api.smartsite.test');
      let socket: FakeWebSocket | null = null;
      const p = clientNoSession.streamCameraVideo('expired-tok', SITE_ID, CAMERA_ID, () => {}, {
        transport: 'websocket',
        overlayMetadataVersion: 1,
        webSocketFactory: (url) => {
          socket = new FakeWebSocket(url);
          return socket;
        },
      });
      socket!.emit('open');
      socket!.emit('message', {
        data: JSON.stringify({ type: 'error', status: 401, code: 'UNAUTHORIZED' }),
      });
      await expect(p).rejects.toMatchObject({ code: 'http', status: 401 });
      expect(events).toHaveLength(1);
    } finally {
      unregisterSessionCredential('expired-tok', 'scope-ws-1');
    }

    // 2. With ManagementSession -> refreshes once on pre-ready 401 and reconnects cleanly
    const sessionAbort = new AbortController();
    const refreshAccessToken = vi.fn().mockResolvedValue('refreshed-tok');
    const onUnauthorized = vi.fn();
    const clientWithSession = new SmartSiteManagementClient('https://api.smartsite.test', {
      signal: sessionAbort.signal,
      getAccessToken: (t) => t,
      refreshAccessToken,
      onUnauthorized,
    });
    const preSockets: FakeWebSocket[] = [];
    const preFrames: CameraMediaFrame[] = [];
    const refreshedPrePromise = clientWithSession.streamCameraVideo(
      'stale-tok',
      SITE_ID,
      CAMERA_ID,
      (f) => preFrames.push(f),
      {
        transport: 'websocket',
        overlayMetadataVersion: 2,
        now: () => BASE_NOW_MS,
        webSocketFactory: (url) => {
          const ws = new FakeWebSocket(url);
          preSockets.push(ws);
          return ws;
        },
      },
    );

    expect(preSockets).toHaveLength(1);
    preSockets[0]!.emit('open');
    preSockets[0]!.emit('message', {
      data: JSON.stringify({ type: 'error', status: 401, code: 'UNAUTHORIZED' }),
    });
    await vi.waitFor(() => {
      expect(preSockets).toHaveLength(2);
    });
    expect(refreshAccessToken).toHaveBeenCalledWith('stale-tok');
    preSockets[1]!.emit('open');
    expect(preSockets[1]!.sent).toEqual([
      JSON.stringify({
        type: 'authenticate',
        accessToken: 'refreshed-tok',
        metadataVersion: 2,
        liveFace: true,
      }),
    ]);
    preSockets[1]!.emit('message', { data: JSON.stringify({ type: 'ready', metadataVersion: 2 }) });
    await Promise.resolve();
    preSockets[1]!.emit('message', {
      data: JSON.stringify(makeMediaFrame({ sequenceNumber: '1' })),
    });
    preSockets[1]!.emit('close', { code: 1000 });
    await expect(refreshedPrePromise).resolves.toBeUndefined();
    expect(preFrames).toHaveLength(1);
    expect(onUnauthorized).not.toHaveBeenCalled();

    // 3. Post-ready 401 with valid refresh -> closes socket 1, refreshes once, reconnects socket 2 without onUnauthorized
    const postRefresh = vi.fn().mockResolvedValue('refreshed-live-tok');
    const postOnUnauthorized = vi.fn();
    const postClient = new SmartSiteManagementClient('https://api.smartsite.test', {
      signal: sessionAbort.signal,
      getAccessToken: (t) => t,
      refreshAccessToken: postRefresh,
      onUnauthorized: postOnUnauthorized,
    });
    const postSockets: FakeWebSocket[] = [];
    const postFrames: CameraMediaFrame[] = [];
    const postRefreshPromise = postClient.streamCameraVideo(
      'live-tok',
      SITE_ID,
      CAMERA_ID,
      (f) => postFrames.push(f),
      {
        transport: 'websocket',
        overlayMetadataVersion: 1,
        now: () => BASE_NOW_MS,
        webSocketFactory: (url) => {
          const ws = new FakeWebSocket(url);
          postSockets.push(ws);
          return ws;
        },
      },
    );

    postSockets[0]!.emit('open');
    postSockets[0]!.emit('message', {
      data: JSON.stringify({ type: 'ready', metadataVersion: 1 }),
    });
    await Promise.resolve();
    postSockets[0]!.emit('message', {
      data: JSON.stringify(
        makeMediaFrame({ sequenceNumber: '1', capturedAt: '2026-12-07T01:30:00.200Z' }),
      ),
    });
    await vi.waitFor(() => {
      expect(postFrames).toHaveLength(1);
    });

    postSockets[0]!.emit('message', {
      data: JSON.stringify({ type: 'error', status: 401, code: 'UNAUTHORIZED' }),
    });
    await vi.waitFor(() => {
      expect(postSockets).toHaveLength(2);
    });
    expect(postSockets[0]!.closeCalls.length).toBeGreaterThanOrEqual(1);
    expect(postRefresh).toHaveBeenCalledTimes(1);
    expect(postRefresh).toHaveBeenCalledWith('live-tok');
    expect(postOnUnauthorized).not.toHaveBeenCalled();

    postSockets[1]!.emit('open');
    expect(postSockets[1]!.sent).toEqual([
      JSON.stringify({
        type: 'authenticate',
        accessToken: 'refreshed-live-tok',
        metadataVersion: 1,
      }),
    ]);
    postSockets[1]!.emit('message', {
      data: JSON.stringify({ type: 'ready', metadataVersion: 1 }),
    });
    await Promise.resolve();
    postSockets[1]!.emit('message', {
      data: JSON.stringify(
        makeMediaFrame({ sequenceNumber: '2', capturedAt: '2026-12-07T01:30:00.600Z' }),
      ),
    });
    postSockets[1]!.emit('close', { code: 1000 });
    await expect(postRefreshPromise).resolves.toBeUndefined();
    expect(postFrames.map((f) => f.sequenceNumber)).toEqual(['1', '2']);
    expect(postOnUnauthorized).not.toHaveBeenCalled();

    // 4. Post-ready 401 where refresh rejects (401/403) -> calls onUnauthorized and fails closed without retry socket
    for (const rejectStatus of [401, 403] as const) {
      const deniedRefresh = vi
        .fn()
        .mockRejectedValue(new ApiError('http', 'Refresh denied', rejectStatus));
      const deniedUnauthorized = vi.fn();
      const deniedClient = new SmartSiteManagementClient('https://api.smartsite.test', {
        signal: sessionAbort.signal,
        getAccessToken: (t) => t,
        refreshAccessToken: deniedRefresh,
        onUnauthorized: deniedUnauthorized,
      });
      const deniedSockets: FakeWebSocket[] = [];
      const deniedPromise = deniedClient.streamCameraVideo(
        'live-tok',
        SITE_ID,
        CAMERA_ID,
        () => {},
        {
          transport: 'websocket',
          overlayMetadataVersion: 1,
          now: () => BASE_NOW_MS,
          webSocketFactory: (url) => {
            const ws = new FakeWebSocket(url);
            deniedSockets.push(ws);
            return ws;
          },
        },
      );
      deniedSockets[0]!.emit('open');
      deniedSockets[0]!.emit('message', {
        data: JSON.stringify({ type: 'ready', metadataVersion: 1 }),
      });
      await Promise.resolve();
      deniedSockets[0]!.emit('message', {
        data: JSON.stringify({ type: 'error', status: 401, code: 'UNAUTHORIZED' }),
      });
      await expect(deniedPromise).rejects.toMatchObject({ code: 'http', status: rejectStatus });
      expect(deniedRefresh).toHaveBeenCalledWith('live-tok');
      expect(deniedUnauthorized).toHaveBeenCalledWith('live-tok');
      expect(deniedSockets).toHaveLength(1);
    }

    // 5. Post-ready 401 where refresh succeeds but retried auth still returns 401 -> calls onUnauthorized once and stops
    const twiceRefresh = vi.fn().mockResolvedValue('still-invalid-tok');
    const twiceUnauthorized = vi.fn();
    const twiceClient = new SmartSiteManagementClient('https://api.smartsite.test', {
      signal: sessionAbort.signal,
      getAccessToken: (t) => t,
      refreshAccessToken: twiceRefresh,
      onUnauthorized: twiceUnauthorized,
    });
    const twiceSockets: FakeWebSocket[] = [];
    const twicePromise = twiceClient.streamCameraVideo('live-tok', SITE_ID, CAMERA_ID, () => {}, {
      transport: 'websocket',
      overlayMetadataVersion: 1,
      now: () => BASE_NOW_MS,
      webSocketFactory: (url) => {
        const ws = new FakeWebSocket(url);
        twiceSockets.push(ws);
        return ws;
      },
    });
    twiceSockets[0]!.emit('open');
    twiceSockets[0]!.emit('message', {
      data: JSON.stringify({ type: 'ready', metadataVersion: 1 }),
    });
    await Promise.resolve();
    twiceSockets[0]!.emit('message', {
      data: JSON.stringify({ type: 'error', status: 401, code: 'UNAUTHORIZED' }),
    });
    await vi.waitFor(() => {
      expect(twiceSockets).toHaveLength(2);
    });
    twiceSockets[1]!.emit('open');
    twiceSockets[1]!.emit('message', {
      data: JSON.stringify({ type: 'error', status: 401, code: 'UNAUTHORIZED' }),
    });
    await expect(twicePromise).rejects.toMatchObject({ code: 'http', status: 401 });
    expect(twiceRefresh).toHaveBeenCalledTimes(1);
    expect(twiceUnauthorized).toHaveBeenCalledWith('still-invalid-tok');
    expect(twiceSockets).toHaveLength(2);

    // 6. 403 Forbidden (cross-scope) must NEVER trigger refresh or onUnauthorized (pre-ready or post-ready)
    const forbiddenRefresh = vi.fn();
    const forbiddenUnauthorized = vi.fn();
    const forbiddenClient = new SmartSiteManagementClient('https://api.smartsite.test', {
      signal: sessionAbort.signal,
      getAccessToken: (t) => t,
      refreshAccessToken: forbiddenRefresh,
      onUnauthorized: forbiddenUnauthorized,
    });
    let preForbiddenSocket: FakeWebSocket | null = null;
    const preForbiddenPromise = forbiddenClient.streamCameraVideo(
      'live-tok',
      SITE_ID,
      CAMERA_ID,
      () => {},
      {
        transport: 'websocket',
        overlayMetadataVersion: 1,
        webSocketFactory: (url) => {
          preForbiddenSocket = new FakeWebSocket(url);
          return preForbiddenSocket;
        },
      },
    );
    preForbiddenSocket!.emit('open');
    preForbiddenSocket!.emit('message', {
      data: JSON.stringify({ type: 'error', status: 403, code: 'FORBIDDEN' }),
    });
    await expect(preForbiddenPromise).rejects.toMatchObject({ code: 'http', status: 403 });

    let postForbiddenSocket: FakeWebSocket | null = null;
    const postForbiddenPromise = forbiddenClient.streamCameraVideo(
      'live-tok',
      SITE_ID,
      CAMERA_ID,
      () => {},
      {
        transport: 'websocket',
        overlayMetadataVersion: 1,
        now: () => BASE_NOW_MS,
        webSocketFactory: (url) => {
          postForbiddenSocket = new FakeWebSocket(url);
          return postForbiddenSocket;
        },
      },
    );
    postForbiddenSocket!.emit('open');
    postForbiddenSocket!.emit('message', {
      data: JSON.stringify({ type: 'ready', metadataVersion: 1 }),
    });
    await Promise.resolve();
    postForbiddenSocket!.emit('message', {
      data: JSON.stringify({ type: 'error', status: 403, code: 'FORBIDDEN' }),
    });
    await expect(postForbiddenPromise).rejects.toMatchObject({ code: 'http', status: 403 });
    expect(forbiddenRefresh).not.toHaveBeenCalled();
    expect(forbiddenUnauthorized).not.toHaveBeenCalled();
  });
});

describe('camera preview WebSocket protocol fail-closed protections', () => {
  it('fails closed and closes socket on binary messages before and after ready', async () => {
    let preSocket: FakeWebSocket | null = null;
    const pre = streamCameraVideoViaWebSocket({
      apiUrl: 'https://api.smartsite.test',
      token: 'tok',
      siteId: SITE_ID,
      cameraId: CAMERA_ID,
      metadataVersion: 1,
      onFrame: () => {},
      webSocketFactory: (url) => {
        preSocket = new FakeWebSocket(url);
        return preSocket;
      },
    });
    preSocket!.emit('open');
    preSocket!.emit('message', { data: new Uint8Array([1, 2, 3]).buffer });
    await expect(pre).rejects.toMatchObject({ code: 'invalid-response' });
    expect(preSocket!.closeCalls[0]?.code).toBe(1008);

    let postSocket: FakeWebSocket | null = null;
    const post = streamCameraVideoViaWebSocket({
      apiUrl: 'https://api.smartsite.test',
      token: 'tok',
      siteId: SITE_ID,
      cameraId: CAMERA_ID,
      metadataVersion: 1,
      onFrame: () => {},
      now: () => BASE_NOW_MS,
      webSocketFactory: (url) => {
        postSocket = new FakeWebSocket(url);
        return postSocket;
      },
    });
    postSocket!.emit('open');
    postSocket!.emit('message', { data: JSON.stringify({ type: 'ready', metadataVersion: 1 }) });
    await Promise.resolve();
    postSocket!.emit('message', { data: new Uint8Array([0xff, 0xd8]) });
    await expect(post).rejects.toMatchObject({ code: 'invalid-response' });
    expect(postSocket!.closeCalls[0]?.code).toBe(1008);
  });

  it('rejects data before ready, duplicate ready, wrong-version ready, duplicate keys, extra fields, and invalid status/code pairs', async () => {
    const preReadyBadMessages = [
      JSON.stringify(makeMediaFrame()),
      JSON.stringify({ type: 'ready', metadataVersion: 1 }), // requested 2
      '{"type":"ready","metadataVersion":2,"metadataVersion":2}',
      JSON.stringify({ type: 'ready', metadataVersion: 2, extra: true }),
      JSON.stringify({ type: 'error', status: 401, code: 'UNAUTHORIZED', message: 'secret' }),
      JSON.stringify({ type: 'error', status: 401, code: 'FORBIDDEN' }),
      '{bad-json',
    ];

    for (const bad of preReadyBadMessages) {
      let socket: FakeWebSocket | null = null;
      const p = streamCameraVideoViaWebSocket({
        apiUrl: 'https://api.smartsite.test',
        token: 'tok',
        siteId: SITE_ID,
        cameraId: CAMERA_ID,
        metadataVersion: 2,
        onFrame: () => {},
        webSocketFactory: (url) => {
          socket = new FakeWebSocket(url);
          return socket;
        },
      });
      socket!.emit('open');
      socket!.emit('message', { data: bad });
      await expect(p).rejects.toMatchObject({ code: 'invalid-response' });
      expect(socket!.closeCalls[0]?.code).toBe(1008);
    }

    // Duplicate ready after ready
    let dupSocket: FakeWebSocket | null = null;
    const dup = streamCameraVideoViaWebSocket({
      apiUrl: 'https://api.smartsite.test',
      token: 'tok',
      siteId: SITE_ID,
      cameraId: CAMERA_ID,
      metadataVersion: 1,
      onFrame: () => {},
      now: () => BASE_NOW_MS,
      webSocketFactory: (url) => {
        dupSocket = new FakeWebSocket(url);
        return dupSocket;
      },
    });
    dupSocket!.emit('open');
    dupSocket!.emit('message', { data: JSON.stringify({ type: 'ready', metadataVersion: 1 }) });
    await Promise.resolve();
    dupSocket!.emit('message', { data: JSON.stringify({ type: 'ready', metadataVersion: 1 }) });
    await expect(dup).rejects.toMatchObject({ code: 'invalid-response' });
    expect(dupSocket!.closeCalls[0]?.code).toBe(1008);
  });

  it('rejects NDJSON line-smuggling, oversize packets, and inbound queue overflow above 2*MAX_CAMERA_MEDIA_FRAME_BYTES', async () => {
    // 1. Line smuggling with newline inside one WS message
    let smuggleSocket: FakeWebSocket | null = null;
    const smuggle = streamCameraVideoViaWebSocket({
      apiUrl: 'https://api.smartsite.test',
      token: 'tok',
      siteId: SITE_ID,
      cameraId: CAMERA_ID,
      metadataVersion: 1,
      onFrame: () => {},
      now: () => BASE_NOW_MS,
      webSocketFactory: (url) => {
        smuggleSocket = new FakeWebSocket(url);
        return smuggleSocket;
      },
    });
    smuggleSocket!.emit('open');
    smuggleSocket!.emit('message', { data: JSON.stringify({ type: 'ready', metadataVersion: 1 }) });
    await Promise.resolve();
    smuggleSocket!.emit('message', {
      data: `${JSON.stringify(makeMediaFrame({ sequenceNumber: '1' }))}\n${JSON.stringify(makeMediaFrame({ sequenceNumber: '2' }))}`,
    });
    await expect(smuggle).rejects.toMatchObject({ code: 'invalid-response' });
    expect(smuggleSocket!.closeCalls[0]?.code).toBe(1008);

    // 2. Oversize message (> MAX_CAMERA_STREAM_LINE_BYTES)
    let oversizeSocket: FakeWebSocket | null = null;
    const oversize = streamCameraVideoViaWebSocket({
      apiUrl: 'https://api.smartsite.test',
      token: 'tok',
      siteId: SITE_ID,
      cameraId: CAMERA_ID,
      metadataVersion: 1,
      onFrame: () => {},
      now: () => BASE_NOW_MS,
      webSocketFactory: (url) => {
        oversizeSocket = new FakeWebSocket(url);
        return oversizeSocket;
      },
    });
    oversizeSocket!.emit('open');
    oversizeSocket!.emit('message', {
      data: JSON.stringify({ type: 'ready', metadataVersion: 1 }),
    });
    await Promise.resolve();
    oversizeSocket!.emit('message', { data: 'a'.repeat(MAX_CAMERA_STREAM_LINE_BYTES + 1) });
    await expect(oversize).rejects.toMatchObject({ code: 'invalid-response' });
    expect(oversizeSocket!.closeCalls[0]?.code).toBe(1009);

    // 3. Unread inbound queue overflow (> 2 * MAX_CAMERA_MEDIA_FRAME_BYTES)
    let floodSocket: FakeWebSocket | null = null;
    const openPromise = openCameraPreviewWebSocketStream({
      apiUrl: 'https://api.smartsite.test',
      token: 'tok',
      siteId: SITE_ID,
      cameraId: CAMERA_ID,
      metadataVersion: 1,
      webSocketFactory: (url) => {
        floodSocket = new FakeWebSocket(url);
        return floodSocket;
      },
    });
    floodSocket!.emit('open');
    floodSocket!.emit('message', { data: JSON.stringify({ type: 'ready', metadataVersion: 1 }) });
    const opened = await openPromise;

    expect(MAX_CAMERA_PREVIEW_WS_QUEUE_BYTES).toBe(MAX_CAMERA_STREAM_LINE_BYTES * 2);
    // Push 3 messages of 200,000 bytes each (~600,000 > 524,288) without reading from stream
    const bigPayload = JSON.stringify({ pad: 'x'.repeat(200_000) });
    floodSocket!.emit('message', { data: bigPayload });
    floodSocket!.emit('message', { data: bigPayload });
    floodSocket!.emit('message', { data: bigPayload });

    expect(floodSocket!.closeCalls[0]?.code).toBe(1009);
    const reader = opened.stream.getReader();
    await expect(
      (async () => {
        while (true) {
          const { done } = await reader.read();
          if (done) break;
        }
      })(),
    ).rejects.toMatchObject({ code: 'invalid-response' });
  });

  it('maps abnormal close (1006) and socket error to network error, and protocol close (1008/1009) to invalid-response', async () => {
    for (const [closeCode, expectedCode] of [
      [1006, 'network'],
      [1008, 'invalid-response'],
      [1009, 'invalid-response'],
    ] as const) {
      let socket: FakeWebSocket | null = null;
      const p = streamCameraVideoViaWebSocket({
        apiUrl: 'https://api.smartsite.test',
        token: 'tok',
        siteId: SITE_ID,
        cameraId: CAMERA_ID,
        metadataVersion: 1,
        onFrame: () => {},
        now: () => BASE_NOW_MS,
        webSocketFactory: (url) => {
          socket = new FakeWebSocket(url);
          return socket;
        },
      });
      socket!.emit('open');
      socket!.emit('message', { data: JSON.stringify({ type: 'ready', metadataVersion: 1 }) });
      await Promise.resolve();
      socket!.emit('close', { code: closeCode });
      await expect(p).rejects.toMatchObject({ code: expectedCode });
    }

    let errSocket: FakeWebSocket | null = null;
    const errPromise = streamCameraVideoViaWebSocket({
      apiUrl: 'https://api.smartsite.test',
      token: 'tok',
      siteId: SITE_ID,
      cameraId: CAMERA_ID,
      metadataVersion: 1,
      onFrame: () => {},
      now: () => BASE_NOW_MS,
      webSocketFactory: (url) => {
        errSocket = new FakeWebSocket(url);
        return errSocket;
      },
    });
    errSocket!.emit('open');
    errSocket!.emit('message', { data: JSON.stringify({ type: 'ready', metadataVersion: 1 }) });
    await Promise.resolve();
    errSocket!.emit('error', {});
    await expect(errPromise).rejects.toMatchObject({ code: 'network' });
    expect(errSocket!.closeCalls.length).toBe(1);
  });
});

describe('live face protocol compatibility', () => {
  function open() {
    const sockets: FakeWebSocket[] = [];
    const request = openCameraPreviewWebSocketStream({
      apiUrl: 'https://api.smartsite.test',
      token: 'same-token',
      siteId: SITE_ID,
      cameraId: CAMERA_ID,
      metadataVersion: 2,
      webSocketFactory: (url) => {
        const socket = new FakeWebSocket(url);
        sockets.push(socket);
        return socket;
      },
    });
    sockets[0]!.emit('open');
    return { request, sockets };
  }
  it('retries a silent 1008 before ready with the same scoped v2 credentials but no live names', async () => {
    const { request, sockets } = open();
    const reject = request.catch(() => undefined);
    sockets[0]!.emit('close', { code: 1008 });
    await Promise.resolve();
    expect(sockets).toHaveLength(2);
    sockets[1]!.emit('open');
    expect(sockets[1]!.url).toBe(sockets[0]!.url);
    expect(sockets[1]!.sent).toEqual([
      JSON.stringify({ type: 'authenticate', accessToken: 'same-token', metadataVersion: 2 }),
    ]);
    sockets[1]!.emit('message', { data: JSON.stringify({ type: 'ready', metadataVersion: 2 }) });
    const result = await reject;
    expect(result?.liveFaceRequested).toBe(false);
    result?.close();
  });
  it('stops after one compatibility attempt', async () => {
    const { request, sockets } = open();
    const rejected = expect(request).rejects.toMatchObject({ code: 'invalid-response' });
    sockets[0]!.emit('close', { code: 1008 });
    await Promise.resolve();
    sockets[1]!.emit('open');
    sockets[1]!.emit('close', { code: 1008 });
    await rejected;
    expect(sockets).toHaveLength(2);
  });
  it('does not downgrade an explicit forbidden reply or an established stream', async () => {
    const explicit = open();
    explicit.sockets[0]!.emit('close', { code: 1008, reason: 'Forbidden' });
    await expect(explicit.request).rejects.toMatchObject({ code: 'invalid-response' });
    expect(explicit.sockets).toHaveLength(1);
    const denied = open();
    denied.sockets[0]!.emit('message', {
      data: JSON.stringify({ type: 'error', status: 403, code: 'FORBIDDEN' }),
    });
    denied.sockets[0]!.emit('close', { code: 1008 });
    await expect(denied.request).rejects.toMatchObject({ status: 403 });
    expect(denied.sockets).toHaveLength(1);
    const active = open();
    active.sockets[0]!.emit('message', {
      data: JSON.stringify({ type: 'ready', metadataVersion: 2 }),
    });
    const stream = await active.request;
    active.sockets[0]!.emit('close', { code: 1008 });
    await expect(stream.stream.getReader().read()).rejects.toMatchObject({
      code: 'invalid-response',
    });
    expect(active.sockets).toHaveLength(1);
  });
});
