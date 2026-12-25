// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  browserCameraUplinkClient,
  cameraSourceClient,
  SourceSetupError,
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
import { CameraSetupView } from './CameraSetupView';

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
const SITE_B_ID = '22222222-2222-4222-8222-222222222222';
const CAM_ACTIVE_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const CAM_INACTIVE_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ZONE_1_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

const CAM_ACTIVE: CameraResponse = {
  type: 'ZONE' as const,
  gateId: null,
  id: CAM_ACTIVE_ID,
  siteId: SITE_ID,
  code: 'CAM-01',
  name: 'North Gate Camera',
  externalId: 'prov-north-01',
  status: 'ACTIVE',
  configurationVersion: 2,
  createdAt: '2026-03-01T00:00:00.000Z',
};

const CAM_INACTIVE: CameraResponse = {
  type: 'ZONE' as const,
  gateId: null,
  id: CAM_INACTIVE_ID,
  siteId: SITE_ID,
  code: 'CAM-02',
  name: 'South Storage Camera',
  externalId: 'prov-south-02',
  status: 'INACTIVE',
  configurationVersion: 1,
  createdAt: '2026-03-02T00:00:00.000Z',
};

function makeSession(onSignOut = vi.fn()): SharedSession {
  return {
    accessToken: 'token-mgr-1',
    sessionScope: 'scope-mgr-1',
    onSignOut,
    user: {
      id: 'mgr-1',
      displayName: 'Site Manager',
      mustChangePassword: false,
      roleAssignments: [
        { role: 'SITE_MANAGER', siteId: SITE_ID },
        { role: 'SITE_MANAGER', siteId: SITE_B_ID },
      ],
    },
  };
}

describe('CameraSetupView master-detail layout, inline primary preview/polygon stage, and technical ID disclosure', () => {
  beforeEach(async () => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    window.localStorage.setItem(LANGUAGE_STORAGE_KEY, 'en');
    await i18n.changeLanguage('en');

    const nowIso = new Date().toISOString();
    mockUseManagementClient.mockReturnValue({
      listSites: vi.fn<SmartSiteManagementClient['listSites']>().mockResolvedValue({
        items: [
          {
            id: SITE_ID,
            code: 'SITE-A',
            name: 'Alpha Site',
            createdAt: '2026-03-01T00:00:00.000Z',
          },
          {
            id: SITE_B_ID,
            code: 'SITE-B',
            name: 'Beta Site',
            createdAt: '2026-03-02T00:00:00.000Z',
          },
        ],
        total: 2,
      } satisfies Page<SiteResponse>),
      listCameras: vi
        .fn<SmartSiteManagementClient['listCameras']>()
        .mockImplementation(async (_tok, targetSiteId) =>
          targetSiteId === SITE_ID
            ? ({ items: [CAM_ACTIVE, CAM_INACTIVE], total: 2 } satisfies Page<CameraResponse>)
            : ({ items: [], total: 0 } satisfies Page<CameraResponse>),
        ),
      getCamera: vi.fn<SmartSiteManagementClient['getCamera']>().mockResolvedValue(CAM_ACTIVE),
      getCameraApplicationStatus: vi
        .fn<SmartSiteManagementClient['getCameraApplicationStatus']>()
        .mockImplementation(
          async (_tok, siteId, cameraId) =>
            ({
              siteId,
              cameraId,
              desiredRevision: cameraId === CAM_ACTIVE_ID ? 2 : 1,
              reportedRevision: cameraId === CAM_ACTIVE_ID ? 2 : null,
              applicationState: cameraId === CAM_ACTIVE_ID ? 'LOADED' : 'PENDING',
              viewValidity: cameraId === CAM_ACTIVE_ID ? 'UNCONFIRMED' : 'UNAVAILABLE',
              reasonCode: null,
              lastReceiptAt: cameraId === CAM_ACTIVE_ID ? nowIso : null,
              observedAt: nowIso,
            }) satisfies CameraApplicationStatus,
        ),
      listZones: vi.fn<SmartSiteManagementClient['listZones']>().mockResolvedValue({
        items: [
          {
            id: ZONE_1_ID,
            siteId: SITE_ID,
            code: 'Z-01',
            name: 'Excavation Area',
            type: 'STANDARD',
            restrictionPolicy: 'NONE',
            requiredPpe: ['HARD_HAT'],
            configurationLocked: false,
            createdAt: '2026-03-01T00:00:00.000Z',
          },
        ],
        total: 1,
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
        .mockImplementation(async (_tok, _site, cameraId, regionId = null) => ({
          cameraId,
          regionId,
          configurationVersion: 2,
          savedRevision: 2,
          policy: { mode: 'EXPLICIT', requiredPpe: ['HARD_HAT', 'SAFETY_VEST'] },
        })),
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('renders master-detail source rail + detail pane, tucks technical Source IDs inside closed details, opens region/reference stage inline (not modal), and shows honest enable CTA for disabled cameras', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[`/camera-setup?siteId=${SITE_ID}`]}>
          <CameraSetupView apiUrl={API_URL} sharedSession={makeSession()} />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const sourceRail = await screen.findByTestId('camera-setup-source-rail');
    const detailPane = screen.getByTestId('camera-setup-detail-pane');
    expect(sourceRail).toBeTruthy();
    expect(detailPane).toBeTruthy();

    // Technical Source ID lives once inside the selected camera's closed Diagnostics <details>
    // (never duplicated as separate disclosures on every camera rail row).
    const selectedSourceId = screen.getByTestId('selected-camera-source-id');
    const selectedDetails = selectedSourceId.closest('details');
    expect(selectedDetails).not.toBeNull();
    expect(selectedDetails?.open).toBe(false);
    expect(screen.queryByTestId('camera-row-source-id')).toBeNull();

    // Clicking Edit observation regions opens the reference/polygon workspace INLINE inside the primary stage (not a modal dialog)
    fireEvent.click(
      within(detailPane).getByRole('button', { name: 'Edit observation regions (CAM-01)' }),
    );
    const inlineStage = await screen.findByTestId('camera-setup-inline-region-stage');
    expect(inlineStage).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(
      await within(inlineStage).findByRole('button', { name: /Get configuration image/i }),
    ).toBeTruthy();

    // Selecting the disabled camera shows an honest disabled-source stage with clear Open Manage CTA
    fireEvent.click(within(sourceRail).getByRole('button', { name: 'Select CAM-02' }));
    const disabledStage = await screen.findByTestId('camera-setup-disabled-stage');
    expect(disabledStage).toBeTruthy();
    expect(screen.queryByTestId('camera-setup-inline-region-stage')).toBeNull();
    expect(
      within(detailPane).getByRole('button', { name: 'Open Manage to enable (CAM-02)' }),
    ).toBeTruthy();
  });

  it('guards unsaved polygon drafts inside the inline region stage before closing or switching cameras', async () => {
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
      const currentMock = mockUseManagementClient();
      mockUseManagementClient.mockReturnValue({
        ...currentMock,
        getCameraConfigurationReference: vi.fn().mockResolvedValue({
          viewValidity: 'UNCONFIRMED',
          image: {
            schemaVersion: 1,
            purpose: 'REGION_CONFIGURATION',
            sourceKind: 'LIVE',
            siteId: SITE_ID,
            cameraId: CAM_ACTIVE_ID,
            configurationVersion: 2,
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
            cameraId: CAM_ACTIVE_ID,
            sessionId: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
            imageSha256: sha,
            width: 640,
            height: 360,
            capturedAt: nowIso,
            issuedAt: nowIso,
            expiresAt: expIso,
            configurationVersion: 2,
            viewRevision: 1,
          },
        }),
      });

      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      render(
        <QueryClientProvider client={queryClient}>
          <MemoryRouter initialEntries={[`/camera-setup?siteId=${SITE_ID}`]}>
            <CameraSetupView apiUrl={API_URL} sharedSession={makeSession()} />
          </MemoryRouter>
        </QueryClientProvider>,
      );

      const sourceRail = await screen.findByTestId('camera-setup-source-rail');
      const detailPane = screen.getByTestId('camera-setup-detail-pane');

      fireEvent.click(
        within(detailPane).getByRole('button', { name: 'Edit observation regions (CAM-01)' }),
      );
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

      // Attempting to switch camera with unsaved polygon point prompts discard confirmation instead of losing work
      fireEvent.click(within(sourceRail).getByRole('button', { name: 'Select CAM-02' }));
      expect(screen.getByTestId('camera-setup-inline-region-stage')).toBeTruthy();
      const keepBtn = await within(inlineStage).findByRole('button', { name: 'Keep editing' });
      fireEvent.click(keepBtn);
      expect(within(inlineStage).queryByRole('button', { name: 'Discard changes' })).toBeNull();

      // Confirming Discard changes switches to CAM-02 cleanly
      fireEvent.click(within(sourceRail).getByRole('button', { name: 'Select CAM-02' }));
      fireEvent.click(await within(inlineStage).findByRole('button', { name: 'Discard changes' }));
      expect(await screen.findByTestId('camera-setup-disabled-stage')).toBeTruthy();
      expect(screen.queryByTestId('camera-setup-inline-region-stage')).toBeNull();
    } finally {
      globalThis.Image = origImage;
    }
  });

  it('guards Register, Manage, Zone dialog triggers, top Site selector, and in-flight saving when inline draft has an unsaved point without weakening 401 revocation', async () => {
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

    let rejectSave: ((err: unknown) => void) | undefined;

    try {
      const pendingSaveFn = vi.fn().mockImplementation(
        () =>
          new Promise((_resolve, reject) => {
            rejectSave = reject;
          }),
      );
      const currentMock = mockUseManagementClient();
      mockUseManagementClient.mockReturnValue({
        ...currentMock,
        createReferenceRegion: pendingSaveFn,
        createPolicyReferenceRegion: pendingSaveFn,
        getCameraConfigurationReference: vi.fn().mockResolvedValue({
          viewValidity: 'UNCONFIRMED',
          image: {
            schemaVersion: 1,
            purpose: 'REGION_CONFIGURATION',
            sourceKind: 'LIVE',
            siteId: SITE_ID,
            cameraId: CAM_ACTIVE_ID,
            configurationVersion: 2,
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
            cameraId: CAM_ACTIVE_ID,
            sessionId: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
            imageSha256: sha,
            width: 640,
            height: 360,
            capturedAt: nowIso,
            issuedAt: nowIso,
            expiresAt: expIso,
            configurationVersion: 2,
            viewRevision: 1,
          },
        }),
      });

      const onSignOut = vi.fn();
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      render(
        <QueryClientProvider client={queryClient}>
          <MemoryRouter initialEntries={[`/camera-setup?siteId=${SITE_ID}`]}>
            <CameraSetupView apiUrl={API_URL} sharedSession={makeSession(onSignOut)} />
          </MemoryRouter>
        </QueryClientProvider>,
      );

      const detailPane = await screen.findByTestId('camera-setup-detail-pane');
      fireEvent.click(
        within(detailPane).getByRole('button', { name: 'Edit observation regions (CAM-01)' }),
      );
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

      // Draw 1 unsaved point
      fireEvent.change(await within(inlineStage).findByLabelText('Point X (0–1)'), {
        target: { value: '0.25' },
      });
      fireEvent.change(within(inlineStage).getByLabelText('Point Y (0–1)'), {
        target: { value: '0.35' },
      });
      fireEvent.click(within(inlineStage).getByRole('button', { name: 'Add Point' }));
      expect(within(inlineStage).getByText(/Points:\s*1\s*\/\s*32/i)).toBeTruthy();

      // 1) Attempt Register camera -> blocked by inline discard confirmation; Keep editing preserves point
      fireEvent.click(screen.getByRole('button', { name: 'Register camera' }));
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(within(inlineStage).getByText(/Points:\s*1\s*\/\s*32/i)).toBeTruthy();
      fireEvent.click(await within(inlineStage).findByRole('button', { name: 'Keep editing' }));
      expect(within(inlineStage).queryByRole('button', { name: 'Discard changes' })).toBeNull();
      expect(within(inlineStage).getByText(/Points:\s*1\s*\/\s*32/i)).toBeTruthy();

      // 2) Attempt Manage camera -> blocked by inline discard confirmation; Keep editing preserves point
      fireEvent.click(
        within(detailPane).getByRole('button', { name: 'Edit camera settings (CAM-01)' }),
      );
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(within(inlineStage).getByText(/Points:\s*1\s*\/\s*32/i)).toBeTruthy();
      fireEvent.click(await within(inlineStage).findByRole('button', { name: 'Keep editing' }));
      expect(within(inlineStage).getByText(/Points:\s*1\s*\/\s*32/i)).toBeTruthy();

      // 3) Attempt Configure PPE by Zone -> blocked by inline discard confirmation; Keep editing preserves point
      fireEvent.click(screen.getByRole('button', { name: 'Configure PPE by Zone' }));
      expect(screen.queryByRole('dialog')).toBeNull();
      fireEvent.click(await within(inlineStage).findByRole('button', { name: 'Keep editing' }));
      expect(within(inlineStage).getByText(/Points:\s*1\s*\/\s*32/i)).toBeTruthy();

      // 4) Attempt top Site selector change -> retained on SITE_ID until explicit discard
      const siteSelect = screen.getByLabelText('Site', {
        selector: 'select#camera-setup-site',
      }) as HTMLSelectElement;
      fireEvent.change(siteSelect, { target: { value: SITE_B_ID } });
      expect(siteSelect.value).toBe(SITE_ID);
      expect(screen.getByTestId('camera-setup-inline-region-stage')).toBeTruthy();
      expect(within(inlineStage).getByText(/Points:\s*1\s*\/\s*32/i)).toBeTruthy();

      // Keep editing preserves Site A and the unsaved point
      fireEvent.click(await within(inlineStage).findByRole('button', { name: 'Keep editing' }));
      expect(siteSelect.value).toBe(SITE_ID);
      expect(within(inlineStage).getByText(/Points:\s*1\s*\/\s*32/i)).toBeTruthy();

      // 5) Complete 3 points and start Save Region -> while saving, Site/Register exits are blocked; 401 still revokes immediately
      for (const [x, y] of [
        ['0.65', '0.35'],
        ['0.45', '0.75'],
      ] as const) {
        fireEvent.change(within(inlineStage).getByLabelText('Point X (0–1)'), {
          target: { value: x },
        });
        fireEvent.change(within(inlineStage).getByLabelText('Point Y (0–1)'), {
          target: { value: y },
        });
        fireEvent.click(within(inlineStage).getByRole('button', { name: 'Add Point' }));
      }
      fireEvent.change(within(inlineStage).getByLabelText('Policy mode'), {
        target: { value: 'INHERIT' },
      });
      fireEvent.click(
        within(within(inlineStage).getByTestId('region-reference-view-consent')).getByRole(
          'checkbox',
        ),
      );
      const saveBtn = within(inlineStage).getByRole('button', {
        name: 'Save Region',
      }) as HTMLButtonElement;
      await waitFor(() => expect(saveBtn.disabled).toBe(false));
      fireEvent.click(saveBtn);

      await waitFor(() => {
        expect(rejectSave).toBeTypeOf('function');
      });

      // While saving is in flight, clicking Register camera or changing Site does not open a modal or switch site
      fireEvent.click(screen.getByRole('button', { name: 'Register camera' }));
      expect(screen.queryByRole('dialog')).toBeNull();
      fireEvent.change(siteSelect, { target: { value: SITE_B_ID } });
      expect(siteSelect.value).toBe(SITE_ID);

      // 401 unauthorized response still revokes session immediately despite dirty draft
      rejectSave?.(new ApiError('http', 'Unauthorized', 401));
      await waitFor(() => {
        expect(onSignOut).toHaveBeenCalledTimes(1);
      });
    } finally {
      globalThis.Image = origImage;
    }
  });

  it('switches site or opens Manage dialog only after explicit Discard changes on a dirty inline draft', async () => {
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
      const currentMock = mockUseManagementClient();
      mockUseManagementClient.mockReturnValue({
        ...currentMock,
        getCameraConfigurationReference: vi.fn().mockResolvedValue({
          viewValidity: 'UNCONFIRMED',
          image: {
            schemaVersion: 1,
            purpose: 'REGION_CONFIGURATION',
            sourceKind: 'LIVE',
            siteId: SITE_ID,
            cameraId: CAM_ACTIVE_ID,
            configurationVersion: 2,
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
            cameraId: CAM_ACTIVE_ID,
            sessionId: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
            imageSha256: sha,
            width: 640,
            height: 360,
            capturedAt: nowIso,
            issuedAt: nowIso,
            expiresAt: expIso,
            configurationVersion: 2,
            viewRevision: 1,
          },
        }),
      });

      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      render(
        <QueryClientProvider client={queryClient}>
          <MemoryRouter initialEntries={[`/camera-setup?siteId=${SITE_ID}`]}>
            <CameraSetupView apiUrl={API_URL} sharedSession={makeSession()} />
          </MemoryRouter>
        </QueryClientProvider>,
      );

      const detailPane = await screen.findByTestId('camera-setup-detail-pane');
      fireEvent.click(
        within(detailPane).getByRole('button', { name: 'Edit observation regions (CAM-01)' }),
      );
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

      // Attempt Manage -> confirm Discard changes -> Manage dialog opens
      fireEvent.click(
        within(detailPane).getByRole('button', { name: 'Edit camera settings (CAM-01)' }),
      );
      expect(screen.queryByRole('dialog')).toBeNull();
      fireEvent.click(await within(inlineStage).findByRole('button', { name: 'Discard changes' }));
      const manageDialog = await screen.findByRole('dialog');
      expect(manageDialog).toBeTruthy();
      expect(screen.queryByTestId('camera-setup-inline-region-stage')).toBeNull();
      fireEvent.click(within(manageDialog).getByRole('button', { name: /Close/i }));

      // Reopen inline regions, draw 1 point, attempt Site change -> confirm Discard changes -> switches to SITE_B_ID
      fireEvent.click(
        within(screen.getByTestId('camera-setup-detail-pane')).getByRole('button', {
          name: 'Edit observation regions (CAM-01)',
        }),
      );
      const inlineStage2 = await screen.findByTestId('camera-setup-inline-region-stage');
      const getRefBtn2 = await within(inlineStage2).findByRole('button', {
        name: 'Get configuration image',
      });
      await waitFor(() => expect((getRefBtn2 as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(getRefBtn2);
      const startDrawBtn2 = await within(inlineStage2).findByRole('button', {
        name: 'Start Drawing Region',
      });
      await waitFor(() => expect((startDrawBtn2 as HTMLButtonElement).disabled).toBe(false));
      fireEvent.click(startDrawBtn2);
      fireEvent.change(await within(inlineStage2).findByLabelText('Point X (0–1)'), {
        target: { value: '0.3' },
      });
      fireEvent.change(within(inlineStage2).getByLabelText('Point Y (0–1)'), {
        target: { value: '0.4' },
      });
      fireEvent.click(within(inlineStage2).getByRole('button', { name: 'Add Point' }));

      const siteSelect = screen.getByLabelText('Site', {
        selector: 'select#camera-setup-site',
      }) as HTMLSelectElement;
      fireEvent.change(siteSelect, { target: { value: SITE_B_ID } });
      expect(siteSelect.value).toBe(SITE_ID);
      fireEvent.click(await within(inlineStage2).findByRole('button', { name: 'Discard changes' }));
      await waitFor(() => {
        expect(siteSelect.value).toBe(SITE_B_ID);
      });
      expect(screen.queryByTestId('camera-setup-inline-region-stage')).toBeNull();
    } finally {
      globalThis.Image = origImage;
    }
  });

  it('keeps monitoring immediately discoverable on mobile and desktop without duplicating header monitoring links when the active camera strip is visible, and removes forced stage ordering from the setup guide', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[`/camera-setup?siteId=${SITE_ID}`]}>
          <CameraSetupView apiUrl={API_URL} sharedSession={makeSession()} />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const detailPane = await screen.findByTestId('camera-setup-detail-pane');
    const header = document.querySelector('[data-tour-anchor="camera-setup-scope"]') as HTMLElement;
    expect(header).toBeTruthy();

    // Active ZONE camera: single monitoring landmark lives in LiveMonitoringStrip (not duplicated in header)
    const activeMonitorNavs = screen.getAllByRole('navigation', { name: 'Open monitoring' });
    expect(activeMonitorNavs).toHaveLength(1);
    expect(detailPane.contains(activeMonitorNavs[0]!)).toBe(true);
    expect(within(header).queryByRole('navigation', { name: 'Open monitoring' })).toBeNull();
    expect(activeMonitorNavs[0]!.className.split(/\s+/)).not.toContain('hidden');

    // Setup guide is accessible on mobile too (no hidden class) and uses unordered independent items
    const setupGuideSummary = screen.getByText('Setup guide').closest('summary');
    const setupGuideDetails = setupGuideSummary?.closest('details');
    expect(setupGuideDetails).not.toBeNull();
    expect(setupGuideDetails!.className.split(/\s+/)).not.toContain('hidden');
    const stagesDisclosure = within(setupGuideDetails!).getByTestId(
      'camera-setup-stages-disclosure',
    );
    expect(within(stagesDisclosure).getByRole('list').tagName).toBe('UL');
    expect(stagesDisclosure.textContent).not.toMatch(/Four-stage/i);

    // Switching to disabled camera removes camera monitoring strip and surfaces header monitoring immediately on mobile & desktop
    const sourceRail = screen.getByTestId('camera-setup-source-rail');
    fireEvent.click(within(sourceRail).getByRole('button', { name: 'Select CAM-02' }));
    await screen.findByTestId('camera-setup-disabled-stage');
    expect(screen.queryByTestId('camera-setup-live-monitoring')).toBeNull();

    const disabledMonitorNavs = screen.getAllByRole('navigation', { name: 'Open monitoring' });
    expect(disabledMonitorNavs).toHaveLength(1);
    expect(header.contains(disabledMonitorNavs[0]!)).toBe(true);
    expect(disabledMonitorNavs[0]!.className.split(/\s+/)).not.toContain('hidden');
    expect(
      within(disabledMonitorNavs[0]!)
        .getByRole('link', { name: 'PPE monitoring' })
        .getAttribute('href'),
    ).toBe(`/ppe?siteId=${SITE_ID}`);

    // Switching to empty Site B also keeps header monitoring immediately discoverable on mobile & desktop
    fireEvent.change(screen.getByLabelText('Site', { selector: 'select#camera-setup-site' }), {
      target: { value: SITE_B_ID },
    });
    await screen.findByTestId('camera-setup-empty-catalog');
    const emptySiteMonitorNavs = screen.getAllByRole('navigation', { name: 'Open monitoring' });
    expect(emptySiteMonitorNavs).toHaveLength(1);
    expect(header.contains(emptySiteMonitorNavs[0]!)).toBe(true);
    expect(emptySiteMonitorNavs[0]!.className.split(/\s+/)).not.toContain('hidden');
    expect(
      within(emptySiteMonitorNavs[0]!)
        .getByRole('link', { name: 'PPE monitoring' })
        .getAttribute('href'),
    ).toBe(`/ppe?siteId=${SITE_B_ID}`);
  });

  it('preserves unsaved PPE draft on a disabled camera across camera switch, manage enable, and site change, and hides Regions reference shortcut while disabled', async () => {
    const currentMock = mockUseManagementClient();
    mockUseManagementClient.mockReturnValue({
      ...currentMock,
      readSavedPpePolicy: vi
        .fn<SmartSiteManagementClient['readSavedPpePolicy']>()
        .mockImplementation(async (_tok, _site, cameraId, regionId = null) => ({
          cameraId,
          regionId,
          configurationVersion: cameraId === CAM_INACTIVE_ID ? 1 : 2,
          savedRevision: cameraId === CAM_INACTIVE_ID ? null : 2,
          policy:
            cameraId === CAM_INACTIVE_ID
              ? null
              : { mode: 'EXPLICIT', requiredPpe: ['HARD_HAT', 'SAFETY_VEST'] },
        })),
    });

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter
          initialEntries={[`/camera-setup?siteId=${SITE_ID}&cameraId=${CAM_INACTIVE_ID}`]}
        >
          <CameraSetupView apiUrl={API_URL} sharedSession={makeSession()} />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const disabledStage = await screen.findByTestId('camera-setup-disabled-stage');
    expect(disabledStage).toBeTruthy();

    // Open PPE editor on the disabled camera
    const ppePanel = screen.getByTestId('camera-ppe-policy-panel');
    fireEvent.click(within(ppePanel).getByRole('button', { name: 'Camera PPE policy' }));
    const modeSelect = (await within(ppePanel).findByLabelText('Policy mode')) as HTMLSelectElement;

    // Disabled camera must not expose a Regions reference-image shortcut that opens a hidden Regions stage
    expect(within(ppePanel).queryByRole('button', { name: 'Set up reference image' })).toBeNull();

    // Author an unsaved PPE draft on the disabled camera
    fireEvent.change(modeSelect, { target: { value: 'EXPLICIT' } });
    const hardHat = (await within(ppePanel).findByRole('checkbox', {
      name: 'Hard hat',
    })) as HTMLInputElement;
    fireEvent.click(hardHat);
    expect(hardHat.checked).toBe(true);

    // 1) Attempting to switch to CAM-01 is guarded and Keep editing preserves the draft
    const sourceRail = screen.getByTestId('camera-setup-source-rail');
    fireEvent.click(within(sourceRail).getByRole('button', { name: 'Select CAM-01' }));
    const keepEditingBtn = await screen.findByRole('button', { name: 'Keep editing' });
    expect(keepEditingBtn.closest('div')?.parentElement?.className).toContain('scroll-mt-20');
    expect(keepEditingBtn.className).toContain('scroll-mt-28');
    fireEvent.click(keepEditingBtn);
    expect(screen.getByTestId('camera-setup-disabled-stage')).toBeTruthy();
    expect(
      (
        within(screen.getByTestId('camera-ppe-policy-panel')).getByRole('checkbox', {
          name: 'Hard hat',
        }) as HTMLInputElement
      ).checked,
    ).toBe(true);

    // 2) Attempting to open Manage (to enable the camera) is also guarded so toggling status cannot silently unmount the draft
    fireEvent.click(
      within(disabledStage).getByRole('button', { name: 'Enable camera in settings (CAM-02)' }),
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: 'Keep editing' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(
      (
        within(screen.getByTestId('camera-ppe-policy-panel')).getByRole('checkbox', {
          name: 'Hard hat',
        }) as HTMLInputElement
      ).checked,
    ).toBe(true);

    // 3) Attempting to switch Site is guarded and Keep editing preserves the draft
    const siteSelect = screen.getByLabelText('Site', {
      selector: 'select#camera-setup-site',
    }) as HTMLSelectElement;
    fireEvent.change(siteSelect, { target: { value: SITE_B_ID } });
    expect(siteSelect.value).toBe(SITE_ID);
    fireEvent.click(await screen.findByRole('button', { name: 'Keep editing' }));
    expect(siteSelect.value).toBe(SITE_ID);
    expect(
      (
        within(screen.getByTestId('camera-ppe-policy-panel')).getByRole('checkbox', {
          name: 'Hard hat',
        }) as HTMLInputElement
      ).checked,
    ).toBe(true);

    // 4) Confirming Discard changes resets the disabled camera PPE draft cleanly and opens Manage
    fireEvent.click(
      within(screen.getByTestId('camera-setup-disabled-stage')).getByRole('button', {
        name: 'Enable camera in settings (CAM-02)',
      }),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Discard changes' }));
    const manageDialog = await screen.findByRole('dialog');
    expect(manageDialog).toBeTruthy();
    fireEvent.click(within(manageDialog).getByRole('button', { name: /Close/i }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    // Draft was cleared on discard (panel resets to collapsed default with no stale unsaved draft)
    expect(
      within(screen.getByTestId('camera-ppe-policy-panel'))
        .getByRole('button', { name: 'Camera PPE policy' })
        .getAttribute('aria-expanded'),
    ).toBe('false');
  });

  it('blocks unsafe camera, site, and manage switches while saving PPE on a disabled camera', async () => {
    const deferredSave: { resolve: ((value: unknown) => void) | null } = { resolve: null };
    const updateCameraPpePolicy = vi.fn().mockImplementation(
      () =>
        new Promise((resolve) => {
          deferredSave.resolve = resolve;
        }),
    );
    const currentMock = mockUseManagementClient();
    mockUseManagementClient.mockReturnValue({
      ...currentMock,
      updateCameraPpePolicy,
    });

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter
          initialEntries={[`/camera-setup?siteId=${SITE_ID}&cameraId=${CAM_INACTIVE_ID}`]}
        >
          <CameraSetupView apiUrl={API_URL} sharedSession={makeSession()} />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const disabledStage = await screen.findByTestId('camera-setup-disabled-stage');
    const ppePanel = screen.getByTestId('camera-ppe-policy-panel');
    fireEvent.click(within(ppePanel).getByRole('button', { name: 'Camera PPE policy' }));
    const vest = (await within(ppePanel).findByRole('checkbox', {
      name: 'Safety vest',
    })) as HTMLInputElement;
    fireEvent.click(vest);
    fireEvent.click(within(ppePanel).getByRole('button', { name: 'Save PPE policy' }));

    await waitFor(() => expect(updateCameraPpePolicy).toHaveBeenCalledTimes(1));

    const siteSelect = screen.getByLabelText('Site', {
      selector: 'select#camera-setup-site',
    }) as HTMLSelectElement;
    const quickSelect = screen.getByTestId('camera-setup-quick-select') as HTMLSelectElement;
    const selectCam1Btn = within(screen.getByTestId('camera-setup-source-rail')).getByRole(
      'button',
      { name: 'Select CAM-01' },
    ) as HTMLButtonElement;
    const enableManageBtn = within(disabledStage).getByRole('button', {
      name: 'Enable camera in settings (CAM-02)',
    }) as HTMLButtonElement;
    const headerEnableBtn = screen.getByRole('button', {
      name: 'Open Manage to enable (CAM-02)',
    }) as HTMLButtonElement;

    // While saving is in flight, unsafe switches are blocked and controls reflect disabled state
    expect(siteSelect.disabled).toBe(true);
    expect(quickSelect.disabled).toBe(true);
    expect(selectCam1Btn.disabled).toBe(true);
    expect(enableManageBtn.disabled).toBe(true);
    expect(headerEnableBtn.disabled).toBe(true);
    fireEvent.click(selectCam1Btn);
    fireEvent.click(enableManageBtn);
    expect(screen.getByTestId('camera-setup-disabled-stage')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Discard changes' })).toBeNull();

    // Once the save settles, switching cameras works normally without stale guard lock
    deferredSave.resolve?.({
      cameraId: CAM_INACTIVE_ID,
      commandId: 'cmd-disabled-save-1',
      configurationVersion: 3,
      viewRevision: 1,
      bundleSha256: 'd'.repeat(64),
      replayed: false,
    });
    await waitFor(() => expect(selectCam1Btn.disabled).toBe(false));
    fireEvent.click(selectCam1Btn);
    await waitFor(() => expect(screen.queryByTestId('camera-setup-disabled-stage')).toBeNull());
  });

  it('preserves an active camera PPE draft when background refresh disables the camera while maintaining camera and site isolation', async () => {
    const CAM_OTHER_ACTIVE_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    const CAM_OTHER_ACTIVE: CameraResponse = {
      type: 'ZONE',
      gateId: null,
      id: CAM_OTHER_ACTIVE_ID,
      siteId: SITE_ID,
      code: 'CAM-03',
      name: 'East Crane Camera',
      externalId: 'prov-east-03',
      status: 'ACTIVE',
      configurationVersion: 2,
      createdAt: '2026-03-02T12:00:00.000Z',
    };
    const SITE_B_CAM_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
    const SITE_B_CAM: CameraResponse = {
      type: 'ZONE',
      gateId: null,
      id: SITE_B_CAM_ID,
      siteId: SITE_B_ID,
      code: 'CAM-B1',
      name: 'Beta Yard Camera',
      externalId: 'prov-beta-01',
      status: 'ACTIVE',
      configurationVersion: 1,
      createdAt: '2026-03-03T00:00:00.000Z',
    };
    let cam1Status: 'ACTIVE' | 'INACTIVE' = 'ACTIVE';
    let cam1Version = 2;

    const currentMock = mockUseManagementClient();
    mockUseManagementClient.mockReturnValue({
      ...currentMock,
      listCameras: vi
        .fn<SmartSiteManagementClient['listCameras']>()
        .mockImplementation(async (_tok, targetSiteId) =>
          targetSiteId === SITE_ID
            ? ({
                items: [
                  { ...CAM_ACTIVE, status: cam1Status, configurationVersion: cam1Version },
                  CAM_INACTIVE,
                  CAM_OTHER_ACTIVE,
                ],
                total: 3,
              } satisfies Page<CameraResponse>)
            : ({ items: [SITE_B_CAM], total: 1 } satisfies Page<CameraResponse>),
        ),
      readSavedPpePolicy: vi
        .fn<SmartSiteManagementClient['readSavedPpePolicy']>()
        .mockImplementation(async (_tok, _site, cameraId, regionId = null) => ({
          cameraId,
          regionId,
          configurationVersion: cameraId === CAM_ACTIVE_ID ? cam1Version : 2,
          savedRevision: cameraId === CAM_ACTIVE_ID ? cam1Version : 2,
          policy: { mode: 'EXPLICIT', requiredPpe: ['HARD_HAT', 'SAFETY_VEST'] },
        })),
    });

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[`/camera-setup?siteId=${SITE_ID}`]}>
          <CameraSetupView apiUrl={API_URL} sharedSession={makeSession()} />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    // Open PPE editor on ACTIVE CAM-01 via the workspace CTA (expandSignal path) and make an unsaved edit
    fireEvent.click(await screen.findByTestId('selected-camera-open-ppe'));
    const ppePanel = screen.getByTestId('camera-ppe-policy-panel');
    const vest = (await within(ppePanel).findByRole('checkbox', {
      name: 'Safety vest',
    })) as HTMLInputElement;
    expect(vest.checked).toBe(true);
    fireEvent.click(vest);
    expect(vest.checked).toBe(false);
    expect(within(ppePanel).getByTestId('camera-ppe-unsaved-draft')).toBeTruthy();

    // Background refresh flips CAM-01 from ACTIVE -> INACTIVE (v2 -> v3)
    cam1Status = 'INACTIVE';
    cam1Version = 3;
    await act(async () => {
      await queryClient.invalidateQueries();
    });

    // Disabled banner appears for CAM-01, while the exact PPE panel stays open and preserves the unsaved draft
    const disabledStage = await screen.findByTestId('camera-setup-disabled-stage');
    expect(disabledStage.textContent).toContain('CAM-01');
    const retainedPpePanel = screen.getByTestId('camera-ppe-policy-panel');
    expect(
      within(retainedPpePanel)
        .getByRole('button', { name: 'Camera PPE policy' })
        .getAttribute('aria-expanded'),
    ).toBe('true');
    const retainedVest = within(retainedPpePanel).getByRole('checkbox', {
      name: 'Safety vest',
    }) as HTMLInputElement;
    expect(retainedVest.checked).toBe(false);
    expect(within(retainedPpePanel).getByTestId('camera-ppe-unsaved-draft')).toBeTruthy();
    expect(
      within(retainedPpePanel).queryByRole('button', { name: 'Set up reference image' }),
    ).toBeNull();

    // Camera switch and Site switch remain guarded after background disable
    const sourceRail = screen.getByTestId('camera-setup-source-rail');
    fireEvent.click(within(sourceRail).getByRole('button', { name: 'Select CAM-02' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Keep editing' }));
    expect(
      (
        within(screen.getByTestId('camera-ppe-policy-panel')).getByRole('checkbox', {
          name: 'Safety vest',
        }) as HTMLInputElement
      ).checked,
    ).toBe(false);

    const siteSelect = screen.getByLabelText('Site', {
      selector: 'select#camera-setup-site',
    }) as HTMLSelectElement;
    fireEvent.change(siteSelect, { target: { value: SITE_B_ID } });
    expect(siteSelect.value).toBe(SITE_ID);
    fireEvent.click(await screen.findByRole('button', { name: 'Keep editing' }));
    expect(siteSelect.value).toBe(SITE_ID);

    // Camera isolation: discarding and switching to CAM-02 shows CAM-02's own saved policy, never CAM-01's draft
    fireEvent.click(within(sourceRail).getByRole('button', { name: 'Select CAM-02' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Discard changes' }));
    await waitFor(() =>
      expect(screen.getByTestId('camera-setup-disabled-stage').textContent).toContain('CAM-02'),
    );
    const cam2PpePanel = screen.getByTestId('camera-ppe-policy-panel');
    expect(
      within(cam2PpePanel)
        .getByRole('button', { name: 'Camera PPE policy' })
        .getAttribute('aria-expanded'),
    ).toBe('false');
    fireEvent.click(within(cam2PpePanel).getByRole('button', { name: 'Camera PPE policy' }));
    const cam2Vest = (await within(cam2PpePanel).findByRole('checkbox', {
      name: 'Safety vest',
    })) as HTMLInputElement;
    expect(cam2Vest.checked).toBe(true);
    expect(within(cam2PpePanel).queryByTestId('camera-ppe-unsaved-draft')).toBeNull();

    // Site isolation: switching to Site B shows CAM-B1's own clean saved policy
    fireEvent.change(siteSelect, { target: { value: SITE_B_ID } });
    await waitFor(() => expect(siteSelect.value).toBe(SITE_B_ID));
    fireEvent.click(await screen.findByTestId('selected-camera-open-ppe'));
    const siteBPpePanel = screen.getByTestId('camera-ppe-policy-panel');
    const siteBVest = (await within(siteBPpePanel).findByRole('checkbox', {
      name: 'Safety vest',
    })) as HTMLInputElement;
    expect(siteBVest.checked).toBe(true);
    expect(within(siteBPpePanel).queryByTestId('camera-ppe-unsaved-draft')).toBeNull();
  });

  it('avoids unsolicited scrollIntoView clipping under the sticky header on region stage open and hides duplicate visible Site heading text while preserving screen-reader context', async () => {
    const origScrollIntoView = HTMLElement.prototype.scrollIntoView;
    const scrollIntoViewSpy = vi.fn();
    HTMLElement.prototype.scrollIntoView = scrollIntoViewSpy;
    try {
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      render(
        <QueryClientProvider client={queryClient}>
          <MemoryRouter initialEntries={[`/camera-setup?siteId=${SITE_ID}`]}>
            <CameraSetupView apiUrl={API_URL} sharedSession={makeSession()} />
          </MemoryRouter>
        </QueryClientProvider>,
      );

      const siteHeading = await screen.findByTestId('camera-setup-site-heading');
      // Full site scope remains accessible to screen readers, while visually concise next to the Site selector
      expect(siteHeading.textContent).toContain('SITE-A');
      expect(siteHeading.className).toContain('sr-only');

      // Opening Monitoring areas cleanly (no discard prompt) must NOT jump-scroll the Site bar under the sticky header
      fireEvent.click(await screen.findByTestId('camera-workspace-tab-regions'));
      const regionStage = await screen.findByTestId('camera-setup-inline-region-stage');
      expect(regionStage.className).toContain('scroll-mt-20');
      expect(scrollIntoViewSpy).not.toHaveBeenCalled();
    } finally {
      HTMLElement.prototype.scrollIntoView = origScrollIntoView;
    }
  });

  it('does not infer Zone or PPE step completion from global LOADED when camera has no zones, and reflects real per-step evidence once loaded (EN/VI)', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[`/camera-setup?siteId=${SITE_ID}`]}>
          <CameraSetupView apiUrl={API_URL} sharedSession={makeSession()} />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    // Default mock returns global LOADED for CAM-01 with listRegions=[] (no zones)
    const primaryStatus = await screen.findByTestId('camera-application-primary-status');
    await waitFor(() =>
      expect(primaryStatus.textContent).toContain('AI has received the configuration'),
    );

    const regionsStepBtn = screen.getByTestId('camera-workspace-tab-regions');
    const ppeStepBtn = screen.getByTestId('selected-camera-open-ppe');

    // Per-step region evidence confirms 0 active regions -> honest "No areas yet", NOT completed/Applied/Saved
    await waitFor(() =>
      expect(regionsStepBtn.getAttribute('data-step-status')).toBe('not-configured'),
    );
    expect(regionsStepBtn.textContent).toContain('No areas yet');
    expect(regionsStepBtn.textContent).not.toMatch(/Applied|Saved/);

    // Before PPE policy has been fetched, PPE step stays neutral (never inferred from global LOADED)
    expect(ppeStepBtn.getAttribute('data-step-status')).toBe('neutral');
    expect(ppeStepBtn.textContent).not.toMatch(/Applied|Saved/);

    // Opening PPE fetches real saved camera PPE policy -> PPE step updates to Saved while Regions still reports No areas yet
    fireEvent.click(ppeStepBtn);
    await waitFor(() => expect(ppeStepBtn.getAttribute('data-step-status')).toBe('configured'));
    expect(ppeStepBtn.textContent).toContain('Saved');
    expect(regionsStepBtn.getAttribute('data-step-status')).toBe('not-configured');
    expect(regionsStepBtn.textContent).toContain('No areas yet');

    // Vietnamese parity: no false completion on Regions, honest Saved on PPE, no internal jargon
    await i18n.changeLanguage('vi');
    expect(regionsStepBtn.textContent).toContain('Chưa có vùng');
    expect(regionsStepBtn.textContent).not.toMatch(/Đã áp dụng|Đã lưu/);
    expect(ppeStepBtn.textContent).toContain('Đã lưu');
    // Step headings exclude the expanded policy editor and its diagnostic disclosures.
    expect([regionsStepBtn.textContent, ppeStepBtn.textContent].join(' ')).not.toMatch(
      /\bworker\b|\bBackend\b|\bv2\b/i,
    );
  });

  it('keeps empty-site diagnostics collapsed below onboarding and removes duplicate visible headings inside embedded Steps 2 and 3 (EN/VI)', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[`/camera-setup?siteId=${SITE_ID}`]}>
          <CameraSetupView apiUrl={API_URL} sharedSession={makeSession()} />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const detailPane = await screen.findByTestId('camera-setup-detail-pane');
    const diagnostics = within(detailPane).getByTestId(
      'camera-setup-diagnostics-disclosure',
    ) as HTMLDetailsElement;
    expect(diagnostics.open).toBe(false);

    // Non-mandatory order: jump straight to Step 3 (PPE) without visiting Step 2 first
    fireEvent.click(screen.getByTestId('selected-camera-open-ppe'));
    const ppePanel = await screen.findByTestId('camera-ppe-policy-panel');
    const ppeToggle = within(ppePanel).getByRole('button', { name: 'Camera PPE policy' });
    expect(ppeToggle.getAttribute('aria-expanded')).toBe('true');
    // Embedded open Step 3 toggle stays compact instead of repeating a large bold section heading
    expect(ppeToggle.className).toContain('text-xs');
    expect(ppeToggle.className).not.toContain('text-base');

    // Open Step 2 (Monitoring areas) directly: inline stage uses sr-only heading (no empty top close-only row),
    // supports accessible collapse from the step tab, and renders a clean right-aligned Next footer without a stray Close button
    fireEvent.click(screen.getByTestId('camera-workspace-tab-regions'));
    const regionStage = await screen.findByTestId('camera-setup-inline-region-stage');
    const stageHeading = within(regionStage).getByRole('heading', {
      level: 3,
      name: 'Link Zone to Camera Region',
    });
    expect(stageHeading.className).toContain('sr-only');
    await within(regionStage).findByLabelText('Select Zone');
    expect(within(regionStage).queryByRole('button', { name: 'Close' })).toBeNull();
    const regionFooter = within(regionStage).getByTestId('camera-region-step-footer');
    expect(within(regionFooter).getByTestId('camera-step-next-ppe')).toBeTruthy();
    expect(screen.getAllByTestId('camera-step-next-ppe')).toHaveLength(1);

    // Clicking the active Monitoring areas step header collapses Step 2 cleanly (accessible tab toggle)
    expect(screen.getByTestId('camera-workspace-tab-regions').getAttribute('aria-expanded')).toBe(
      'true',
    );
    fireEvent.click(screen.getByTestId('camera-workspace-tab-regions'));
    expect(screen.queryByTestId('camera-setup-inline-region-stage')).toBeNull();
    expect(screen.getByTestId('camera-workspace-tab-regions').getAttribute('aria-expanded')).toBe(
      'false',
    );

    // Reopen Step 2, close cleanly via the step tab, and switch to empty Site B
    fireEvent.click(screen.getByTestId('camera-workspace-tab-regions'));
    await screen.findByTestId('camera-setup-inline-region-stage');
    fireEvent.click(screen.getByTestId('camera-workspace-tab-regions'));
    expect(screen.queryByTestId('camera-setup-inline-region-stage')).toBeNull();
    fireEvent.change(screen.getByLabelText('Site', { selector: 'select#camera-setup-site' }), {
      target: { value: SITE_B_ID },
    });
    const emptyBox = await screen.findByTestId('camera-setup-empty-catalog');
    const emptyDiagnostics = screen.getByTestId(
      'camera-setup-diagnostics-disclosure',
    ) as HTMLDetailsElement;
    expect(emptyDiagnostics.open).toBe(false);
    expect(
      Boolean(
        emptyBox.compareDocumentPosition(emptyDiagnostics) & Node.DOCUMENT_POSITION_FOLLOWING,
      ),
    ).toBe(true);
    expect(within(emptyDiagnostics).getByTestId('camera-setup-checklist')).toBeTruthy();

    // Only one primary dark Register camera CTA on empty site
    const emptyPrimaryBtns = Array.from(emptyBox.querySelectorAll('button')).filter((btn) =>
      btn.className.includes('bg-[#0F172A]'),
    );
    expect(emptyPrimaryBtns).toHaveLength(1);
    expect(emptyPrimaryBtns[0]?.textContent).toBe('Register camera');

    // Vietnamese empty-site copy remains clean and free of internal jargon
    await i18n.changeLanguage('vi');
    expect(emptyBox.textContent).not.toMatch(/\bworker\b|\bBackend\b|\bv2\b/i);
    expect(emptyDiagnostics.querySelector('summary')?.textContent).toMatch(/chẩn đoán/i);
  });

  it('scrolls long 12-camera desktop inventory independently and brings the active step heading and controls cleanly below the fixed header on explicit step changes (1440x920)', async () => {
    const twelveCameras: CameraResponse[] = Array.from({ length: 12 }, (_, idx) => {
      const n = String(idx + 1).padStart(2, '0');
      return {
        type: 'ZONE' as const,
        gateId: null,
        id: `aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa${n}`,
        siteId: SITE_ID,
        code: `CAM-${n}`,
        name: `Yard Camera ${n}`,
        externalId: `prov-yard-${n}`,
        status: 'ACTIVE' as const,
        configurationVersion: 2,
        createdAt: '2026-03-01T00:00:00.000Z',
      };
    });
    const lastCamera = twelveCameras[11]!;
    const currentMock = mockUseManagementClient();
    mockUseManagementClient.mockReturnValue({
      ...currentMock,
      listCameras: vi.fn<SmartSiteManagementClient['listCameras']>().mockResolvedValue({
        items: twelveCameras,
        total: twelveCameras.length,
      } satisfies Page<CameraResponse>),
      getCamera: vi
        .fn<SmartSiteManagementClient['getCamera']>()
        .mockImplementation(
          async (_tok, _site, camId) =>
            twelveCameras.find((cam) => cam.id === camId) ?? twelveCameras[0]!,
        ),
    });

    const origInnerHeight = window.innerHeight;
    const origScrollIntoView = HTMLElement.prototype.scrollIntoView;
    const scrollCalls: Array<{ testId: string | null; arg: unknown }> = [];
    HTMLElement.prototype.scrollIntoView = function (arg?: boolean | ScrollIntoViewOptions) {
      scrollCalls.push({ testId: this.getAttribute('data-testid'), arg });
    };
    Object.defineProperty(window, 'innerHeight', {
      configurable: true,
      writable: true,
      value: 920,
    });

    try {
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      render(
        <QueryClientProvider client={queryClient}>
          <MemoryRouter initialEntries={[`/camera-setup?siteId=${SITE_ID}`]}>
            <CameraSetupView apiUrl={API_URL} sharedSession={makeSession()} />
          </MemoryRouter>
        </QueryClientProvider>,
      );

      // 1) Desktop camera inventory rail is viewport-bounded and scrolls independently without stretching the workspace
      const sourceRail = await screen.findByTestId('camera-setup-source-rail');
      const railTokens = sourceRail.className.split(/\s+/);
      expect(railTokens).toContain('lg:sticky');
      expect(railTokens).toContain('lg:top-20');
      expect(railTokens).toContain('lg:flex');
      expect(railTokens).toContain('lg:flex-col');
      expect(railTokens).toContain('lg:max-h-[calc(100vh-6rem)]');

      const sourceList = screen.getByTestId('camera-setup-source-list');
      const listTokens = sourceList.className.split(/\s+/);
      expect(listTokens).toContain('lg:min-h-0');
      expect(listTokens).toContain('lg:overflow-y-auto');
      expect(listTokens).toContain('lg:overscroll-contain');

      // 2) Select the 12th (last) camera from the inventory list
      fireEvent.click(within(sourceRail).getByRole('button', { name: 'Select CAM-12' }));
      await waitFor(() =>
        expect(screen.getByTestId('camera-setup-detail-pane').textContent).toContain(
          lastCamera.code,
        ),
      );

      // 3) Simulate Zone step heading clipped above viewport under the 64px fixed header, then click Zone step explicitly
      const regionsStep = screen.getByTestId('camera-guided-step-regions');
      expect(regionsStep.className.split(/\s+/)).toContain('scroll-mt-20');
      vi.spyOn(regionsStep, 'getBoundingClientRect').mockReturnValue({
        top: -120,
        bottom: 320,
        left: 320,
        right: 1280,
        width: 960,
        height: 440,
        x: 320,
        y: -120,
        toJSON: () => ({}),
      });

      scrollCalls.length = 0;
      fireEvent.click(screen.getByTestId('camera-workspace-tab-regions'));
      await screen.findByTestId('camera-setup-inline-region-stage');

      await waitFor(() =>
        expect(scrollCalls).toContainEqual({
          testId: 'camera-guided-step-regions',
          arg: { behavior: 'auto', block: 'start' },
        }),
      );

      // Background refresh must not re-trigger step scrolling once handled
      const callsAfterZoneClick = scrollCalls.length;
      await act(async () => {
        await queryClient.invalidateQueries();
      });
      expect(scrollCalls.length).toBe(callsAfterZoneClick);

      // 4) Explicit step change to PPE when heading starts under the fixed header (top=24 < 80px) scrolls PPE step into view
      const ppeStep = screen.getByTestId('camera-guided-step-ppe');
      expect(ppeStep.className.split(/\s+/)).toContain('scroll-mt-20');
      const ppeRectSpy = vi.spyOn(ppeStep, 'getBoundingClientRect').mockReturnValue({
        top: 24,
        bottom: 384,
        left: 320,
        right: 1280,
        width: 960,
        height: 360,
        x: 320,
        y: 24,
        toJSON: () => ({}),
      });

      scrollCalls.length = 0;
      fireEvent.click(screen.getByTestId('selected-camera-open-ppe'));
      await screen.findByTestId('camera-ppe-policy-panel');
      await waitFor(() =>
        expect(scrollCalls).toContainEqual({
          testId: 'camera-guided-step-ppe',
          arg: { behavior: 'auto', block: 'start' },
        }),
      );

      // 5) Explicit step change when target step is already comfortably visible below the header (top=220 on 920px viewport) must NOT jump-scroll
      vi.spyOn(regionsStep, 'getBoundingClientRect').mockReturnValue({
        top: 220,
        bottom: 660,
        left: 320,
        right: 1280,
        width: 960,
        height: 440,
        x: 320,
        y: 220,
        toJSON: () => ({}),
      });
      scrollCalls.length = 0;
      fireEvent.click(screen.getByTestId('camera-workspace-tab-regions'));
      await screen.findByTestId('camera-setup-inline-region-stage');
      expect(scrollCalls).toHaveLength(0);

      // 6) Explicit step change when target step is pushed below the fold (top=820 on 920px viewport) scrolls it into view
      ppeRectSpy.mockReturnValue({
        top: 820,
        bottom: 1180,
        left: 320,
        right: 1280,
        width: 960,
        height: 360,
        x: 320,
        y: 820,
        toJSON: () => ({}),
      });
      scrollCalls.length = 0;
      fireEvent.click(screen.getByTestId('selected-camera-open-ppe'));
      await waitFor(() =>
        expect(scrollCalls).toContainEqual({
          testId: 'camera-guided-step-ppe',
          arg: { behavior: 'auto', block: 'start' },
        }),
      );
    } finally {
      HTMLElement.prototype.scrollIntoView = origScrollIntoView;
      Object.defineProperty(window, 'innerHeight', {
        configurable: true,
        writable: true,
        value: origInnerHeight,
      });
    }
  });

  it('moves Zone (y=483) and PPE (y=539) headers below sticky nav on explicit mobile 390x920 step click without auto-scrolling on initial load or background refresh', async () => {
    const origInnerHeight = window.innerHeight;
    const origInnerWidth = window.innerWidth;
    const origMatchMedia = window.matchMedia;
    const origScrollIntoView = HTMLElement.prototype.scrollIntoView;
    const scrollCalls: Array<{ testId: string | null; arg: unknown }> = [];

    HTMLElement.prototype.scrollIntoView = function (arg?: boolean | ScrollIntoViewOptions) {
      scrollCalls.push({ testId: this.getAttribute('data-testid'), arg });
    };
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      writable: true,
      value: 390,
    });
    Object.defineProperty(window, 'innerHeight', {
      configurable: true,
      writable: true,
      value: 920,
    });
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: query === '(max-width: 1023px)',
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });

    try {
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      render(
        <QueryClientProvider client={queryClient}>
          <MemoryRouter initialEntries={[`/camera-setup?siteId=${SITE_ID}`]}>
            <CameraSetupView apiUrl={API_URL} sharedSession={makeSession()} />
          </MemoryRouter>
        </QueryClientProvider>,
      );

      const regionsStep = await screen.findByTestId('camera-guided-step-regions');
      const ppeStep = screen.getByTestId('camera-guided-step-ppe');
      // Initial mount must never auto-scroll
      expect(scrollCalls).toHaveLength(0);

      // Simulate exact Chrome QA mobile 390x920 positions: Zone title at y=483, PPE title at y=539
      vi.spyOn(regionsStep, 'getBoundingClientRect').mockReturnValue({
        top: 483,
        bottom: 943,
        left: 12,
        right: 378,
        width: 366,
        height: 460,
        x: 12,
        y: 483,
        toJSON: () => ({}),
      });
      vi.spyOn(ppeStep, 'getBoundingClientRect').mockReturnValue({
        top: 539,
        bottom: 1059,
        left: 12,
        right: 378,
        width: 366,
        height: 520,
        x: 12,
        y: 539,
        toJSON: () => ({}),
      });

      // Background refresh before click must NOT auto-scroll
      await act(async () => {
        await queryClient.invalidateQueries();
      });
      expect(scrollCalls).toHaveLength(0);

      // 1) Explicit click on Zone step at y=483 moves Zone header below sticky nav so primary action is above fold
      fireEvent.click(screen.getByTestId('camera-workspace-tab-regions'));
      await screen.findByTestId('camera-setup-inline-region-stage');
      await waitFor(() =>
        expect(scrollCalls).toContainEqual({
          testId: 'camera-guided-step-regions',
          arg: { behavior: 'auto', block: 'start' },
        }),
      );

      // Background refresh after click must NOT re-scroll
      const callsAfterZone = scrollCalls.length;
      await act(async () => {
        await queryClient.invalidateQueries();
      });
      expect(scrollCalls.length).toBe(callsAfterZone);

      // 2) Explicit click on PPE step at y=539 moves PPE header below sticky nav so primary action is above fold
      scrollCalls.length = 0;
      fireEvent.click(screen.getByTestId('selected-camera-open-ppe'));
      await screen.findByTestId('camera-ppe-policy-panel');
      await waitFor(() =>
        expect(scrollCalls).toContainEqual({
          testId: 'camera-guided-step-ppe',
          arg: { behavior: 'auto', block: 'start' },
        }),
      );
    } finally {
      HTMLElement.prototype.scrollIntoView = origScrollIntoView;
      Object.defineProperty(window, 'innerWidth', {
        configurable: true,
        writable: true,
        value: origInnerWidth,
      });
      Object.defineProperty(window, 'innerHeight', {
        configurable: true,
        writable: true,
        value: origInnerHeight,
      });
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        writable: true,
        value: origMatchMedia,
      });
    }
  });

  it('flattens nested cards inside embedded Zone and PPE steps and docks Apply at the sticky bottom of the detail pane without jumping away from the active step', async () => {
    vi.stubEnv('VITE_SMARTSITE_ENABLE_SOURCE_SETUP', 'true');
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    try {
      render(
        <QueryClientProvider client={queryClient}>
          <MemoryRouter initialEntries={[`/camera-setup?siteId=${SITE_ID}`]}>
            <CameraSetupView apiUrl={API_URL} sharedSession={makeSession()} />
          </MemoryRouter>
        </QueryClientProvider>,
      );

      // Apply dock lives at sticky bottom of detail pane (outside top camera header) with empty:hidden collapse
      const detailPane = await screen.findByTestId('camera-setup-detail-pane');
      const stickyHeader = within(detailPane).getByTestId('camera-setup-sticky-header');
      const applyDock = within(detailPane).getByTestId('camera-setup-apply-dock');
      const dockTokens = applyDock.className.split(/\s+/);
      expect(dockTokens).toContain('sticky');
      expect(dockTokens).toContain('bottom-2');
      expect(dockTokens).toContain('sm:bottom-3');
      expect(dockTokens).toContain('z-20');
      expect(dockTokens).toContain('empty:hidden');
      expect(applyDock.getAttribute('data-dock-sticky')).toBe('true');
      expect(stickyHeader.contains(applyDock)).toBe(false);
      expect(
        Boolean(stickyHeader.compareDocumentPosition(applyDock) & Node.DOCUMENT_POSITION_FOLLOWING),
      ).toBe(true);

      // Embedded Zone step unifies draw action + saved regions inside region-observation-section BEFORE Zone access policy, and keeps Get configuration image subtle
      fireEvent.click(screen.getByTestId('camera-workspace-tab-regions'));
      const regionStage = await screen.findByTestId('camera-setup-inline-region-stage');
      const obsSection = await within(regionStage).findByTestId('region-observation-section');
      const actionArea = await within(obsSection).findByTestId('region-action-area');
      expect(actionArea.className).not.toContain('bg-slate-50/55');
      expect(actionArea.className).not.toContain('rounded-xl');
      const secondaryRefBtn = await within(obsSection).findByRole('button', {
        name: 'Get configuration image',
      });
      expect(secondaryRefBtn.className).not.toContain('border-slate-300');
      const accessPolicySection = within(regionStage).getByRole('region', {
        name: 'Zone access policy',
      });
      expect(
        Boolean(
          obsSection.compareDocumentPosition(accessPolicySection) &
          Node.DOCUMENT_POSITION_FOLLOWING,
        ),
      ).toBe(true);

      // Embedded PPE step flattens nested outer card border when draft is clean
      fireEvent.click(screen.getByTestId('selected-camera-open-ppe'));
      const ppePanel = await screen.findByTestId('camera-ppe-policy-panel');
      const editorPane = await within(ppePanel).findByTestId('camera-ppe-editor-pane');
      expect(editorPane.className).not.toContain('border-slate-300');
      expect(editorPane.className).not.toContain('rounded-xl');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('keeps the Apply dock out of the way of active mobile editors, separates Saved vs AI-applied status, and preserves camera and step progress across Apply 503 retry (390x920, EN/VI)', async () => {
    vi.stubEnv('VITE_SMARTSITE_ENABLE_SOURCE_SETUP', 'true');
    const origInnerWidth = window.innerWidth;
    const origInnerHeight = window.innerHeight;
    const origMatchMedia = window.matchMedia;
    const origImage = globalThis.Image;

    let currentConfigVersion = 2;
    let currentRequiredPpe: Array<'HARD_HAT' | 'SAFETY_VEST'> = ['HARD_HAT', 'SAFETY_VEST'];
    const nowIso = new Date().toISOString();
    const expIso = new Date(Date.now() + 240_000).toISOString();
    const sha = 'b'.repeat(64);
    const tinyJpegBytes = new Uint8Array([
      0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x01, 0x68, 0x02, 0x80, 0x01, 0x01, 0x11, 0x00,
      0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x00, 0xff, 0xd9,
    ]);
    const tinyJpeg = `data:image/jpeg;base64,${btoa(String.fromCharCode(...tinyJpegBytes))}`;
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

    const updateCameraPpePolicy = vi.fn().mockImplementation(async (_tok, _site, _cam, cmd) => {
      currentConfigVersion = 3;
      if (cmd.policy?.mode === 'EXPLICIT') {
        currentRequiredPpe = cmd.policy.requiredPpe;
      }
      return {
        cameraId: CAM_ACTIVE_ID,
        commandId: cmd.commandId,
        configurationVersion: 3,
        viewRevision: 1,
        bundleSha256: 'a'.repeat(64),
        replayed: false,
      };
    });

    const currentMock = mockUseManagementClient();
    mockUseManagementClient.mockReturnValue({
      ...currentMock,
      listCameras: vi
        .fn<SmartSiteManagementClient['listCameras']>()
        .mockImplementation(async (_tok, targetSiteId) =>
          targetSiteId === SITE_ID
            ? ({
                items: [
                  { ...CAM_ACTIVE, configurationVersion: currentConfigVersion },
                  CAM_INACTIVE,
                ],
                total: 2,
              } satisfies Page<CameraResponse>)
            : ({ items: [], total: 0 } satisfies Page<CameraResponse>),
        ),
      getCamera: vi.fn<SmartSiteManagementClient['getCamera']>().mockImplementation(async () => ({
        ...CAM_ACTIVE,
        configurationVersion: currentConfigVersion,
      })),
      getCameraConfigurationReference: vi.fn().mockImplementation(async () => ({
        viewValidity: 'UNCONFIRMED',
        image: {
          schemaVersion: 1,
          purpose: 'REGION_CONFIGURATION',
          sourceKind: 'LIVE',
          siteId: SITE_ID,
          cameraId: CAM_ACTIVE_ID,
          configurationVersion: currentConfigVersion,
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
          referenceId: '66666666-6666-4666-8666-666666666601',
          siteId: SITE_ID,
          cameraId: CAM_ACTIVE_ID,
          sessionId: 'ffffffff-ffff-4fff-8fff-fffffffffff1',
          imageSha256: sha,
          width: 640,
          height: 360,
          capturedAt: nowIso,
          issuedAt: nowIso,
          expiresAt: expIso,
          configurationVersion: currentConfigVersion,
          viewRevision: 1,
        },
      })),
      getCameraApplicationStatus: vi
        .fn<SmartSiteManagementClient['getCameraApplicationStatus']>()
        .mockImplementation(
          async (_tok, siteId, cameraId) =>
            ({
              siteId,
              cameraId,
              desiredRevision: currentConfigVersion,
              reportedRevision: 2,
              applicationState: currentConfigVersion > 2 ? 'PENDING' : 'LOADED',
              viewValidity: 'UNCONFIRMED',
              reasonCode: currentConfigVersion > 2 ? 'DESIRED_CONFIGURATION_PENDING' : null,
              lastReceiptAt: nowIso,
              observedAt: nowIso,
            }) satisfies CameraApplicationStatus,
        ),
      readSavedPpePolicy: vi
        .fn<SmartSiteManagementClient['readSavedPpePolicy']>()
        .mockImplementation(async (_tok, _site, cameraId, regionId = null) => ({
          cameraId,
          regionId,
          configurationVersion: currentConfigVersion,
          savedRevision: currentConfigVersion,
          policy: { mode: 'EXPLICIT', requiredPpe: currentRequiredPpe },
        })),
      updateCameraPpePolicy,
    });

    const hostsSpy = vi.spyOn(cameraSourceClient, 'hosts').mockResolvedValue([
      {
        id: 'edge-mobile-1',
        label: 'Site Edge Host',
        available: true,
        capabilities: {
          sourceKinds: ['WEBCAM', 'RTSP'],
          webcams: [{ id: 'usb0', label: 'USB 0' }],
          videos: [],
          browserCameraSupported: false,
          applySupported: true,
          configurationResumeSupported: true,
          sourceRevision: 4,
        },
      },
    ]);
    const resumeSpy = vi
      .spyOn(cameraSourceClient, 'resume')
      .mockRejectedValueOnce(new SourceSetupError(503))
      .mockResolvedValue({
        commandId: 'cmd-mobile-1',
        state: 'STARTED',
        sourceRevision: 4,
        configurationVersion: 3,
        currentGenerationId: 'gen-mobile-1',
        viewRevision: 1,
        bundleSha256: 'a'.repeat(64),
      });
    const browserStatusSpy = vi.spyOn(browserCameraUplinkClient, 'status').mockResolvedValue({
      schemaVersion: '1.0.0',
      supported: false,
      unsupportedReason: 'FEATURE_DISABLED',
      siteId: SITE_ID,
      cameraId: CAM_ACTIVE_ID,
      state: 'IDLE',
      activeLeaseId: null,
      ownedByCurrentUser: false,
      lastSequence: null,
      lastFrameCapturedAt: null,
      leaseExpiresAt: null,
      width: null,
      height: null,
    });

    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 390 });
    Object.defineProperty(window, 'innerHeight', {
      configurable: true,
      writable: true,
      value: 920,
    });
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: query === '(max-width: 1023px)',
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });

    try {
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      render(
        <QueryClientProvider client={queryClient}>
          <MemoryRouter initialEntries={[`/camera-setup?siteId=${SITE_ID}`]}>
            <CameraSetupView apiUrl={API_URL} sharedSession={makeSession()} />
          </MemoryRouter>
        </QueryClientProvider>,
      );

      const detailPane = await screen.findByTestId('camera-setup-detail-pane');
      expect(detailPane.className.split(/\s+/)).toContain('pb-6');
      const applyDock = within(detailPane).getByTestId('camera-setup-apply-dock');

      // 0) Opening Step 2 polygon drawing editor yields dock sticky immediately (even with 0 points) so it never collides with polygon-editor-footer
      fireEvent.click(screen.getByTestId('camera-workspace-tab-regions'));
      const regionStage = await screen.findByTestId('camera-setup-inline-region-stage');
      const drawBtn = await within(regionStage).findByRole('button', {
        name: 'Get image and draw region',
      });
      fireEvent.click(drawBtn);
      const polygonFooter = await within(regionStage).findByTestId('polygon-editor-footer');
      await waitFor(() => expect(applyDock.getAttribute('data-dock-sticky')).toBe('false'));
      expect(applyDock.className.split(/\s+/)).not.toContain('sticky');

      // Closing the polygon editor restores sticky dock immediately
      fireEvent.click(within(polygonFooter).getByRole('button', { name: 'Cancel Drawing' }));
      await waitFor(() => expect(applyDock.getAttribute('data-dock-sticky')).toBe('true'));
      expect(applyDock.className.split(/\s+/)).toContain('sticky');

      // 1) Open Step 3 (PPE) and make an unsaved draft -> dock yields sticky positioning so it NEVER covers Save PPE on 390x920 mobile
      fireEvent.click(screen.getByTestId('selected-camera-open-ppe'));
      const ppePanel = await screen.findByTestId('camera-ppe-policy-panel');
      const vestCheckbox = (await within(ppePanel).findByRole('checkbox', {
        name: 'Safety vest',
      })) as HTMLInputElement;
      expect(vestCheckbox.checked).toBe(true);
      fireEvent.click(vestCheckbox);
      expect(vestCheckbox.checked).toBe(false);

      await waitFor(() => expect(applyDock.getAttribute('data-dock-sticky')).toBe('false'));
      expect(applyDock.className.split(/\s+/)).not.toContain('sticky');

      // 2) Save PPE (v2 -> v3): dock re-engages sticky right below Step 3, clearly distinguishing Saved v3 vs AI last reported v2
      const savePpeBtn = within(ppePanel).getByRole('button', { name: 'Save PPE policy' });
      expect(savePpeBtn.className.split(/\s+/)).toContain('scroll-mb-32');
      fireEvent.click(savePpeBtn);

      await waitFor(() => expect(updateCameraPpePolicy).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(applyDock.getAttribute('data-dock-sticky')).toBe('true'));
      expect(applyDock.className.split(/\s+/)).toContain('sticky');
      expect(applyDock.className.split(/\s+/)).toContain('max-h-[40vh]');

      const applyBar = await within(applyDock).findByTestId('camera-sticky-apply-bar');
      expect(applyBar.textContent).toContain('v3');
      expect(within(applyBar).getByTestId('camera-apply-saved-vs-reported').textContent).toContain(
        'AI last reported v2',
      );
      expect(within(applyBar).queryByTestId('camera-apply-confirmed-badge')).toBeNull();

      // 3) Click Apply right from Step 3 -> 503 fails honestly while keeping CAM-01, Step 3 active, and saved PPE intact
      const applyBtn = within(applyBar).getByTestId('camera-sticky-apply-btn');
      expect(applyBtn.className.split(/\s+/)).toContain('min-h-11');
      expect(applyBtn.className.split(/\s+/)).toContain('w-full');
      fireEvent.click(applyBtn);

      expect(await within(applyBar).findByRole('alert')).toBeTruthy();
      expect(screen.getByTestId('selected-camera-open-ppe').getAttribute('aria-pressed')).toBe(
        'true',
      );
      expect((screen.getByTestId('camera-setup-quick-select') as HTMLSelectElement).value).toBe(
        CAM_ACTIVE_ID,
      );
      expect(
        (within(ppePanel).getByRole('checkbox', { name: 'Safety vest' }) as HTMLInputElement)
          .checked,
      ).toBe(false);

      // 4) Retry inside dock replays exact same commandId and reports honest waiting state (never false Confirmed)
      const retryApplyBtn = within(applyBar).getByRole('button', {
        name: 'Retry the same request',
      });
      fireEvent.click(retryApplyBtn);

      await waitFor(() => expect(resumeSpy).toHaveBeenCalledTimes(2));
      expect(resumeSpy.mock.calls[1]?.[5]).toEqual(resumeSpy.mock.calls[0]?.[5]);
      await waitFor(() =>
        expect(within(applyBar).getByTestId('camera-sticky-apply-btn').textContent).toContain(
          'Request sent · waiting for AI',
        ),
      );
      expect(within(applyBar).queryByTestId('camera-apply-confirmed-badge')).toBeNull();

      // Vietnamese parity without internal jargon
      await i18n.changeLanguage('vi');
      expect(applyBar.textContent).not.toMatch(/\bworker\b|\bBackend\b|\bv2\b/i);
      await i18n.changeLanguage('en');
    } finally {
      hostsSpy.mockRestore();
      resumeSpy.mockRestore();
      browserStatusSpy.mockRestore();
      vi.unstubAllEnvs();
      Object.defineProperty(window, 'innerWidth', {
        configurable: true,
        writable: true,
        value: origInnerWidth,
      });
      Object.defineProperty(window, 'innerHeight', {
        configurable: true,
        writable: true,
        value: origInnerHeight,
      });
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        writable: true,
        value: origMatchMedia,
      });
      globalThis.Image = origImage;
    }
  });
});
