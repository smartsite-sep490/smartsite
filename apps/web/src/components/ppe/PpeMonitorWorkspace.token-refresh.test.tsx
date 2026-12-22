// @vitest-environment jsdom
import React, { useSyncExternalStore } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  AccountResponse,
  CameraPreviewWebSocketLike,
  LoginResponse,
} from '@smartsite/api-client';
import type { CameraMediaFrame, CameraOverlayV2Frame } from '@smartsite/contracts/camera-preview';
import { AuthContext } from '../../features/auth/auth-session';
import { WebSession } from '../../features/auth/web-session';
import { PpeMonitorWorkspace } from './PpeMonitorWorkspace';

const API_URL = 'https://api.smartsite.test';
const API_URL_B = 'https://api-alt.smartsite.test';
const SITE_A = '11111111-1111-4111-8111-111111111111';
const SITE_B = '11111111-1111-4111-8111-111111111112';
const CAM_1 = '22222222-2222-4222-8222-222222222221';
const CAM_2 = '22222222-2222-4222-8222-222222222222';
const CAM_3 = '22222222-2222-4222-8222-222222222223';
const CAM_4 = '22222222-2222-4222-8222-222222222224';
const STREAM_SESSION = '44444444-4444-4444-8444-444444444444';

function makeCamera(id: string, code: string, name: string, externalId: string, siteId = SITE_A) {
  return {
    type: 'ZONE' as const,
    gateId: null,
    id,
    siteId,
    status: 'ACTIVE' as const,
    name,
    code,
    externalId,
    configurationVersion: 2,
    createdAt: '2026-12-01T00:00:00Z',
  };
}

const FOUR_CAMERAS = [
  makeCamera(CAM_1, 'CAM-1', 'Gate North', 'zone-cam-1'),
  makeCamera(CAM_2, 'CAM-2', 'Crane West', 'zone-cam-2'),
  makeCamera(CAM_3, 'CAM-3', 'Scaffold East', 'zone-cam-3'),
  makeCamera(CAM_4, 'CAM-4', 'Deck South', 'zone-cam-4'),
];

function makeUser(overrides: Partial<AccountResponse> = {}): AccountResponse {
  return {
    id: 'user-officer-1',
    username: 'officer.one',
    displayName: 'Officer One',
    isActive: true,
    mustChangePassword: false,
    roleAssignments: [{ role: 'SAFETY_OFFICER', siteId: SITE_A }],
    ...overrides,
  };
}

function makeLoginResponse(accessToken: string, user: AccountResponse = makeUser()): LoginResponse {
  return {
    accessToken,
    tokenType: 'Bearer',
    accessTokenExpiresAt: '2026-12-08T12:15:00.000Z',
    refreshTokenExpiresAt: '2026-12-15T12:00:00.000Z',
    user,
  };
}

function makeMediaFrame(
  cameraExternalId: string,
  seq: string,
  capturedAtMs = Date.now(),
): CameraMediaFrame {
  return {
    type: 'media-frame',
    mediaVersion: 1,
    cameraExternalId,
    sessionId: STREAM_SESSION,
    sequenceNumber: seq,
    capturedAt: new Date(capturedAtMs).toISOString(),
    width: 640,
    height: 360,
    imageDataUrl: 'data:image/jpeg;base64,/9j/2Q==',
  };
}

function makeOverlayV2(
  cameraExternalId: string,
  seq: string,
  capturedAtMs = Date.now(),
): CameraOverlayV2Frame {
  return {
    type: 'overlay-metadata',
    overlayVersion: 2,
    overlayStage: 'TRACKED_ANALYSIS',
    sourceKind: 'LIVE',
    cameraExternalId,
    sessionId: STREAM_SESSION,
    sequenceNumber: seq,
    capturedAt: new Date(capturedAtMs).toISOString(),
    width: 640,
    height: 360,
    zonePolygons: [],
    detections: [],
    zoneDetections: [],
  };
}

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

function ManagedMonitorHarness({
  manager,
  apiUrl = API_URL,
  userOverride,
  tokenOverride,
  queryClient,
  initialEntry = '/ppe',
}: {
  manager: WebSession;
  apiUrl?: string;
  userOverride?: AccountResponse;
  tokenOverride?: string;
  queryClient: QueryClient;
  initialEntry?: string;
}) {
  const snapshot = useSyncExternalStore(manager.subscribe, manager.getSnapshot);
  const effectiveToken = tokenOverride ?? snapshot.token ?? '';
  const effectiveUser = userOverride ?? snapshot.response?.user ?? makeUser();

  return (
    <QueryClientProvider client={queryClient}>
      <AuthContext.Provider
        value={{
          manager,
          epoch: snapshot.epoch,
          accessToken: snapshot.token,
          setAccessToken: (token) => manager.setAccessToken(token),
          isSessionExpired: snapshot.expired,
          triggerSessionExpired: () => {
            const current = manager.getSnapshot().token;
            if (current) manager.adapter().onUnauthorized(current);
          },
          dismissSessionExpired: () => manager.dismissExpired(),
        }}
      >
        <MemoryRouter initialEntries={[initialEntry]}>
          <PpeMonitorWorkspace
            apiUrl={apiUrl}
            session={{ accessToken: effectiveToken, user: effectiveUser }}
          />
        </MemoryRouter>
      </AuthContext.Provider>
    </QueryClientProvider>
  );
}

describe('PpeMonitorWorkspace same-session managed token refresh and revocation boundaries', () => {
  const originalWebSocket = globalThis.WebSocket;
  const originalImage = globalThis.Image;
  const originalFetch = globalThis.fetch;
  const originalResizeObserver = globalThis.ResizeObserver;
  const originalGetContext = HTMLCanvasElement.prototype.getContext;
  let queryClient: QueryClient;
  let canvasDrawImage: ReturnType<typeof vi.fn>;
  let canvasClearRect: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    FakeGlobalWebSocket.instances = [];
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    vi.stubGlobal('WebSocket', FakeGlobalWebSocket);
    class FakeImage {
      src = '';
      naturalWidth = 640;
      naturalHeight = 360;
      decode() {
        return Promise.resolve();
      }
    }
    vi.stubGlobal('Image', FakeImage);
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    canvasDrawImage = vi.fn();
    canvasClearRect = vi.fn();
    HTMLCanvasElement.prototype.getContext = vi.fn(() => ({
      drawImage: canvasDrawImage,
      clearRect: canvasClearRect,
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      closePath: vi.fn(),
      stroke: vi.fn(),
      fill: vi.fn(),
      strokeRect: vi.fn(),
      fillRect: vi.fn(),
      fillText: vi.fn(),
      measureText: vi.fn(() => ({ width: 40 })),
      arc: vi.fn(),
      setLineDash: vi.fn(),
      font: '',
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
    })) as unknown as typeof HTMLCanvasElement.prototype.getContext;
  });

  afterEach(() => {
    cleanup();
    queryClient.clear();
    vi.stubGlobal('WebSocket', originalWebSocket);
    vi.stubGlobal('Image', originalImage);
    vi.stubGlobal('fetch', originalFetch);
    globalThis.ResizeObserver = originalResizeObserver;
    HTMLCanvasElement.prototype.getContext = originalGetContext;
    vi.restoreAllMocks();
    localStorage.clear();
    sessionStorage.clear();
  });

  function installBackendFetch(options?: {
    refreshResponse?: () => LoginResponse;
    sitesByToken?: (token: string) => Response | Promise<Response>;
  }) {
    const calls = {
      sites: [] as string[],
      cameras: [] as string[],
      cameraRequests: [] as Array<{ siteId: string; token: string }>,
      previews: [] as string[],
      zones: [] as string[],
      refresh: 0,
    };
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const auth = new Headers(init?.headers).get('Authorization') ?? '';
      const token = auth.replace(/^Bearer\s+/i, '');

      const pathname = new URL(url).pathname;

      if (pathname === '/api/v1/auth/refresh') {
        calls.refresh += 1;
        const body = options?.refreshResponse
          ? options.refreshResponse()
          : makeLoginResponse('tok-2');
        return Response.json(body);
      }
      if (pathname === '/api/v1/sites') {
        calls.sites.push(token);
        if (options?.sitesByToken) return options.sitesByToken(token);
        return Response.json({
          items: [
            { id: SITE_A, code: 'RIV', name: 'Riverside Site' },
            { id: SITE_B, code: 'HAR', name: 'Harbor Site' },
          ],
          total: 2,
        });
      }
      if (pathname.endsWith('/preview-cameras')) {
        calls.cameras.push(token);
        const siteMatch = /\/sites\/([^/]+)\/preview-cameras/.exec(pathname);
        const siteId = siteMatch?.[1] ?? SITE_A;
        calls.cameraRequests.push({ siteId, token });
        if (siteId === SITE_B) {
          return Response.json({
            items: [makeCamera(CAM_4, 'CAM-B1', 'Harbor Dock', 'zone-cam-b1', SITE_B)],
            total: 1,
          });
        }
        return Response.json({ items: FOUR_CAMERAS, total: FOUR_CAMERAS.length });
      }
      if (pathname.endsWith('/observation-zones')) {
        calls.zones.push(token);
        const match = /\/sites\/([^/]+)\/cameras\/([^/]+)\/observation-zones/.exec(pathname);
        return Response.json({
          siteId: match?.[1] ?? SITE_A,
          cameraId: match?.[2] ?? CAM_2,
          configurationVersion: 2,
          items: [],
          total: 0,
          unresolvedRegionCount: 0,
        });
      }
      if (pathname.endsWith('/preview')) {
        calls.previews.push(url);
        return new Response(JSON.stringify({ message: 'unavailable' }), { status: 503 });
      }
      return new Response('{}', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);
    return { fetchMock, calls };
  }

  it('preserves Focus mode, selected camera, and loaded catalog across same-session managed refresh without remounting Grid or extra GET /preview pollers, while clearing old pixels and reauthenticating WS with the fresh token', async () => {
    const { calls } = installBackendFetch();
    const manager = new WebSession(API_URL);
    manager.accept(makeLoginResponse('tok-1'));

    render(<ManagedMonitorHarness manager={manager} queryClient={queryClient} />);

    // Multi-camera site defaults to Grid; operator selects CAM_2 and enters Focus mode.
    const cameraSelect = (await screen.findByRole('combobox', {
      name: /Camera|Camera/i,
    })) as HTMLSelectElement;
    await waitFor(() => expect(cameraSelect.options.length).toBeGreaterThanOrEqual(4));
    fireEvent.change(cameraSelect, { target: { value: CAM_2 } });
    fireEvent.click(screen.getByTestId('monitor-focus-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('monitor-focus-btn').getAttribute('aria-pressed')).toBe('true');
      expect(
        FakeGlobalWebSocket.instances.some((ws) =>
          ws.url.includes(`/cameras/${CAM_2}/video-stream/ws`),
        ),
      ).toBe(true);
    });

    const cam2Ws1 = FakeGlobalWebSocket.instances
      .filter((ws) => ws.url.includes(`/cameras/${CAM_2}/video-stream/ws`))
      .at(-1)!;
    const nowMs = Date.now();
    await act(async () => {
      cam2Ws1.emit('open');
      cam2Ws1.emit('message', { data: JSON.stringify({ type: 'ready', metadataVersion: 2 }) });
      await Promise.resolve();
      cam2Ws1.emit('message', { data: JSON.stringify(makeMediaFrame('zone-cam-2', '10', nowMs)) });
      cam2Ws1.emit('message', { data: JSON.stringify(makeOverlayV2('zone-cam-2', '10', nowMs)) });
      await Promise.resolve();
      await Promise.resolve();
    });

    await waitFor(() => {
      const canvas = screen.getByTestId('raw-camera-media-canvas');
      expect(canvas.getAttribute('data-media-sequence')).toBe('10');
    });
    expect(cam2Ws1.sent.map((entry) => JSON.parse(entry))).toEqual([
      { type: 'authenticate', accessToken: 'tok-1', metadataVersion: 2, liveFace: true },
    ]);

    // Freeze baseline counts once steady in Focus mode.
    const siteCallsBeforeRefresh = calls.sites.length;
    const cameraCallsBeforeRefresh = calls.cameras.length;
    const previewCallsBeforeRefresh = calls.previews.length;
    const wsCountBeforeRefresh = FakeGlobalWebSocket.instances.length;
    const clearRectCallsBeforeRefresh = canvasClearRect.mock.calls.length;

    // Perform an ordinary same-session managed refresh (epoch unchanged, accessToken tok-1 -> tok-2).
    await act(async () => {
      const nextToken = await manager
        .adapter(manager.getSnapshot().epoch)
        .refreshAccessToken('tok-1');
      expect(nextToken).toBe('tok-2');
    });

    // 1) Workspace MUST stay mounted in Focus on SITE_A + CAM_2 (never drop to Select/Loading or auto Grid!).
    const siteSelectAfter = screen.getByRole('combobox', { name: /Site/i }) as HTMLSelectElement;
    const cameraSelectAfter = screen.getByRole('combobox', {
      name: /Camera/i,
    }) as HTMLSelectElement;
    expect(siteSelectAfter.value).toBe(SITE_A);
    expect(cameraSelectAfter.value).toBe(CAM_2);
    expect(screen.queryByText(/Loading…/i)).toBeNull();
    expect(screen.getByTestId('monitor-focus-btn').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('monitor-grid-btn').getAttribute('aria-pressed')).toBe('false');

    // 2) No catalog remount refetches and ZERO extra GET /preview pollers for the other 3 grid cameras.
    expect(calls.sites.length).toBe(siteCallsBeforeRefresh);
    expect(calls.cameras.length).toBe(cameraCallsBeforeRefresh);
    expect(calls.previews.length).toBe(previewCallsBeforeRefresh);

    // 3) Old tok-1 WebSocket MUST close and old tok-1 pixels MUST be synchronously cleared while tok-2 authenticates.
    expect(cam2Ws1.closeCalls.length).toBeGreaterThanOrEqual(1);
    expect(canvasClearRect.mock.calls.length).toBeGreaterThan(clearRectCallsBeforeRefresh);
    const clearedCanvas = screen.getByTestId('raw-camera-media-canvas');
    expect(clearedCanvas.getAttribute('data-media-sequence')).toBeNull();
    expect(clearedCanvas.getAttribute('data-overlay-state')).toBe('raw_not_ready');
    expect(screen.getByTestId('focused-live-media-layer').getAttribute('aria-hidden')).toBe('true');

    // 4) New WebSocket opens for CAM_2 and authenticates with the fresh tok-2 token.
    await waitFor(() =>
      expect(FakeGlobalWebSocket.instances.length).toBe(wsCountBeforeRefresh + 1),
    );
    const cam2Ws2 = FakeGlobalWebSocket.instances.at(-1)!;
    expect(cam2Ws2.url).toContain(`/cameras/${CAM_2}/video-stream/ws`);
    const nextNowMs = Date.now();
    await act(async () => {
      cam2Ws2.emit('open');
      cam2Ws2.emit('message', { data: JSON.stringify({ type: 'ready', metadataVersion: 2 }) });
      await Promise.resolve();
      cam2Ws2.emit('message', {
        data: JSON.stringify(makeMediaFrame('zone-cam-2', '11', nextNowMs)),
      });
      cam2Ws2.emit('message', {
        data: JSON.stringify(makeOverlayV2('zone-cam-2', '11', nextNowMs)),
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(cam2Ws2.sent.map((entry) => JSON.parse(entry))).toEqual([
      { type: 'authenticate', accessToken: 'tok-2', metadataVersion: 2, liveFace: true },
    ]);
    await waitFor(() => {
      const canvas = screen.getByTestId('raw-camera-media-canvas');
      expect(canvas.getAttribute('data-media-sequence')).toBe('11');
    });
    expect(calls.previews.length).toBe(previewCallsBeforeRefresh);
  });

  it('never keeps old pixels when the refreshed token is rejected with 403 on preview reauthentication', async () => {
    installBackendFetch();
    const manager = new WebSession(API_URL);
    manager.accept(makeLoginResponse('tok-1'));

    render(<ManagedMonitorHarness manager={manager} queryClient={queryClient} />);

    const cameraSelect = (await screen.findByRole('combobox', {
      name: /Camera/i,
    })) as HTMLSelectElement;
    await waitFor(() => expect(cameraSelect.options.length).toBeGreaterThanOrEqual(4));
    fireEvent.click(screen.getByTestId('monitor-focus-btn'));

    await waitFor(() =>
      expect(
        FakeGlobalWebSocket.instances.some((ws) =>
          ws.url.includes(`/cameras/${CAM_1}/video-stream/ws`),
        ),
      ).toBe(true),
    );
    const ws1 = FakeGlobalWebSocket.instances
      .filter((ws) => ws.url.includes(`/cameras/${CAM_1}/video-stream/ws`))
      .at(-1)!;
    const nowMs = Date.now();
    await act(async () => {
      ws1.emit('open');
      ws1.emit('message', { data: JSON.stringify({ type: 'ready', metadataVersion: 2 }) });
      await Promise.resolve();
      ws1.emit('message', { data: JSON.stringify(makeMediaFrame('zone-cam-1', '1', nowMs)) });
      ws1.emit('message', { data: JSON.stringify(makeOverlayV2('zone-cam-1', '1', nowMs)) });
      await Promise.resolve();
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(
        screen.getByTestId('raw-camera-media-canvas').getAttribute('data-media-sequence'),
      ).toBe('1'),
    );

    const wsCountBefore = FakeGlobalWebSocket.instances.length;
    const clearRectBefore = canvasClearRect.mock.calls.length;
    const drawCallsBefore = canvasDrawImage.mock.calls.length;
    await act(async () => {
      await manager.adapter(manager.getSnapshot().epoch).refreshAccessToken('tok-1');
    });

    // Old pixels immediately cleared before tok-2 authorization
    expect(ws1.closeCalls.length).toBeGreaterThanOrEqual(1);
    expect(canvasClearRect.mock.calls.length).toBeGreaterThan(clearRectBefore);
    expect(
      screen.queryByTestId('raw-camera-media-canvas')?.getAttribute('data-media-sequence') ?? null,
    ).toBeNull();

    await waitFor(() => expect(FakeGlobalWebSocket.instances.length).toBe(wsCountBefore + 1));
    const ws2 = FakeGlobalWebSocket.instances.at(-1)!;
    await act(async () => {
      ws2.emit('open');
      ws2.emit('message', {
        data: JSON.stringify({ type: 'error', status: 403, code: 'FORBIDDEN' }),
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(canvasDrawImage.mock.calls.length).toBe(drawCallsBefore);
    expect(
      screen.queryByTestId('raw-camera-media-canvas')?.getAttribute('data-media-sequence') ?? null,
    ).toBeNull();
    expect(screen.getByTestId('focused-live-media-layer').getAttribute('aria-hidden')).toBe('true');
  });

  it('immediately clears and remounts when managed refresh returns revoked roles even before currentUser refetches', async () => {
    const revokedUser = makeUser({ roleAssignments: [] });
    installBackendFetch({
      refreshResponse: () => makeLoginResponse('tok-2', revokedUser),
    });
    const manager = new WebSession(API_URL);
    manager.accept(makeLoginResponse('tok-1'));

    // userOverride stays stale with old roleAssignments (simulating stale useCurrentUser cache)
    render(
      <ManagedMonitorHarness
        manager={manager}
        userOverride={makeUser()}
        queryClient={queryClient}
      />,
    );

    const cameraSelect = (await screen.findByRole('combobox', {
      name: /Camera/i,
    })) as HTMLSelectElement;
    await waitFor(() => expect(cameraSelect.options.length).toBeGreaterThanOrEqual(4));
    fireEvent.click(screen.getByTestId('monitor-focus-btn'));

    await waitFor(() =>
      expect(
        FakeGlobalWebSocket.instances.some((ws) =>
          ws.url.includes(`/cameras/${CAM_1}/video-stream/ws`),
        ),
      ).toBe(true),
    );
    const ws1 = FakeGlobalWebSocket.instances
      .filter((ws) => ws.url.includes(`/cameras/${CAM_1}/video-stream/ws`))
      .at(-1)!;
    const nowMs = Date.now();
    await act(async () => {
      ws1.emit('open');
      ws1.emit('message', { data: JSON.stringify({ type: 'ready', metadataVersion: 2 }) });
      await Promise.resolve();
      ws1.emit('message', { data: JSON.stringify(makeMediaFrame('zone-cam-1', '5', nowMs)) });
      ws1.emit('message', { data: JSON.stringify(makeOverlayV2('zone-cam-1', '5', nowMs)) });
      await Promise.resolve();
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(
        screen.getByTestId('raw-camera-media-canvas').getAttribute('data-media-sequence'),
      ).toBe('5'),
    );

    // Block replacement listSites so a workspace reset stays visibly cleared (not keeping old Focus!)
    installBackendFetch({
      refreshResponse: () => makeLoginResponse('tok-2', revokedUser),
      sitesByToken: () => new Promise<Response>(() => {}),
    });

    await act(async () => {
      await manager.adapter(manager.getSnapshot().epoch).refreshAccessToken('tok-1');
    });

    expect(ws1.closeCalls.length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByTestId('raw-camera-media-canvas')).toBeNull();
    expect(screen.queryByTestId('monitor-focus-btn')).toBeNull();
    expect(screen.getByRole('alert')).toBeTruthy();
  });

  it('clears and blocks SiteA catalog and pixels when managed refresh moves scope SiteA -> SiteB even before currentUser refetches', async () => {
    const siteBOnlyUser = makeUser({
      roleAssignments: [{ role: 'SAFETY_OFFICER', siteId: SITE_B }],
    });
    const { calls } = installBackendFetch({
      refreshResponse: () => makeLoginResponse('tok-2', siteBOnlyUser),
    });
    const manager = new WebSession(API_URL);
    manager.accept(makeLoginResponse('tok-1'));

    // userOverride stays stale with SITE_A (simulating stale useCurrentUser cache)
    render(
      <ManagedMonitorHarness
        manager={manager}
        userOverride={makeUser()}
        queryClient={queryClient}
      />,
    );

    const cameraSelect = (await screen.findByRole('combobox', {
      name: /Camera/i,
    })) as HTMLSelectElement;
    await waitFor(() => expect(cameraSelect.options.length).toBeGreaterThanOrEqual(4));
    fireEvent.click(screen.getByTestId('monitor-focus-btn'));

    await waitFor(() =>
      expect(
        FakeGlobalWebSocket.instances.some((ws) =>
          ws.url.includes(`/cameras/${CAM_1}/video-stream/ws`),
        ),
      ).toBe(true),
    );
    const siteAWs = FakeGlobalWebSocket.instances
      .filter((ws) => ws.url.includes(`/cameras/${CAM_1}/video-stream/ws`))
      .at(-1)!;
    const nowMs = Date.now();
    await act(async () => {
      siteAWs.emit('open');
      siteAWs.emit('message', { data: JSON.stringify({ type: 'ready', metadataVersion: 2 }) });
      await Promise.resolve();
      siteAWs.emit('message', { data: JSON.stringify(makeMediaFrame('zone-cam-1', '7', nowMs)) });
      siteAWs.emit('message', { data: JSON.stringify(makeOverlayV2('zone-cam-1', '7', nowMs)) });
      await Promise.resolve();
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(
        screen.getByTestId('raw-camera-media-canvas').getAttribute('data-media-sequence'),
      ).toBe('7'),
    );

    const wsCountBeforeRefresh = FakeGlobalWebSocket.instances.length;

    // Managed refresh moves the user from SITE_A -> SITE_B (still holds SAFETY_OFFICER monitor role).
    // Even though listSites returns both SITE_A and SITE_B, SITE_A catalog and pixels must be cleared & blocked.
    await act(async () => {
      const next = await manager.adapter(manager.getSnapshot().epoch).refreshAccessToken('tok-1');
      expect(next).toBe('tok-2');
    });

    expect(siteAWs.closeCalls.length).toBeGreaterThanOrEqual(1);
    await waitFor(() => {
      const siteSelect = screen.getByRole('combobox', { name: /Site/i }) as HTMLSelectElement;
      expect(siteSelect.value).toBe(SITE_B);
      expect(Array.from(siteSelect.options).map((opt) => opt.value)).toEqual([SITE_B]);
    });

    // Zero SITE_A preview-camera catalog fetches or SITE_A WebSockets under tok-2!
    expect(calls.cameraRequests.some((req) => req.token === 'tok-2' && req.siteId === SITE_A)).toBe(
      false,
    );
    const postRefreshSockets = FakeGlobalWebSocket.instances.slice(wsCountBeforeRefresh);
    expect(postRefreshSockets.some((ws) => ws.url.includes(`/sites/${SITE_A}/`))).toBe(false);
    expect(
      screen.queryByTestId('raw-camera-media-canvas')?.getAttribute('data-media-sequence') ?? null,
    ).not.toBe('7');
  });

  it('immediately clears on logout/epoch increment, user change, role revocation, and API origin change', async () => {
    installBackendFetch();
    const manager = new WebSession(API_URL);
    manager.accept(makeLoginResponse('tok-1'));

    const view = render(<ManagedMonitorHarness manager={manager} queryClient={queryClient} />);

    const cameraSelect = (await screen.findByRole('combobox', {
      name: /Camera/i,
    })) as HTMLSelectElement;
    await waitFor(() => expect(cameraSelect.options.length).toBeGreaterThanOrEqual(4));
    fireEvent.click(screen.getByTestId('monitor-focus-btn'));

    await waitFor(() =>
      expect(
        FakeGlobalWebSocket.instances.some((ws) =>
          ws.url.includes(`/cameras/${CAM_1}/video-stream/ws`),
        ),
      ).toBe(true),
    );
    const ws1 = FakeGlobalWebSocket.instances
      .filter((ws) => ws.url.includes(`/cameras/${CAM_1}/video-stream/ws`))
      .at(-1)!;
    const nowMs = Date.now();
    await act(async () => {
      ws1.emit('open');
      ws1.emit('message', { data: JSON.stringify({ type: 'ready', metadataVersion: 2 }) });
      await Promise.resolve();
      ws1.emit('message', { data: JSON.stringify(makeMediaFrame('zone-cam-1', '3', nowMs)) });
      ws1.emit('message', { data: JSON.stringify(makeOverlayV2('zone-cam-1', '3', nowMs)) });
      await Promise.resolve();
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(
        screen.getByTestId('raw-camera-media-canvas').getAttribute('data-media-sequence'),
      ).toBe('3'),
    );

    // 1) Logout (signOutLocally increments epoch and clears token) -> immediately closes WS & clears pixels
    act(() => {
      manager.signOutLocally();
    });
    expect(ws1.closeCalls.length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByTestId('raw-camera-media-canvas')).toBeNull();
    expect(screen.getByRole('alert')).toBeTruthy();

    // Re-accept on new epoch and re-enter Focus
    act(() => {
      manager.accept(makeLoginResponse('tok-relogin'));
    });
    const cameraSelect2 = (await screen.findByRole('combobox', {
      name: /Camera/i,
    })) as HTMLSelectElement;
    await waitFor(() => expect(cameraSelect2.options.length).toBeGreaterThanOrEqual(4));
    fireEvent.click(screen.getByTestId('monitor-focus-btn'));
    await waitFor(() =>
      expect(screen.getByTestId('monitor-focus-btn').getAttribute('aria-pressed')).toBe('true'),
    );

    // 2) Role revocation (site removed) -> immediate clear & denied banner
    view.rerender(
      <ManagedMonitorHarness
        manager={manager}
        userOverride={makeUser({ roleAssignments: [] })}
        queryClient={queryClient}
      />,
    );
    expect(screen.queryByTestId('raw-camera-media-canvas')).toBeNull();
    expect(screen.queryByTestId('monitor-focus-btn')).toBeNull();
    expect(screen.getByRole('alert')).toBeTruthy();

    // Restore roles and verify user change, API-client/manager swap, and API origin change each reset immediately while metadata is pending
    view.rerender(<ManagedMonitorHarness manager={manager} queryClient={queryClient} />);
    await waitFor(() => expect(screen.getByTestId('monitor-focus-btn')).toBeTruthy());
    fireEvent.click(screen.getByTestId('monitor-focus-btn'));
    await waitFor(() =>
      expect(screen.getByTestId('monitor-focus-btn').getAttribute('aria-pressed')).toBe('true'),
    );

    // 3) User ID change -> immediate reset
    installBackendFetch({ sitesByToken: () => new Promise<Response>(() => {}) });
    view.rerender(
      <ManagedMonitorHarness
        manager={manager}
        userOverride={makeUser({ id: 'user-officer-2', username: 'officer.two' })}
        queryClient={queryClient}
      />,
    );
    expect(screen.queryByTestId('raw-camera-media-canvas')).toBeNull();
    expect(screen.queryByTestId('monitor-focus-btn')).toBeNull();

    // Restore original user and verify API-client/manager swap resets immediately
    installBackendFetch();
    view.rerender(<ManagedMonitorHarness manager={manager} queryClient={queryClient} />);
    await waitFor(() => expect(screen.getByTestId('monitor-focus-btn')).toBeTruthy());
    fireEvent.click(screen.getByTestId('monitor-focus-btn'));
    await waitFor(() =>
      expect(screen.getByTestId('monitor-focus-btn').getAttribute('aria-pressed')).toBe('true'),
    );

    const replacementManager = new WebSession(API_URL);
    replacementManager.accept(makeLoginResponse('tok-relogin'));
    installBackendFetch({ sitesByToken: () => new Promise<Response>(() => {}) });
    view.rerender(<ManagedMonitorHarness manager={replacementManager} queryClient={queryClient} />);
    expect(screen.queryByTestId('raw-camera-media-canvas')).toBeNull();
    expect(screen.queryByTestId('monitor-focus-btn')).toBeNull();

    // Restore manager and verify API origin change resets immediately
    installBackendFetch();
    view.rerender(<ManagedMonitorHarness manager={manager} queryClient={queryClient} />);
    await waitFor(() => expect(screen.getByTestId('monitor-focus-btn')).toBeTruthy());
    fireEvent.click(screen.getByTestId('monitor-focus-btn'));
    await waitFor(() =>
      expect(screen.getByTestId('monitor-focus-btn').getAttribute('aria-pressed')).toBe('true'),
    );

    installBackendFetch({ sitesByToken: () => new Promise<Response>(() => {}) });
    view.rerender(
      <ManagedMonitorHarness manager={manager} apiUrl={API_URL_B} queryClient={queryClient} />,
    );
    expect(screen.queryByTestId('raw-camera-media-canvas')).toBeNull();
    expect(screen.queryByTestId('monitor-focus-btn')).toBeNull();
  });

  it('still resets immediately on arbitrary standalone token rotation without a trusted managed WebSession', async () => {
    installBackendFetch();

    const view = render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/ppe']}>
          <PpeMonitorWorkspace
            apiUrl={API_URL}
            session={{ accessToken: 'standalone-1', user: makeUser() }}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const cameraSelect = (await screen.findByRole('combobox', {
      name: /Camera/i,
    })) as HTMLSelectElement;
    await waitFor(() => expect(cameraSelect.options.length).toBeGreaterThanOrEqual(4));
    fireEvent.click(screen.getByTestId('monitor-focus-btn'));
    await waitFor(() =>
      expect(screen.getByTestId('monitor-focus-btn').getAttribute('aria-pressed')).toBe('true'),
    );

    // Block subsequent sites fetch so any workspace reset clears Focus immediately
    installBackendFetch({ sitesByToken: () => new Promise<Response>(() => {}) });
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/ppe']}>
          <PpeMonitorWorkspace
            apiUrl={API_URL}
            session={{ accessToken: 'standalone-2', user: makeUser() }}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(screen.queryByTestId('monitor-focus-btn')).toBeNull();
    expect(screen.queryByTestId('raw-camera-media-canvas')).toBeNull();
  });
});
