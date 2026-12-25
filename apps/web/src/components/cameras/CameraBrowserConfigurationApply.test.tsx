// @vitest-environment jsdom
import { useEffect } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  BrowserCameraUplinkClient,
  CameraSourceClient,
  SourceHost,
} from '@smartsite/api-client';
import type {
  BrowserCameraUplinkStartResponse,
  BrowserCameraUplinkStatusResponse,
  BrowserCameraUplinkStopResponse,
} from '@smartsite/contracts/browser-camera-uplink';
import type { CameraApplicationStatus } from '@smartsite/contracts/camera-application-status';
import i18n, { LANGUAGE_STORAGE_KEY } from '../../i18n';
import { BrowserCameraCaptureProvider } from './BrowserCameraCaptureProvider';
import { CameraApplySavedBar } from './CameraApplySavedBar';
import { CameraSourceSetupPanel } from './CameraSourceSetupPanel';
import {
  useCameraSourceResumeController,
  type CameraSourceResumeController,
} from './useCameraSourceResumeController';

const API_URL = 'https://api.smartsite.test';
const SITE_ID = '11111111-1111-4111-8111-111111111111';
const CAM_ID = 'ffcf95af-a35e-49b2-bab6-349617ae5e46';
const HOST_ID = 'test-site-laptop-ai';
const LEASE_ID = '99999999-9999-4999-8999-999999999999';
const SAMPLE_JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);

const originalMediaDevices = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');

function makePhysicalHost(sourceRevision = 4): SourceHost {
  return {
    id: HOST_ID,
    label: 'Riverside Laptop AI',
    available: true,
    capabilities: {
      sourceKinds: ['WEBCAM', 'RTSP', 'VIDEO'],
      webcams: [{ id: 'webcam0', label: 'Site USB Camera' }],
      videos: [{ id: 'demo-clip', label: 'Demo clip' }],
      browserCameraSupported: false,
      applySupported: true,
      configurationResumeSupported: true,
      sourceRevision,
    },
  };
}

function makeBrowserStatus(
  state: BrowserCameraUplinkStatusResponse['state'],
  supported = true,
): BrowserCameraUplinkStatusResponse {
  return {
    schemaVersion: '1.0.0',
    supported,
    siteId: SITE_ID,
    cameraId: CAM_ID,
    state,
  };
}

function makeStartResponse(): BrowserCameraUplinkStartResponse {
  return {
    schemaVersion: '1.0.0',
    leaseId: LEASE_ID,
    siteId: SITE_ID,
    cameraId: CAM_ID,
    state: 'ACTIVE',
    leaseExpiresAt: '2026-12-06T10:00:30.000Z',
    recommendedIntervalMs: 5000,
    maxWidth: 640,
    maxHeight: 480,
    maxFrameBytes: 200_000,
  };
}

function makeApplicationStatus(
  overrides: Partial<CameraApplicationStatus> = {},
): CameraApplicationStatus {
  const now = new Date().toISOString();
  return {
    siteId: SITE_ID,
    cameraId: CAM_ID,
    desiredRevision: 7,
    reportedRevision: 6,
    applicationState: 'PENDING',
    viewValidity: 'UNCONFIRMED',
    reasonCode: 'DESIRED_CONFIGURATION_PENDING',
    lastReceiptAt: null,
    observedAt: now,
    ...overrides,
  };
}

function installFakeMediaDevices() {
  const track = {
    stop: vi.fn(),
    getSettings: () => ({ deviceId: 'browser-cam-1' }),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  };
  const stream = {
    getTracks: () => [track],
    getVideoTracks: () => [track],
  };
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  const getUserMedia = vi.fn().mockResolvedValue(stream);
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      getUserMedia,
      enumerateDevices: vi
        .fn()
        .mockResolvedValue([
          { kind: 'videoinput', deviceId: 'browser-cam-1', label: 'Laptop Webcam' },
        ]),
    },
  });
  return { track, stream, getUserMedia };
}

function createFakeUplinkClient(options?: {
  initialState?: BrowserCameraUplinkStatusResponse['state'];
  stopImpl?: BrowserCameraUplinkClient['stop'];
}) {
  let state: BrowserCameraUplinkStatusResponse['state'] = options?.initialState ?? 'IDLE';
  const status = vi.fn<BrowserCameraUplinkClient['status']>(async () => makeBrowserStatus(state));
  const start = vi.fn<BrowserCameraUplinkClient['start']>(async () => {
    state = 'ACTIVE';
    return makeStartResponse();
  });
  const uploadFrame = vi.fn<BrowserCameraUplinkClient['uploadFrame']>(
    async (_api, _tok, _site, _cam, frame) => ({
      schemaVersion: '1.0.0',
      leaseId: LEASE_ID,
      sequence: frame.sequence,
      acceptedAt: new Date().toISOString(),
      leaseExpiresAt: new Date(Date.now() + 30_000).toISOString(),
      width: 640,
      height: 480,
      byteLength: SAMPLE_JPEG.byteLength,
    }),
  );
  const stop = vi.fn<BrowserCameraUplinkClient['stop']>(async (...args) => {
    if (options?.stopImpl) {
      const response = await options.stopImpl(...args);
      state = 'IDLE';
      return response;
    }
    state = 'IDLE';
    return {
      schemaVersion: '1.0.0',
      leaseId: LEASE_ID,
      state: 'STOPPED',
      stoppedAt: new Date().toISOString(),
    } satisfies BrowserCameraUplinkStopResponse;
  });
  return {
    client: { status, start, uploadFrame, stop } satisfies BrowserCameraUplinkClient,
    setState: (next: BrowserCameraUplinkStatusResponse['state']) => {
      state = next;
    },
    spies: { status, start, uploadFrame, stop },
  };
}

const fakeEncoder = vi.fn(async () => ({
  width: 640,
  height: 480,
  jpegBytes: SAMPLE_JPEG,
}));

describe('Browser camera configuration apply lifecycle (no physical resume on browser stream)', () => {
  beforeEach(async () => {
    fakeEncoder.mockClear();
    window.localStorage.setItem(LANGUAGE_STORAGE_KEY, 'en');
    await i18n.changeLanguage('en');
  });

  afterEach(async () => {
    cleanup();
    vi.restoreAllMocks();
    if (originalMediaDevices) {
      Object.defineProperty(navigator, 'mediaDevices', originalMediaDevices);
    } else {
      Reflect.deleteProperty(navigator, 'mediaDevices');
    }
    await i18n.changeLanguage('en');
  });

  it('never dispatches physical source resume while Uploading browser feed, shows honest auto-apply + fresh ACK check in EN/VI, and never infers Applied from Uploading', async () => {
    installFakeMediaDevices();
    const user = userEvent.setup();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const resume = vi.fn<NonNullable<CameraSourceClient['resume']>>();
    const sourceClient: CameraSourceClient = {
      hosts: vi.fn().mockResolvedValue([makePhysicalHost()]),
      probe: vi.fn(),
      resume,
    };
    const uplink = createFakeUplinkClient();
    const openPpe = vi.fn();
    const readSavedPpePolicy = vi.fn(async () => ({
      cameraId: CAM_ID,
      regionId: null,
      policy: null,
      savedRevision: null,
      configurationVersion: 7,
    }));
    let appStatusResponse = makeApplicationStatus({
      applicationState: 'PENDING',
      reportedRevision: 6,
      desiredRevision: 7,
      reasonCode: 'DESIRED_CONFIGURATION_PENDING',
    });
    const getCameraApplicationStatus = vi.fn(async () => appStatusResponse);
    const controllerBox: { current: CameraSourceResumeController | null } = { current: null };

    function WorkspaceHarness({
      showSourcePanel = true,
      alwaysShowWhenSupported = true,
    }: {
      showSourcePanel?: boolean;
      alwaysShowWhenSupported?: boolean;
    }) {
      const camera = {
        id: CAM_ID,
        siteId: SITE_ID,
        name: 'SAMPLE-M01-1206',
        configurationVersion: 7,
        status: 'ACTIVE' as const,
      };
      const controller = useCameraSourceResumeController({
        apiUrl: API_URL,
        token: 'test-token',
        siteId: SITE_ID,
        camera,
        setupKey: ['browser-apply-repro'],
        canWrite: true,
        enabled: true,
        onUnauthorized: vi.fn(),
        client: sourceClient,
        browserUplinkClient: uplink.client,
      });
      controllerBox.current = controller;
      return (
        <div>
          <CameraApplySavedBar
            apiUrl={API_URL}
            token="test-token"
            siteId={SITE_ID}
            camera={camera}
            setupKey={['browser-apply-repro']}
            canWrite
            policyClient={{ readSavedPpePolicy }}
            onOpenRegions={vi.fn()}
            onOpenPpe={openPpe}
            controller={controller}
            alwaysShowWhenSupported={alwaysShowWhenSupported}
            statusContext={{
              setupKey: ['browser-apply-repro'],
              token: 'test-token',
              siteId: SITE_ID,
              enabled: true,
              onUnauthorized: vi.fn(),
              client: { getCameraApplicationStatus },
            }}
            onUnauthorized={vi.fn()}
            client={sourceClient}
          />
          {showSourcePanel && (
            <CameraSourceSetupPanel
              embedded
              apiUrl={API_URL}
              token="test-token"
              siteId={SITE_ID}
              camera={camera}
              setupKey={['browser-apply-repro']}
              canWrite
              resumeController={controller}
              onUnauthorized={vi.fn()}
              client={sourceClient}
              browserUplinkClient={uplink.client}
              browserUplinkFrameEncoder={fakeEncoder}
            />
          )}
        </div>
      );
    }

    const view = render(
      <QueryClientProvider client={queryClient}>
        <BrowserCameraCaptureProvider
          apiUrl={API_URL}
          token="test-token"
          authorizedSiteIds={[SITE_ID]}
          onRevoked={vi.fn()}
        >
          <WorkspaceHarness />
        </BrowserCameraCaptureProvider>
      </QueryClientProvider>,
    );

    // Wait for physical host and browser uplink capability to load
    const browserRadio = await screen.findByRole('radio', { name: /This browser camera/i });
    await user.click(browserRadio);

    // Even before uploading starts, selecting browser stream MUST NOT offer physical resume
    const bar = await screen.findByTestId('camera-sticky-apply-bar');
    expect(within(bar).queryByTestId('camera-sticky-apply-btn')).toBeNull();
    expect(within(bar).queryByRole('button', { name: /Apply saved configuration/i })).toBeNull();
    expect(bar.textContent).toMatch(/Start streaming from this browser/i);

    // Start streaming -> enters Uploading browser feed
    const startBtn = await screen.findByTestId('browser-uplink-start-btn');
    await waitFor(() => expect((startBtn as HTMLButtonElement).disabled).toBe(false));
    await user.click(startBtn);
    await waitFor(() => expect(uplink.spies.uploadFrame).toHaveBeenCalledTimes(1));
    await screen.findByText(/Uploading browser feed/i);

    // Sticky bar stays strictly in browser mode: NO physical Apply button, NO 409 conflict
    expect(within(bar).queryByTestId('camera-sticky-apply-btn')).toBeNull();
    expect(within(bar).queryByTestId('camera-resume-known-conflict')).toBeNull();
    expect(bar.textContent).toMatch(/automatically/i);
    expect(bar.textContent).toMatch(/does not confirm/i);
    expect(bar.textContent).not.toMatch(/confirmation received|applied to this camera/i);

    // Defense-in-depth: direct triggerResume() while in browser mode is blocked
    expect(controllerBox.current?.canResume).toBe(false);
    controllerBox.current?.triggerResume();
    expect(resume).not.toHaveBeenCalled();

    // Clicking Check configuration status triggers a fresh application-status check without calling physical resume
    const callsBeforeCheck = getCameraApplicationStatus.mock.calls.length;
    const checkBtn = await within(bar).findByTestId('camera-sticky-browser-ack-btn');
    await user.click(checkBtn);
    await waitFor(() =>
      expect(getCameraApplicationStatus.mock.calls.length).toBeGreaterThan(callsBeforeCheck),
    );
    expect(resume).not.toHaveBeenCalled();
    expect(screen.queryByTestId('camera-resume-known-conflict')).toBeNull();
    const ackStatus = await within(bar).findByTestId('camera-browser-ack-status');
    expect(ackStatus.textContent).toMatch(/does not confirm/i);

    // Vietnamese parity while uploading & checking
    await i18n.changeLanguage('vi');
    await waitFor(() => {
      expect(bar.textContent).toMatch(/tự áp dụng/i);
      expect(bar.textContent).toMatch(/Đang kiểm tra trạng thái AI/i);
      expect(bar.textContent).not.toMatch(/Đang gửi hình chưa tự chứng minh/i);
      expect(within(bar).getByTestId('camera-sticky-browser-ack-btn').textContent).toMatch(
        /Kiểm tra trạng thái cấu hình/i,
      );
    });
    await i18n.changeLanguage('en');

    // Switching away from Source tab (e.g. to Regions/PPE) keeps browser mode active on sticky bar,
    // and returning to Source tab keeps This browser camera selected instead of snapping back to WEBCAM
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <BrowserCameraCaptureProvider
          apiUrl={API_URL}
          token="test-token"
          authorizedSiteIds={[SITE_ID]}
          onRevoked={vi.fn()}
        >
          <WorkspaceHarness showSourcePanel={false} alwaysShowWhenSupported={false} />
        </BrowserCameraCaptureProvider>
      </QueryClientProvider>,
    );
    expect(screen.queryByTestId('camera-sticky-apply-btn')).toBeNull();
    expect(screen.getByTestId('camera-sticky-browser-ack-btn')).toBeTruthy();
    expect(uplink.spies.stop).not.toHaveBeenCalled();

    view.rerender(
      <QueryClientProvider client={queryClient}>
        <BrowserCameraCaptureProvider
          apiUrl={API_URL}
          token="test-token"
          authorizedSiteIds={[SITE_ID]}
          onRevoked={vi.fn()}
        >
          <WorkspaceHarness showSourcePanel={true} alwaysShowWhenSupported={true} />
        </BrowserCameraCaptureProvider>
      </QueryClientProvider>,
    );
    const remountedBrowserRadio = (await screen.findByRole('radio', {
      name: /This browser camera/i,
    })) as HTMLInputElement;
    expect(remountedBrowserRadio.checked).toBe(true);
    expect(screen.queryByTestId('camera-sticky-apply-btn')).toBeNull();
    expect(uplink.spies.stop).not.toHaveBeenCalled();

    expect(readSavedPpePolicy).not.toHaveBeenCalled();
    appStatusResponse = makeApplicationStatus({
      applicationState: 'UNCONFIRMED',
      reportedRevision: null,
      reasonCode: 'NO_WORKER_GENERATION',
      viewValidity: 'UNAVAILABLE',
    });
    await user.click(screen.getByTestId('camera-sticky-browser-ack-btn'));
    await within(bar).findByText(/capture a reference image/i);
    expect(within(bar).getByTestId('camera-apply-open-regions').hasAttribute('disabled')).toBe(
      false,
    );
    expect(readSavedPpePolicy).not.toHaveBeenCalled();
    appStatusResponse = { ...appStatusResponse, viewValidity: 'UNCONFIRMED' };
    await queryClient.invalidateQueries({ queryKey: ['browser-apply-repro'] });
    await within(bar).findByText(/Initialize PPE/i);
    expect(within(bar).queryByTestId('camera-browser-ack-status')).toBeNull();
    await user.click(within(bar).getByTestId('camera-apply-open-ppe'));
    expect(openPpe).toHaveBeenCalledTimes(1);
    expect(resume).not.toHaveBeenCalled();
    appStatusResponse = makeApplicationStatus();
    await queryClient.invalidateQueries({ queryKey: ['browser-apply-repro'] });
    await within(bar).findByTestId('camera-sticky-browser-ack-btn');
    // Only once Backend returns fresh LOADED for desiredRevision=7 does confirmation appear
    const nowIso = new Date().toISOString();
    appStatusResponse = makeApplicationStatus({
      applicationState: 'LOADED',
      desiredRevision: 7,
      reportedRevision: 7,
      reasonCode: null,
      lastReceiptAt: nowIso,
      observedAt: nowIso,
    });
    await user.click(screen.getByTestId('camera-sticky-browser-ack-btn'));
    expect(uplink.spies.stop).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(screen.getByTestId('camera-sticky-apply-bar').textContent).toMatch(
        /confirmation received/i,
      );
    });
    expect(resume).not.toHaveBeenCalled();

    // On non-Source tabs (alwaysShowWhenSupported=false), bar hides cleanly once LOADED is verified
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <BrowserCameraCaptureProvider
          apiUrl={API_URL}
          token="test-token"
          authorizedSiteIds={[SITE_ID]}
          onRevoked={vi.fn()}
        >
          <WorkspaceHarness showSourcePanel={false} alwaysShowWhenSupported={false} />
        </BrowserCameraCaptureProvider>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(screen.queryByTestId('camera-sticky-apply-bar')).toBeNull());
  });

  it('blocks physical resume while browser stream is stopping on switch to RTSP, then restores physical resume to test-site-laptop-ai once stopped', async () => {
    installFakeMediaDevices();
    const user = userEvent.setup();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const resume = vi.fn<NonNullable<CameraSourceClient['resume']>>().mockResolvedValue({
      state: 'STARTED',
      commandId: 'ignored',
      sourceRevision: 4,
      currentGenerationId: '33333333-3333-4333-8333-333333333301',
      configurationVersion: 7,
      viewRevision: 2,
      bundleSha256: 'a'.repeat(64),
    });
    const sourceClient: CameraSourceClient = {
      hosts: vi.fn().mockResolvedValue([makePhysicalHost(4)]),
      probe: vi.fn(),
      resume,
    };

    let resolveStop!: (value: BrowserCameraUplinkStopResponse) => void;
    const uplink = createFakeUplinkClient({
      stopImpl: () =>
        new Promise<BrowserCameraUplinkStopResponse>((resolve) => {
          resolveStop = resolve;
        }),
    });

    function SwitchHarness() {
      const camera = {
        id: CAM_ID,
        siteId: SITE_ID,
        name: 'SAMPLE-M01-1206',
        configurationVersion: 7,
        status: 'ACTIVE' as const,
      };
      const controller = useCameraSourceResumeController({
        apiUrl: API_URL,
        token: 'test-token',
        siteId: SITE_ID,
        camera,
        setupKey: ['switch-browser-to-rtsp'],
        canWrite: true,
        enabled: true,
        onUnauthorized: vi.fn(),
        client: sourceClient,
        browserUplinkClient: uplink.client,
      });
      return (
        <div>
          <CameraApplySavedBar
            apiUrl={API_URL}
            token="test-token"
            siteId={SITE_ID}
            camera={camera}
            setupKey={['switch-browser-to-rtsp']}
            canWrite
            controller={controller}
            alwaysShowWhenSupported
            onUnauthorized={vi.fn()}
            client={sourceClient}
          />
          <CameraSourceSetupPanel
            embedded
            apiUrl={API_URL}
            token="test-token"
            siteId={SITE_ID}
            camera={camera}
            setupKey={['switch-browser-to-rtsp']}
            canWrite
            resumeController={controller}
            onUnauthorized={vi.fn()}
            client={sourceClient}
            browserUplinkClient={uplink.client}
            browserUplinkFrameEncoder={fakeEncoder}
          />
        </div>
      );
    }

    render(
      <QueryClientProvider client={queryClient}>
        <BrowserCameraCaptureProvider
          apiUrl={API_URL}
          token="test-token"
          authorizedSiteIds={[SITE_ID]}
          onRevoked={vi.fn()}
        >
          <SwitchHarness />
        </BrowserCameraCaptureProvider>
      </QueryClientProvider>,
    );

    // Start browser upload first
    await user.click(await screen.findByRole('radio', { name: /This browser camera/i }));
    const startBtn = await screen.findByTestId('browser-uplink-start-btn');
    await waitFor(() => expect((startBtn as HTMLButtonElement).disabled).toBe(false));
    await user.click(startBtn);
    await waitFor(() => expect(uplink.spies.uploadFrame).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId('camera-sticky-apply-btn')).toBeNull();

    // Switch source to IP camera / RTSP -> triggers stop('SOURCE_SWITCHED')
    await user.click(screen.getByRole('radio', { name: /IP camera \/ RTSP/i }));
    await waitFor(() => expect(uplink.spies.stop).toHaveBeenCalledTimes(1));
    expect(uplink.spies.stop).toHaveBeenCalledWith(
      API_URL,
      'test-token',
      SITE_ID,
      CAM_ID,
      { leaseId: LEASE_ID, reason: 'SOURCE_SWITCHED' },
      { keepalive: false },
    );

    // While stopping is in-flight, physical Apply button MUST NOT be active yet
    expect(screen.queryByTestId('camera-sticky-apply-btn')).toBeNull();
    expect(screen.getByTestId('camera-sticky-apply-bar').textContent).toMatch(/Stopping/i);
    expect(resume).not.toHaveBeenCalled();

    // Complete browser stop -> physical Apply saved configuration returns and dispatches physical resume cleanly
    resolveStop({
      schemaVersion: '1.0.0',
      leaseId: LEASE_ID,
      state: 'STOPPED',
      stoppedAt: new Date().toISOString(),
    });

    const physicalApplyBtn = await screen.findByTestId('camera-sticky-apply-btn');
    await waitFor(() => expect((physicalApplyBtn as HTMLButtonElement).disabled).toBe(false));
    await user.click(physicalApplyBtn);

    await waitFor(() => expect(resume).toHaveBeenCalledTimes(1));
    expect(resume.mock.calls[0]?.[4]).toBe(HOST_ID);
    expect(resume.mock.calls[0]?.[5]).toMatchObject({
      expectedRevision: 4,
      expectedConfigurationVersion: 7,
    });
  });

  it('protects standalone CameraSourceSetupPanel and preserves incomplete setup guidance (CONFIGURATION_NOT_ISSUED) during browser upload', async () => {
    installFakeMediaDevices();
    const user = userEvent.setup();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const resume = vi.fn<NonNullable<CameraSourceClient['resume']>>();
    const sourceClient: CameraSourceClient = {
      hosts: vi.fn().mockResolvedValue([makePhysicalHost()]),
      probe: vi.fn(),
      resume,
    };
    const uplink = createFakeUplinkClient();

    // 1) Standalone CameraSourceSetupPanel hides physical resume card in browser mode and provides browser ACK check
    const appStatusKey = ['standalone-browser', SITE_ID, 'application-status', CAM_ID, 7];
    queryClient.setQueryData(appStatusKey, { pending: true });

    const view = render(
      <QueryClientProvider client={queryClient}>
        <CameraSourceSetupPanel
          apiUrl={API_URL}
          token="test-token"
          siteId={SITE_ID}
          camera={{
            id: CAM_ID,
            name: 'SAMPLE-M01-1206',
            configurationVersion: 7,
            status: 'ACTIVE',
          }}
          setupKey={['standalone-browser']}
          canWrite
          onUnauthorized={vi.fn()}
          client={sourceClient}
          browserUplinkClient={uplink.client}
          browserUplinkFrameEncoder={fakeEncoder}
        />
      </QueryClientProvider>,
    );

    // Default WEBCAM shows physical resume card
    expect(await screen.findByTestId('camera-source-resume-card')).toBeTruthy();

    // Switching to This browser camera hides physical resume card immediately
    await user.click(screen.getByRole('radio', { name: /This browser camera/i }));
    expect(screen.queryByTestId('camera-source-resume-card')).toBeNull();
    expect(screen.queryByRole('button', { name: /Apply saved configuration/i })).toBeNull();

    // Start browser upload -> standalone browser config card appears with Check configuration status (no physical resume)
    const startBtn = await screen.findByTestId('browser-uplink-start-btn');
    await waitFor(() => expect((startBtn as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(startBtn);
    await waitFor(() => expect(uplink.spies.uploadFrame).toHaveBeenCalledTimes(1));

    const browserCheckBtn = await screen.findByTestId('camera-source-browser-ack-btn');
    await user.click(browserCheckBtn);
    await screen.findByTestId('camera-browser-ack-status');
    await waitFor(() => expect(queryClient.getQueryState(appStatusKey)?.isInvalidated).toBe(true));
    expect(resume).not.toHaveBeenCalled();

    view.unmount();

    // 2) CONFIGURATION_NOT_ISSUED with active browser uplink still shows incomplete setup guidance
    const setupCache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const activeUplink = createFakeUplinkClient({ initialState: 'ACTIVE' });
    render(
      <QueryClientProvider client={setupCache}>
        <CameraApplySavedBar
          apiUrl={API_URL}
          token="test-token"
          siteId={SITE_ID}
          camera={{ id: CAM_ID, siteId: SITE_ID, name: 'SAMPLE-M01-1206', configurationVersion: 1 }}
          setupKey={['unfinished-browser']}
          canWrite
          alwaysShowWhenSupported
          onUnauthorized={vi.fn()}
          client={sourceClient}
          browserUplinkClient={activeUplink.client}
          statusContext={{
            setupKey: ['unfinished-browser'],
            token: 'test-token',
            siteId: SITE_ID,
            enabled: true,
            onUnauthorized: vi.fn(),
            client: {
              getCameraApplicationStatus: async () =>
                makeApplicationStatus({
                  desiredRevision: 1,
                  reportedRevision: null,
                  applicationState: 'PENDING',
                  reasonCode: 'CONFIGURATION_NOT_ISSUED',
                }),
            },
          }}
        />
      </QueryClientProvider>,
    );

    const guidance = await screen.findByTestId('camera-setup-incomplete-guidance');
    expect(guidance.textContent).toMatch(/Complete monitoring areas and PPE/i);
    expect(screen.queryByTestId('camera-sticky-apply-btn')).toBeNull();
    expect(screen.queryByTestId('camera-sticky-browser-ack-btn')).toBeNull();
    expect(resume).not.toHaveBeenCalled();
  });

  it('supports browser ACK checking without any physical host, honors server-active browser uplink without CameraSourceSetupPanel, and never invalidates configuration-reference', async () => {
    const user = userEvent.setup();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const resume = vi.fn<NonNullable<CameraSourceClient['resume']>>();
    const refImageKey = ['server-active-browser', SITE_ID, 'configuration-reference', CAM_ID];
    queryClient.setQueryData(refImageKey, { imageUrl: 'blob:keep-stable' });

    const uplink = createFakeUplinkClient({ initialState: 'ACTIVE' });
    const getCameraApplicationStatus = vi.fn(async () =>
      makeApplicationStatus({
        desiredRevision: 7,
        reportedRevision: null,
        applicationState: 'PENDING',
        reasonCode: 'NO_APPLICATION_RECEIPT',
      }),
    );

    // 1) Zero physical hosts + active browser stream -> bar still renders Check configuration status
    const zeroHostView = render(
      <QueryClientProvider client={queryClient}>
        <CameraApplySavedBar
          apiUrl={API_URL}
          token="test-token"
          siteId={SITE_ID}
          camera={{ id: CAM_ID, siteId: SITE_ID, name: 'SAMPLE-M01-1206', configurationVersion: 7 }}
          setupKey={['server-active-browser']}
          canWrite
          alwaysShowWhenSupported
          onUnauthorized={vi.fn()}
          client={{ hosts: async () => [], probe: vi.fn() }}
          browserUplinkClient={uplink.client}
          statusContext={{
            setupKey: ['server-active-browser'],
            token: 'test-token',
            siteId: SITE_ID,
            enabled: true,
            onUnauthorized: vi.fn(),
            client: { getCameraApplicationStatus },
          }}
        />
      </QueryClientProvider>,
    );

    const checkBtn = await screen.findByTestId('camera-sticky-browser-ack-btn');
    expect(screen.queryByTestId('camera-sticky-apply-btn')).toBeNull();
    const callsBefore = getCameraApplicationStatus.mock.calls.length;
    await user.click(checkBtn);
    await waitFor(() =>
      expect(getCameraApplicationStatus.mock.calls.length).toBeGreaterThan(callsBefore),
    );
    expect(queryClient.getQueryState(refImageKey)?.isInvalidated).toBe(false);
    zeroHostView.unmount();

    // 2) Physical host exists + server reports ACTIVE browser uplink (e.g. another tab) -> blocks physical resume until server becomes IDLE
    const physicalCache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const sharedUplink = createFakeUplinkClient({ initialState: 'ACTIVE' });
    render(
      <QueryClientProvider client={physicalCache}>
        <CameraApplySavedBar
          apiUrl={API_URL}
          token="test-token"
          siteId={SITE_ID}
          camera={{ id: CAM_ID, siteId: SITE_ID, name: 'SAMPLE-M01-1206', configurationVersion: 7 }}
          setupKey={['other-tab-active']}
          canWrite
          alwaysShowWhenSupported
          onUnauthorized={vi.fn()}
          client={{ hosts: async () => [makePhysicalHost()], probe: vi.fn(), resume }}
          browserUplinkClient={sharedUplink.client}
        />
      </QueryClientProvider>,
    );

    const otherTabCheckBtn = await screen.findByTestId('camera-sticky-browser-ack-btn');
    expect(screen.queryByTestId('camera-sticky-apply-btn')).toBeNull();

    // Once the other tab stops streaming and status refreshes to IDLE, physical resume unlocks cleanly
    sharedUplink.setState('IDLE');
    await user.click(otherTabCheckBtn);
    expect(await screen.findByTestId('camera-sticky-apply-btn')).toBeTruthy();
    expect(resume).not.toHaveBeenCalled();
  });

  it('P1-3: checkBrowserAck uses cancelRefetch:false so slow 3-8s application-status is never aborted every 2s, avoids duplicate status poll when provider already polls, and excludes progress query from broad site invalidation', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    try {
      installFakeMediaDevices();
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const sourceClient: CameraSourceClient = {
        hosts: vi.fn().mockResolvedValue([makePhysicalHost()]),
        probe: vi.fn(),
        resume: vi.fn(),
      };

      const statusSignals: AbortSignal[] = [];
      let statusPhase: 'init' | 'slow-progress' = 'init';
      const pendingStatusResolvers: Array<(v: BrowserCameraUplinkStatusResponse) => void> = [];
      const uplinkClient: BrowserCameraUplinkClient = {
        status: vi.fn().mockImplementation(async (_api, _tok, _site, _cam, signal) => {
          statusSignals.push(signal);
          if (statusPhase === 'init') return makeBrowserStatus('IDLE');
          return new Promise<BrowserCameraUplinkStatusResponse>((resolve, reject) => {
            signal.addEventListener('abort', () =>
              reject(new DOMException('Aborted', 'AbortError')),
            );
            pendingStatusResolvers.push(resolve);
          });
        }),
        start: vi.fn().mockResolvedValue(makeStartResponse()),
        uploadFrame: vi.fn().mockResolvedValue({
          schemaVersion: '1.0.0',
          leaseId: LEASE_ID,
          sequence: 1,
          acceptedAt: new Date().toISOString(),
          leaseExpiresAt: new Date(Date.now() + 30_000).toISOString(),
          width: 640,
          height: 480,
          byteLength: SAMPLE_JPEG.byteLength,
        }),
        stop: vi.fn().mockResolvedValue({
          schemaVersion: '1.0.0',
          leaseId: LEASE_ID,
          state: 'STOPPED',
          stoppedAt: new Date().toISOString(),
        }),
      };

      const appStatusSignals: AbortSignal[] = [];
      let appStatusPhase: 'init' | 'slow-ack' = 'init';
      const getCameraApplicationStatus = vi.fn(
        async (_tok, _site, _cam, opts?: { signal?: AbortSignal }) => {
          if (opts?.signal) appStatusSignals.push(opts.signal);
          if (appStatusPhase === 'init') return makeApplicationStatus();
          return new Promise<CameraApplicationStatus>((_resolve, reject) => {
            opts?.signal?.addEventListener('abort', () =>
              reject(new DOMException('Aborted', 'AbortError')),
            );
          });
        },
      );

      function SlowAckHarness() {
        const camera = {
          id: CAM_ID,
          siteId: SITE_ID,
          name: 'SAMPLE-M01-1206',
          configurationVersion: 7,
          status: 'ACTIVE' as const,
        };
        const controller = useCameraSourceResumeController({
          apiUrl: API_URL,
          token: 'test-token',
          siteId: SITE_ID,
          camera,
          setupKey: ['p1-3-slow-ack'],
          canWrite: true,
          enabled: true,
          onUnauthorized: vi.fn(),
          client: sourceClient,
          browserUplinkClient: uplinkClient,
        });
        return (
          <div>
            <CameraApplySavedBar
              apiUrl={API_URL}
              token="test-token"
              siteId={SITE_ID}
              camera={camera}
              setupKey={['p1-3-slow-ack']}
              canWrite
              controller={controller}
              alwaysShowWhenSupported
              statusContext={{
                setupKey: ['p1-3-slow-ack'],
                token: 'test-token',
                siteId: SITE_ID,
                enabled: true,
                onUnauthorized: vi.fn(),
                client: { getCameraApplicationStatus },
              }}
              onUnauthorized={vi.fn()}
              client={sourceClient}
            />
            <CameraSourceSetupPanel
              embedded
              apiUrl={API_URL}
              token="test-token"
              siteId={SITE_ID}
              camera={camera}
              setupKey={['p1-3-slow-ack']}
              canWrite
              resumeController={controller}
              onUnauthorized={vi.fn()}
              client={sourceClient}
              browserUplinkClient={uplinkClient}
              browserUplinkFrameEncoder={fakeEncoder}
            />
          </div>
        );
      }

      const view = render(
        <QueryClientProvider client={queryClient}>
          <BrowserCameraCaptureProvider
            apiUrl={API_URL}
            token="test-token"
            authorizedSiteIds={[SITE_ID]}
            onRevoked={vi.fn()}
          >
            <SlowAckHarness />
          </BrowserCameraCaptureProvider>
        </QueryClientProvider>,
      );

      await act(async () => {
        await vi.advanceTimersByTimeAsync(50);
      });
      const initialStatusCalls = (uplinkClient.status as ReturnType<typeof vi.fn>).mock.calls
        .length;

      // Switch to slow cold-start mode and start browser streaming
      statusPhase = 'slow-progress';
      appStatusPhase = 'slow-ack';
      fireEvent.click(screen.getByRole('radio', { name: /This browser camera/i }));
      fireEvent.click(screen.getByTestId('browser-uplink-start-btn'));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(50);
      });
      // Exactly ONE slow progress status poll started by BrowserCameraCaptureProvider
      expect(uplinkClient.status).toHaveBeenCalledTimes(initialStatusCalls + 1);
      const progressSignal = statusSignals[statusSignals.length - 1];
      expect(progressSignal?.aborted).toBe(false);

      // Click Check configuration status while both status & application-status take >5s
      fireEvent.click(screen.getByTestId('camera-sticky-browser-ack-btn'));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(50);
      });
      const slowAckSignal = appStatusSignals[appStatusSignals.length - 1];
      expect(slowAckSignal?.aborted).toBe(false);

      // Advance 5s (passing two 2s checkBrowserAck ticks):
      // 1) Slow application-status MUST NOT be aborted every 2s (cancelRefetch: false)
      // 2) Provider's slow status poll MUST NOT be aborted or duplicated by camera-browser-uplink-status
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000);
      });
      expect(slowAckSignal?.aborted).toBe(false);
      expect(progressSignal?.aborted).toBe(false);
      expect(uplinkClient.status).toHaveBeenCalledTimes(initialStatusCalls + 1);
      view.unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('offers direct browser-mode next-action shortcuts for idle source connection and unfinished setup without issuing physical resume (EN/VI)', async () => {
    const user = userEvent.setup();
    const onOpenSource = vi.fn();
    const onOpenRegions = vi.fn();
    const onOpenPpe = vi.fn();
    const resume = vi.fn<NonNullable<CameraSourceClient['resume']>>();
    const sourceClient: CameraSourceClient = {
      hosts: vi.fn().mockResolvedValue([]),
      probe: vi.fn(),
      resume,
    };

    // 1) Idle browser camera viewed from another tab -> offers Check camera connection shortcut + honest diff badge
    const idleCache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const idleUplink = createFakeUplinkClient({ initialState: 'IDLE' });
    function IdleBrowserFromOtherTabHarness() {
      const camera = {
        id: CAM_ID,
        siteId: SITE_ID,
        name: 'SAMPLE-M01-1206',
        configurationVersion: 7,
      };
      const controller = useCameraSourceResumeController({
        apiUrl: API_URL,
        token: 'test-token',
        siteId: SITE_ID,
        camera,
        setupKey: ['browser-idle-open-source'],
        canWrite: true,
        enabled: true,
        onUnauthorized: vi.fn(),
        client: sourceClient,
        browserUplinkClient: idleUplink.client,
      });
      const { syncBrowserState } = controller;
      useEffect(() => {
        syncBrowserState({
          selectedSourceKind: 'BROWSER',
          browserPhase: 'idle',
          browserUplinkSupported: true,
          browserUplinkServerActive: false,
        });
      }, [syncBrowserState]);
      return (
        <CameraApplySavedBar
          apiUrl={API_URL}
          token="test-token"
          siteId={SITE_ID}
          camera={camera}
          setupKey={['browser-idle-open-source']}
          canWrite
          controller={controller}
          alwaysShowWhenSupported
          onOpenSource={onOpenSource}
          onUnauthorized={vi.fn()}
          client={sourceClient}
          browserUplinkClient={idleUplink.client}
          statusContext={{
            setupKey: ['browser-idle-open-source'],
            token: 'test-token',
            siteId: SITE_ID,
            enabled: true,
            onUnauthorized: vi.fn(),
            client: {
              getCameraApplicationStatus: async () => {
                const nowIso = new Date().toISOString();
                return makeApplicationStatus({
                  desiredRevision: 7,
                  reportedRevision: 6,
                  applicationState: 'PENDING',
                  reasonCode: 'DESIRED_CONFIGURATION_PENDING',
                  lastReceiptAt: nowIso,
                  observedAt: nowIso,
                });
              },
            },
          }}
        />
      );
    }

    const idleView = render(
      <QueryClientProvider client={idleCache}>
        <IdleBrowserFromOtherTabHarness />
      </QueryClientProvider>,
    );

    const diffBadge = await screen.findByTestId('camera-apply-saved-vs-reported');
    expect(diffBadge.textContent).toBe('AI last reported v6');
    const openSourceBtn = await screen.findByTestId('camera-apply-open-source');
    expect(openSourceBtn.textContent).toBe('Check camera connection');
    await user.click(openSourceBtn);
    expect(onOpenSource).toHaveBeenCalledWith(openSourceBtn);
    expect(resume).not.toHaveBeenCalled();

    await i18n.changeLanguage('vi');
    await waitFor(() => {
      expect(screen.getByTestId('camera-apply-open-source').textContent).toBe(
        'Kiểm tra kết nối camera',
      );
    });
    await i18n.changeLanguage('en');
    idleView.unmount();

    // 2) Active browser camera with CONFIGURATION_NOT_ISSUED -> offers Regions and PPE shortcuts
    const setupCache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const activeUplink = createFakeUplinkClient({ initialState: 'ACTIVE' });
    render(
      <QueryClientProvider client={setupCache}>
        <CameraApplySavedBar
          apiUrl={API_URL}
          token="test-token"
          siteId={SITE_ID}
          camera={{ id: CAM_ID, siteId: SITE_ID, name: 'SAMPLE-M01-1206', configurationVersion: 1 }}
          setupKey={['browser-unfinished-actions']}
          canWrite
          alwaysShowWhenSupported
          onOpenRegions={onOpenRegions}
          onOpenPpe={onOpenPpe}
          onUnauthorized={vi.fn()}
          client={sourceClient}
          browserUplinkClient={activeUplink.client}
          statusContext={{
            setupKey: ['browser-unfinished-actions'],
            token: 'test-token',
            siteId: SITE_ID,
            enabled: true,
            onUnauthorized: vi.fn(),
            client: {
              getCameraApplicationStatus: async () =>
                makeApplicationStatus({
                  desiredRevision: 1,
                  reportedRevision: null,
                  applicationState: 'PENDING',
                  reasonCode: 'CONFIGURATION_NOT_ISSUED',
                }),
            },
          }}
        />
      </QueryClientProvider>,
    );

    const openRegionsBtn = await screen.findByTestId('camera-apply-open-regions');
    const openPpeBtn = screen.getByTestId('camera-apply-open-ppe');
    await user.click(openRegionsBtn);
    await user.click(openPpeBtn);
    expect(onOpenRegions).toHaveBeenCalledWith(openRegionsBtn);
    expect(onOpenPpe).toHaveBeenCalledWith(openPpeBtn);
    expect(resume).not.toHaveBeenCalled();
  });
});
