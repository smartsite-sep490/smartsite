// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { CameraDraftNavigation } from './CameraDraftNavigation';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, Link, MemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  cameraSourceClient,
  SourceSetupError,
  type CameraSourceClient,
  type SmartSiteManagementClient,
} from '@smartsite/api-client';
import type { CameraApplicationStatus } from '@smartsite/contracts/camera-application-status';
import type {
  CameraResponse,
  Page,
  RegionResponse,
  SiteResponse,
  ZoneResponse,
} from '@smartsite/contracts/management';
import i18n, { LANGUAGE_STORAGE_KEY } from '../../i18n';
import type { SharedSession } from '../../types/shared-session';
import { CameraApplySavedBar } from './CameraApplySavedBar';
import { CameraSetupView } from './CameraSetupView';
import { CameraSourceSetupPanel } from './CameraSourceSetupPanel';
import { useCameraSourceResumeController } from './useCameraSourceResumeController';

if (typeof globalThis.ResizeObserver !== 'function') {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}

const mockUseManagementClient = vi.fn();
vi.mock('../../features/auth/auth-session', () => ({
  useManagementClient: (apiUrl: string) => mockUseManagementClient(apiUrl),
}));

const API_URL = 'https://api.smartsite.local';
const SITE_ID = '11111111-1111-4111-8111-111111111111';
const CAM_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const ZONE_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

const CAM_ACTIVE: CameraResponse = {
  type: 'ZONE' as const,
  gateId: null,
  id: CAM_ID,
  siteId: SITE_ID,
  code: 'CAM-01',
  name: 'North Gate Camera',
  externalId: 'edge-north-01',
  status: 'ACTIVE',
  configurationVersion: 5,
  createdAt: '2026-11-01T00:00:00.000Z',
};

function makeSession(): SharedSession {
  return {
    accessToken: 'token-mgr-single-task',
    sessionScope: 'scope-single-task',
    onSignOut: vi.fn(),
    user: {
      id: 'mgr-1',
      displayName: 'Site Manager',
      mustChangePassword: false,
      roleAssignments: [{ role: 'SITE_MANAGER', siteId: SITE_ID }],
    },
  };
}

describe('Camera Setup progressive single-task workspace & sticky Apply bar', () => {
  beforeEach(async () => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    window.localStorage.setItem(LANGUAGE_STORAGE_KEY, 'en');
    await i18n.changeLanguage('en');
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it.each(['back', 'site', 'picker', 'history'])('guards %s exit', async (exit) => {
    const consoleError = vi.spyOn(console, 'error');
    const secondSite = '22222222-2222-4222-8222-222222222222';
    const manager = makeSession();
    manager.user.roleAssignments = [
      ...manager.user.roleAssignments,
      { role: 'SITE_MANAGER', siteId: secondSite },
    ];
    const nowIso = new Date().toISOString();
    const expIso = new Date(Date.now() + 240_000).toISOString();
    const sha = 'c'.repeat(64);
    const tinyJpegBytes = new Uint8Array([
      0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x01, 0x68, 0x02, 0x80, 0x01, 0x01, 0x11, 0x00,
      0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x00, 0xff, 0xd9,
    ]);
    const tinyJpeg = `data:image/jpeg;base64,${btoa(String.fromCharCode(...tinyJpegBytes))}`;
    const origImage = globalThis.Image;
    globalThis.Image = class MockImg {
      naturalWidth = 640;
      naturalHeight = 360;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      decode = () => Promise.resolve();
      set src(_v: string) {
        queueMicrotask(() => this.onload?.());
      }
    } as unknown as typeof Image;

    try {
      mockUseManagementClient.mockReturnValue({
        listSites: vi.fn<SmartSiteManagementClient['listSites']>().mockResolvedValue({
          items: [
            {
              id: SITE_ID,
              code: 'SITE-01',
              name: 'Alpha Site',
              createdAt: '2026-11-01T00:00:00.000Z',
            },
            {
              id: secondSite,
              code: 'SITE-02',
              name: 'Beta Site',
              createdAt: '2026-11-01T00:00:00.000Z',
            },
          ],
          total: 2,
        } satisfies Page<SiteResponse>),
        listCameras: vi.fn<SmartSiteManagementClient['listCameras']>().mockResolvedValue({
          items: [
            CAM_ACTIVE,
            {
              ...CAM_ACTIVE,
              id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
              code: 'CAM-02',
              name: 'Second camera',
            },
          ],
          total: 2,
        } satisfies Page<CameraResponse>),
        getCamera: vi.fn<SmartSiteManagementClient['getCamera']>().mockResolvedValue(CAM_ACTIVE),
        getCameraApplicationStatus: vi
          .fn<SmartSiteManagementClient['getCameraApplicationStatus']>()
          .mockResolvedValue({
            siteId: SITE_ID,
            cameraId: CAM_ID,
            desiredRevision: 5,
            reportedRevision: 4,
            applicationState: 'PENDING',
            viewValidity: 'UNCONFIRMED',
            reasonCode: null,
            lastReceiptAt: nowIso,
            observedAt: nowIso,
          } satisfies CameraApplicationStatus),
        listZones: vi.fn<SmartSiteManagementClient['listZones']>().mockResolvedValue({
          items: [
            {
              id: ZONE_ID,
              siteId: SITE_ID,
              code: 'Z-01',
              name: 'Excavation Area',
              type: 'STANDARD',
              restrictionPolicy: 'NONE',
              requiredPpe: ['HARD_HAT'],
              configurationLocked: false,
              createdAt: '2026-11-01T00:00:00.000Z',
            },
          ],
          total: 1,
        } satisfies Page<ZoneResponse>),
        listRegions: vi.fn<SmartSiteManagementClient['listRegions']>().mockResolvedValue({
          items: [],
          total: 0,
        } satisfies Page<RegionResponse>),
        getCameraConfigurationReference: vi.fn().mockResolvedValue({
          viewValidity: 'UNCONFIRMED',
          image: {
            schemaVersion: 1,
            purpose: 'REGION_CONFIGURATION',
            sourceKind: 'LIVE',
            siteId: SITE_ID,
            cameraId: CAM_ID,
            configurationVersion: 5,
            referenceExpiresAt: expIso,
            frame: {
              cameraExternalId: CAM_ACTIVE.externalId,
              sessionId: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
              sequenceNumber: '1',
              capturedAt: nowIso,
              width: 640,
              height: 360,
              imageDataUrl: tinyJpeg,
              imageSha256: sha,
            },
          },
          reference: {
            schemaVersion: '1.0.0',
            purpose: 'REGION_CONFIGURATION',
            sourceKind: 'LIVE',
            referenceId: '66666666-6666-4666-8666-666666666601',
            siteId: SITE_ID,
            cameraId: CAM_ID,
            sessionId: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
            imageSha256: sha,
            width: 640,
            height: 360,
            capturedAt: nowIso,
            issuedAt: nowIso,
            expiresAt: expIso,
            configurationVersion: 5,
            viewRevision: 1,
          },
        }),
        readSavedPpePolicy: vi.fn().mockResolvedValue({
          cameraId: CAM_ID,
          regionId: null,
          configurationVersion: 5,
          savedRevision: 5,
          policy: { mode: 'EXPLICIT', requiredPpe: ['HARD_HAT'] },
        }),
      });

      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const router = createMemoryRouter(
        [
          {
            path: '/camera-setup',
            element: (
              <CameraDraftNavigation>
                <Link to="/ppe">Monitor cameras</Link>
                <CameraSetupView apiUrl={API_URL} sharedSession={manager} />
              </CameraDraftNavigation>
            ),
          },
          { path: '/ppe', element: <p>Monitoring page</p> },
        ],
        {
          initialEntries: [
            exit === 'history'
              ? `/camera-setup?siteId=${SITE_ID}&cameraId=eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee`
              : '/ppe',
            `/camera-setup?siteId=${SITE_ID}`,
          ],
        },
      );
      render(
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>,
      );

      // Diagnostics disclosure starts closed so checklist doesn't sprawl above the work area
      const diagDetails = (await screen.findByTestId(
        'camera-setup-diagnostics-disclosure',
      )) as HTMLDetailsElement;
      expect(diagDetails.open).toBe(false);
      for (const [buttonId, hint] of [
        ['camera-workspace-tab-regions', 'Draw boundaries and manage entry permissions'],
        ['selected-camera-open-ppe', 'Review required gear by camera and region'],
      ] as const) {
        const button = screen.getByTestId(buttonId);
        const description = document.getElementById(button.getAttribute('aria-describedby') ?? '');
        expect(description?.textContent).toBe(hint);
        expect(button.contains(description)).toBe(true);
      }

      // Activate Regions & polygon -> ONLY Regions work area renders (PPE panel hidden)
      fireEvent.click(screen.getByTestId('camera-workspace-tab-regions'));
      const inlineStage = await screen.findByTestId('camera-setup-inline-region-stage');
      if (exit === 'history') {
        await act(async () => {
          await router.navigate(-1);
        });
        expect(router.state.location.search).toContain('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee');
        expect(screen.queryByTestId('camera-setup-inline-region-stage')).toBeNull();
        return;
      }
      if (exit === 'picker') {
        const picker = await within(inlineStage).findByLabelText(/camera/i, {
          selector: 'select#select-camera-link',
        });
        const other = await within(picker).findByRole<HTMLOptionElement>('option', {
          name: /CAM-02/,
        });
        fireEvent.change(picker, { target: { value: other.value } });
        await waitFor(() => expect(router.state.location.search).toContain(other.value));
        fireEvent.click(within(inlineStage).getByRole('button', { name: 'Close' }));
        expect(new URLSearchParams(router.state.location.search).get('cameraId')).toBe(other.value);
        return;
      }
      expect(screen.queryByTestId('camera-ppe-policy-panel')).toBeNull();
      expect(screen.getByTestId('camera-workspace-tab-regions').getAttribute('aria-pressed')).toBe(
        'true',
      );

      // Load reference & draw 1 unsaved vertex
      const getRefBtn = await within(inlineStage).findByRole('button', {
        name: 'Get configuration image',
      });
      await waitFor(() => expect((getRefBtn as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(getRefBtn);
      const startDrawBtn = await within(inlineStage).findByRole('button', {
        name: 'Start Drawing Region',
      });
      await waitFor(() => expect((startDrawBtn as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(startDrawBtn);
      fireEvent.change(await within(inlineStage).findByLabelText('Point X (0–1)'), {
        target: { value: '0.25' },
      });
      fireEvent.change(within(inlineStage).getByLabelText('Point Y (0–1)'), {
        target: { value: '0.35' },
      });
      fireEvent.click(within(inlineStage).getByRole('button', { name: 'Add Point' }));

      fireEvent.click(screen.getByRole('link', { name: 'Monitor cameras' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Keep editing' }));
      expect(router.state.location.pathname).toBe('/camera-setup');
      const unload = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(unload);
      expect(unload.defaultPrevented).toBe(true);

      // The polygon belongs to this camera. Switching tasks should not discard it.
      fireEvent.click(screen.getByTestId('selected-camera-open-ppe'));
      const ppePanel = await screen.findByTestId('camera-ppe-policy-panel');
      expect(inlineStage.closest('[hidden]')).toBeTruthy();
      expect(
        within(ppePanel)
          .getByRole('button', { name: 'Camera PPE policy' })
          .getAttribute('aria-expanded'),
      ).toBe('true');
      expect(await screen.findByTestId('camera-ppe-default-summary')).toBeTruthy();
      const vest = await within(ppePanel).findByRole('checkbox', { name: 'Safety vest' });
      fireEvent.click(vest);
      expect(screen.getByTestId('selected-camera-open-ppe').textContent).toContain('Unsaved');
      fireEvent.click(within(ppePanel).getByRole('button', { name: 'Camera PPE policy' }));
      fireEvent.click(within(ppePanel).getByRole('button', { name: 'Keep editing' }));
      expect((vest as HTMLInputElement).checked).toBe(true);
      await act(async () => {
        await router.navigate(-1);
      });
      fireEvent.click(await screen.findByRole('button', { name: 'Keep editing' }));
      expect((vest as HTMLInputElement).checked).toBe(true);
      fireEvent.click(screen.getByTestId('camera-workspace-tab-regions'));
      expect(inlineStage.closest('[hidden]')).toBeNull();
      expect(within(inlineStage).getByText(/Points:\s*1\s*\/\s*32/i)).toBeTruthy();
      expect(ppePanel.closest('[hidden]')).toBeTruthy();
      expect(screen.getByTestId('camera-workspace-tab-regions').textContent).toContain('Unsaved');
      expect(new URLSearchParams(router.state.location.search).get('action')).toBe('regions');
      fireEvent.click(screen.getByTestId('selected-camera-open-ppe'));
      expect(new URLSearchParams(router.state.location.search).get('action')).toBe('ppe');
      expect(await screen.findByRole('checkbox', { name: 'Safety vest' })).toBe(vest);
      expect((vest as HTMLInputElement).checked).toBe(true);
      const selected = within(screen.getByTestId('camera-setup-source-list')).getByRole('button', {
        pressed: true,
      });
      fireEvent.click(selected);
      expect(inlineStage.closest('[hidden]')).toBeTruthy();
      expect(screen.getByRole('checkbox', { name: 'Safety vest' })).toBe(vest);
      expect(new URLSearchParams(router.state.location.search).get('action')).toBe('ppe');
      if (exit === 'site') {
        const picker = screen.getByLabelText('Site', { selector: 'select#camera-setup-site' });
        fireEvent.change(picker, { target: { value: secondSite } });
        expect(router.state.location.search).toContain(SITE_ID);
        fireEvent.click(await screen.findByRole('button', { name: 'Discard changes' }));
        await waitFor(() => expect(router.state.location.search).toBe('?siteId=' + secondSite));
        expect(screen.queryByRole('button', { name: 'Discard changes' })).toBeNull();
        return;
      }
      await act(async () => {
        await router.navigate(-1);
      });
      fireEvent.click(await screen.findByRole('button', { name: 'Discard changes' }));
      await waitFor(() => expect(router.state.location.pathname).not.toBe('/camera-setup'));
    } finally {
      globalThis.Image = origImage;
      expect(
        consoleError.mock.calls.some(
          (args) =>
            args.join(' ').includes('Cannot update a component') &&
            args.join(' ').includes('CameraGuidedStepEvidenceGate'),
        ),
      ).toBe(false);
    }
  });

  it('surfaces sticky Apply saved configuration bar when worker is pending, retries with identical commandId, reports honest ACK, and hides for read-only or LOADED worker', async () => {
    const user = userEvent.setup();
    const nowIso = new Date().toISOString();
    const resume = vi
      .fn()
      .mockRejectedValueOnce(new SourceSetupError(503))
      .mockResolvedValue({
        state: 'STARTED',
        sourceRevision: 3,
        configurationVersion: 5,
        currentGenerationId: 'gen-2',
        viewRevision: 1,
        bundleSha256: 'a'.repeat(64),
      });
    const sourceClient: CameraSourceClient = {
      hosts: async () => [
        {
          id: 'edge-1',
          label: 'Site Edge Host',
          available: true,
          capabilities: {
            sourceKinds: ['WEBCAM', 'RTSP'],
            webcams: [{ id: 'usb0', label: 'USB 0' }],
            videos: [],
            browserCameraSupported: false,
            applySupported: true,
            configurationResumeSupported: true,
            sourceRevision: 3,
          },
        },
      ],
      probe: vi.fn(),
      resume,
    };

    const pendingStatusClient = {
      getCameraApplicationStatus: vi.fn().mockResolvedValue({
        siteId: SITE_ID,
        cameraId: CAM_ID,
        desiredRevision: 5,
        reportedRevision: 4,
        applicationState: 'PENDING',
        viewValidity: 'UNCONFIRMED',
        reasonCode: null,
        lastReceiptAt: nowIso,
        observedAt: nowIso,
      } satisfies CameraApplicationStatus),
    };

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { rerender } = render(
      <QueryClientProvider client={queryClient}>
        <CameraApplySavedBar
          apiUrl={API_URL}
          token="tok"
          siteId={SITE_ID}
          camera={CAM_ACTIVE}
          setupKey={['sticky-apply-test']}
          canWrite={true}
          statusContext={{
            setupKey: ['sticky-apply-test'],
            token: 'tok',
            siteId: SITE_ID,
            client: pendingStatusClient,
            enabled: true,
            onUnauthorized: vi.fn(),
          }}
          onUnauthorized={vi.fn()}
          client={sourceClient}
        />
      </QueryClientProvider>,
    );

    const applyBtn = await screen.findByTestId('camera-sticky-apply-btn');
    await user.click(applyBtn);
    await waitFor(() =>
      expect(applyBtn.textContent).toMatch(/Retry the same request|Thử lại cùng yêu cầu/),
    );
    await user.click(applyBtn);
    await screen.findByText(/Check configuration status|Kiểm tra trạng thái cấu hình/);
    expect(resume).toHaveBeenCalledTimes(2);
    expect(resume.mock.calls[1]?.[5]).toEqual(resume.mock.calls[0]?.[5]);

    // An accepted command can still be rejected by the worker. Reading the
    // receipt must not dispatch a third command.
    pendingStatusClient.getCameraApplicationStatus.mockResolvedValue({
      siteId: SITE_ID,
      cameraId: CAM_ID,
      desiredRevision: 5,
      reportedRevision: 5,
      applicationState: 'REJECTED',
      viewValidity: 'UNCONFIRMED',
      reasonCode: 'NO_WORKER_GENERATION',
      lastReceiptAt: nowIso,
      observedAt: nowIso,
    });
    await user.click(
      await screen.findByRole('button', {
        name: /Refresh AI status|Làm mới trạng thái AI/i,
      }),
    );
    expect(await screen.findByTestId('camera-apply-rejected-guidance')).toBeTruthy();
    expect(screen.queryByTestId('camera-sticky-apply-btn')).toBeNull();
    expect(resume).toHaveBeenCalledTimes(2);

    // Read-only users never see Apply saved configuration
    rerender(
      <QueryClientProvider client={queryClient}>
        <CameraApplySavedBar
          apiUrl={API_URL}
          token="tok"
          siteId={SITE_ID}
          camera={CAM_ACTIVE}
          setupKey={['sticky-apply-readonly']}
          canWrite={false}
          onUnauthorized={vi.fn()}
          client={sourceClient}
        />
      </QueryClientProvider>,
    );
    expect(screen.queryByTestId('camera-sticky-apply-bar')).toBeNull();
  });

  it('shares ONE resume controller across sticky Apply bar and embedded CameraSourceSetupPanel: renders only one Apply control and mutually blocks concurrent resume vs source probe/apply', async () => {
    const user = userEvent.setup();
    let resolveResume: ((value: unknown) => void) | undefined;
    let resolveApply: ((value: unknown) => void) | undefined;

    const resume = vi.fn().mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveResume = resolve;
        }),
    );
    const apply = vi.fn().mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveApply = resolve;
        }),
    );
    const probe = vi.fn().mockResolvedValue({
      state: 'TESTED',
      receiptId: 'receipt-live-1',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      sourceKind: 'LIVE',
      frame: {
        width: 640,
        height: 360,
        capturedAt: new Date().toISOString(),
        imageDataUrl: 'data:image/jpeg;base64,/9j/2Q==',
      },
    });
    const sourceClient: CameraSourceClient = {
      hosts: async () => [
        {
          id: 'edge-1',
          label: 'Site Edge Host',
          available: true,
          capabilities: {
            sourceKinds: ['WEBCAM', 'RTSP'],
            webcams: [{ id: 'usb0', label: 'USB 0' }],
            videos: [],
            browserCameraSupported: false,
            applySupported: true,
            configurationResumeSupported: true,
            sourceRevision: 3,
          },
        },
      ],
      probe,
      apply,
      resume,
    };

    function SharedOwnerHarness({ version }: { version: number }) {
      const camera = { ...CAM_ACTIVE, configurationVersion: version };
      const controller = useCameraSourceResumeController({
        apiUrl: API_URL,
        token: 'tok',
        siteId: SITE_ID,
        camera,
        setupKey: ['shared-owner'],
        canWrite: true,
        enabled: true,
        onUnauthorized: vi.fn(),
        client: sourceClient,
      });
      return (
        <div>
          <CameraApplySavedBar
            apiUrl={API_URL}
            token="tok"
            siteId={SITE_ID}
            camera={camera}
            setupKey={['shared-owner']}
            canWrite={true}
            controller={controller}
            alwaysShowWhenSupported
            onUnauthorized={vi.fn()}
            client={sourceClient}
          />
          <CameraSourceSetupPanel
            embedded
            apiUrl={API_URL}
            token="tok"
            siteId={SITE_ID}
            camera={camera}
            setupKey={['shared-owner']}
            canWrite={true}
            resumeController={controller}
            onUnauthorized={vi.fn()}
            client={sourceClient}
          />
        </div>
      );
    }

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { rerender } = render(
      <QueryClientProvider client={queryClient}>
        <SharedOwnerHarness version={5} />
      </QueryClientProvider>,
    );

    const applyBarBtn = (await screen.findByTestId('camera-sticky-apply-btn')) as HTMLButtonElement;
    // Exactly ONE Apply saved configuration button across both header bar and embedded source panel
    expect(
      screen.getAllByRole('button', {
        name: /Apply saved configuration|Áp dụng cấu hình đã lưu/,
      }),
    ).toHaveLength(1);
    expect(screen.queryByTestId('camera-source-resume-card')).toBeNull();

    // Select USB device so Test connection would otherwise be enabled
    await user.selectOptions(await screen.findByLabelText(/Device|Thiết bị/), 'usb0');
    const testBtn = screen.getByRole('button', {
      name: /Test connection|Kiểm tra kết nối/,
    }) as HTMLButtonElement;
    expect(testBtn.disabled).toBe(false);

    // 1) While global resume is in-flight, embedded source probe/activation controls are blocked
    await user.click(applyBarBtn);
    await waitFor(() => expect(resume).toHaveBeenCalledTimes(1));
    expect(applyBarBtn.disabled).toBe(true);
    expect(testBtn.disabled).toBe(true);

    resolveResume?.({
      state: 'STARTED',
      commandId: 'ignored',
      sourceRevision: 3,
      configurationVersion: 5,
      currentGenerationId: '99999999-9999-4999-8999-999999999901',
      viewRevision: 1,
      bundleSha256: 'a'.repeat(64),
    });
    await waitFor(() => expect(testBtn.disabled).toBe(false));

    // Bump config version to v6 so resume button becomes eligible again, then start live source activation
    rerender(
      <QueryClientProvider client={queryClient}>
        <SharedOwnerHarness version={6} />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(applyBarBtn.disabled).toBe(false));

    await user.click(testBtn);
    const activateBtn = (await screen.findByRole('button', {
      name: /Save and activate|Lưu và kích hoạt/,
    })) as HTMLButtonElement;

    // 2) While source activation (apply) is pending, sticky Apply saved configuration button is blocked
    await user.click(activateBtn);
    await user.click(
      await screen.findByRole('button', {
        name: /Confirm source replacement|Xác nhận đổi nguồn/,
      }),
    );
    await waitFor(() => expect(apply).toHaveBeenCalledTimes(1));
    expect(applyBarBtn.disabled).toBe(true);
    fireEvent.click(applyBarBtn);
    expect(resume).toHaveBeenCalledTimes(1);

    resolveApply?.({
      state: 'RUNNING',
      commandId: 'apply-cmd-1',
      sourceKind: 'LIVE',
      sourceRevision: 4,
      currentGenerationId: '99999999-9999-4999-8999-999999999902',
    });
    await waitFor(() => expect(applyBarBtn.disabled).toBe(false));
  });

  it('keeps camera pagination, partial-page errors, and linked-camera notice accessible outside the hidden mobile list rail without duplicating controls', async () => {
    const user = userEvent.setup();
    const CAM_PAGE2_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
    const CAM_PAGE2: CameraResponse = {
      ...CAM_ACTIVE,
      id: CAM_PAGE2_ID,
      code: 'CAM-02',
      name: 'South Crane Camera',
      externalId: 'edge-south-02',
      configurationVersion: 2,
    };

    const listCameras = vi
      .fn<SmartSiteManagementClient['listCameras']>()
      .mockResolvedValueOnce({
        items: [CAM_ACTIVE],
        total: 2,
      } satisfies Page<CameraResponse>)
      .mockRejectedValueOnce(new Error('Page 2 transient failure'))
      .mockResolvedValueOnce({
        items: [CAM_PAGE2],
        total: 2,
      } satisfies Page<CameraResponse>);

    mockUseManagementClient.mockReturnValue({
      listSites: vi.fn<SmartSiteManagementClient['listSites']>().mockResolvedValue({
        items: [
          {
            id: SITE_ID,
            code: 'SITE-01',
            name: 'Alpha Site',
            createdAt: '2026-11-01T00:00:00.000Z',
          },
        ],
        total: 1,
      } satisfies Page<SiteResponse>),
      listCameras,
      getCamera: vi.fn<SmartSiteManagementClient['getCamera']>().mockResolvedValue(CAM_ACTIVE),
      getCameraApplicationStatus: vi
        .fn<SmartSiteManagementClient['getCameraApplicationStatus']>()
        .mockResolvedValue({
          siteId: SITE_ID,
          cameraId: CAM_ID,
          desiredRevision: 5,
          reportedRevision: 5,
          applicationState: 'LOADED',
          viewValidity: 'UNCONFIRMED',
          reasonCode: null,
          lastReceiptAt: new Date().toISOString(),
          observedAt: new Date().toISOString(),
        } satisfies CameraApplicationStatus),
      listZones: vi.fn<SmartSiteManagementClient['listZones']>().mockResolvedValue({
        items: [],
        total: 0,
      } satisfies Page<ZoneResponse>),
      listRegions: vi.fn<SmartSiteManagementClient['listRegions']>().mockResolvedValue({
        items: [],
        total: 0,
      } satisfies Page<RegionResponse>),
      readSavedPpePolicy: vi.fn().mockResolvedValue({
        cameraId: CAM_ID,
        regionId: null,
        configurationVersion: 5,
        savedRevision: 5,
        policy: { mode: 'EXPLICIT', requiredPpe: ['HARD_HAT'] },
      }),
    });

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[`/camera-setup?siteId=${SITE_ID}&cameraId=${CAM_PAGE2_ID}`]}>
          <CameraSetupView apiUrl={API_URL} sharedSession={makeSession()} />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const loadMoreBtn = await screen.findByTestId('camera-setup-load-more');
    const linkedNotice = screen.getByTestId('camera-setup-linked-notice');
    const sourceRail = screen.getByTestId('camera-setup-source-rail');
    const sourceList = screen.getByTestId('camera-setup-source-list');

    // Tall card list remains hidden on mobile, while the rail wrapper stays visible for pagination/status/error
    expect(sourceList.className.split(/\s+/)).toContain('hidden');
    expect(sourceList.className.split(/\s+/)).toContain('lg:block');
    expect(sourceRail.className.split(/\s+/)).not.toContain('hidden');

    // Single source of truth: no duplicated Load more buttons or linked-camera notices across mobile/desktop
    expect(screen.getAllByTestId('camera-setup-load-more')).toHaveLength(1);
    expect(screen.getAllByTestId('camera-setup-linked-notice')).toHaveLength(1);
    expect(sourceList.contains(loadMoreBtn)).toBe(false);
    expect(sourceList.contains(linkedNotice)).toBe(false);

    // Partial-page loadMore failure surfaces alert outside the hidden card list while allowing retry
    await user.click(loadMoreBtn);
    const alert = await screen.findByRole('alert');
    expect(sourceList.contains(alert)).toBe(false);
    expect(sourceRail.className.split(/\s+/)).not.toContain('hidden');

    // Retrying Load more fetches page 2, clears the deep-link notice, and populates the native mobile camera picker
    await user.click(loadMoreBtn);
    const quickSelect = (await screen.findByTestId(
      'camera-setup-quick-select',
    )) as HTMLSelectElement;
    await waitFor(() => expect(screen.queryByTestId('camera-setup-load-more')).toBeNull());
    expect(screen.queryByTestId('camera-setup-linked-notice')).toBeNull();
    // Once pagination/notice/error clear, the mobile rail wrapper returns to hidden lg:block
    expect(sourceRail.className.split(/\s+/)).toContain('hidden');

    // Page-2 camera is selectable via the mobile native picker
    expect(Array.from(quickSelect.options).map((o) => o.value)).toEqual([CAM_ID, CAM_PAGE2_ID]);
    await user.selectOptions(quickSelect, CAM_PAGE2_ID);
    expect(quickSelect.value).toBe(CAM_PAGE2_ID);
  });

  it('resets stale resume state (both prior success and prior error) after confirmed new-source apply and waits for refreshed caps revision before next resume', async () => {
    const user = userEvent.setup();
    let currentSourceRevision = 3;
    const pendingHostsRefresh: {
      resolve: ((hosts: Awaited<ReturnType<CameraSourceClient['hosts']>>) => void) | null;
    } = { resolve: null };
    let deferNextHostsFetch = false;

    const makeHostList = (rev: number) => [
      {
        id: 'edge-1',
        label: 'Site Edge Host',
        available: true,
        capabilities: {
          sourceKinds: ['WEBCAM', 'RTSP'] as ('WEBCAM' | 'RTSP')[],
          webcams: [{ id: 'usb0', label: 'USB 0' }],
          videos: [],
          browserCameraSupported: false,
          applySupported: true,
          configurationResumeSupported: true,
          sourceRevision: rev,
        },
      },
    ];

    const hosts = vi.fn<CameraSourceClient['hosts']>().mockImplementation(() => {
      if (deferNextHostsFetch) {
        deferNextHostsFetch = false;
        return new Promise((resolve) => {
          pendingHostsRefresh.resolve = resolve;
        });
      }
      return Promise.resolve(makeHostList(currentSourceRevision));
    });

    const probe = vi.fn<CameraSourceClient['probe']>().mockResolvedValue({
      state: 'TESTED',
      receiptId: 'receipt-live-fresh',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      sourceKind: 'LIVE',
      frame: {
        width: 640,
        height: 360,
        capturedAt: new Date().toISOString(),
        imageDataUrl: 'data:image/jpeg;base64,/9j/2Q==',
      },
    });

    const apply = vi.fn<NonNullable<CameraSourceClient['apply']>>().mockImplementation(async () => {
      currentSourceRevision += 1;
      return {
        state: 'RUNNING',
        commandId: `apply-cmd-rev-${currentSourceRevision}`,
        sourceKind: 'LIVE',
        sourceRevision: currentSourceRevision,
        currentGenerationId: `99999999-9999-4999-8999-99999999990${currentSourceRevision}`,
      };
    });

    const resume = vi
      .fn<NonNullable<CameraSourceClient['resume']>>()
      // 1st resume succeeds (and simulates own resume advancing host sourceRevision 3 -> 4)
      .mockImplementationOnce(async (_a, _t, _s, _c, _h, cmd) => {
        currentSourceRevision = 4;
        return {
          state: 'STARTED',
          commandId: cmd.commandId,
          sourceRevision: 4,
          configurationVersion: 5,
          currentGenerationId: '99999999-9999-4999-8999-999999999911',
          viewRevision: 1,
          bundleSha256: 'a'.repeat(64),
        };
      })
      // 2nd resume (after confirmed source apply rev 4 -> 5) fails 503
      .mockRejectedValueOnce(new SourceSetupError(503))
      // 3rd resume (after second confirmed source apply rev 5 -> 6) succeeds with fresh commandId & expectedRevision 6
      .mockImplementationOnce(async (_a, _t, _s, _c, _h, cmd) => ({
        state: 'STARTED',
        commandId: cmd.commandId,
        sourceRevision: 7,
        configurationVersion: 5,
        currentGenerationId: '99999999-9999-4999-8999-999999999912',
        viewRevision: 1,
        bundleSha256: 'b'.repeat(64),
      }));

    const sourceClient: CameraSourceClient = { hosts, probe, apply, resume };

    function SharedHarness() {
      const controller = useCameraSourceResumeController({
        apiUrl: API_URL,
        token: 'tok',
        siteId: SITE_ID,
        camera: CAM_ACTIVE,
        setupKey: ['stale-resume-reset'],
        canWrite: true,
        enabled: true,
        onUnauthorized: vi.fn(),
        client: sourceClient,
      });
      return (
        <div>
          <CameraApplySavedBar
            apiUrl={API_URL}
            token="tok"
            siteId={SITE_ID}
            camera={CAM_ACTIVE}
            setupKey={['stale-resume-reset']}
            canWrite={true}
            controller={controller}
            alwaysShowWhenSupported
            onUnauthorized={vi.fn()}
            client={sourceClient}
          />
          <CameraSourceSetupPanel
            embedded
            apiUrl={API_URL}
            token="tok"
            siteId={SITE_ID}
            camera={CAM_ACTIVE}
            setupKey={['stale-resume-reset']}
            canWrite={true}
            resumeController={controller}
            onUnauthorized={vi.fn()}
            client={sourceClient}
          />
        </div>
      );
    }

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <SharedHarness />
      </QueryClientProvider>,
    );

    const applyBarBtn = (await screen.findByTestId('camera-sticky-apply-btn')) as HTMLButtonElement;

    // 1) Initial resume succeeds on rev 3 -> own resume bumps host rev to 4; success state MUST remain intact (no blind reset)
    await user.click(applyBarBtn);
    await screen.findByText(/Check configuration status|Kiểm tra trạng thái cấu hình/);
    expect(resume.mock.calls[0]?.[5]).toMatchObject({
      expectedRevision: 3,
      expectedConfigurationVersion: 5,
    });
    await waitFor(() => expect(hosts).toHaveBeenCalledTimes(2));
    expect(applyBarBtn.disabled).toBe(true);

    // 2) Confirmed new-source apply on SAME host/camera/configVersion (rev 4 -> 5), holding hosts refresh to prove gate
    await user.selectOptions(await screen.findByLabelText(/Device|Thiết bị/), 'usb0');
    await user.click(screen.getByRole('button', { name: /Test connection|Kiểm tra kết nối/ }));
    const activateBtn = await screen.findByRole('button', {
      name: /Save and activate|Lưu và kích hoạt/,
    });
    deferNextHostsFetch = true;
    await user.click(activateBtn);
    await user.click(
      await screen.findByRole('button', {
        name: /Confirm source replacement|Xác nhận đổi nguồn/,
      }),
    );
    await waitFor(() => expect(apply).toHaveBeenCalledTimes(1));

    // Prior resume success banner cleared immediately, but Apply stays disabled until refreshed caps arrive
    expect(
      screen.queryByText(/Check configuration status|Kiểm tra trạng thái cấu hình/),
    ).toBeNull();
    expect(applyBarBtn.disabled).toBe(true);

    // Finish caps refresh with rev 5 -> Apply re-enables with fresh commandId & expectedRevision 5
    pendingHostsRefresh.resolve?.(makeHostList(currentSourceRevision));
    await waitFor(() => expect(applyBarBtn.disabled).toBe(false));

    // 3) Next resume fails 503 with expectedRevision 5 (stores failed commandId)
    await user.click(applyBarBtn);
    await waitFor(() =>
      expect(applyBarBtn.textContent).toMatch(/Retry the same request|Thử lại cùng yêu cầu/),
    );
    const failedCmd = resume.mock.calls[1]?.[5];
    expect(failedCmd).toMatchObject({
      expectedRevision: 5,
      expectedConfigurationVersion: 5,
    });
    expect(failedCmd?.commandId).not.toBe(resume.mock.calls[0]?.[5]?.commandId);

    // 4) Second confirmed new-source apply (rev 5 -> 6) clears failed retry state & stale commandId
    const changeSourceBtn = screen.queryByTestId('camera-source-change-toggle');
    if (changeSourceBtn) await user.click(changeSourceBtn);
    await user.click(screen.getByRole('button', { name: /Test connection|Kiểm tra kết nối/ }));
    const activateBtn2 = await screen.findByRole('button', {
      name: /Save and activate|Lưu và kích hoạt/,
    });
    await user.click(activateBtn2);
    await user.click(
      await screen.findByRole('button', {
        name: /Confirm source replacement|Xác nhận đổi nguồn/,
      }),
    );
    await waitFor(() => expect(apply).toHaveBeenCalledTimes(2));
    await waitFor(() => {
      expect(applyBarBtn.disabled).toBe(false);
      expect(applyBarBtn.textContent).toMatch(/Apply saved configuration|Áp dụng cấu hình đã lưu/);
    });

    // 5) Fresh resume sends brand-new commandId and updated expectedRevision 6
    await user.click(applyBarBtn);
    await screen.findByText(/Check configuration status|Kiểm tra trạng thái cấu hình/);
    const freshCmd = resume.mock.calls[2]?.[5];
    expect(freshCmd).toMatchObject({
      expectedRevision: 6,
      expectedConfigurationVersion: 5,
    });
    expect(freshCmd?.commandId).not.toBe(failedCmd?.commandId);
  });

  it('hides internal host labels from primary CameraApplySavedBar and keeps multi-host disambiguation inside collapsed details', async () => {
    const user = userEvent.setup();
    const resume = vi.fn().mockResolvedValue({
      state: 'STARTED',
      commandId: 'multi-host-cmd',
      sourceRevision: 4,
      configurationVersion: 5,
      currentGenerationId: '99999999-9999-4999-8999-999999999921',
      viewRevision: 1,
      bundleSha256: 'c'.repeat(64),
    });
    const singleHostClient: CameraSourceClient = {
      hosts: async () => [
        {
          id: 'edge-internal-1',
          label: 'Hidden Edge Box Alpha',
          available: true,
          capabilities: {
            sourceKinds: ['WEBCAM', 'RTSP'],
            webcams: [],
            videos: [],
            browserCameraSupported: false,
            applySupported: true,
            configurationResumeSupported: true,
            sourceRevision: 4,
          },
        },
      ],
      probe: vi.fn(),
      resume,
    };

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const { rerender } = render(
      <QueryClientProvider client={queryClient}>
        <CameraApplySavedBar
          apiUrl={API_URL}
          token="tok"
          siteId={SITE_ID}
          camera={CAM_ACTIVE}
          setupKey={['hide-host-single']}
          canWrite
          alwaysShowWhenSupported
          onUnauthorized={vi.fn()}
          client={singleHostClient}
        />
      </QueryClientProvider>,
    );

    const bar = await screen.findByTestId('camera-sticky-apply-bar');
    expect(bar.textContent).not.toContain('Hidden Edge Box Alpha');
    expect(bar.textContent).not.toContain('edge-internal-1');
    expect(within(bar).queryByRole('combobox')).toBeNull();

    // Multiple hosts -> selector lives strictly inside collapsed <details>, never a top-level combobox
    const multiHostClient: CameraSourceClient = {
      hosts: async () => [
        {
          id: 'edge-a',
          label: 'North Edge Host',
          available: true,
          capabilities: {
            sourceKinds: ['WEBCAM', 'RTSP'],
            webcams: [],
            videos: [],
            browserCameraSupported: false,
            applySupported: true,
            configurationResumeSupported: true,
            sourceRevision: 4,
          },
        },
        {
          id: 'edge-b',
          label: 'South Edge Host',
          available: true,
          capabilities: {
            sourceKinds: ['WEBCAM', 'RTSP'],
            webcams: [],
            videos: [],
            browserCameraSupported: false,
            applySupported: true,
            configurationResumeSupported: true,
            sourceRevision: 5,
          },
        },
      ],
      probe: vi.fn(),
      resume,
    };

    rerender(
      <QueryClientProvider client={queryClient}>
        <CameraApplySavedBar
          apiUrl={API_URL}
          token="tok"
          siteId={SITE_ID}
          camera={CAM_ACTIVE}
          setupKey={['hide-host-multi']}
          canWrite
          alwaysShowWhenSupported
          onUnauthorized={vi.fn()}
          client={multiHostClient}
        />
      </QueryClientProvider>,
    );

    const multiBar = await screen.findByTestId('camera-sticky-apply-bar');
    const hostDetails = (await within(multiBar).findByTestId(
      'camera-apply-host-details',
    )) as HTMLDetailsElement;
    expect(hostDetails.tagName).toBe('DETAILS');
    expect(hostDetails.open).toBe(false);
    const applyBtn = within(multiBar).getByTestId('camera-sticky-apply-btn') as HTMLButtonElement;
    expect(applyBtn.disabled).toBe(true);

    hostDetails.open = true;
    await user.selectOptions(within(hostDetails).getByRole('combobox'), 'edge-a');
    expect(applyBtn.disabled).toBe(false);
    await user.click(applyBtn);
    await waitFor(() => expect(resume).toHaveBeenCalledTimes(1));
    expect(resume.mock.calls[0]?.[4]).toBe('edge-a');
  });

  it('recovers a parked zone polygon draft after a PPE timeout retry advances the camera revision across task switches without invalidating another Site', async () => {
    const OTHER_SITE_ID = '22222222-2222-4222-8222-222222222222';
    const OTHER_CAM_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    const nowIso = new Date().toISOString();
    const expIso = new Date(Date.now() + 240_000).toISOString();
    const tinyJpegBytes = new Uint8Array([
      0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x01, 0x68, 0x02, 0x80, 0x01, 0x01, 0x11, 0x00,
      0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x00, 0xff, 0xd9,
    ]);
    const tinyJpeg = `data:image/jpeg;base64,${btoa(String.fromCharCode(...tinyJpegBytes))}`;
    const origImage = globalThis.Image;
    globalThis.Image = class MockImg {
      naturalWidth = 640;
      naturalHeight = 360;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      decode = () => Promise.resolve();
      set src(_v: string) {
        queueMicrotask(() => this.onload?.());
      }
    } as unknown as typeof Image;

    let cameraVersion = 5;
    let ppeItems: ('HARD_HAT' | 'SAFETY_VEST')[] = ['HARD_HAT'];
    let refCallCount = 0;

    const createPolicyReferenceRegion = vi
      .fn<SmartSiteManagementClient['createPolicyReferenceRegion']>()
      .mockImplementation(async (_tok, _siteId, _cameraId, command) => {
        cameraVersion += 1;
        return {
          configurationVersion: cameraVersion,
          region: {
            id: '77777777-7777-4777-8777-777777777701',
            cameraId: CAM_ID,
            zoneId: command.zoneId,
            polygon: command.polygon,
            coordinateSpace: 'NORMALIZED_0_1',
            version: 1,
            isActive: true,
            createdAt: nowIso,
            geometryConfirmation: {
              status: 'MANUALLY_CONFIRMED',
              referenceId: command.referenceId,
              viewRevision: command.viewRevision,
              confirmedByUserId: 'mgr-1',
              confirmedAt: nowIso,
            },
          },
          ppePolicy: {
            cameraId: CAM_ID,
            regionId: '77777777-7777-4777-8777-777777777701',
            configurationVersion: cameraVersion,
            savedRevision: cameraVersion,
            policy: command.ppePolicy,
          },
        };
      });

    const updateCameraPpePolicy = vi
      .fn<SmartSiteManagementClient['updateCameraPpePolicy']>()
      .mockRejectedValueOnce(new ApiError('timeout', 'Request timed out'))
      .mockImplementationOnce(async (_tok, _siteId, _cameraId, command) => {
        cameraVersion = 6;
        ppeItems = ['HARD_HAT', 'SAFETY_VEST'];
        return {
          cameraId: CAM_ID,
          commandId: command.commandId,
          configurationVersion: cameraVersion,
          viewRevision: 1,
          bundleSha256: 'a'.repeat(64),
          replayed: false,
        };
      });

    try {
      mockUseManagementClient.mockReturnValue({
        listSites: vi.fn<SmartSiteManagementClient['listSites']>().mockResolvedValue({
          items: [
            {
              id: SITE_ID,
              code: 'SITE-01',
              name: 'Alpha Site',
              createdAt: '2026-11-01T00:00:00.000Z',
            },
          ],
          total: 1,
        } satisfies Page<SiteResponse>),
        listCameras: vi
          .fn<SmartSiteManagementClient['listCameras']>()
          .mockImplementation(async () => ({
            items: [{ ...CAM_ACTIVE, configurationVersion: cameraVersion }],
            total: 1,
          })),
        getCamera: vi
          .fn<SmartSiteManagementClient['getCamera']>()
          .mockImplementation(async () => ({ ...CAM_ACTIVE, configurationVersion: cameraVersion })),
        getCameraApplicationStatus: vi
          .fn<SmartSiteManagementClient['getCameraApplicationStatus']>()
          .mockImplementation(async () => ({
            siteId: SITE_ID,
            cameraId: CAM_ID,
            desiredRevision: cameraVersion,
            reportedRevision: 4,
            applicationState: 'PENDING',
            viewValidity: 'UNCONFIRMED',
            reasonCode: null,
            lastReceiptAt: nowIso,
            observedAt: nowIso,
          })),
        listZones: vi.fn<SmartSiteManagementClient['listZones']>().mockResolvedValue({
          items: [
            {
              id: ZONE_ID,
              siteId: SITE_ID,
              code: 'Z-01',
              name: 'Excavation Area',
              type: 'STANDARD',
              restrictionPolicy: 'NONE',
              requiredPpe: ['HARD_HAT'],
              configurationLocked: false,
              createdAt: '2026-11-01T00:00:00.000Z',
            },
          ],
          total: 1,
        } satisfies Page<ZoneResponse>),
        listRegions: vi.fn<SmartSiteManagementClient['listRegions']>().mockResolvedValue({
          items: [],
          total: 0,
        } satisfies Page<RegionResponse>),
        getCameraConfigurationReference: vi.fn().mockImplementation(async () => {
          refCallCount += 1;
          const sha = (refCallCount === 1 ? 'a' : 'b').repeat(64);
          return {
            viewValidity: 'UNCONFIRMED',
            image: {
              schemaVersion: 1,
              purpose: 'REGION_CONFIGURATION',
              sourceKind: 'LIVE',
              siteId: SITE_ID,
              cameraId: CAM_ID,
              configurationVersion: cameraVersion,
              referenceExpiresAt: expIso,
              frame: {
                cameraExternalId: CAM_ACTIVE.externalId,
                sessionId: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
                sequenceNumber: String(refCallCount),
                capturedAt: nowIso,
                width: 640,
                height: 360,
                imageDataUrl: tinyJpeg,
                imageSha256: sha,
              },
            },
            reference: {
              schemaVersion: '1.0.0',
              purpose: 'REGION_CONFIGURATION',
              sourceKind: 'LIVE',
              referenceId: `66666666-6666-4666-8666-66666666660${refCallCount}`,
              siteId: SITE_ID,
              cameraId: CAM_ID,
              sessionId: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
              imageSha256: sha,
              width: 640,
              height: 360,
              capturedAt: nowIso,
              issuedAt: nowIso,
              expiresAt: expIso,
              configurationVersion: cameraVersion,
              viewRevision: 1,
            },
          };
        }),
        readSavedPpePolicy: vi.fn().mockImplementation(async () => ({
          cameraId: CAM_ID,
          regionId: null,
          configurationVersion: cameraVersion,
          savedRevision: cameraVersion,
          policy: { mode: 'EXPLICIT', requiredPpe: ppeItems },
        })),
        updateCameraPpePolicy,
        createPolicyReferenceRegion,
      });

      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const otherSiteCamerasKey = [
        'ppe-monitoring',
        API_URL,
        'scope-single-task',
        99,
        OTHER_SITE_ID,
        'cameras-for-region',
      ];
      const otherSitePolicyKey = [
        'region-create-policy',
        API_URL,
        'scope-single-task',
        1,
        99,
        OTHER_SITE_ID,
        OTHER_CAM_ID,
        1,
      ];
      queryClient.setQueryData(otherSiteCamerasKey, { pages: [], pageParams: [0] });
      queryClient.setQueryData(otherSitePolicyKey, {
        cameraId: OTHER_CAM_ID,
        regionId: null,
        configurationVersion: 1,
        savedRevision: 1,
        policy: null,
      });

      render(
        <QueryClientProvider client={queryClient}>
          <MemoryRouter initialEntries={[`/camera-setup?siteId=${SITE_ID}&cameraId=${CAM_ID}`]}>
            <CameraSetupView apiUrl={API_URL} sharedSession={makeSession()} />
          </MemoryRouter>
        </QueryClientProvider>,
      );

      // 1) Draw a 4-point zone polygon draft + inherit PPE rule on v5
      fireEvent.click(await screen.findByTestId('camera-workspace-tab-regions'));
      const inlineStage = await screen.findByTestId('camera-setup-inline-region-stage');
      const getRefBtn = await within(inlineStage).findByRole('button', {
        name: 'Get configuration image',
      });
      await waitFor(() => expect((getRefBtn as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(getRefBtn);

      const startDrawBtn = await within(inlineStage).findByRole('button', {
        name: 'Start Drawing Region',
      });
      await waitFor(() => expect((startDrawBtn as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(startDrawBtn);

      const expectedPoints = [
        [0.15, 0.2],
        [0.75, 0.2],
        [0.75, 0.8],
        [0.15, 0.8],
      ] as const;
      const xInput = await within(inlineStage).findByLabelText('Point X (0–1)');
      const yInput = within(inlineStage).getByLabelText('Point Y (0–1)');
      const addPointBtn = within(inlineStage).getByRole('button', { name: 'Add Point' });
      for (const [x, y] of expectedPoints) {
        fireEvent.change(xInput, { target: { value: String(x) } });
        fireEvent.change(yInput, { target: { value: String(y) } });
        fireEvent.click(addPointBtn);
      }
      expect(within(inlineStage).getByText(/Points:\s*4\s*\/\s*32/i)).toBeTruthy();

      const regionPolicyMode = (await within(inlineStage).findByLabelText(
        'Policy mode',
      )) as HTMLSelectElement;
      fireEvent.change(regionPolicyMode, { target: { value: 'INHERIT' } });

      // 2) Switch to PPE policy tab (parking the polygon draft), hit PPE save timeout, then retry to v6
      fireEvent.click(screen.getByTestId('selected-camera-open-ppe'));
      expect(inlineStage.closest('[hidden]')).toBeTruthy();
      const ppePanel = await screen.findByTestId('camera-ppe-policy-panel');
      fireEvent.click(await within(ppePanel).findByRole('checkbox', { name: 'Safety vest' }));
      const savePpeBtn = within(ppePanel).getByRole<HTMLButtonElement>('button', {
        name: 'Save PPE policy',
      });
      fireEvent.click(savePpeBtn);

      const ppeTimeoutAlert = await within(ppePanel).findByRole('alert');
      await waitFor(() => expect(document.activeElement).toBe(ppeTimeoutAlert));

      fireEvent.click(savePpeBtn);
      await waitFor(() => expect(updateCameraPpePolicy).toHaveBeenCalledTimes(2));
      expect(updateCameraPpePolicy.mock.calls[1]?.[3]).toEqual(
        updateCameraPpePolicy.mock.calls[0]?.[3],
      );
      await within(ppePanel).findByText(/Saved config: v6/i);

      // Site isolation: saving PPE on SITE_ID must not invalidate OTHER_SITE_ID region/policy caches
      expect(queryClient.getQueryState(otherSiteCamerasKey)?.isInvalidated).toBe(false);
      expect(queryClient.getQueryState(otherSitePolicyKey)?.isInvalidated).toBe(false);

      // 3) Return to Monitoring areas -> parked 4-point draft is preserved and immediately offers v6 reference reload
      fireEvent.click(screen.getByTestId('camera-workspace-tab-regions'));
      expect(inlineStage.closest('[hidden]')).toBeNull();
      expect(within(inlineStage).getByText(/Points:\s*4\s*\/\s*32/i)).toBeTruthy();

      const staleBanner = await within(inlineStage).findByTestId('polygon-stale-revision-banner');
      expect(staleBanner.textContent).toMatch(/v5.*v6|version 5.*6/i);
      const saveRegionBtn = within(inlineStage).getByRole<HTMLButtonElement>('button', {
        name: 'Save Region',
      });
      expect(saveRegionBtn.disabled).toBe(true);

      // 4) Reload v6 reference image, accept it while preserving all 4 points, reconfirm view, and save v6 -> v7 cleanly
      fireEvent.click(within(inlineStage).getByTestId('polygon-stale-reload-reference'));
      fireEvent.click(
        await within(inlineStage).findByRole('button', { name: 'Use new reference' }),
      );
      expect(within(inlineStage).getByText(/Points:\s*4\s*\/\s*32/i)).toBeTruthy();

      const consentBox = within(
        within(inlineStage).getByTestId('region-reference-view-consent'),
      ).getByRole('checkbox');
      fireEvent.click(consentBox);
      await waitFor(() => expect(saveRegionBtn.disabled).toBe(false));
      fireEvent.click(saveRegionBtn);

      await waitFor(() => expect(createPolicyReferenceRegion).toHaveBeenCalledTimes(1));
      expect(createPolicyReferenceRegion.mock.calls[0]?.[3]).toMatchObject({
        zoneId: ZONE_ID,
        expectedConfigurationVersion: 6,
        referenceId: '66666666-6666-4666-8666-666666666602',
        viewRevision: 1,
        confirmReferenceView: true,
        ppePolicy: { mode: 'INHERIT' },
        polygon: { coordinates: expectedPoints.map(([x, y]) => [x, y]) },
      });
    } finally {
      globalThis.Image = origImage;
    }
  });

  it('preserves selected second camera, loaded reference, and restores error focus when switching tabs across Zone and PPE failures', async () => {
    const CAM_2_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
    const ZONE_2_ID = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc2';
    const CAM_2: CameraResponse = {
      ...CAM_ACTIVE,
      id: CAM_2_ID,
      code: 'CAM-02',
      name: 'South Yard Camera',
      externalId: 'edge-south-02',
      configurationVersion: 5,
    };
    const nowIso = new Date().toISOString();
    const expIso = new Date(Date.now() + 240_000).toISOString();
    const sha = 'd'.repeat(64);
    const tinyJpegBytes = new Uint8Array([
      0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x01, 0x68, 0x02, 0x80, 0x01, 0x01, 0x11, 0x00,
      0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x00, 0xff, 0xd9,
    ]);
    const tinyJpeg = `data:image/jpeg;base64,${btoa(String.fromCharCode(...tinyJpegBytes))}`;
    const origImage = globalThis.Image;
    globalThis.Image = class MockImg {
      naturalWidth = 640;
      naturalHeight = 360;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      decode = () => Promise.resolve();
      set src(_v: string) {
        queueMicrotask(() => this.onload?.());
      }
    } as unknown as typeof Image;

    const getCameraConfigurationReference = vi.fn().mockResolvedValue({
      viewValidity: 'UNCONFIRMED',
      image: {
        schemaVersion: 1,
        purpose: 'REGION_CONFIGURATION',
        sourceKind: 'LIVE',
        siteId: SITE_ID,
        cameraId: CAM_2_ID,
        configurationVersion: 5,
        referenceExpiresAt: expIso,
        frame: {
          cameraExternalId: CAM_2.externalId,
          sessionId: 'ffffffff-ffff-4fff-8fff-fffffffffff2',
          sequenceNumber: '1',
          capturedAt: nowIso,
          width: 640,
          height: 360,
          imageDataUrl: tinyJpeg,
          imageSha256: sha,
        },
      },
      reference: {
        schemaVersion: '1.0.0',
        purpose: 'REGION_CONFIGURATION',
        sourceKind: 'LIVE',
        referenceId: '66666666-6666-4666-8666-666666666622',
        siteId: SITE_ID,
        cameraId: CAM_2_ID,
        sessionId: 'ffffffff-ffff-4fff-8fff-fffffffffff2',
        imageSha256: sha,
        width: 640,
        height: 360,
        capturedAt: nowIso,
        issuedAt: nowIso,
        expiresAt: expIso,
        configurationVersion: 5,
        viewRevision: 1,
      },
    });
    const createPolicyReferenceRegion = vi
      .fn<SmartSiteManagementClient['createPolicyReferenceRegion']>()
      .mockRejectedValueOnce(new ApiError('timeout', 'Region save timed out'));
    const updateCameraPpePolicy = vi
      .fn<SmartSiteManagementClient['updateCameraPpePolicy']>()
      .mockRejectedValueOnce(new ApiError('timeout', 'PPE save timed out'))
      .mockImplementationOnce(async (_tok, _siteId, cameraId, command) => ({
        cameraId,
        commandId: command.commandId,
        configurationVersion: 6,
        viewRevision: 1,
        bundleSha256: 'e'.repeat(64),
        replayed: false,
      }));

    try {
      mockUseManagementClient.mockReturnValue({
        listSites: vi.fn<SmartSiteManagementClient['listSites']>().mockResolvedValue({
          items: [
            {
              id: SITE_ID,
              code: 'SITE-01',
              name: 'Alpha Site',
              createdAt: '2026-11-01T00:00:00.000Z',
            },
          ],
          total: 1,
        } satisfies Page<SiteResponse>),
        listCameras: vi.fn<SmartSiteManagementClient['listCameras']>().mockResolvedValue({
          items: [CAM_ACTIVE, CAM_2],
          total: 2,
        } satisfies Page<CameraResponse>),
        getCamera: vi
          .fn<SmartSiteManagementClient['getCamera']>()
          .mockImplementation(async (_tok, _siteId, camId) =>
            camId === CAM_2_ID ? CAM_2 : CAM_ACTIVE,
          ),
        getCameraApplicationStatus: vi
          .fn<SmartSiteManagementClient['getCameraApplicationStatus']>()
          .mockImplementation(async (_tok, siteId, cameraId) => ({
            siteId,
            cameraId,
            desiredRevision: 5,
            reportedRevision: 4,
            applicationState: 'PENDING',
            viewValidity: 'UNCONFIRMED',
            reasonCode: null,
            lastReceiptAt: nowIso,
            observedAt: nowIso,
          })),
        listZones: vi.fn<SmartSiteManagementClient['listZones']>().mockResolvedValue({
          items: [
            {
              id: ZONE_ID,
              siteId: SITE_ID,
              code: 'Z-01',
              name: 'Excavation Area',
              type: 'STANDARD',
              restrictionPolicy: 'NONE',
              requiredPpe: ['HARD_HAT'],
              configurationLocked: false,
              createdAt: '2026-11-01T00:00:00.000Z',
            },
            {
              id: ZONE_2_ID,
              siteId: SITE_ID,
              code: 'Z-02',
              name: 'Crane Bay',
              type: 'STANDARD',
              restrictionPolicy: 'NONE',
              requiredPpe: ['HARD_HAT', 'SAFETY_VEST'],
              configurationLocked: false,
              createdAt: '2026-11-01T00:00:00.000Z',
            },
          ],
          total: 2,
        } satisfies Page<ZoneResponse>),
        listRegions: vi.fn<SmartSiteManagementClient['listRegions']>().mockResolvedValue({
          items: [],
          total: 0,
        } satisfies Page<RegionResponse>),
        getCameraConfigurationReference,
        readSavedPpePolicy: vi.fn().mockImplementation(async (_tok, _siteId, cameraId) => ({
          cameraId,
          regionId: null,
          configurationVersion: 5,
          savedRevision: 5,
          policy: { mode: 'EXPLICIT', requiredPpe: ['HARD_HAT'] },
        })),
        updateCameraPpePolicy,
        createPolicyReferenceRegion,
      });

      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const router = createMemoryRouter(
        [
          {
            path: '/camera-setup',
            element: (
              <CameraDraftNavigation>
                <CameraSetupView apiUrl={API_URL} sharedSession={makeSession()} />
              </CameraDraftNavigation>
            ),
          },
        ],
        { initialEntries: [`/camera-setup?siteId=${SITE_ID}`] },
      );
      render(
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>,
      );

      // 1) Select second camera CAM-02, open Monitoring areas, choose Zone 2, load reference image (before drawing)
      const selectCam2Btn = await screen.findByRole('button', { name: 'Select CAM-02' });
      fireEvent.click(selectCam2Btn);
      await waitFor(() =>
        expect(new URLSearchParams(router.state.location.search).get('cameraId')).toBe(CAM_2_ID),
      );

      fireEvent.click(screen.getByTestId('camera-workspace-tab-regions'));
      const inlineStage = await screen.findByTestId('camera-setup-inline-region-stage');
      const zoneSelect = (await within(inlineStage).findByLabelText(
        'Select Zone',
      )) as HTMLSelectElement;
      fireEvent.change(zoneSelect, { target: { value: ZONE_2_ID } });
      expect(zoneSelect.value).toBe(ZONE_2_ID);

      const getRefBtn = await within(inlineStage).findByRole('button', {
        name: 'Get configuration image',
      });
      await waitFor(() => expect((getRefBtn as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(getRefBtn);
      const startDrawBtn = await within(inlineStage).findByRole('button', {
        name: 'Start Drawing Region',
      });
      await waitFor(() => expect((startDrawBtn as HTMLButtonElement).disabled).toBe(false));
      expect(getCameraConfigurationReference).toHaveBeenCalledTimes(1);

      // 2) Switch to PPE policy BEFORE adding points, then return to Monitoring areas:
      //    selected camera CAM-02, Zone 2, and the loaded reference image must survive without re-fetching
      fireEvent.click(screen.getByTestId('selected-camera-open-ppe'));
      await screen.findByTestId('camera-ppe-policy-panel');
      expect(new URLSearchParams(router.state.location.search).get('cameraId')).toBe(CAM_2_ID);

      fireEvent.click(screen.getByTestId('camera-workspace-tab-regions'));
      expect(new URLSearchParams(router.state.location.search).get('cameraId')).toBe(CAM_2_ID);
      const returnedStage = screen.getByTestId('camera-setup-inline-region-stage');
      expect(returnedStage).toBe(inlineStage);
      expect(returnedStage.closest('[hidden]')).toBeNull();
      expect((within(returnedStage).getByLabelText('Select Zone') as HTMLSelectElement).value).toBe(
        ZONE_2_ID,
      );
      const returnedStartDrawBtn = within(returnedStage).getByRole<HTMLButtonElement>('button', {
        name: 'Start Drawing Region',
      });
      expect(returnedStartDrawBtn.disabled).toBe(false);
      expect(getCameraConfigurationReference).toHaveBeenCalledTimes(1);

      // 3) Draw 4 points on CAM-02 and hit a Zone save timeout failure
      fireEvent.click(returnedStartDrawBtn);
      const xInput = await within(inlineStage).findByLabelText('Point X (0–1)');
      const yInput = within(inlineStage).getByLabelText('Point Y (0–1)');
      const addPointBtn = within(inlineStage).getByRole('button', { name: 'Add Point' });
      for (const [x, y] of [
        [0.15, 0.2],
        [0.75, 0.2],
        [0.75, 0.8],
        [0.15, 0.8],
      ] as const) {
        fireEvent.change(xInput, { target: { value: String(x) } });
        fireEvent.change(yInput, { target: { value: String(y) } });
        fireEvent.click(addPointBtn);
      }
      fireEvent.change(await within(inlineStage).findByLabelText('Policy mode'), {
        target: { value: 'INHERIT' },
      });
      const consentBox = within(
        within(inlineStage).getByTestId('region-reference-view-consent'),
      ).getByRole('checkbox');
      fireEvent.click(consentBox);
      const saveRegionBtn = within(inlineStage).getByRole<HTMLButtonElement>('button', {
        name: 'Save Region',
      });
      await waitFor(() => expect(saveRegionBtn.disabled).toBe(false));
      fireEvent.click(saveRegionBtn);

      const zoneErrorAlert = await within(inlineStage).findByTestId('polygon-server-error');
      await waitFor(() => expect(document.activeElement).toBe(zoneErrorAlert));

      // 4) Switch to PPE policy on CAM-02, edit PPE, and hit a PPE save timeout failure
      fireEvent.click(screen.getByTestId('selected-camera-open-ppe'));
      const ppePanel = await screen.findByTestId('camera-ppe-policy-panel');
      expect(new URLSearchParams(router.state.location.search).get('cameraId')).toBe(CAM_2_ID);
      fireEvent.click(await within(ppePanel).findByRole('checkbox', { name: 'Safety vest' }));
      const savePpeBtn = within(ppePanel).getByRole<HTMLButtonElement>('button', {
        name: 'Save PPE policy',
      });
      fireEvent.click(savePpeBtn);
      const ppeErrorAlert = await within(ppePanel).findByRole('alert');
      await waitFor(() => expect(document.activeElement).toBe(ppeErrorAlert));

      // 5) Return to Monitoring areas -> CAM-02 stays selected and focus moves back to the unresolved Zone error alert
      fireEvent.click(screen.getByTestId('camera-workspace-tab-regions'));
      expect(new URLSearchParams(router.state.location.search).get('cameraId')).toBe(CAM_2_ID);
      expect(inlineStage.closest('[hidden]')).toBeNull();
      await waitFor(() => expect(document.activeElement).toBe(zoneErrorAlert));

      // 6) Return to PPE policy -> CAM-02 stays selected and focus moves back to the unresolved PPE error alert
      fireEvent.click(screen.getByTestId('selected-camera-open-ppe'));
      expect(new URLSearchParams(router.state.location.search).get('cameraId')).toBe(CAM_2_ID);
      expect(ppePanel.closest('[hidden]')).toBeNull();
      await waitFor(() => expect(document.activeElement).toBe(ppeErrorAlert));

      // 7) Retrying PPE save succeeds on CAM-02 with the identical idempotent commandId
      fireEvent.click(savePpeBtn);
      await waitFor(() => expect(updateCameraPpePolicy).toHaveBeenCalledTimes(2));
      expect(updateCameraPpePolicy.mock.calls[0]?.[2]).toBe(CAM_2_ID);
      expect(updateCameraPpePolicy.mock.calls[1]?.[2]).toBe(CAM_2_ID);
      expect(updateCameraPpePolicy.mock.calls[1]?.[3]).toEqual(
        updateCameraPpePolicy.mock.calls[0]?.[3],
      );
    } finally {
      globalThis.Image = origImage;
    }
  });

  it('returns to an active PPE draft when closing Regions and does not hijack into Regions when switching cameras from a parked draft', async () => {
    const CAM_2_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
    const CAM_2: CameraResponse = {
      ...CAM_ACTIVE,
      id: CAM_2_ID,
      code: 'CAM-02',
      name: 'South Yard Camera',
      externalId: 'edge-south-02',
      configurationVersion: 5,
    };
    const nowIso = new Date().toISOString();
    const expIso = new Date(Date.now() + 240_000).toISOString();
    const sha = 'f'.repeat(64);
    const tinyJpegBytes = new Uint8Array([
      0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x01, 0x68, 0x02, 0x80, 0x01, 0x01, 0x11, 0x00,
      0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x00, 0xff, 0xd9,
    ]);
    const tinyJpeg = `data:image/jpeg;base64,${btoa(String.fromCharCode(...tinyJpegBytes))}`;
    const origImage = globalThis.Image;
    globalThis.Image = class MockImg {
      naturalWidth = 640;
      naturalHeight = 360;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      decode = () => Promise.resolve();
      set src(_v: string) {
        queueMicrotask(() => this.onload?.());
      }
    } as unknown as typeof Image;

    try {
      mockUseManagementClient.mockReturnValue({
        listSites: vi.fn<SmartSiteManagementClient['listSites']>().mockResolvedValue({
          items: [
            {
              id: SITE_ID,
              code: 'SITE-01',
              name: 'Alpha Site',
              createdAt: '2026-11-01T00:00:00.000Z',
            },
          ],
          total: 1,
        } satisfies Page<SiteResponse>),
        listCameras: vi.fn<SmartSiteManagementClient['listCameras']>().mockResolvedValue({
          items: [CAM_ACTIVE, CAM_2],
          total: 2,
        } satisfies Page<CameraResponse>),
        getCamera: vi
          .fn<SmartSiteManagementClient['getCamera']>()
          .mockImplementation(async (_tok, _siteId, camId) =>
            camId === CAM_2_ID ? CAM_2 : CAM_ACTIVE,
          ),
        getCameraApplicationStatus: vi
          .fn<SmartSiteManagementClient['getCameraApplicationStatus']>()
          .mockImplementation(async (_tok, siteId, cameraId) => ({
            siteId,
            cameraId,
            desiredRevision: 5,
            reportedRevision: 4,
            applicationState: 'PENDING',
            viewValidity: 'UNCONFIRMED',
            reasonCode: null,
            lastReceiptAt: nowIso,
            observedAt: nowIso,
          })),
        listZones: vi.fn<SmartSiteManagementClient['listZones']>().mockResolvedValue({
          items: [
            {
              id: ZONE_ID,
              siteId: SITE_ID,
              code: 'Z-01',
              name: 'Excavation Area',
              type: 'STANDARD',
              restrictionPolicy: 'NONE',
              requiredPpe: ['HARD_HAT'],
              configurationLocked: false,
              createdAt: '2026-11-01T00:00:00.000Z',
            },
          ],
          total: 1,
        } satisfies Page<ZoneResponse>),
        listRegions: vi.fn<SmartSiteManagementClient['listRegions']>().mockResolvedValue({
          items: [],
          total: 0,
        } satisfies Page<RegionResponse>),
        getCameraConfigurationReference: vi.fn().mockResolvedValue({
          viewValidity: 'UNCONFIRMED',
          image: {
            schemaVersion: 1,
            purpose: 'REGION_CONFIGURATION',
            sourceKind: 'LIVE',
            siteId: SITE_ID,
            cameraId: CAM_ID,
            configurationVersion: 5,
            referenceExpiresAt: expIso,
            frame: {
              cameraExternalId: CAM_ACTIVE.externalId,
              sessionId: 'ffffffff-ffff-4fff-8fff-fffffffffff1',
              sequenceNumber: '1',
              capturedAt: nowIso,
              width: 640,
              height: 360,
              imageDataUrl: tinyJpeg,
              imageSha256: sha,
            },
          },
          reference: {
            schemaVersion: '1.0.0',
            purpose: 'REGION_CONFIGURATION',
            sourceKind: 'LIVE',
            referenceId: '66666666-6666-4666-8666-666666666611',
            siteId: SITE_ID,
            cameraId: CAM_ID,
            sessionId: 'ffffffff-ffff-4fff-8fff-fffffffffff1',
            imageSha256: sha,
            width: 640,
            height: 360,
            capturedAt: nowIso,
            issuedAt: nowIso,
            expiresAt: expIso,
            configurationVersion: 5,
            viewRevision: 1,
          },
        }),
        readSavedPpePolicy: vi.fn().mockImplementation(async (_tok, _siteId, cameraId) => ({
          cameraId,
          regionId: null,
          configurationVersion: 5,
          savedRevision: 5,
          policy: { mode: 'EXPLICIT', requiredPpe: ['HARD_HAT'] },
        })),
        updateCameraPpePolicy: vi.fn().mockRejectedValueOnce(new ApiError('timeout', 'Timed out')),
      });

      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const router = createMemoryRouter(
        [
          {
            path: '/camera-setup',
            element: (
              <CameraDraftNavigation>
                <CameraSetupView apiUrl={API_URL} sharedSession={makeSession()} />
              </CameraDraftNavigation>
            ),
          },
        ],
        { initialEntries: [`/camera-setup?siteId=${SITE_ID}`] },
      );
      render(
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>,
      );

      // 1) Hit a PPE save failure on CAM-01, switch to Monitoring areas, then click Close (x) on Monitoring areas:
      //    closing Monitoring areas should return directly to the active PPE tab (aria-pressed=true, action=ppe) and focus its error
      fireEvent.click(await screen.findByTestId('selected-camera-open-ppe'));
      const ppePanel = await screen.findByTestId('camera-ppe-policy-panel');
      fireEvent.click(await within(ppePanel).findByRole('checkbox', { name: 'Safety vest' }));
      fireEvent.click(within(ppePanel).getByRole('button', { name: 'Save PPE policy' }));
      const ppeAlert = await within(ppePanel).findByRole('alert');

      fireEvent.click(screen.getByTestId('camera-workspace-tab-regions'));
      const inlineStage = await screen.findByTestId('camera-setup-inline-region-stage');
      fireEvent.click(within(inlineStage).getByRole('button', { name: 'Close' }));

      expect(screen.queryByTestId('camera-setup-inline-region-stage')).toBeNull();
      expect(screen.getByTestId('selected-camera-open-ppe').getAttribute('aria-pressed')).toBe(
        'true',
      );
      expect(new URLSearchParams(router.state.location.search).get('action')).toBe('ppe');
      expect(new URLSearchParams(router.state.location.search).get('cameraId')).toBe(CAM_ID);
      await waitFor(() => expect(document.activeElement).toBe(ppeAlert));

      // 2) Park a dirty polygon draft on CAM-01, switch back to PPE policy, then switch to CAM-02 and confirm Discard:
      //    CAM-02 must NOT be hijacked into Monitoring areas when user left from PPE policy
      fireEvent.click(screen.getByTestId('camera-workspace-tab-regions'));
      const inlineStage2 = await screen.findByTestId('camera-setup-inline-region-stage');
      const getRefBtn = await within(inlineStage2).findByRole('button', {
        name: 'Get configuration image',
      });
      await waitFor(() => expect((getRefBtn as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(getRefBtn);
      const startDrawBtn = await within(inlineStage2).findByRole('button', {
        name: 'Start Drawing Region',
      });
      await waitFor(() => expect((startDrawBtn as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(startDrawBtn);
      fireEvent.change(await within(inlineStage2).findByLabelText('Point X (0–1)'), {
        target: { value: '0.2' },
      });
      fireEvent.change(within(inlineStage2).getByLabelText('Point Y (0–1)'), {
        target: { value: '0.3' },
      });
      fireEvent.click(within(inlineStage2).getByRole('button', { name: 'Add Point' }));

      fireEvent.click(screen.getByTestId('selected-camera-open-ppe'));
      expect(inlineStage2.closest('[hidden]')).toBeTruthy();

      fireEvent.click(screen.getByRole('button', { name: 'Select CAM-02' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Discard changes' }));

      await waitFor(() =>
        expect(new URLSearchParams(router.state.location.search).get('cameraId')).toBe(CAM_2_ID),
      );
      expect(screen.queryByTestId('camera-setup-inline-region-stage')).toBeNull();
    } finally {
      globalThis.Image = origImage;
    }
  });

  it('guards inline camera-picker switches with a single discard prompt when both PPE and Zone drafts exist, preserving dirty state on Keep editing', async () => {
    const CAM_2_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
    const ZONE_2_ID = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc2';
    const CAM_2: CameraResponse = {
      ...CAM_ACTIVE,
      id: CAM_2_ID,
      code: 'CAM-02',
      name: 'South Yard Camera',
      externalId: 'edge-south-02',
      configurationVersion: 5,
    };
    const nowIso = new Date().toISOString();
    const expIso = new Date(Date.now() + 240_000).toISOString();
    const sha = 'a'.repeat(64);
    const tinyJpegBytes = new Uint8Array([
      0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x01, 0x68, 0x02, 0x80, 0x01, 0x01, 0x11, 0x00,
      0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x00, 0xff, 0xd9,
    ]);
    const tinyJpeg = `data:image/jpeg;base64,${btoa(String.fromCharCode(...tinyJpegBytes))}`;
    const origImage = globalThis.Image;
    globalThis.Image = class MockImg {
      naturalWidth = 640;
      naturalHeight = 360;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      decode = () => Promise.resolve();
      set src(_v: string) {
        queueMicrotask(() => this.onload?.());
      }
    } as unknown as typeof Image;

    try {
      mockUseManagementClient.mockReturnValue({
        listSites: vi.fn<SmartSiteManagementClient['listSites']>().mockResolvedValue({
          items: [
            {
              id: SITE_ID,
              code: 'SITE-01',
              name: 'Alpha Site',
              createdAt: '2026-11-01T00:00:00.000Z',
            },
          ],
          total: 1,
        } satisfies Page<SiteResponse>),
        listCameras: vi.fn<SmartSiteManagementClient['listCameras']>().mockResolvedValue({
          items: [CAM_ACTIVE, CAM_2],
          total: 2,
        } satisfies Page<CameraResponse>),
        getCamera: vi
          .fn<SmartSiteManagementClient['getCamera']>()
          .mockImplementation(async (_tok, _siteId, camId) =>
            camId === CAM_2_ID ? CAM_2 : CAM_ACTIVE,
          ),
        getCameraApplicationStatus: vi
          .fn<SmartSiteManagementClient['getCameraApplicationStatus']>()
          .mockImplementation(async (_tok, siteId, cameraId) => ({
            siteId,
            cameraId,
            desiredRevision: 5,
            reportedRevision: 4,
            applicationState: 'PENDING',
            viewValidity: 'UNCONFIRMED',
            reasonCode: null,
            lastReceiptAt: nowIso,
            observedAt: nowIso,
          })),
        listZones: vi.fn<SmartSiteManagementClient['listZones']>().mockResolvedValue({
          items: [
            {
              id: ZONE_ID,
              siteId: SITE_ID,
              code: 'Z-01',
              name: 'Excavation Area',
              type: 'STANDARD',
              restrictionPolicy: 'NONE',
              requiredPpe: ['HARD_HAT'],
              configurationLocked: false,
              createdAt: '2026-11-01T00:00:00.000Z',
            },
            {
              id: ZONE_2_ID,
              siteId: SITE_ID,
              code: 'Z-02',
              name: 'Crane Bay',
              type: 'STANDARD',
              restrictionPolicy: 'NONE',
              requiredPpe: ['HARD_HAT', 'SAFETY_VEST'],
              configurationLocked: false,
              createdAt: '2026-11-01T00:00:00.000Z',
            },
          ],
          total: 2,
        } satisfies Page<ZoneResponse>),
        listRegions: vi.fn<SmartSiteManagementClient['listRegions']>().mockResolvedValue({
          items: [],
          total: 0,
        } satisfies Page<RegionResponse>),
        getCameraConfigurationReference: vi.fn().mockResolvedValue({
          viewValidity: 'UNCONFIRMED',
          image: {
            schemaVersion: 1,
            purpose: 'REGION_CONFIGURATION',
            sourceKind: 'LIVE',
            siteId: SITE_ID,
            cameraId: CAM_ID,
            configurationVersion: 5,
            referenceExpiresAt: expIso,
            frame: {
              cameraExternalId: CAM_ACTIVE.externalId,
              sessionId: 'ffffffff-ffff-4fff-8fff-fffffffffff1',
              sequenceNumber: '1',
              capturedAt: nowIso,
              width: 640,
              height: 360,
              imageDataUrl: tinyJpeg,
              imageSha256: sha,
            },
          },
          reference: {
            schemaVersion: '1.0.0',
            purpose: 'REGION_CONFIGURATION',
            sourceKind: 'LIVE',
            referenceId: '66666666-6666-4666-8666-666666666619',
            siteId: SITE_ID,
            cameraId: CAM_ID,
            sessionId: 'ffffffff-ffff-4fff-8fff-fffffffffff1',
            imageSha256: sha,
            width: 640,
            height: 360,
            capturedAt: nowIso,
            issuedAt: nowIso,
            expiresAt: expIso,
            configurationVersion: 5,
            viewRevision: 1,
          },
        }),
        readSavedPpePolicy: vi.fn().mockImplementation(async (_tok, _siteId, cameraId) => ({
          cameraId,
          regionId: null,
          configurationVersion: 5,
          savedRevision: 5,
          policy: { mode: 'EXPLICIT', requiredPpe: ['HARD_HAT'] },
        })),
        updateCameraPpePolicy: vi.fn().mockRejectedValueOnce(new ApiError('timeout', 'Timed out')),
      });

      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const router = createMemoryRouter(
        [
          {
            path: '/camera-setup',
            element: (
              <CameraDraftNavigation>
                <CameraSetupView apiUrl={API_URL} sharedSession={makeSession()} />
              </CameraDraftNavigation>
            ),
          },
        ],
        { initialEntries: [`/camera-setup?siteId=${SITE_ID}`] },
      );
      render(
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>,
      );

      // 1) Create a failed PPE save draft on CAM-01 (parked when switching to Monitoring areas)
      fireEvent.click(await screen.findByTestId('selected-camera-open-ppe'));
      const ppePanel = await screen.findByTestId('camera-ppe-policy-panel');
      fireEvent.click(await within(ppePanel).findByRole('checkbox', { name: 'Safety vest' }));
      fireEvent.click(within(ppePanel).getByRole('button', { name: 'Save PPE policy' }));
      await within(ppePanel).findByRole('alert');

      // 2) Switch to Monitoring areas on CAM-01 and add an unsaved polygon point
      fireEvent.click(screen.getByTestId('camera-workspace-tab-regions'));
      const inlineStage = await screen.findByTestId('camera-setup-inline-region-stage');
      const getRefBtn = await within(inlineStage).findByRole('button', {
        name: 'Get configuration image',
      });
      await waitFor(() => expect((getRefBtn as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(getRefBtn);
      const startDrawBtn = await within(inlineStage).findByRole('button', {
        name: 'Start Drawing Region',
      });
      await waitFor(() => expect((startDrawBtn as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(startDrawBtn);
      fireEvent.change(await within(inlineStage).findByLabelText('Point X (0–1)'), {
        target: { value: '0.25' },
      });
      fireEvent.change(within(inlineStage).getByLabelText('Point Y (0–1)'), {
        target: { value: '0.35' },
      });
      fireEvent.click(within(inlineStage).getByRole('button', { name: 'Add Point' }));
      expect(within(inlineStage).getByText(/Points:\s*1\s*\/\s*32/i)).toBeTruthy();

      // 3) Attempt switching camera inside Monitoring areas via select#select-camera-link -> CAM-02
      const regionCameraPicker = (await within(inlineStage).findByLabelText(/camera/i, {
        selector: 'select#select-camera-link',
      })) as HTMLSelectElement;
      fireEvent.change(regionCameraPicker, { target: { value: CAM_2_ID } });

      // Must show ONE unified discard banner (not a double confirmation) and keep CAM-01 on Keep editing
      expect(within(inlineStage).getAllByRole('button', { name: /Discard/i })).toHaveLength(1);
      fireEvent.click(within(inlineStage).getByRole('button', { name: 'Keep editing' }));
      expect(new URLSearchParams(router.state.location.search).get('cameraId')).toBe(CAM_ID);
      expect(regionCameraPicker.value).toBe(CAM_ID);
      expect(within(inlineStage).getByText(/Points:\s*1\s*\/\s*32/i)).toBeTruthy();
      expect(screen.getByTestId('camera-workspace-tab-regions').textContent).toContain('Unsaved');
      expect(screen.getByTestId('selected-camera-open-ppe').textContent).toContain('Unsaved');

      // Dirty guard on Close (x) must still fire after Keep editing (proving dirty state was not cleared)
      fireEvent.click(within(inlineStage).getByRole('button', { name: 'Close' }));
      expect(within(inlineStage).getByRole('button', { name: 'Discard changes' })).toBeTruthy();
      fireEvent.click(within(inlineStage).getByRole('button', { name: 'Keep editing' }));
      expect(within(inlineStage).getByText(/Points:\s*1\s*\/\s*32/i)).toBeTruthy();

      // Confirming Discard once on select#select-camera-link cleanly discards BOTH drafts and switches to CAM-02 (no second prompt!)
      fireEvent.change(regionCameraPicker, { target: { value: CAM_2_ID } });
      fireEvent.click(within(inlineStage).getByRole('button', { name: 'Discard changes' }));
      await waitFor(() =>
        expect(new URLSearchParams(router.state.location.search).get('cameraId')).toBe(CAM_2_ID),
      );
      expect(screen.queryByRole('button', { name: /Discard/i })).toBeNull();
      expect(screen.getByTestId('camera-workspace-tab-regions').textContent).not.toContain(
        'Unsaved',
      );
      expect(screen.getByTestId('selected-camera-open-ppe').textContent).not.toContain('Unsaved');
    } finally {
      globalThis.Image = origImage;
    }
  });

  it('offers one-click Resume areas/PPE on a saved LOADED camera across tab switches and guards rail Regions switch cleanly (EN/VI)', async () => {
    vi.stubEnv('VITE_SMARTSITE_ENABLE_SOURCE_SETUP', 'true');
    const CAM_2_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
    const CAM_2: CameraResponse = {
      ...CAM_ACTIVE,
      id: CAM_2_ID,
      code: 'CAM-02',
      name: 'South Yard Camera',
      externalId: 'edge-south-02',
      configurationVersion: 5,
    };
    const nowIso = new Date().toISOString();
    const expIso = new Date(Date.now() + 240_000).toISOString();
    const sha = 'b'.repeat(64);
    const tinyJpegBytes = new Uint8Array([
      0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x01, 0x68, 0x02, 0x80, 0x01, 0x01, 0x11, 0x00,
      0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x00, 0xff, 0xd9,
    ]);
    const tinyJpeg = `data:image/jpeg;base64,${btoa(String.fromCharCode(...tinyJpegBytes))}`;
    const origImage = globalThis.Image;
    globalThis.Image = class MockImg {
      naturalWidth = 640;
      naturalHeight = 360;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      decode = () => Promise.resolve();
      set src(_v: string) {
        queueMicrotask(() => this.onload?.());
      }
    } as unknown as typeof Image;

    try {
      mockUseManagementClient.mockReturnValue({
        listSites: vi.fn<SmartSiteManagementClient['listSites']>().mockResolvedValue({
          items: [
            {
              id: SITE_ID,
              code: 'SITE-01',
              name: 'Alpha Site',
              createdAt: '2026-11-01T00:00:00.000Z',
            },
          ],
          total: 1,
        } satisfies Page<SiteResponse>),
        listCameras: vi.fn<SmartSiteManagementClient['listCameras']>().mockResolvedValue({
          items: [CAM_ACTIVE, CAM_2],
          total: 2,
        } satisfies Page<CameraResponse>),
        getCamera: vi
          .fn<SmartSiteManagementClient['getCamera']>()
          .mockImplementation(async (_tok, _siteId, camId) =>
            camId === CAM_2_ID ? CAM_2 : CAM_ACTIVE,
          ),
        getCameraApplicationStatus: vi
          .fn<SmartSiteManagementClient['getCameraApplicationStatus']>()
          .mockImplementation(async (_tok, siteId, cameraId) => ({
            siteId,
            cameraId,
            desiredRevision: 5,
            reportedRevision: 5,
            applicationState: 'LOADED',
            viewValidity: 'UNCONFIRMED',
            reasonCode: null,
            lastReceiptAt: nowIso,
            observedAt: nowIso,
          })),
        listZones: vi.fn<SmartSiteManagementClient['listZones']>().mockResolvedValue({
          items: [
            {
              id: ZONE_ID,
              siteId: SITE_ID,
              code: 'Z-01',
              name: 'Excavation Area',
              type: 'STANDARD',
              restrictionPolicy: 'NONE',
              requiredPpe: ['HARD_HAT'],
              configurationLocked: false,
              createdAt: '2026-11-01T00:00:00.000Z',
            },
          ],
          total: 1,
        } satisfies Page<ZoneResponse>),
        listRegions: vi.fn<SmartSiteManagementClient['listRegions']>().mockResolvedValue({
          items: [],
          total: 0,
        } satisfies Page<RegionResponse>),
        getCameraConfigurationReference: vi.fn().mockResolvedValue({
          viewValidity: 'UNCONFIRMED',
          image: {
            schemaVersion: 1,
            purpose: 'REGION_CONFIGURATION',
            sourceKind: 'LIVE',
            siteId: SITE_ID,
            cameraId: CAM_2_ID,
            configurationVersion: 5,
            referenceExpiresAt: expIso,
            frame: {
              cameraExternalId: CAM_2.externalId,
              sessionId: 'ffffffff-ffff-4fff-8fff-fffffffffff9',
              sequenceNumber: '1',
              capturedAt: nowIso,
              width: 640,
              height: 360,
              imageDataUrl: tinyJpeg,
              imageSha256: sha,
            },
          },
          reference: {
            schemaVersion: '1.0.0',
            purpose: 'REGION_CONFIGURATION',
            sourceKind: 'LIVE',
            referenceId: '66666666-6666-4666-8666-666666666629',
            siteId: SITE_ID,
            cameraId: CAM_2_ID,
            sessionId: 'ffffffff-ffff-4fff-8fff-fffffffffff9',
            imageSha256: sha,
            width: 640,
            height: 360,
            capturedAt: nowIso,
            issuedAt: nowIso,
            expiresAt: expIso,
            configurationVersion: 5,
            viewRevision: 1,
          },
        }),
        readSavedPpePolicy: vi.fn().mockImplementation(async (_tok, _siteId, cameraId) => ({
          cameraId,
          regionId: null,
          configurationVersion: 5,
          savedRevision: 5,
          policy: { mode: 'EXPLICIT', requiredPpe: ['HARD_HAT'] },
        })),
      });

      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const router = createMemoryRouter(
        [
          {
            path: '/camera-setup',
            element: (
              <CameraDraftNavigation>
                <CameraSetupView apiUrl={API_URL} sharedSession={makeSession()} />
              </CameraDraftNavigation>
            ),
          },
        ],
        // Return directly to saved CAM-02
        { initialEntries: [`/camera-setup?siteId=${SITE_ID}&cameraId=${CAM_2_ID}`] },
      );
      render(
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>,
      );

      // 1) Open Monitoring areas on saved CAM-02 and draw 1 unsaved vertex
      fireEvent.click(await screen.findByTestId('camera-workspace-tab-regions'));
      const inlineStage = await screen.findByTestId('camera-setup-inline-region-stage');
      const getRefBtn = await within(inlineStage).findByRole('button', {
        name: 'Get configuration image',
      });
      await waitFor(() => expect((getRefBtn as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(getRefBtn);
      const startDrawBtn = await within(inlineStage).findByRole('button', {
        name: 'Start Drawing Region',
      });
      await waitFor(() => expect((startDrawBtn as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(startDrawBtn);
      fireEvent.change(await within(inlineStage).findByLabelText('Point X (0–1)'), {
        target: { value: '0.2' },
      });
      fireEvent.change(within(inlineStage).getByLabelText('Point Y (0–1)'), {
        target: { value: '0.3' },
      });
      fireEvent.click(within(inlineStage).getByRole('button', { name: 'Add Point' }));
      expect(within(inlineStage).getByText(/Points:\s*1\s*\/\s*32/i)).toBeTruthy();

      // 2) Switch to Connect camera on CAM-02 -> concise Resume areas primary button appears (EN + VI)
      fireEvent.click(screen.getByTestId('camera-workspace-tab-source'));
      const guidance = await screen.findByTestId('camera-setup-nav-guidance');
      expect(guidance.textContent).toContain('CAM-02');
      const resumeBtn = within(guidance).getByTestId('camera-setup-nav-next-btn');
      expect(resumeBtn.textContent).toContain('Resume areas');

      await i18n.changeLanguage('vi');
      expect(screen.getByTestId('camera-setup-nav-next-btn').textContent).toContain('Mở lại vùng');
      await i18n.changeLanguage('en');

      // Clicking Resume areas returns directly to CAM-02 Monitoring areas with the drawn point preserved
      fireEvent.click(screen.getByTestId('camera-setup-nav-next-btn'));
      expect(inlineStage.closest('[hidden]')).toBeNull();
      expect(new URLSearchParams(router.state.location.search).get('cameraId')).toBe(CAM_2_ID);
      expect(within(inlineStage).getByText(/Points:\s*1\s*\/\s*32/i)).toBeTruthy();

      // 3) Clicking CAM-01 on the camera-first rail triggers a single discard guard and Keep editing preserves CAM-02 + draft
      const rail = screen.getByTestId('camera-setup-source-rail');
      const cam1Row = within(rail).getByRole('listitem', { name: /North Gate Camera/i });
      fireEvent.click(within(cam1Row).getByRole('button', { name: 'Select CAM-01' }));
      expect(screen.getAllByRole('button', { name: 'Discard changes' })).toHaveLength(1);
      fireEvent.click(screen.getByRole('button', { name: 'Keep editing' }));
      expect(new URLSearchParams(router.state.location.search).get('cameraId')).toBe(CAM_2_ID);
      expect(within(inlineStage).getByText(/Points:\s*1\s*\/\s*32/i)).toBeTruthy();
    } finally {
      vi.unstubAllEnvs();
      globalThis.Image = origImage;
    }
  });

  it('preserves failed clean-scope PPE region activation error and idempotent commandId across tab switches and recovers Zone 500 after PPE bumps camera version (EN/VI)', async () => {
    vi.stubEnv('VITE_SMARTSITE_ENABLE_SOURCE_SETUP', 'true');
    const INACTIVE_REGION_ID = 'dddddddd-dddd-4ddd-8ddd-ddddddddddd1';
    const nowIso = new Date().toISOString();
    const expIso = new Date(Date.now() + 240_000).toISOString();
    const sha = 'e'.repeat(64);
    const tinyJpegBytes = new Uint8Array([
      0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x01, 0x68, 0x02, 0x80, 0x01, 0x01, 0x11, 0x00,
      0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x00, 0xff, 0xd9,
    ]);
    const tinyJpeg = `data:image/jpeg;base64,${btoa(String.fromCharCode(...tinyJpegBytes))}`;
    const origImage = globalThis.Image;
    globalThis.Image = class MockImg {
      naturalWidth = 640;
      naturalHeight = 360;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      decode = () => Promise.resolve();
      set src(_v: string) {
        queueMicrotask(() => this.onload?.());
      }
    } as unknown as typeof Image;

    try {
      let currentCamVersion = 5;
      let regionActive = false;
      const activateRegionWithPpePolicy = vi
        .fn()
        .mockRejectedValueOnce(new ApiError('http', 'Service Unavailable', 503))
        .mockImplementationOnce(async (_tok, _site, _cam, _regId, command) => {
          currentCamVersion = 6;
          regionActive = true;
          return {
            cameraId: CAM_ID,
            regionId: INACTIVE_REGION_ID,
            commandId: command.commandId,
            configurationVersion: 6,
            viewRevision: 1,
            bundleSha256: sha,
            replayed: false,
          };
        });
      const createPolicyReferenceRegion = vi
        .fn()
        .mockRejectedValueOnce(new ApiError('http', 'Server Error', 500));

      mockUseManagementClient.mockReturnValue({
        listSites: vi.fn<SmartSiteManagementClient['listSites']>().mockResolvedValue({
          items: [
            {
              id: SITE_ID,
              code: 'SITE-01',
              name: 'Alpha Site',
              createdAt: '2026-11-01T00:00:00.000Z',
            },
          ],
          total: 1,
        } satisfies Page<SiteResponse>),
        listCameras: vi
          .fn<SmartSiteManagementClient['listCameras']>()
          .mockImplementation(async () => ({
            items: [{ ...CAM_ACTIVE, configurationVersion: currentCamVersion }],
            total: 1,
          })),
        getCamera: vi.fn<SmartSiteManagementClient['getCamera']>().mockImplementation(async () => ({
          ...CAM_ACTIVE,
          configurationVersion: currentCamVersion,
        })),
        getCameraApplicationStatus: vi
          .fn<SmartSiteManagementClient['getCameraApplicationStatus']>()
          .mockImplementation(async () => ({
            siteId: SITE_ID,
            cameraId: CAM_ID,
            desiredRevision: currentCamVersion,
            reportedRevision: currentCamVersion,
            applicationState: 'LOADED',
            viewValidity: 'UNCONFIRMED',
            reasonCode: null,
            lastReceiptAt: nowIso,
            observedAt: nowIso,
          })),
        listZones: vi.fn<SmartSiteManagementClient['listZones']>().mockResolvedValue({
          items: [
            {
              id: ZONE_ID,
              siteId: SITE_ID,
              code: 'Z-01',
              name: 'Excavation Area',
              type: 'STANDARD',
              restrictionPolicy: 'NONE',
              requiredPpe: ['HARD_HAT'],
              configurationLocked: false,
              createdAt: '2026-11-01T00:00:00.000Z',
            },
          ],
          total: 1,
        } satisfies Page<ZoneResponse>),
        listRegions: vi
          .fn<SmartSiteManagementClient['listRegions']>()
          .mockImplementation(async () => ({
            items: [
              {
                id: INACTIVE_REGION_ID,
                cameraId: CAM_ID,
                zoneId: ZONE_ID,
                polygon: {
                  coordinates: [
                    [0.1, 0.1],
                    [0.4, 0.1],
                    [0.4, 0.4],
                  ],
                },
                coordinateSpace: 'NORMALIZED_0_1',
                version: 1,
                isActive: regionActive,
                createdAt: '2026-11-01T00:00:00.000Z',
              },
            ],
            total: 1,
          })),
        getCameraConfigurationReference: vi.fn().mockImplementation(async () => ({
          viewValidity: 'UNCONFIRMED',
          image: {
            schemaVersion: 1,
            purpose: 'REGION_CONFIGURATION',
            sourceKind: 'LIVE',
            siteId: SITE_ID,
            cameraId: CAM_ID,
            configurationVersion: currentCamVersion,
            referenceExpiresAt: expIso,
            frame: {
              cameraExternalId: CAM_ACTIVE.externalId,
              sessionId: 'ffffffff-ffff-4fff-8fff-fffffffffff7',
              sequenceNumber: String(currentCamVersion),
              capturedAt: nowIso,
              width: 640,
              height: 360,
              imageDataUrl: tinyJpeg,
              imageSha256: sha,
            },
          },
          reference: {
            schemaVersion: '1.0.0',
            purpose: 'REGION_CONFIGURATION',
            sourceKind: 'LIVE',
            referenceId: `66666666-6666-4666-8666-66666666660${currentCamVersion}`,
            siteId: SITE_ID,
            cameraId: CAM_ID,
            sessionId: 'ffffffff-ffff-4fff-8fff-fffffffffff7',
            imageSha256: sha,
            width: 640,
            height: 360,
            capturedAt: nowIso,
            issuedAt: nowIso,
            expiresAt: expIso,
            configurationVersion: currentCamVersion,
            viewRevision: currentCamVersion,
          },
        })),
        readSavedPpePolicy: vi
          .fn()
          .mockImplementation(async (_tok, _siteId, _camId, regionId: string | null) => ({
            cameraId: CAM_ID,
            regionId,
            configurationVersion: currentCamVersion,
            savedRevision: currentCamVersion,
            policy: regionId
              ? { mode: 'INHERIT' as const }
              : { mode: 'EXPLICIT' as const, requiredPpe: ['HARD_HAT' as const] },
          })),
        activateRegionWithPpePolicy,
        createPolicyReferenceRegion,
      });

      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const router = createMemoryRouter(
        [
          {
            path: '/camera-setup',
            element: (
              <CameraDraftNavigation>
                <CameraSetupView apiUrl={API_URL} sharedSession={makeSession()} />
              </CameraDraftNavigation>
            ),
          },
        ],
        { initialEntries: [`/camera-setup?siteId=${SITE_ID}&cameraId=${CAM_ID}`] },
      );
      render(
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>,
      );

      // 1) Start in Monitoring areas on v5, draw 4 points, choose Inherit PPE, and hit a 500 save failure
      fireEvent.click(await screen.findByTestId('camera-workspace-tab-regions'));
      const inlineStage = await screen.findByTestId('camera-setup-inline-region-stage');
      const getRefBtn = await within(inlineStage).findByRole('button', {
        name: 'Get configuration image',
      });
      await waitFor(() => expect((getRefBtn as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(getRefBtn);
      const startDrawBtn = await within(inlineStage).findByRole('button', {
        name: 'Start Drawing Region',
      });
      await waitFor(() => expect((startDrawBtn as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(startDrawBtn);
      for (const [x, y] of [
        ['0.15', '0.20'],
        ['0.75', '0.20'],
        ['0.75', '0.80'],
        ['0.15', '0.80'],
      ] as const) {
        fireEvent.change(await within(inlineStage).findByLabelText('Point X (0–1)'), {
          target: { value: x },
        });
        fireEvent.change(within(inlineStage).getByLabelText('Point Y (0–1)'), {
          target: { value: y },
        });
        fireEvent.click(within(inlineStage).getByRole('button', { name: 'Add Point' }));
      }
      const drawerModeSelect = (await within(inlineStage).findByLabelText(
        'Policy mode',
      )) as HTMLSelectElement;
      fireEvent.change(drawerModeSelect, { target: { value: 'INHERIT' } });
      fireEvent.click(
        within(within(inlineStage).getByTestId('region-reference-view-consent')).getByRole(
          'checkbox',
        ),
      );
      const saveRegionBtn = within(inlineStage).getByRole('button', {
        name: 'Save Region',
      }) as HTMLButtonElement;
      await waitFor(() => expect(saveRegionBtn.disabled).toBe(false));
      fireEvent.click(saveRegionBtn);
      await within(inlineStage).findByTestId('polygon-error-retry-save');

      // 2) Switch to PPE policy, select the inactive region WITHOUT editing any field (hasDraft=false),
      //    click Activate region -> fails with 503
      fireEvent.click(screen.getByTestId('selected-camera-open-ppe'));
      const ppePanel = await screen.findByTestId('camera-ppe-policy-panel');
      const scopeSelect = (await within(ppePanel).findByLabelText(
        'Policy scope',
      )) as HTMLSelectElement;
      fireEvent.change(scopeSelect, { target: { value: INACTIVE_REGION_ID } });
      const activateBtn = await within(ppePanel).findByRole('button', {
        name: 'Activate region with this policy',
      });
      fireEvent.click(activateBtn);
      await within(ppePanel).findByTestId('camera-ppe-save-error-retry');

      // 3) Switch away to Connect camera and return to PPE policy ->
      //    selected region, save error alert, and idempotent commandId MUST survive (panel not unmounted!)
      //    without triggering a false discard prompt since no form field was edited.
      fireEvent.click(screen.getByTestId('camera-workspace-tab-source'));
      expect(screen.queryByRole('button', { name: 'Discard changes' })).toBeNull();
      fireEvent.click(screen.getByTestId('selected-camera-open-ppe'));
      const returnedPpePanel = await screen.findByTestId('camera-ppe-policy-panel');
      expect(
        (within(returnedPpePanel).getByLabelText('Policy scope') as HTMLSelectElement).value,
      ).toBe(INACTIVE_REGION_ID);
      const retryPpeBtn = within(returnedPpePanel).getByTestId('camera-ppe-save-error-retry');
      await waitFor(() =>
        expect(document.activeElement?.getAttribute('data-testid')).toBe('camera-ppe-save-error'),
      );
      retryPpeBtn.focus();
      fireEvent.click(retryPpeBtn);
      await waitFor(() =>
        expect(document.activeElement?.getAttribute('data-testid')).toBe('camera-ppe-save-receipt'),
      );
      await waitFor(() => expect(activateRegionWithPpePolicy).toHaveBeenCalledTimes(2));
      expect(activateRegionWithPpePolicy.mock.calls[1]?.[4]?.commandId).toBe(
        activateRegionWithPpePolicy.mock.calls[0]?.[4]?.commandId,
      );

      // 4) Return to Monitoring areas after PPE bumped camera v5 -> v6 ->
      //    error alert must offer Load latest reference (v6) & keep draft instead of dead-ending (EN + VI)
      fireEvent.click(screen.getByTestId('camera-workspace-tab-regions'));
      const reloadV6Btn = await within(inlineStage).findByTestId(
        'polygon-conflict-reload-reference',
      );
      expect(reloadV6Btn.textContent).toBe('Load latest reference (v6) & keep draft');
      expect(within(inlineStage).getByText(/Points:\s*4\s*\/\s*32/i)).toBeTruthy();

      await i18n.changeLanguage('vi');
      await waitFor(() => {
        expect(
          within(inlineStage).getByTestId('polygon-error-stale-recovery-note').textContent,
        ).toMatch(/v6.*v5|lên v6/i);
        expect(
          within(inlineStage).getByTestId('polygon-conflict-reload-reference').textContent,
        ).toMatch(/Tải ảnh mới nhất \(v6\)/i);
      });
      await i18n.changeLanguage('en');
    } finally {
      await i18n.changeLanguage('en');
      vi.unstubAllEnvs();
      globalThis.Image = origImage;
    }
  });

  it('scopes PPE activation error to active camera/site so switching camera or site never leaks stale PPE state or expand signals while keeping dirty drafts guarded (EN/VI)', async () => {
    vi.stubEnv('VITE_SMARTSITE_ENABLE_SOURCE_SETUP', 'true');
    const SITE_2_ID = '22222222-2222-4222-8222-222222222222';
    const CAM_2_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
    const CAM_SITE_2_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3';
    const INACTIVE_REGION_ID = 'dddddddd-dddd-4ddd-8ddd-ddddddddddd9';
    const nowIso = new Date().toISOString();

    const CAM_2: CameraResponse = {
      ...CAM_ACTIVE,
      id: CAM_2_ID,
      code: 'CAM-02',
      name: 'South Yard Camera',
      externalId: 'cam-south-02',
    };
    const CAM_SITE_2: CameraResponse = {
      ...CAM_ACTIVE,
      id: CAM_SITE_2_ID,
      siteId: SITE_2_ID,
      code: 'CAM-B1',
      name: 'Beta Yard Camera',
      externalId: 'cam-beta-01',
    };

    try {
      const activateRegionWithPpePolicy = vi
        .fn()
        .mockRejectedValue(new ApiError('http', 'Service Unavailable', 503));
      const readSavedPpePolicy = vi
        .fn()
        .mockImplementation(
          async (_tok: string, _siteId: string, camId: string, regId: string | null) => ({
            cameraId: camId,
            regionId: regId,
            configurationVersion: 5,
            savedRevision: 5,
            policy: regId
              ? { mode: 'INHERIT' as const }
              : { mode: 'EXPLICIT' as const, requiredPpe: ['HARD_HAT' as const] },
          }),
        );

      mockUseManagementClient.mockReturnValue({
        listSites: vi.fn<SmartSiteManagementClient['listSites']>().mockResolvedValue({
          items: [
            {
              id: SITE_ID,
              code: 'SITE-01',
              name: 'Alpha Site',
              createdAt: '2026-11-01T00:00:00.000Z',
            },
            {
              id: SITE_2_ID,
              code: 'SITE-02',
              name: 'Beta Site',
              createdAt: '2026-11-01T00:00:00.000Z',
            },
          ],
          total: 2,
        } satisfies Page<SiteResponse>),
        listCameras: vi
          .fn<SmartSiteManagementClient['listCameras']>()
          .mockImplementation(async (_tok, targetSiteId) => ({
            items: targetSiteId === SITE_2_ID ? [CAM_SITE_2] : [CAM_ACTIVE, CAM_2],
            total: targetSiteId === SITE_2_ID ? 1 : 2,
          })),
        getCamera: vi
          .fn<SmartSiteManagementClient['getCamera']>()
          .mockImplementation(async (_tok, targetSiteId, targetCamId) => {
            if (targetSiteId === SITE_2_ID) return CAM_SITE_2;
            return targetCamId === CAM_2_ID ? CAM_2 : CAM_ACTIVE;
          }),
        getCameraApplicationStatus: vi
          .fn<SmartSiteManagementClient['getCameraApplicationStatus']>()
          .mockImplementation(async (_tok, targetSiteId, targetCamId) => ({
            siteId: targetSiteId,
            cameraId: targetCamId,
            desiredRevision: 5,
            reportedRevision: 5,
            applicationState: 'LOADED',
            viewValidity: 'UNCONFIRMED',
            reasonCode: null,
            lastReceiptAt: nowIso,
            observedAt: nowIso,
          })),
        listZones: vi
          .fn<SmartSiteManagementClient['listZones']>()
          .mockImplementation(async (_tok, targetSiteId) => ({
            items: [
              {
                id: targetSiteId === SITE_2_ID ? 'cccccccc-cccc-4ccc-8ccc-cccccccccc02' : ZONE_ID,
                siteId: targetSiteId,
                code: targetSiteId === SITE_2_ID ? 'Z-B1' : 'Z-01',
                name: targetSiteId === SITE_2_ID ? 'Beta Zone' : 'Excavation Area',
                type: 'STANDARD',
                restrictionPolicy: 'NONE',
                requiredPpe: ['HARD_HAT'],
                configurationLocked: false,
                createdAt: '2026-11-01T00:00:00.000Z',
              },
            ],
            total: 1,
          })),
        listRegions: vi
          .fn<SmartSiteManagementClient['listRegions']>()
          .mockImplementation(async (_tok, targetSiteId, targetCamId) => ({
            items:
              targetSiteId === SITE_ID && targetCamId === CAM_ID
                ? [
                    {
                      id: INACTIVE_REGION_ID,
                      cameraId: CAM_ID,
                      zoneId: ZONE_ID,
                      polygon: {
                        coordinates: [
                          [0.1, 0.1],
                          [0.4, 0.1],
                          [0.4, 0.4],
                        ],
                      },
                      coordinateSpace: 'NORMALIZED_0_1',
                      version: 1,
                      isActive: false,
                      createdAt: '2026-11-01T00:00:00.000Z',
                    },
                  ]
                : [],
            total: targetSiteId === SITE_ID && targetCamId === CAM_ID ? 1 : 0,
          })),
        readSavedPpePolicy,
        activateRegionWithPpePolicy,
      });

      const baseSession = makeSession();
      const multiSiteSession: SharedSession = {
        ...baseSession,
        user: {
          ...baseSession.user,
          roleAssignments: [
            { role: 'SITE_MANAGER', siteId: SITE_ID },
            { role: 'SITE_MANAGER', siteId: SITE_2_ID },
          ],
        },
      };

      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const router = createMemoryRouter(
        [
          {
            path: '/camera-setup',
            element: (
              <CameraDraftNavigation>
                <CameraSetupView apiUrl={API_URL} sharedSession={multiSiteSession} />
              </CameraDraftNavigation>
            ),
          },
        ],
        { initialEntries: [`/camera-setup?siteId=${SITE_ID}&cameraId=${CAM_ID}`] },
      );
      render(
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>,
      );

      // 1) Trigger clean-scope PPE region activation 503 error on Site 1 / CAM-01
      fireEvent.click(await screen.findByTestId('selected-camera-open-ppe'));
      const ppePanel = await screen.findByTestId('camera-ppe-policy-panel');
      const scopeSelect = (await within(ppePanel).findByLabelText(
        'Policy scope',
      )) as HTMLSelectElement;
      fireEvent.change(scopeSelect, { target: { value: INACTIVE_REGION_ID } });
      fireEvent.click(
        await within(ppePanel).findByRole('button', { name: 'Activate region with this policy' }),
      );
      await within(ppePanel).findByTestId('camera-ppe-save-error-retry');

      // 2) Open Monitoring areas on CAM-01 without editing, then close Regions ->
      //    returns to CAM-01 PPE policy with the failed activation error & scope preserved
      fireEvent.click(screen.getByTestId('camera-workspace-tab-regions'));
      const inlineStage = await screen.findByTestId('camera-setup-inline-region-stage');
      fireEvent.click(within(inlineStage).getByRole('button', { name: 'Close' }));
      await waitFor(() => {
        expect(screen.getByTestId('selected-camera-open-ppe').getAttribute('aria-pressed')).toBe(
          'true',
        );
      });
      const restoredPpe = screen.getByTestId('camera-ppe-policy-panel');
      expect((within(restoredPpe).getByLabelText('Policy scope') as HTMLSelectElement).value).toBe(
        INACTIVE_REGION_ID,
      );
      expect(within(restoredPpe).getByTestId('camera-ppe-save-error-retry')).toBeTruthy();

      // 3) Switch to Connect camera on CAM-01, then switch to CAM-02 ->
      //    CAM-02 must stay on Connect camera (no PPE mount or CAM-01 error bleed)
      fireEvent.click(screen.getByTestId('camera-workspace-tab-source'));
      const rail = screen.getByTestId('camera-setup-source-list');
      const cam2Row = within(rail).getByRole('listitem', { name: /South Yard Camera/i });
      fireEvent.click(within(cam2Row).getByRole('button', { name: /Select CAM-02/i }));
      expect(screen.getByTestId('camera-workspace-tab-source').getAttribute('aria-pressed')).toBe(
        'true',
      );
      expect(screen.queryByTestId('camera-ppe-policy-panel')).toBeNull();
      expect(readSavedPpePolicy.mock.calls.some((call) => call[2] === CAM_2_ID)).toBe(false);

      // Opening PPE on CAM-02 starts cleanly at camera default with zero error from CAM-01
      fireEvent.click(screen.getByTestId('selected-camera-open-ppe'));
      const cam2Ppe = await screen.findByTestId('camera-ppe-policy-panel');
      await waitFor(() =>
        expect((within(cam2Ppe).getByLabelText('Policy scope') as HTMLSelectElement).value).toBe(
          '',
        ),
      );
      expect(within(cam2Ppe).queryByTestId('camera-ppe-save-error')).toBeNull();

      // 4) Switch back to CAM-01 via camera rail + PPE tab, trigger activation error again, then switch Site 1 -> Site 2 ->
      //    Site 2 loads cleanly with no PPE error bleed and no Site 2 PPE fetch on Source tab
      const cam1Row = within(rail).getByRole('listitem', { name: /North Gate Camera/i });
      fireEvent.click(within(cam1Row).getByRole('button', { name: 'Select CAM-01' }));
      fireEvent.click(screen.getByTestId('selected-camera-open-ppe'));
      const cam1PpeAgain = await screen.findByTestId('camera-ppe-policy-panel');
      const cam1ScopeAgain = (await within(cam1PpeAgain).findByLabelText(
        'Policy scope',
      )) as HTMLSelectElement;
      fireEvent.change(cam1ScopeAgain, { target: { value: INACTIVE_REGION_ID } });
      fireEvent.click(
        await within(cam1PpeAgain).findByRole('button', {
          name: 'Activate region with this policy',
        }),
      );
      await within(cam1PpeAgain).findByTestId('camera-ppe-save-error-retry');

      fireEvent.change(screen.getByLabelText('Site'), { target: { value: SITE_2_ID } });
      await waitFor(() => {
        expect(screen.getByTestId('camera-setup-site-heading').textContent).toContain('SITE-02');
      });
      const site2SourceTab = await screen.findByTestId('camera-workspace-tab-source');
      expect(site2SourceTab.getAttribute('aria-pressed')).toBe('true');
      expect(screen.queryByTestId('camera-ppe-policy-panel')).toBeNull();
      expect(readSavedPpePolicy.mock.calls.some((call) => call[1] === SITE_2_ID)).toBe(false);

      // 5) Returning to Site 1 starts cleanly on Source tab without leaking stale PPE error;
      //    a real dirty PPE draft on CAM-01 still triggers the discard guard on Site switch (EN + VI)
      fireEvent.change(screen.getByLabelText('Site'), { target: { value: SITE_ID } });
      await waitFor(() => {
        expect(screen.getByTestId('camera-setup-site-heading').textContent).toContain('SITE-01');
      });
      const site1SourceTab = await screen.findByTestId('camera-workspace-tab-source');
      expect(site1SourceTab.getAttribute('aria-pressed')).toBe('true');
      expect(screen.queryByTestId('camera-ppe-policy-panel')).toBeNull();

      fireEvent.click(screen.getByTestId('selected-camera-open-ppe'));
      const dirtyPanel = await screen.findByTestId('camera-ppe-policy-panel');
      fireEvent.click(await within(dirtyPanel).findByRole('checkbox', { name: 'Safety vest' }));
      fireEvent.change(screen.getByLabelText('Site'), { target: { value: SITE_2_ID } });
      expect(screen.getByRole('button', { name: 'Discard changes' })).toBeTruthy();

      await i18n.changeLanguage('vi');
      await waitFor(() => {
        expect(screen.getByRole('button', { name: 'Hủy thay đổi' })).toBeTruthy();
      });
      await i18n.changeLanguage('en');
    } finally {
      await i18n.changeLanguage('en');
      vi.unstubAllEnvs();
    }
  });

  it('prioritizes restoring focus to the triggering control after Keep editing, falls back strictly inside the workspace with working Tab order, enforces 44px mobile discard buttons, and preserves host warnings whenever the Source panel is hidden', async () => {
    vi.stubEnv('VITE_SMARTSITE_ENABLE_SOURCE_SETUP', 'true');
    const user = userEvent.setup();
    const CAM_2_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
    const CAM_2: CameraResponse = {
      ...CAM_ACTIVE,
      id: CAM_2_ID,
      code: 'CAM-02',
      name: 'South Yard Camera',
      externalId: 'cam-south-02',
    };
    const nowIso = new Date().toISOString();
    const hostsSpy = vi
      .spyOn(cameraSourceClient, 'hosts')
      .mockRejectedValue(new SourceSetupError(503));

    try {
      mockUseManagementClient.mockReturnValue({
        listSites: vi.fn<SmartSiteManagementClient['listSites']>().mockResolvedValue({
          items: [
            {
              id: SITE_ID,
              code: 'SITE-01',
              name: 'Alpha Site',
              createdAt: '2026-11-01T00:00:00.000Z',
            },
          ],
          total: 1,
        } satisfies Page<SiteResponse>),
        listCameras: vi.fn<SmartSiteManagementClient['listCameras']>().mockResolvedValue({
          items: [CAM_ACTIVE, CAM_2],
          total: 2,
        }),
        getCamera: vi.fn<SmartSiteManagementClient['getCamera']>().mockResolvedValue(CAM_ACTIVE),
        getCameraApplicationStatus: vi
          .fn<SmartSiteManagementClient['getCameraApplicationStatus']>()
          .mockResolvedValue({
            siteId: SITE_ID,
            cameraId: CAM_ID,
            desiredRevision: 5,
            reportedRevision: 5,
            applicationState: 'LOADED',
            viewValidity: 'UNCONFIRMED',
            reasonCode: null,
            lastReceiptAt: nowIso,
            observedAt: nowIso,
          }),
        listZones: vi.fn<SmartSiteManagementClient['listZones']>().mockResolvedValue({
          items: [],
          total: 0,
        }),
        listRegions: vi.fn<SmartSiteManagementClient['listRegions']>().mockResolvedValue({
          items: [],
          total: 0,
        }),
        readSavedPpePolicy: vi.fn().mockResolvedValue({
          cameraId: CAM_ID,
          regionId: null,
          configurationVersion: 5,
          savedRevision: 5,
          policy: { mode: 'EXPLICIT' as const, requiredPpe: ['HARD_HAT' as const] },
        }),
      });

      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const router = createMemoryRouter(
        [
          {
            path: '/camera-setup',
            element: (
              <div>
                <button type="button" data-testid="outside-workspace-control">
                  Outside nav
                </button>
                <div data-testid="workspace-shell">
                  <CameraDraftNavigation>
                    <CameraSetupView apiUrl={API_URL} sharedSession={makeSession()} />
                  </CameraDraftNavigation>
                </div>
              </div>
            ),
          },
          { path: '/ppe', element: <div>PPE monitor</div> },
        ],
        { initialEntries: [`/camera-setup?siteId=${SITE_ID}&cameraId=${CAM_ID}`] },
      );
      const rendered = render(
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>,
      );

      const workspaceShell = screen.getByTestId('workspace-shell');

      // 1) On Connect camera tab with failing hosts: CameraSourceSetupPanel renders the error card,
      //    and CameraApplySavedBar must NOT render a duplicate camera-recheck-ai-host notice above it.
      await screen.findByTestId('camera-source-host-prerequisite');
      expect(screen.queryByTestId('camera-recheck-ai-host')).toBeNull();

      // 2) Switch to Monitoring areas tab: Source panel is hidden, so host warning IS preserved.
      await user.click(screen.getByTestId('camera-workspace-tab-regions'));
      await screen.findByTestId('camera-setup-inline-region-stage');
      expect(await screen.findByTestId('camera-recheck-ai-host')).toBeTruthy();

      // 3) Switch to PPE policy tab: Source panel is still hidden, so host warning IS preserved.
      await user.click(screen.getByTestId('selected-camera-open-ppe'));
      expect(await screen.findByTestId('camera-recheck-ai-host')).toBeTruthy();

      // 4) Edit PPE draft and click Select CAM-02 -> discard banner opens with >=44px mobile buttons.
      //    Clicking Keep editing restores focus to THAT exact triggering button (still visible),
      //    and pressing Tab moves cleanly to the next control inside the workspace.
      const ppePanel = await screen.findByTestId('camera-ppe-policy-panel');
      await user.click(await within(ppePanel).findByRole('checkbox', { name: 'Safety vest' }));
      const rail = screen.getByTestId('camera-setup-source-list');
      const cam2Row = within(rail).getByRole('listitem', { name: /South Yard Camera/i });
      const selectCam2Btn = within(cam2Row).getByRole('button', { name: /Select CAM-02/i });
      await user.click(selectCam2Btn);

      const keepBtn = await screen.findByRole('button', { name: 'Keep editing' });
      const discardBtn = screen.getByRole('button', { name: 'Discard changes' });
      expect(keepBtn.className).toContain('min-h-11');
      expect(discardBtn.className).toContain('min-h-11');
      expect(document.activeElement).toBe(keepBtn);

      await user.click(keepBtn);
      await waitFor(() => {
        expect(document.activeElement).toBe(selectCam2Btn);
      });
      await user.tab();
      expect(document.activeElement).not.toBe(document.body);
      expect(document.activeElement).not.toBe(selectCam2Btn);
      expect(workspaceShell.contains(document.activeElement)).toBe(true);
      expect(
        (within(ppePanel).getByRole('checkbox', { name: 'Safety vest' }) as HTMLInputElement)
          .checked,
      ).toBe(true);

      // 5) When the triggering control becomes hidden before Keep editing (e.g. responsive hide),
      //    focus falls back strictly inside the workspace (active PPE editor) and Tab advances cleanly.
      await user.click(selectCam2Btn);
      const keepBtn2 = await screen.findByRole('button', { name: 'Keep editing' });
      rail.setAttribute('hidden', '');
      await user.click(keepBtn2);
      const editorPane = screen.getByTestId('camera-ppe-editor-pane');
      await waitFor(() => {
        expect(document.activeElement).not.toBe(document.body);
        expect(workspaceShell.contains(document.activeElement)).toBe(true);
        expect(editorPane.contains(document.activeElement)).toBe(true);
      });
      const fallbackFocused = document.activeElement;
      await user.tab();
      expect(document.activeElement).not.toBe(document.body);
      expect(document.activeElement).not.toBe(fallbackFocused);
      expect(editorPane.contains(document.activeElement)).toBe(true);
      rail.removeAttribute('hidden');

      // 6) When navigation is blocked while focus is outside the workspace, Keep editing falls back
      //    strictly inside the workspace (never back outside or to document.body) and Tab works.
      const outsideBtn = screen.getByTestId('outside-workspace-control');
      outsideBtn.focus();
      expect(document.activeElement).toBe(outsideBtn);
      await router.navigate('/ppe');
      const keepBtn3 = await screen.findByRole('button', { name: 'Keep editing' });
      expect(document.activeElement).toBe(keepBtn3);
      await user.keyboard('{Escape}');
      await waitFor(() => {
        expect(document.activeElement).not.toBe(document.body);
        expect(document.activeElement).not.toBe(outsideBtn);
        expect(workspaceShell.contains(document.activeElement)).toBe(true);
        expect(editorPane.contains(document.activeElement)).toBe(true);
      });
      await user.tab();
      expect(editorPane.contains(document.activeElement)).toBe(true);

      // 7) Deep-linking directly to PPE policy (Source panel never mounted) MUST still show host warning.
      rendered.unmount();
      const deepLinkQueryClient = new QueryClient({
        defaultOptions: { queries: { retry: false } },
      });
      const deepLinkRouter = createMemoryRouter(
        [
          {
            path: '/camera-setup',
            element: (
              <CameraDraftNavigation>
                <CameraSetupView apiUrl={API_URL} sharedSession={makeSession()} />
              </CameraDraftNavigation>
            ),
          },
        ],
        { initialEntries: [`/camera-setup?siteId=${SITE_ID}&cameraId=${CAM_ID}&action=ppe`] },
      );
      render(
        <QueryClientProvider client={deepLinkQueryClient}>
          <RouterProvider router={deepLinkRouter} />
        </QueryClientProvider>,
      );
      await screen.findByTestId('camera-ppe-policy-panel');
      expect(screen.queryByTestId('camera-source-setup-panel')).toBeNull();
      expect(await screen.findByTestId('camera-recheck-ai-host')).toBeTruthy();
    } finally {
      hostsSpy.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it('preserves a parked zone polygon draft across tab switches when zone refetch fails transiently (503) after PPE save, recovers on retry, and still fails closed on 403', async () => {
    vi.stubEnv('VITE_SMARTSITE_ENABLE_SOURCE_SETUP', 'true');
    const ZONE_ID = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1';
    const nowIso = new Date().toISOString();
    const expIso = new Date(Date.now() + 240_000).toISOString();
    const sha = 'e'.repeat(64);
    const tinyJpegBytes = new Uint8Array([
      0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x01, 0x68, 0x02, 0x80, 0x01, 0x01, 0x11, 0x00,
      0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x00, 0xff, 0xd9,
    ]);
    const tinyJpeg = `data:image/jpeg;base64,${btoa(String.fromCharCode(...tinyJpegBytes))}`;
    const origImage = globalThis.Image;
    globalThis.Image = class MockImg {
      naturalWidth = 640;
      naturalHeight = 360;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      decode = () => Promise.resolve();
      set src(_v: string) {
        queueMicrotask(() => this.onload?.());
      }
    } as unknown as typeof Image;

    const hostsSpy = vi.spyOn(cameraSourceClient, 'hosts').mockResolvedValue([]);
    let failZonesMode: 'ok' | '503' | '403' = 'ok';
    let cameraVersion = 5;

    try {
      const zoneItem: ZoneResponse = {
        id: ZONE_ID,
        siteId: SITE_ID,
        code: 'Z-01',
        name: 'Excavation Zone',
        type: 'HAZARDOUS',
        restrictionPolicy: 'NONE',
        requiredPpe: ['HARD_HAT'],
        configurationLocked: false,
        createdAt: nowIso,
      };
      const listZones = vi
        .fn<SmartSiteManagementClient['listZones']>()
        .mockImplementation(async () => {
          if (failZonesMode === '503') {
            throw new ApiError('http', 'Zones temporarily unavailable', 503);
          }
          if (failZonesMode === '403') {
            throw new ApiError('http', 'Forbidden', 403);
          }
          return { items: [zoneItem], total: 1 } satisfies Page<ZoneResponse>;
        });
      const updateCameraPpePolicy = vi
        .fn<SmartSiteManagementClient['updateCameraPpePolicy']>()
        .mockImplementationOnce(async (_tok, _site, _cam, cmd) => {
          cameraVersion = 6;
          failZonesMode = '503';
          return {
            cameraId: CAM_ID,
            commandId: cmd.commandId,
            configurationVersion: 6,
            viewRevision: 1,
            bundleSha256: 'a'.repeat(64),
            replayed: false,
          };
        });

      mockUseManagementClient.mockReturnValue({
        listSites: vi.fn<SmartSiteManagementClient['listSites']>().mockResolvedValue({
          items: [
            {
              id: SITE_ID,
              code: 'SITE-01',
              name: 'Alpha Site',
              createdAt: nowIso,
            },
          ],
          total: 1,
        } satisfies Page<SiteResponse>),
        listCameras: vi
          .fn<SmartSiteManagementClient['listCameras']>()
          .mockImplementation(async () => ({
            items: [{ ...CAM_ACTIVE, configurationVersion: cameraVersion }],
            total: 1,
          })),
        getCamera: vi.fn<SmartSiteManagementClient['getCamera']>().mockImplementation(async () => ({
          ...CAM_ACTIVE,
          configurationVersion: cameraVersion,
        })),
        getCameraApplicationStatus: vi
          .fn<SmartSiteManagementClient['getCameraApplicationStatus']>()
          .mockImplementation(async () => ({
            siteId: SITE_ID,
            cameraId: CAM_ID,
            desiredRevision: cameraVersion,
            reportedRevision: cameraVersion,
            applicationState: 'LOADED' as const,
            viewValidity: 'UNCONFIRMED' as const,
            reasonCode: null,
            lastReceiptAt: nowIso,
            observedAt: nowIso,
          })),
        listZones,
        listRegions: vi.fn<SmartSiteManagementClient['listRegions']>().mockResolvedValue({
          items: [],
          total: 0,
        }),
        getCameraConfigurationReference: vi.fn().mockResolvedValue({
          viewValidity: 'UNCONFIRMED',
          image: {
            schemaVersion: 1,
            purpose: 'REGION_CONFIGURATION',
            sourceKind: 'LIVE',
            siteId: SITE_ID,
            cameraId: CAM_ID,
            configurationVersion: 5,
            referenceExpiresAt: expIso,
            frame: {
              cameraExternalId: CAM_ACTIVE.externalId,
              sessionId: 'ffffffff-ffff-4fff-8fff-fffffffffff5',
              sequenceNumber: '1',
              capturedAt: nowIso,
              width: 640,
              height: 360,
              imageDataUrl: tinyJpeg,
              imageSha256: sha,
            },
          },
          reference: {
            schemaVersion: '1.0.0',
            purpose: 'REGION_CONFIGURATION',
            sourceKind: 'LIVE',
            referenceId: '66666666-6666-4666-8666-666666666655',
            siteId: SITE_ID,
            cameraId: CAM_ID,
            sessionId: 'ffffffff-ffff-4fff-8fff-fffffffffff5',
            imageSha256: sha,
            width: 640,
            height: 360,
            capturedAt: nowIso,
            issuedAt: nowIso,
            expiresAt: expIso,
            configurationVersion: 5,
            viewRevision: 1,
          },
        }),
        readSavedPpePolicy: vi.fn().mockImplementation(async () => ({
          cameraId: CAM_ID,
          regionId: null,
          configurationVersion: cameraVersion,
          savedRevision: cameraVersion,
          policy: { mode: 'EXPLICIT' as const, requiredPpe: ['HARD_HAT' as const] },
        })),
        updateCameraPpePolicy,
      });

      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const router = createMemoryRouter(
        [
          {
            path: '/camera-setup',
            element: (
              <CameraDraftNavigation>
                <CameraSetupView apiUrl={API_URL} sharedSession={makeSession()} />
              </CameraDraftNavigation>
            ),
          },
        ],
        { initialEntries: [`/camera-setup?siteId=${SITE_ID}&cameraId=${CAM_ID}`] },
      );
      render(
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>,
      );

      // 1) Open Monitoring areas and draw a 4-point polygon draft
      fireEvent.click(await screen.findByTestId('camera-workspace-tab-regions'));
      const inlineStage = await screen.findByTestId('camera-setup-inline-region-stage');
      const getRefBtn = await within(inlineStage).findByRole('button', {
        name: 'Get configuration image',
      });
      await waitFor(() => expect((getRefBtn as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(getRefBtn);
      const startDrawBtn = await within(inlineStage).findByRole('button', {
        name: 'Start Drawing Region',
      });
      await waitFor(() => expect((startDrawBtn as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(startDrawBtn);

      const xInput = await within(inlineStage).findByLabelText('Point X (0–1)');
      const yInput = within(inlineStage).getByLabelText('Point Y (0–1)');
      const addPointBtn = within(inlineStage).getByRole('button', { name: 'Add Point' });
      for (const [x, y] of [
        [0.15, 0.2],
        [0.75, 0.2],
        [0.75, 0.8],
        [0.15, 0.8],
      ] as const) {
        fireEvent.change(xInput, { target: { value: String(x) } });
        fireEvent.change(yInput, { target: { value: String(y) } });
        fireEvent.click(addPointBtn);
      }
      expect(within(inlineStage).getByText(/Points:\s*4\s*\/\s*32/i)).toBeTruthy();

      // 2) Park polygon draft by switching to PPE policy tab and saving PPE -> triggers zones refetch which transiently fails 503
      fireEvent.click(screen.getByTestId('selected-camera-open-ppe'));
      const ppePanel = await screen.findByTestId('camera-ppe-policy-panel');
      fireEvent.click(await within(ppePanel).findByRole('checkbox', { name: 'Safety vest' }));
      fireEvent.click(within(ppePanel).getByRole('button', { name: 'Save PPE policy' }));
      await within(ppePanel).findByText(/Saved config: v6/i);
      await waitFor(() =>
        expect(screen.getByTestId('selected-camera-open-ppe').textContent).not.toMatch(/Saving/i),
      );

      // 3) Return to Monitoring areas -> transient 503 zone error MUST NOT unmount the drawer or wipe the 4-point draft!
      fireEvent.click(screen.getByTestId('camera-workspace-tab-regions'));
      const retryZonesBtn = await within(inlineStage).findByRole('button', { name: /Retry/i });
      expect(within(inlineStage).getByText(/Points:\s*4\s*\/\s*32/i)).toBeTruthy();
      expect(screen.getByTestId('camera-workspace-tab-regions').textContent).toMatch(/Unsaved/i);

      // 4) Retrying zones recovers cleanly while keeping all 4 drawn points
      failZonesMode = 'ok';
      fireEvent.click(retryZonesBtn);
      await waitFor(() =>
        expect(within(inlineStage).queryByRole('button', { name: /Retry/i })).toBeNull(),
      );
      expect(within(inlineStage).getByText(/Points:\s*4\s*\/\s*32/i)).toBeTruthy();

      // 5) Hard 403 zone denial MUST still fail closed and unmount the drawer
      failZonesMode = '403';
      await queryClient.invalidateQueries({
        predicate: (q) => q.queryKey[0] === 'ppe-monitoring' && q.queryKey.includes('zones'),
      });
      await waitFor(() =>
        expect(within(inlineStage).queryByText(/Points:\s*4\s*\/\s*32/i)).toBeNull(),
      );
    } finally {
      globalThis.Image = origImage;
      hostsSpy.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it('preserves active and parked zone polygon drafts when workspace camera catalog refresh fails transiently (503) after 409 region save or cross-tab PPE save, recovers on retry, and fails closed on 403', async () => {
    vi.stubEnv('VITE_SMARTSITE_ENABLE_SOURCE_SETUP', 'true');
    const ZONE_ID = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc9';
    const nowIso = new Date().toISOString();
    const expIso = new Date(Date.now() + 240_000).toISOString();
    const sha = 'f'.repeat(64);
    const tinyJpegBytes = new Uint8Array([
      0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x01, 0x68, 0x02, 0x80, 0x01, 0x01, 0x11, 0x00,
      0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x00, 0xff, 0xd9,
    ]);
    const tinyJpeg = `data:image/jpeg;base64,${btoa(String.fromCharCode(...tinyJpegBytes))}`;
    const origImage = globalThis.Image;
    globalThis.Image = class MockImg {
      naturalWidth = 640;
      naturalHeight = 360;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      decode = () => Promise.resolve();
      set src(_v: string) {
        queueMicrotask(() => this.onload?.());
      }
    } as unknown as typeof Image;

    const hostsSpy = vi.spyOn(cameraSourceClient, 'hosts').mockResolvedValue([]);
    let failCamerasMode: 'ok' | '503' | '403' = 'ok';
    let cameraVersion = 5;

    try {
      const zoneItem: ZoneResponse = {
        id: ZONE_ID,
        siteId: SITE_ID,
        code: 'Z-09',
        name: 'Hoist Zone',
        type: 'HAZARDOUS',
        restrictionPolicy: 'NONE',
        requiredPpe: ['HARD_HAT'],
        configurationLocked: false,
        createdAt: nowIso,
      };
      const listCameras = vi
        .fn<SmartSiteManagementClient['listCameras']>()
        .mockImplementation(async () => {
          if (failCamerasMode === '503') {
            throw new ApiError('http', 'Cameras temporarily unavailable', 503);
          }
          if (failCamerasMode === '403') {
            throw new ApiError('http', 'Forbidden', 403);
          }
          return {
            items: [{ ...CAM_ACTIVE, configurationVersion: cameraVersion }],
            total: 1,
          } satisfies Page<CameraResponse>;
        });
      const createPolicyReferenceRegion = vi
        .fn<SmartSiteManagementClient['createPolicyReferenceRegion']>()
        .mockImplementationOnce(async () => {
          failCamerasMode = '503';
          throw new ApiError('http', 'Configuration version changed', 409, {
            success: false,
            statusCode: 409,
            code: 'CONFLICT',
            message: 'Configuration version changed',
            requestId: 'req-409',
            timestamp: nowIso,
            path: `/api/v1/sites/${SITE_ID}/cameras/${CAM_ID}/reference-regions`,
          });
        });
      const updateCameraPpePolicy = vi
        .fn<SmartSiteManagementClient['updateCameraPpePolicy']>()
        .mockImplementationOnce(async (_tok, _site, _cam, cmd) => {
          cameraVersion = 6;
          failCamerasMode = '503';
          return {
            cameraId: CAM_ID,
            commandId: cmd.commandId,
            configurationVersion: 6,
            viewRevision: 1,
            bundleSha256: 'b'.repeat(64),
            replayed: false,
          };
        });

      mockUseManagementClient.mockReturnValue({
        listSites: vi.fn<SmartSiteManagementClient['listSites']>().mockResolvedValue({
          items: [
            {
              id: SITE_ID,
              code: 'SITE-01',
              name: 'Alpha Site',
              createdAt: nowIso,
            },
          ],
          total: 1,
        } satisfies Page<SiteResponse>),
        listCameras,
        getCamera: vi.fn<SmartSiteManagementClient['getCamera']>().mockImplementation(async () => ({
          ...CAM_ACTIVE,
          configurationVersion: cameraVersion,
        })),
        getCameraApplicationStatus: vi
          .fn<SmartSiteManagementClient['getCameraApplicationStatus']>()
          .mockImplementation(async () => ({
            siteId: SITE_ID,
            cameraId: CAM_ID,
            desiredRevision: cameraVersion,
            reportedRevision: cameraVersion,
            applicationState: 'LOADED' as const,
            viewValidity: 'UNCONFIRMED' as const,
            reasonCode: null,
            lastReceiptAt: nowIso,
            observedAt: nowIso,
          })),
        listZones: vi.fn<SmartSiteManagementClient['listZones']>().mockResolvedValue({
          items: [zoneItem],
          total: 1,
        } satisfies Page<ZoneResponse>),
        listRegions: vi.fn<SmartSiteManagementClient['listRegions']>().mockResolvedValue({
          items: [],
          total: 0,
        }),
        getCameraConfigurationReference: vi.fn().mockResolvedValue({
          viewValidity: 'UNCONFIRMED',
          image: {
            schemaVersion: 1,
            purpose: 'REGION_CONFIGURATION',
            sourceKind: 'LIVE',
            siteId: SITE_ID,
            cameraId: CAM_ID,
            configurationVersion: 5,
            referenceExpiresAt: expIso,
            frame: {
              cameraExternalId: CAM_ACTIVE.externalId,
              sessionId: 'ffffffff-ffff-4fff-8fff-fffffffffff9',
              sequenceNumber: '1',
              capturedAt: nowIso,
              width: 640,
              height: 360,
              imageDataUrl: tinyJpeg,
              imageSha256: sha,
            },
          },
          reference: {
            schemaVersion: '1.0.0',
            purpose: 'REGION_CONFIGURATION',
            sourceKind: 'LIVE',
            referenceId: '66666666-6666-4666-8666-666666666659',
            siteId: SITE_ID,
            cameraId: CAM_ID,
            sessionId: 'ffffffff-ffff-4fff-8fff-fffffffffff9',
            imageSha256: sha,
            width: 640,
            height: 360,
            capturedAt: nowIso,
            issuedAt: nowIso,
            expiresAt: expIso,
            configurationVersion: 5,
            viewRevision: 1,
          },
        }),
        readSavedPpePolicy: vi.fn().mockImplementation(async () => ({
          cameraId: CAM_ID,
          regionId: null,
          configurationVersion: cameraVersion,
          savedRevision: cameraVersion,
          policy: { mode: 'EXPLICIT' as const, requiredPpe: ['HARD_HAT' as const] },
        })),
        createPolicyReferenceRegion,
        updateCameraPpePolicy,
      });

      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const router = createMemoryRouter(
        [
          {
            path: '/camera-setup',
            element: (
              <CameraDraftNavigation>
                <CameraSetupView apiUrl={API_URL} sharedSession={makeSession()} />
              </CameraDraftNavigation>
            ),
          },
        ],
        { initialEntries: [`/camera-setup?siteId=${SITE_ID}&cameraId=${CAM_ID}`] },
      );
      render(
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>,
      );

      // 1) Open Monitoring areas, draw 4 points, choose policy, confirm view, and trigger 409 -> listCameras refetch fails 503
      fireEvent.click(await screen.findByTestId('camera-workspace-tab-regions'));
      const inlineStage = await screen.findByTestId('camera-setup-inline-region-stage');
      const getRefBtn = await within(inlineStage).findByRole('button', {
        name: 'Get configuration image',
      });
      await waitFor(() => expect((getRefBtn as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(getRefBtn);
      const startDrawBtn = await within(inlineStage).findByRole('button', {
        name: 'Start Drawing Region',
      });
      await waitFor(() => expect((startDrawBtn as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(startDrawBtn);

      const xInput = await within(inlineStage).findByLabelText('Point X (0–1)');
      const yInput = within(inlineStage).getByLabelText('Point Y (0–1)');
      const addPointBtn = within(inlineStage).getByRole('button', { name: 'Add Point' });
      for (const [x, y] of [
        [0.15, 0.2],
        [0.75, 0.2],
        [0.75, 0.8],
        [0.15, 0.8],
      ] as const) {
        fireEvent.change(xInput, { target: { value: String(x) } });
        fireEvent.change(yInput, { target: { value: String(y) } });
        fireEvent.click(addPointBtn);
      }
      fireEvent.change(await within(inlineStage).findByLabelText('Policy mode'), {
        target: { value: 'INHERIT' },
      });
      fireEvent.click(
        within(within(inlineStage).getByTestId('region-reference-view-consent')).getByRole(
          'checkbox',
        ),
      );
      const saveRegionBtn = within(inlineStage).getByRole('button', {
        name: 'Save Region',
      }) as HTMLButtonElement;
      await waitFor(() => expect(saveRegionBtn.disabled).toBe(false));
      fireEvent.click(saveRegionBtn);

      // 409 error and all 4 polygon points MUST survive transient 503 on workspace listCameras
      await screen.findByText(/Could not load configuration/i);
      const sourceRail = screen.getByTestId('camera-setup-source-rail');
      expect(within(sourceRail).getByText(/Could not load configuration/i)).toBeTruthy();
      expect(screen.getByTestId('camera-setup-inline-region-stage')).toBe(inlineStage);
      expect(within(inlineStage).getByTestId('polygon-server-error')).toBeTruthy();
      expect(within(inlineStage).getByText(/Points:\s*4\s*\/\s*32/i)).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Register camera' })).toBeNull();

      // Retry workspace catalog -> clears error banner while keeping all 4 points
      failCamerasMode = 'ok';
      fireEvent.click(within(sourceRail).getByRole('button', { name: 'Retry' }));
      await waitFor(() => expect(screen.queryByText(/Could not load configuration/i)).toBeNull());
      expect(within(inlineStage).getByText(/Points:\s*4\s*\/\s*32/i)).toBeTruthy();

      // 2) Switch to PPE policy tab (parking Zone draft) and save PPE -> listCameras refetch fails 503
      fireEvent.click(screen.getByTestId('selected-camera-open-ppe'));
      const ppePanel = await screen.findByTestId('camera-ppe-policy-panel');
      fireEvent.click(await within(ppePanel).findByRole('checkbox', { name: 'Safety vest' }));
      fireEvent.click(within(ppePanel).getByRole('button', { name: 'Save PPE policy' }));
      await within(ppePanel).findByText(/Saved config: v6/i);

      await screen.findByText(/Could not load configuration/i);
      await waitFor(() =>
        expect(screen.getByTestId('selected-camera-open-ppe').textContent).not.toMatch(/Saving/i),
      );
      expect(screen.getByTestId('camera-workspace-tab-regions').textContent).toMatch(/Unsaved/i);

      // Switch back to Monitoring areas during transient 503 -> parked 4-point draft is still intact!
      fireEvent.click(screen.getByTestId('camera-workspace-tab-regions'));
      expect(screen.getByTestId('camera-setup-inline-region-stage')).toBe(inlineStage);
      expect(within(inlineStage).getByText(/Points:\s*4\s*\/\s*32/i)).toBeTruthy();

      // Recover workspace catalog on Retry
      failCamerasMode = 'ok';
      fireEvent.click(
        within(screen.getByTestId('camera-setup-source-rail')).getByRole('button', {
          name: 'Retry',
        }),
      );
      await waitFor(() => expect(screen.queryByText(/Could not load configuration/i)).toBeNull());
      expect(within(inlineStage).getByText(/Points:\s*4\s*\/\s*32/i)).toBeTruthy();

      // 3) Hard 403 on workspace listCameras MUST fail closed immediately and unmount the region stage
      failCamerasMode = '403';
      await queryClient.invalidateQueries({
        predicate: (q) => q.queryKey[0] === 'camera-setup' && q.queryKey.includes('cameras'),
      });
      await waitFor(() => {
        expect(screen.queryByTestId('camera-setup-inline-region-stage')).toBeNull();
        expect(
          screen.getByText(/Configuration access is unavailable for this scope/i),
        ).toBeTruthy();
      });
    } finally {
      globalThis.Image = origImage;
      hostsSpy.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it('disables stale submit and catalog controls during transient 503 while preserving drafts, and fails closed on mixed sites 503 + cameras 404', async () => {
    vi.stubEnv('VITE_SMARTSITE_ENABLE_SOURCE_SETUP', 'true');
    const ZONE_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccc10';
    const nowIso = new Date().toISOString();
    const expIso = new Date(Date.now() + 240_000).toISOString();
    const sha = 'a'.repeat(64);
    const tinyJpegBytes = new Uint8Array([
      0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x01, 0x68, 0x02, 0x80, 0x01, 0x01, 0x11, 0x00,
      0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x00, 0xff, 0xd9,
    ]);
    const tinyJpeg = `data:image/jpeg;base64,${btoa(String.fromCharCode(...tinyJpegBytes))}`;
    const origImage = globalThis.Image;
    globalThis.Image = class MockImg {
      naturalWidth = 640;
      naturalHeight = 360;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      decode = () => Promise.resolve();
      set src(_v: string) {
        queueMicrotask(() => this.onload?.());
      }
    } as unknown as typeof Image;

    const hostsSpy = vi.spyOn(cameraSourceClient, 'hosts').mockResolvedValue([]);
    let sitesMode: 'ok' | '503' = 'ok';
    let camerasMode: 'ok' | '503' | '404' = 'ok';

    try {
      const zoneItem: ZoneResponse = {
        id: ZONE_ID,
        siteId: SITE_ID,
        code: 'Z-10',
        name: 'Audit Zone',
        type: 'HAZARDOUS',
        restrictionPolicy: 'NONE',
        requiredPpe: ['HARD_HAT'],
        configurationLocked: false,
        createdAt: nowIso,
      };
      mockUseManagementClient.mockReturnValue({
        listSites: vi.fn<SmartSiteManagementClient['listSites']>().mockImplementation(async () => {
          if (sitesMode === '503') {
            throw new ApiError('http', 'Sites temporarily unavailable', 503);
          }
          return {
            items: [{ id: SITE_ID, code: 'SITE-01', name: 'Alpha Site', createdAt: nowIso }],
            total: 1,
          } satisfies Page<SiteResponse>;
        }),
        listCameras: vi
          .fn<SmartSiteManagementClient['listCameras']>()
          .mockImplementation(async () => {
            if (camerasMode === '503') {
              throw new ApiError('http', 'Cameras temporarily unavailable', 503);
            }
            if (camerasMode === '404') {
              throw new ApiError('http', 'Site not found', 404);
            }
            return { items: [CAM_ACTIVE], total: 1 } satisfies Page<CameraResponse>;
          }),
        getCamera: vi.fn<SmartSiteManagementClient['getCamera']>().mockResolvedValue(CAM_ACTIVE),
        getCameraApplicationStatus: vi
          .fn<SmartSiteManagementClient['getCameraApplicationStatus']>()
          .mockResolvedValue({
            siteId: SITE_ID,
            cameraId: CAM_ID,
            desiredRevision: CAM_ACTIVE.configurationVersion,
            reportedRevision: CAM_ACTIVE.configurationVersion,
            applicationState: 'LOADED' as const,
            viewValidity: 'UNCONFIRMED' as const,
            reasonCode: null,
            lastReceiptAt: nowIso,
            observedAt: nowIso,
          }),
        listZones: vi.fn<SmartSiteManagementClient['listZones']>().mockResolvedValue({
          items: [zoneItem],
          total: 1,
        } satisfies Page<ZoneResponse>),
        listRegions: vi.fn<SmartSiteManagementClient['listRegions']>().mockResolvedValue({
          items: [],
          total: 0,
        }),
        getCameraConfigurationReference: vi.fn().mockResolvedValue({
          viewValidity: 'UNCONFIRMED',
          image: {
            schemaVersion: 1,
            purpose: 'REGION_CONFIGURATION',
            sourceKind: 'LIVE',
            siteId: SITE_ID,
            cameraId: CAM_ID,
            configurationVersion: CAM_ACTIVE.configurationVersion,
            referenceExpiresAt: expIso,
            frame: {
              cameraExternalId: CAM_ACTIVE.externalId,
              sessionId: 'ffffffff-ffff-4fff-8fff-ffffffffff10',
              sequenceNumber: '1',
              capturedAt: nowIso,
              width: 640,
              height: 360,
              imageDataUrl: tinyJpeg,
              imageSha256: sha,
            },
          },
          reference: {
            schemaVersion: '1.0.0',
            purpose: 'REGION_CONFIGURATION',
            sourceKind: 'LIVE',
            referenceId: '66666666-6666-4666-8666-666666666610',
            siteId: SITE_ID,
            cameraId: CAM_ID,
            sessionId: 'ffffffff-ffff-4fff-8fff-ffffffffff10',
            imageSha256: sha,
            width: 640,
            height: 360,
            capturedAt: nowIso,
            issuedAt: nowIso,
            expiresAt: expIso,
            configurationVersion: CAM_ACTIVE.configurationVersion,
            viewRevision: 1,
          },
        }),
        readSavedPpePolicy: vi.fn().mockResolvedValue({
          cameraId: CAM_ID,
          regionId: null,
          configurationVersion: CAM_ACTIVE.configurationVersion,
          savedRevision: CAM_ACTIVE.configurationVersion,
          policy: { mode: 'EXPLICIT' as const, requiredPpe: ['HARD_HAT' as const] },
        }),
      });

      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const router = createMemoryRouter(
        [
          {
            path: '/camera-setup',
            element: (
              <CameraDraftNavigation>
                <CameraSetupView apiUrl={API_URL} sharedSession={makeSession()} />
              </CameraDraftNavigation>
            ),
          },
        ],
        { initialEntries: [`/camera-setup?siteId=${SITE_ID}&cameraId=${CAM_ID}`] },
      );
      render(
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>,
      );

      // 1) Prepare both a ready-to-save Region draft and a ready-to-save PPE draft
      fireEvent.click(await screen.findByTestId('camera-workspace-tab-regions'));
      const inlineStage = await screen.findByTestId('camera-setup-inline-region-stage');
      const getRefBtn = await within(inlineStage).findByRole('button', {
        name: 'Get configuration image',
      });
      await waitFor(() => expect((getRefBtn as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(getRefBtn);
      const startDrawBtn = await within(inlineStage).findByRole('button', {
        name: 'Start Drawing Region',
      });
      await waitFor(() => expect((startDrawBtn as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(startDrawBtn);
      const xInput = await within(inlineStage).findByLabelText('Point X (0–1)');
      const yInput = within(inlineStage).getByLabelText('Point Y (0–1)');
      const addPointBtn = within(inlineStage).getByRole('button', { name: 'Add Point' });
      for (const [x, y] of [
        [0.15, 0.2],
        [0.75, 0.2],
        [0.75, 0.8],
        [0.15, 0.8],
      ] as const) {
        fireEvent.change(xInput, { target: { value: String(x) } });
        fireEvent.change(yInput, { target: { value: String(y) } });
        fireEvent.click(addPointBtn);
      }
      fireEvent.change(await within(inlineStage).findByLabelText('Policy mode'), {
        target: { value: 'INHERIT' },
      });
      fireEvent.click(
        within(within(inlineStage).getByTestId('region-reference-view-consent')).getByRole(
          'checkbox',
        ),
      );
      const saveRegionBtn = within(inlineStage).getByRole('button', {
        name: 'Save Region',
      }) as HTMLButtonElement;
      await waitFor(() => expect(saveRegionBtn.disabled).toBe(false));

      fireEvent.click(screen.getByTestId('selected-camera-open-ppe'));
      const ppePanel = await screen.findByTestId('camera-ppe-policy-panel');
      const vestCheckbox = (await within(ppePanel).findByRole('checkbox', {
        name: 'Safety vest',
      })) as HTMLInputElement;
      fireEvent.click(vestCheckbox);
      expect(vestCheckbox.checked).toBe(true);
      const savePpeBtn = within(ppePanel).getByRole('button', {
        name: 'Save PPE policy',
      }) as HTMLButtonElement;
      await waitFor(() => expect(savePpeBtn.disabled).toBe(false));

      // 2) Transient 503 on listCameras: drafts stay mounted, but ALL stale submit & catalog controls are disabled/hidden
      camerasMode = '503';
      await queryClient.invalidateQueries({
        predicate: (q) => q.queryKey[0] === 'camera-setup' && q.queryKey.includes('cameras'),
      });
      await screen.findByText(/Could not load configuration/i);

      expect(vestCheckbox.checked).toBe(true);
      expect(savePpeBtn.disabled).toBe(true);
      expect(
        (
          screen.getByRole('button', {
            name: /Edit camera settings \(CAM-01\)/i,
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(true);
      expect(screen.queryByRole('button', { name: 'Register camera' })).toBeNull();
      expect(screen.queryByRole('button', { name: /Set up Zone PPE|Zones/i })).toBeNull();

      // Returning to Regions tab during 503 keeps all 4 points, while Save Region stays disabled
      fireEvent.click(screen.getByTestId('camera-workspace-tab-regions'));
      expect(within(inlineStage).getByText(/Points:\s*4\s*\/\s*32/i)).toBeTruthy();
      expect(saveRegionBtn.disabled).toBe(true);

      // 3) Retry recovers listCameras -> Save Region and Save PPE policy re-enable with both drafts intact
      camerasMode = 'ok';
      fireEvent.click(
        within(screen.getByTestId('camera-setup-source-rail')).getByRole('button', {
          name: 'Retry',
        }),
      );
      await waitFor(() => expect(screen.queryByText(/Could not load configuration/i)).toBeNull());
      await waitFor(() => expect(saveRegionBtn.disabled).toBe(false));
      fireEvent.click(screen.getByTestId('selected-camera-open-ppe'));
      await waitFor(() => expect(savePpeBtn.disabled).toBe(false));
      expect(vestCheckbox.checked).toBe(true);

      // 4) Mixed sites 503 + cameras 404 MUST fail closed (sites 503 must NEVER bypass cameras 404!)
      sitesMode = '503';
      camerasMode = '404';
      await queryClient.invalidateQueries({
        predicate: (q) => q.queryKey[0] === 'camera-setup',
      });
      await waitFor(() => {
        expect(screen.queryByTestId('camera-setup-inline-region-stage')).toBeNull();
        expect(screen.queryByTestId('camera-ppe-policy-panel')).toBeNull();
        expect(screen.queryByTestId('camera-setup-source-rail')).toBeNull();
        expect(screen.getByText(/Could not load configuration/i)).toBeTruthy();
      });

      // Recovering sites while cameras remains 404 surfaces 404 scope unavailability with zero resurrected drafts
      sitesMode = 'ok';
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      await waitFor(() => {
        expect(screen.queryByTestId('camera-setup-inline-region-stage')).toBeNull();
        expect(screen.queryByTestId('camera-ppe-policy-panel')).toBeNull();
        expect(
          screen.getByText(/Configuration access is unavailable for this scope/i),
        ).toBeTruthy();
      });
    } finally {
      globalThis.Image = origImage;
      hostsSpy.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it('guards Site A -> Site B switch after 503 without leaking Site A drafts or stale exit state, and revokes cleanly on 401', async () => {
    vi.stubEnv('VITE_SMARTSITE_ENABLE_SOURCE_SETUP', 'true');
    const SITE_B_ID = '11111111-1111-4111-8111-111111111112';
    const CAM_B_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa9';
    const ZONE_A_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccc11';
    const nowIso = new Date().toISOString();
    const expIso = new Date(Date.now() + 240_000).toISOString();
    const sha = 'd'.repeat(64);
    const tinyJpegBytes = new Uint8Array([
      0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x01, 0x68, 0x02, 0x80, 0x01, 0x01, 0x11, 0x00,
      0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x00, 0xff, 0xd9,
    ]);
    const tinyJpeg = `data:image/jpeg;base64,${btoa(String.fromCharCode(...tinyJpegBytes))}`;
    const origImage = globalThis.Image;
    globalThis.Image = class MockImg {
      naturalWidth = 640;
      naturalHeight = 360;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      decode = () => Promise.resolve();
      set src(_v: string) {
        queueMicrotask(() => this.onload?.());
      }
    } as unknown as typeof Image;

    const hostsSpy = vi.spyOn(cameraSourceClient, 'hosts').mockResolvedValue([]);
    const onSignOut = vi.fn();
    let siteACamerasMode: 'ok' | '503' | '403' | '401' = 'ok';

    const camA2: CameraResponse = {
      ...CAM_ACTIVE,
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2',
      code: 'CAM-02',
      name: 'South Gate Camera',
      externalId: 'edge-south-02',
    };
    const camB: CameraResponse = {
      ...CAM_ACTIVE,
      id: CAM_B_ID,
      siteId: SITE_B_ID,
      code: 'CAM-B1',
      name: 'Beta Yard Camera',
      externalId: 'edge-beta-01',
      configurationVersion: 2,
    };

    try {
      mockUseManagementClient.mockReturnValue({
        listSites: vi.fn<SmartSiteManagementClient['listSites']>().mockResolvedValue({
          items: [
            { id: SITE_ID, code: 'SITE-01', name: 'Alpha Site', createdAt: nowIso },
            { id: SITE_B_ID, code: 'SITE-02', name: 'Beta Site', createdAt: nowIso },
          ],
          total: 2,
        } satisfies Page<SiteResponse>),
        listCameras: vi
          .fn<SmartSiteManagementClient['listCameras']>()
          .mockImplementation(async (_tok, targetSiteId) => {
            if (targetSiteId === SITE_B_ID) {
              return { items: [camB], total: 1 } satisfies Page<CameraResponse>;
            }
            if (siteACamerasMode === '503') {
              throw new ApiError('http', 'Site A cameras unavailable', 503);
            }
            if (siteACamerasMode === '403') {
              throw new ApiError('http', 'Forbidden', 403);
            }
            if (siteACamerasMode === '401') {
              throw new ApiError('http', 'Session expired', 401);
            }
            return { items: [CAM_ACTIVE, camA2], total: 2 } satisfies Page<CameraResponse>;
          }),
        getCamera: vi
          .fn<SmartSiteManagementClient['getCamera']>()
          .mockImplementation(async (_tok, targetSiteId) =>
            targetSiteId === SITE_B_ID ? camB : CAM_ACTIVE,
          ),
        getCameraApplicationStatus: vi
          .fn<SmartSiteManagementClient['getCameraApplicationStatus']>()
          .mockImplementation(async (_tok, targetSiteId, targetCamId) => ({
            siteId: targetSiteId,
            cameraId: targetCamId,
            desiredRevision: targetSiteId === SITE_B_ID ? 2 : CAM_ACTIVE.configurationVersion,
            reportedRevision: targetSiteId === SITE_B_ID ? 2 : CAM_ACTIVE.configurationVersion,
            applicationState: 'LOADED' as const,
            viewValidity: 'UNCONFIRMED' as const,
            reasonCode: null,
            lastReceiptAt: nowIso,
            observedAt: nowIso,
          })),
        listZones: vi
          .fn<SmartSiteManagementClient['listZones']>()
          .mockImplementation(async (_tok, targetSiteId) => ({
            items:
              targetSiteId === SITE_ID
                ? [
                    {
                      id: ZONE_A_ID,
                      siteId: SITE_ID,
                      code: 'Z-A1',
                      name: 'Alpha Zone',
                      type: 'HAZARDOUS',
                      restrictionPolicy: 'NONE',
                      requiredPpe: ['HARD_HAT'],
                      configurationLocked: false,
                      createdAt: nowIso,
                    },
                  ]
                : [],
            total: targetSiteId === SITE_ID ? 1 : 0,
          })),
        listRegions: vi.fn<SmartSiteManagementClient['listRegions']>().mockResolvedValue({
          items: [],
          total: 0,
        }),
        getCameraConfigurationReference: vi.fn().mockResolvedValue({
          viewValidity: 'UNCONFIRMED',
          image: {
            schemaVersion: 1,
            purpose: 'REGION_CONFIGURATION',
            sourceKind: 'LIVE',
            siteId: SITE_ID,
            cameraId: CAM_ID,
            configurationVersion: CAM_ACTIVE.configurationVersion,
            referenceExpiresAt: expIso,
            frame: {
              cameraExternalId: CAM_ACTIVE.externalId,
              sessionId: 'ffffffff-ffff-4fff-8fff-ffffffffff11',
              sequenceNumber: '1',
              capturedAt: nowIso,
              width: 640,
              height: 360,
              imageDataUrl: tinyJpeg,
              imageSha256: sha,
            },
          },
          reference: {
            schemaVersion: '1.0.0',
            purpose: 'REGION_CONFIGURATION',
            sourceKind: 'LIVE',
            referenceId: '66666666-6666-4666-8666-666666666611',
            siteId: SITE_ID,
            cameraId: CAM_ID,
            sessionId: 'ffffffff-ffff-4fff-8fff-ffffffffff11',
            imageSha256: sha,
            width: 640,
            height: 360,
            capturedAt: nowIso,
            issuedAt: nowIso,
            expiresAt: expIso,
            configurationVersion: CAM_ACTIVE.configurationVersion,
            viewRevision: 1,
          },
        }),
        readSavedPpePolicy: vi.fn().mockResolvedValue({
          cameraId: CAM_ID,
          regionId: null,
          configurationVersion: CAM_ACTIVE.configurationVersion,
          savedRevision: CAM_ACTIVE.configurationVersion,
          policy: { mode: 'EXPLICIT' as const, requiredPpe: ['HARD_HAT' as const] },
        }),
      });

      const multiSiteSession: SharedSession = {
        ...makeSession(),
        onSignOut,
        user: {
          ...makeSession().user,
          roleAssignments: [
            { role: 'SITE_MANAGER', siteId: SITE_ID },
            { role: 'SITE_MANAGER', siteId: SITE_B_ID },
          ],
        },
      };

      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const router = createMemoryRouter(
        [
          {
            path: '/camera-setup',
            element: (
              <CameraDraftNavigation>
                <CameraSetupView apiUrl={API_URL} sharedSession={multiSiteSession} />
              </CameraDraftNavigation>
            ),
          },
        ],
        { initialEntries: [`/camera-setup?siteId=${SITE_ID}&cameraId=${CAM_ID}`] },
      );
      render(
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>,
      );

      // 1) Draw a point on Site A -> Site A listCameras fails with 503
      fireEvent.click(await screen.findByTestId('camera-workspace-tab-regions'));
      const inlineStage = await screen.findByTestId('camera-setup-inline-region-stage');
      const getRefBtn = await within(inlineStage).findByRole('button', {
        name: 'Get configuration image',
      });
      await waitFor(() => expect((getRefBtn as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(getRefBtn);
      const startDrawBtn = await within(inlineStage).findByRole('button', {
        name: 'Start Drawing Region',
      });
      await waitFor(() => expect((startDrawBtn as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(startDrawBtn);
      fireEvent.change(await within(inlineStage).findByLabelText('Point X (0–1)'), {
        target: { value: '0.25' },
      });
      fireEvent.change(within(inlineStage).getByLabelText('Point Y (0–1)'), {
        target: { value: '0.35' },
      });
      fireEvent.click(within(inlineStage).getByRole('button', { name: 'Add Point' }));
      expect(within(inlineStage).getByText(/Points:\s*1\s*\/\s*32/i)).toBeTruthy();

      siteACamerasMode = '503';
      await queryClient.invalidateQueries({
        predicate: (q) => q.queryKey[0] === 'camera-setup' && q.queryKey.includes('cameras'),
      });
      await screen.findByText(/Could not load configuration/i);

      // 2) Switch Site A -> Site B after 503: Keep editing preserves Site A draft, then Discard switches cleanly to Site B
      const siteSelect = screen.getByLabelText('Site', {
        selector: 'select#camera-setup-site',
      }) as HTMLSelectElement;
      fireEvent.change(siteSelect, { target: { value: SITE_B_ID } });
      fireEvent.click(await screen.findByRole('button', { name: 'Keep editing' }));
      expect(siteSelect.value).toBe(SITE_ID);
      expect(within(inlineStage).getByText(/Points:\s*1\s*\/\s*32/i)).toBeTruthy();

      fireEvent.change(siteSelect, { target: { value: SITE_B_ID } });
      fireEvent.click(await screen.findByRole('button', { name: 'Discard changes' }));
      await screen.findAllByText(/Beta Yard Camera/i);
      expect(screen.queryByTestId('camera-setup-inline-region-stage')).toBeNull();
      expect(screen.queryByText(/Could not load configuration/i)).toBeNull();
      expect(screen.getByRole('button', { name: 'Register camera' })).toBeTruthy();

      // 3) Switch BACK to Site A while Site A still returns 503 -> zero leaked draft, must fail closed (no master-detail)
      fireEvent.change(siteSelect, { target: { value: SITE_ID } });
      await screen.findByText(/Could not load configuration/i);
      expect(screen.queryByTestId('camera-setup-source-rail')).toBeNull();
      expect(screen.queryByTestId('camera-setup-inline-region-stage')).toBeNull();

      // 4) Recover Site A, create a dirty draft, open a pending camera-switch exit during 503, then fail 403 ->
      //    stale pendingInlineExit MUST be cleared so recovering later and editing does NOT resurrect a ghost discard banner
      siteACamerasMode = 'ok';
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      fireEvent.click(await screen.findByTestId('camera-workspace-tab-regions'));
      const stage2 = await screen.findByTestId('camera-setup-inline-region-stage');
      const getRefBtn2 = await within(stage2).findByRole('button', {
        name: 'Get configuration image',
      });
      await waitFor(() => expect((getRefBtn2 as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(getRefBtn2);
      const startDrawBtn2 = await within(stage2).findByRole('button', {
        name: 'Start Drawing Region',
      });
      await waitFor(() => expect((startDrawBtn2 as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(startDrawBtn2);
      fireEvent.change(await within(stage2).findByLabelText('Point X (0–1)'), {
        target: { value: '0.3' },
      });
      fireEvent.change(within(stage2).getByLabelText('Point Y (0–1)'), {
        target: { value: '0.4' },
      });
      fireEvent.click(within(stage2).getByRole('button', { name: 'Add Point' }));

      siteACamerasMode = '503';
      await queryClient.invalidateQueries({
        predicate: (q) => q.queryKey[0] === 'camera-setup' && q.queryKey.includes('cameras'),
      });
      await screen.findByText(/Could not load configuration/i);
      expect(within(stage2).getByText(/Points:\s*1\s*\/\s*32/i)).toBeTruthy();

      // Trigger pending camera-switch discard banner, then fail Retry with 403
      fireEvent.click(screen.getByRole('button', { name: 'Select CAM-02' }));
      expect(await screen.findByRole('button', { name: 'Discard changes' })).toBeTruthy();

      siteACamerasMode = '403';
      fireEvent.click(
        within(screen.getByTestId('camera-setup-source-rail')).getByRole('button', {
          name: 'Retry',
        }),
      );
      await waitFor(() => {
        expect(screen.queryByTestId('camera-setup-inline-region-stage')).toBeNull();
        expect(
          screen.getByText(/Configuration access is unavailable for this scope/i),
        ).toBeTruthy();
      });

      // Recover after 403, start a fresh draft -> NO ghost Discard changes banner from before 403!
      siteACamerasMode = 'ok';
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      fireEvent.click(await screen.findByTestId('camera-workspace-tab-regions'));
      const stage3 = await screen.findByTestId('camera-setup-inline-region-stage');
      const getRefBtn3 = await within(stage3).findByRole('button', {
        name: 'Get configuration image',
      });
      await waitFor(() => expect((getRefBtn3 as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(getRefBtn3);
      const startDrawBtn3 = await within(stage3).findByRole('button', {
        name: 'Start Drawing Region',
      });
      await waitFor(() => expect((startDrawBtn3 as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(startDrawBtn3);
      fireEvent.change(await within(stage3).findByLabelText('Point X (0–1)'), {
        target: { value: '0.2' },
      });
      fireEvent.change(within(stage3).getByLabelText('Point Y (0–1)'), {
        target: { value: '0.2' },
      });
      fireEvent.click(within(stage3).getByRole('button', { name: 'Add Point' }));
      expect(screen.queryByRole('button', { name: 'Discard changes' })).toBeNull();

      // 5) Hit 503 then 401 -> immediate session revocation + signOut once, no Retry button
      siteACamerasMode = '503';
      await queryClient.invalidateQueries({
        predicate: (q) => q.queryKey[0] === 'camera-setup' && q.queryKey.includes('cameras'),
      });
      await screen.findByText(/Could not load configuration/i);

      siteACamerasMode = '401';
      fireEvent.click(
        within(screen.getByTestId('camera-setup-source-rail')).getByRole('button', {
          name: 'Retry',
        }),
      );
      await waitFor(() => {
        expect(screen.queryByTestId('camera-setup-inline-region-stage')).toBeNull();
        expect(screen.getByRole('alert').textContent).toBe('Sign in to manage configuration.');
      });
      expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
      expect(onSignOut).toHaveBeenCalledTimes(1);
    } finally {
      globalThis.Image = origImage;
      hostsSpy.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it('preserves clean-scope PPE activation 503 error and idempotent commandId across transient listCameras 503 (F3)', async () => {
    vi.stubEnv('VITE_SMARTSITE_ENABLE_SOURCE_SETUP', 'true');
    const INACTIVE_REGION_ID = 'dddddddd-dddd-4ddd-8ddd-ddddddddddd3';
    const nowIso = new Date().toISOString();
    let failCameras = false;
    const activateRegionWithPpePolicy = vi
      .fn()
      .mockRejectedValueOnce(new ApiError('http', 'Service Unavailable', 503))
      .mockImplementationOnce(async (_tok, _site, _cam, _regId, command) => ({
        cameraId: CAM_ID,
        regionId: INACTIVE_REGION_ID,
        commandId: command.commandId,
        configurationVersion: 6,
        viewRevision: 1,
        bundleSha256: 'c'.repeat(64),
        replayed: false,
      }));

    try {
      mockUseManagementClient.mockReturnValue({
        listSites: vi.fn<SmartSiteManagementClient['listSites']>().mockResolvedValue({
          items: [
            {
              id: SITE_ID,
              code: 'SITE-01',
              name: 'Alpha Site',
              createdAt: '2026-11-01T00:00:00.000Z',
            },
          ],
          total: 1,
        } satisfies Page<SiteResponse>),
        listCameras: vi
          .fn<SmartSiteManagementClient['listCameras']>()
          .mockImplementation(async () => {
            if (failCameras) throw new ApiError('http', 'Service Unavailable', 503);
            return { items: [CAM_ACTIVE], total: 1 };
          }),
        getCamera: vi.fn<SmartSiteManagementClient['getCamera']>().mockResolvedValue(CAM_ACTIVE),
        getCameraApplicationStatus: vi
          .fn<SmartSiteManagementClient['getCameraApplicationStatus']>()
          .mockResolvedValue({
            siteId: SITE_ID,
            cameraId: CAM_ID,
            desiredRevision: 5,
            reportedRevision: 5,
            applicationState: 'LOADED',
            viewValidity: 'UNCONFIRMED',
            reasonCode: null,
            lastReceiptAt: nowIso,
            observedAt: nowIso,
          }),
        listZones: vi.fn<SmartSiteManagementClient['listZones']>().mockResolvedValue({
          items: [
            {
              id: ZONE_ID,
              siteId: SITE_ID,
              code: 'Z-01',
              name: 'Excavation Area',
              type: 'STANDARD',
              restrictionPolicy: 'NONE',
              requiredPpe: ['HARD_HAT'],
              configurationLocked: false,
              createdAt: '2026-11-01T00:00:00.000Z',
            },
          ],
          total: 1,
        } satisfies Page<ZoneResponse>),
        listRegions: vi.fn<SmartSiteManagementClient['listRegions']>().mockResolvedValue({
          items: [
            {
              id: INACTIVE_REGION_ID,
              cameraId: CAM_ID,
              zoneId: ZONE_ID,
              polygon: {
                coordinates: [
                  [0.1, 0.1],
                  [0.4, 0.1],
                  [0.4, 0.4],
                ],
              },
              coordinateSpace: 'NORMALIZED_0_1',
              version: 1,
              isActive: false,
              createdAt: '2026-11-01T00:00:00.000Z',
            },
          ],
          total: 1,
        }),
        readSavedPpePolicy: vi
          .fn()
          .mockImplementation(async (_tok, _siteId, _camId, regionId: string | null) => ({
            cameraId: CAM_ID,
            regionId,
            configurationVersion: 5,
            savedRevision: 5,
            policy: regionId
              ? { mode: 'INHERIT' as const }
              : { mode: 'EXPLICIT' as const, requiredPpe: ['HARD_HAT' as const] },
          })),
        activateRegionWithPpePolicy,
      });

      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const router = createMemoryRouter(
        [
          {
            path: '/camera-setup',
            element: (
              <CameraDraftNavigation>
                <CameraSetupView apiUrl={API_URL} sharedSession={makeSession()} />
              </CameraDraftNavigation>
            ),
          },
        ],
        { initialEntries: [`/camera-setup?siteId=${SITE_ID}&cameraId=${CAM_ID}`] },
      );

      render(
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>,
      );

      fireEvent.click(await screen.findByTestId('selected-camera-open-ppe'));
      const ppePanel = await screen.findByTestId('camera-ppe-policy-panel');
      fireEvent.change(await within(ppePanel).findByLabelText('Policy scope'), {
        target: { value: INACTIVE_REGION_ID },
      });
      fireEvent.click(
        await within(ppePanel).findByRole('button', { name: 'Activate region with this policy' }),
      );
      await within(ppePanel).findByTestId('camera-ppe-save-error-retry');

      // Transient listCameras 503 must NOT unmount PPE panel or lose error/commandId
      failCameras = true;
      await queryClient.invalidateQueries({
        predicate: (q) => q.queryKey[0] === 'camera-setup' && q.queryKey.includes('cameras'),
      });
      await screen.findByText(/Could not load configuration/i);
      expect(screen.getByTestId('camera-ppe-policy-panel')).toBeTruthy();
      expect(screen.getByTestId('camera-ppe-save-error')).toBeTruthy();

      // Recover listCameras and retry -> exact same idempotent commandId is replayed
      failCameras = false;
      fireEvent.click(
        within(screen.getByTestId('camera-setup-source-rail')).getByRole('button', {
          name: 'Retry',
        }),
      );
      await waitFor(() => expect(screen.queryByText(/Could not load configuration/i)).toBeNull());
      fireEvent.click(screen.getByTestId('camera-ppe-save-error-retry'));
      await waitFor(() => expect(activateRegionWithPpePolicy).toHaveBeenCalledTimes(2));
      expect(activateRegionWithPpePolicy.mock.calls[1]?.[4]?.commandId).toBe(
        activateRegionWithPpePolicy.mock.calls[0]?.[4]?.commandId,
      );
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('preserves Site, Camera, Monitoring areas tab, and Restricted Zone across SPA navigation to Zone Permissions and return to Camera Setup', async () => {
    vi.stubEnv('VITE_SMARTSITE_ENABLE_SOURCE_SETUP', 'true');
    const SITE_2_ID = '22222222-2222-4222-8222-222222222222';
    const CAM_S2_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa22';
    const ZONE_OPEN_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccc21';
    const ZONE_RESTRICTED_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccc22';
    const WORKER_1_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeee1';
    const CONTRACTOR_1_ID = '99999999-9999-4999-8999-999999999901';
    const PART_1_ID = '99999999-9999-4999-8999-999999999911';
    const nowIso = new Date().toISOString();

    const CAM_S2: CameraResponse = {
      ...CAM_ACTIVE,
      id: CAM_S2_ID,
      siteId: SITE_2_ID,
      code: 'CAM-B2',
      name: 'Substation Camera',
      externalId: 'cam-substation-02',
    };

    const CAM_S2_OTHER: CameraResponse = {
      ...CAM_ACTIVE,
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa23',
      siteId: SITE_2_ID,
      code: 'CAM-B3',
      name: 'Yard North Camera',
      externalId: 'cam-yard-03',
    };

    try {
      let simulatePageOneWithoutCamS2 = false;
      let holdNextListCameras = false;
      let resolveDeferredCameras: ((value: Page<CameraResponse>) => void) | null = null;
      mockUseManagementClient.mockReturnValue({
        listSites: vi.fn<SmartSiteManagementClient['listSites']>().mockResolvedValue({
          items: [
            { id: SITE_ID, code: 'SITE-01', name: 'Alpha Site', createdAt: nowIso },
            { id: SITE_2_ID, code: 'SITE-02', name: 'Beta Site', createdAt: nowIso },
          ],
          total: 2,
        } satisfies Page<SiteResponse>),
        listCameras: vi
          .fn<SmartSiteManagementClient['listCameras']>()
          .mockImplementation(async (_tok, sId) => {
            if (holdNextListCameras && sId === SITE_2_ID) {
              holdNextListCameras = false;
              return await new Promise<Page<CameraResponse>>((resolve) => {
                resolveDeferredCameras = resolve;
              });
            }
            if (simulatePageOneWithoutCamS2 && sId === SITE_2_ID) {
              return { items: [CAM_S2_OTHER], total: 2 };
            }
            return {
              items: sId === SITE_2_ID ? [CAM_S2, CAM_S2_OTHER] : [CAM_ACTIVE],
              total: sId === SITE_2_ID ? 2 : 1,
            };
          }),
        getCamera: vi
          .fn<SmartSiteManagementClient['getCamera']>()
          .mockImplementation(async (_tok, sId) => (sId === SITE_2_ID ? CAM_S2 : CAM_ACTIVE)),
        getCameraApplicationStatus: vi
          .fn<SmartSiteManagementClient['getCameraApplicationStatus']>()
          .mockImplementation(async (_tok, sId, cId) => ({
            siteId: sId,
            cameraId: cId,
            desiredRevision: 5,
            reportedRevision: 5,
            applicationState: 'LOADED',
            viewValidity: 'UNCONFIRMED',
            reasonCode: null,
            lastReceiptAt: nowIso,
            observedAt: nowIso,
          })),
        listZones: vi
          .fn<SmartSiteManagementClient['listZones']>()
          .mockImplementation(async (_tok, sId) => ({
            items:
              sId === SITE_2_ID
                ? [
                    {
                      id: ZONE_OPEN_ID,
                      siteId: SITE_2_ID,
                      code: 'Z-B1',
                      name: 'Open Yard',
                      type: 'STANDARD',
                      restrictionPolicy: 'NONE',
                      requiredPpe: ['HARD_HAT'],
                      configurationLocked: false,
                      createdAt: nowIso,
                    },
                    {
                      id: ZONE_RESTRICTED_ID,
                      siteId: SITE_2_ID,
                      code: 'Z-B2',
                      name: 'Transformer Restricted Bay',
                      type: 'HAZARDOUS',
                      restrictionPolicy: 'AUTHORIZATION_REQUIRED',
                      requiredPpe: ['HARD_HAT', 'SAFETY_VEST'],
                      configurationLocked: false,
                      createdAt: nowIso,
                    },
                  ]
                : [],
            total: sId === SITE_2_ID ? 2 : 0,
          })),
        listRegions: vi.fn<SmartSiteManagementClient['listRegions']>().mockResolvedValue({
          items: [],
          total: 0,
        }),
        readSavedPpePolicy: vi.fn().mockResolvedValue({
          cameraId: CAM_S2_ID,
          regionId: null,
          configurationVersion: 5,
          savedRevision: 5,
          policy: { mode: 'EXPLICIT', requiredPpe: ['HARD_HAT'] },
        }),
        accessSetup: vi.fn().mockResolvedValue({
          canReviewAssignments: true,
          canGrantContractorZones: true,
          canGrantWorkerZones: false,
          zones: [
            { id: ZONE_OPEN_ID, name: 'Open Yard' },
            { id: ZONE_RESTRICTED_ID, name: 'Transformer Restricted Bay' },
          ],
          participations: [
            {
              id: PART_1_ID,
              contractorId: CONTRACTOR_1_ID,
              name: 'Apex Steel',
              validFrom: '2025-01-01T00:00:00.000Z',
              validUntil: '2028-12-31T00:00:00.000Z',
            },
          ],
          contractorPermissions: [],
          assignments: [
            {
              id: 'assign-1',
              workerId: WORKER_1_ID,
              siteContractorId: PART_1_ID,
              status: 'APPROVED',
              validFrom: '2025-01-01T00:00:00.000Z',
              validUntil: '2028-12-31T00:00:00.000Z',
            },
          ],
          workerPermissions: [],
          workers: [
            {
              id: WORKER_1_ID,
              name: 'Tran Minh',
              contractorId: CONTRACTOR_1_ID,
              faceRegistered: true,
            },
          ],
        }),
      });

      const baseSession = makeSession();
      const multiSiteSession: SharedSession = {
        ...baseSession,
        user: {
          ...baseSession.user,
          roleAssignments: [
            { role: 'SITE_MANAGER', siteId: SITE_ID },
            { role: 'SITE_MANAGER', siteId: SITE_2_ID },
          ],
        },
      };

      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const router = createMemoryRouter(
        [
          {
            path: '/camera-setup',
            element: (
              <CameraDraftNavigation>
                <CameraSetupView apiUrl={API_URL} sharedSession={multiSiteSession} />
              </CameraDraftNavigation>
            ),
          },
          {
            path: '/zone-permissions',
            element: <div data-testid="zone-permissions-route-marker">Zone Permissions Route</div>,
          },
        ],
        { initialEntries: [`/camera-setup?siteId=${SITE_2_ID}&cameraId=${CAM_S2_ID}`] },
      );

      render(
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>,
      );

      // 1) Open Monitoring areas and select the restricted Zone -> URL syncs zoneId
      fireEvent.click(await screen.findByTestId('camera-workspace-tab-regions'));
      const inlineStage = await screen.findByTestId('camera-setup-inline-region-stage');
      const zonePicker = (await within(inlineStage).findByLabelText(
        'Select Zone',
      )) as HTMLSelectElement;
      fireEvent.change(zonePicker, { target: { value: ZONE_RESTRICTED_ID } });
      await waitFor(() => {
        const sp = new URLSearchParams(router.state.location.search);
        expect(sp.get('action')).toBe('regions');
        expect(sp.get('zoneId')).toBe(ZONE_RESTRICTED_ID);
      });

      // 2) Select Tran Minh -> click Set up contractor access -> SPA navigation carries cameraId
      const workerSelect = await within(inlineStage).findByLabelText(
        'Worker with active Face enrollment',
      );
      fireEvent.change(workerSelect, { target: { value: WORKER_1_ID } });
      const setupLink = await within(inlineStage).findByRole('link', {
        name: /Set up contractor access/i,
      });
      expect(setupLink.getAttribute('href')).toBe(
        `/zone-permissions?siteId=${SITE_2_ID}&zoneId=${ZONE_RESTRICTED_ID}&workerId=${WORKER_1_ID}&cameraId=${CAM_S2_ID}`,
      );
      fireEvent.click(setupLink);
      expect(await screen.findByTestId('zone-permissions-route-marker')).toBeTruthy();

      // 3) Return via Back to camera setup URL -> restores Site 2, CAM-B2, Monitoring areas, AND Transformer Restricted Bay
      await act(async () => {
        await router.navigate(
          `/camera-setup?siteId=${SITE_2_ID}&cameraId=${CAM_S2_ID}&action=regions&zoneId=${ZONE_RESTRICTED_ID}`,
        );
      });
      const returnedStage = await screen.findByTestId('camera-setup-inline-region-stage');
      await waitFor(() => {
        expect(
          (within(returnedStage).getByLabelText('Select Zone') as HTMLSelectElement).value,
        ).toBe(ZONE_RESTRICTED_ID);
        // The camera catalog and zone list resolve independently on remount.
        expect(
          (within(returnedStage).getByLabelText('Select Camera') as HTMLSelectElement).value,
        ).toBe(CAM_S2_ID);
      });

      // 4) Switch to Connect camera (parks regions and clears action=regions), then navigate/go back
      //    to action=regions within the same mounted CameraSetupView -> Monitoring areas MUST unpark cleanly.
      fireEvent.click(screen.getByTestId('camera-workspace-tab-source'));
      await waitFor(() => {
        expect(returnedStage.closest('[hidden]')).toBeTruthy();
        expect(screen.getByTestId('camera-workspace-tab-source').getAttribute('aria-pressed')).toBe(
          'true',
        );
      });
      await act(async () => {
        await router.navigate(
          `/camera-setup?siteId=${SITE_2_ID}&cameraId=${CAM_S2_ID}&action=regions&zoneId=${ZONE_RESTRICTED_ID}`,
        );
      });
      await waitFor(() => {
        expect(
          screen.getByTestId('camera-setup-inline-region-stage').closest('[hidden]'),
        ).toBeNull();
      });
      expect(screen.getByTestId('camera-workspace-tab-regions').getAttribute('aria-pressed')).toBe(
        'true',
      );

      // 5) Close Monitoring areas completely (unmounts stage), then navigate back to action=regions
      //    -> Monitoring areas MUST reopen cleanly (no stale autoOpenedActionRef).
      fireEvent.click(within(returnedStage).getByRole('button', { name: 'Close' }));
      await waitFor(() => {
        expect(screen.queryByTestId('camera-setup-inline-region-stage')).toBeNull();
      });
      await act(async () => {
        await router.navigate(
          `/camera-setup?siteId=${SITE_2_ID}&cameraId=${CAM_S2_ID}&action=regions&zoneId=${ZONE_RESTRICTED_ID}`,
        );
      });
      const reopenedStage = await screen.findByTestId('camera-setup-inline-region-stage');
      expect(reopenedStage.closest('[hidden]')).toBeNull();
      await waitFor(() => {
        expect(
          (within(reopenedStage).getByLabelText('Select Zone') as HTMLSelectElement).value,
        ).toBe(ZONE_RESTRICTED_ID);
      });

      // 6) Navigating externally to action=ppe closes clean regions; browser Back (-1) reopens regions with Zone preserved
      await act(async () => {
        await router.navigate(`/camera-setup?siteId=${SITE_2_ID}&cameraId=${CAM_S2_ID}&action=ppe`);
      });
      await waitFor(() => {
        expect(screen.queryByTestId('camera-setup-inline-region-stage')).toBeNull();
      });
      expect(screen.getByTestId('selected-camera-open-ppe').getAttribute('aria-pressed')).toBe(
        'true',
      );
      await act(async () => {
        await router.navigate(-1);
      });
      const backStage = await screen.findByTestId('camera-setup-inline-region-stage');
      expect(backStage.closest('[hidden]')).toBeNull();
      await waitFor(() => {
        expect((within(backStage).getByLabelText('Select Zone') as HTMLSelectElement).value).toBe(
          ZONE_RESTRICTED_ID,
        );
      });

      // 7) Transient camera catalog loading or unloaded page-2 camera (matchedRequestedCamera
      //    temporarily null while action=regions remains in URL) MUST NOT close the active editor.
      holdNextListCameras = true;
      resolveDeferredCameras = null;
      await act(async () => {
        void queryClient.invalidateQueries({
          predicate: (query) => query.queryKey.includes('cameras'),
        });
      });
      await waitFor(() => {
        expect(resolveDeferredCameras).not.toBeNull();
      });
      expect(screen.getByTestId('camera-setup-inline-region-stage')).toBe(backStage);
      expect(backStage.closest('[hidden]')).toBeNull();

      // Simulate page-1 response omitting CAM_S2 (matchedRequestedCamera -> null, deepLinkActionScope -> null)
      simulatePageOneWithoutCamS2 = true;
      await act(async () => {
        resolveDeferredCameras?.({ items: [CAM_S2_OTHER], total: 2 });
      });
      await waitFor(() => {
        expect(screen.getByTestId('camera-setup-inline-region-stage')).toBe(backStage);
        expect(backStage.closest('[hidden]')).toBeNull();
      });

      // Recover full catalog -> active region editor remains open and Zone intact
      simulatePageOneWithoutCamS2 = false;
      await act(async () => {
        await queryClient.invalidateQueries({
          predicate: (query) => query.queryKey.includes('cameras'),
        });
      });
      await waitFor(() => {
        expect(screen.getByTestId('camera-setup-inline-region-stage')).toBe(backStage);
        expect((within(backStage).getByLabelText('Select Zone') as HTMLSelectElement).value).toBe(
          ZONE_RESTRICTED_ID,
        );
      });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it.each(['zones', 'cameras'])(
    'preserves unmodified Zone view-revalidation confirmation and unresolved save-error state across PPE tab switches and transient 503 loading errors, while still failing closed on %s 403',
    async (denied) => {
      const ZONE_2_ID = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc2';
      const REGION_REVAL_ID = '77777777-7777-4777-8777-777777777709';
      const nowIso = new Date().toISOString();
      const expIso = new Date(Date.now() + 240_000).toISOString();
      const sha = 'a'.repeat(64);
      const tinyJpegBytes = new Uint8Array([
        0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x01, 0x68, 0x02, 0x80, 0x01, 0x01, 0x11, 0x00,
        0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x00, 0xff, 0xd9,
      ]);
      const tinyJpeg = `data:image/jpeg;base64,${btoa(String.fromCharCode(...tinyJpegBytes))}`;
      const origImage = globalThis.Image;
      globalThis.Image = class MockImg {
        naturalWidth = 640;
        naturalHeight = 360;
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        decode = () => Promise.resolve();
        set src(_v: string) {
          queueMicrotask(() => this.onload?.());
        }
      } as unknown as typeof Image;

      let currentConfigVersion = 5;
      let zonesLoadMode: 'ok' | '503' | '403' = 'ok';
      let camerasLoadMode: 'ok' | '503' | '403' = 'ok';

      const makeRefResponse = (version: number, refId: string) => ({
        viewValidity: 'UNCONFIRMED' as const,
        image: {
          schemaVersion: 1 as const,
          purpose: 'REGION_CONFIGURATION' as const,
          sourceKind: 'LIVE' as const,
          siteId: SITE_ID,
          cameraId: CAM_ID,
          configurationVersion: version,
          referenceExpiresAt: expIso,
          frame: {
            cameraExternalId: CAM_ACTIVE.externalId,
            sessionId: 'ffffffff-ffff-4fff-8fff-fffffffffff9',
            sequenceNumber: String(version),
            capturedAt: nowIso,
            width: 640,
            height: 360,
            imageDataUrl: tinyJpeg,
            imageSha256: sha,
          },
        },
        reference: {
          schemaVersion: '1.0.0' as const,
          purpose: 'REGION_CONFIGURATION' as const,
          sourceKind: 'LIVE' as const,
          referenceId: refId,
          siteId: SITE_ID,
          cameraId: CAM_ID,
          sessionId: 'ffffffff-ffff-4fff-8fff-fffffffffff9',
          imageSha256: sha,
          width: 640,
          height: 360,
          capturedAt: nowIso,
          issuedAt: nowIso,
          expiresAt: expIso,
          configurationVersion: version,
          viewRevision: 2,
        },
      });

      const revalRegion: RegionResponse = {
        id: REGION_REVAL_ID,
        cameraId: CAM_ID,
        zoneId: ZONE_2_ID,
        polygon: {
          coordinates: [
            [0.15, 0.2],
            [0.75, 0.2],
            [0.75, 0.8],
            [0.15, 0.8],
          ],
        },
        coordinateSpace: 'NORMALIZED_0_1',
        version: 2,
        isActive: true,
        geometryConfirmation: {
          status: 'MANUALLY_CONFIRMED',
          referenceId: '66666666-6666-4666-8666-666666666600',
          viewRevision: 1,
          confirmedByUserId: '99999999-9999-4999-8999-999999999999',
          confirmedAt: '2026-11-01T00:00:00.000Z',
        },
        createdAt: '2026-11-01T00:00:00.000Z',
      };

      const zonesItems: ZoneResponse[] = [
        {
          id: ZONE_ID,
          siteId: SITE_ID,
          code: 'Z-01',
          name: 'Excavation Area',
          type: 'STANDARD',
          restrictionPolicy: 'NONE',
          requiredPpe: ['HARD_HAT'],
          configurationLocked: false,
          createdAt: '2026-11-01T00:00:00.000Z',
        },
        {
          id: ZONE_2_ID,
          siteId: SITE_ID,
          code: 'Z-02',
          name: 'Crane Bay',
          type: 'STANDARD',
          restrictionPolicy: 'NONE',
          requiredPpe: ['HARD_HAT', 'SAFETY_VEST'],
          configurationLocked: false,
          createdAt: '2026-11-01T00:00:00.000Z',
        },
      ];

      const getCameraConfigurationReference = vi
        .fn()
        .mockImplementation(async () =>
          makeRefResponse(
            currentConfigVersion,
            currentConfigVersion === 5
              ? '66666666-6666-4666-8666-666666666651'
              : '66666666-6666-4666-8666-666666666652',
          ),
        );
      const updateCameraPpePolicy = vi
        .fn<SmartSiteManagementClient['updateCameraPpePolicy']>()
        .mockImplementation(async (_tok, _siteId, cameraId, command) => {
          currentConfigVersion = 6;
          zonesLoadMode = '503';
          return {
            cameraId,
            commandId: command.commandId,
            configurationVersion: 6,
            viewRevision: 2,
            bundleSha256: 'b'.repeat(64),
            replayed: false,
          };
        });
      const updateReferencePolygon = vi
        .fn<SmartSiteManagementClient['updateReferencePolygon']>()
        .mockRejectedValueOnce(new ApiError('timeout', 'Revalidation save timed out'));

      try {
        mockUseManagementClient.mockReturnValue({
          listSites: vi.fn<SmartSiteManagementClient['listSites']>().mockResolvedValue({
            items: [
              {
                id: SITE_ID,
                code: 'SITE-01',
                name: 'Alpha Site',
                createdAt: '2026-11-01T00:00:00.000Z',
              },
            ],
            total: 1,
          } satisfies Page<SiteResponse>),
          listCameras: vi
            .fn<SmartSiteManagementClient['listCameras']>()
            .mockImplementation(async () => {
              if (camerasLoadMode === '403') throw new ApiError('http', 'Forbidden', 403);
              if (camerasLoadMode === '503') {
                throw new ApiError('http', 'Cameras temporarily unavailable', 503);
              }
              return {
                items: [{ ...CAM_ACTIVE, configurationVersion: currentConfigVersion }],
                total: 1,
              } satisfies Page<CameraResponse>;
            }),
          getCamera: vi
            .fn<SmartSiteManagementClient['getCamera']>()
            .mockImplementation(async () => ({
              ...CAM_ACTIVE,
              configurationVersion: currentConfigVersion,
            })),
          getCameraApplicationStatus: vi
            .fn<SmartSiteManagementClient['getCameraApplicationStatus']>()
            .mockImplementation(async (_tok, siteId, cameraId) => ({
              siteId,
              cameraId,
              desiredRevision: currentConfigVersion,
              reportedRevision: 4,
              applicationState: 'PENDING',
              viewValidity: 'NEEDS_REVALIDATION',
              reasonCode: null,
              lastReceiptAt: nowIso,
              observedAt: nowIso,
            })),
          listZones: vi
            .fn<SmartSiteManagementClient['listZones']>()
            .mockImplementation(async () => {
              if (zonesLoadMode === '503') {
                throw new ApiError('http', 'Zones temporarily unavailable', 503);
              }
              if (zonesLoadMode === '403') {
                throw new ApiError('http', 'Forbidden', 403);
              }
              return { items: zonesItems, total: zonesItems.length } satisfies Page<ZoneResponse>;
            }),
          listRegions: vi.fn<SmartSiteManagementClient['listRegions']>().mockResolvedValue({
            items: [revalRegion],
            total: 1,
          } satisfies Page<RegionResponse>),
          getCameraConfigurationReference,
          readSavedPpePolicy: vi
            .fn()
            .mockImplementation(async (_tok, _siteId, cameraId, regionId) => ({
              cameraId,
              regionId: regionId ?? null,
              configurationVersion: currentConfigVersion,
              savedRevision: currentConfigVersion,
              policy:
                regionId === REGION_REVAL_ID
                  ? { mode: 'INHERIT' }
                  : { mode: 'EXPLICIT', requiredPpe: ['HARD_HAT'] },
            })),
          updateCameraPpePolicy,
          updateReferencePolygon,
        });

        const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        const router = createMemoryRouter(
          [
            {
              path: '/camera-setup',
              element: (
                <CameraDraftNavigation>
                  <CameraSetupView apiUrl={API_URL} sharedSession={makeSession()} />
                </CameraDraftNavigation>
              ),
            },
          ],
          { initialEntries: [`/camera-setup?siteId=${SITE_ID}`] },
        );
        render(
          <QueryClientProvider client={queryClient}>
            <RouterProvider router={router} />
          </QueryClientProvider>,
        );

        // 1) Open Monitoring areas, select Zone 2, load v5 reference (viewRevision 2) and start Revalidate Geometry
        fireEvent.click(await screen.findByTestId('camera-workspace-tab-regions'));
        const inlineStage = await screen.findByTestId('camera-setup-inline-region-stage');
        const zoneSelect = (await within(inlineStage).findByLabelText(
          'Select Zone',
        )) as HTMLSelectElement;
        fireEvent.change(zoneSelect, { target: { value: ZONE_2_ID } });
        expect(zoneSelect.value).toBe(ZONE_2_ID);

        const loadAndEditBtn = await within(inlineStage).findByRole('button', {
          name: 'Load image & edit',
        });
        await waitFor(() => expect((loadAndEditBtn as HTMLButtonElement).disabled).toBe(false));
        fireEvent.click(loadAndEditBtn);
        await within(inlineStage).findByTestId('polygon-revalidation-banner');
        expect(within(inlineStage).getByText(/Points:\s*4\s*\/\s*32/i)).toBeTruthy();

        // Confirm the existing view WITHOUT moving any vertices
        const consentBox = within(
          within(inlineStage).getByTestId('region-reference-view-consent'),
        ).getByRole('checkbox');
        fireEvent.click(consentBox);
        expect((consentBox as HTMLInputElement).checked).toBe(true);

        // 2) Switch to PPE policy tab, save PPE (v5 -> v6), and hit a transient 503 on listZones refetch
        fireEvent.click(screen.getByTestId('selected-camera-open-ppe'));
        const ppePanel = await screen.findByTestId('camera-ppe-policy-panel');
        fireEvent.click(await within(ppePanel).findByRole('checkbox', { name: 'Safety vest' }));
        fireEvent.click(within(ppePanel).getByRole('button', { name: 'Save PPE policy' }));
        await within(ppePanel).findByText(/Saved config: v6/i);

        // 3) Return to Monitoring areas: Zone 2 selection and the unmodified revalidation drawer MUST survive the 503 zone load error
        fireEvent.click(screen.getByTestId('camera-workspace-tab-regions'));
        expect(screen.getByTestId('camera-setup-inline-region-stage')).toBe(inlineStage);
        expect(inlineStage.closest('[hidden]')).toBeNull();
        expect((within(inlineStage).getByLabelText('Select Zone') as HTMLSelectElement).value).toBe(
          ZONE_2_ID,
        );
        expect(within(inlineStage).getByTestId('polygon-revalidation-banner')).toBeTruthy();
        expect(within(inlineStage).getByText(/Points:\s*4\s*\/\s*32/i)).toBeTruthy();

        // Recover listZones -> reload v6 reference, accept, reconfirm, and hit SAVE_TIMEOUT without moving vertices
        zonesLoadMode = 'ok';
        fireEvent.click(within(inlineStage).getByRole('button', { name: 'Retry loading zones' }));
        const reloadRefBtn = await within(inlineStage).findByTestId(
          'polygon-stale-reload-reference',
        );
        fireEvent.click(reloadRefBtn);
        fireEvent.click(
          await within(inlineStage).findByRole('button', { name: 'Use new reference' }),
        );
        const v6ConsentBox = within(
          within(inlineStage).getByTestId('region-reference-view-consent'),
        ).getByRole('checkbox');
        fireEvent.click(v6ConsentBox);
        const saveRegionBtn = within(inlineStage).getByRole<HTMLButtonElement>('button', {
          name: 'Save Region',
        });
        await waitFor(() => expect(saveRegionBtn.disabled).toBe(false));
        fireEvent.click(saveRegionBtn);

        const timeoutAlert = await within(inlineStage).findByTestId('polygon-server-error');
        expect(timeoutAlert.getAttribute('data-error-kind')).toBe('SAVE_TIMEOUT');

        // 4) Switch to PPE policy tab while listCameras fails transiently with 503, retry cameras, and return to Monitoring areas:
        //    Zone 2, revalidation drawer, and unresolved SAVE_TIMEOUT error + check button MUST all survive
        fireEvent.click(screen.getByTestId('selected-camera-open-ppe'));
        camerasLoadMode = '503';
        await act(async () => {
          await queryClient.invalidateQueries({
            predicate: (query) => query.queryKey.includes('cameras'),
          });
        });
        await screen.findByText(/Could not load configuration/i);

        camerasLoadMode = 'ok';
        fireEvent.click(
          within(screen.getByTestId('camera-setup-source-rail')).getByRole('button', {
            name: 'Retry',
          }),
        );
        await waitFor(() => expect(screen.queryByText(/Could not load configuration/i)).toBeNull());

        fireEvent.click(screen.getByTestId('camera-workspace-tab-regions'));
        expect(screen.getByTestId('camera-setup-inline-region-stage')).toBe(inlineStage);
        expect(inlineStage.closest('[hidden]')).toBeNull();
        expect((within(inlineStage).getByLabelText('Select Zone') as HTMLSelectElement).value).toBe(
          ZONE_2_ID,
        );
        expect(within(inlineStage).getByTestId('polygon-server-error')).toBe(timeoutAlert);
        expect(within(inlineStage).getByTestId('polygon-timeout-check-saved')).toBeTruthy();

        // 5) Hard 403 on either catalogue MUST still fail closed and unmount the drawer
        if (denied === 'zones') zonesLoadMode = '403';
        else camerasLoadMode = '403';
        await act(async () => {
          await queryClient.invalidateQueries({
            predicate: (query) => query.queryKey.includes(denied),
          });
        });
        await waitFor(() => expect(screen.queryByTestId('polygon-revalidation-banner')).toBeNull());
        expect(screen.queryByTestId('polygon-timeout-check-saved')).toBeNull();
      } finally {
        globalThis.Image = origImage;
      }
    },
  );
});
