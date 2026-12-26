// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SourceSetupError,
  type BrowserCameraUplinkClient,
  type CameraSourceClient,
  type SourceHost,
} from '@smartsite/api-client';
import type { CameraApplicationStatus } from '@smartsite/contracts/camera-application-status';
import i18n, { LANGUAGE_STORAGE_KEY } from '../../i18n';
import { CameraApplySavedBar } from './CameraApplySavedBar';

const API_URL = 'http://localhost';
const SITE_ID = '11111111-1111-4111-8111-111111111111';
const CAM_ID = '22222222-2222-4222-8222-222222222201';

function makeHost(id = 'edge-1', sourceRevision = 3): SourceHost {
  return {
    id,
    label: `Site Edge ${id}`,
    available: true,
    capabilities: {
      sourceKinds: ['WEBCAM', 'RTSP', 'VIDEO'],
      webcams: [{ id: 'usb0', label: 'USB Camera' }],
      videos: [],
      browserCameraSupported: false,
      applySupported: true,
      configurationResumeSupported: true,
      sourceRevision,
    },
  };
}

function makeStatus(overrides: Partial<CameraApplicationStatus> = {}): CameraApplicationStatus {
  const nowIso = new Date().toISOString();
  return {
    siteId: SITE_ID,
    cameraId: CAM_ID,
    desiredRevision: 5,
    reportedRevision: 5,
    applicationState: 'LOADED',
    viewValidity: 'UNCONFIRMED',
    reasonCode: null,
    lastReceiptAt: nowIso,
    observedAt: nowIso,
    ...overrides,
  };
}

describe('CameraApplySavedBar duplicate-apply prevention and recovery guidance', () => {
  beforeEach(async () => {
    window.localStorage.setItem(LANGUAGE_STORAGE_KEY, 'en');
    await i18n.changeLanguage('en');
  });

  afterEach(async () => {
    cleanup();
    await i18n.changeLanguage('en');
    vi.restoreAllMocks();
  });

  it('hides Apply button and multi-host picker when current version is already LOADED, then restores Apply on stale receipt or newer saved version (EN/VI)', async () => {
    const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const resume = vi.fn<NonNullable<CameraSourceClient['resume']>>();
    let statusPayload = makeStatus({
      desiredRevision: 5,
      reportedRevision: 5,
      applicationState: 'LOADED',
    });
    const getCameraApplicationStatus = vi.fn(async () => statusPayload);

    const renderBar = (configurationVersion: number) => (
      <QueryClientProvider client={cache}>
        <CameraApplySavedBar
          apiUrl={API_URL}
          token="test-token"
          siteId={SITE_ID}
          camera={{
            id: CAM_ID,
            siteId: SITE_ID,
            name: 'Gate Camera',
            configurationVersion,
          }}
          setupKey={['already-loaded-test']}
          canWrite
          alwaysShowWhenSupported
          onUnauthorized={vi.fn()}
          client={{
            hosts: async () => [makeHost('edge-1', 3), makeHost('edge-2', 4)],
            probe: vi.fn(),
            resume,
          }}
          statusContext={{
            setupKey: ['already-loaded-test'],
            token: 'test-token',
            siteId: SITE_ID,
            enabled: true,
            onUnauthorized: vi.fn(),
            client: { getCameraApplicationStatus },
          }}
        />
      </QueryClientProvider>
    );

    const view = render(renderBar(5));

    const badge = await screen.findByTestId('camera-apply-confirmed-badge');
    const note = screen.getByTestId('camera-apply-confirmed-note');
    expect(badge.textContent).toBe('Confirmed by AI');
    expect(note.textContent).toMatch(/AI has confirmed v5/i);
    expect(note.textContent).toMatch(/does not prove live video/i);
    expect(screen.queryByTestId('camera-sticky-apply-btn')).toBeNull();
    expect(screen.queryByTestId('camera-apply-host-details')).toBeNull();
    expect(resume).not.toHaveBeenCalled();

    await i18n.changeLanguage('vi');
    await waitFor(() => {
      expect(screen.getByTestId('camera-apply-confirmed-badge').textContent).toBe('AI đã xác nhận');
      expect(screen.getByTestId('camera-apply-confirmed-note').textContent).toMatch(
        /đã xác nhận bản cấu hình v5/i,
      );
    });
    await i18n.changeLanguage('en');

    // Old receipt (>60s) -> effectiveState becomes STALE -> Apply returns
    const observedMs = Date.now();
    statusPayload = makeStatus({
      desiredRevision: 5,
      reportedRevision: 5,
      applicationState: 'LOADED',
      lastReceiptAt: new Date(observedMs - 90_000).toISOString(),
      observedAt: new Date(observedMs).toISOString(),
    });
    await cache.invalidateQueries();
    expect(await screen.findByTestId('camera-sticky-apply-btn')).toBeTruthy();
    expect(screen.getByTestId('camera-apply-host-details')).toBeTruthy();
    expect(screen.queryByTestId('camera-apply-confirmed-badge')).toBeNull();

    // Fresh LOADED restored, then user saves v6 -> PENDING v6 restores Apply
    statusPayload = makeStatus({
      desiredRevision: 5,
      reportedRevision: 5,
      applicationState: 'LOADED',
    });
    await cache.invalidateQueries();
    expect(await screen.findByTestId('camera-apply-confirmed-badge')).toBeTruthy();

    statusPayload = makeStatus({
      desiredRevision: 6,
      reportedRevision: 5,
      applicationState: 'PENDING',
      reasonCode: 'DESIRED_CONFIGURATION_PENDING',
    });
    view.rerender(renderBar(6));
    expect(await screen.findByTestId('camera-sticky-apply-btn')).toBeTruthy();
    expect(screen.getByTestId('camera-apply-saved-vs-reported').textContent).toBe(
      'AI last reported v5',
    );
    expect(resume).not.toHaveBeenCalled();
  });

  it('prevents synchronous double-click duplicate resume dispatch, shows clear sent-waiting state, and unlocks cleanly on LOADED or uncertain 503 retry (EN/VI)', async () => {
    const user = userEvent.setup();
    const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    let resolveFirst!: (value: {
      state: 'STARTED';
      commandId: string;
      sourceRevision: number;
      currentGenerationId: string;
      configurationVersion: number;
      viewRevision: number;
      bundleSha256: string;
    }) => void;

    const resume = vi.fn<NonNullable<CameraSourceClient['resume']>>().mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveFirst = resolve;
        }),
    );

    let statusPayload = makeStatus({
      desiredRevision: 5,
      reportedRevision: 4,
      applicationState: 'PENDING',
      reasonCode: 'DESIRED_CONFIGURATION_PENDING',
    });

    render(
      <QueryClientProvider client={cache}>
        <CameraApplySavedBar
          apiUrl={API_URL}
          token="test-token"
          siteId={SITE_ID}
          camera={{ id: CAM_ID, siteId: SITE_ID, name: 'Gate Camera', configurationVersion: 5 }}
          setupKey={['double-click-guard']}
          canWrite
          alwaysShowWhenSupported
          onUnauthorized={vi.fn()}
          client={{ hosts: async () => [makeHost('edge-1', 3)], probe: vi.fn(), resume }}
          statusContext={{
            setupKey: ['double-click-guard'],
            token: 'test-token',
            siteId: SITE_ID,
            enabled: true,
            onUnauthorized: vi.fn(),
            client: { getCameraApplicationStatus: async () => statusPayload },
          }}
        />
      </QueryClientProvider>,
    );

    const applyBtn = (await screen.findByTestId('camera-sticky-apply-btn')) as HTMLButtonElement;
    expect(applyBtn.disabled).toBe(false);

    // Two synchronous DOM clicks before React commits disabled state MUST dispatch only once
    act(() => {
      applyBtn.click();
      applyBtn.click();
    });

    await waitFor(() => expect(resume).toHaveBeenCalledTimes(1));
    expect(applyBtn.disabled).toBe(true);
    expect(applyBtn.textContent).toBe('Applying saved configuration…');

    resolveFirst({
      state: 'STARTED',
      commandId: 'cmd-1',
      sourceRevision: 3,
      currentGenerationId: '33333333-3333-4333-8333-333333333301',
      configurationVersion: 5,
      viewRevision: 2,
      bundleSha256: 'a'.repeat(64),
    });

    await waitFor(() => expect(applyBtn.textContent).toBe('Request sent · waiting for AI'));
    expect(applyBtn.disabled).toBe(true);
    expect(screen.getByText(/Check configuration status and live frames/i)).toBeTruthy();

    await i18n.changeLanguage('vi');
    await waitFor(() => expect(applyBtn.textContent).toBe('Đã gửi · đang chờ AI'));
    await i18n.changeLanguage('en');

    // Clicking again while sent-waiting does not fire another resume
    await user.click(applyBtn);
    expect(resume).toHaveBeenCalledTimes(1);

    // Once AI reports LOADED v5, waiting button collapses cleanly into confirmed summary
    statusPayload = makeStatus({
      desiredRevision: 5,
      reportedRevision: 5,
      applicationState: 'LOADED',
    });
    await cache.invalidateQueries();
    expect(await screen.findByTestId('camera-apply-confirmed-badge')).toBeTruthy();
    expect(screen.queryByTestId('camera-sticky-apply-btn')).toBeNull();
    cleanup();

    // Separate uncertain 503 failure releases the synchronous lock and allows retrying identical commandId
    const retryCache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const retryResume = vi
      .fn<NonNullable<CameraSourceClient['resume']>>()
      .mockRejectedValueOnce(new SourceSetupError(503))
      .mockResolvedValue({
        state: 'STARTED',
        commandId: 'ignored',
        sourceRevision: 3,
        currentGenerationId: '33333333-3333-4333-8333-333333333302',
        configurationVersion: 5,
        viewRevision: 2,
        bundleSha256: 'b'.repeat(64),
      });

    render(
      <QueryClientProvider client={retryCache}>
        <CameraApplySavedBar
          apiUrl={API_URL}
          token="test-token"
          siteId={SITE_ID}
          camera={{ id: CAM_ID, siteId: SITE_ID, name: 'Gate Camera', configurationVersion: 5 }}
          setupKey={['double-click-503-retry']}
          canWrite
          alwaysShowWhenSupported
          onUnauthorized={vi.fn()}
          client={{
            hosts: async () => [makeHost('edge-1', 3)],
            probe: vi.fn(),
            resume: retryResume,
          }}
        />
      </QueryClientProvider>,
    );

    const retryApplyBtn = (await screen.findByTestId(
      'camera-sticky-apply-btn',
    )) as HTMLButtonElement;
    act(() => {
      retryApplyBtn.click();
      retryApplyBtn.click();
    });

    await waitFor(() => expect(retryApplyBtn.textContent).toBe('Retry the same request'));
    expect(retryResume).toHaveBeenCalledTimes(1);
    expect(retryApplyBtn.disabled).toBe(false);

    await user.click(retryApplyBtn);
    await waitFor(() => expect(retryResume).toHaveBeenCalledTimes(2));
    expect(retryResume.mock.calls[1]?.[5]).toEqual(retryResume.mock.calls[0]?.[5]);
  });

  it('shows recovery shortcuts instead of Apply (or false Confirmed badge) for view recovery, config REJECTED, and CAMERA_INACTIVE, while preserving Apply for session-recoverable REJECTED (EN/VI)', async () => {
    const user = userEvent.setup();
    const resume = vi.fn<NonNullable<CameraSourceClient['resume']>>();
    const onOpenRegions = vi.fn();
    const onOpenPpe = vi.fn();
    const onOpenSource = vi.fn();

    // 1) Physical LOADED + NEEDS_REVALIDATION: must NOT claim Confirmed or offer blind Apply
    const viewRecoveryCache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const viewRecoveryView = render(
      <QueryClientProvider client={viewRecoveryCache}>
        <CameraApplySavedBar
          apiUrl={API_URL}
          token="test-token"
          siteId={SITE_ID}
          camera={{ id: CAM_ID, siteId: SITE_ID, name: 'Gate Camera', configurationVersion: 5 }}
          setupKey={['view-recovery-physical']}
          canWrite
          alwaysShowWhenSupported
          onOpenRegions={onOpenRegions}
          onUnauthorized={vi.fn()}
          client={{
            hosts: async () => [makeHost('edge-1', 3), makeHost('edge-2', 4)],
            probe: vi.fn(),
            resume,
          }}
          statusContext={{
            setupKey: ['view-recovery-physical'],
            token: 'test-token',
            siteId: SITE_ID,
            enabled: true,
            onUnauthorized: vi.fn(),
            client: {
              getCameraApplicationStatus: async () =>
                makeStatus({
                  applicationState: 'UNCONFIRMED',
                  reportedRevision: null,
                  lastReceiptAt: null,
                  viewValidity: 'NEEDS_REVALIDATION',
                  reasonCode: 'VIEW_UNAVAILABLE',
                }),
            },
          }}
        />
      </QueryClientProvider>,
    );

    const viewGuidance = await screen.findByTestId('camera-apply-view-recovery-guidance');
    expect(viewGuidance.textContent).toMatch(/reference view needs review/i);
    expect(screen.queryByTestId('camera-apply-confirmed-badge')).toBeNull();
    expect(screen.queryByTestId('camera-sticky-apply-btn')).toBeNull();
    expect(screen.queryByTestId('camera-apply-host-details')).toBeNull();
    const openRegionsBtn = screen.getByTestId('camera-apply-open-regions');
    await user.click(openRegionsBtn);
    expect(onOpenRegions).toHaveBeenCalledWith(openRegionsBtn);
    expect(resume).not.toHaveBeenCalled();
    viewRecoveryView.unmount();

    // 2) Active browser uplink LOADED + NEEDS_REVALIDATION even with alwaysShowWhenSupported=false: stays visible with guidance + regions shortcut
    const browserUplinkClient: BrowserCameraUplinkClient = {
      status: vi.fn().mockResolvedValue({
        schemaVersion: '1.0.0',
        supported: true,
        siteId: SITE_ID,
        cameraId: CAM_ID,
        state: 'ACTIVE',
      }),
      start: vi.fn(),
      uploadFrame: vi.fn(),
      stop: vi.fn(),
    };
    const browserRecoveryCache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const browserView = render(
      <QueryClientProvider client={browserRecoveryCache}>
        <CameraApplySavedBar
          apiUrl={API_URL}
          token="test-token"
          siteId={SITE_ID}
          camera={{ id: CAM_ID, siteId: SITE_ID, name: 'Gate Camera', configurationVersion: 5 }}
          setupKey={['view-recovery-browser']}
          canWrite
          alwaysShowWhenSupported={false}
          onOpenRegions={onOpenRegions}
          onUnauthorized={vi.fn()}
          client={{ hosts: async () => [], probe: vi.fn(), resume }}
          browserUplinkClient={browserUplinkClient}
          statusContext={{
            setupKey: ['view-recovery-browser'],
            token: 'test-token',
            siteId: SITE_ID,
            enabled: true,
            onUnauthorized: vi.fn(),
            client: {
              getCameraApplicationStatus: async () =>
                makeStatus({
                  applicationState: 'PENDING',
                  reportedRevision: 4,
                  viewValidity: 'NEEDS_REVALIDATION',
                  reasonCode: 'VIEW_UNAVAILABLE',
                }),
            },
          }}
        />
      </QueryClientProvider>,
    );

    expect(await screen.findByTestId('camera-apply-view-recovery-guidance')).toBeTruthy();
    expect(screen.getByTestId('camera-apply-open-regions')).toBeTruthy();
    expect(screen.getByTestId('camera-sticky-browser-ack-btn')).toBeTruthy();
    expect(screen.queryByTestId('camera-browser-config-confirmed')).toBeNull();
    expect(screen.queryByTestId('camera-sticky-apply-btn')).toBeNull();
    browserView.unmount();

    // 3) Config REJECTED (reasonCode: OTHER): shows alert guidance + regions/PPE/source shortcuts, hides blind Apply
    onOpenRegions.mockReset();
    const rejectedCache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    let rejectedReason: string = 'OTHER';
    render(
      <QueryClientProvider client={rejectedCache}>
        <CameraApplySavedBar
          apiUrl={API_URL}
          token="test-token"
          siteId={SITE_ID}
          camera={{ id: CAM_ID, siteId: SITE_ID, name: 'Gate Camera', configurationVersion: 5 }}
          setupKey={['rejected-guidance']}
          canWrite
          alwaysShowWhenSupported
          onOpenRegions={onOpenRegions}
          onOpenPpe={onOpenPpe}
          onOpenSource={onOpenSource}
          onUnauthorized={vi.fn()}
          client={{ hosts: async () => [makeHost('edge-1', 3)], probe: vi.fn(), resume }}
          statusContext={{
            setupKey: ['rejected-guidance'],
            token: 'test-token',
            siteId: SITE_ID,
            enabled: true,
            onUnauthorized: vi.fn(),
            client: {
              getCameraApplicationStatus: async () =>
                makeStatus({
                  applicationState: 'REJECTED',
                  reportedRevision: 5,
                  reasonCode: rejectedReason,
                }),
            },
          }}
        />
      </QueryClientProvider>,
    );

    const rejectedAlert = await screen.findByTestId('camera-apply-rejected-guidance');
    expect(rejectedAlert.getAttribute('role')).toBe('alert');
    expect(rejectedAlert.textContent).toMatch(/AI could not apply v5/i);
    expect(screen.queryByTestId('camera-sticky-apply-btn')).toBeNull();
    expect(screen.queryByText(/After saving the source/i)).toBeNull();

    await user.click(screen.getByTestId('camera-apply-open-ppe'));
    await user.click(screen.getByTestId('camera-apply-open-source'));
    expect(onOpenPpe).toHaveBeenCalledTimes(1);
    expect(onOpenSource).toHaveBeenCalledTimes(1);

    await i18n.changeLanguage('vi');
    await waitFor(() => {
      expect(screen.getByTestId('camera-apply-rejected-guidance').textContent).toMatch(
        /chưa áp dụng được bản v5/i,
      );
    });
    await i18n.changeLanguage('en');

    // Session-recoverable REJECTED (NO_WORKER_GENERATION) retains Apply alongside guidance
    rejectedReason = 'NO_WORKER_GENERATION';
    await rejectedCache.invalidateQueries();
    expect(await screen.findByTestId('camera-sticky-apply-btn')).toBeTruthy();
    expect(screen.getByTestId('camera-apply-rejected-guidance')).toBeTruthy();
    cleanup();

    // 4) CAMERA_INACTIVE hides Apply button cleanly
    const inactiveCache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={inactiveCache}>
        <CameraApplySavedBar
          apiUrl={API_URL}
          token="test-token"
          siteId={SITE_ID}
          camera={{ id: CAM_ID, siteId: SITE_ID, name: 'Gate Camera', configurationVersion: 5 }}
          setupKey={['inactive-guidance']}
          canWrite
          alwaysShowWhenSupported
          onUnauthorized={vi.fn()}
          client={{ hosts: async () => [makeHost('edge-1', 3)], probe: vi.fn(), resume }}
          statusContext={{
            setupKey: ['inactive-guidance'],
            token: 'test-token',
            siteId: SITE_ID,
            enabled: true,
            onUnauthorized: vi.fn(),
            client: {
              getCameraApplicationStatus: async () =>
                makeStatus({
                  applicationState: 'PENDING',
                  reportedRevision: null,
                  lastReceiptAt: null,
                  reasonCode: 'CAMERA_INACTIVE',
                }),
            },
          }}
        />
      </QueryClientProvider>,
    );

    const inactiveGuidance = await screen.findByTestId('camera-apply-inactive-guidance');
    expect(inactiveGuidance.textContent).toMatch(/disabled in configuration/i);
    expect(screen.queryByTestId('camera-sticky-apply-btn')).toBeNull();
  });

  it('hides multi-host selector during incomplete setup and renders nothing for read-only users', async () => {
    const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const resume = vi.fn<NonNullable<CameraSourceClient['resume']>>();
    const onOpenRegions = vi.fn();
    const onOpenPpe = vi.fn();

    const { rerender } = render(
      <QueryClientProvider client={cache}>
        <CameraApplySavedBar
          apiUrl={API_URL}
          token="test-token"
          siteId={SITE_ID}
          camera={{ id: CAM_ID, siteId: SITE_ID, name: 'Gate Camera', configurationVersion: 2 }}
          setupKey={['unfinished-multihost']}
          canWrite
          alwaysShowWhenSupported
          onOpenRegions={onOpenRegions}
          onOpenPpe={onOpenPpe}
          onUnauthorized={vi.fn()}
          client={{
            hosts: async () => [makeHost('edge-1', 2), makeHost('edge-2', 3)],
            probe: vi.fn(),
            resume,
          }}
          statusContext={{
            setupKey: ['unfinished-multihost'],
            token: 'test-token',
            siteId: SITE_ID,
            enabled: true,
            onUnauthorized: vi.fn(),
            client: {
              getCameraApplicationStatus: async () =>
                makeStatus({
                  desiredRevision: 2,
                  reportedRevision: null,
                  lastReceiptAt: null,
                  applicationState: 'PENDING',
                  reasonCode: 'CONFIGURATION_NOT_ISSUED',
                }),
            },
          }}
        />
      </QueryClientProvider>,
    );

    const guidance = await screen.findByTestId('camera-setup-incomplete-guidance');
    const bar = screen.getByTestId('camera-sticky-apply-bar');
    expect(within(bar).queryByTestId('camera-apply-host-details')).toBeNull();
    expect(within(bar).queryByTestId('camera-sticky-apply-btn')).toBeNull();
    // Guidance copy is separated below the header row rather than inside the action button wrapper
    const regionsBtn = screen.getByTestId('camera-apply-open-regions');
    expect(regionsBtn.parentElement?.contains(guidance)).toBe(false);

    rerender(
      <QueryClientProvider client={cache}>
        <CameraApplySavedBar
          apiUrl={API_URL}
          token="test-token"
          siteId={SITE_ID}
          camera={{ id: CAM_ID, siteId: SITE_ID, name: 'Gate Camera', configurationVersion: 2 }}
          setupKey={['unfinished-multihost']}
          canWrite={false}
          onUnauthorized={vi.fn()}
          client={{ hosts: async () => [makeHost('edge-1', 2)], probe: vi.fn(), resume }}
        />
      </QueryClientProvider>,
    );

    expect(screen.queryByTestId('camera-sticky-apply-bar')).toBeNull();
  });

  it('keeps source connection recovery accessible on registered cameras without Zone/PPE and during VIEW_UNAVAILABLE in physical and browser modes (EN/VI)', async () => {
    const user = userEvent.setup();
    const resume = vi.fn<NonNullable<CameraSourceClient['resume']>>();
    const onOpenSource = vi.fn();
    const onOpenRegions = vi.fn();
    const onOpenPpe = vi.fn();

    // 1) Physical camera with CONFIGURATION_NOT_ISSUED (no Zone/PPE yet): keeps Check camera connection shortcut + honest independent-source copy
    const physicalSetupCache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const physicalSetupView = render(
      <QueryClientProvider client={physicalSetupCache}>
        <CameraApplySavedBar
          apiUrl={API_URL}
          token="test-token"
          siteId={SITE_ID}
          camera={{ id: CAM_ID, siteId: SITE_ID, name: 'Gate Camera', configurationVersion: 2 }}
          setupKey={['no-zone-ppe-physical']}
          canWrite
          alwaysShowWhenSupported
          onOpenSource={onOpenSource}
          onOpenRegions={onOpenRegions}
          onOpenPpe={onOpenPpe}
          onUnauthorized={vi.fn()}
          client={{ hosts: async () => [makeHost('edge-1', 2)], probe: vi.fn(), resume }}
          statusContext={{
            setupKey: ['no-zone-ppe-physical'],
            token: 'test-token',
            siteId: SITE_ID,
            enabled: true,
            onUnauthorized: vi.fn(),
            client: {
              getCameraApplicationStatus: async () =>
                makeStatus({
                  desiredRevision: 2,
                  reportedRevision: null,
                  lastReceiptAt: null,
                  applicationState: 'PENDING',
                  reasonCode: 'CONFIGURATION_NOT_ISSUED',
                }),
            },
          }}
        />
      </QueryClientProvider>,
    );

    const setupGuidance = await screen.findByTestId('camera-setup-incomplete-guidance');
    expect(setupGuidance.textContent).toMatch(/without Zone or PPE setup/i);
    const sourceBtn = screen.getByTestId('camera-apply-open-source');
    await user.click(sourceBtn);
    expect(onOpenSource).toHaveBeenCalledWith(sourceBtn);

    await i18n.changeLanguage('vi');
    expect(screen.getByTestId('camera-setup-incomplete-guidance').textContent).toMatch(
      /không cần thiết lập vùng hay PPE/i,
    );
    expect(screen.getByTestId('camera-apply-open-source').textContent).toBe(
      'Kiểm tra kết nối camera',
    );
    await i18n.changeLanguage('en');
    physicalSetupView.unmount();

    // 2) Physical VIEW_UNAVAILABLE: keeps Check camera connection alongside Open observation regions
    onOpenSource.mockReset();
    const viewUnavailableCache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const viewUnavailableView = render(
      <QueryClientProvider client={viewUnavailableCache}>
        <CameraApplySavedBar
          apiUrl={API_URL}
          token="test-token"
          siteId={SITE_ID}
          camera={{ id: CAM_ID, siteId: SITE_ID, name: 'Gate Camera', configurationVersion: 5 }}
          setupKey={['view-unavailable-source']}
          canWrite
          alwaysShowWhenSupported
          onOpenSource={onOpenSource}
          onOpenRegions={onOpenRegions}
          onUnauthorized={vi.fn()}
          client={{ hosts: async () => [makeHost('edge-1', 3)], probe: vi.fn(), resume }}
          statusContext={{
            setupKey: ['view-unavailable-source'],
            token: 'test-token',
            siteId: SITE_ID,
            enabled: true,
            onUnauthorized: vi.fn(),
            client: {
              getCameraApplicationStatus: async () =>
                makeStatus({
                  applicationState: 'UNCONFIRMED',
                  reportedRevision: null,
                  lastReceiptAt: null,
                  viewValidity: 'UNAVAILABLE',
                  reasonCode: 'VIEW_UNAVAILABLE',
                }),
            },
          }}
        />
      </QueryClientProvider>,
    );

    const viewGuidance = await screen.findByTestId('camera-apply-view-recovery-guidance');
    expect(viewGuidance.textContent).toMatch(
      /If there is no picture, check the camera connection/i,
    );
    const viewSourceBtn = screen.getByTestId('camera-apply-open-source');
    await user.click(viewSourceBtn);
    expect(onOpenSource).toHaveBeenCalledWith(viewSourceBtn);
    expect(screen.getByTestId('camera-apply-open-regions')).toBeTruthy();

    await i18n.changeLanguage('vi');
    expect(screen.getByTestId('camera-apply-view-recovery-guidance').textContent).toMatch(
      /Nếu không có hình, hãy kiểm tra kết nối camera/i,
    );
    await i18n.changeLanguage('en');
    viewUnavailableView.unmount();

    // 3) Browser mode with CONFIGURATION_NOT_ISSUED also exposes Check camera connection when provided
    onOpenSource.mockReset();
    const browserUplinkClient: BrowserCameraUplinkClient = {
      status: vi.fn().mockResolvedValue({
        schemaVersion: '1.0.0',
        supported: true,
        siteId: SITE_ID,
        cameraId: CAM_ID,
        state: 'ACTIVE',
      }),
      start: vi.fn(),
      uploadFrame: vi.fn(),
      stop: vi.fn(),
    };
    const browserSetupCache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={browserSetupCache}>
        <CameraApplySavedBar
          apiUrl={API_URL}
          token="test-token"
          siteId={SITE_ID}
          camera={{ id: CAM_ID, siteId: SITE_ID, name: 'Gate Camera', configurationVersion: 2 }}
          setupKey={['no-zone-ppe-browser']}
          canWrite
          alwaysShowWhenSupported
          onOpenSource={onOpenSource}
          onOpenRegions={onOpenRegions}
          onOpenPpe={onOpenPpe}
          onUnauthorized={vi.fn()}
          client={{ hosts: async () => [], probe: vi.fn(), resume }}
          browserUplinkClient={browserUplinkClient}
          statusContext={{
            setupKey: ['no-zone-ppe-browser'],
            token: 'test-token',
            siteId: SITE_ID,
            enabled: true,
            onUnauthorized: vi.fn(),
            client: {
              getCameraApplicationStatus: async () =>
                makeStatus({
                  desiredRevision: 2,
                  reportedRevision: null,
                  lastReceiptAt: null,
                  applicationState: 'PENDING',
                  reasonCode: 'CONFIGURATION_NOT_ISSUED',
                }),
            },
          }}
        />
      </QueryClientProvider>,
    );

    await screen.findByTestId('camera-setup-incomplete-guidance');
    const browserSourceBtn = screen.getByTestId('camera-apply-open-source');
    await user.click(browserSourceBtn);
    expect(onOpenSource).toHaveBeenCalledWith(browserSourceBtn);
  });

  it('distinguishes CAMERA_UNBOUND from unreachable host, keeps saved camera guidance, and clarifies session-recoverable REJECTED without contradicting Apply (EN/VI)', async () => {
    const resume = vi.fn<NonNullable<CameraSourceClient['resume']>>();

    // 1) All hosts CAMERA_UNBOUND -> shows unbound heading (NOT "processing service unreachable") + keep-record/separate-video hint
    const unboundCache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const unboundView = render(
      <QueryClientProvider client={unboundCache}>
        <CameraApplySavedBar
          apiUrl={API_URL}
          token="test-token"
          siteId={SITE_ID}
          camera={{ id: CAM_ID, siteId: SITE_ID, name: 'Gate Camera', configurationVersion: 5 }}
          setupKey={['host-unbound-distinction']}
          canWrite
          alwaysShowWhenSupported
          onUnauthorized={vi.fn()}
          client={{
            hosts: async () => [
              { id: 'edge-1', label: 'Edge 1', available: false, reason: 'CAMERA_UNBOUND' },
            ],
            probe: vi.fn(),
            resume,
          }}
        />
      </QueryClientProvider>,
    );

    const unboundHint = await screen.findByTestId('camera-host-recovery-hint');
    const hostNotice = unboundHint.closest('[role="status"]');
    expect(hostNotice?.getAttribute('data-host-state')).toBe('unbound');
    expect(hostNotice?.textContent).toMatch(/not connected to a video source yet/i);
    expect(hostNotice?.textContent).not.toMatch(/processing service is currently unreachable/i);
    expect(unboundHint.textContent).toMatch(/Keep this saved camera record/i);
    expect(unboundHint.textContent).toMatch(/separate/i);
    expect(screen.getByTestId('camera-recheck-ai-host').className).toContain('min-h-11');

    await i18n.changeLanguage('vi');
    expect(hostNotice?.textContent).toMatch(/chưa được kết nối với nguồn hình/i);
    expect(screen.getByTestId('camera-host-recovery-hint').textContent).toMatch(
      /Giữ nguyên hồ sơ camera/i,
    );
    expect(screen.getByTestId('camera-host-recovery-hint').textContent).not.toMatch(
      /\bworker\b|\bBackend\b|\bv2\b/i,
    );
    await i18n.changeLanguage('en');
    unboundView.unmount();

    // 2) Session-recoverable REJECTED (NO_WORKER_GENERATION) -> clear session-interrupted guidance (does NOT demand saving changes before clicking Apply)
    const sessionCache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={sessionCache}>
        <CameraApplySavedBar
          apiUrl={API_URL}
          token="test-token"
          siteId={SITE_ID}
          camera={{ id: CAM_ID, siteId: SITE_ID, name: 'Gate Camera', configurationVersion: 5 }}
          setupKey={['session-recoverable-rejected']}
          canWrite
          alwaysShowWhenSupported
          onOpenSource={vi.fn()}
          onUnauthorized={vi.fn()}
          client={{ hosts: async () => [makeHost('edge-1', 3)], probe: vi.fn(), resume }}
          statusContext={{
            setupKey: ['session-recoverable-rejected'],
            token: 'test-token',
            siteId: SITE_ID,
            enabled: true,
            onUnauthorized: vi.fn(),
            client: {
              getCameraApplicationStatus: async () =>
                makeStatus({
                  applicationState: 'REJECTED',
                  reportedRevision: 5,
                  reasonCode: 'NO_WORKER_GENERATION',
                }),
            },
          }}
        />
      </QueryClientProvider>,
    );

    const sessionGuidance = await screen.findByTestId('camera-apply-rejected-guidance');
    expect(sessionGuidance.getAttribute('data-rejected-kind')).toBe('session-recoverable');
    expect(sessionGuidance.textContent).toMatch(/AI session for v5 is unavailable/i);
    expect(sessionGuidance.textContent).toMatch(/separate from AI analysis/i);
    expect(sessionGuidance.textContent).not.toMatch(/save changes before applying/i);
    expect(screen.getByTestId('camera-sticky-apply-btn')).toBeTruthy();

    await i18n.changeLanguage('vi');
    expect(screen.getByTestId('camera-apply-rejected-guidance').textContent).toMatch(
      /Phiên AI cho bản v5 tạm gián đoạn/i,
    );
    expect(screen.getByTestId('camera-apply-rejected-guidance').textContent).not.toMatch(
      /\bworker\b|\bBackend\b|\bv2\b/i,
    );
  });

  it('suppresses duplicate host-unavailable notice when suppressHostUnavailableNotice is true (Connect camera tab) while keeping it when false', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const failingClient: CameraSourceClient = {
      hosts: async () => {
        throw new Error('Hosts unreachable');
      },
      probe: vi.fn(),
      resume: vi.fn(),
    };

    const camera = { id: CAM_ID, siteId: SITE_ID, name: 'North Gate', configurationVersion: 5 };
    const { rerender } = render(
      <QueryClientProvider client={queryClient}>
        <CameraApplySavedBar
          apiUrl={API_URL}
          token="test-token"
          siteId={SITE_ID}
          camera={camera}
          setupKey={['dedup-host-unavailable']}
          canWrite
          suppressHostUnavailableNotice
          onUnauthorized={vi.fn()}
          client={failingClient}
        />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.queryByTestId('camera-recheck-ai-host')).toBeNull();
      expect(screen.queryByTestId('camera-host-recovery-hint')).toBeNull();
    });

    rerender(
      <QueryClientProvider client={queryClient}>
        <CameraApplySavedBar
          apiUrl={API_URL}
          token="test-token"
          siteId={SITE_ID}
          camera={camera}
          setupKey={['dedup-host-unavailable']}
          canWrite
          suppressHostUnavailableNotice={false}
          onUnauthorized={vi.fn()}
          client={failingClient}
        />
      </QueryClientProvider>,
    );

    expect(await screen.findByTestId('camera-recheck-ai-host')).toBeTruthy();
    expect(screen.getByTestId('camera-host-recovery-hint')).toBeTruthy();
  });

  it('suppresses duplicate view-recovery banner when suppressNavDuplicates is true while preserving it when false', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const statusContext = {
      setupKey: ['dedup-nav-view-recovery'],
      token: 'test-token',
      siteId: SITE_ID,
      enabled: true,
      onUnauthorized: vi.fn(),
      client: {
        getCameraApplicationStatus: async () =>
          makeStatus({
            applicationState: 'UNCONFIRMED',
            reportedRevision: null,
            lastReceiptAt: null,
            viewValidity: 'NEEDS_REVALIDATION',
            reasonCode: 'VIEW_UNAVAILABLE',
          }),
      },
    };
    const camera = { id: CAM_ID, siteId: SITE_ID, name: 'North Gate', configurationVersion: 5 };
    const client: CameraSourceClient = {
      hosts: async () => [makeHost('edge-1', 5)],
      probe: vi.fn(),
      resume: vi.fn(),
    };

    const { rerender } = render(
      <QueryClientProvider client={queryClient}>
        <CameraApplySavedBar
          apiUrl={API_URL}
          token="test-token"
          siteId={SITE_ID}
          camera={camera}
          setupKey={['dedup-nav-view-recovery']}
          canWrite
          alwaysShowWhenSupported
          suppressNavDuplicates
          onOpenRegions={vi.fn()}
          onUnauthorized={vi.fn()}
          client={client}
          statusContext={statusContext}
        />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      expect(screen.queryByTestId('camera-apply-view-recovery-guidance')).toBeNull();
    });

    rerender(
      <QueryClientProvider client={queryClient}>
        <CameraApplySavedBar
          apiUrl={API_URL}
          token="test-token"
          siteId={SITE_ID}
          camera={camera}
          setupKey={['dedup-nav-view-recovery']}
          canWrite
          alwaysShowWhenSupported
          suppressNavDuplicates={false}
          onOpenRegions={vi.fn()}
          onUnauthorized={vi.fn()}
          client={client}
          statusContext={statusContext}
        />
      </QueryClientProvider>,
    );

    expect(await screen.findByTestId('camera-apply-view-recovery-guidance')).toBeTruthy();
  });

  it('renders a compact single-line high-contrast bottom dock when docked=true, opens multi-host picker upward, and still surfaces real errors', async () => {
    const user = userEvent.setup();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const resume = vi.fn().mockRejectedValueOnce(new SourceSetupError(503));
    const camera = { id: CAM_ID, siteId: SITE_ID, name: 'North Gate', configurationVersion: 5 };

    render(
      <QueryClientProvider client={queryClient}>
        <CameraApplySavedBar
          apiUrl={API_URL}
          token="test-token"
          siteId={SITE_ID}
          camera={camera}
          setupKey={['docked-apply-bar']}
          canWrite
          docked
          onUnauthorized={vi.fn()}
          client={{
            hosts: async () => [makeHost('edge-1', 5), makeHost('edge-2', 6)],
            probe: vi.fn(),
            resume,
          }}
          statusContext={{
            setupKey: ['docked-apply-bar'],
            token: 'test-token',
            siteId: SITE_ID,
            enabled: true,
            onUnauthorized: vi.fn(),
            client: {
              getCameraApplicationStatus: async () =>
                makeStatus({
                  desiredRevision: 5,
                  reportedRevision: 4,
                  applicationState: 'PENDING',
                  reasonCode: 'DESIRED_CONFIGURATION_PENDING',
                }),
            },
          }}
        />
      </QueryClientProvider>,
    );

    const bar = await screen.findByTestId('camera-sticky-apply-bar');
    expect(bar.getAttribute('data-apply-docked')).toBe('true');
    // Docked pending state omits verbose 2-line explanation paragraph and uses high-contrast primary Apply CTA
    expect(bar.textContent).not.toMatch(/After saving the source, apply this configuration/i);
    const applyBtn = within(bar).getByTestId('camera-sticky-apply-btn');
    expect(applyBtn.className).toContain('bg-[#0F172A]');

    // Multi-host selector popover opens upward above the bottom dock
    const hostDetails = within(bar).getByTestId('camera-apply-host-details') as HTMLDetailsElement;
    const hostPopover = hostDetails.querySelector('div');
    expect(hostPopover?.className).toContain('lg:bottom-full');

    hostDetails.open = true;
    await user.selectOptions(within(hostDetails).getByRole('combobox'), 'edge-1');
    await user.click(applyBtn);

    // Real 503 failure still renders actionable alert inside the bottom dock
    expect(await within(bar).findByRole('alert')).toBeTruthy();
  });
});
