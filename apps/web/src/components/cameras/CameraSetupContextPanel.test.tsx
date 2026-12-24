// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CameraApplicationStatus } from '@smartsite/contracts/camera-application-status';
import type { CameraResponse } from '@smartsite/contracts/management';
import i18n, { LANGUAGE_STORAGE_KEY } from '../../i18n';
import './camera-setup-catalog-copy';
import type { CameraApplicationStatusContext } from './CameraApplicationStatusSummary';
import {
  CameraSetupContextBar,
  CameraSetupRowMetadata,
  CameraSetupStageCards,
} from './CameraSetupContextPanel';

const SITE_ID = '11111111-1111-4111-8111-111111111111';

const ACTIVE_CAMERA: CameraResponse = {
  type: 'ZONE' as const,
  gateId: null,
  id: '00000000-0000-4000-8000-000000000101',
  siteId: SITE_ID,
  externalId: 'rtsp-cam-101',
  code: 'CAM-101',
  name: 'North Crane',
  status: 'ACTIVE',
  configurationVersion: 3,
  createdAt: '2026-11-01T00:00:00.000Z',
};

const INACTIVE_CAMERA: CameraResponse = {
  type: 'ZONE' as const,
  gateId: null,
  id: '00000000-0000-4000-8000-000000000102',
  siteId: SITE_ID,
  externalId: 'rtsp-cam-102',
  code: 'CAM-102',
  name: 'South Gate',
  status: 'INACTIVE',
  configurationVersion: 1,
  createdAt: '2026-11-01T00:00:00.000Z',
};

describe('CameraSetupContextPanel saved configuration vs worker-applied status', () => {
  beforeEach(async () => {
    window.localStorage.setItem(LANGUAGE_STORAGE_KEY, 'en');
    await i18n.changeLanguage('en');
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('renders order-independent setup overview (not forced numbered stages) and per-row saved configuration metadata (EN/VI)', async () => {
    render(
      <div>
        <CameraSetupStageCards />
        <CameraSetupRowMetadata row={ACTIVE_CAMERA} isEnabled={true} />
      </div>,
    );

    const disclosure = screen.getByTestId('camera-setup-stages-disclosure');
    const overviewList = within(disclosure).getByRole('list', {
      name: /Independent setup overview/i,
    });
    expect(overviewList.tagName).toBe('UL');
    const items = within(overviewList).getAllByRole('listitem');
    expect(items).toHaveLength(4);
    expect(items[0]?.textContent).toMatch(/Register & connect camera/i);
    expect(items[1]?.textContent).toMatch(/Open live monitoring anytime/i);
    expect(disclosure.textContent).not.toMatch(/Four-stage/i);
    expect(screen.getByText('Enabled')).toBeTruthy();
    expect(screen.getByText('CAM-101')).toBeTruthy();
    expect(screen.getByText('Saved config version')).toBeTruthy();
    expect(screen.getByText('v3')).toBeTruthy();

    await i18n.changeLanguage('vi');
    expect(
      within(disclosure).getByRole('list', { name: /Tổng quan thiết lập độc lập/i }),
    ).toBeTruthy();
    expect(disclosure.textContent).toMatch(/Mở giám sát trực tiếp bất cứ lúc nào/i);
    expect(disclosure.textContent).not.toMatch(/4 bước|\bworker\b|\bBackend\b|\bv2\b/i);
  });

  it('clearly distinguishes saved-only metadata from worker-applied status in EN and VI for manager and read-only scopes without unavailable actions', async () => {
    const open = vi.fn();
    const { rerender } = render(
      <CameraSetupContextBar
        siteCode="SITE-01"
        siteName="North Yard"
        rows={[ACTIVE_CAMERA, INACTIVE_CAMERA]}
        selectedCamera={ACTIVE_CAMERA}
        canManageCameras={true}
        canOpenMonitoring={false}
        open={open}
      />,
    );

    expect(screen.getByText('SITE-01 · North Yard')).toBeTruthy();
    expect(screen.getByText('1 enabled · 1 disabled')).toBeTruthy();
    expect(
      screen.getByText(
        'Catalog status (Enabled/Disabled) and vN reflect saved configuration only, not worker application or live video. Check the selected camera status summary for worker receipts and Regions for reference-frame status.',
      ),
    ).toBeTruthy();

    const selectedRegion = screen.getByRole('region', { name: 'Selected camera' });
    expect(selectedRegion.getAttribute('data-tour-anchor')).toBe('camera-setup-save');
    expect(within(selectedRegion).getByText('North Crane · CAM-101')).toBeTruthy();

    const savedSummary = within(selectedRegion).getByTestId('camera-saved-config-summary');
    expect(savedSummary.getAttribute('data-application-state')).toBe('SAVED_METADATA_ONLY');
    expect(
      screen.getAllByText('Saved config version v3; worker application status unavailable.'),
    ).toHaveLength(1);
    expect(
      within(savedSummary).getByText(
        'Saved status is Enabled in configuration only (not worker-applied or ready). Open Regions to review reference-frame status or Manage for source details.',
      ),
    ).toBeTruthy();
    expect(screen.queryByTestId('camera-application-status')).toBeNull();

    const regionsBtn = within(selectedRegion).getByRole('button', {
      name: 'Edit observation regions (CAM-101)',
    });
    const manageBtn = within(selectedRegion).getByRole('button', {
      name: 'Edit camera settings (CAM-101)',
    });
    fireEvent.click(regionsBtn);
    expect(open).toHaveBeenCalledWith('regions', ACTIVE_CAMERA.id, regionsBtn);
    fireEvent.click(manageBtn);
    expect(open).toHaveBeenCalledWith('manage', ACTIVE_CAMERA.id, manageBtn);

    // Read-only English active camera: no Manage/Regions buttons and no instruction to open them
    rerender(
      <CameraSetupContextBar
        siteCode="SITE-01"
        siteName="North Yard"
        rows={[ACTIVE_CAMERA, INACTIVE_CAMERA]}
        selectedCamera={ACTIVE_CAMERA}
        canManageCameras={false}
        canOpenMonitoring={true}
        open={open}
      />,
    );

    expect(
      screen.getByText(
        'Catalog status (Enabled/Disabled) and vN reflect saved configuration only, not worker application or live video. Check the selected camera status summary for worker receipts and reference-frame validity.',
      ),
    ).toBeTruthy();
    const readOnlyActiveSummary = within(
      screen.getByRole('region', { name: 'Selected camera' }),
    ).getByTestId('camera-saved-config-summary');
    expect(
      within(readOnlyActiveSummary).getByText(
        'Saved status is Enabled in configuration only (not worker-applied or ready). Check the camera status summary when available for worker receipts and reference-frame validity.',
      ),
    ).toBeTruthy();
    expect(readOnlyActiveSummary.textContent).not.toMatch(/Open Regions|Open Manage/i);

    await i18n.changeLanguage('vi');
    rerender(
      <CameraSetupContextBar
        siteCode="SITE-01"
        siteName="North Yard"
        rows={[ACTIVE_CAMERA, INACTIVE_CAMERA]}
        selectedCamera={INACTIVE_CAMERA}
        canManageCameras={false}
        canOpenMonitoring={true}
        open={open}
      />,
    );

    expect(
      screen.getByText(
        'Trạng thái danh mục (Đang bật/Đang tắt) và vN chỉ phản ánh cấu hình đã lưu, không đồng nghĩa camera đã áp dụng hay có video trực tiếp. Xem tóm tắt trạng thái ở camera đang chọn để kiểm tra xác nhận áp dụng và độ hợp lệ của khung tham chiếu.',
      ),
    ).toBeTruthy();

    const viSelectedRegion = screen.getByRole('region', { name: 'Camera đang chọn' });
    const viSavedSummary = within(viSelectedRegion).getByTestId('camera-saved-config-summary');
    expect(
      screen.getAllByText(
        'Phiên bản cấu hình đã lưu v1; chưa có trạng thái áp dụng từ máy xử lý camera.',
      ),
    ).toHaveLength(1);
    expect(
      within(viSavedSummary).getByText(
        'Trạng thái đã lưu chỉ cho biết Đang tắt trong cấu hình. Xem tóm tắt trạng thái camera khi khả dụng để kiểm tra xác nhận áp dụng; việc bật camera thuộc quyền Quản lý công trường.',
      ),
    ).toBeTruthy();
    expect(viSavedSummary.textContent).not.toMatch(/Mở Quản lý|Mở Vùng quan sát/i);
    expect(within(viSelectedRegion).queryByRole('button')).toBeNull();
  });

  it('renders live worker-applied status summary when statusContext is provided while keeping saved-vs-applied disclosure distinct', async () => {
    const nowIso = new Date().toISOString();
    const getCameraApplicationStatus = vi.fn().mockResolvedValue({
      siteId: SITE_ID,
      cameraId: ACTIVE_CAMERA.id,
      desiredRevision: 3,
      reportedRevision: 3,
      applicationState: 'LOADED',
      viewValidity: 'UNCONFIRMED',
      reasonCode: null,
      lastReceiptAt: nowIso,
      observedAt: nowIso,
    } satisfies CameraApplicationStatus);

    const statusContext: CameraApplicationStatusContext = {
      setupKey: ['camera-setup-test'],
      token: 'token-valid',
      siteId: SITE_ID,
      client: { getCameraApplicationStatus },
      enabled: true,
      onUnauthorized: vi.fn(),
    };

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    render(
      <QueryClientProvider client={queryClient}>
        <CameraSetupContextBar
          siteCode="SITE-01"
          siteName="North Yard"
          rows={[ACTIVE_CAMERA]}
          selectedCamera={ACTIVE_CAMERA}
          canManageCameras={true}
          canOpenMonitoring={false}
          open={vi.fn()}
          statusContext={statusContext}
        />
      </QueryClientProvider>,
    );

    const appStatus = await screen.findByTestId('camera-application-status');
    await waitFor(() => {
      expect(appStatus.getAttribute('data-application-state')).toBe('LOADED');
    });
    const primaryStatus = within(appStatus).getByTestId('camera-application-primary-status');
    expect(primaryStatus.textContent).toBe('AI has received the configuration');
    expect(primaryStatus.textContent).not.toMatch(/Worker|v3/);
    const technicalDetails = within(appStatus).getByTestId(
      'camera-application-technical-details',
    ) as HTMLDetailsElement;
    expect(technicalDetails.open).toBe(false);
    expect(within(technicalDetails).getByText('Saved version: v3 · AI reported: v3')).toBeTruthy();
    expect(screen.queryByTestId('camera-saved-config-summary')).toBeNull();
    expect(
      screen.getByText(
        'Catalog status (Enabled/Disabled) and vN reflect saved configuration only, not worker application or live video. Check the selected camera status summary for worker receipts and Regions for reference-frame status.',
      ),
    ).toBeTruthy();
  });

  it('keeps compact context header and expanded diagnostics in normal document scroll without sticky positioning', () => {
    render(
      <CameraSetupContextBar
        compact
        siteCode="SITE-01"
        siteName="North Yard"
        rows={[ACTIVE_CAMERA]}
        selectedCamera={ACTIVE_CAMERA}
        canManageCameras={true}
        canOpenMonitoring={false}
        open={vi.fn()}
        diagnosticsSlot={<div data-testid="expanded-diagnostics-slot">Diagnostics details</div>}
      />,
    );

    const header = screen.getByTestId('camera-setup-sticky-header');
    const tokens = header.className.split(/\s+/);
    expect(tokens).not.toContain('lg:sticky');
    expect(tokens).not.toContain('lg:top-16');
    expect(tokens).not.toContain('lg:z-10');
    expect(tokens).not.toContain('backdrop-blur-xs');

    const diagnostics = within(header).getByTestId(
      'camera-setup-diagnostics-disclosure',
    ) as HTMLDetailsElement;
    diagnostics.open = true;
    expect(within(diagnostics).getByTestId('expanded-diagnostics-slot')).toBeTruthy();
  });

  it('routes CONFIGURATION_NOT_ISSUED to Regions and PPE only for authorized managers on active cameras and never for read-only users', async () => {
    const nowIso = new Date().toISOString();
    const onSelectTask = vi.fn();
    const onOpenPpePolicy = vi.fn();
    const getCameraApplicationStatus = vi.fn().mockResolvedValue({
      siteId: SITE_ID,
      cameraId: ACTIVE_CAMERA.id,
      desiredRevision: 3,
      reportedRevision: null,
      applicationState: 'PENDING',
      viewValidity: 'UNCONFIRMED',
      reasonCode: 'CONFIGURATION_NOT_ISSUED',
      lastReceiptAt: null,
      observedAt: nowIso,
    } satisfies CameraApplicationStatus);

    const statusContext: CameraApplicationStatusContext = {
      setupKey: ['camera-setup-not-issued-routing'],
      token: 'token-valid',
      siteId: SITE_ID,
      client: { getCameraApplicationStatus },
      enabled: true,
      onUnauthorized: vi.fn(),
    };

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { rerender } = render(
      <QueryClientProvider client={queryClient}>
        <CameraSetupContextBar
          compact
          siteId={SITE_ID}
          siteCode="SITE-01"
          siteName="North Yard"
          rows={[ACTIVE_CAMERA]}
          selectedCamera={ACTIVE_CAMERA}
          canManageCameras={true}
          canOpenMonitoring={false}
          hasSourceTask={true}
          activeTask="source"
          onSelectTask={onSelectTask}
          onOpenPpePolicy={onOpenPpePolicy}
          open={vi.fn()}
          statusContext={statusContext}
        />
      </QueryClientProvider>,
    );

    const statusBox = await screen.findByTestId('camera-application-status');
    const openRegionsBtn = await within(statusBox).findByRole('button', {
      name: 'Open observation regions',
    });
    const reviewPpeBtn = within(statusBox).getByRole('button', { name: 'Review PPE policy' });
    fireEvent.click(openRegionsBtn);
    expect(onSelectTask).toHaveBeenCalledWith('regions', openRegionsBtn);
    fireEvent.click(reviewPpeBtn);
    expect(onSelectTask).toHaveBeenCalledWith('ppe', reviewPpeBtn);

    // Already on PPE tab -> hides redundant Review PPE policy button while keeping Open observation regions
    rerender(
      <QueryClientProvider client={queryClient}>
        <CameraSetupContextBar
          compact
          siteId={SITE_ID}
          siteCode="SITE-01"
          siteName="North Yard"
          rows={[ACTIVE_CAMERA]}
          selectedCamera={ACTIVE_CAMERA}
          canManageCameras={true}
          canOpenMonitoring={false}
          hasSourceTask={true}
          activeTask="ppe"
          onSelectTask={onSelectTask}
          onOpenPpePolicy={onOpenPpePolicy}
          open={vi.fn()}
          statusContext={statusContext}
        />
      </QueryClientProvider>,
    );
    expect(within(statusBox).queryByRole('button', { name: 'Review PPE policy' })).toBeNull();
    expect(
      within(statusBox).getByRole('button', { name: 'Open observation regions' }),
    ).toBeTruthy();

    // Read-only user -> no unauthorized task routing buttons inside status summary
    rerender(
      <QueryClientProvider client={queryClient}>
        <CameraSetupContextBar
          compact
          siteId={SITE_ID}
          siteCode="SITE-01"
          siteName="North Yard"
          rows={[ACTIVE_CAMERA]}
          selectedCamera={ACTIVE_CAMERA}
          canManageCameras={false}
          canOpenMonitoring={false}
          hasSourceTask={true}
          activeTask="source"
          onSelectTask={onSelectTask}
          onOpenPpePolicy={onOpenPpePolicy}
          open={vi.fn()}
          statusContext={statusContext}
        />
      </QueryClientProvider>,
    );
    expect(within(statusBox).queryByTestId('camera-application-next-actions')).toBeNull();
  });

  it('highlights blocked reasons and next task across connection, Zone, and PPE navigation cleanly for narrow and desktop screens (EN/VI)', async () => {
    const nowIso = new Date().toISOString();
    const onSelectTask = vi.fn();
    const onOpenPpePolicy = vi.fn();
    const getCameraApplicationStatus = vi
      .fn()
      .mockResolvedValueOnce({
        siteId: SITE_ID,
        cameraId: ACTIVE_CAMERA.id,
        desiredRevision: 3,
        reportedRevision: 2,
        applicationState: 'PENDING',
        viewValidity: 'NEEDS_REVALIDATION',
        reasonCode: 'CONFIGURATION_NOT_ISSUED',
        lastReceiptAt: nowIso,
        observedAt: nowIso,
      } satisfies CameraApplicationStatus)
      .mockResolvedValueOnce({
        siteId: SITE_ID,
        cameraId: ACTIVE_CAMERA.id,
        desiredRevision: 3,
        reportedRevision: null,
        applicationState: 'UNCONFIRMED',
        viewValidity: 'UNCONFIRMED',
        reasonCode: 'NO_WORKER_GENERATION',
        lastReceiptAt: null,
        observedAt: nowIso,
      } satisfies CameraApplicationStatus);

    const statusContext: CameraApplicationStatusContext = {
      setupKey: ['camera-setup-nav-ux'],
      token: 'token-valid',
      siteId: SITE_ID,
      client: { getCameraApplicationStatus },
      enabled: true,
      onUnauthorized: vi.fn(),
    };

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { rerender } = render(
      <QueryClientProvider client={queryClient}>
        <CameraSetupContextBar
          compact
          siteId={SITE_ID}
          siteCode="SITE-01"
          siteName="North Yard"
          rows={[ACTIVE_CAMERA, INACTIVE_CAMERA]}
          selectedCamera={ACTIVE_CAMERA}
          canManageCameras={true}
          canOpenMonitoring={false}
          hasSourceTask={true}
          ppeDraft={{ dirty: true, saving: false }}
          activeTask="source"
          onSelectTask={onSelectTask}
          onOpenPpePolicy={onOpenPpePolicy}
          open={vi.fn()}
          statusContext={statusContext}
        />
      </QueryClientProvider>,
    );

    // 1) Vertical numbered guided flow (1. Connect -> 2. Zone -> 3. PPE, no bg-slate-100 pill box) + attention on Regions step
    const tabs = screen.getByTestId('camera-setup-task-tabs');
    expect(tabs.getAttribute('role')).toBe('list');
    expect(tabs.className).toContain('divide-y');
    expect(tabs.className).not.toContain('bg-slate-100');
    const stepBadges = Array.from(tabs.querySelectorAll('[data-testid^="camera-workspace-step-"]'));
    expect(stepBadges.map((el) => el.textContent)).toEqual(['1', '2', '3']);

    await waitFor(() => {
      expect(
        screen.getByTestId('camera-workspace-tab-regions').getAttribute('data-tab-attention'),
      ).toBe('true');
    });

    const guidance = screen.getByTestId('camera-setup-nav-guidance');
    expect(guidance.getAttribute('data-nav-state')).toBe('blocked');
    expect(guidance.textContent).toMatch(/confirm a fresh reference image/i);
    expect(screen.getByRole('button', { name: 'Resume PPE' })).toBeTruthy();
    expect(screen.queryByTestId('camera-application-next-actions')).toBeNull();
    expect(screen.queryByTestId('camera-application-reason-guidance')).toBeNull();
    const jumpBtn = within(guidance).getByTestId('camera-setup-nav-next-btn');
    expect(jumpBtn.className).toContain('min-h-11');
    fireEvent.click(jumpBtn);
    expect(onSelectTask).toHaveBeenCalledWith('regions', jumpBtn);

    // Vietnamese parity without internal jargon
    await i18n.changeLanguage('vi');
    expect(screen.getByTestId('camera-setup-nav-guidance').textContent).toMatch(
      /ảnh cấu hình mới/i,
    );
    expect(screen.getByTestId('camera-setup-nav-guidance').textContent).not.toMatch(
      /\bworker\b|\bBackend\b|\bv2\b/i,
    );
    await i18n.changeLanguage('en');

    // Already on Regions tab -> hides redundant jump button while keeping blocked explanation
    rerender(
      <QueryClientProvider client={queryClient}>
        <CameraSetupContextBar
          compact
          siteId={SITE_ID}
          siteCode="SITE-01"
          siteName="North Yard"
          rows={[ACTIVE_CAMERA, INACTIVE_CAMERA]}
          selectedCamera={ACTIVE_CAMERA}
          canManageCameras={true}
          canOpenMonitoring={false}
          hasSourceTask={true}
          activeTask="regions"
          onSelectTask={onSelectTask}
          onOpenPpePolicy={onOpenPpePolicy}
          open={vi.fn()}
          statusContext={statusContext}
        />
      </QueryClientProvider>,
    );
    expect(screen.queryByTestId('camera-setup-nav-next-btn')).toBeNull();
    expect(screen.getByTestId('camera-setup-nav-guidance').getAttribute('data-nav-state')).toBe(
      'blocked',
    );

    // 2) Disabled camera clearly explains why Zone & PPE tabs are blocked (manager & read-only)
    rerender(
      <QueryClientProvider client={queryClient}>
        <CameraSetupContextBar
          compact
          siteId={SITE_ID}
          siteCode="SITE-01"
          siteName="North Yard"
          rows={[ACTIVE_CAMERA, INACTIVE_CAMERA]}
          selectedCamera={INACTIVE_CAMERA}
          canManageCameras={true}
          canOpenMonitoring={false}
          hasSourceTask={true}
          activeTask={null}
          onSelectTask={onSelectTask}
          onOpenPpePolicy={onOpenPpePolicy}
          open={vi.fn()}
        />
      </QueryClientProvider>,
    );
    expect(screen.queryByTestId('camera-setup-task-tabs')).toBeNull();
    const disabledGuidance = screen.getByTestId('camera-setup-nav-guidance');
    expect(disabledGuidance.getAttribute('data-nav-state')).toBe('blocked');
    expect(disabledGuidance.textContent).toMatch(/disabled in configuration/i);

    // 3) Source blocker on PPE tab routes manager directly to Connect camera, and hides jump for read-only
    await queryClient.invalidateQueries();
    rerender(
      <QueryClientProvider client={queryClient}>
        <CameraSetupContextBar
          compact
          siteId={SITE_ID}
          siteCode="SITE-01"
          siteName="North Yard"
          rows={[ACTIVE_CAMERA, INACTIVE_CAMERA]}
          selectedCamera={ACTIVE_CAMERA}
          canManageCameras={true}
          canOpenMonitoring={false}
          hasSourceTask={true}
          activeTask="ppe"
          onSelectTask={onSelectTask}
          onOpenPpePolicy={onOpenPpePolicy}
          open={vi.fn()}
          statusContext={statusContext}
        />
      </QueryClientProvider>,
    );
    await waitFor(() => {
      expect(
        screen.getByTestId('camera-workspace-tab-source').getAttribute('data-tab-attention'),
      ).toBe('true');
    });
    const sourceJump = screen.getByTestId('camera-setup-nav-next-btn');
    const sourceGuidance = screen.getByTestId('camera-setup-nav-guidance');
    expect(sourceGuidance.textContent).toMatch(/temporarily unavailable/i);
    expect(sourceGuidance.textContent).toMatch(/separate from applied AI/i);
    expect(sourceGuidance.textContent).toMatch(/keep this saved camera/i);
    expect(sourceGuidance.textContent).not.toMatch(/re-register|register a new/i);
    fireEvent.click(sourceJump);
    expect(onSelectTask).toHaveBeenCalledWith('source', sourceJump);

    await i18n.changeLanguage('vi');
    const viSourceGuidance = screen.getByTestId('camera-setup-nav-guidance').textContent ?? '';
    expect(viSourceGuidance).toMatch(/tạm thời không khả dụng/i);
    expect(viSourceGuidance).toMatch(/xem video trước khi thiết lập AI/i);
    expect(viSourceGuidance).not.toMatch(/đăng ký lại|\bworker\b|\bBackend\b|\bv2\b/i);
    await i18n.changeLanguage('en');

    // Read-only user on active camera sees read-only blocked reason, no unauthorized jump button
    rerender(
      <QueryClientProvider client={queryClient}>
        <CameraSetupContextBar
          compact
          siteId={SITE_ID}
          siteCode="SITE-01"
          siteName="North Yard"
          rows={[ACTIVE_CAMERA, INACTIVE_CAMERA]}
          selectedCamera={ACTIVE_CAMERA}
          canManageCameras={false}
          canOpenMonitoring={false}
          hasSourceTask={false}
          activeTask="ppe"
          onSelectTask={onSelectTask}
          onOpenPpePolicy={onOpenPpePolicy}
          open={vi.fn()}
          statusContext={statusContext}
        />
      </QueryClientProvider>,
    );
    expect(screen.queryByTestId('camera-setup-nav-next-btn')).toBeNull();
  });

  it('makes live monitoring immediately discoverable for active Zone cameras before Zone/PPE completion without promising live video or adding fake actions', async () => {
    const nowIso = new Date().toISOString();
    const getCameraApplicationStatus = vi.fn().mockResolvedValue({
      siteId: SITE_ID,
      cameraId: ACTIVE_CAMERA.id,
      desiredRevision: 3,
      reportedRevision: null,
      applicationState: 'PENDING',
      viewValidity: 'UNCONFIRMED',
      reasonCode: 'CONFIGURATION_NOT_ISSUED',
      lastReceiptAt: null,
      observedAt: nowIso,
    } satisfies CameraApplicationStatus);

    const statusContext: CameraApplicationStatusContext = {
      setupKey: ['live-monitoring-discoverable'],
      token: 'token-valid',
      siteId: SITE_ID,
      client: { getCameraApplicationStatus },
      enabled: true,
      onUnauthorized: vi.fn(),
    };

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const onSelectTask = vi.fn();
    const onOpenPpePolicy = vi.fn();

    const { rerender } = render(
      <MemoryRouter>
        <QueryClientProvider client={queryClient}>
          <CameraSetupContextBar
            compact
            siteId={SITE_ID}
            siteCode="SITE-01"
            siteName="North Yard"
            rows={[ACTIVE_CAMERA, INACTIVE_CAMERA]}
            selectedCamera={ACTIVE_CAMERA}
            canManageCameras={true}
            canOpenMonitoring={true}
            hasSourceTask={true}
            activeTask="source"
            onSelectTask={onSelectTask}
            onOpenPpePolicy={onOpenPpePolicy}
            open={vi.fn()}
            statusContext={statusContext}
          />
        </QueryClientProvider>
      </MemoryRouter>,
    );

    const liveStrip = screen.getByTestId('camera-setup-live-monitoring');
    expect(liveStrip.textContent).toMatch(/live monitoring/i);
    expect(liveStrip.textContent).toMatch(/optional.*independent/i);
    expect(liveStrip.textContent).toMatch(/depends on an active video source/i);
    expect(liveStrip.textContent).not.toMatch(/stream is live|video is live|already streaming/i);

    const monitorNav = within(liveStrip).getByRole('navigation', { name: /Open monitoring/i });
    expect(monitorNav.getAttribute('data-testid')).toBe('selected-camera-monitor-nav');
    expect(monitorNav.querySelector('svg')).toBeNull();
    const ppeLink = within(monitorNav).getByRole('link', { name: /PPE monitoring/i });
    const zoneLink = within(monitorNav).getByRole('link', { name: /Zone monitoring/i });
    expect(ppeLink.getAttribute('href')).toBe(
      `/ppe?siteId=${SITE_ID}&cameraId=${ACTIVE_CAMERA.id}`,
    );
    expect(zoneLink.getAttribute('href')).toBe(
      `/zones?siteId=${SITE_ID}&cameraId=${ACTIVE_CAMERA.id}`,
    );
    expect(screen.getAllByRole('link', { name: /PPE monitoring/i })).toHaveLength(1);
    expect(screen.getAllByRole('link', { name: /Zone monitoring/i })).toHaveLength(1);

    await waitFor(() => {
      expect(screen.getByTestId('camera-setup-nav-guidance').textContent).toMatch(
        /optional setup/i,
      );
    });
    expect(screen.getByTestId('camera-setup-nav-guidance').textContent).toMatch(/independently/i);
    // Optional unconfigured setup must not force sequential tab attention or duplicate a single-order jump CTA
    expect(
      screen.getByTestId('camera-workspace-tab-source').getAttribute('data-tab-attention'),
    ).toBeNull();
    expect(
      screen.getByTestId('camera-workspace-tab-regions').getAttribute('data-tab-attention'),
    ).toBeNull();
    expect(
      screen.getByTestId('selected-camera-open-ppe').getAttribute('data-tab-attention'),
    ).toBeNull();
    expect(screen.queryByTestId('camera-setup-nav-next-btn')).toBeNull();

    // Vietnamese copy stays natural, explains optional independent setup, and never promises source is live
    await i18n.changeLanguage('vi');
    const viStripText = screen.getByTestId('camera-setup-live-monitoring').textContent ?? '';
    expect(viStripText).toMatch(/Giám sát trực tiếp/i);
    expect(viStripText).toMatch(/độc lập/i);
    expect(viStripText).toMatch(/tùy chọn/i);
    expect(viStripText).toMatch(/khi có hình từ camera/i);
    expect(viStripText).not.toMatch(/\bworker\b|\bBackend\b|\bv2\b|đang phát trực tiếp/i);
    expect(screen.getByTestId('camera-setup-nav-guidance').textContent).toMatch(/tùy chọn/i);
    expect(screen.getByTestId('camera-setup-nav-guidance').textContent).not.toMatch(
      /\bworker\b|\bBackend\b|\bv2\b/i,
    );
    await i18n.changeLanguage('en');

    // Read-only authorized observer still gets immediate real monitoring links without edit actions
    rerender(
      <MemoryRouter>
        <QueryClientProvider client={queryClient}>
          <CameraSetupContextBar
            compact
            siteId={SITE_ID}
            siteCode="SITE-01"
            siteName="North Yard"
            rows={[ACTIVE_CAMERA, INACTIVE_CAMERA]}
            selectedCamera={ACTIVE_CAMERA}
            canManageCameras={false}
            canOpenMonitoring={true}
            hasSourceTask={false}
            activeTask={null}
            open={vi.fn()}
            statusContext={statusContext}
          />
        </QueryClientProvider>
      </MemoryRouter>,
    );
    const readOnlyStrip = screen.getByTestId('camera-setup-live-monitoring');
    expect(
      within(readOnlyStrip).getByTestId('selected-camera-monitor-ppe').getAttribute('href'),
    ).toBe(`/ppe?siteId=${SITE_ID}&cameraId=${ACTIVE_CAMERA.id}`);
    expect(
      within(readOnlyStrip).getByTestId('selected-camera-monitor-zones').getAttribute('href'),
    ).toBe(`/zones?siteId=${SITE_ID}&cameraId=${ACTIVE_CAMERA.id}`);
    expect(within(readOnlyStrip).queryByRole('button')).toBeNull();

    // Non-compact mode also surfaces the same discoverable monitoring section without duplicating links
    rerender(
      <MemoryRouter>
        <QueryClientProvider client={queryClient}>
          <CameraSetupContextBar
            siteId={SITE_ID}
            siteCode="SITE-01"
            siteName="North Yard"
            rows={[ACTIVE_CAMERA, INACTIVE_CAMERA]}
            selectedCamera={ACTIVE_CAMERA}
            canManageCameras={true}
            canOpenMonitoring={true}
            open={vi.fn()}
          />
        </QueryClientProvider>
      </MemoryRouter>,
    );
    const fullStrip = screen.getByTestId('camera-setup-live-monitoring');
    expect(within(fullStrip).getByTestId('selected-camera-monitor-ppe').getAttribute('href')).toBe(
      `/ppe?siteId=${SITE_ID}&cameraId=${ACTIVE_CAMERA.id}`,
    );
    expect(
      within(fullStrip).getByTestId('selected-camera-monitor-zones').getAttribute('href'),
    ).toBe(`/zones?siteId=${SITE_ID}&cameraId=${ACTIVE_CAMERA.id}`);
    expect(screen.getAllByTestId('selected-camera-monitor-ppe')).toHaveLength(1);
    expect(screen.getAllByTestId('selected-camera-monitor-zones')).toHaveLength(1);

    // Fail-closed / no fake buttons: INACTIVE camera, GATE camera, canOpenMonitoring=false, or missing siteId
    const activeGateCamera: CameraResponse = {
      ...ACTIVE_CAMERA,
      id: '00000000-0000-4000-8000-000000000199',
      code: 'GATE-01',
      type: 'GATE',
      gateId: '00000000-0000-4000-8000-000000000299',
    };

    for (const props of [
      { selectedCamera: INACTIVE_CAMERA, canOpenMonitoring: true, siteId: SITE_ID },
      { selectedCamera: activeGateCamera, canOpenMonitoring: true, siteId: SITE_ID },
      { selectedCamera: ACTIVE_CAMERA, canOpenMonitoring: false, siteId: SITE_ID },
      { selectedCamera: ACTIVE_CAMERA, canOpenMonitoring: true, siteId: undefined },
    ]) {
      rerender(
        <MemoryRouter>
          <QueryClientProvider client={queryClient}>
            <CameraSetupContextBar
              compact
              siteId={props.siteId}
              siteCode="SITE-01"
              siteName="North Yard"
              rows={[ACTIVE_CAMERA, INACTIVE_CAMERA, activeGateCamera]}
              selectedCamera={props.selectedCamera}
              canManageCameras={true}
              canOpenMonitoring={props.canOpenMonitoring}
              hasSourceTask={true}
              activeTask="source"
              open={vi.fn()}
            />
          </QueryClientProvider>
        </MemoryRouter>,
      );
      expect(screen.queryByTestId('camera-setup-live-monitoring')).toBeNull();
      expect(screen.queryByTestId('selected-camera-monitor-nav')).toBeNull();
      expect(screen.queryByTestId('selected-camera-monitor-ppe')).toBeNull();
      expect(screen.queryByTestId('selected-camera-monitor-zones')).toBeNull();
    }
  });

  it('surfaces a concise scoped primary action to resume parked Zone or PPE drafts when returning to a saved camera, without bypassing blockers or read-only scope (EN/VI)', async () => {
    const nowIso = new Date().toISOString();
    const getCameraApplicationStatus = vi.fn().mockResolvedValue({
      siteId: SITE_ID,
      cameraId: ACTIVE_CAMERA.id,
      desiredRevision: 3,
      reportedRevision: 3,
      applicationState: 'LOADED',
      viewValidity: 'UNCONFIRMED',
      reasonCode: null,
      lastReceiptAt: nowIso,
      observedAt: nowIso,
    } satisfies CameraApplicationStatus);

    const statusContext: CameraApplicationStatusContext = {
      setupKey: ['resume-parked-draft-nav'],
      token: 'token-valid',
      siteId: SITE_ID,
      client: { getCameraApplicationStatus },
      enabled: true,
      onUnauthorized: vi.fn(),
    };

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const onSelectTask = vi.fn();
    const onOpenPpePolicy = vi.fn();

    // 1) Saved LOADED camera on Connect camera tab with parked region draft -> concise Resume areas CTA scoped to CAM-01
    const { rerender } = render(
      <MemoryRouter>
        <QueryClientProvider client={queryClient}>
          <CameraSetupContextBar
            compact
            siteId={SITE_ID}
            siteCode="SITE-01"
            siteName="North Yard"
            rows={[ACTIVE_CAMERA, INACTIVE_CAMERA]}
            selectedCamera={ACTIVE_CAMERA}
            canManageCameras={true}
            canOpenMonitoring={false}
            hasSourceTask={true}
            activeTask="source"
            regionDraft={{ dirty: true, saving: false }}
            ppeDraft={{ dirty: false, saving: false }}
            onSelectTask={onSelectTask}
            onOpenPpePolicy={onOpenPpePolicy}
            open={vi.fn()}
            statusContext={statusContext}
          />
        </QueryClientProvider>
      </MemoryRouter>,
    );

    const regionGuidance = await screen.findByTestId('camera-setup-nav-guidance');
    expect(regionGuidance.getAttribute('data-nav-state')).toBe('next');
    expect(regionGuidance.getAttribute('data-draft-resume-task')).toBe('regions');
    expect(regionGuidance.textContent).toContain(ACTIVE_CAMERA.code);
    const resumeRegionsBtn = within(regionGuidance).getByTestId('camera-setup-nav-next-btn');
    expect(resumeRegionsBtn.textContent).toContain('Resume areas');
    fireEvent.click(resumeRegionsBtn);
    expect(onSelectTask).toHaveBeenCalledWith('regions', resumeRegionsBtn);

    await i18n.changeLanguage('vi');
    expect(screen.getByTestId('camera-setup-nav-guidance').textContent).toContain(
      ACTIVE_CAMERA.code,
    );
    expect(screen.getByTestId('camera-setup-nav-next-btn').textContent).toContain('Mở lại vùng');
    expect(screen.getByTestId('camera-setup-nav-guidance').textContent).not.toMatch(
      /\bworker\b|\bBackend\b|\bv2\b/i,
    );
    await i18n.changeLanguage('en');

    // 2) Parked PPE draft while viewing Monitoring areas -> concise Resume PPE CTA
    rerender(
      <MemoryRouter>
        <QueryClientProvider client={queryClient}>
          <CameraSetupContextBar
            compact
            siteId={SITE_ID}
            siteCode="SITE-01"
            siteName="North Yard"
            rows={[ACTIVE_CAMERA, INACTIVE_CAMERA]}
            selectedCamera={ACTIVE_CAMERA}
            canManageCameras={true}
            canOpenMonitoring={false}
            hasSourceTask={true}
            activeTask="regions"
            regionDraft={{ dirty: false, saving: false }}
            ppeDraft={{ dirty: true, saving: false }}
            onSelectTask={onSelectTask}
            onOpenPpePolicy={onOpenPpePolicy}
            open={vi.fn()}
            statusContext={statusContext}
          />
        </QueryClientProvider>
      </MemoryRouter>,
    );

    const ppeGuidance = screen.getByTestId('camera-setup-nav-guidance');
    expect(ppeGuidance.getAttribute('data-draft-resume-task')).toBe('ppe');
    expect(ppeGuidance.textContent).toContain(ACTIVE_CAMERA.code);
    const resumePpeBtn = within(ppeGuidance).getByTestId('camera-setup-nav-next-btn');
    expect(resumePpeBtn.textContent).toContain('Resume PPE');
    fireEvent.click(resumePpeBtn);
    expect(onSelectTask).toHaveBeenCalledWith('ppe', resumePpeBtn);

    await i18n.changeLanguage('vi');
    expect(screen.getByTestId('camera-setup-nav-next-btn').textContent).toContain('Mở lại PPE');
    await i18n.changeLanguage('en');

    // 3) Both parked drafts while on Connect camera -> mentions both and offers single Resume areas action
    rerender(
      <MemoryRouter>
        <QueryClientProvider client={queryClient}>
          <CameraSetupContextBar
            compact
            siteId={SITE_ID}
            siteCode="SITE-01"
            siteName="North Yard"
            rows={[ACTIVE_CAMERA, INACTIVE_CAMERA]}
            selectedCamera={ACTIVE_CAMERA}
            canManageCameras={true}
            canOpenMonitoring={false}
            hasSourceTask={true}
            activeTask="source"
            regionDraft={{ dirty: true, saving: false }}
            ppeDraft={{ dirty: true, saving: false }}
            onSelectTask={onSelectTask}
            onOpenPpePolicy={onOpenPpePolicy}
            open={vi.fn()}
            statusContext={statusContext}
          />
        </QueryClientProvider>
      </MemoryRouter>,
    );
    expect(screen.getByTestId('camera-setup-nav-guidance').textContent).toMatch(
      /Unsaved area and PPE changes/i,
    );
    expect(screen.getAllByTestId('camera-setup-nav-next-btn')).toHaveLength(1);

    // 4) Already on the dirty tab, currently saving, or read-only user -> no resume CTA shown (no bypass/new authority)
    for (const props of [
      {
        canManageCameras: true,
        activeTask: 'ppe' as const,
        regionDraft: { dirty: false, saving: false },
        ppeDraft: { dirty: true, saving: false },
      },
      {
        canManageCameras: true,
        activeTask: 'source' as const,
        regionDraft: { dirty: true, saving: true },
        ppeDraft: { dirty: false, saving: false },
      },
      {
        canManageCameras: false,
        activeTask: 'source' as const,
        regionDraft: { dirty: true, saving: false },
        ppeDraft: { dirty: true, saving: false },
      },
    ]) {
      rerender(
        <MemoryRouter>
          <QueryClientProvider client={queryClient}>
            <CameraSetupContextBar
              compact
              siteId={SITE_ID}
              siteCode="SITE-01"
              siteName="North Yard"
              rows={[ACTIVE_CAMERA, INACTIVE_CAMERA]}
              selectedCamera={ACTIVE_CAMERA}
              canManageCameras={props.canManageCameras}
              canOpenMonitoring={false}
              hasSourceTask={true}
              activeTask={props.activeTask}
              regionDraft={props.regionDraft}
              ppeDraft={props.ppeDraft}
              onSelectTask={onSelectTask}
              onOpenPpePolicy={onOpenPpePolicy}
              open={vi.fn()}
              statusContext={statusContext}
            />
          </QueryClientProvider>
        </MemoryRouter>,
      );
      expect(screen.queryByTestId('camera-setup-nav-next-btn')).toBeNull();
    }
  });

  it('suppresses duplicate recovery guidance and jump actions in CameraApplicationStatusSummary when CompactTaskNav already owns source or reference blockers (EN/VI)', async () => {
    const nowIso = new Date().toISOString();
    const onSelectTask = vi.fn();
    const onOpenPpePolicy = vi.fn();
    let currentStatus: CameraApplicationStatus = {
      siteId: SITE_ID,
      cameraId: ACTIVE_CAMERA.id,
      desiredRevision: 3,
      reportedRevision: null,
      applicationState: 'UNCONFIRMED',
      viewValidity: 'UNCONFIRMED',
      reasonCode: 'NO_WORKER_GENERATION',
      lastReceiptAt: null,
      observedAt: nowIso,
    };
    const getCameraApplicationStatus = vi.fn().mockImplementation(async () => currentStatus);
    const statusContext: CameraApplicationStatusContext = {
      setupKey: ['camera-setup-dedup-actions'],
      token: 'token-valid',
      siteId: SITE_ID,
      client: { getCameraApplicationStatus },
      enabled: true,
      onUnauthorized: vi.fn(),
    };
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    const { rerender } = render(
      <QueryClientProvider client={queryClient}>
        <CameraSetupContextBar
          compact
          siteId={SITE_ID}
          siteCode="SITE-01"
          siteName="North Yard"
          rows={[ACTIVE_CAMERA]}
          selectedCamera={ACTIVE_CAMERA}
          canManageCameras={true}
          canOpenMonitoring={false}
          hasSourceTask={true}
          activeTask="ppe"
          onSelectTask={onSelectTask}
          onOpenPpePolicy={onOpenPpePolicy}
          open={vi.fn()}
          statusContext={statusContext}
        />
      </QueryClientProvider>,
    );

    // 1) NO_WORKER_GENERATION on PPE tab -> CompactTaskNav owns the single source recovery button, no duplicate in status summary
    const sourceJump = await screen.findByTestId('camera-setup-nav-next-btn');
    expect(screen.queryByTestId('camera-application-next-actions')).toBeNull();
    expect(screen.queryByTestId('camera-application-reason-guidance')).toBeNull();
    fireEvent.click(sourceJump);
    expect(onSelectTask).toHaveBeenCalledWith('source', sourceJump);

    // 2) VIEW_UNAVAILABLE on Source tab -> CompactTaskNav owns the single regions recovery button (EN + VI), no duplicate
    currentStatus = {
      ...currentStatus,
      viewValidity: 'UNAVAILABLE',
      reasonCode: 'VIEW_UNAVAILABLE',
    };
    await queryClient.invalidateQueries();
    rerender(
      <QueryClientProvider client={queryClient}>
        <CameraSetupContextBar
          compact
          siteId={SITE_ID}
          siteCode="SITE-01"
          siteName="North Yard"
          rows={[ACTIVE_CAMERA]}
          selectedCamera={ACTIVE_CAMERA}
          canManageCameras={true}
          canOpenMonitoring={false}
          hasSourceTask={true}
          activeTask="source"
          onSelectTask={onSelectTask}
          onOpenPpePolicy={onOpenPpePolicy}
          open={vi.fn()}
          statusContext={statusContext}
        />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('camera-setup-nav-guidance').textContent).toMatch(
        /confirm a fresh reference image/i,
      );
    });
    expect(screen.queryByTestId('camera-application-next-actions')).toBeNull();
    expect(screen.queryByTestId('camera-application-reason-guidance')).toBeNull();
    expect(screen.getAllByTestId('camera-setup-nav-next-btn')).toHaveLength(1);

    await i18n.changeLanguage('vi');
    await waitFor(() => {
      expect(screen.getByTestId('camera-setup-nav-guidance').textContent).toMatch(
        /ảnh cấu hình mới/i,
      );
    });
    expect(screen.queryByTestId('camera-application-next-actions')).toBeNull();
    await i18n.changeLanguage('en');

    // 3) RECEIPT_CONTEXT_STALE on Source tab -> also deduplicated
    currentStatus = {
      ...currentStatus,
      viewValidity: 'UNCONFIRMED',
      reasonCode: 'RECEIPT_CONTEXT_STALE',
    };
    await queryClient.invalidateQueries();
    await waitFor(() => {
      expect(
        screen.getByTestId('camera-workspace-tab-regions').getAttribute('data-tab-attention'),
      ).toBe('true');
    });
    expect(screen.queryByTestId('camera-application-next-actions')).toBeNull();
    expect(screen.queryByTestId('camera-application-reason-guidance')).toBeNull();
    expect(screen.getAllByTestId('camera-setup-nav-next-btn')).toHaveLength(1);
  });

  it('stacks the mobile camera quick-select label above a full-width 44px touch target so camera names and codes stay legible on narrow screens (EN/VI)', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const onSelectCamera = vi.fn();
    render(
      <QueryClientProvider client={queryClient}>
        <CameraSetupContextBar
          compact
          siteId={SITE_ID}
          siteCode="SITE-02"
          siteName="South Wing Expansion"
          rows={[ACTIVE_CAMERA, INACTIVE_CAMERA]}
          selectedCamera={ACTIVE_CAMERA}
          canManageCameras={true}
          canOpenMonitoring={false}
          hasSourceTask={true}
          activeTask="regions"
          onSelectCamera={onSelectCamera}
          open={vi.fn()}
        />
      </QueryClientProvider>,
    );

    const quickSelect = screen.getByTestId('camera-setup-quick-select') as HTMLSelectElement;
    const selectTrigger = document.querySelector('[data-select-for="camera-setup-quick-select"]');
    const pickerRow = screen.getByText('Choose a camera').parentElement;
    expect(pickerRow).not.toBeNull();
    expect(pickerRow?.className).toContain('flex-col');
    expect(pickerRow?.className).toContain('sm:flex-row');
    expect(selectTrigger?.className).toContain('min-h-11');
    expect(selectTrigger?.className).toContain('sm:min-h-9');

    fireEvent.change(quickSelect, { target: { value: INACTIVE_CAMERA.id } });
    expect(onSelectCamera).toHaveBeenCalledWith(INACTIVE_CAMERA.id, quickSelect);

    await i18n.changeLanguage('vi');
    expect(screen.getByText('Chọn camera').parentElement?.className).toContain('flex-col');
    await i18n.changeLanguage('en');
  });

  it('gives the mobile camera quick-select and its focused native select top-bar scroll clearance when Keep editing restores focus', () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const onSelectCamera = vi.fn();
    render(
      <QueryClientProvider client={queryClient}>
        <CameraSetupContextBar
          compact
          siteId={SITE_ID}
          siteCode="SITE-02"
          siteName="South Wing Expansion"
          rows={[ACTIVE_CAMERA, INACTIVE_CAMERA]}
          selectedCamera={ACTIVE_CAMERA}
          canManageCameras={true}
          canOpenMonitoring={false}
          hasSourceTask={true}
          activeTask="regions"
          onSelectCamera={onSelectCamera}
          open={vi.fn()}
        />
      </QueryClientProvider>,
    );

    const quickSelect = screen.getByTestId('camera-setup-quick-select') as HTMLSelectElement;
    const selectTrigger = document.querySelector('[data-select-for="camera-setup-quick-select"]');
    expect(selectTrigger).not.toBeNull();

    // Simulate switching camera while a draft is active so the parent records the trigger for Keep editing
    fireEvent.change(quickSelect, { target: { value: INACTIVE_CAMERA.id } });
    expect(onSelectCamera).toHaveBeenCalledWith(INACTIVE_CAMERA.id, quickSelect);

    // Restoring focus to the recorded trigger must keep the label, trigger, and focused <select> clear of the 64px top bar
    const triggerTokens = (selectTrigger?.className ?? '').split(/\s+/);
    expect(triggerTokens).toContain('scroll-mt-28');
    expect(triggerTokens).toContain('[&_select]:scroll-mt-28');

    quickSelect.focus({ preventScroll: true });
    expect(document.activeElement).toBe(quickSelect);
  });
});
