// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  BrowserCameraUplinkClient,
  CameraSourceClient,
  SmartSiteManagementClient,
  SourceHost,
} from '@smartsite/api-client';
import type { BrowserCameraUplinkStatusResponse } from '@smartsite/contracts/browser-camera-uplink';
import type { CameraApplicationStatus } from '@smartsite/contracts/camera-application-status';
import type {
  CameraResponse,
  Page,
  RegionResponse,
  SiteResponse,
  ZoneResponse,
} from '@smartsite/contracts/management';
import i18n from '../../i18n';
import type { SharedSession } from '../../types/shared-session';
import { CameraApplySavedBar } from './CameraApplySavedBar';
import { CameraRegistrationDialog } from './CameraRegistrationDialog';
import { CameraSetupView } from './CameraSetupView';
import { CameraSourceSetupPanel } from './CameraSourceSetupPanel';

const mockUseManagementClient = vi.fn();
const mockCameraSourceHosts = vi.fn<CameraSourceClient['hosts']>();
const mockBrowserUplinkStatus = vi.fn<BrowserCameraUplinkClient['status']>();

vi.mock('../../features/auth/auth-session', () => ({
  useManagementClient: (apiUrl: string) => mockUseManagementClient(apiUrl),
}));

vi.mock('@smartsite/api-client', async () => {
  const actual =
    await vi.importActual<typeof import('@smartsite/api-client')>('@smartsite/api-client');
  return {
    ...actual,
    cameraSourceClient: {
      ...actual.cameraSourceClient,
      hosts: (...args: Parameters<CameraSourceClient['hosts']>) => mockCameraSourceHosts(...args),
    },
    browserCameraUplinkClient: {
      ...actual.browserCameraUplinkClient,
      status: (...args: Parameters<BrowserCameraUplinkClient['status']>) =>
        mockBrowserUplinkStatus(...args),
    },
  };
});

const API_URL = 'https://api.smartsite.local';
const SITE_A_ID = '11111111-1111-4111-8111-111111111111';
const SITE_B_ID = '22222222-2222-4222-8222-222222222222';
const CAM_EXISTING_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CAM_NEW_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

const CAM_EXISTING: CameraResponse = {
  type: 'ZONE',
  gateId: null,
  id: CAM_EXISTING_ID,
  siteId: SITE_A_ID,
  code: 'CAM-01',
  name: 'Existing Entrance Camera',
  externalId: 'cam-existing-01',
  status: 'ACTIVE',
  configurationVersion: 2,
  createdAt: '2026-03-01T00:00:00.000Z',
};

function makeBrowserStatus(
  siteId: string,
  cameraId: string,
  supported: boolean,
): BrowserCameraUplinkStatusResponse {
  return {
    schemaVersion: '1.0.0',
    supported,
    siteId,
    cameraId,
    state: 'IDLE',
    activeLeaseId: null,
    ownedByCurrentUser: false,
    lastSequence: null,
    lastFrameCapturedAt: null,
    leaseExpiresAt: null,
    width: null,
    height: null,
  };
}

function makeSession(): SharedSession {
  return {
    accessToken: 'token-mgr',
    sessionScope: 'mgr-scope',
    onSignOut: vi.fn(),
    user: {
      id: 'user-mgr-1',
      displayName: 'Site Manager',
      mustChangePassword: false,
      roleAssignments: [
        { role: 'SITE_MANAGER', siteId: SITE_A_ID },
        { role: 'SITE_MANAGER', siteId: SITE_B_ID },
      ],
    },
  };
}

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location-probe">{`${location.pathname}${location.search}`}</div>;
}

describe('New camera registration and hostless source setup flow', () => {
  let queryClient: QueryClient;

  beforeEach(async () => {
    await i18n.changeLanguage('en');
    localStorage.clear();
    sessionStorage.clear();
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    mockCameraSourceHosts.mockReset();
    mockBrowserUplinkStatus.mockReset();
    mockUseManagementClient.mockReset();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    cleanup();
    queryClient.clear();
    vi.restoreAllMocks();
  });

  it('allows registering a new camera with only name and code by auto-generating an opaque connection ID while still rejecting URLs and credentials', async () => {
    const user = userEvent.setup();
    const onCreated = vi.fn();
    const createCamera = vi
      .fn<SmartSiteManagementClient['createCamera']>()
      .mockImplementation(async (_token, siteId, body) => ({
        type: 'ZONE',
        gateId: null,
        id: CAM_NEW_ID,
        siteId,
        code: body.code,
        name: body.name,
        externalId: body.externalId ?? '',
        status: 'ACTIVE',
        configurationVersion: 1,
        createdAt: '2026-11-29T10:00:00.000Z',
      }));
    const client = { createCamera } as unknown as SmartSiteManagementClient;

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <CameraRegistrationDialog
            open
            onClose={vi.fn()}
            onCreated={onCreated}
            apiUrl={API_URL}
            token="token-mgr"
            sessionScope="mgr-scope"
            credentialId={1}
            siteId={SITE_A_ID}
            siteName="Alpha Site"
            canManageCamera
            client={client}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const dialog = screen.getByRole('dialog', { name: 'Register camera' });
    const nameInput = within(dialog).getByLabelText('Camera name');
    const codeInput = within(dialog).getByLabelText('Camera code');
    const externalIdInput = within(dialog).getByLabelText(
      'Camera connection ID',
    ) as HTMLInputElement;

    expect(externalIdInput.required).toBe(false);

    // Leave Camera connection ID blank and submit
    await user.type(nameInput, 'North Loading Bay');
    await user.type(codeInput, 'CAM-BAY-02');
    await user.click(within(dialog).getByRole('button', { name: 'Register camera' }));

    await waitFor(() => expect(createCamera).toHaveBeenCalledTimes(1));
    const sentPayload = createCamera.mock.calls[0]?.[2];
    expect(sentPayload).toMatchObject({
      name: 'North Loading Bay',
      code: 'CAM-BAY-02',
      type: 'ZONE',
      gateId: null,
    });
    expect(sentPayload?.externalId).toMatch(/^zone-cam-[0-9a-f-]{36}$/i);
    expect(sentPayload?.externalId).not.toMatch(/rtsp:\/\/|http:\/\/|@/i);
    expect(onCreated).toHaveBeenCalledWith(
      expect.objectContaining({
        id: CAM_NEW_ID,
        name: 'North Loading Bay',
        code: 'CAM-BAY-02',
        externalId: sentPayload?.externalId,
      }),
    );

    // Explicit URLs/credentials are still blocked when typed manually
    await user.type(nameInput, 'Bad URL Cam');
    await user.type(codeInput, 'CAM-BAD');
    await user.type(externalIdInput, 'rtsp://192.168.1.50:554/stream1');
    await user.click(within(dialog).getByRole('button', { name: 'Register camera' }));
    expect(createCamera).toHaveBeenCalledTimes(1);
    expect(externalIdInput.getAttribute('aria-invalid')).toBe('true');

    // Vietnamese copy explains optional auto-generation honestly without AI-machine jargon
    await i18n.changeLanguage('vi');
    await waitFor(() => {
      const viDialog = screen.getByRole('dialog');
      expect(within(viDialog).getByLabelText('Mã kết nối camera')).toBeTruthy();
      expect(viDialog.textContent).toMatch(/Tùy chọn/i);
      expect(viDialog.textContent).not.toMatch(/edge worker|Source ID|máy AI/i);
    });
  });

  it('retains registration when the first camera request fails after typing', async () => {
    let fail!: (error: unknown) => void;
    const pending = new Promise<Page<CameraResponse>>((_, reject) => {
      fail = reject;
    });
    const { user, dialog, createCamera } = await openRegistrationDraft(pending);
    await act(async () => fail({ status: 503 }));
    const retry = await within(dialog).findByRole('button', { name: 'Retry' });
    expect(createCamera).not.toHaveBeenCalled();
    await user.click(retry);
    await waitFor(() =>
      expect(
        within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Register camera' }).disabled,
      ).toBe(false),
    );
    expect(screen.getByRole('dialog', { name: 'Register camera' })).toBe(dialog);
    expect(within(dialog).getByLabelText<HTMLInputElement>('Camera name').value).toBe(
      'Browser Demo Cam',
    );
  });

  it.each(['sites', 'cameras'] as const)(
    'selects the registered camera after recovering %s during a pending create',
    async (catalog) => {
      const { transport, user, dialog, createCamera } = await openRegistrationDraft();
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const original = createCamera.getMockImplementation()!;
      createCamera.mockImplementationOnce(async (...args) => {
        await gate;
        return original(...args);
      });
      await user.click(within(dialog).getByRole('button', { name: 'Register camera' }));
      await waitFor(() => expect(createCamera).toHaveBeenCalledTimes(1));
      const list = catalog === 'sites' ? transport.listSites : transport.listCameras;
      list.mockRejectedValueOnce({ status: 503 });
      await act(async () => {
        await queryClient.invalidateQueries({
          predicate: ({ queryKey }) => queryKey.at(-1) === catalog,
        });
      });
      const retry = await within(dialog).findByRole('button', { name: 'Retry' });
      await act(async () => release());
      await waitFor(() =>
        expect(within(dialog).getByLabelText<HTMLInputElement>('Camera name').value).toBe(''),
      );
      await user.click(retry);
      await waitFor(() =>
        expect(screen.getByTestId('location-probe').textContent).toContain(CAM_NEW_ID),
      );
      expect(screen.getByTestId('camera-setup-sticky-header').textContent).toContain(
        'Browser Demo Cam',
      );
      expect(createCamera).toHaveBeenCalledTimes(1);
    },
  );

  async function openRegistrationDraft(initial?: Promise<Page<CameraResponse>>) {
    vi.stubEnv('VITE_SMARTSITE_ENABLE_SOURCE_SETUP', 'true');
    const user = userEvent.setup();
    const nowIso = new Date().toISOString();

    const createCamera = vi
      .fn<SmartSiteManagementClient['createCamera']>()
      .mockImplementation(async (_token, siteId, body) => ({
        type: 'ZONE',
        gateId: null,
        id: CAM_NEW_ID,
        siteId,
        code: body.code,
        name: body.name,
        externalId: body.externalId ?? '',
        status: 'ACTIVE',
        configurationVersion: 1,
        createdAt: nowIso,
      }));

    const transport = {
      listSites: vi.fn<SmartSiteManagementClient['listSites']>().mockResolvedValue({
        items: [
          { id: SITE_A_ID, code: 'SITE-A', name: 'Alpha Site', createdAt: nowIso },
          { id: SITE_B_ID, code: 'SITE-B', name: 'Beta Site', createdAt: nowIso },
        ],
        total: 2,
      } satisfies Page<SiteResponse>),
      // Paginated site: page 1 only contains CAM_EXISTING even after creating CAM_NEW (which sits on page 2)
      listCameras: vi
        .fn<SmartSiteManagementClient['listCameras']>()
        .mockImplementation(async (_token, siteId) => ({
          items: siteId === SITE_A_ID ? [CAM_EXISTING] : [],
          total: siteId === SITE_A_ID ? 25 : 0,
        })),
      getCamera: vi.fn<SmartSiteManagementClient['getCamera']>().mockResolvedValue(CAM_EXISTING),
      createCamera,
      getCameraApplicationStatus: vi
        .fn<SmartSiteManagementClient['getCameraApplicationStatus']>()
        .mockImplementation(
          async (_token, siteId, cameraId) =>
            ({
              siteId,
              cameraId,
              desiredRevision: 1,
              reportedRevision: null,
              applicationState: 'UNCONFIRMED',
              viewValidity: 'UNCONFIRMED',
              reasonCode: null,
              lastReceiptAt: null,
              observedAt: nowIso,
            }) satisfies CameraApplicationStatus,
        ),
      listZones: vi.fn<SmartSiteManagementClient['listZones']>().mockResolvedValue({
        items: [],
        total: 0,
      } satisfies Page<ZoneResponse>),
      listRegions: vi.fn<SmartSiteManagementClient['listRegions']>().mockResolvedValue({
        items: [],
        total: 0,
      } satisfies Page<RegionResponse>),
      getCameraConfigurationReference: vi
        .fn<SmartSiteManagementClient['getCameraConfigurationReference']>()
        .mockRejectedValue({ status: 404 }),
      readSavedPpePolicy: vi
        .fn<SmartSiteManagementClient['readSavedPpePolicy']>()
        .mockImplementation(async (_token, _siteId, cameraId, regionId = null) => ({
          cameraId,
          regionId,
          configurationVersion: 1,
          savedRevision: null,
          policy: null,
        })),
    };
    mockUseManagementClient.mockReturnValue(transport);

    mockCameraSourceHosts.mockImplementation(async (_api, _tok, _siteId, cameraId) => {
      if (cameraId === CAM_NEW_ID) {
        return [
          {
            id: 'edge-single-cam',
            label: 'Site Edge PC',
            available: false,
            reason: 'CAMERA_UNBOUND',
          },
        ];
      }
      return [
        {
          id: 'edge-single-cam',
          label: 'Site Edge PC',
          available: true,
          capabilities: {
            sourceKinds: ['WEBCAM', 'RTSP'],
            webcams: [{ id: 'webcam0', label: 'USB 0' }],
            videos: [],
            browserCameraSupported: false,
            applySupported: true,
            sourceRevision: 1,
          },
        },
      ];
    });
    mockBrowserUplinkStatus.mockImplementation(async (_api, _tok, siteId, cameraId) =>
      makeBrowserStatus(siteId, cameraId, true),
    );

    if (initial) transport.listCameras.mockReturnValueOnce(initial);
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter
          initialEntries={[
            `/camera-setup?siteId=${SITE_A_ID}&cameraId=${CAM_EXISTING_ID}&action=ppe`,
          ]}
        >
          <CameraSetupView apiUrl={API_URL} sharedSession={makeSession()} />
          <LocationProbe />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    // Wait for initial load on PPE tab
    if (!initial) await screen.findByText('Existing Entrance Camera');

    // Open Register camera dialog and submit with ONLY name + code
    const workflowGroup = await screen.findByRole('group', { name: 'Camera setup actions' });
    await user.click(within(workflowGroup).getByRole('button', { name: 'Register camera' }));
    const dialog = await screen.findByRole('dialog', { name: 'Register camera' });
    await user.type(within(dialog).getByLabelText('Camera name'), 'Browser Demo Cam');
    await user.type(within(dialog).getByLabelText('Camera code'), 'CAM-BROW-01');
    return { transport, user, dialog, createCamera };
  }

  it.each([403, 404])('closes a preserved registration if the retry returns %i', async (status) => {
    const { transport, user, dialog, createCamera } = await openRegistrationDraft();
    transport.listCameras.mockRejectedValueOnce({ status: 503 }).mockRejectedValueOnce({ status });
    await act(async () => {
      await queryClient.invalidateQueries({
        predicate: ({ queryKey }) => queryKey.at(-1) === 'cameras',
      });
    });
    await user.click(await within(dialog).findByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(dialog.isConnected).toBe(false));
    expect(createCamera).not.toHaveBeenCalled();
  });

  it('immediately focuses a newly registered camera on Connect camera even when page 1 does not yet contain it and defaults to browser camera when physical hosts are unbound', async () => {
    const { transport, user, dialog, createCamera } = await openRegistrationDraft();
    for (const catalog of ['cameras', 'sites'] as const) {
      const list = catalog === 'cameras' ? transport.listCameras : transport.listSites;
      list.mockRejectedValueOnce({ status: 503 });
      await act(async () => {
        await queryClient.invalidateQueries({
          predicate: ({ queryKey }) => queryKey.at(-1) === catalog,
        });
      });
      expect(screen.getByRole('dialog', { name: 'Register camera' })).toBe(dialog);
      const retry = await within(dialog).findByRole('button', { name: 'Retry' });
      const submit = within(dialog).getByRole<HTMLButtonElement>('button', {
        name: 'Register camera',
      });
      expect(submit.disabled).toBe(true);
      fireEvent.submit(submit.closest('form')!);
      expect(createCamera).not.toHaveBeenCalled();
      await user.click(retry);
      await waitFor(() => expect(submit.disabled).toBe(false));
      expect(within(dialog).getByLabelText<HTMLInputElement>('Camera name').value).toBe(
        'Browser Demo Cam',
      );
      expect(within(dialog).getByLabelText<HTMLInputElement>('Camera code').value).toBe(
        'CAM-BROW-01',
      );
    }
    await user.click(within(dialog).getByRole('button', { name: 'Register camera' }));

    // Workspace immediately focuses CAM_NEW, lands on Connect camera, shows browser camera ready, and hides false linked-camera notice
    await waitFor(() =>
      expect(screen.getByTestId('location-probe').textContent).toBe(
        `/camera-setup?siteId=${SITE_A_ID}&cameraId=${CAM_NEW_ID}`,
      ),
    );
    const stickyHeader = screen.getByTestId('camera-setup-sticky-header');
    expect(stickyHeader.textContent).toContain('Browser Demo Cam');
    expect(screen.queryByTestId('camera-setup-linked-notice')).toBeNull();

    const sourcePanel = await screen.findByTestId('camera-source-setup-panel');
    const browserRadio = (await within(sourcePanel).findByRole('radio', {
      name: /This browser camera/i,
    })) as HTMLInputElement;
    await waitFor(() => expect(browserRadio.checked).toBe(true));
    expect(await within(sourcePanel).findByTestId('camera-source-browser-uplink')).toBeTruthy();

    // Switching to Beta Site clears the optimistic created camera
    fireEvent.change(screen.getByRole('combobox', { name: 'Site' }), {
      target: { value: SITE_B_ID },
    });
    await waitFor(() =>
      expect(screen.getByTestId('location-probe').textContent).toBe(
        `/camera-setup?siteId=${SITE_B_ID}`,
      ),
    );
    expect(screen.queryByText('Browser Demo Cam')).toBeNull();
  });

  it('routes RTSP directly to the sole RTSP-capable host without a host picker, reports honest unsupported when 0 hosts support RTSP, and defaults to RTSP on RTSP-only hosts', async () => {
    const user = userEvent.setup();
    const probe = vi.fn().mockResolvedValue({
      receiptId: 'rtsp-direct-receipt',
      sourceKind: 'LIVE',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      frame: { imageDataUrl: 'data:image/jpeg;base64,abc', width: 640, height: 360 },
    });

    const usbOnlyHost: SourceHost = {
      id: 'host-usb',
      label: 'USB Host',
      available: true,
      capabilities: {
        sourceKinds: ['WEBCAM'],
        webcams: [{ id: 'webcam0', label: 'USB 0' }],
        videos: [],
        browserCameraSupported: false,
        applySupported: false,
        sourceRevision: 1,
      },
    };
    const rtspOnlyHost: SourceHost = {
      id: 'host-rtsp',
      label: 'RTSP Host',
      available: true,
      capabilities: {
        sourceKinds: ['RTSP'],
        webcams: [],
        videos: [],
        browserCameraSupported: false,
        applySupported: false,
        sourceRevision: 3,
      },
    };
    const videoOnlyHost: SourceHost = {
      id: 'host-video',
      label: 'Video Host',
      available: true,
      capabilities: {
        sourceKinds: ['VIDEO'],
        webcams: [],
        videos: [{ id: 'clip1', label: 'Clip 1' }],
        browserCameraSupported: false,
        applySupported: false,
        sourceRevision: 2,
      },
    };
    const noBrowserUplink: BrowserCameraUplinkClient = {
      status: vi.fn().mockResolvedValue(makeBrowserStatus(SITE_A_ID, CAM_NEW_ID, false)),
      start: vi.fn(),
      uploadFrame: vi.fn(),
      stop: vi.fn(),
    };

    // 3A) Two available hosts, ONLY ONE supports RTSP -> no host choice prompt, probes host-rtsp directly
    const view = render(
      <QueryClientProvider client={queryClient}>
        <CameraSourceSetupPanel
          apiUrl={API_URL}
          token="tok"
          siteId={SITE_A_ID}
          camera={{ id: CAM_NEW_ID, name: 'RTSP Cam', configurationVersion: 1, status: 'ACTIVE' }}
          setupKey={['rtsp-single-capable']}
          canWrite
          onUnauthorized={vi.fn()}
          client={{ hosts: async () => [usbOnlyHost, rtspOnlyHost], probe }}
          browserUplinkClient={noBrowserUplink}
        />
      </QueryClientProvider>,
    );

    await user.click(await screen.findByRole('radio', { name: /IP camera \/ RTSP/i }));
    expect(screen.queryByTestId('camera-source-host-choice-required')).toBeNull();
    await user.type(screen.getByLabelText('RTSP URL'), 'rtsp://192.168.1.90:554/live');
    await user.click(screen.getByRole('button', { name: 'Test connection' }));
    await waitFor(() => expect(probe).toHaveBeenCalledTimes(1));
    expect(probe.mock.calls[0]?.[4]).toBe('host-rtsp');

    // 3B) Two available hosts, ZERO support RTSP -> honest unsupported status, never host choice prompt
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <CameraSourceSetupPanel
          apiUrl={API_URL}
          token="tok"
          siteId={SITE_A_ID}
          camera={{ id: CAM_NEW_ID, name: 'RTSP Cam', configurationVersion: 1, status: 'ACTIVE' }}
          setupKey={['rtsp-none-capable']}
          canWrite
          onUnauthorized={vi.fn()}
          client={{ hosts: async () => [usbOnlyHost, videoOnlyHost], probe: vi.fn() }}
          browserUplinkClient={noBrowserUplink}
        />
      </QueryClientProvider>,
    );

    await user.click(await screen.findByRole('radio', { name: /IP camera \/ RTSP/i }));
    expect(screen.queryByTestId('camera-source-host-choice-required')).toBeNull();
    expect(await screen.findByText(/This source type is not enabled/i)).toBeTruthy();

    // 3C) RTSP-only processing host -> defaults straight to RTSP instead of landing on unsupported WEBCAM
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <CameraSourceSetupPanel
          apiUrl={API_URL}
          token="tok"
          siteId={SITE_A_ID}
          camera={{ id: CAM_NEW_ID, name: 'RTSP Cam', configurationVersion: 1, status: 'ACTIVE' }}
          setupKey={['rtsp-only-default']}
          canWrite
          onUnauthorized={vi.fn()}
          client={{ hosts: async () => [rtspOnlyHost], probe: vi.fn() }}
          browserUplinkClient={noBrowserUplink}
        />
      </QueryClientProvider>,
    );

    const rtspRadio = (await screen.findByRole('radio', {
      name: /IP camera \/ RTSP/i,
    })) as HTMLInputElement;
    await waitFor(() => expect(rtspRadio.checked).toBe(true));
    expect(screen.getByLabelText('RTSP URL')).toBeTruthy();
  });

  it('auto-targets the sole resume-capable host in CameraApplySavedBar without asking the user to pick an AI machine', async () => {
    const user = userEvent.setup();
    const resume = vi.fn().mockResolvedValue({
      state: 'STARTED',
      sourceRevision: 7,
      configurationVersion: 4,
      currentGenerationId: 'gen-1',
      viewRevision: 2,
      bundleSha256: 'a'.repeat(64),
    });
    const hosts: SourceHost[] = [
      {
        id: 'host-test-only',
        label: 'Probe Only Host',
        available: true,
        capabilities: {
          sourceKinds: ['WEBCAM', 'RTSP'],
          webcams: [],
          videos: [],
          browserCameraSupported: false,
          applySupported: false,
          configurationResumeSupported: false,
          sourceRevision: 1,
        },
      },
      {
        id: 'host-runtime',
        label: 'Runtime Host',
        available: true,
        capabilities: {
          sourceKinds: ['WEBCAM', 'RTSP'],
          webcams: [],
          videos: [],
          browserCameraSupported: false,
          applySupported: true,
          configurationResumeSupported: true,
          sourceRevision: 7,
        },
      },
    ];

    render(
      <QueryClientProvider client={queryClient}>
        <CameraApplySavedBar
          apiUrl={API_URL}
          token="tok"
          siteId={SITE_A_ID}
          camera={{
            id: CAM_EXISTING_ID,
            siteId: SITE_A_ID,
            name: 'Existing Entrance Camera',
            configurationVersion: 4,
          }}
          setupKey={['single-resumable-host']}
          canWrite
          alwaysShowWhenSupported
          onUnauthorized={vi.fn()}
          client={{ hosts: async () => hosts, probe: vi.fn(), resume }}
        />
      </QueryClientProvider>,
    );

    const bar = await screen.findByTestId('camera-sticky-apply-bar');
    expect(within(bar).queryByTestId('camera-apply-host-details')).toBeNull();
    const applyBtn = within(bar).getByTestId('camera-sticky-apply-btn') as HTMLButtonElement;
    expect(applyBtn.disabled).toBe(false);

    await user.click(applyBtn);
    await waitFor(() => expect(resume).toHaveBeenCalledTimes(1));
    expect(resume.mock.calls[0]?.[4]).toBe('host-runtime');
    expect(resume.mock.calls[0]?.[5]).toMatchObject({
      expectedRevision: 7,
      expectedConfigurationVersion: 4,
    });
  });

  it('distinguishes browser device capture from a reachable trusted processing host and offers 1-click return to browser camera when physical hosts are unbound (EN/VI)', async () => {
    const user = userEvent.setup();
    const getUserMedia = vi.fn();
    const origMediaDevices = navigator.mediaDevices;
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia, enumerateDevices: vi.fn().mockResolvedValue([]) },
    });

    try {
      const unboundHost: SourceHost = {
        id: 'edge-single-cam',
        label: 'Site Edge PC',
        available: false,
        reason: 'CAMERA_UNBOUND',
      };
      const browserEnabledClient: BrowserCameraUplinkClient = {
        status: vi.fn().mockResolvedValue(makeBrowserStatus(SITE_A_ID, CAM_NEW_ID, true)),
        start: vi.fn(),
        uploadFrame: vi.fn(),
        stop: vi.fn(),
      };

      const view = render(
        <QueryClientProvider client={queryClient}>
          <CameraSourceSetupPanel
            apiUrl={API_URL}
            token="tok"
            siteId={SITE_A_ID}
            camera={{ id: CAM_NEW_ID, name: 'New Cam', configurationVersion: 1, status: 'ACTIVE' }}
            setupKey={['unbound-browser-switch']}
            canWrite
            onUnauthorized={vi.fn()}
            client={{ hosts: async () => [unboundHost], probe: vi.fn() }}
            browserUplinkClient={browserEnabledClient}
          />
        </QueryClientProvider>,
      );

      // Lands on browser camera by default without calling getUserMedia
      expect(await screen.findByTestId('camera-source-browser-uplink')).toBeTruthy();
      expect(getUserMedia).not.toHaveBeenCalled();

      // Switch to RTSP -> shows unbound physical prerequisite + explicit browser-vs-processing-host boundary + 1-click return
      await user.click(screen.getByRole('radio', { name: /IP camera \/ RTSP/i }));
      const prereq = await screen.findByTestId('camera-source-host-prerequisite');
      expect(prereq.getAttribute('data-host-state')).toBe('unbound');
      const switchBtn = within(prereq).getByTestId('camera-source-switch-to-browser');
      expect(switchBtn.textContent).toMatch(/Use this browser camera/i);
      expect(prereq.textContent).toMatch(/this browser device|browser/i);

      // Vietnamese parity
      await i18n.changeLanguage('vi');
      await waitFor(() => {
        expect(screen.getByTestId('camera-source-switch-to-browser').textContent).toMatch(
          /Dùng camera trên máy này/i,
        );
      });

      // Clicking 1-click switch returns directly to browser camera without calling getUserMedia
      await user.click(screen.getByTestId('camera-source-switch-to-browser'));
      expect(await screen.findByTestId('camera-source-browser-uplink')).toBeTruthy();
      expect(getUserMedia).not.toHaveBeenCalled();

      // Fail-closed: when browser uplink is NOT supported, switch-to-browser button never appears
      const browserDisabledClient: BrowserCameraUplinkClient = {
        status: vi.fn().mockResolvedValue(makeBrowserStatus(SITE_A_ID, CAM_NEW_ID, false)),
        start: vi.fn(),
        uploadFrame: vi.fn(),
        stop: vi.fn(),
      };
      view.rerender(
        <QueryClientProvider client={queryClient}>
          <CameraSourceSetupPanel
            apiUrl={API_URL}
            token="tok"
            siteId={SITE_A_ID}
            camera={{ id: CAM_NEW_ID, name: 'New Cam', configurationVersion: 1, status: 'ACTIVE' }}
            setupKey={['unbound-no-browser']}
            canWrite
            onUnauthorized={vi.fn()}
            client={{ hosts: async () => [unboundHost], probe: vi.fn() }}
            browserUplinkClient={browserDisabledClient}
          />
        </QueryClientProvider>,
      );
      await screen.findByTestId('camera-source-host-prerequisite');
      expect(screen.queryByTestId('camera-source-switch-to-browser')).toBeNull();
    } finally {
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: origMediaDevices,
      });
    }
  });

  it('wires immediate SPA Watch live video in CameraSetupView for a connected RTSP camera with zero Zones or PPE while preserving exact Site and camera context', async () => {
    vi.stubEnv('VITE_SMARTSITE_ENABLE_SOURCE_SETUP', 'true');
    const user = userEvent.setup();
    const nowIso = new Date().toISOString();

    const transport = {
      listSites: vi.fn<SmartSiteManagementClient['listSites']>().mockResolvedValue({
        items: [
          { id: SITE_A_ID, code: 'SITE-A', name: 'Alpha Site', createdAt: nowIso },
          { id: SITE_B_ID, code: 'SITE-B', name: 'Beta Site', createdAt: nowIso },
        ],
        total: 2,
      } satisfies Page<SiteResponse>),
      listCameras: vi
        .fn<SmartSiteManagementClient['listCameras']>()
        .mockImplementation(async (_token, siteId) => ({
          items: siteId === SITE_A_ID ? [CAM_EXISTING] : [],
          total: siteId === SITE_A_ID ? 1 : 0,
        })),
      getCamera: vi.fn<SmartSiteManagementClient['getCamera']>().mockResolvedValue(CAM_EXISTING),
      getCameraApplicationStatus: vi
        .fn<SmartSiteManagementClient['getCameraApplicationStatus']>()
        .mockResolvedValue({
          siteId: SITE_A_ID,
          cameraId: CAM_EXISTING_ID,
          desiredRevision: 2,
          reportedRevision: null,
          applicationState: 'PENDING',
          viewValidity: 'UNCONFIRMED',
          reasonCode: 'CONFIGURATION_NOT_ISSUED',
          lastReceiptAt: null,
          observedAt: nowIso,
        } satisfies CameraApplicationStatus),
      listZones: vi.fn<SmartSiteManagementClient['listZones']>().mockResolvedValue({
        items: [],
        total: 0,
      } satisfies Page<ZoneResponse>),
      listRegions: vi.fn<SmartSiteManagementClient['listRegions']>().mockResolvedValue({
        items: [],
        total: 0,
      } satisfies Page<RegionResponse>),
      getCameraConfigurationReference: vi
        .fn<SmartSiteManagementClient['getCameraConfigurationReference']>()
        .mockRejectedValue({ status: 404 }),
      readSavedPpePolicy: vi
        .fn<SmartSiteManagementClient['readSavedPpePolicy']>()
        .mockResolvedValue({
          cameraId: CAM_EXISTING_ID,
          regionId: null,
          configurationVersion: 2,
          savedRevision: null,
          policy: null,
        }),
    };
    mockUseManagementClient.mockReturnValue(transport);
    mockCameraSourceHosts.mockResolvedValue([
      {
        id: 'rtsp-edge-a',
        label: 'Alpha RTSP Host',
        available: true,
        capabilities: {
          sourceKinds: ['RTSP'],
          webcams: [],
          videos: [],
          browserCameraSupported: false,
          applySupported: true,
          sourceRevision: 2,
        },
      },
    ]);
    mockBrowserUplinkStatus.mockResolvedValue({
      ...makeBrowserStatus(SITE_A_ID, CAM_EXISTING_ID, false),
      unsupportedReason: 'PHYSICAL_SOURCE_BOUND',
    });

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[`/camera-setup?siteId=${SITE_A_ID}`]}>
          <CameraSetupView apiUrl={API_URL} sharedSession={makeSession()} />
          <LocationProbe />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const sourcePanel = await screen.findByTestId('camera-source-setup-panel');
    const watchLink = await within(sourcePanel).findByTestId('camera-source-watch-live');
    expect(watchLink.getAttribute('href')).toBe(
      `/ppe?siteId=${SITE_A_ID}&cameraId=${CAM_EXISTING_ID}`,
    );
    // Preserves single Open monitoring nav landmark (no duplicate monitoring nav)
    expect(screen.getAllByRole('navigation', { name: 'Open monitoring' })).toHaveLength(1);

    // Clicking Watch live navigates via SPA router preserving exact Site and camera context
    await user.click(watchLink);
    await waitFor(() =>
      expect(screen.getByTestId('location-probe').textContent).toBe(
        `/ppe?siteId=${SITE_A_ID}&cameraId=${CAM_EXISTING_ID}`,
      ),
    );
  });

  it('moves focus to Connect camera heading with scroll-mt-20 and 44px mobile workflow hit areas after registering the first camera (0 -> 1) without stealing focus later', async () => {
    vi.stubEnv('VITE_SMARTSITE_ENABLE_SOURCE_SETUP', 'true');
    const user = userEvent.setup();
    const nowIso = new Date().toISOString();
    const cameras: CameraResponse[] = [];
    const scrollSpy = vi.fn();
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      writable: true,
      value: scrollSpy,
    });

    const createCamera = vi
      .fn<SmartSiteManagementClient['createCamera']>()
      .mockImplementation(async (_token, siteId, body) => {
        const created: CameraResponse = {
          type: 'ZONE',
          gateId: null,
          id: CAM_NEW_ID,
          siteId,
          code: body.code,
          name: body.name,
          externalId: body.externalId ?? '',
          status: 'ACTIVE',
          configurationVersion: 1,
          createdAt: nowIso,
        };
        cameras.push(created);
        return created;
      });

    const transport = {
      listSites: vi.fn<SmartSiteManagementClient['listSites']>().mockResolvedValue({
        items: [{ id: SITE_A_ID, code: 'SITE-A', name: 'Alpha Site', createdAt: nowIso }],
        total: 1,
      } satisfies Page<SiteResponse>),
      listCameras: vi
        .fn<SmartSiteManagementClient['listCameras']>()
        .mockImplementation(async () => ({ items: [...cameras], total: cameras.length })),
      createCamera,
      getCameraApplicationStatus: vi
        .fn<SmartSiteManagementClient['getCameraApplicationStatus']>()
        .mockImplementation(async (_token, siteId, cameraId) => ({
          siteId,
          cameraId,
          desiredRevision: 1,
          reportedRevision: null,
          applicationState: 'UNCONFIRMED',
          viewValidity: 'UNCONFIRMED',
          reasonCode: 'CONFIGURATION_NOT_ISSUED',
          lastReceiptAt: null,
          observedAt: nowIso,
        })),
      listZones: vi
        .fn<SmartSiteManagementClient['listZones']>()
        .mockResolvedValue({ items: [], total: 0 }),
      listRegions: vi
        .fn<SmartSiteManagementClient['listRegions']>()
        .mockResolvedValue({ items: [], total: 0 }),
      getCameraConfigurationReference: vi
        .fn<SmartSiteManagementClient['getCameraConfigurationReference']>()
        .mockRejectedValue({ status: 404 }),
      readSavedPpePolicy: vi
        .fn<SmartSiteManagementClient['readSavedPpePolicy']>()
        .mockImplementation(async (_token, _siteId, cameraId, regionId = null) => ({
          cameraId,
          regionId,
          configurationVersion: 1,
          savedRevision: null,
          policy: null,
        })),
    };
    mockUseManagementClient.mockReturnValue(transport);
    mockCameraSourceHosts.mockResolvedValue([
      {
        id: 'edge-01',
        label: 'Site Edge Box',
        available: true,
        capabilities: {
          sourceKinds: ['RTSP', 'WEBCAM'],
          webcams: [{ id: 'cam0', label: 'USB Site Cam' }],
          videos: [],
          browserCameraSupported: true,
          applySupported: true,
          sourceRevision: 1,
        },
      },
    ]);
    mockBrowserUplinkStatus.mockImplementation(async (_api, _tok, siteId, cameraId) =>
      makeBrowserStatus(siteId, cameraId, true),
    );

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[`/camera-setup?siteId=${SITE_A_ID}`]}>
          <CameraSetupView apiUrl={API_URL} sharedSession={makeSession()} />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    // Top workflow actions meet 44px mobile touch targets (min-h-11 sm:min-h-8)
    const workflowGroup = await screen.findByRole('group', { name: 'Camera setup actions' });
    for (const btn of within(workflowGroup).getAllByRole('button')) {
      expect(btn.className).toContain('min-h-11');
      expect(btn.className).toContain('sm:min-h-8');
    }

    // Open Register camera from empty-site onboarding card (button unmounts once camera is created)
    const emptyBox = await screen.findByTestId('camera-setup-empty-catalog');
    await user.click(within(emptyBox).getByRole('button', { name: 'Register camera' }));
    const dialog = await screen.findByRole('dialog', { name: 'Register camera' });
    await user.type(within(dialog).getByLabelText('Camera name'), 'First Yard Cam');
    await user.type(within(dialog).getByLabelText('Camera code'), 'CAM-FIRST-01');
    await user.click(within(dialog).getByRole('button', { name: 'Register camera' }));

    const sourcePanel = await screen.findByTestId('camera-source-setup-panel');
    const sourceHeading = within(sourcePanel).getByRole('heading', { name: 'Connect camera' });
    expect(sourceHeading.getAttribute('tabindex')).toBe('-1');
    expect(sourceHeading.className).toContain('scroll-mt-20');
    await waitFor(() => expect(document.activeElement).toBe(sourceHeading));
    expect(scrollSpy).toHaveBeenCalled();

    // Moving focus elsewhere and refreshing cameras must NOT steal focus back to Connect camera
    const siteSelect = screen.getByLabelText('Site', { selector: 'select#camera-setup-site' });
    siteSelect.focus();
    expect(document.activeElement).toBe(siteSelect);
    await queryClient.invalidateQueries();
    await waitFor(() => expect(transport.listCameras.mock.calls.length).toBeGreaterThanOrEqual(2));
    expect(document.activeElement).toBe(siteSelect);
  });

  it('moves focus from Register camera to Connect camera on an existing site and still restores Register camera on cancel', async () => {
    vi.stubEnv('VITE_SMARTSITE_ENABLE_SOURCE_SETUP', 'true');
    const user = userEvent.setup();
    const nowIso = new Date().toISOString();
    const cameras: CameraResponse[] = [CAM_EXISTING];

    const createCamera = vi
      .fn<SmartSiteManagementClient['createCamera']>()
      .mockImplementation(async (_token, siteId, body) => {
        const created: CameraResponse = {
          type: 'ZONE',
          gateId: null,
          id: cameras.length === 1 ? CAM_NEW_ID : 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
          siteId,
          code: body.code,
          name: body.name,
          externalId: body.externalId ?? '',
          status: 'ACTIVE',
          configurationVersion: 1,
          createdAt: nowIso,
        };
        cameras.push(created);
        return created;
      });

    const transport = {
      listSites: vi.fn<SmartSiteManagementClient['listSites']>().mockResolvedValue({
        items: [{ id: SITE_A_ID, code: 'SITE-A', name: 'Alpha Site', createdAt: nowIso }],
        total: 1,
      } satisfies Page<SiteResponse>),
      listCameras: vi
        .fn<SmartSiteManagementClient['listCameras']>()
        .mockImplementation(async () => ({ items: [...cameras], total: cameras.length })),
      createCamera,
      getCameraApplicationStatus: vi
        .fn<SmartSiteManagementClient['getCameraApplicationStatus']>()
        .mockImplementation(async (_token, siteId, cameraId) => ({
          siteId,
          cameraId,
          desiredRevision: cameraId === CAM_NEW_ID ? 1 : 2,
          reportedRevision: cameraId === CAM_NEW_ID ? null : 2,
          applicationState: cameraId === CAM_NEW_ID ? 'UNCONFIRMED' : 'LOADED',
          viewValidity: 'UNCONFIRMED',
          reasonCode: cameraId === CAM_NEW_ID ? 'CONFIGURATION_NOT_ISSUED' : null,
          lastReceiptAt: cameraId === CAM_NEW_ID ? null : nowIso,
          observedAt: nowIso,
        })),
      listZones: vi
        .fn<SmartSiteManagementClient['listZones']>()
        .mockResolvedValue({ items: [], total: 0 }),
      listRegions: vi
        .fn<SmartSiteManagementClient['listRegions']>()
        .mockResolvedValue({ items: [], total: 0 }),
      getCameraConfigurationReference: vi
        .fn<SmartSiteManagementClient['getCameraConfigurationReference']>()
        .mockRejectedValue({ status: 404 }),
      readSavedPpePolicy: vi
        .fn<SmartSiteManagementClient['readSavedPpePolicy']>()
        .mockImplementation(async (_token, _siteId, cameraId, regionId = null) => ({
          cameraId,
          regionId,
          configurationVersion: cameraId === CAM_NEW_ID ? 1 : 2,
          savedRevision: null,
          policy: null,
        })),
    };
    mockUseManagementClient.mockReturnValue(transport);
    mockCameraSourceHosts.mockResolvedValue([
      {
        id: 'edge-01',
        label: 'Site Edge Box',
        available: true,
        capabilities: {
          sourceKinds: ['RTSP', 'WEBCAM'],
          webcams: [{ id: 'cam0', label: 'USB Site Cam' }],
          videos: [],
          browserCameraSupported: true,
          applySupported: true,
          sourceRevision: 1,
        },
      },
    ]);
    mockBrowserUplinkStatus.mockImplementation(async (_api, _tok, siteId, cameraId) =>
      makeBrowserStatus(siteId, cameraId, true),
    );

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter
          initialEntries={[
            `/camera-setup?siteId=${SITE_A_ID}&cameraId=${CAM_EXISTING_ID}&action=ppe`,
          ]}
        >
          <CameraSetupView apiUrl={API_URL} sharedSession={makeSession()} />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await screen.findByText('Existing Entrance Camera');
    const workflowGroup = screen.getByRole('group', { name: 'Camera setup actions' });
    const registerBtn = within(workflowGroup).getByRole('button', { name: 'Register camera' });

    // Canceling dialog without creating keeps standard modal focus restoration on Register camera
    await user.click(registerBtn);
    await screen.findByRole('dialog', { name: 'Register camera' });
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(registerBtn);

    // Submitting registration moves focus directly to Connect camera heading (not Register camera)
    await user.click(registerBtn);
    const dialog = await screen.findByRole('dialog', { name: 'Register camera' });
    await user.type(within(dialog).getByLabelText('Camera name'), 'West Crane Entry');
    await user.type(within(dialog).getByLabelText('Camera code'), 'CAM-B3');
    await user.click(within(dialog).getByRole('button', { name: 'Register camera' }));

    const sourcePanel = await screen.findByTestId('camera-source-setup-panel');
    const sourceHeading = within(sourcePanel).getByRole('heading', { name: 'Connect camera' });
    await waitFor(() => expect(document.activeElement).toBe(sourceHeading));

    // Switching focus to Monitoring areas tab and refetches must NOT pull focus back
    const regionsTab = screen.getByTestId('camera-workspace-tab-regions');
    regionsTab.focus();
    await queryClient.invalidateQueries();
    expect(document.activeElement).toBe(regionsTab);

    // A task change cancels the old request. A second creation is independent.
    await user.click(regionsTab);
    await user.click(screen.getByRole('button', { name: 'Register camera' }));
    const second = await screen.findByRole('dialog', { name: 'Register camera' });
    await user.type(within(second).getByLabelText('Camera name'), 'Second Crane Entry');
    await user.type(within(second).getByLabelText('Camera code'), 'CAM-B4');
    await user.click(within(second).getByRole('button', { name: 'Register camera' }));
    await waitFor(() => expect(createCamera).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(sourceHeading.isConnected).toBe(false));
    const nextPanel = await screen.findByTestId('camera-source-setup-panel');
    await waitFor(() =>
      expect(document.activeElement).toBe(
        within(nextPanel).getByRole('heading', { name: 'Connect camera' }),
      ),
    );
  });

  it('falls back focus to the Selected camera region when source setup is disabled after registering the first camera (0 -> 1)', async () => {
    vi.stubEnv('VITE_SMARTSITE_ENABLE_SOURCE_SETUP', 'false');
    const user = userEvent.setup();
    const nowIso = new Date().toISOString();
    const cameras: CameraResponse[] = [];

    const transport = {
      listSites: vi.fn<SmartSiteManagementClient['listSites']>().mockResolvedValue({
        items: [{ id: SITE_A_ID, code: 'SITE-A', name: 'Alpha Site', createdAt: nowIso }],
        total: 1,
      } satisfies Page<SiteResponse>),
      listCameras: vi
        .fn<SmartSiteManagementClient['listCameras']>()
        .mockImplementation(async () => ({ items: [...cameras], total: cameras.length })),
      createCamera: vi
        .fn<SmartSiteManagementClient['createCamera']>()
        .mockImplementation(async (_token, siteId, body) => {
          const created: CameraResponse = {
            type: 'ZONE',
            gateId: null,
            id: CAM_NEW_ID,
            siteId,
            code: body.code,
            name: body.name,
            externalId: body.externalId ?? '',
            status: 'ACTIVE',
            configurationVersion: 1,
            createdAt: nowIso,
          };
          cameras.push(created);
          return created;
        }),
      getCameraApplicationStatus: vi
        .fn<SmartSiteManagementClient['getCameraApplicationStatus']>()
        .mockImplementation(async (_token, siteId, cameraId) => ({
          siteId,
          cameraId,
          desiredRevision: 1,
          reportedRevision: null,
          applicationState: 'UNCONFIRMED',
          viewValidity: 'UNCONFIRMED',
          reasonCode: 'CONFIGURATION_NOT_ISSUED',
          lastReceiptAt: null,
          observedAt: nowIso,
        })),
      listZones: vi
        .fn<SmartSiteManagementClient['listZones']>()
        .mockResolvedValue({ items: [], total: 0 }),
      listRegions: vi
        .fn<SmartSiteManagementClient['listRegions']>()
        .mockResolvedValue({ items: [], total: 0 }),
      getCameraConfigurationReference: vi
        .fn<SmartSiteManagementClient['getCameraConfigurationReference']>()
        .mockRejectedValue({ status: 404 }),
      readSavedPpePolicy: vi
        .fn<SmartSiteManagementClient['readSavedPpePolicy']>()
        .mockImplementation(async (_token, _siteId, cameraId, regionId = null) => ({
          cameraId,
          regionId,
          configurationVersion: 1,
          savedRevision: null,
          policy: null,
        })),
    };
    mockUseManagementClient.mockReturnValue(transport);

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[`/camera-setup?siteId=${SITE_A_ID}`]}>
          <CameraSetupView apiUrl={API_URL} sharedSession={makeSession()} />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const emptyBox = await screen.findByTestId('camera-setup-empty-catalog');
    await user.click(within(emptyBox).getByRole('button', { name: 'Register camera' }));
    const dialog = await screen.findByRole('dialog', { name: 'Register camera' });
    await user.type(within(dialog).getByLabelText('Camera name'), 'Offline Flag Cam');
    await user.type(within(dialog).getByLabelText('Camera code'), 'CAM-FLAG-01');
    await user.click(within(dialog).getByRole('button', { name: 'Register camera' }));

    const stickyHeader = await screen.findByTestId('camera-setup-sticky-header');
    const selectedRegion = within(stickyHeader).getByRole('region', { name: 'Selected camera' });
    expect(selectedRegion.getAttribute('tabindex')).toBe('-1');
    expect(selectedRegion.className).toContain('scroll-mt-20');
    await waitFor(() => expect(document.activeElement).toBe(selectedRegion));
  });

  it('restores focus to the header Register camera button when empty-site cancel loses its launcher after polling, and still focuses Connect camera on registration', async () => {
    vi.stubEnv('VITE_SMARTSITE_ENABLE_SOURCE_SETUP', 'true');
    const user = userEvent.setup();
    const nowIso = new Date().toISOString();
    const cameras: CameraResponse[] = [];

    const transport = {
      listSites: vi.fn<SmartSiteManagementClient['listSites']>().mockResolvedValue({
        items: [{ id: SITE_A_ID, code: 'SITE-A', name: 'Alpha Site', createdAt: nowIso }],
        total: 1,
      } satisfies Page<SiteResponse>),
      listCameras: vi
        .fn<SmartSiteManagementClient['listCameras']>()
        .mockImplementation(async () => ({ items: [...cameras], total: cameras.length })),
      createCamera: vi
        .fn<SmartSiteManagementClient['createCamera']>()
        .mockImplementation(async (_token, siteId, body) => {
          const created: CameraResponse = {
            type: 'ZONE',
            gateId: null,
            id: CAM_NEW_ID,
            siteId,
            code: body.code,
            name: body.name,
            externalId: body.externalId ?? '',
            status: 'ACTIVE',
            configurationVersion: 1,
            createdAt: nowIso,
          };
          cameras.push(created);
          return created;
        }),
      getCameraApplicationStatus: vi
        .fn<SmartSiteManagementClient['getCameraApplicationStatus']>()
        .mockImplementation(async (_token, siteId, cameraId) => ({
          siteId,
          cameraId,
          desiredRevision: 1,
          reportedRevision: null,
          applicationState: 'UNCONFIRMED',
          viewValidity: 'UNCONFIRMED',
          reasonCode: 'CONFIGURATION_NOT_ISSUED',
          lastReceiptAt: null,
          observedAt: nowIso,
        })),
      listZones: vi
        .fn<SmartSiteManagementClient['listZones']>()
        .mockResolvedValue({ items: [], total: 0 }),
      listRegions: vi
        .fn<SmartSiteManagementClient['listRegions']>()
        .mockResolvedValue({ items: [], total: 0 }),
      getCameraConfigurationReference: vi
        .fn<SmartSiteManagementClient['getCameraConfigurationReference']>()
        .mockRejectedValue({ status: 404 }),
      readSavedPpePolicy: vi
        .fn<SmartSiteManagementClient['readSavedPpePolicy']>()
        .mockImplementation(async (_token, _siteId, cameraId, regionId = null) => ({
          cameraId,
          regionId,
          configurationVersion: 1,
          savedRevision: null,
          policy: null,
        })),
    };
    mockUseManagementClient.mockReturnValue(transport);
    mockCameraSourceHosts.mockResolvedValue([
      {
        id: 'edge-01',
        label: 'Site Edge Box',
        available: true,
        capabilities: {
          sourceKinds: ['RTSP', 'WEBCAM'],
          webcams: [{ id: 'cam0', label: 'USB Site Cam' }],
          videos: [],
          browserCameraSupported: true,
          applySupported: true,
          sourceRevision: 1,
        },
      },
    ]);
    mockBrowserUplinkStatus.mockImplementation(async (_api, _tok, siteId, cameraId) =>
      makeBrowserStatus(siteId, cameraId, true),
    );

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[`/camera-setup?siteId=${SITE_A_ID}`]}>
          <CameraSetupView apiUrl={API_URL} sharedSession={makeSession()} />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    // Open Register camera from the empty-site onboarding card
    const emptyBox = await screen.findByTestId('camera-setup-empty-catalog');
    const emptyLauncher = within(emptyBox).getByRole('button', { name: 'Register camera' });
    await user.click(emptyLauncher);
    const dialog = await screen.findByRole('dialog', { name: 'Register camera' });

    // Background polling transitions the site from empty (0) -> occupied (1), unmounting the original launcher
    cameras.push(CAM_EXISTING);
    await queryClient.invalidateQueries();
    await waitFor(() => expect(screen.queryByTestId('camera-setup-empty-catalog')).toBeNull());
    expect(emptyLauncher.isConnected).toBe(false);

    // Canceling Register camera must return focus to the header Register camera button (not document.body)
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const workflowGroup = screen.getByRole('group', { name: 'Camera setup actions' });
    const headerRegisterBtn = within(workflowGroup).getByRole('button', {
      name: 'Register camera',
    });
    expect(document.activeElement).toBe(headerRegisterBtn);

    // Registering a camera afterward must still move focus to Connect camera (not back to the header)
    const previousSourceHeading = within(screen.getByTestId('camera-source-setup-panel')).getByRole(
      'heading',
      { name: 'Connect camera' },
    );
    await user.keyboard('{Enter}');
    const nextDialog = await screen.findByRole('dialog', { name: 'Register camera' });
    await user.type(within(nextDialog).getByLabelText('Camera name'), 'Post Poll Yard Cam');
    await user.type(within(nextDialog).getByLabelText('Camera code'), 'CAM-POLL-02');
    await user.click(within(nextDialog).getByRole('button', { name: 'Register camera' }));

    await waitFor(() => expect(transport.createCamera).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(previousSourceHeading.isConnected).toBe(false));
    await screen.findByText('Post Poll Yard Cam · CAM-POLL-02');
    const sourcePanel = await screen.findByTestId('camera-source-setup-panel');
    const sourceHeading = within(sourcePanel).getByRole('heading', { name: 'Connect camera' });
    await waitFor(() => expect(document.activeElement).toBe(sourceHeading));
  });
});
