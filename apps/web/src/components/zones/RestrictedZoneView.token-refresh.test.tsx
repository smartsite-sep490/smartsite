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
import { RestrictedZoneView } from './RestrictedZoneView';

const API_URL = 'https://api.smartsite.test';
const SITE_A = '11111111-1111-4111-8111-111111111111';
const SITE_B = '11111111-1111-4111-8111-111111111112';
const CAM_1 = '22222222-2222-4222-8222-222222222221';
const CAM_2 = '22222222-2222-4222-8222-222222222222';
const CAM_B1 = '22222222-2222-4222-8222-222222222229';
const STREAM_SESSION = '44444444-4444-4444-8444-444444444444';

function makeUser(overrides: Partial<AccountResponse> = {}): AccountResponse {
  return {
    id: 'zone-officer-1',
    username: 'zone.officer',
    displayName: 'Zone Officer',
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

function ManagedZoneHarness({
  manager,
  queryClient,
  userOverride,
}: {
  manager: WebSession;
  queryClient: QueryClient;
  userOverride?: AccountResponse;
}) {
  const snapshot = useSyncExternalStore(manager.subscribe, manager.getSnapshot);
  const effectiveToken = snapshot.token ?? '';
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
        <MemoryRouter initialEntries={['/zones']}>
          <RestrictedZoneView
            apiUrl={API_URL}
            authenticatedSession={{ accessToken: effectiveToken, user: effectiveUser }}
          />
        </MemoryRouter>
      </AuthContext.Provider>
    </QueryClientProvider>
  );
}

describe('RestrictedZoneView same-session managed token refresh and revocation boundaries', () => {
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

  function installZoneBackendFetch(options?: {
    refreshResponse?: () => LoginResponse;
    sitesByToken?: (token: string) => Response | Promise<Response>;
  }) {
    const calls = {
      sites: [] as string[],
      cameras: [] as string[],
      cameraRequests: [] as Array<{ siteId: string; token: string }>,
      regions: [] as string[],
      zones: [] as string[],
    };
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      const auth = new Headers(init?.headers).get('Authorization') ?? '';
      const token = auth.replace(/^Bearer\s+/i, '');

      const pathname = new URL(url).pathname;

      if (pathname === '/api/v1/auth/refresh') {
        return Response.json(
          options?.refreshResponse ? options.refreshResponse() : makeLoginResponse('tok-2'),
        );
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
      if (pathname === `/api/v1/sites/${SITE_A}/cameras`) {
        calls.cameras.push(token);
        calls.cameraRequests.push({ siteId: SITE_A, token });
        return Response.json({
          items: [
            {
              id: CAM_1,
              siteId: SITE_A,
              type: 'ZONE',
              code: 'CAM-1',
              name: 'Zone Cam 1',
              externalId: 'zone-cam-1',
              status: 'ACTIVE',
              configurationVersion: 2,
            },
            {
              id: CAM_2,
              siteId: SITE_A,
              type: 'ZONE',
              code: 'CAM-2',
              name: 'Zone Cam 2',
              externalId: 'zone-cam-2',
              status: 'ACTIVE',
              configurationVersion: 2,
            },
          ],
          total: 2,
        });
      }
      if (pathname === `/api/v1/sites/${SITE_B}/cameras`) {
        calls.cameras.push(token);
        calls.cameraRequests.push({ siteId: SITE_B, token });
        return Response.json({
          items: [
            {
              id: CAM_B1,
              siteId: SITE_B,
              type: 'ZONE',
              code: 'CAM-B1',
              name: 'Harbor Zone Cam',
              externalId: 'zone-cam-b1',
              status: 'ACTIVE',
              configurationVersion: 2,
            },
          ],
          total: 1,
        });
      }
      if (url.includes('/regions')) {
        calls.regions.push(token);
        return Response.json({ items: [], total: 0 });
      }
      if (url.includes('/observation-zones')) {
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
      if (url.includes('/application-status')) {
        const match = /\/sites\/([^/]+)\/cameras\/([^/]+)\/application-status/.exec(pathname);
        return Response.json({
          siteId: match?.[1] ?? SITE_A,
          cameraId: match?.[2] ?? CAM_2,
          desiredRevision: 2,
          applicationState: 'LOADED',
          observedAt: new Date().toISOString(),
          lastReceiptAt: new Date().toISOString(),
          reasonCode: null,
        });
      }
      if (pathname.endsWith('/zones')) {
        calls.zones.push(token);
        return Response.json({ items: [], total: 0 });
      }
      return new Response('{}', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchMock);
    return { fetchMock, calls };
  }

  it('keeps selected Zone camera and catalog across same-session managed refresh while clearing old pixels and reauthenticating WS with the fresh token', async () => {
    const { calls } = installZoneBackendFetch();
    const manager = new WebSession(API_URL);
    manager.accept(makeLoginResponse('tok-1'));

    render(<ManagedZoneHarness manager={manager} queryClient={queryClient} />);

    // Select second camera in Zone monitor
    await waitFor(() =>
      expect(document.querySelectorAll('select').length).toBeGreaterThanOrEqual(2),
    );
    const selects = Array.from(document.querySelectorAll('select')) as HTMLSelectElement[];
    const cameraSelect = selects[1]!;
    await waitFor(() => expect(cameraSelect.options.length).toBeGreaterThanOrEqual(2));
    fireEvent.change(cameraSelect, { target: { value: CAM_2 } });

    await waitFor(() =>
      expect(
        FakeGlobalWebSocket.instances.some((ws) =>
          ws.url.includes(`/cameras/${CAM_2}/video-stream/ws`),
        ),
      ).toBe(true),
    );
    const ws1 = FakeGlobalWebSocket.instances
      .filter((ws) => ws.url.includes(`/cameras/${CAM_2}/video-stream/ws`))
      .at(-1)!;
    const nowMs = Date.now();
    await act(async () => {
      ws1.emit('open');
      ws1.emit('message', { data: JSON.stringify({ type: 'ready', metadataVersion: 2 }) });
      await Promise.resolve();
      ws1.emit('message', { data: JSON.stringify(makeMediaFrame('zone-cam-2', '20', nowMs)) });
      ws1.emit('message', { data: JSON.stringify(makeOverlayV2('zone-cam-2', '20', nowMs)) });
      await Promise.resolve();
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(
        screen.getByTestId('raw-camera-media-canvas').getAttribute('data-media-sequence'),
      ).toBe('20'),
    );

    const sitesBefore = calls.sites.length;
    const camerasBefore = calls.cameras.length;
    const wsCountBefore = FakeGlobalWebSocket.instances.length;
    const clearRectBefore = canvasClearRect.mock.calls.length;

    // Same-session managed refresh
    await act(async () => {
      const next = await manager.adapter(manager.getSnapshot().epoch).refreshAccessToken('tok-1');
      expect(next).toBe('tok-2');
    });

    // Camera selection & metadata preserved without refetching
    expect(cameraSelect.value).toBe(CAM_2);
    expect(calls.sites.length).toBe(sitesBefore);
    expect(calls.cameras.length).toBe(camerasBefore);

    // Old WS closed and old pixels synchronously cleared on the persistent canvas
    expect(ws1.closeCalls.length).toBeGreaterThanOrEqual(1);
    expect(canvasClearRect.mock.calls.length).toBeGreaterThan(clearRectBefore);
    const clearedCanvas = screen.getByTestId('raw-camera-media-canvas');
    expect(clearedCanvas.getAttribute('data-media-sequence')).toBeNull();
    expect(clearedCanvas.getAttribute('data-overlay-state')).toBe('raw_not_ready');
    expect(screen.getByTestId('focused-live-media-layer').getAttribute('aria-hidden')).toBe('true');

    // Fresh WS authenticates with tok-2 and renders frame 21
    await waitFor(() => expect(FakeGlobalWebSocket.instances.length).toBe(wsCountBefore + 1));
    const ws2 = FakeGlobalWebSocket.instances.at(-1)!;
    const nextNowMs = Date.now();
    await act(async () => {
      ws2.emit('open');
      ws2.emit('message', { data: JSON.stringify({ type: 'ready', metadataVersion: 2 }) });
      await Promise.resolve();
      ws2.emit('message', { data: JSON.stringify(makeMediaFrame('zone-cam-2', '21', nextNowMs)) });
      ws2.emit('message', { data: JSON.stringify(makeOverlayV2('zone-cam-2', '21', nextNowMs)) });
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(ws2.sent.map((entry) => JSON.parse(entry))).toEqual([
      { type: 'authenticate', accessToken: 'tok-2', metadataVersion: 2, liveFace: true },
    ]);
    await waitFor(() =>
      expect(
        screen.getByTestId('raw-camera-media-canvas').getAttribute('data-media-sequence'),
      ).toBe('21'),
    );
  });

  it('immediately clears Zone metadata and preview pixels on arbitrary standalone token replacement and on logout', async () => {
    installZoneBackendFetch();

    const view = render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/zones']}>
          <RestrictedZoneView
            apiUrl={API_URL}
            authenticatedSession={{ accessToken: 'standalone-1', user: makeUser() }}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );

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

    // Arbitrary standalone token replacement (no managed WebSession) must clear old metadata & pixels immediately!
    installZoneBackendFetch({ sitesByToken: () => new Promise<Response>(() => {}) });
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/zones']}>
          <RestrictedZoneView
            apiUrl={API_URL}
            authenticatedSession={{ accessToken: 'standalone-2', user: makeUser() }}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(ws1.closeCalls.length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByTestId('raw-camera-media-canvas')).toBeNull();
    // Stale camera selector from standalone-1 MUST NOT stay populated while standalone-2 sites are pending
    const selects = Array.from(document.querySelectorAll('select')) as HTMLSelectElement[];
    expect(selects.every((sel) => sel.value !== CAM_1)).toBe(true);

    // Empty token (logout) must fail closed immediately with no preview mounted
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/zones']}>
          <RestrictedZoneView
            apiUrl={API_URL}
            authenticatedSession={{ accessToken: '', user: makeUser() }}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(screen.queryByTestId('raw-camera-media-canvas')).toBeNull();
  });

  it('clears and blocks SiteA catalog and pixels when managed refresh moves scope SiteA -> SiteB even before currentUser refetches', async () => {
    const siteBOnlyUser = makeUser({
      roleAssignments: [{ role: 'SAFETY_OFFICER', siteId: SITE_B }],
    });
    const { calls } = installZoneBackendFetch({
      refreshResponse: () => makeLoginResponse('tok-2', siteBOnlyUser),
    });
    const manager = new WebSession(API_URL);
    manager.accept(makeLoginResponse('tok-1'));

    render(
      <ManagedZoneHarness manager={manager} userOverride={makeUser()} queryClient={queryClient} />,
    );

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
      siteAWs.emit('message', { data: JSON.stringify(makeMediaFrame('zone-cam-1', '9', nowMs)) });
      siteAWs.emit('message', { data: JSON.stringify(makeOverlayV2('zone-cam-1', '9', nowMs)) });
      await Promise.resolve();
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(
        screen.getByTestId('raw-camera-media-canvas').getAttribute('data-media-sequence'),
      ).toBe('9'),
    );

    const wsCountBeforeRefresh = FakeGlobalWebSocket.instances.length;

    await act(async () => {
      const next = await manager.adapter(manager.getSnapshot().epoch).refreshAccessToken('tok-1');
      expect(next).toBe('tok-2');
    });

    expect(siteAWs.closeCalls.length).toBeGreaterThanOrEqual(1);
    await waitFor(() => {
      const selects = Array.from(document.querySelectorAll('select')) as HTMLSelectElement[];
      expect(selects[0]?.value).toBe(SITE_B);
      expect(Array.from(selects[0]?.options ?? []).map((opt) => opt.value)).toEqual([SITE_B]);
    });

    // Zero SITE_A camera fetches or SITE_A WebSockets under tok-2!
    expect(calls.cameraRequests.some((req) => req.token === 'tok-2' && req.siteId === SITE_A)).toBe(
      false,
    );
    const postRefreshSockets = FakeGlobalWebSocket.instances.slice(wsCountBeforeRefresh);
    expect(postRefreshSockets.some((ws) => ws.url.includes(`/sites/${SITE_A}/`))).toBe(false);
    expect(
      screen.queryByTestId('raw-camera-media-canvas')?.getAttribute('data-media-sequence') ?? null,
    ).not.toBe('9');
  });

  it('immediately clears Zone preview and denies access when managed refresh returns revoked roles even before currentUser refetches', async () => {
    const revokedUser = makeUser({ roleAssignments: [] });
    installZoneBackendFetch({
      refreshResponse: () => makeLoginResponse('tok-2', revokedUser),
    });
    const manager = new WebSession(API_URL);
    manager.accept(makeLoginResponse('tok-1'));

    render(
      <ManagedZoneHarness manager={manager} userOverride={makeUser()} queryClient={queryClient} />,
    );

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
      ws1.emit('message', { data: JSON.stringify(makeMediaFrame('zone-cam-1', '12', nowMs)) });
      ws1.emit('message', { data: JSON.stringify(makeOverlayV2('zone-cam-1', '12', nowMs)) });
      await Promise.resolve();
      await Promise.resolve();
    });
    await waitFor(() =>
      expect(
        screen.getByTestId('raw-camera-media-canvas').getAttribute('data-media-sequence'),
      ).toBe('12'),
    );

    await act(async () => {
      await manager.adapter(manager.getSnapshot().epoch).refreshAccessToken('tok-1');
    });

    expect(ws1.closeCalls.length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByTestId('raw-camera-media-canvas')).toBeNull();
    expect(screen.getByRole('alert')).toBeTruthy();
  });
});
