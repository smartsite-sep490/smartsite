// @vitest-environment jsdom
import React from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Link, MemoryRouter, Route, Routes, useSearchParams } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  type LoginResponse,
  type SmartSiteManagementClient,
} from '@smartsite/api-client';
import type { CameraResponse, Page, SiteResponse } from '@smartsite/contracts/management';
import { AuthContext } from '../../features/auth/auth-session';
import { WebSession } from '../../features/auth/web-session';
import { PpeMonitorWorkspace } from '../ppe/PpeMonitorWorkspace';
import { RestrictedZoneView } from '../zones/RestrictedZoneView';
import { deriveCameraSetupSharedSession } from './camera-setup-session';
import {
  MONITOR_CAMERA_HANDOFF_QUERY_PREFIX,
  useMonitorCameraHandoffObserver,
} from './monitor-camera-handoff';
import { useCameraSetupWorkspace } from './useCameraSetupWorkspace';

const mockClient = vi.hoisted(() => ({ current: null as unknown as SmartSiteManagementClient }));

vi.mock('../../features/auth/auth-session', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../features/auth/auth-session')>()),
  useManagementClient: () => mockClient.current,
}));

vi.mock('../ppe/FocusedCameraMedia', () => ({
  FocusedCameraMedia: ({
    siteId,
    camera,
    observationMode,
  }: {
    siteId: string;
    camera: { id: string };
    observationMode?: string;
  }) => (
    <div
      data-testid="live-media-probe"
      data-site={siteId}
      data-camera={camera.id}
      data-mode={observationMode ?? 'ppe'}
    />
  ),
}));

if (typeof globalThis.ResizeObserver !== 'function') {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}

const API_URL = 'https://api.smartsite.local';
const SITE_A = '11111111-1111-4111-8111-111111111111';
const CAM_1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const LOGIN_RESPONSE: LoginResponse = {
  accessToken: 'real-shape-token-1',
  tokenType: 'Bearer',
  accessTokenExpiresAt: '2026-12-26T00:00:00.000Z',
  refreshTokenExpiresAt: '2026-12-27T00:00:00.000Z',
  user: {
    id: 'manager-1',
    username: 'demo.manager',
    displayName: 'Site Manager Demo',
    isActive: true,
    mustChangePassword: false,
    roleAssignments: [{ role: 'SITE_MANAGER', siteId: SITE_A }],
  },
};

const SITE_ITEM: SiteResponse = {
  id: SITE_A,
  code: 'RIVERSIDE',
  name: 'Bình An',
  createdAt: '2026-12-01T00:00:00.000Z',
};

const CAMERA_ITEM: CameraResponse = {
  type: 'ZONE',
  gateId: null,
  id: CAM_1,
  siteId: SITE_A,
  externalId: 'tapo-tc70',
  code: 'TAPO',
  name: 'Tapo TC70',
  status: 'ACTIVE',
  configurationVersion: 28,
  createdAt: '2026-12-01T00:00:00.000Z',
};

function SetupProbe({ manager, epoch }: { manager: WebSession; epoch: number }) {
  const sharedSession = deriveCameraSetupSharedSession({
    apiUrl: API_URL,
    auth: {
      manager,
      epoch,
      accessToken: manager.getSnapshot().token,
      isSessionExpired: false,
    },
    currentUser: {
      data: LOGIN_RESPONSE.user,
      isPending: false,
      isError: false,
    },
  });
  if (!sharedSession) {
    throw new Error('Expected ready production-shaped sharedSession');
  }
  return <SetupProbeInner sharedSession={sharedSession} />;
}

function SetupProbeInner({
  sharedSession,
}: {
  sharedSession: NonNullable<ReturnType<typeof deriveCameraSetupSharedSession>>;
}) {
  const workspace = useCameraSetupWorkspace(API_URL, sharedSession);
  return (
    <div>
      <span data-testid="setup-ready">
        {workspace.site && workspace.rows.length > 0 ? 'yes' : 'no'}
      </span>
      <Link to={`/ppe?siteId=${SITE_A}&cameraId=${CAM_1}`}>Open PPE</Link>
      <Link to={`/zones?siteId=${SITE_A}&cameraId=${CAM_1}`}>Open Zones</Link>
    </div>
  );
}

function ZoneRouteProbe({ session }: { session: Pick<LoginResponse, 'accessToken' | 'user'> }) {
  const [params] = useSearchParams();
  return (
    <RestrictedZoneView
      apiUrl={API_URL}
      authenticatedSession={session}
      linkedSiteId={params.get('siteId') ?? undefined}
      linkedCameraId={params.get('cameraId') ?? undefined}
    />
  );
}

function Shell({ manager }: { manager: WebSession }) {
  const snapshot = manager.getSnapshot();
  useMonitorCameraHandoffObserver({
    apiUrl: API_URL,
    manager,
    epoch: snapshot.epoch,
    accessToken: snapshot.token,
    user: LOGIN_RESPONSE.user,
  });
  const session = {
    accessToken: snapshot.token!,
    user: LOGIN_RESPONSE.user,
  };
  return (
    <Routes>
      <Route
        path="/camera-setup"
        element={<SetupProbe manager={manager} epoch={snapshot.epoch} />}
      />
      <Route path="/ppe" element={<PpeMonitorWorkspace apiUrl={API_URL} session={session} />} />
      <Route path="/zones" element={<ZoneRouteProbe session={session} />} />
    </Routes>
  );
}

describe('monitor-camera-handoff real setup-to-monitor flow', () => {
  let queryClient: QueryClient;
  let manager: WebSession;

  beforeEach(() => {
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    manager = new WebSession(API_URL);
    manager.accept(LOGIN_RESPONSE);
  });

  afterEach(() => {
    cleanup();
    manager.dispose();
    queryClient.clear();
    vi.restoreAllMocks();
  });

  it('captures real useCameraSetupWorkspace query keys through WebSession and opens PPE and Zone media immediately while fresh APIs are pending, without cache mutation or getAll scan on render', async () => {
    let phase: 'setup' | 'pending' = 'setup';
    const listSites = vi.fn((): Promise<Page<SiteResponse>> =>
      phase === 'setup' ? Promise.resolve({ items: [SITE_ITEM], total: 1 }) : new Promise(() => {}),
    );
    const listCameras = vi.fn((): Promise<Page<CameraResponse>> =>
      phase === 'setup'
        ? Promise.resolve({ items: [CAMERA_ITEM], total: 1 })
        : new Promise(() => {}),
    );
    const listPreviewCameras = vi.fn((): Promise<Page<CameraResponse>> => new Promise(() => {}));
    const listRegions = vi.fn(() => new Promise(() => {}));
    const listZones = vi.fn(() => new Promise(() => {}));
    mockClient.current = {
      listSites,
      listCameras,
      listPreviewCameras,
      listRegions,
      listZones,
    } as unknown as SmartSiteManagementClient;

    const snapshot = manager.getSnapshot();
    const authValue = {
      manager,
      epoch: snapshot.epoch,
      accessToken: snapshot.token,
      setAccessToken: () => undefined,
      isSessionExpired: false,
      triggerSessionExpired: () => undefined,
      dismissSessionExpired: () => undefined,
    };

    const view = render(
      <QueryClientProvider client={queryClient}>
        <AuthContext.Provider value={authValue}>
          <MemoryRouter initialEntries={[`/camera-setup?siteId=${SITE_A}&cameraId=${CAM_1}`]}>
            <Shell manager={manager} />
          </MemoryRouter>
        </AuthContext.Provider>
      </QueryClientProvider>,
    );

    await waitFor(() => expect(screen.getByTestId('setup-ready').textContent).toBe('yes'));
    await waitFor(() =>
      expect(
        queryClient.getQueryCache().findAll({ queryKey: [MONITOR_CAMERA_HANDOFF_QUERY_PREFIX] }),
      ).toHaveLength(1),
    );
    const storedKey = JSON.stringify(
      queryClient.getQueryCache().findAll({ queryKey: [MONITOR_CAMERA_HANDOFF_QUERY_PREFIX] })[0]!
        .queryKey,
    );
    expect(storedKey).not.toContain(LOGIN_RESPONSE.accessToken);

    phase = 'pending';
    const removeSpy = vi.spyOn(queryClient, 'removeQueries');
    const getAllSpy = vi.spyOn(queryClient.getQueryCache(), 'getAll');

    // Navigate setup -> PPE while both listSites and listPreviewCameras remain pending.
    fireEvent.click(screen.getByRole('link', { name: 'Open PPE' }));
    const ppeProbe = await screen.findByTestId('live-media-probe');
    expect(ppeProbe.getAttribute('data-site')).toBe(SITE_A);
    expect(ppeProbe.getAttribute('data-camera')).toBe(CAM_1);
    expect(ppeProbe.getAttribute('data-mode')).toBe('ppe');
    // Setup queries used gcTime: 0 and were garbage-collected on unmount, yet handoff succeeded.
    expect(listPreviewCameras).toHaveBeenCalledTimes(1);
    expect(removeSpy).not.toHaveBeenCalled();
    expect(getAllSpy).not.toHaveBeenCalled();
    view.unmount();

    // Navigate setup -> Zones on the same QueryCache while listSites and listCameras remain pending.
    removeSpy.mockClear();
    getAllSpy.mockClear();
    render(
      <QueryClientProvider client={queryClient}>
        <AuthContext.Provider value={authValue}>
          <MemoryRouter initialEntries={[`/zones?siteId=${SITE_A}&cameraId=${CAM_1}`]}>
            <Shell manager={manager} />
          </MemoryRouter>
        </AuthContext.Provider>
      </QueryClientProvider>,
    );
    const zoneProbe = await screen.findByTestId('live-media-probe');
    expect(zoneProbe.getAttribute('data-site')).toBe(SITE_A);
    expect(zoneProbe.getAttribute('data-camera')).toBe(CAM_1);
    expect(zoneProbe.getAttribute('data-mode')).toBe('zone');
    expect(removeSpy).not.toHaveBeenCalled();
    expect(getAllSpy).not.toHaveBeenCalled();
  });

  it('clears handoff on 403 error on setup sites query and does not resurrect stale camera data on navigation', async () => {
    let phase: 'setup' | 'pending' = 'setup';
    mockClient.current = {
      listSites: vi.fn((): Promise<Page<SiteResponse>> =>
        phase === 'setup'
          ? Promise.resolve({ items: [SITE_ITEM], total: 1 })
          : new Promise(() => {}),
      ),
      listCameras: vi.fn((): Promise<Page<CameraResponse>> =>
        phase === 'setup'
          ? Promise.resolve({ items: [CAMERA_ITEM], total: 1 })
          : new Promise(() => {}),
      ),
      listPreviewCameras: vi.fn((): Promise<Page<CameraResponse>> => new Promise(() => {})),
      listRegions: vi.fn(() => new Promise(() => {})),
      listZones: vi.fn(() => new Promise(() => {})),
    } as unknown as SmartSiteManagementClient;

    const snapshot = manager.getSnapshot();
    const authValue = {
      manager,
      epoch: snapshot.epoch,
      accessToken: snapshot.token,
      setAccessToken: () => undefined,
      isSessionExpired: false,
      triggerSessionExpired: () => undefined,
      dismissSessionExpired: () => undefined,
    };

    render(
      <QueryClientProvider client={queryClient}>
        <AuthContext.Provider value={authValue}>
          <MemoryRouter initialEntries={[`/camera-setup?siteId=${SITE_A}&cameraId=${CAM_1}`]}>
            <Shell manager={manager} />
          </MemoryRouter>
        </AuthContext.Provider>
      </QueryClientProvider>,
    );

    await waitFor(() => expect(screen.getByTestId('setup-ready').textContent).toBe('yes'));
    await waitFor(() =>
      expect(
        queryClient.getQueryCache().findAll({ queryKey: [MONITOR_CAMERA_HANDOFF_QUERY_PREFIX] }),
      ).toHaveLength(1),
    );

    // Trigger 403 denial on setup sites query (different query from cameras) and verify handoff clears.
    (mockClient.current.listSites as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new ApiError('http', 'Forbidden', 403),
    );
    const sitesQuery = queryClient
      .getQueryCache()
      .getAll()
      .find((q) => q.queryKey[0] === 'camera-setup' && q.queryKey[6] === 'sites');
    expect(sitesQuery).toBeDefined();
    await sitesQuery!.fetch().catch(() => undefined);

    await waitFor(() =>
      expect(
        queryClient.getQueryCache().findAll({ queryKey: [MONITOR_CAMERA_HANDOFF_QUERY_PREFIX] }),
      ).toHaveLength(0),
    );

    phase = 'pending';
    fireEvent.click(screen.getByRole('link', { name: 'Open PPE' }));
    await waitFor(() => expect(mockClient.current.listPreviewCameras).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId('live-media-probe')).toBeNull();
  });
});
