// @vitest-environment jsdom
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SmartSiteManagementClient, type LoginResponse } from '@smartsite/api-client';
import type { CameraResponse } from '@smartsite/contracts/management';
import i18n, { LANGUAGE_STORAGE_KEY } from '../../i18n';
import type { ScopedDecodedPreview } from '../cameras/scopedRealtimePreview';
import type { ScopedPreviewStatus } from '../cameras/useScopedCameraPreview';
import { FocusedCameraMedia } from './FocusedCameraMedia';
import { MonitorEvidenceDrawer } from './MonitorEvidenceDrawer';
import { PpeMonitorWorkspace } from './PpeMonitorWorkspace';

const SITE_ID = '11111111-1111-4111-8111-111111111111';
const CAM_01: CameraResponse = {
  type: 'ZONE' as const,
  gateId: null,
  id: '22222222-2222-4222-8222-222222222221',
  siteId: SITE_ID,
  code: 'CAM-01',
  name: 'North Gate Camera',
  externalId: 'rtsp://operator:topsecret@10.0.0.15:554/live-01',
  status: 'ACTIVE',
  configurationVersion: 4,
  createdAt: '2026-11-01T00:00:00.000Z',
};
const CAM_02: CameraResponse = {
  type: 'ZONE' as const,
  gateId: null,
  id: '22222222-2222-4222-8222-222222222222',
  siteId: SITE_ID,
  code: 'CAM-02',
  name: 'East Crane Camera',
  externalId: 'rtsp-cam-02',
  status: 'ACTIVE',
  configurationVersion: 2,
  createdAt: '2026-11-01T00:00:00.000Z',
};

const mockState = vi.hoisted(() => ({
  byCamera: new Map<
    string,
    {
      preview: ScopedDecodedPreview | null;
      status: ScopedPreviewStatus;
      sourceKind: 'LIVE' | 'REPLAY' | null;
      errorStatus: number | null;
      isLoading: boolean;
    }
  >(),
  rawImage: null as HTMLImageElement | null,
  rawStatus: 'CONNECTING' as 'LIVE' | 'CONNECTING' | 'UNAVAILABLE' | 'STALLED' | 'HALTED',
  rawErrorStatus: null as number | null,
  sites: vi.fn(),
  cameras: vi.fn(),
}));

const mockClient = {
  listSites: mockState.sites,
  listPreviewCameras: mockState.cameras,
  getCameraObservationZones: vi.fn(),
} as unknown as SmartSiteManagementClient;

vi.mock('../../features/auth/auth-session', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../features/auth/auth-session')>()),
  useManagementClient: () => mockClient,
}));

vi.mock('../cameras/useScopedCameraPreview', () => ({
  useScopedCameraPreview: (opts: { cameraId: string }) => {
    const entry = mockState.byCamera.get(opts.cameraId) ?? {
      preview: null,
      status: 'UNAVAILABLE' as const,
      sourceKind: null,
      errorStatus: 503,
      isLoading: false,
    };
    return {
      preview: entry.preview,
      status: entry.status,
      sourceKind: entry.sourceKind,
      capturedAt: entry.preview ? '2026-11-18T04:15:00.000Z' : null,
      error: entry.preview ? null : 'Offline',
      errorStatus: entry.errorStatus,
      isLoading: entry.isLoading,
      isPolling: false,
      cameraExternalId: opts.cameraId,
      siteId: SITE_ID,
      cameraId: opts.cameraId,
      retry: vi.fn(),
    };
  },
}));

vi.mock('../cameras/useScopedCameraMedia', () => ({
  useScopedCameraMedia: () => ({
    image: mockState.rawImage,
    frame: mockState.rawImage ? { capturedAt: '2026-11-18T04:15:00.000Z' } : null,
    status: mockState.rawStatus,
    errorStatus: mockState.rawErrorStatus,
    retry: vi.fn(),
  }),
}));

vi.mock('../cameras/useScopedRecordedVideo', () => ({
  useScopedRecordedVideo: () => ({
    videoUrl: null,
    isLoading: false,
    errorStatus: null,
    retry: vi.fn(),
  }),
}));

vi.mock('../cameras/ScopedRealtimePreviewCanvas', () => ({
  ScopedRealtimePreviewCanvas: () => <div data-testid="mock-ai-canvas" />,
}));

vi.mock('../cameras/RawCameraMediaCanvas', () => ({
  RawCameraMediaCanvas: () => <div data-testid="mock-raw-canvas" />,
}));

function makeDecodedPreview(): ScopedDecodedPreview {
  return {
    image: new Image(),
    frame: {
      cameraExternalId: 'rtsp-cam-01',
      sessionId: '33333333-3333-4333-8333-333333333333',
      sequenceNumber: '42',
      capturedAt: '2026-11-18T04:15:00.000Z',
      width: 1280,
      height: 720,
      imageDataUrl: 'data:image/jpeg;base64,/9j/2Q==',
      zonePolygons: [],
      detections: [
        {
          trackId: 7,
          boundingBox: { x1: 0.1, y1: 0.1, x2: 0.3, y2: 0.6 },
          confidence: 0.91,
          ppeStatus: { HARD_HAT: 'MISSING', SAFETY_VEST: 'PRESENT' },
          confirmedMissingItems: ['HARD_HAT'],
          alertState: 'ALERT',
          active: true,
          label: 'Missing Hard Hat',
          timecode: '00:05',
          eventId: '00000000-0000-4000-8000-000000000007',
          cameraExternalId: 'rtsp-cam-01',
        },
      ],
      zoneDetections: [],
    },
  } as unknown as ScopedDecodedPreview;
}

const officerSession: Pick<LoginResponse, 'accessToken' | 'user'> = {
  accessToken: 'tok-officer',
  user: {
    id: '00000000-0000-4000-8000-000000000088',
    username: 'safety.officer',
    displayName: 'Safety Officer',
    isActive: true,
    mustChangePassword: false,
    roleAssignments: [{ role: 'SAFETY_OFFICER', siteId: SITE_ID }],
  },
};

describe('Monitor optional Evidence Drawer, Focus Escape/double-click, and raw-vs-AI truthfulness', () => {
  let queryClient: QueryClient;

  beforeEach(async () => {
    window.localStorage.setItem(LANGUAGE_STORAGE_KEY, 'en');
    await i18n.changeLanguage('en');
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    mockState.byCamera.clear();
    mockState.byCamera.set(CAM_01.id, {
      preview: makeDecodedPreview(),
      status: 'LIVE',
      sourceKind: 'LIVE',
      errorStatus: null,
      isLoading: false,
    });
    mockState.byCamera.set(CAM_02.id, {
      preview: null,
      status: 'UNAVAILABLE',
      sourceKind: null,
      errorStatus: 503,
      isLoading: false,
    });
    mockState.rawImage = null;
    mockState.rawStatus = 'CONNECTING';
    mockState.rawErrorStatus = null;
    mockState.sites.mockReset().mockResolvedValue({
      items: [{ id: SITE_ID, code: 'SITE-01', name: 'Alpha Yard' }],
      total: 1,
    });
    mockState.cameras.mockReset().mockResolvedValue({
      items: [CAM_01, CAM_02],
      total: 2,
    });
    vi.mocked(mockClient.getCameraObservationZones).mockResolvedValue({
      siteId: SITE_ID,
      cameraId: CAM_01.id,
      configurationVersion: 4,
      items: [],
      total: 0,
      unresolvedRegionCount: 0,
    });
  });

  afterEach(() => {
    cleanup();
    queryClient.clear();
    vi.restoreAllMocks();
  });

  it('opens optional Evidence Drawer on demand without duplicating canvas, redacts RTSP credentials in details, purges 403 snapshots, and restores focus on Escape', async () => {
    const { rerender, container } = render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/ppe']}>
          <PpeMonitorWorkspace
            apiUrl="http://127.0.0.1:3000"
            session={officerSession}
            enableFrameInboxLink
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const evidenceBtn1 = await screen.findByTestId(`tile-evidence-btn-${CAM_01.id}`);
    expect(screen.queryByTestId('monitor-evidence-drawer')).toBeNull();
    expect(screen.getAllByTestId('mock-ai-canvas')).toHaveLength(1);

    evidenceBtn1.focus();
    fireEvent.click(evidenceBtn1);

    const drawer = await screen.findByTestId('monitor-evidence-drawer');
    expect(drawer.getAttribute('role')).toBe('dialog');
    // Viewport canvas is NOT duplicated inside the evidence drawer
    expect(screen.getAllByTestId('mock-ai-canvas')).toHaveLength(1);
    expect(drawer.textContent).toContain('CAM-01');
    expect(drawer.textContent).toContain('North Gate Camera');
    const person1 = within(drawer).getByTestId('monitor-drawer-person-1');
    expect(person1.textContent).toBe('Person #1 · Identity not included in this snapshot');
    expect(drawer.textContent).not.toMatch(/Identity:\s*Unknown/i);
    expect(drawer.textContent).toContain('Technical track #7 (not a Worker ID or team)');

    await i18n.changeLanguage('vi');
    await waitFor(() => {
      expect(within(drawer).getByTestId('monitor-drawer-person-1').textContent).toBe(
        'Người #1 · Ảnh phân tích này không kèm danh tính',
      );
    });
    expect(drawer.textContent).not.toMatch(/Danh tính:\s*Chưa xác định/i);
    expect(drawer.textContent).toContain(
      'Quan sát kỹ thuật #7 (không phải mã công nhân hay tổ đội)',
    );
    await i18n.changeLanguage('en');
    await waitFor(() => {
      expect(within(drawer).getByTestId('monitor-drawer-person-1').textContent).toBe(
        'Person #1 · Identity not included in this snapshot',
      );
    });

    // Scoped Frame Inbox & Safety Records links carry both siteId and cameraId
    const inboxLink = within(drawer).getByTestId('monitor-drawer-frame-inbox-link');
    expect(inboxLink.getAttribute('href')).toBe(
      `/incidents?tab=ppe-frames&siteId=${encodeURIComponent(SITE_ID)}&cameraId=${encodeURIComponent(CAM_01.id)}`,
    );
    const episodesLink = within(drawer).getByTestId('monitor-drawer-episodes-link');
    expect(episodesLink.getAttribute('href')).toBe(
      `/incidents?tab=episodes&siteId=${encodeURIComponent(SITE_ID)}&cameraId=${encodeURIComponent(CAM_01.id)}`,
    );

    // Collapsible technical details contain camera UUID & config version, NEVER RTSP credentials
    const techDetails = within(drawer).getByTestId(
      'monitor-drawer-technical-details',
    ) as HTMLDetailsElement;
    expect(techDetails.open).toBe(false);
    fireEvent.click(techDetails.querySelector('summary')!);
    expect(techDetails.open).toBe(true);
    expect(techDetails.textContent).toContain(CAM_01.id);
    expect(container.innerHTML).not.toContain('topsecret');
    expect(container.innerHTML).not.toContain('rtsp://');

    // Escape closes the drawer and restores focus to the tile's Evidence button
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('monitor-evidence-drawer')).toBeNull());
    expect(document.activeElement).toBe(evidenceBtn1);

    // When camera becomes restricted (403), opening drawer purges/hides previous detections
    mockState.byCamera.set(CAM_01.id, {
      preview: null,
      status: 'UNAVAILABLE',
      sourceKind: null,
      errorStatus: 403,
      isLoading: false,
    });
    rerender(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/ppe']}>
          <PpeMonitorWorkspace
            apiUrl="http://127.0.0.1:3000"
            session={officerSession}
            enableFrameInboxLink
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByTestId(`tile-evidence-btn-${CAM_01.id}`));
    const restrictedDrawer = await screen.findByTestId('monitor-evidence-drawer');
    expect(restrictedDrawer.textContent).toContain('Camera access restricted');
    expect(restrictedDrawer.textContent).not.toContain('Missing Hard Hat');
  });

  it('enlarges on double-click of tile viewport and exits Focus (1) back to Grid (4) on Escape', async () => {
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/ppe']}>
          <PpeMonitorWorkspace apiUrl="http://127.0.0.1:3000" session={officerSession} />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const viewport2 = await screen.findByTestId(`wall-video-viewport-${CAM_02.id}`);
    fireEvent.doubleClick(viewport2);

    expect(await screen.findByTestId('focused-exit-to-grid')).toBeTruthy();
    expect(screen.getByTestId('focused-camera-metadata').textContent).toContain(
      'East Crane Camera',
    );
    expect(screen.getByTestId('focused-evidence-btn')).toBeTruthy();

    fireEvent.keyDown(window, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByTestId('focused-exit-to-grid')).toBeNull());
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByTestId(`enlarge-camera-btn-${CAM_02.id}`)),
    );
  });

  it('never labels raw live camera transport as AI frame connecting or AI detections, even while connecting or offline, and omits Recorded mode', () => {
    const { container } = render(
      <FocusedCameraMedia
        apiUrl="http://127.0.0.1:3000"
        client={mockClient}
        token="tok"
        sessionScope="scope-1"
        siteId={SITE_ID}
        siteCode="SITE-01"
        siteName="Alpha Yard"
        camera={CAM_01}
        aiPaused={false}
      />,
    );

    // Default Live mode while raw media is still CONNECTING never claims active AI frames/detections
    expect(screen.getByTestId('focused-people-state').textContent).toBe(
      'Connecting · Person count pending',
    );
    expect(screen.getByTestId('focused-people-state').textContent).not.toMatch(/AI frame/i);
    expect(screen.getByTestId('focused-raw-source-notice').textContent).toContain('no AI overlays');
    expect(
      screen.queryByRole('button', { name: /Recorded source video|Video đã ghi/i }),
    ).toBeNull();
    expect(container.innerHTML).not.toContain('topsecret');
    expect(container.innerHTML).not.toContain('rtsp://');
  });

  it('transitions Focus Live header tone and Evidence drawer status from raw live to connectivity dropout, reconnecting, 403 restriction, and recovery (EN/VI)', async () => {
    mockState.cameras.mockResolvedValue({ items: [CAM_01], total: 1 });
    mockState.rawImage = new Image();
    mockState.rawStatus = 'LIVE';
    mockState.rawErrorStatus = null;

    const renderWorkspace = () => (
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/ppe']}>
          <PpeMonitorWorkspace apiUrl="http://127.0.0.1:3000" session={officerSession} />
        </MemoryRouter>
      </QueryClientProvider>
    );

    const view = render(renderWorkspace());

    const focusBadge = await screen.findByTestId('focused-source-state');
    await waitFor(() => {
      expect(focusBadge.textContent).toBe('Live video · awaiting AI');
    });
    expect(focusBadge.className).toContain('text-amber-200');
    expect(focusBadge.querySelector('span')?.className).toContain('bg-amber-400');

    fireEvent.click(await screen.findByTestId('focused-evidence-btn'));
    const drawer = await screen.findByTestId('monitor-evidence-drawer');
    const drawerBadge = within(drawer).getByTestId('monitor-drawer-source-state');
    expect(drawerBadge.textContent).toBe('Raw source only (AI overlay off)');
    expect(drawerBadge.className).toContain('text-amber-800');

    // Connectivity dropout (UNAVAILABLE then STALLED): must reflect Camera source unavailable immediately
    mockState.rawImage = null;
    mockState.rawStatus = 'UNAVAILABLE';
    mockState.rawErrorStatus = null;
    view.rerender(renderWorkspace());

    await waitFor(() => {
      expect(screen.getByTestId('focused-source-state').textContent).toBe(
        'Camera source unavailable',
      );
      expect(screen.getByTestId('monitor-drawer-source-state').textContent).toBe(
        'Camera source unavailable',
      );
    });
    expect(screen.getByTestId('focused-source-state').className).toContain('text-rose-200');
    expect(screen.getByTestId('focused-source-state').querySelector('span')?.className).toContain(
      'bg-rose-400',
    );
    expect(screen.getByTestId('monitor-drawer-source-state').className).toContain('text-rose-700');

    mockState.rawStatus = 'STALLED';
    view.rerender(renderWorkspace());
    await waitFor(() => {
      expect(screen.getByTestId('focused-source-state').textContent).toBe(
        'Camera source unavailable',
      );
      expect(screen.getByTestId('monitor-drawer-source-state').textContent).toBe(
        'Camera source unavailable',
      );
    });
    expect(screen.getByTestId('focused-source-state').className).toContain('text-rose-200');
    expect(screen.getByTestId('monitor-drawer-source-state').className).toContain('text-rose-700');

    await i18n.changeLanguage('vi');
    await waitFor(() => {
      expect(screen.getByTestId('focused-source-state').textContent).toBe(
        'Nguồn camera không khả dụng',
      );
      expect(screen.getByTestId('monitor-drawer-source-state').textContent).toBe(
        'Nguồn camera không khả dụng',
      );
    });
    await i18n.changeLanguage('en');

    // Reconnecting: must reflect CONNECTING with slate styling
    mockState.rawImage = null;
    mockState.rawStatus = 'CONNECTING';
    mockState.rawErrorStatus = null;
    view.rerender(renderWorkspace());
    await waitFor(() => {
      expect(screen.getByTestId('focused-source-state').textContent).toBe('CONNECTING');
      expect(screen.getByTestId('monitor-drawer-source-state').textContent).toBe('CONNECTING');
    });
    expect(screen.getByTestId('focused-source-state').className).toContain('text-slate-200');
    expect(screen.getByTestId('focused-source-state').querySelector('span')?.className).toContain(
      'bg-slate-400',
    );
    expect(screen.getByTestId('monitor-drawer-source-state').className).toContain('text-slate-700');

    // Access revoked (403 HALTED): must fail closed with Camera access restricted in rose
    mockState.rawImage = null;
    mockState.rawStatus = 'HALTED';
    mockState.rawErrorStatus = 403;
    view.rerender(renderWorkspace());
    await waitFor(() => {
      expect(screen.getByTestId('focused-source-state').textContent).toBe(
        'Camera access restricted',
      );
      expect(screen.getByTestId('monitor-drawer-source-state').textContent).toBe(
        'Camera access restricted',
      );
    });
    expect(screen.getByTestId('focused-source-state').className).toContain('text-rose-200');
    expect(screen.getByTestId('monitor-drawer-source-state').className).toContain('text-rose-700');

    // Stream recovers back to active raw video: cleanly restores amber awaiting-AI / raw status
    mockState.rawImage = new Image();
    mockState.rawStatus = 'LIVE';
    mockState.rawErrorStatus = null;
    view.rerender(renderWorkspace());
    await waitFor(() => {
      expect(screen.getByTestId('focused-source-state').textContent).toBe(
        'Live video · awaiting AI',
      );
      expect(screen.getByTestId('monitor-drawer-source-state').textContent).toBe(
        'Raw source only (AI overlay off)',
      );
    });
    expect(screen.getByTestId('focused-source-state').className).toContain('text-amber-200');
    expect(screen.getByTestId('focused-source-state').querySelector('span')?.className).toContain(
      'bg-amber-400',
    );
    expect(screen.getByTestId('monitor-drawer-source-state').className).toContain('text-amber-800');
  });

  it('renders optional GLOVES, GOGGLES, and BOOTS rows only when present in ppeStatus, separating UNKNOWN from missing and present in EN/VI', async () => {
    const buildSnapshot = (
      ppeStatus: ScopedDecodedPreview['frame']['detections'][number]['ppeStatus'],
      confirmedMissingItems: ScopedDecodedPreview['frame']['detections'][number]['confirmedMissingItems'] = [],
    ) => {
      const base = makeDecodedPreview();
      return {
        scope: {
          apiUrl: 'http://127.0.0.1:3000',
          credentialId: 1,
          sessionScope: 'scope-1',
          siteId: SITE_ID,
          cameraId: CAM_01.id,
          client: mockClient,
          token: 'tok-officer',
        },
        preview: {
          ...base,
          frame: {
            ...base.frame,
            detections: [
              {
                ...base.frame.detections[0]!,
                ppeStatus,
                confirmedMissingItems,
              },
            ],
          },
        },
        status: 'LIVE' as const,
        sourceKind: 'LIVE' as const,
        capturedAt: '2026-11-18T04:15:00.000Z',
        errorStatus: null,
        receivedAt: Date.now(),
      };
    };

    const renderDrawer = (snapshot: ReturnType<typeof buildSnapshot>) => (
      <MemoryRouter>
        <MonitorEvidenceDrawer
          open
          onClose={vi.fn()}
          siteId={SITE_ID}
          siteCode="SITE-01"
          siteName="Alpha Yard"
          camera={CAM_01}
          sessionScope="scope-1"
          aiPaused={false}
          enableFrameInboxLink={false}
          snapshot={snapshot}
        />
      </MemoryRouter>
    );

    // 1) Absent optional keys must NOT be shown
    const view = render(
      renderDrawer(buildSnapshot({ HARD_HAT: 'PRESENT', SAFETY_VEST: 'PRESENT' }, [])),
    );
    const drawer = screen.getByTestId('monitor-evidence-drawer');
    expect(within(drawer).getByTestId('monitor-drawer-ppe-HARD_HAT').textContent).toContain(
      'Hard hat',
    );
    expect(within(drawer).getByTestId('monitor-drawer-ppe-SAFETY_VEST').textContent).toContain(
      'Safety vest',
    );
    expect(within(drawer).queryByTestId('monitor-drawer-ppe-GLOVES')).toBeNull();
    expect(within(drawer).queryByTestId('monitor-drawer-ppe-BOOTS')).toBeNull();
    expect(within(drawer).queryByTestId('monitor-drawer-ppe-GOGGLES')).toBeNull();
    expect(drawer.textContent).not.toMatch(/Gloves|Boots|Goggles/i);

    // 2) Present optional keys: GLOVES UNKNOWN (even with historical confirmedMissingItems) stays Unobservable;
    //    GOGGLES MISSING (confirmed) shows Missing (preliminary); BOOTS PRESENT shows Detected
    view.rerender(
      renderDrawer(
        buildSnapshot(
          {
            HARD_HAT: 'PRESENT',
            SAFETY_VEST: 'UNKNOWN',
            GLOVES: 'UNKNOWN',
            GOGGLES: 'MISSING',
            BOOTS: 'PRESENT',
          },
          ['GLOVES', 'GOGGLES'],
        ),
      ),
    );
    const glovesRow = within(drawer).getByTestId('monitor-drawer-ppe-GLOVES');
    expect(glovesRow.getAttribute('data-ppe-state')).toBe('UNKNOWN');
    expect(glovesRow.textContent).toContain('Gloves');
    expect(glovesRow.textContent).toContain('Unobservable');
    expect(glovesRow.textContent).not.toMatch(/Missing|Checking/i);

    const gogglesRow = within(drawer).getByTestId('monitor-drawer-ppe-GOGGLES');
    expect(gogglesRow.getAttribute('data-ppe-state')).toBe('CONFIRMED_MISSING');
    expect(gogglesRow.textContent).toContain('Goggles');
    expect(gogglesRow.textContent).toContain('Missing (preliminary)');
    expect(gogglesRow.className).not.toBe(glovesRow.className);

    const bootsRow = within(drawer).getByTestId('monitor-drawer-ppe-BOOTS');
    expect(bootsRow.getAttribute('data-ppe-state')).toBe('PRESENT');
    expect(bootsRow.textContent).toContain('Boots');
    expect(bootsRow.textContent).toContain('Detected');

    await i18n.changeLanguage('vi');
    await waitFor(() => {
      expect(within(drawer).getByTestId('monitor-drawer-ppe-GLOVES').textContent).toContain(
        'Găng tay',
      );
    });
    expect(within(drawer).getByTestId('monitor-drawer-ppe-GLOVES').textContent).toContain(
      'Chưa đủ góc nhìn',
    );
    expect(within(drawer).getByTestId('monitor-drawer-ppe-GOGGLES').textContent).toContain(
      'Kính bảo hộ',
    );
    expect(within(drawer).getByTestId('monitor-drawer-ppe-GOGGLES').textContent).toContain(
      'Thiếu (quan sát sơ bộ)',
    );
    expect(within(drawer).getByTestId('monitor-drawer-ppe-BOOTS').textContent).toContain(
      'Giày bảo hộ',
    );
    expect(within(drawer).getByTestId('monitor-drawer-ppe-BOOTS').textContent).toContain(
      'Đã phát hiện',
    );

    // 3) Pending missing GLOVES + UNKNOWN BOOTS + absent GOGGLES (undefined omitted cleanly in VI & EN)
    view.rerender(
      renderDrawer(
        buildSnapshot(
          {
            HARD_HAT: 'PRESENT',
            SAFETY_VEST: 'PRESENT',
            GLOVES: 'MISSING',
            BOOTS: 'UNKNOWN',
            GOGGLES: undefined,
          },
          [],
        ),
      ),
    );
    expect(within(drawer).queryByTestId('monitor-drawer-ppe-GOGGLES')).toBeNull();
    const pendingGlovesVi = within(drawer).getByTestId('monitor-drawer-ppe-GLOVES');
    expect(pendingGlovesVi.getAttribute('data-ppe-state')).toBe('PENDING_MISSING');
    expect(pendingGlovesVi.textContent).toContain('Găng tay');
    expect(pendingGlovesVi.textContent).toContain('Đang đối chiếu qua các khung');
    const unknownBootsVi = within(drawer).getByTestId('monitor-drawer-ppe-BOOTS');
    expect(unknownBootsVi.getAttribute('data-ppe-state')).toBe('UNKNOWN');
    expect(unknownBootsVi.textContent).toContain('Giày bảo hộ');
    expect(unknownBootsVi.textContent).toContain('Chưa đủ góc nhìn');

    await i18n.changeLanguage('en');
    await waitFor(() => {
      expect(within(drawer).getByTestId('monitor-drawer-ppe-GLOVES').textContent).toContain(
        'Checking across frames',
      );
    });
  });
});
