import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  CAMERA_OVERLAY_METADATA_VERSION,
  MAX_CAMERA_OVERLAY_METADATA_LINE_BYTES,
  SmartSiteManagementClient,
  createCameraMediaStreamValidationState,
  processCameraMediaNdjsonStream,
  registerSessionCredential,
  unregisterSessionCredential,
  validateCameraMediaFrameEnvelope,
  validateCameraOverlayMetadataEnvelope,
  type CameraMediaFrame,
  type CameraOverlayMetadataFrame,
} from '../src/index';

const SESSION_A = '11111111-1111-4111-8111-111111111111';
const SESSION_B = '22222222-2222-4222-8222-222222222222';
const REGION_A = '44444444-4444-4444-8444-444444444444';
const BASE_NOW_MS = Date.parse('2026-11-27T01:30:01.000Z');

function makeMediaFrame(overrides?: Partial<CameraMediaFrame>): CameraMediaFrame {
  return {
    type: 'media-frame',
    mediaVersion: 1,
    cameraExternalId: 'CAM-NORTH-01',
    sessionId: SESSION_A,
    sequenceNumber: '1',
    capturedAt: '2026-11-27T01:30:00.000Z',
    width: 640,
    height: 360,
    imageDataUrl: 'data:image/jpeg;base64,/9j/2Q==',
    ...overrides,
  };
}

function makeOverlayFrame(
  overrides?: Partial<CameraOverlayMetadataFrame>,
): CameraOverlayMetadataFrame {
  return {
    type: 'overlay-metadata',
    overlayVersion: CAMERA_OVERLAY_METADATA_VERSION,
    sourceKind: 'LIVE',
    cameraExternalId: 'CAM-NORTH-01',
    sessionId: SESSION_A,
    sequenceNumber: '1',
    capturedAt: '2026-11-27T01:30:00.000Z',
    width: 1280,
    height: 720,
    zoneAnchor: 'BOTTOM_CENTER',
    zonePolygons: [
      {
        regionId: REGION_A,
        geometryVersion: 3,
        coordinates: [
          [0.1, 0.15],
          [0.9, 0.15],
          [0.9, 0.92],
          [0.1, 0.92],
        ],
      },
    ],
    detections: [
      {
        trackId: 7,
        confidence: 0.94,
        active: true,
        label: 'MISSING HARD HAT',
        boundingBox: {
          x1: 0.22,
          y1: 0.18,
          x2: 0.44,
          y2: 0.84,
          coordinateSpace: 'NORMALIZED_0_1',
        },
        ppeStatus: {
          HARD_HAT: 'MISSING',
          SAFETY_VEST: 'PRESENT',
          GLOVES: 'MISSING',
        },
        alertState: 'CONFIRMED',
        confirmedMissingItems: ['HARD_HAT'],
        regionId: REGION_A,
      },
    ],
    zoneDetections: [
      {
        trackId: 7,
        confidence: 0.94,
        active: true,
        label: 'ZONE ENTRY',
        boundingBox: {
          x1: 0.22,
          y1: 0.18,
          x2: 0.44,
          y2: 0.84,
          coordinateSpace: 'NORMALIZED_0_1',
        },
        ppeStatus: {
          HARD_HAT: 'MISSING',
          SAFETY_VEST: 'PRESENT',
        },
        alertState: 'CONFIRMED',
        regionId: REGION_A,
      },
    ],
    modelObjects: {
      modelFamily: 'yolo11s',
      experimental: true,
      scope: 'OBJECT_DETECTION_ONLY',
      artifactId: 'yolo11s-ppe-8fam-candidate-v1',
      artifactSha256: 'e'.repeat(64),
      detections: [
        {
          classId: 2,
          className: 'NO-Hardhat',
          confidence: 0.91,
          boundingBox: {
            x1: 0.27,
            y1: 0.18,
            x2: 0.37,
            y2: 0.29,
            coordinateSpace: 'NORMALIZED_0_1',
          },
        },
        {
          classId: 13,
          className: 'fullbody-Harness',
          confidence: 0.88,
          boundingBox: {
            x1: 0.25,
            y1: 0.3,
            x2: 0.4,
            y2: 0.6,
            coordinateSpace: 'NORMALIZED_0_1',
          },
        },
      ],
    },
    ...overrides,
  };
}

function chunksFromBytes(chunks: Uint8Array[]): ReadableStream<Uint8Array> {
  let index = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      const chunk = chunks[index++];
      if (chunk === undefined) controller.close();
      else controller.enqueue(chunk);
    },
  });
}

function ndjsonResponse(textOrChunks: string | Uint8Array[]): Response {
  const body =
    typeof textOrChunks === 'string'
      ? chunksFromBytes([new TextEncoder().encode(textOrChunks)])
      : chunksFromBytes(textOrChunks);
  return new Response(body, {
    status: 200,
    headers: { 'Content-Type': 'application/x-ndjson' },
  });
}

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('SmartSiteManagementClient.streamCameraVideo opt-in media metadata', () => {
  it('omits query parameters for default raw-only callers and sends metadataVersion=1 only on opt-in', async () => {
    const client = new SmartSiteManagementClient('https://api.example.test');
    const fetchSpy = vi
      .fn()
      .mockImplementation(async () =>
        ndjsonResponse(`${JSON.stringify(makeMediaFrame({ sequenceNumber: '1' }))}\n`),
      );
    vi.stubGlobal('fetch', fetchSpy);

    const onOverlayDefault = vi.fn();
    await client.streamCameraVideo('secret-token', 'site-1', 'cam-1', () => {}, {
      now: () => BASE_NOW_MS,
      onOverlayMetadata: onOverlayDefault,
    });
    expect(fetchSpy.mock.calls[0]?.[0]).toBe(
      'https://api.example.test/api/v1/sites/site-1/cameras/cam-1/video-stream',
    );
    expect(onOverlayDefault).not.toHaveBeenCalled();

    const overlays: CameraOverlayMetadataFrame[] = [];
    const rawFrames: CameraMediaFrame[] = [];
    fetchSpy.mockImplementationOnce(async () =>
      ndjsonResponse(
        `${JSON.stringify(makeMediaFrame({ sequenceNumber: '1' }))}\n${JSON.stringify(
          makeOverlayFrame({ sequenceNumber: '1' }),
        )}\n`,
      ),
    );
    await client.streamCameraVideo(
      'secret-token',
      'site-1',
      'cam-1',
      (frame) => rawFrames.push(frame),
      {
        now: () => BASE_NOW_MS,
        overlayMetadataVersion: 1,
        onOverlayMetadata: (overlay) => overlays.push(overlay),
      },
    );

    expect(fetchSpy.mock.calls[1]?.[0]).toBe(
      'https://api.example.test/api/v1/sites/site-1/cameras/cam-1/video-stream?metadataVersion=1',
    );
    expect(fetchSpy.mock.calls[1]?.[1]).toMatchObject({
      method: 'GET',
      cache: 'no-store',
      redirect: 'error',
      headers: {
        Accept: 'application/x-ndjson',
        Authorization: 'Bearer secret-token',
      },
    });
    expect(rawFrames).toHaveLength(1);
    expect(overlays).toHaveLength(1);
    expect(overlays[0]?.sequenceNumber).toBe('1');
    expect('imageDataUrl' in overlays[0]!).toBe(false);
  });

  it('rejects invalid opt-in version or non-function callback before fetching', async () => {
    const client = new SmartSiteManagementClient('https://api.example.test');
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    for (const badVersion of [0, 3, -1, 1.5, NaN, '1', null, true, {}]) {
      await expect(
        client.streamCameraVideo('token', 'site-1', 'cam-1', () => {}, {
          overlayMetadataVersion: badVersion as never,
        }),
      ).rejects.toBeInstanceOf(RangeError);
    }

    await expect(
      client.streamCameraVideo('token', 'site-1', 'cam-1', () => {}, {
        overlayMetadataVersion: 1,
        onOverlayMetadata: 'not-a-function' as never,
      }),
    ).rejects.toBeInstanceOf(TypeError);

    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('preserves old raw-only server responses safely even when opt-in is enabled', async () => {
    const client = new SmartSiteManagementClient('https://api.example.test');
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          ndjsonResponse(
            `${JSON.stringify(makeMediaFrame({ sequenceNumber: '1' }))}\n${JSON.stringify(
              makeMediaFrame({ sequenceNumber: '2', capturedAt: '2026-11-27T01:30:00.200Z' }),
            )}\n`,
          ),
        ),
    );

    const rawSeqs: string[] = [];
    const onOverlay = vi.fn();
    await client.streamCameraVideo(
      'token',
      'site-1',
      'cam-1',
      (frame) => rawSeqs.push(frame.sequenceNumber),
      {
        now: () => BASE_NOW_MS,
        overlayMetadataVersion: 1,
        onOverlayMetadata: onOverlay,
      },
    );

    expect(rawSeqs).toEqual(['1', '2']);
    expect(onOverlay).not.toHaveBeenCalled();
  });

  it('rejects unexpected overlay-metadata when caller did not opt in without calling callbacks', async () => {
    const client = new SmartSiteManagementClient('https://api.example.test');
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          ndjsonResponse(
            `${JSON.stringify(makeMediaFrame({ sequenceNumber: '1' }))}\n${JSON.stringify(
              makeOverlayFrame({ sequenceNumber: '1' }),
            )}\n`,
          ),
        ),
    );

    const rawFrames: CameraMediaFrame[] = [];
    const onOverlay = vi.fn();
    await expect(
      client.streamCameraVideo('token', 'site-1', 'cam-1', (f) => rawFrames.push(f), {
        now: () => BASE_NOW_MS,
        onOverlayMetadata: onOverlay,
      }),
    ).rejects.toMatchObject({ code: 'invalid-response' });

    expect(rawFrames).toHaveLength(1);
    expect(onOverlay).not.toHaveBeenCalled();
  });

  it('delivers late overlay asynchronously over an advancing ordered raw stream without conflating frames', async () => {
    const raw1 = makeMediaFrame({ sequenceNumber: '1', capturedAt: '2026-11-27T01:30:00.000Z' });
    const raw2 = makeMediaFrame({ sequenceNumber: '2', capturedAt: '2026-11-27T01:30:00.120Z' });
    const raw3 = makeMediaFrame({ sequenceNumber: '3', capturedAt: '2026-11-27T01:30:00.240Z' });
    const lateOverlay1 = makeOverlayFrame({
      sequenceNumber: '1',
      capturedAt: '2026-11-27T01:30:00.000Z',
    });
    const overlay3 = makeOverlayFrame({
      sequenceNumber: '3',
      capturedAt: '2026-11-27T01:30:00.240Z',
    });

    const enc = new TextEncoder();
    const events: string[] = [];
    let resolveRaw2!: () => void;
    const raw2Seen = new Promise<void>((resolve) => {
      resolveRaw2 = resolve;
    });

    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        controller.enqueue(enc.encode(`${JSON.stringify(raw1)}\n`));
        controller.enqueue(enc.encode(`${JSON.stringify(raw2)}\n`));
        await raw2Seen;
        controller.enqueue(enc.encode(`${JSON.stringify(lateOverlay1)}\n`));
        controller.enqueue(enc.encode(`${JSON.stringify(raw3)}\n`));
        controller.enqueue(enc.encode(`${JSON.stringify(overlay3)}\n`));
        controller.close();
      },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(stream, {
          status: 200,
          headers: { 'Content-Type': 'application/x-ndjson' },
        }),
      ),
    );

    const client = new SmartSiteManagementClient('https://api.example.test');
    await client.streamCameraVideo(
      'token',
      'site-1',
      'cam-1',
      (frame) => {
        events.push(`raw:${frame.sequenceNumber}`);
        if (frame.sequenceNumber === '2') resolveRaw2();
      },
      {
        now: () => BASE_NOW_MS,
        overlayMetadataVersion: 1,
        onOverlayMetadata: (overlay) => {
          events.push(`overlay:${overlay.sequenceNumber}:${overlay.capturedAt}`);
        },
      },
    );
    events.push('done');

    expect(events).toEqual([
      'raw:1',
      'raw:2',
      'overlay:1:2026-11-27T01:30:00.000Z',
      'raw:3',
      'overlay:3:2026-11-27T01:30:00.240Z',
      'done',
    ]);
  });

  it('handles multi-byte UTF-8 overlay labels split mid-character across arbitrary chunk boundaries', async () => {
    const raw1 = makeMediaFrame({ sequenceNumber: '1' });
    const utf8Overlay = makeOverlayFrame({
      sequenceNumber: '1',
      detections: [
        {
          trackId: 9,
          confidence: 0.92,
          active: true,
          label: 'Mũ bảo hộ ⚠️ — Thiếu dây đai 🚀',
          boundingBox: {
            x1: 0.1,
            y1: 0.2,
            x2: 0.4,
            y2: 0.8,
            coordinateSpace: 'NORMALIZED_0_1',
          },
          ppeStatus: { HARD_HAT: 'MISSING', SAFETY_VEST: 'PRESENT' },
          alertState: 'CONFIRMED',
          confirmedMissingItems: ['HARD_HAT'],
        },
      ],
    });

    const wireBytes = new TextEncoder().encode(
      `${JSON.stringify(raw1)}\r\n${JSON.stringify(utf8Overlay)}\r\n`,
    );
    // Split intentionally into tiny 3-byte chunks so 3-byte Vietnamese and 4-byte emoji codepoints split across chunks.
    const splitChunks: Uint8Array[] = [];
    for (let i = 0; i < wireBytes.byteLength; i += 3) {
      splitChunks.push(wireBytes.subarray(i, Math.min(i + 3, wireBytes.byteLength)));
    }

    const overlays: CameraOverlayMetadataFrame[] = [];
    await processCameraMediaNdjsonStream(chunksFromBytes(splitChunks), () => {}, {
      now: () => BASE_NOW_MS,
      overlayMetadataVersion: 1,
      onOverlayMetadata: (o) => overlays.push(o),
    });

    expect(overlays).toHaveLength(1);
    expect(overlays[0]?.detections[0]?.label).toBe('Mũ bảo hộ ⚠️ — Thiếu dây đai 🚀');
  });

  it('enforces strict same camera/session and rejects ahead, duplicate, regressing, or stale scope', async () => {
    const now = () => BASE_NOW_MS;

    // 1. Reject overlay before any raw media-frame establishes stream scope
    await expect(
      processCameraMediaNdjsonStream(
        chunksFromBytes([new TextEncoder().encode(`${JSON.stringify(makeOverlayFrame())}\n`)]),
        () => {},
        { now, overlayMetadataVersion: 1, expectedCameraExternalId: 'CAM-NORTH-01' },
      ),
    ).rejects.toMatchObject({ code: 'invalid-response' });

    // 2. Reject different cameraExternalId even when expectedCameraExternalId was omitted
    await expect(
      processCameraMediaNdjsonStream(
        chunksFromBytes([
          new TextEncoder().encode(
            `${JSON.stringify(makeMediaFrame({ cameraExternalId: 'CAM-NORTH-01', sequenceNumber: '1' }))}\n${JSON.stringify(
              makeOverlayFrame({ cameraExternalId: 'CAM-OTHER-02', sequenceNumber: '1' }),
            )}\n`,
          ),
        ]),
        () => {},
        { now, overlayMetadataVersion: 1 },
      ),
    ).rejects.toMatchObject({ code: 'invalid-response' });

    // 3. Reject stale sessionId after raw reconnect switches from SESSION_A to SESSION_B
    await expect(
      processCameraMediaNdjsonStream(
        chunksFromBytes([
          new TextEncoder().encode(
            `${JSON.stringify(makeMediaFrame({ sessionId: SESSION_A, sequenceNumber: '1' }))}\n${JSON.stringify(
              makeMediaFrame({
                sessionId: SESSION_B,
                sequenceNumber: '0',
                capturedAt: '2026-11-27T01:30:00.200Z',
              }),
            )}\n${JSON.stringify(makeOverlayFrame({ sessionId: SESSION_A, sequenceNumber: '1' }))}\n`,
          ),
        ]),
        () => {},
        { now, overlayMetadataVersion: 1 },
      ),
    ).rejects.toMatchObject({ code: 'invalid-response' });

    // 4. Reject ahead sequence (overlay seq 2 while raw at seq 1)
    await expect(
      processCameraMediaNdjsonStream(
        chunksFromBytes([
          new TextEncoder().encode(
            `${JSON.stringify(makeMediaFrame({ sequenceNumber: '1' }))}\n${JSON.stringify(
              makeOverlayFrame({ sequenceNumber: '2' }),
            )}\n`,
          ),
        ]),
        () => {},
        { now, overlayMetadataVersion: 1 },
      ),
    ).rejects.toMatchObject({ code: 'invalid-response' });

    // 5. Reject ahead timestamp even on same sequence / mismatched raw timestamp
    const state = createCameraMediaStreamValidationState();
    validateCameraMediaFrameEnvelope(
      makeMediaFrame({ sequenceNumber: '1', capturedAt: '2026-11-27T01:30:00.000Z' }),
      state,
      { now },
    );
    expect(() =>
      validateCameraOverlayMetadataEnvelope(
        makeOverlayFrame({ sequenceNumber: '1', capturedAt: '2026-11-27T01:30:00.100Z' }),
        state,
        { now },
      ),
    ).toThrowError(ApiError);

    // 6. Reject duplicate / regressing overlay sequence & stale/future timestamps
    validateCameraMediaFrameEnvelope(
      makeMediaFrame({ sequenceNumber: '2', capturedAt: '2026-11-27T01:30:00.200Z' }),
      state,
      { now },
    );
    validateCameraOverlayMetadataEnvelope(
      makeOverlayFrame({ sequenceNumber: '2', capturedAt: '2026-11-27T01:30:00.200Z' }),
      state,
      { now },
    );
    expect(() =>
      validateCameraOverlayMetadataEnvelope(
        makeOverlayFrame({ sequenceNumber: '2', capturedAt: '2026-11-27T01:30:00.200Z' }),
        state,
        { now },
      ),
    ).toThrowError(/Stale or duplicate/);
    expect(() =>
      validateCameraOverlayMetadataEnvelope(
        makeOverlayFrame({ sequenceNumber: '1', capturedAt: '2026-11-27T01:30:00.000Z' }),
        state,
        { now },
      ),
    ).toThrowError(/Stale or duplicate/);
    expect(() =>
      validateCameraOverlayMetadataEnvelope(
        makeOverlayFrame({ sequenceNumber: '3', capturedAt: '2026-11-27T01:29:59.000Z' }),
        (() => {
          const s = createCameraMediaStreamValidationState();
          validateCameraMediaFrameEnvelope(
            makeMediaFrame({ sequenceNumber: '3', capturedAt: '2026-11-27T01:29:59.000Z' }),
            s,
            { now: () => Date.parse('2026-11-27T01:30:00.000Z') },
          );
          return s;
        })(),
        { now: () => Date.parse('2026-11-27T01:30:01.000Z') }, // age == 2000ms -> stale!
      ),
    ).toThrowError(/stale/);
  });

  it('rejects BOM bytes, duplicate JSON keys, image fields, REPLAY sourceKind, and >32KiB overlays via canonical parser', async () => {
    const raw1 = makeMediaFrame({ sequenceNumber: '1' });
    const enc = new TextEncoder();

    // UTF-8 BOM on overlay line
    const bomBytes = new Uint8Array([
      0xef,
      0xbb,
      0xbf,
      ...enc.encode(`${JSON.stringify(makeOverlayFrame())}\n`),
    ]);
    await expect(
      processCameraMediaNdjsonStream(
        chunksFromBytes([enc.encode(`${JSON.stringify(raw1)}\n`), bomBytes]),
        () => {},
        { now: () => BASE_NOW_MS, overlayMetadataVersion: 1 },
      ),
    ).rejects.toMatchObject({ code: 'invalid-response' });

    // Duplicate JSON key
    const dupJson = `${JSON.stringify(makeOverlayFrame()).slice(0, -1)},"sourceKind":"LIVE"}\n`;
    await expect(
      processCameraMediaNdjsonStream(
        chunksFromBytes([enc.encode(`${JSON.stringify(raw1)}\n`), enc.encode(dupJson)]),
        () => {},
        { now: () => BASE_NOW_MS, overlayMetadataVersion: 1 },
      ),
    ).rejects.toMatchObject({ code: 'invalid-response' });

    // Forbidden imageDataUrl key on overlay-metadata
    const withImage = { ...makeOverlayFrame(), imageDataUrl: 'data:image/jpeg;base64,/9j/2Q==' };
    await expect(
      processCameraMediaNdjsonStream(
        chunksFromBytes([
          enc.encode(`${JSON.stringify(raw1)}\n`),
          enc.encode(`${JSON.stringify(withImage)}\n`),
        ]),
        () => {},
        { now: () => BASE_NOW_MS, overlayMetadataVersion: 1 },
      ),
    ).rejects.toMatchObject({ code: 'invalid-response' });

    // REPLAY sourceKind rejected
    const replayOverlay = { ...makeOverlayFrame(), sourceKind: 'REPLAY' };
    await expect(
      processCameraMediaNdjsonStream(
        chunksFromBytes([
          enc.encode(`${JSON.stringify(raw1)}\n`),
          enc.encode(`${JSON.stringify(replayOverlay)}\n`),
        ]),
        () => {},
        { now: () => BASE_NOW_MS, overlayMetadataVersion: 1 },
      ),
    ).rejects.toMatchObject({ code: 'invalid-response' });

    // Exceeds 32 KiB limit on overlay-metadata line
    const oversizedOverlay = makeOverlayFrame({
      detections: [
        {
          trackId: 1,
          confidence: 0.9,
          active: true,
          label: 'X'.repeat(120),
          boundingBox: { x1: 0.1, y1: 0.1, x2: 0.5, y2: 0.8 },
          ppeStatus: { HARD_HAT: 'PRESENT', SAFETY_VEST: 'PRESENT' },
        },
      ],
      zonePolygons: Array.from({ length: 64 }, (_, i) => ({
        regionId: `44444444-4444-4444-8444-${String(i).padStart(12, '0')}`,
        geometryVersion: 1,
        coordinates: Array.from({ length: 48 }, () => [0.1, 0.2] as [number, number]),
      })),
    });
    const oversizedBytes = enc.encode(`${JSON.stringify(oversizedOverlay)}\n`);
    expect(oversizedBytes.byteLength).toBeGreaterThan(MAX_CAMERA_OVERLAY_METADATA_LINE_BYTES);
    await expect(
      processCameraMediaNdjsonStream(
        chunksFromBytes([enc.encode(`${JSON.stringify(raw1)}\n`), oversizedBytes]),
        () => {},
        { now: () => BASE_NOW_MS, overlayMetadataVersion: 1 },
      ),
    ).rejects.toMatchObject({ code: 'invalid-response' });
  });

  it('halts callbacks immediately when caller aborts mid-chunk (stale scope safety)', async () => {
    const controller = new AbortController();
    const raw1 = makeMediaFrame({ sequenceNumber: '1' });
    const overlay1 = makeOverlayFrame({ sequenceNumber: '1' });
    const combinedChunk = new TextEncoder().encode(
      `${JSON.stringify(raw1)}\n${JSON.stringify(overlay1)}\n`,
    );

    const onOverlay = vi.fn();
    await expect(
      processCameraMediaNdjsonStream(
        chunksFromBytes([combinedChunk]),
        () => {
          controller.abort();
        },
        {
          now: () => BASE_NOW_MS,
          signal: controller.signal,
          overlayMetadataVersion: 1,
          onOverlayMetadata: onOverlay,
        },
      ),
    ).rejects.toMatchObject({ code: 'cancelled' });

    expect(onOverlay).not.toHaveBeenCalled();
  });

  it('never resends automatically after auth failures and preserves session/retry lifecycle cleanly', async () => {
    // A. Default client: 401 and 403 fail immediately in 1 fetch (never fallback to raw-only URL, never resend).
    const token = 'expired-optin-token';
    registerSessionCredential(token, 'site-1:cam-1');
    const expiredEvents: CustomEvent[] = [];
    const onExpired = (ev: Event) => expiredEvents.push(ev as CustomEvent);
    if (typeof window !== 'undefined') {
      window.addEventListener('smartsite:session-expired', onExpired);
    }
    try {
      const client = new SmartSiteManagementClient('https://api.example.test');
      const fetch401 = vi
        .fn()
        .mockResolvedValue(
          new Response(JSON.stringify({ message: 'Unauthorized' }), { status: 401 }),
        );
      vi.stubGlobal('fetch', fetch401);

      await expect(
        client.streamCameraVideo(token, 'site-1', 'cam-1', () => {}, {
          overlayMetadataVersion: 1,
        }),
      ).rejects.toMatchObject({ code: 'http', status: 401 });
      expect(fetch401).toHaveBeenCalledOnce();
      expect(fetch401.mock.calls[0]?.[0]).toContain('?metadataVersion=1');
      if (typeof window !== 'undefined') {
        expect(expiredEvents).toHaveLength(1);
      }

      const fetch403 = vi
        .fn()
        .mockResolvedValue(new Response(JSON.stringify({ message: 'Forbidden' }), { status: 403 }));
      vi.stubGlobal('fetch', fetch403);
      await expect(
        client.streamCameraVideo(token, 'site-1', 'cam-1', () => {}, {
          overlayMetadataVersion: 1,
        }),
      ).rejects.toMatchObject({ code: 'http', status: 403 });
      expect(fetch403).toHaveBeenCalledOnce();
    } finally {
      if (typeof window !== 'undefined') {
        window.removeEventListener('smartsite:session-expired', onExpired);
      }
      unregisterSessionCredential(token, 'site-1:cam-1');
    }

    // B. ManagementSession: 403 never refreshes/resends; 401 refreshes once preserving opt-in URL and never resends after 2nd 401.
    let currentToken = 'old-token';
    const sessionAdapter = {
      getAccessToken: vi.fn(() => currentToken),
      refreshAccessToken: vi.fn(async () => (currentToken = 'fresh-token')),
      onUnauthorized: vi.fn(),
      signal: new AbortController().signal,
    };
    const sessionClient = new SmartSiteManagementClient('https://api.example.test', sessionAdapter);

    // 403 under ManagementSession -> 1 call, 0 refresh
    const session403Fetch = vi
      .fn()
      .mockResolvedValue(new Response(JSON.stringify({ message: 'Forbidden' }), { status: 403 }));
    vi.stubGlobal('fetch', session403Fetch);
    await expect(
      sessionClient.streamCameraVideo('old-token', 'site-1', 'cam-1', () => {}, {
        overlayMetadataVersion: 1,
      }),
    ).rejects.toMatchObject({ code: 'http', status: 403 });
    expect(session403Fetch).toHaveBeenCalledOnce();
    expect(sessionAdapter.refreshAccessToken).not.toHaveBeenCalled();

    // Double 401 under ManagementSession -> single refresh preserving ?metadataVersion=1 -> halts via onUnauthorized
    const double401Fetch = vi.fn(
      async () => new Response(JSON.stringify({ message: 'Unauthorized' }), { status: 401 }),
    );
    vi.stubGlobal('fetch', double401Fetch);
    await expect(
      sessionClient.streamCameraVideo('old-token', 'site-1', 'cam-1', () => {}, {
        overlayMetadataVersion: 1,
      }),
    ).rejects.toMatchObject({ code: 'http', status: 401 });
    expect(double401Fetch).toHaveBeenCalledTimes(2);
    expect(double401Fetch.mock.calls[0]?.[0]).toContain('?metadataVersion=1');
    expect(double401Fetch.mock.calls[1]?.[0]).toContain('?metadataVersion=1');
    expect(sessionAdapter.refreshAccessToken).toHaveBeenCalledOnce();
    expect(sessionAdapter.onUnauthorized).toHaveBeenCalledOnce();

    // C. Caller retry lifecycle: transient 429 (with Retry-After) -> 200 stream (raw 5 + overlay 5) -> EOF -> retry connects fresh (raw 1 + overlay 1).
    const plainClient = new SmartSiteManagementClient('https://api.example.test');
    const attemptFetch = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ message: 'Too many viewers' }), {
          status: 429,
          headers: { 'Retry-After': '3', 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        ndjsonResponse(
          `${JSON.stringify(makeMediaFrame({ sequenceNumber: '5' }))}\n${JSON.stringify(
            makeOverlayFrame({ sequenceNumber: '5' }),
          )}\n`,
        ),
      )
      .mockResolvedValueOnce(
        ndjsonResponse(
          `${JSON.stringify(makeMediaFrame({ sessionId: SESSION_B, sequenceNumber: '1' }))}\n${JSON.stringify(
            makeOverlayFrame({ sessionId: SESSION_B, sequenceNumber: '1' }),
          )}\n`,
        ),
      );
    vi.stubGlobal('fetch', attemptFetch);

    await expect(
      plainClient.streamCameraVideo('tok', 'site-1', 'cam-1', () => {}, {
        now: () => BASE_NOW_MS,
        overlayMetadataVersion: 1,
      }),
    ).rejects.toMatchObject({ code: 'http', status: 429, retryAfterSeconds: 3 });

    const retryRaw: string[] = [];
    const retryOverlay: string[] = [];
    await plainClient.streamCameraVideo(
      'tok',
      'site-1',
      'cam-1',
      (f) => retryRaw.push(`${f.sessionId}:${f.sequenceNumber}`),
      {
        now: () => BASE_NOW_MS,
        overlayMetadataVersion: 1,
        onOverlayMetadata: (o) => retryOverlay.push(`${o.sessionId}:${o.sequenceNumber}`),
      },
    );
    // Second retry invocation starts with fresh validation state even if sequence resets to 1 on new session.
    await plainClient.streamCameraVideo(
      'tok',
      'site-1',
      'cam-1',
      (f) => retryRaw.push(`${f.sessionId}:${f.sequenceNumber}`),
      {
        now: () => BASE_NOW_MS,
        overlayMetadataVersion: 1,
        onOverlayMetadata: (o) => retryOverlay.push(`${o.sessionId}:${o.sequenceNumber}`),
      },
    );

    expect(attemptFetch).toHaveBeenCalledTimes(3);
    expect(retryRaw).toEqual([`${SESSION_A}:5`, `${SESSION_B}:1`]);
    expect(retryOverlay).toEqual([`${SESSION_A}:5`, `${SESSION_B}:1`]);
  });

  it('supports equivalent timezone instants, intermediate skipped raw sequences, future rejection, session refresh recovery, and header-only timeouts', async () => {
    // 1. Equivalent UTC vs +07:00 instant matches retained raw identity; intermediate overlay allowed when bounded monotonically
    const now = () => BASE_NOW_MS;
    const s = createCameraMediaStreamValidationState();
    validateCameraMediaFrameEnvelope(
      makeMediaFrame({ sequenceNumber: '1', capturedAt: '2026-11-27T01:30:00.000Z' }),
      s,
      { now },
    );
    validateCameraMediaFrameEnvelope(
      makeMediaFrame({ sequenceNumber: '3', capturedAt: '2026-11-27T01:30:00.300Z' }),
      s,
      { now },
    );
    expect(
      validateCameraOverlayMetadataEnvelope(
        makeOverlayFrame({ sequenceNumber: '1', capturedAt: '2026-11-27T08:30:00+07:00' }),
        s,
        { now },
      ).sequenceNumber,
    ).toBe('1');
    expect(
      validateCameraOverlayMetadataEnvelope(
        makeOverlayFrame({ sequenceNumber: '2', capturedAt: '2026-11-27T01:30:00.150Z' }),
        s,
        { now },
      ).sequenceNumber,
    ).toBe('2');

    // Reject far-future overlay (> 1000ms ahead of now)
    expect(() =>
      validateCameraOverlayMetadataEnvelope(
        makeOverlayFrame({ sequenceNumber: '3', capturedAt: '2026-11-27T01:30:02.500Z' }),
        s,
        { now },
      ),
    ).toThrowError(/too far in the future/);

    // 2. Refresh recovery once preserves ?metadataVersion=1 URL and failing refresh never resends
    let tokenVal = 'expired-tok';
    const adapterRecover = {
      getAccessToken: vi.fn(() => tokenVal),
      refreshAccessToken: vi.fn(async () => (tokenVal = 'renewed-tok')),
      onUnauthorized: vi.fn(),
      signal: new AbortController().signal,
    };
    const recoverClient = new SmartSiteManagementClient('https://api.example.test', adapterRecover);
    const recoverFetch = vi
      .fn()
      .mockResolvedValueOnce(new Response('{}', { status: 401 }))
      .mockResolvedValueOnce(
        ndjsonResponse(
          `${JSON.stringify(makeMediaFrame({ sequenceNumber: '1' }))}\n${JSON.stringify(
            makeOverlayFrame({ sequenceNumber: '1' }),
          )}\n`,
        ),
      );
    vi.stubGlobal('fetch', recoverFetch);
    const recoveredOverlays: CameraOverlayMetadataFrame[] = [];
    await recoverClient.streamCameraVideo('expired-tok', 'site-1', 'cam-1', () => {}, {
      now,
      overlayMetadataVersion: 1,
      onOverlayMetadata: (o) => recoveredOverlays.push(o),
    });
    expect(recoverFetch).toHaveBeenCalledTimes(2);
    expect(recoverFetch.mock.calls[1]?.[0]).toBe(
      'https://api.example.test/api/v1/sites/site-1/cameras/cam-1/video-stream?metadataVersion=1',
    );
    expect(recoveredOverlays).toHaveLength(1);

    const adapterFailRefresh = {
      getAccessToken: vi.fn(() => 'tok-1'),
      refreshAccessToken: vi.fn(async () => {
        throw new ApiError('http', 'Refresh rejected', 403);
      }),
      onUnauthorized: vi.fn(),
      signal: new AbortController().signal,
    };
    const failRefreshFetch = vi.fn().mockResolvedValue(new Response('{}', { status: 401 }));
    vi.stubGlobal('fetch', failRefreshFetch);
    await expect(
      new SmartSiteManagementClient(
        'https://api.example.test',
        adapterFailRefresh,
      ).streamCameraVideo('tok-1', 'site-1', 'cam-1', () => {}, { overlayMetadataVersion: 1 }),
    ).rejects.toMatchObject({ status: 403 });
    expect(failRefreshFetch).toHaveBeenCalledOnce();
    expect(adapterFailRefresh.onUnauthorized).toHaveBeenCalledOnce();

    // 3. Initial connection timeout bounds headers only; slow late overlay survives once stream is open
    vi.useFakeTimers();
    let ctrl!: ReadableStreamDefaultController<Uint8Array>;
    const enc = new TextEncoder();
    const slowBody = new ReadableStream<Uint8Array>({
      start(c) {
        ctrl = c;
      },
    });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(slowBody, {
          status: 200,
          headers: { 'Content-Type': 'application/x-ndjson' },
        }),
      ),
    );
    const slowClient = new SmartSiteManagementClient('https://api.example.test');
    const slowOverlays: CameraOverlayMetadataFrame[] = [];
    const streaming = slowClient.streamCameraVideo('tok', 'site-1', 'cam-1', () => {}, {
      now,
      timeoutMs: 25,
      overlayMetadataVersion: 1,
      onOverlayMetadata: (o) => slowOverlays.push(o),
    });
    await vi.advanceTimersByTimeAsync(100);
    ctrl.enqueue(enc.encode(`${JSON.stringify(makeMediaFrame({ sequenceNumber: '1' }))}\n`));
    ctrl.enqueue(enc.encode(`${JSON.stringify(makeOverlayFrame({ sequenceNumber: '1' }))}\n`));
    ctrl.close();
    await streaming;
    expect(slowOverlays).toHaveLength(1);
  });
});
