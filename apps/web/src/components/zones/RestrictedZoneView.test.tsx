// @vitest-environment jsdom
import React from 'react';
import { render, screen, cleanup, waitFor, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { RestrictedZoneView } from './RestrictedZoneView';
import { AuthContext } from '../../features/auth/auth-session';
import type { WebSession } from '../../features/auth/web-session';
import {
  MONITOR_CAMERA_HANDOFF_TTL_MS,
  readMonitorCameraHandoff,
  recordMonitorCameraHandoff,
} from '../cameras/monitor-camera-handoff';
import { SmartSiteManagementClient, ApiError } from '@smartsite/api-client';
import type { LoginResponse, SiteResponse, Page } from '@smartsite/api-client';
import {
  getDraftStorageKey,
  loadLocalDraft,
  saveLocalDraft,
  type CameraResponse,
  type RegionResponse,
} from './zonePolygonAdapter';
import type { DecodedPreview } from '../cameras/useRealtimePreview';
import type { VideoTestDetection } from '../cameras/videoTestFixture';

if (typeof globalThis.ResizeObserver !== 'function') {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}

vi.mock('../ppe/FocusedCameraMedia', () => ({
  FocusedCameraMedia: ({ siteId, camera }: { siteId: string; camera: { id: string } }) => (
    <div data-testid="zone-production-camera" data-site={siteId} data-camera={camera.id} />
  ),
}));

const state = vi.hoisted(() => ({ preview: null as DecodedPreview | null }));
vi.mock('../cameras/useRealtimePreview', () => ({
  useRealtimePreview: () => ({ preview: state.preview, connected: true, error: null }),
}));

function mockZoneDetection(trackId = 5): VideoTestDetection {
  return {
    active: true,
    alertState: 'CONFIRMED',
    boundingBox: { x1: 0.2, y1: 0.2, x2: 0.6, y2: 0.8 },
    confidence: 0.92,
    eventId: '00000000-0000-4000-8000-000000000002',
    label: 'Intrusion Alert',
    ppeStatus: { HARD_HAT: 'PRESENT', SAFETY_VEST: 'PRESENT' },
    timecode: '02:45',
    trackId,
    regionId: 'zone-exclusion-1',
    cameraExternalId: 'CAM-02',
  };
}

function mockPreview(detection?: VideoTestDetection): DecodedPreview {
  return {
    image: {} as HTMLImageElement,
    frame: {
      sessionId: '00000000-0000-4000-8000-000000000002',
      sequenceNumber: '2',
      cameraExternalId: 'CAM-02',
      capturedAt: '2026-09-30T00:00:00Z',
      width: 640,
      height: 480,
      imageDataUrl: 'data:image/jpeg;base64,/9j/2Q==',
      zonePolygons: [],
      detections: [],
      zoneDetections: detection ? [detection] : [],
    },
  };
}

describe('RestrictedZoneView Navigation & Bounded Review Integration', () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false, gcTime: 0 },
      },
    });
    state.preview = mockPreview(mockZoneDetection(5));
  });

  afterEach(() => {
    cleanup();
    queryClient.clear();
    vi.restoreAllMocks();
    state.preview = null;
  });

  it('renders "View in Safety Alerts" action and navigates to incidents with RESTRICTED_ZONE_INTRUSION context', async () => {
    const user = userEvent.setup();
    const onNavigate = vi.fn();

    render(
      <QueryClientProvider client={queryClient}>
        <RestrictedZoneView onNavigate={onNavigate} />
      </QueryClientProvider>,
    );

    const alertsNavButton = screen.getByRole('button', { name: /View in Safety Alerts/i });
    expect(alertsNavButton).not.toBeNull();

    await user.click(alertsNavButton);
    expect(onNavigate).toHaveBeenCalledTimes(1);
    expect(onNavigate).toHaveBeenCalledWith('incidents', {
      alertType: 'RESTRICTED_ZONE_INTRUSION',
    });
  });

  it('navigates from Zone Incident Review modal to Safety Alerts when user clicks "Review in Safety Alerts"', async () => {
    const user = userEvent.setup();
    const onNavigate = vi.fn();

    render(
      <QueryClientProvider client={queryClient}>
        <RestrictedZoneView onNavigate={onNavigate} />
      </QueryClientProvider>,
    );

    // Mở modal review từ detection bằng nút "Review Incident"
    const reviewIncidentBtn = screen.getByRole('button', { name: /Review Incident/i });
    await user.click(reviewIncidentBtn);

    expect(screen.getByRole('heading', { name: 'Review & Action' })).not.toBeNull();

    const reviewInAlertsBtn = screen.getByRole('button', { name: /Review in Safety Alerts/i });
    await user.click(reviewInAlertsBtn);

    expect(onNavigate).toHaveBeenCalledTimes(1);
    expect(onNavigate).toHaveBeenCalledWith('incidents', {
      alertType: 'RESTRICTED_ZONE_INTRUSION',
    });

    // Modal phải được đóng sau khi điều hướng
    expect(screen.queryByRole('heading', { name: 'Review & Action' })).toBeNull();
  });

  it('hides replay table and shows concise technical-live status when live streaming is active', () => {
    // state.preview is set to mockPreview, so isLive is true
    render(
      <QueryClientProvider client={queryClient}>
        <RestrictedZoneView />
      </QueryClientProvider>,
    );

    // Bảng replay và tiêu đề Zone Replay Observations phải bị ẩn
    expect(screen.queryByText('Zone Replay Observations')).toBeNull();
    expect(screen.queryByRole('table')).toBeNull();

    // Thay vào đó hiển thị thông điệp kỹ thuật live
    expect(screen.getByText('Live Zone Observations Active')).not.toBeNull();
    expect(
      screen.getByText(
        /Technical zone-entry detections are rendered directly on the live camera feed/i,
      ),
    ).not.toBeNull();
  });

  it('shows replay table when live streaming is not active', () => {
    state.preview = null; // isLive is false

    render(
      <QueryClientProvider client={queryClient}>
        <RestrictedZoneView />
      </QueryClientProvider>,
    );

    // Replay table và tiêu đề phải hiển thị khi không có luồng trực tiếp
    expect(screen.getByText('Zone Replay Observations')).not.toBeNull();
    expect(screen.getByRole('table')).not.toBeNull();
    expect(screen.queryByText('Live Zone Observations Active')).toBeNull();
  });
});

describe('RestrictedZoneView Backend Polygon Persistence & Scope Integration', () => {
  let queryClient: QueryClient;
  let updatePolygonSpy: ReturnType<typeof vi.spyOn>;
  let listSitesSpy: ReturnType<typeof vi.spyOn>;
  let listCamerasSpy: ReturnType<typeof vi.spyOn>;
  let listRegionsSpy: ReturnType<typeof vi.spyOn>;

  const mockAdminLogin: LoginResponse = {
    accessToken: 'mock-admin-token',
    tokenType: 'Bearer',
    accessTokenExpiresAt: '2026-10-01T23:59:59Z',
    refreshTokenExpiresAt: '2026-10-02T23:59:59Z',
    user: {
      id: 'admin-user-1',
      username: 'admin',
      displayName: 'Global Administrator',
      roleAssignments: [{ role: 'SITE_MANAGER', siteId: 'site-alpha' }],
      isActive: true,
      mustChangePassword: false,
    },
  };

  const mockSitesPage: Page<SiteResponse> = {
    items: [
      {
        id: 'site-alpha',
        code: 'SITE-A',
        name: 'Alpha Site',
        createdAt: '2026-09-30T00:00:00Z',
      },
    ],
    total: 1,
  };

  const mockCamerasPage: Page<CameraResponse> = {
    items: [
      {
        type: 'ZONE' as const,
        gateId: null,
        id: 'cam-1',
        siteId: 'site-alpha',
        externalId: 'CAM-01',
        code: 'CAM-01',
        name: 'Primary Gate Camera',
        status: 'ACTIVE',
        configurationVersion: 3,
        createdAt: '2026-09-30T00:00:00Z',
      },
      {
        type: 'ZONE' as const,
        gateId: null,
        id: 'cam-2',
        siteId: 'site-alpha',
        externalId: 'CAM-02',
        code: 'CAM-02',
        name: 'Perimeter Camera',
        status: 'ACTIVE',
        configurationVersion: 5,
        createdAt: '2026-09-30T00:00:00Z',
      },
    ],
    total: 2,
  };

  const mockRegionsCam1Page: Page<RegionResponse> = {
    items: [
      {
        id: 'reg-1',
        cameraId: 'cam-1',
        zoneId: 'zone-1',
        polygon: {
          coordinates: [
            [0.1, 0.1],
            [0.8, 0.1],
            [0.8, 0.8],
            [0.1, 0.8],
          ],
        },
        coordinateSpace: 'NORMALIZED_0_1',
        version: 1,
        isActive: true,
        createdAt: '2026-09-30T00:00:00Z',
      },
    ],
    total: 1,
  };

  const mockRegionsCam2Page: Page<RegionResponse> = {
    items: [
      {
        id: 'reg-2',
        cameraId: 'cam-2',
        zoneId: 'zone-2',
        polygon: {
          coordinates: [
            [0.2, 0.2],
            [0.7, 0.2],
            [0.7, 0.7],
            [0.2, 0.7],
          ],
        },
        coordinateSpace: 'NORMALIZED_0_1',
        version: 2,
        isActive: true,
        createdAt: '2026-09-30T00:00:00Z',
      },
    ],
    total: 1,
  };

  beforeEach(() => {
    localStorage.clear();
    state.preview = null;

    queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false, gcTime: 0 },
        mutations: { retry: false, gcTime: 0 },
      },
    });

    vi.spyOn(SmartSiteManagementClient.prototype, 'logout').mockResolvedValue(undefined as never);
    vi.spyOn(SmartSiteManagementClient.prototype, 'login').mockResolvedValue(mockAdminLogin);
    listSitesSpy = vi
      .spyOn(SmartSiteManagementClient.prototype, 'listSites')
      .mockResolvedValue(mockSitesPage);
    listCamerasSpy = vi
      .spyOn(SmartSiteManagementClient.prototype, 'listCameras')
      .mockResolvedValue(mockCamerasPage);
    listRegionsSpy = vi
      .spyOn(SmartSiteManagementClient.prototype, 'listRegions')
      .mockImplementation((_token, _siteId, cameraId) => {
        if (cameraId === 'cam-2') return Promise.resolve(mockRegionsCam2Page);
        return Promise.resolve(mockRegionsCam1Page);
      });
    updatePolygonSpy = vi
      .spyOn(SmartSiteManagementClient.prototype, 'updatePolygon')
      .mockResolvedValue({
        configurationVersion: 4,
        region: {
          id: 'reg-1',
          cameraId: 'cam-1',
          zoneId: 'zone-1',
          polygon: {
            coordinates: [
              [0.1, 0.1],
              [0.8, 0.1],
              [0.8, 0.8],
              [0.1, 0.8],
            ],
          },
          coordinateSpace: 'NORMALIZED_0_1',
          version: 2,
          isActive: true,
          createdAt: '2026-09-30T00:00:00Z',
        },
      });
  });

  afterEach(() => {
    cleanup();
    queryClient.clear();
    localStorage.clear();
    vi.restoreAllMocks();
  });

  async function performAdminLogin(user: ReturnType<typeof userEvent.setup>) {
    await user.type(screen.getByRole('textbox', { name: /Site Manager username/i }), 'admin');
    await user.type(screen.getByLabelText(/Password/i), 'secret-password');
    await user.click(screen.getByRole('button', { name: /Sign in as Site Manager/i }));
    await screen.findByText(/Site Manager Session Active/i);
    await waitFor(() => {
      const comboboxes = screen.getAllByRole('combobox');
      expect(comboboxes.length).toBe(3);
      expect((comboboxes[2] as HTMLSelectElement).value).toBe('reg-1');
    });
  }

  it('shows incorrect credentials for the embedded login without claiming an expired session', async () => {
    vi.mocked(SmartSiteManagementClient.prototype.login).mockRejectedValueOnce(
      new ApiError('http', 'PRIVATE_LOGIN_ERROR', 401),
    );
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={queryClient}>
        <RestrictedZoneView />
      </QueryClientProvider>,
    );
    await user.type(screen.getByRole('textbox', { name: /Site Manager username/i }), 'admin');
    await user.type(screen.getByLabelText(/Password/i), 'SyntheticPassword1!');
    await user.click(screen.getByRole('button', { name: /Sign in as Site Manager/i }));
    await screen.findByText('Your sign-in details are incorrect or this account cannot sign in.');
    expect(screen.queryByText(/session has expired/i)).toBeNull();
    expect(document.body.textContent).not.toContain('PRIVATE_LOGIN_ERROR');
  });

  it('opens an assigned active linked camera immediately once listCameras validates it while listSites is still pending', async () => {
    let resolveSites!: (value: Page<SiteResponse>) => void;
    listSitesSpy.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveSites = resolve;
        }),
    );
    render(
      <QueryClientProvider client={queryClient}>
        <RestrictedZoneView
          authenticatedSession={mockAdminLogin}
          linkedSiteId="site-alpha"
          linkedCameraId="cam-1"
        />
      </QueryClientProvider>,
    );
    const camera = await screen.findByTestId('zone-production-camera');
    expect(camera.getAttribute('data-site')).toBe('site-alpha');
    expect(camera.getAttribute('data-camera')).toBe('cam-1');
    await waitFor(() => expect(listRegionsSpy).toHaveBeenCalledTimes(1));

    resolveSites(mockSitesPage);
    await waitFor(() =>
      expect(screen.getByTestId('zone-production-camera').getAttribute('data-camera')).toBe(
        'cam-1',
      ),
    );
    expect(screen.getByTestId('zone-production-camera')).toBe(camera);
  });

  it('stays fail-closed while listSites is pending if cameras are pending or the linked camera is inactive', async () => {
    listSitesSpy.mockImplementation(() => new Promise(() => {}));
    listCamerasSpy.mockImplementation(() => new Promise(() => {}));
    const pendingView = render(
      <QueryClientProvider client={queryClient}>
        <RestrictedZoneView
          authenticatedSession={mockAdminLogin}
          linkedSiteId="site-alpha"
          linkedCameraId="cam-1"
        />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(listCamerasSpy).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId('zone-production-camera')).toBeNull();
    expect(listRegionsSpy).not.toHaveBeenCalled();
    pendingView.unmount();
    queryClient.clear();

    listCamerasSpy.mockResolvedValue({
      items: [{ ...mockCamerasPage.items[0]!, status: 'INACTIVE' }],
      total: 1,
    });
    render(
      <QueryClientProvider client={queryClient}>
        <RestrictedZoneView
          authenticatedSession={mockAdminLogin}
          linkedSiteId="site-alpha"
          linkedCameraId="cam-1"
        />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(listCamerasSpy).toHaveBeenCalledTimes(2));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByTestId('zone-production-camera')).toBeNull();
    expect(listRegionsSpy).not.toHaveBeenCalled();
  });

  it('unmounts early linked camera immediately when listSites rejects 403 or omits the linked site', async () => {
    let rejectSites!: (reason: unknown) => void;
    listSitesSpy.mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          rejectSites = reject;
        }),
    );
    const deniedView = render(
      <QueryClientProvider client={queryClient}>
        <RestrictedZoneView
          authenticatedSession={mockAdminLogin}
          linkedSiteId="site-alpha"
          linkedCameraId="cam-1"
        />
      </QueryClientProvider>,
    );
    await screen.findByTestId('zone-production-camera');
    rejectSites(new ApiError('http', 'Forbidden', 403));
    await waitFor(() => expect(screen.queryByTestId('zone-production-camera')).toBeNull());
    deniedView.unmount();
    queryClient.clear();

    let resolveSites!: (value: Page<SiteResponse>) => void;
    listSitesSpy.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveSites = resolve;
        }),
    );
    render(
      <QueryClientProvider client={queryClient}>
        <RestrictedZoneView
          authenticatedSession={mockAdminLogin}
          linkedSiteId="site-alpha"
          linkedCameraId="cam-1"
        />
      </QueryClientProvider>,
    );
    await screen.findByTestId('zone-production-camera');
    resolveSites({ items: [], total: 0 });
    await waitFor(() => expect(screen.queryByTestId('zone-production-camera')).toBeNull());
  });

  const makeManagedAuth = (epoch = 1) => {
    const manager = {
      adapter: () => undefined,
      getSnapshot: () => ({
        token: mockAdminLogin.accessToken,
        epoch,
        expired: false,
        logoutUnconfirmed: false,
        passwordChanged: false,
        response: mockAdminLogin,
      }),
    } as unknown as WebSession;
    return {
      manager,
      authValue: {
        manager,
        epoch,
        accessToken: mockAdminLogin.accessToken,
        setAccessToken: () => undefined,
        isSessionExpired: false,
        triggerSessionExpired: () => undefined,
        dismissSessionExpired: () => undefined,
      },
    };
  };

  it('opens an active linked camera and starts listRegions immediately from fresh same-session handoff while both listSites and listCameras are pending', async () => {
    const { manager, authValue } = makeManagedAuth();
    recordMonitorCameraHandoff({
      queryClient,
      apiUrl: 'http://localhost:3000',
      manager,
      epoch: 1,
      accessToken: mockAdminLogin.accessToken,
      user: mockAdminLogin.user,
      siteId: 'site-alpha',
      cameras: mockCamerasPage.items,
    });

    let resolveSites!: (value: Page<SiteResponse>) => void;
    let resolveCameras!: (value: Page<CameraResponse>) => void;
    listSitesSpy.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveSites = resolve;
        }),
    );
    listCamerasSpy.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveCameras = resolve;
        }),
    );

    render(
      <QueryClientProvider client={queryClient}>
        <AuthContext.Provider value={authValue}>
          <RestrictedZoneView
            authenticatedSession={mockAdminLogin}
            linkedSiteId="site-alpha"
            linkedCameraId="cam-1"
          />
        </AuthContext.Provider>
      </QueryClientProvider>,
    );

    const cameraEl = await screen.findByTestId('zone-production-camera');
    expect(cameraEl.getAttribute('data-site')).toBe('site-alpha');
    expect(cameraEl.getAttribute('data-camera')).toBe('cam-1');
    await waitFor(() => expect(listRegionsSpy).toHaveBeenCalledTimes(1));

    resolveCameras(mockCamerasPage);
    resolveSites(mockSitesPage);
    await waitFor(() =>
      expect(screen.getByTestId('zone-production-camera').getAttribute('data-camera')).toBe(
        'cam-1',
      ),
    );
    expect(screen.getByTestId('zone-production-camera')).toBe(cameraEl);
  });

  it('revokes an early handoff camera immediately when listCameras returns 403 or INACTIVE, or when listSites rejects 403 or omits the site', async () => {
    const { manager, authValue } = makeManagedAuth();
    const seed = () =>
      recordMonitorCameraHandoff({
        queryClient,
        apiUrl: 'http://localhost:3000',
        manager,
        epoch: 1,
        accessToken: mockAdminLogin.accessToken,
        user: mockAdminLogin.user,
        siteId: 'site-alpha',
        cameras: mockCamerasPage.items,
      });

    // 1) listCameras rejects 403
    seed();
    let rejectCameras!: (reason: unknown) => void;
    listSitesSpy.mockImplementation(() => new Promise(() => {}));
    listCamerasSpy.mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          rejectCameras = reject;
        }),
    );
    const v1 = render(
      <QueryClientProvider client={queryClient}>
        <AuthContext.Provider value={authValue}>
          <RestrictedZoneView
            authenticatedSession={mockAdminLogin}
            linkedSiteId="site-alpha"
            linkedCameraId="cam-1"
          />
        </AuthContext.Provider>
      </QueryClientProvider>,
    );
    await screen.findByTestId('zone-production-camera');
    rejectCameras(new ApiError('http', 'Forbidden', 403));
    await waitFor(() => expect(screen.queryByTestId('zone-production-camera')).toBeNull());
    expect(
      readMonitorCameraHandoff({
        queryClient,
        apiUrl: 'http://localhost:3000',
        manager,
        epoch: 1,
        accessToken: mockAdminLogin.accessToken,
        user: mockAdminLogin.user,
        siteId: 'site-alpha',
        cameraId: 'cam-1',
      }),
    ).toBeUndefined();
    v1.unmount();
    queryClient.clear();

    // 2) listCameras returns INACTIVE
    seed();
    let resolveCameras!: (value: Page<CameraResponse>) => void;
    listCamerasSpy.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveCameras = resolve;
        }),
    );
    const v2 = render(
      <QueryClientProvider client={queryClient}>
        <AuthContext.Provider value={authValue}>
          <RestrictedZoneView
            authenticatedSession={mockAdminLogin}
            linkedSiteId="site-alpha"
            linkedCameraId="cam-1"
          />
        </AuthContext.Provider>
      </QueryClientProvider>,
    );
    await screen.findByTestId('zone-production-camera');
    resolveCameras({
      items: [{ ...mockCamerasPage.items[0]!, status: 'INACTIVE' }],
      total: 1,
    });
    await waitFor(() => expect(screen.queryByTestId('zone-production-camera')).toBeNull());
    v2.unmount();
    queryClient.clear();

    // 3) listSites rejects 403
    seed();
    let rejectSites!: (reason: unknown) => void;
    listSitesSpy.mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          rejectSites = reject;
        }),
    );
    listCamerasSpy.mockImplementation(() => new Promise(() => {}));
    const v3 = render(
      <QueryClientProvider client={queryClient}>
        <AuthContext.Provider value={authValue}>
          <RestrictedZoneView
            authenticatedSession={mockAdminLogin}
            linkedSiteId="site-alpha"
            linkedCameraId="cam-1"
          />
        </AuthContext.Provider>
      </QueryClientProvider>,
    );
    await screen.findByTestId('zone-production-camera');
    rejectSites(new ApiError('http', 'Forbidden', 403));
    await waitFor(() => expect(screen.queryByTestId('zone-production-camera')).toBeNull());
    expect(
      readMonitorCameraHandoff({
        queryClient,
        apiUrl: 'http://localhost:3000',
        manager,
        epoch: 1,
        accessToken: mockAdminLogin.accessToken,
        user: mockAdminLogin.user,
        siteId: 'site-alpha',
        cameraId: 'cam-1',
      }),
    ).toBeUndefined();
    v3.unmount();
    queryClient.clear();

    // 4) listSites omits site
    seed();
    let resolveSites!: (value: Page<SiteResponse>) => void;
    listSitesSpy.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveSites = resolve;
        }),
    );
    render(
      <QueryClientProvider client={queryClient}>
        <AuthContext.Provider value={authValue}>
          <RestrictedZoneView
            authenticatedSession={mockAdminLogin}
            linkedSiteId="site-alpha"
            linkedCameraId="cam-1"
          />
        </AuthContext.Provider>
      </QueryClientProvider>,
    );
    await screen.findByTestId('zone-production-camera');
    resolveSites({ items: [], total: 0 });
    await waitFor(() => expect(screen.queryByTestId('zone-production-camera')).toBeNull());
  });

  it('ignores handoff from a different epoch or expired TTL while listCameras is pending', async () => {
    const { manager } = makeManagedAuth(1);
    const { authValue: nextEpochAuth } = makeManagedAuth(2);
    listSitesSpy.mockImplementation(() => new Promise(() => {}));
    listCamerasSpy.mockImplementation(() => new Promise(() => {}));

    recordMonitorCameraHandoff({
      queryClient,
      apiUrl: 'http://localhost:3000',
      manager,
      epoch: 1,
      accessToken: mockAdminLogin.accessToken,
      user: mockAdminLogin.user,
      siteId: 'site-alpha',
      cameras: mockCamerasPage.items,
    });
    const v1 = render(
      <QueryClientProvider client={queryClient}>
        <AuthContext.Provider value={nextEpochAuth}>
          <RestrictedZoneView
            authenticatedSession={mockAdminLogin}
            linkedSiteId="site-alpha"
            linkedCameraId="cam-1"
          />
        </AuthContext.Provider>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(listCamerasSpy).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId('zone-production-camera')).toBeNull();
    expect(listRegionsSpy).not.toHaveBeenCalled();
    v1.unmount();
    queryClient.clear();

    const { manager: expiredMgr, authValue: expiredAuth } = makeManagedAuth(1);
    recordMonitorCameraHandoff({
      queryClient,
      apiUrl: 'http://localhost:3000',
      manager: expiredMgr,
      epoch: 1,
      accessToken: mockAdminLogin.accessToken,
      user: mockAdminLogin.user,
      siteId: 'site-alpha',
      cameras: mockCamerasPage.items,
      now: Date.now() - MONITOR_CAMERA_HANDOFF_TTL_MS - 1_000,
    });
    render(
      <QueryClientProvider client={queryClient}>
        <AuthContext.Provider value={expiredAuth}>
          <RestrictedZoneView
            authenticatedSession={mockAdminLogin}
            linkedSiteId="site-alpha"
            linkedCameraId="cam-1"
          />
        </AuthContext.Provider>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(listCamerasSpy).toHaveBeenCalledTimes(2));
    expect(screen.queryByTestId('zone-production-camera')).toBeNull();
    expect(listRegionsSpy).not.toHaveBeenCalled();
  });
  it('opens the real camera workspace without deep-link parameters for an application session', async () => {
    render(
      <QueryClientProvider client={queryClient}>
        <RestrictedZoneView authenticatedSession={mockAdminLogin} />
      </QueryClientProvider>,
    );
    const camera = await screen.findByTestId('zone-production-camera');
    expect(camera.getAttribute('data-site')).toBe('site-alpha');
    expect(camera.getAttribute('data-camera')).toBe('cam-1');
    expect(document.querySelector('video[src*="hazard_restricted_zone_test"]')).toBeNull();
  });

  it('uses the application session and does not log out when leaving zone configuration', async () => {
    const view = render(
      <QueryClientProvider client={queryClient}>
        <RestrictedZoneView authenticatedSession={mockAdminLogin} />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(listRegionsSpy).toHaveBeenCalled());
    expect(SmartSiteManagementClient.prototype.login).not.toHaveBeenCalled();
    view.unmount();
    expect(SmartSiteManagementClient.prototype.logout).not.toHaveBeenCalled();
  });

  it('Manager login loads real-shaped Site/Camera/Region responses and displays server synced state', async () => {
    const user = userEvent.setup();

    render(
      <QueryClientProvider client={queryClient}>
        <RestrictedZoneView />
      </QueryClientProvider>,
    );

    await performAdminLogin(user);

    expect(listSitesSpy).toHaveBeenCalledWith(
      'mock-admin-token',
      { offset: 0, limit: 100 },
      expect.objectContaining({ signal: expect.anything() }),
    );
    expect(listCamerasSpy).toHaveBeenCalledWith('mock-admin-token', 'site-alpha', { limit: 100 });
    expect(listRegionsSpy).toHaveBeenCalledWith(
      'mock-admin-token',
      'site-alpha',
      'cam-1',
      { limit: 100 },
      { signal: expect.any(AbortSignal) },
    );

    const comboboxes = screen.getAllByRole('combobox');
    expect(comboboxes).toHaveLength(3);
    expect((comboboxes[0] as HTMLSelectElement).value).toBe('site-alpha');
    expect((comboboxes[1] as HTMLSelectElement).value).toBe('cam-1');
    expect((comboboxes[2] as HTMLSelectElement).value).toBe('reg-1');

    expect(screen.getByText(/Saved config v3/i)).not.toBeNull();
  });

  it('SAVE TO BACKEND sends selected IDs and expectedConfigurationVersion with exact normalized coordinates', async () => {
    const user = userEvent.setup();

    render(
      <QueryClientProvider client={queryClient}>
        <RestrictedZoneView />
      </QueryClientProvider>,
    );

    await performAdminLogin(user);

    await user.click(screen.getByRole('button', { name: /EDIT ZONE/i }));
    const saveBtn = await screen.findByRole('button', { name: /SAVE TO BACKEND/i });
    await user.click(saveBtn);

    expect(updatePolygonSpy).toHaveBeenCalledTimes(1);
    expect(updatePolygonSpy).toHaveBeenCalledWith(
      'mock-admin-token',
      'site-alpha',
      'cam-1',
      'reg-1',
      {
        expectedConfigurationVersion: 3,
        polygon: {
          coordinates: [
            [0.1, 0.1],
            [0.8, 0.1],
            [0.8, 0.8],
            [0.1, 0.8],
          ],
        },
      },
    );
  });

  it('success uses returned configuration version and clears only the matching draft', async () => {
    const user = userEvent.setup();

    // Pre-seed two distinct local drafts
    saveLocalDraft('site-alpha', 'cam-1', 'reg-1', 3, [
      [0.1, 0.1],
      [0.8, 0.1],
      [0.8, 0.8],
    ]);
    saveLocalDraft('site-alpha', 'cam-2', 'reg-2', 5, [
      [0.2, 0.2],
      [0.7, 0.2],
      [0.7, 0.7],
    ]);

    render(
      <QueryClientProvider client={queryClient}>
        <RestrictedZoneView />
      </QueryClientProvider>,
    );

    await performAdminLogin(user);

    await user.click(screen.getByRole('button', { name: /EDIT ZONE/i }));
    await user.click(screen.getByRole('button', { name: /SAVE TO BACKEND/i }));

    await screen.findByText(/Saved polygon to CAM-01 \(version 4\)\./i);

    // Verify raw storage key is null directly before any load cleanup can occur
    expect(localStorage.getItem(getDraftStorageKey('site-alpha', 'cam-1', 'reg-1'))).toBeNull();
    // And loadLocalDraft with the original version 3 confirms absence
    expect(loadLocalDraft('site-alpha', 'cam-1', 'reg-1', 3).status).toBe('none');

    // cam-2 draft on different camera must remain intact in raw storage and valid
    expect(localStorage.getItem(getDraftStorageKey('site-alpha', 'cam-2', 'reg-2'))).not.toBeNull();
    expect(loadLocalDraft('site-alpha', 'cam-2', 'reg-2', 5).status).toBe('valid');
  });

  it('409 reloads server config and displays conflict banner without auto-overwriting', async () => {
    const user = userEvent.setup();

    const updatedCamerasPage: Page<CameraResponse> = {
      items: [
        {
          type: 'ZONE' as const,
          gateId: null,
          id: 'cam-1',
          siteId: 'site-alpha',
          externalId: 'CAM-01',
          code: 'CAM-01',
          name: 'Primary Gate Camera',
          status: 'ACTIVE',
          configurationVersion: 4,
          createdAt: '2026-09-30T00:00:00Z',
        },
        mockCamerasPage.items[1]!,
      ],
      total: 2,
    };

    const updatedRegionsCam1Page: Page<RegionResponse> = {
      items: [
        {
          id: 'reg-1',
          cameraId: 'cam-1',
          zoneId: 'zone-1',
          polygon: {
            coordinates: [
              [0.2, 0.2],
              [0.9, 0.2],
              [0.9, 0.9],
              [0.2, 0.9],
            ],
          },
          coordinateSpace: 'NORMALIZED_0_1',
          version: 2,
          isActive: true,
          createdAt: '2026-09-30T00:00:00Z',
        },
      ],
      total: 1,
    };

    updatePolygonSpy.mockRejectedValueOnce(new ApiError('http', 'Configuration conflict', 409));

    render(
      <QueryClientProvider client={queryClient}>
        <RestrictedZoneView />
      </QueryClientProvider>,
    );

    await performAdminLogin(user);

    // Initial query call counts
    const initialCameraQueryCalls = listCamerasSpy.mock.calls.length;
    const initialRegionQueryCalls = listRegionsSpy.mock.calls.length;

    // Subsequent refetch returns updated camera configuration and geometry from server
    listCamerasSpy.mockResolvedValue(updatedCamerasPage);
    listRegionsSpy.mockImplementation((_token: string, _siteId: string, cameraId: string) => {
      if (cameraId === 'cam-2') return Promise.resolve(mockRegionsCam2Page);
      return Promise.resolve(updatedRegionsCam1Page);
    });

    await user.click(screen.getByRole('button', { name: /EDIT ZONE/i }));
    await user.click(screen.getByRole('button', { name: /SAVE TO BACKEND/i }));

    const conflictAlert = await screen.findByRole('alert');
    expect(conflictAlert.textContent).toContain('Configuration Version Conflict (HTTP 409)');
    expect(conflictAlert.textContent).toContain(
      'Camera CAM-01 was modified by another operator or process',
    );
    expect(screen.getByRole('button', { name: /Load Server Version/i })).not.toBeNull();

    // 409 invalidates queries: assert listCameras and listRegions were refetched
    await waitFor(() => {
      expect(listCamerasSpy.mock.calls.length).toBeGreaterThan(initialCameraQueryCalls);
      expect(listRegionsSpy.mock.calls.length).toBeGreaterThan(initialRegionQueryCalls);
    });

    // Crucial: updatePolygon was NOT automatically retried / overwritten
    expect(updatePolygonSpy).toHaveBeenCalledTimes(1);

    // Prepare mock for next explicit save
    updatePolygonSpy.mockResolvedValueOnce({
      configurationVersion: 5,
      region: {
        ...updatedRegionsCam1Page.items[0]!,
        version: 3,
      },
    });

    // Click "Load Server Version"
    await user.click(screen.getByRole('button', { name: /Load Server Version/i }));

    // Banner should disappear and public UI should reflect saved config version 4
    expect(screen.queryByRole('alert')).toBeNull();
    await screen.findByText(/Saved config v4/i);
    expect(screen.getByText(/Restored authoritative server polygon\./i)).not.toBeNull();

    // Next explicit save sends expectedConfigurationVersion: 4 and new server coordinates
    await user.click(screen.getByRole('button', { name: /EDIT ZONE/i }));
    await user.click(screen.getByRole('button', { name: /SAVE TO BACKEND/i }));

    expect(updatePolygonSpy).toHaveBeenCalledTimes(2);
    expect(updatePolygonSpy).toHaveBeenLastCalledWith(
      'mock-admin-token',
      'site-alpha',
      'cam-1',
      'reg-1',
      {
        expectedConfigurationVersion: 4,
        polygon: {
          coordinates: [
            [0.2, 0.2],
            [0.9, 0.2],
            [0.9, 0.9],
            [0.2, 0.9],
          ],
        },
      },
    );
  });

  it('switching scope during mutation does not apply stale result to new camera', async () => {
    const user = userEvent.setup();

    let resolveMutation!: (value: unknown) => void;
    updatePolygonSpy.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveMutation = resolve;
      }),
    );

    render(
      <QueryClientProvider client={queryClient}>
        <RestrictedZoneView />
      </QueryClientProvider>,
    );

    await performAdminLogin(user);

    await user.click(screen.getByRole('button', { name: /EDIT ZONE/i }));
    await user.click(screen.getByRole('button', { name: /SAVE TO BACKEND/i }));

    // User switches to cam-2 before mutation resolves
    const comboboxes = screen.getAllByRole('combobox');
    expect(comboboxes[1]).toBeDefined();
    await user.selectOptions(comboboxes[1]!, 'cam-2');

    // Await selected reg-2 public state and server synced v5 on cam-2
    await waitFor(() => {
      const selects = screen.getAllByRole('combobox');
      expect((selects[1] as HTMLSelectElement).value).toBe('cam-2');
      expect((selects[2] as HTMLSelectElement).value).toBe('reg-2');
    });
    await screen.findByText(/Saved config v5/i);

    // Resolve deferred mutation inside awaited act() so stale response is fully consumed
    await act(async () => {
      resolveMutation({
        configurationVersion: 4,
        region: {
          id: 'reg-1',
          cameraId: 'cam-1',
          zoneId: 'zone-1',
          polygon: {
            coordinates: [
              [0.1, 0.1],
              [0.8, 0.1],
              [0.8, 0.8],
            ],
          },
          coordinateSpace: 'NORMALIZED_0_1',
          version: 2,
          isActive: true,
          createdAt: '2026-09-30T00:00:00Z',
        },
      });
    });

    // Assert camera 2 version/region 2 state remains completely unchanged and no CAM-01 success banner appears
    expect(screen.queryByText(/Saved polygon to CAM-01/i)).toBeNull();
    const finalComboboxes = screen.getAllByRole('combobox');
    expect((finalComboboxes[1] as HTMLSelectElement).value).toBe('cam-2');
    expect((finalComboboxes[2] as HTMLSelectElement).value).toBe('reg-2');
    expect(screen.getByText(/Saved config v5/i)).not.toBeNull();
  });

  it('preserves camera mismatch guard when live preview does not match selected camera', async () => {
    state.preview = mockPreview(mockZoneDetection(5)); // cameraExternalId: 'CAM-02'
    const user = userEvent.setup();

    render(
      <QueryClientProvider client={queryClient}>
        <RestrictedZoneView />
      </QueryClientProvider>,
    );

    await performAdminLogin(user);

    // Selected camera is CAM-01, preview is CAM-02 -> EDIT ZONE button should be disabled
    const editBtn = screen.getByRole('button', { name: /EDIT ZONE/i });
    expect(editBtn.getAttribute('disabled')).not.toBeNull();
    expect(editBtn.getAttribute('title')).toContain(
      'Select the matching Backend camera before editing this preview',
    );
  });

  it('unauthenticated state hides SAVE TO BACKEND and only allows local draft storage', async () => {
    state.preview = null;
    const user = userEvent.setup();

    render(
      <QueryClientProvider client={queryClient}>
        <RestrictedZoneView />
      </QueryClientProvider>,
    );

    await user.click(screen.getByRole('button', { name: /EDIT ZONE/i }));
    expect(screen.queryByRole('button', { name: /SAVE TO BACKEND/i })).toBeNull();

    const saveLocalDraftBtn = screen.getByRole('button', { name: /SAVE LOCAL DRAFT/i });
    expect(saveLocalDraftBtn).not.toBeNull();
    await user.click(saveLocalDraftBtn);

    expect(screen.getByText(/Saved to browser local storage/i)).not.toBeNull();
  });
});
