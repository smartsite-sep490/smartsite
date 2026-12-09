import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BROWSER_CAMERA_CONTINUOUS_REAUTH_SUBPROTOCOL,
  decodeContinuousBrowserFrame,
} from '@smartsite/contracts/browser-camera-uplink';
import {
  BrowserCameraContinuousStreamError,
  buildBrowserCameraContinuousStreamUrl,
  openBrowserCameraContinuousStream,
  type BrowserCameraContinuousWebSocketLike,
} from './browser-camera-continuous-stream';

const SITE_ID = '11111111-1111-4111-8111-111111111111';
const CAMERA_ID = '22222222-2222-4222-8222-222222222222';
const LEASE_ID = '33333333-3333-4333-8333-333333333333';
const SAMPLE_JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);

class FakeWebSocket implements BrowserCameraContinuousWebSocketLike {
  readyState = 0;
  binaryType = 'blob';
  readonly sent: Array<string | Uint8Array> = [];
  closeCalls = 0;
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

  send(data: string | Uint8Array): void {
    this.sent.push(data);
  }

  close(): void {
    this.closeCalls += 1;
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

describe('browserCameraContinuousStream', () => {
  it('builds ws/wss URLs without query parameters or tokens', () => {
    const url = buildBrowserCameraContinuousStreamUrl(
      'https://api.smartsite.test/prefix/?ignored=1#hash',
      SITE_ID,
      CAMERA_ID,
      LEASE_ID,
    );
    expect(url).toBe(
      `wss://api.smartsite.test/prefix/api/v1/sites/${SITE_ID}/cameras/${CAMERA_ID}/browser-uplink/${LEASE_ID}/stream`,
    );
    expect(url).not.toContain('?');
    expect(url).not.toContain('#');

    expect(
      buildBrowserCameraContinuousStreamUrl('http://127.0.0.1:3000', SITE_ID, CAMERA_ID, LEASE_ID),
    ).toBe(
      `ws://127.0.0.1:3000/api/v1/sites/${SITE_ID}/cameras/${CAMERA_ID}/browser-uplink/${LEASE_ID}/stream`,
    );
  });

  it('authenticates via first JSON frame, sends binary frames 1-in-flight, and parses strict acks', async () => {
    let createdSocket: FakeWebSocket | null = null;
    const openPromise = openBrowserCameraContinuousStream({
      apiUrl: 'https://api.smartsite.test',
      token: 'secret-jwt-token',
      siteId: SITE_ID,
      cameraId: CAMERA_ID,
      leaseId: LEASE_ID,
      webSocketFactory: (url) => {
        createdSocket = new FakeWebSocket(url);
        return createdSocket;
      },
    });

    expect(createdSocket).not.toBeNull();
    expect(createdSocket!.url).not.toContain('secret-jwt-token');
    createdSocket!.emit('open');
    expect(createdSocket!.sent).toEqual([
      JSON.stringify({ type: 'auth', v: 1, token: 'secret-jwt-token' }),
    ]);

    createdSocket!.emit('message', {
      data: JSON.stringify({
        type: 'ready',
        v: 1,
        leaseId: LEASE_ID,
        maxFrameBytes: 130_000,
        targetIntervalMs: 67,
      }),
    });

    const session = await openPromise;
    expect(session.ready.targetIntervalMs).toBe(67);
    expect(session.closed).toBe(false);

    const framePromise = session.sendFrame({
      sequence: 1,
      capturedAt: '2026-12-01T10:00:00.000Z',
      width: 320,
      height: 240,
      jpegBytes: SAMPLE_JPEG,
    });

    // Strict 1-in-flight guard rejects concurrent second send before ack arrives
    await expect(
      session.sendFrame({
        sequence: 2,
        capturedAt: '2026-12-01T10:00:00.067Z',
        width: 320,
        height: 240,
        jpegBytes: SAMPLE_JPEG,
      }),
    ).rejects.toMatchObject({
      name: 'BrowserCameraContinuousStreamError',
      code: 'RATE_LIMITED',
    });

    const binaryPayload = createdSocket!.sent[1];
    expect(binaryPayload).toBeInstanceOf(Uint8Array);
    const decoded = decodeContinuousBrowserFrame(binaryPayload as Uint8Array);
    expect(decoded.header.leaseId).toBe(LEASE_ID);
    expect(decoded.header.sequence).toBe(1);
    expect(Array.from(decoded.jpegBytes)).toEqual(Array.from(SAMPLE_JPEG));

    createdSocket!.emit('message', {
      data: JSON.stringify({
        type: 'ack',
        v: 1,
        sequence: 1,
        receivedAt: '2026-12-01T10:00:00.012Z',
        recommendedIntervalMs: 67,
      }),
    });

    const ack = await framePromise;
    expect(ack.sequence).toBe(1);
    expect(ack.recommendedIntervalMs).toBe(67);

    session.close();
    expect(session.closed).toBe(true);
    expect(createdSocket!.closeCalls).toBe(1);
  });

  it('fails closed on server error codes during handshake and mid-stream revocation', async () => {
    let socket1: FakeWebSocket | null = null;
    const p1 = openBrowserCameraContinuousStream({
      apiUrl: 'https://api.smartsite.test',
      token: 'tok',
      siteId: SITE_ID,
      cameraId: CAMERA_ID,
      leaseId: LEASE_ID,
      webSocketFactory: (url) => {
        socket1 = new FakeWebSocket(url);
        return socket1;
      },
    });
    socket1!.emit('open');
    socket1!.emit('message', {
      data: JSON.stringify({
        type: 'error',
        v: 1,
        code: 'CONTINUOUS_INGEST_UNAVAILABLE',
        message: 'no AI host assigned',
      }),
    });
    await expect(p1).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof BrowserCameraContinuousStreamError &&
        err.code === 'CONTINUOUS_INGEST_UNAVAILABLE',
    );

    let socket2: FakeWebSocket | null = null;
    const p2 = openBrowserCameraContinuousStream({
      apiUrl: 'https://api.smartsite.test',
      token: 'tok',
      siteId: SITE_ID,
      cameraId: CAMERA_ID,
      leaseId: LEASE_ID,
      webSocketFactory: (url) => {
        socket2 = new FakeWebSocket(url);
        return socket2;
      },
    });
    socket2!.emit('open');
    socket2!.emit('message', {
      data: JSON.stringify({
        type: 'ready',
        v: 1,
        leaseId: LEASE_ID,
        maxFrameBytes: 130_000,
        targetIntervalMs: 67,
      }),
    });
    const session = await p2;
    const sendPromise = session.sendFrame({
      sequence: 1,
      capturedAt: '2026-12-01T10:00:00.000Z',
      width: 320,
      height: 240,
      jpegBytes: SAMPLE_JPEG,
    });
    socket2!.emit('message', {
      data: JSON.stringify({ type: 'error', v: 1, code: 'REVOKED', message: 'revoked' }),
    });
    await expect(sendPromise).rejects.toSatisfy(
      (err: unknown) => err instanceof BrowserCameraContinuousStreamError && err.code === 'REVOKED',
    );
    expect(session.closed).toBe(true);
  });

  it('notifies onClose and preserves closeError when server sends REVOKED between frames, and rejects binary/ready/oversize frames', async () => {
    let socket: FakeWebSocket | null = null;
    const closedErrors: BrowserCameraContinuousStreamError[] = [];
    const openPromise = openBrowserCameraContinuousStream({
      apiUrl: 'https://api.smartsite.test',
      token: 'tok',
      siteId: SITE_ID,
      cameraId: CAMERA_ID,
      leaseId: LEASE_ID,
      onClose: (err) => closedErrors.push(err),
      webSocketFactory: (url) => {
        socket = new FakeWebSocket(url);
        return socket;
      },
    });
    socket!.emit('open');
    socket!.emit('message', {
      data: JSON.stringify({
        type: 'ready',
        v: 1,
        leaseId: LEASE_ID,
        maxFrameBytes: 4096,
        targetIntervalMs: 67,
      }),
    });
    const session = await openPromise;

    // Exceeds server-advertised maxFrameBytes (4096 < 130000) -> FRAME_TOO_LARGE before WS send
    const bigJpeg = new Uint8Array(5000);
    bigJpeg.set([0xff, 0xd8, 0xff], 0);
    await expect(
      session.sendFrame({
        sequence: 1,
        capturedAt: '2026-12-01T10:00:00.000Z',
        width: 320,
        height: 240,
        jpegBytes: bigJpeg,
      }),
    ).rejects.toMatchObject({ code: 'FRAME_TOO_LARGE' });
    expect(socket!.sent).toHaveLength(1); // Only auth was sent

    // Server sends REVOKED between frames (pendingAck === null) -> onClose fires immediately & sendFrame rejects with REVOKED
    socket!.emit('message', {
      data: JSON.stringify({ type: 'error', v: 1, code: 'REVOKED', message: 'token revoked' }),
    });
    expect(session.closed).toBe(true);
    expect(session.closeError?.code).toBe('REVOKED');
    expect(closedErrors).toHaveLength(1);
    expect(closedErrors[0]?.code).toBe('REVOKED');

    await expect(
      session.sendFrame({
        sequence: 1,
        capturedAt: '2026-12-01T10:00:00.067Z',
        width: 320,
        height: 240,
        jpegBytes: SAMPLE_JPEG,
      }),
    ).rejects.toMatchObject({ code: 'REVOKED' });

    // Unexpected binary server message fails closed with INVALID_RESPONSE
    let socketBin: FakeWebSocket | null = null;
    const binClosed: BrowserCameraContinuousStreamError[] = [];
    const pBin = openBrowserCameraContinuousStream({
      apiUrl: 'https://api.smartsite.test',
      token: 'tok',
      siteId: SITE_ID,
      cameraId: CAMERA_ID,
      leaseId: LEASE_ID,
      onClose: (err) => binClosed.push(err),
      webSocketFactory: (url) => {
        socketBin = new FakeWebSocket(url);
        return socketBin;
      },
    });
    socketBin!.emit('open');
    socketBin!.emit('message', {
      data: JSON.stringify({
        type: 'ready',
        v: 1,
        leaseId: LEASE_ID,
        maxFrameBytes: 130_000,
        targetIntervalMs: 67,
      }),
    });
    const binSession = await pBin;
    socketBin!.emit('message', { data: new Uint8Array([1, 2, 3]) });
    expect(binSession.closed).toBe(true);
    expect(binClosed[0]?.code).toBe('INVALID_RESPONSE');
  });

  it('supports bounded 3-in-flight FIFO pipelining when ready advertises maxInFlight, rejects 4th with RATE_LIMITED, enforces ordered ACK, and rejects all pending on REVOKED', async () => {
    let socket: FakeWebSocket | null = null;
    const closedErrors: BrowserCameraContinuousStreamError[] = [];
    const openPromise = openBrowserCameraContinuousStream({
      apiUrl: 'https://api.smartsite.test',
      token: 'tok',
      siteId: SITE_ID,
      cameraId: CAMERA_ID,
      leaseId: LEASE_ID,
      onClose: (err) => closedErrors.push(err),
      webSocketFactory: (url) => {
        socket = new FakeWebSocket(url);
        return socket;
      },
    });
    socket!.emit('open');
    socket!.emit('message', {
      data: JSON.stringify({
        type: 'ready',
        v: 1,
        leaseId: LEASE_ID,
        maxFrameBytes: 130_000,
        targetIntervalMs: 33,
        maxInFlight: 3,
      }),
    });
    const session = await openPromise;
    expect(session.ready.maxInFlight).toBe(3);

    const p1 = session.sendFrame({
      sequence: 1,
      capturedAt: '2026-12-02T10:00:00.000Z',
      width: 320,
      height: 240,
      jpegBytes: SAMPLE_JPEG,
    });
    const p2 = session.sendFrame({
      sequence: 2,
      capturedAt: '2026-12-02T10:00:00.033Z',
      width: 320,
      height: 240,
      jpegBytes: SAMPLE_JPEG,
    });
    const p3 = session.sendFrame({
      sequence: 3,
      capturedAt: '2026-12-02T10:00:00.066Z',
      width: 320,
      height: 240,
      jpegBytes: SAMPLE_JPEG,
    });

    // 4th concurrent frame exceeds bounded maxInFlight=3 -> RATE_LIMITED without closing valid 1..3
    await expect(
      session.sendFrame({
        sequence: 4,
        capturedAt: '2026-12-02T10:00:00.099Z',
        width: 320,
        height: 240,
        jpegBytes: SAMPLE_JPEG,
      }),
    ).rejects.toMatchObject({ code: 'RATE_LIMITED' });
    expect(session.closed).toBe(false);

    // Ordered FIFO ACK 1 resolves p1 and frees 1 slot for sequence 4
    socket!.emit('message', {
      data: JSON.stringify({
        type: 'ack',
        v: 1,
        sequence: 1,
        receivedAt: '2026-12-02T10:00:00.080Z',
        recommendedIntervalMs: 33,
      }),
    });
    expect((await p1).sequence).toBe(1);

    const p4 = session.sendFrame({
      sequence: 4,
      capturedAt: '2026-12-02T10:00:00.099Z',
      width: 320,
      height: 240,
      jpegBytes: SAMPLE_JPEG,
    });

    // Mid-flight REVOKED rejects ALL 3 remaining pending frames (2, 3, 4) and closes cleanly
    socket!.emit('message', {
      data: JSON.stringify({ type: 'error', v: 1, code: 'REVOKED', message: 'revoked' }),
    });
    await expect(p2).rejects.toMatchObject({ code: 'REVOKED' });
    await expect(p3).rejects.toMatchObject({ code: 'REVOKED' });
    await expect(p4).rejects.toMatchObject({ code: 'REVOKED' });
    expect(session.closed).toBe(true);
    expect(closedErrors).toHaveLength(1);
    expect(closedErrors[0]?.code).toBe('REVOKED');

    // Out-of-order ACK fails closed INVALID_RESPONSE and rejects all pending frames
    let oooSocket: FakeWebSocket | null = null;
    const oooPromise = openBrowserCameraContinuousStream({
      apiUrl: 'https://api.smartsite.test',
      token: 'tok',
      siteId: SITE_ID,
      cameraId: CAMERA_ID,
      leaseId: LEASE_ID,
      webSocketFactory: (url) => {
        oooSocket = new FakeWebSocket(url);
        return oooSocket;
      },
    });
    oooSocket!.emit('open');
    oooSocket!.emit('message', {
      data: JSON.stringify({
        type: 'ready',
        v: 1,
        leaseId: LEASE_ID,
        maxFrameBytes: 130_000,
        targetIntervalMs: 33,
        maxInFlight: 3,
      }),
    });
    const oooSession = await oooPromise;
    const o1 = oooSession.sendFrame({
      sequence: 1,
      capturedAt: '2026-12-02T10:00:00.000Z',
      width: 320,
      height: 240,
      jpegBytes: SAMPLE_JPEG,
    });
    const o2 = oooSession.sendFrame({
      sequence: 2,
      capturedAt: '2026-12-02T10:00:00.033Z',
      width: 320,
      height: 240,
      jpegBytes: SAMPLE_JPEG,
    });
    oooSocket!.emit('message', {
      data: JSON.stringify({
        type: 'ack',
        v: 1,
        sequence: 2,
        receivedAt: '2026-12-02T10:00:00.080Z',
        recommendedIntervalMs: 33,
      }),
    });
    await expect(o1).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
    await expect(o2).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
    expect(oooSession.closed).toBe(true);
  });

  describe('in-band session reauthentication', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    async function openSession(options?: {
      supportsReauth?: boolean;
      maxInFlight?: number;
      handshakeTimeoutMs?: number;
      onClose?: (err: BrowserCameraContinuousStreamError) => void;
    }) {
      let socket: FakeWebSocket | null = null;
      const openPromise = openBrowserCameraContinuousStream({
        apiUrl: 'https://api.smartsite.test',
        token: 'initial-jwt',
        siteId: SITE_ID,
        cameraId: CAMERA_ID,
        leaseId: LEASE_ID,
        handshakeTimeoutMs: options?.handshakeTimeoutMs,
        onClose: options?.onClose,
        webSocketFactory: (url) => {
          socket = new FakeWebSocket(url);
          return socket;
        },
      });
      socket!.emit('open');
      socket!.emit('message', {
        data: JSON.stringify({
          type: 'ready',
          v: 1,
          leaseId: LEASE_ID,
          maxFrameBytes: 130_000,
          targetIntervalMs: 33,
          ...(options?.maxInFlight !== undefined ? { maxInFlight: options.maxInFlight } : {}),
          ...(options?.supportsReauth ? { supportsReauth: true } : {}),
        }),
      });
      const session = await openPromise;
      return { session, socket: socket! };
    }

    it('sends correlated UUID reauth and preserves pending frame ACK queue regardless of ACK ordering', async () => {
      const { session, socket } = await openSession({ supportsReauth: true, maxInFlight: 3 });

      const f1 = session.sendFrame({
        sequence: 1,
        capturedAt: '2026-12-07T11:00:00.000Z',
        width: 320,
        height: 240,
        jpegBytes: SAMPLE_JPEG,
      });

      expect(typeof session.reauth).toBe('function');
      const r1 = session.reauth!('rotated-jwt-1');
      const f2 = session.sendFrame({
        sequence: 2,
        capturedAt: '2026-12-07T11:00:00.033Z',
        width: 320,
        height: 240,
        jpegBytes: SAMPLE_JPEG,
      });

      const reauthFrame = JSON.parse(socket.sent[2] as string) as {
        type: string;
        v: number;
        requestId: string;
        token: string;
      };
      expect(reauthFrame.type).toBe('reauth');
      expect(reauthFrame.v).toBe(1);
      expect(reauthFrame.token).toBe('rotated-jwt-1');
      expect(reauthFrame.requestId).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
      );

      // Reauth ACK arrives BEFORE pending binary frame ACKs -> both queues resolve cleanly
      socket.emit('message', {
        data: JSON.stringify({ type: 'reauth_ack', v: 1, requestId: reauthFrame.requestId }),
      });
      await expect(r1).resolves.toBeUndefined();

      socket.emit('message', {
        data: JSON.stringify({
          type: 'ack',
          v: 1,
          sequence: 1,
          receivedAt: '2026-12-07T11:00:00.050Z',
          recommendedIntervalMs: 33,
        }),
      });
      socket.emit('message', {
        data: JSON.stringify({
          type: 'ack',
          v: 1,
          sequence: 2,
          receivedAt: '2026-12-07T11:00:00.060Z',
          recommendedIntervalMs: 33,
        }),
      });
      expect((await f1).sequence).toBe(1);
      expect((await f2).sequence).toBe(2);

      // Second sequential reauth uses a fresh requestId; binary frame ACK arrives BEFORE reauth_ack
      const f3 = session.sendFrame({
        sequence: 3,
        capturedAt: '2026-12-07T11:00:00.066Z',
        width: 320,
        height: 240,
        jpegBytes: SAMPLE_JPEG,
      });
      const r2 = session.reauth!('rotated-jwt-2');
      const reauthFrame2 = JSON.parse(socket.sent[5] as string) as { requestId: string };
      expect(reauthFrame2.requestId).not.toBe(reauthFrame.requestId);

      socket.emit('message', {
        data: JSON.stringify({
          type: 'ack',
          v: 1,
          sequence: 3,
          receivedAt: '2026-12-07T11:00:00.090Z',
          recommendedIntervalMs: 33,
        }),
      });
      socket.emit('message', {
        data: JSON.stringify({ type: 'reauth_ack', v: 1, requestId: reauthFrame2.requestId }),
      });
      expect((await f3).sequence).toBe(3);
      await expect(r2).resolves.toBeUndefined();
      expect(session.closed).toBe(false);
    });

    it('rejects overlapping reauth safely and keeps unsupported legacy servers untouched', async () => {
      const { session, socket } = await openSession({ supportsReauth: true });

      const first = session.reauth!('jwt-one');
      await expect(session.reauth!('jwt-two')).rejects.toMatchObject({ code: 'RATE_LIMITED' });
      expect(socket.sent).toHaveLength(2); // initial auth + 1 reauth only
      expect(session.closed).toBe(false);

      const firstReq = JSON.parse(socket.sent[1] as string) as { requestId: string };
      socket.emit('message', {
        data: JSON.stringify({ type: 'reauth_ack', v: 1, requestId: firstReq.requestId }),
      });
      await expect(first).resolves.toBeUndefined();

      // Legacy server without supportsReauth -> rejects UNSUPPORTED and sends nothing on wire
      const legacy = await openSession({ supportsReauth: false });
      await expect(legacy.session.reauth!('jwt-legacy')).rejects.toMatchObject({
        code: 'UNSUPPORTED',
      });
      expect(legacy.socket.sent).toHaveLength(1);
      expect(legacy.session.closed).toBe(false);

      const framePromise = legacy.session.sendFrame({
        sequence: 1,
        capturedAt: '2026-12-07T11:00:00.000Z',
        width: 320,
        height: 240,
        jpegBytes: SAMPLE_JPEG,
      });
      legacy.socket.emit('message', {
        data: JSON.stringify({
          type: 'ack',
          v: 1,
          sequence: 1,
          receivedAt: '2026-12-07T11:00:00.020Z',
          recommendedIntervalMs: 33,
        }),
      });
      expect((await framePromise).sequence).toBe(1);
    });

    it('fails closed on mismatched or unsolicited reauth_ack and invalid tokens', async () => {
      const closedErrors: BrowserCameraContinuousStreamError[] = [];
      const { session, socket } = await openSession({
        supportsReauth: true,
        onClose: (err) => closedErrors.push(err),
      });

      // Invalid token fails cleanly before sending without closing the socket
      await expect(session.reauth!('bad token')).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
      expect(socket.sent).toHaveLength(1);
      expect(session.closed).toBe(false);

      // Mismatched reauth_ack requestId fails closed and rejects pending frame
      const pendingFrame = session.sendFrame({
        sequence: 1,
        capturedAt: '2026-12-07T11:00:00.000Z',
        width: 320,
        height: 240,
        jpegBytes: SAMPLE_JPEG,
      });
      const pendingReauth = session.reauth!('valid-jwt');
      socket.emit('message', {
        data: JSON.stringify({
          type: 'reauth_ack',
          v: 1,
          requestId: '99999999-9999-4999-8999-999999999999',
        }),
      });
      await expect(pendingReauth).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
      await expect(pendingFrame).rejects.toMatchObject({ code: 'INVALID_RESPONSE' });
      expect(session.closed).toBe(true);
      expect(closedErrors[0]?.code).toBe('INVALID_RESPONSE');

      // Unsolicited reauth_ack when no reauth is pending also fails closed
      const unsolicitedErrors: BrowserCameraContinuousStreamError[] = [];
      const unsolicited = await openSession({
        supportsReauth: true,
        onClose: (err) => unsolicitedErrors.push(err),
      });
      unsolicited.socket.emit('message', {
        data: JSON.stringify({
          type: 'reauth_ack',
          v: 1,
          requestId: '99999999-9999-4999-8999-999999999999',
        }),
      });
      expect(unsolicited.session.closed).toBe(true);
      expect(unsolicitedErrors[0]?.code).toBe('INVALID_RESPONSE');
    });

    it('closes on reauth timeout/abort/server error so late ACKs cannot validate another attempt', async () => {
      vi.useFakeTimers();

      const timeoutClosed: BrowserCameraContinuousStreamError[] = [];
      const timed = await openSession({
        supportsReauth: true,
        handshakeTimeoutMs: 500,
        onClose: (err) => timeoutClosed.push(err),
      });
      const pendingFrame = timed.session.sendFrame({
        sequence: 1,
        capturedAt: '2026-12-07T11:00:00.000Z',
        width: 320,
        height: 240,
        jpegBytes: SAMPLE_JPEG,
      });
      const timedReauth = timed.session.reauth!('rotated-timeout');
      const sentReq = JSON.parse(timed.socket.sent[2] as string) as { requestId: string };

      const reauthRejection = expect(timedReauth).rejects.toMatchObject({
        code: 'CONTINUOUS_INGEST_UNAVAILABLE',
      });
      const frameRejection = expect(pendingFrame).rejects.toMatchObject({
        code: 'CONTINUOUS_INGEST_UNAVAILABLE',
      });
      await vi.advanceTimersByTimeAsync(500);
      await reauthRejection;
      await frameRejection;
      expect(timed.session.closed).toBe(true);
      expect(timeoutClosed[0]?.code).toBe('CONTINUOUS_INGEST_UNAVAILABLE');

      // Late reauth_ack after timeout is ignored cleanly
      timed.socket.emit('message', {
        data: JSON.stringify({ type: 'reauth_ack', v: 1, requestId: sentReq.requestId }),
      });

      // Pre-aborted AbortSignal does not close socket; post-send abort closes socket
      const aborted = await openSession({ supportsReauth: true });
      const preController = new AbortController();
      preController.abort();
      await expect(aborted.session.reauth!('jwt-pre', preController.signal)).rejects.toMatchObject({
        code: 'CLOSED',
      });
      expect(aborted.socket.sent).toHaveLength(1);
      expect(aborted.session.closed).toBe(false);

      const postController = new AbortController();
      const postPromise = aborted.session.reauth!('jwt-post', postController.signal);
      postController.abort();
      await expect(postPromise).rejects.toMatchObject({ code: 'CLOSED' });
      expect(aborted.session.closed).toBe(true);

      // Server error / close mid-reauth propagates exact error code
      const serverErr = await openSession({ supportsReauth: true });
      const rErr = serverErr.session.reauth!('jwt-revoked');
      serverErr.socket.emit('message', {
        data: JSON.stringify({ type: 'error', v: 1, code: 'UNAUTHORIZED', message: 'expired' }),
      });
      await expect(rErr).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
      expect(serverErr.session.closed).toBe(true);
    });

    it('requests public WS reauth subprotocol via factory without altering auth/URL and keeps old-server ready usable', async () => {
      let seenUrl: string | null = null;
      let seenSubprotocol: string | undefined;
      let socket: FakeWebSocket | null = null;
      const openPromise = openBrowserCameraContinuousStream({
        apiUrl: 'https://api.smartsite.test',
        token: 'secret-legacy-jwt',
        siteId: SITE_ID,
        cameraId: CAMERA_ID,
        leaseId: LEASE_ID,
        webSocketFactory: (url, subprotocol) => {
          seenUrl = url;
          seenSubprotocol = subprotocol;
          socket = new FakeWebSocket(url);
          return socket;
        },
      });

      expect(seenSubprotocol).toBe(BROWSER_CAMERA_CONTINUOUS_REAUTH_SUBPROTOCOL);
      expect(seenSubprotocol).toBe('smartsite.browser-camera.reauth.v1');
      expect(seenUrl).not.toBeNull();
      expect(seenUrl!).not.toContain('?');
      expect(seenUrl!).not.toContain('#');
      expect(seenUrl!).not.toContain('secret-legacy-jwt');

      socket!.emit('open');
      expect(socket!.sent).toEqual([
        JSON.stringify({ type: 'auth', v: 1, token: 'secret-legacy-jwt' }),
      ]);
      expect(Object.keys(JSON.parse(socket!.sent[0] as string))).toEqual(['type', 'v', 'token']);

      // Old server ignores subprotocol / replies with legacy ready omitting supportsReauth
      socket!.emit('message', {
        data: JSON.stringify({
          type: 'ready',
          v: 1,
          leaseId: LEASE_ID,
          maxFrameBytes: 130_000,
          targetIntervalMs: 33,
        }),
      });
      const session = await openPromise;
      expect(session.ready.supportsReauth).toBeUndefined();
      await expect(session.reauth!('rotated-jwt')).rejects.toMatchObject({ code: 'UNSUPPORTED' });
      expect(socket!.sent).toHaveLength(1);
      expect(session.closed).toBe(false);

      const framePromise = session.sendFrame({
        sequence: 1,
        capturedAt: '2026-12-07T11:10:00.000Z',
        width: 320,
        height: 240,
        jpegBytes: SAMPLE_JPEG,
      });
      socket!.emit('message', {
        data: JSON.stringify({
          type: 'ack',
          v: 1,
          sequence: 1,
          receivedAt: '2026-12-07T11:10:00.020Z',
          recommendedIntervalMs: 33,
        }),
      });
      expect((await framePromise).sequence).toBe(1);
    });
  });

  it('closes with VIEW_DIMENSIONS_CHANGED when server rejects handshake or mid-stream frame due to changed dimensions', async () => {
    let handshakeSocket: FakeWebSocket | null = null;
    const handshakePromise = openBrowserCameraContinuousStream({
      apiUrl: 'https://api.smartsite.test',
      token: 'tok',
      siteId: SITE_ID,
      cameraId: CAMERA_ID,
      leaseId: LEASE_ID,
      webSocketFactory: (url) => {
        handshakeSocket = new FakeWebSocket(url);
        return handshakeSocket;
      },
    });
    handshakeSocket!.emit('open');
    handshakeSocket!.emit('message', {
      data: JSON.stringify({
        type: 'error',
        v: 1,
        code: 'VIEW_DIMENSIONS_CHANGED',
        message: 'Frame dimensions changed',
      }),
    });
    await expect(handshakePromise).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof BrowserCameraContinuousStreamError && err.code === 'VIEW_DIMENSIONS_CHANGED',
    );

    let streamSocket: FakeWebSocket | null = null;
    const closedErrors: BrowserCameraContinuousStreamError[] = [];
    const streamPromise = openBrowserCameraContinuousStream({
      apiUrl: 'https://api.smartsite.test',
      token: 'tok',
      siteId: SITE_ID,
      cameraId: CAMERA_ID,
      leaseId: LEASE_ID,
      onClose: (err) => closedErrors.push(err),
      webSocketFactory: (url) => {
        streamSocket = new FakeWebSocket(url);
        return streamSocket;
      },
    });
    streamSocket!.emit('open');
    streamSocket!.emit('message', {
      data: JSON.stringify({
        type: 'ready',
        v: 1,
        leaseId: LEASE_ID,
        maxFrameBytes: 130_000,
        targetIntervalMs: 33,
      }),
    });
    const session = await streamPromise;
    const sendPromise = session.sendFrame({
      sequence: 1,
      capturedAt: '2026-12-09T05:30:00.000Z',
      width: 270,
      height: 480,
      jpegBytes: SAMPLE_JPEG,
    });
    streamSocket!.emit('message', {
      data: JSON.stringify({
        type: 'error',
        v: 1,
        code: 'VIEW_DIMENSIONS_CHANGED',
        message: 'Dimensions changed from 640x480 to 270x480',
      }),
    });
    await expect(sendPromise).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof BrowserCameraContinuousStreamError && err.code === 'VIEW_DIMENSIONS_CHANGED',
    );
    expect(session.closed).toBe(true);
    expect(closedErrors).toHaveLength(1);
    expect(closedErrors[0]?.code).toBe('VIEW_DIMENSIONS_CHANGED');
  });
});
