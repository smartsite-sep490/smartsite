// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  type BrowserCameraUplinkClient,
  type CameraSourceClient,
  type SmartSiteManagementClient,
  type SourceHost,
} from '@smartsite/api-client';
import type { RegionResponse, ZoneResponse } from '@smartsite/contracts/management';
import i18n, { LANGUAGE_STORAGE_KEY } from '../../i18n';
import { CameraSourceSetupPanel } from './CameraSourceSetupPanel';
import { CameraZonePolicyPanel } from '../ppe/CameraZonePolicyPanel';
import { CameraRegionList } from '../ppe/CameraRegionList';
import { CameraRegionReferenceStatusCard } from '../ppe/CameraRegionReferenceControls';
import type { CameraConfigurationReference } from '../ppe/useCameraConfigurationReference';

const SITE_ID = '11111111-1111-4111-8111-111111111205';
const CAM_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaa205';
const ZONE_UUID_ID = 'cccccccc-cccc-4ccc-8ccc-ccccccccc201';
const REGION_ID = 'dddddddd-dddd-4ddd-8ddd-ddddddddd201';
const SESSION_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeee205';
const FRAME_DATA_URL = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA==';

const RTSP_HOST: SourceHost = {
  id: 'edge-host-01',
  label: 'Site Edge Box',
  available: true,
  automaticRtspProbeSupported: true,
  capabilities: {
    sourceKinds: ['RTSP', 'WEBCAM', 'VIDEO'],
    webcams: [{ id: 'usb0', label: 'USB 0' }],
    videos: [{ id: 'clip1', label: 'Clip 1' }],
    browserCameraSupported: false,
    applySupported: true,
    configurationResumeSupported: true,
    sourceRevision: 4,
  },
};

const UNSUPPORTED_BROWSER_UPLINK: BrowserCameraUplinkClient = {
  status: vi.fn().mockResolvedValue({
    supported: false,
    unsupportedReason: 'FEATURE_DISABLED',
    siteId: SITE_ID,
    cameraId: CAM_ID,
    state: 'IDLE',
    activeLeaseId: null,
    ownedByCurrentUser: false,
    lastSequence: null,
    lastFrameCapturedAt: null,
    leaseExpiresAt: null,
    width: null,
    height: null,
  }),
  start: vi.fn(),
  uploadFrame: vi.fn(),
  stop: vi.fn(),
};

function stubImageDecode(width = 640, height = 360) {
  const original = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'decode');
  Object.defineProperty(HTMLImageElement.prototype, 'decode', {
    configurable: true,
    writable: true,
    value: async function (this: HTMLImageElement) {
      Object.defineProperty(this, 'naturalWidth', { value: width, configurable: true });
      Object.defineProperty(this, 'naturalHeight', { value: height, configurable: true });
    },
  });
  return () => {
    if (original) {
      Object.defineProperty(HTMLImageElement.prototype, 'decode', original);
    } else {
      delete (HTMLImageElement.prototype as Partial<HTMLImageElement>).decode;
    }
  };
}

describe('M8 compact camera setup, post-connect live preview, and technical clutter removal', () => {
  let restoreDecode: (() => void) | null = null;

  beforeEach(async () => {
    window.localStorage.setItem(LANGUAGE_STORAGE_KEY, 'en');
    await i18n.changeLanguage('en');
  });

  afterEach(() => {
    restoreDecode?.();
    restoreDecode = null;
    cleanup();
    vi.restoreAllMocks();
  });

  it('shows embedded live preview right after connect, collapses source form, hides stale unapplied receipt, and stops polling when hidden or 401', async () => {
    restoreDecode = stubImageDecode(640, 360);
    const user = userEvent.setup();
    const probe = vi.fn<NonNullable<CameraSourceClient['probe']>>().mockResolvedValue({
      state: 'TESTED',
      receiptId: 'rcpt-live-1',
      expiresAt: new Date(Date.now() + 90_000).toISOString(),
      sourceKind: 'LIVE',
      frame: {
        width: 640,
        height: 360,
        capturedAt: new Date().toISOString(),
        imageDataUrl: FRAME_DATA_URL,
      },
    });
    const apply = vi.fn<NonNullable<CameraSourceClient['apply']>>().mockResolvedValue({
      state: 'RUNNING',
      commandId: 'cmd-1',
      sourceKind: 'LIVE',
      sourceRevision: 5,
      currentGenerationId: '99999999-9999-4999-8999-999999999205',
    });
    const getCameraPreview = vi.fn().mockResolvedValue({
      sourceKind: 'LIVE' as const,
      siteId: SITE_ID,
      cameraId: CAM_ID,
      cameraExternalId: 'edge-cam-north-01',
      frame: {
        type: 'frame' as const,
        previewVersion: 1,
        cameraExternalId: 'edge-cam-north-01',
        sessionId: SESSION_ID,
        sequenceNumber: '10',
        capturedAt: new Date().toISOString(),
        width: 640,
        height: 360,
        imageDataUrl: FRAME_DATA_URL,
        zoneDetections: [],
        zonePolygons: [],
        detections: [],
      },
    });
    const previewClient = {
      getCameraPreview,
    } as unknown as SmartSiteManagementClient;
    const onUnauthorized = vi.fn();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    const view = render(
      <QueryClientProvider client={queryClient}>
        <CameraSourceSetupPanel
          embedded
          apiUrl="http://localhost"
          token="tok-live"
          siteId={SITE_ID}
          camera={{
            id: CAM_ID,
            siteId: SITE_ID,
            name: 'North Gate',
            configurationVersion: 4,
            status: 'ACTIVE',
          }}
          setupKey={['compact-live-after-connect']}
          canWrite
          watchLiveHref={`/ppe?siteId=${SITE_ID}&cameraId=${CAM_ID}`}
          previewClient={previewClient}
          sessionScope="mgr-scope"
          isVisible
          onUnauthorized={onUnauthorized}
          client={{ hosts: async () => [RTSP_HOST], probe, apply }}
          browserUplinkClient={UNSUPPORTED_BROWSER_UPLINK}
        />
      </QueryClientProvider>,
    );

    await user.click(await screen.findByRole('radio', { name: /IP camera \/ RTSP/i }));
    await user.type(screen.getByLabelText('RTSP URL'), 'rtsp://192.168.1.50:554/stream1');
    await user.click(screen.getByRole('button', { name: 'Test connection' }));
    await user.click(await screen.findByRole('button', { name: 'Save and activate source' }));
    await user.click(screen.getByRole('button', { name: 'Confirm source replacement' }));

    const connectedStage = await screen.findByTestId('camera-source-connected-stage');
    const livePreview = await within(connectedStage).findByTestId('camera-source-live-preview');
    await waitFor(() =>
      expect(livePreview.getAttribute('data-live-preview-status')).toBe('LIVE'),
    );
    expect(within(livePreview).getByRole('img', { name: /Live preview from North Gate/i })).toBeTruthy();

    // Only one primary Watch live action + secondary Change video source; no duplicate Area/PPE buttons
    const watchLive = within(connectedStage).getByTestId('camera-source-watch-live');
    expect(watchLive.className).toContain('bg-[#0F172A]');
    expect(within(connectedStage).queryByTestId('camera-source-next-regions')).toBeNull();
    expect(within(connectedStage).getByTestId('camera-source-change-toggle')).toBeTruthy();

    // Stale unapplied test figure is hidden after apply, and source form is collapsed until toggled
    expect(screen.queryByText(/Connection tested; no source changes have been applied/i)).toBeNull();
    expect(screen.queryByLabelText('RTSP URL')).toBeNull();

    // Toggling Change video source reveals form without losing connected stage
    await user.click(within(connectedStage).getByTestId('camera-source-change-toggle'));
    expect(screen.getByLabelText('RTSP URL')).toBeTruthy();

    // Switching off-tab (isVisible=false) hides/pauses live preview while keeping connected state
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <CameraSourceSetupPanel
          embedded
          apiUrl="http://localhost"
          token="tok-live"
          siteId={SITE_ID}
          camera={{
            id: CAM_ID,
            siteId: SITE_ID,
            name: 'North Gate',
            configurationVersion: 4,
            status: 'ACTIVE',
          }}
          setupKey={['compact-live-after-connect']}
          canWrite
          watchLiveHref={`/ppe?siteId=${SITE_ID}&cameraId=${CAM_ID}`}
          previewClient={previewClient}
          sessionScope="mgr-scope"
          isVisible={false}
          onUnauthorized={onUnauthorized}
          client={{ hosts: async () => [RTSP_HOST], probe, apply }}
          browserUplinkClient={UNSUPPORTED_BROWSER_UPLINK}
        />
      </QueryClientProvider>,
    );
    expect(screen.queryByTestId('camera-source-live-preview')).toBeNull();

    // 401 on live preview fails closed and notifies onUnauthorized
    getCameraPreview.mockRejectedValueOnce(new ApiError('http', 'Unauthorized', 401));
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <CameraSourceSetupPanel
          embedded
          apiUrl="http://localhost"
          token="tok-live-expired"
          siteId={SITE_ID}
          camera={{
            id: CAM_ID,
            siteId: SITE_ID,
            name: 'North Gate',
            configurationVersion: 4,
            status: 'ACTIVE',
          }}
          setupKey={['compact-live-after-connect']}
          canWrite
          watchLiveHref={`/ppe?siteId=${SITE_ID}&cameraId=${CAM_ID}`}
          previewClient={previewClient}
          sessionScope="mgr-scope"
          isVisible
          onUnauthorized={onUnauthorized}
          client={{ hosts: async () => [RTSP_HOST], probe, apply }}
          browserUplinkClient={UNSUPPORTED_BROWSER_UPLINK}
        />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(onUnauthorized).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId('camera-source-live-preview')).toBeNull();
  });

  it('suppresses generated ZONE-UUID technical codes in CameraZonePolicyPanel while preserving short human codes', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const mockClient = {
      accessSetup: vi.fn().mockResolvedValue({
        canReviewAssignments: true,
        canGrantContractorZones: true,
        canGrantWorkerZones: false,
        zones: [{ id: ZONE_UUID_ID, name: 'Scaffold Level 3' }],
        workers: [],
        participations: [],
        contractorPermissions: [],
        assignments: [],
        workerPermissions: [],
      }),
    } as unknown as SmartSiteManagementClient;

    const generatedCodeZone: ZoneResponse = {
      id: ZONE_UUID_ID,
      siteId: SITE_ID,
      code: `ZONE-${ZONE_UUID_ID.toUpperCase()}`,
      name: 'Scaffold Level 3',
      type: 'RESTRICTED',
      restrictionPolicy: 'AUTHORIZATION_REQUIRED',
      requiredPpe: ['HARD_HAT'],
      configurationLocked: false,
      createdAt: new Date().toISOString(),
    };

    const view = render(
      <QueryClientProvider client={queryClient}>
        <CameraZonePolicyPanel
          client={mockClient}
          token="tok"
          siteId={SITE_ID}
          cameraId={CAM_ID}
          credentialNonce={1}
          zone={generatedCodeZone}
          disabled={false}
          onSaved={vi.fn()}
        />
      </QueryClientProvider>,
    );

    expect(screen.queryByTestId('camera-zone-scope-code')).toBeNull();
    const target = await screen.findByTestId('camera-zone-action-target');
    expect(target.textContent).toBe('Target: Scaffold Level 3');
    expect(target.textContent).not.toContain(ZONE_UUID_ID.toUpperCase());

    view.rerender(
      <QueryClientProvider client={queryClient}>
        <CameraZonePolicyPanel
          client={mockClient}
          token="tok"
          siteId={SITE_ID}
          cameraId={CAM_ID}
          credentialNonce={1}
          zone={{ ...generatedCodeZone, code: 'ZA-01' }}
          disabled={false}
          onSaved={vi.fn()}
        />
      </QueryClientProvider>,
    );
    expect(screen.getByTestId('camera-zone-scope-code').textContent).toBe('ZA-01');
  });

  it('keeps NORMALIZED_0_1, cameraExternalId, and sessionId inside closed technical details with >=44px mobile edit controls', async () => {
    const region: RegionResponse = {
      id: REGION_ID,
      cameraId: CAM_ID,
      zoneId: ZONE_UUID_ID,
      polygon: {
        coordinates: [
          [0.1, 0.1],
          [0.5, 0.1],
          [0.5, 0.5],
          [0.1, 0.5],
        ],
      },
      coordinateSpace: 'NORMALIZED_0_1',
      version: 2,
      isActive: true,
      createdAt: new Date().toISOString(),
    };

    const reference: CameraConfigurationReference = {
      schemaVersion: 1,
      purpose: 'REGION_CONFIGURATION',
      sourceKind: 'LIVE',
      siteId: SITE_ID,
      cameraId: CAM_ID,
      configurationVersion: 4,
      referenceExpiresAt: new Date(Date.now() + 240_000).toISOString(),
      frame: {
        cameraExternalId: 'edge-cam-north-01',
        sessionId: SESSION_ID,
        sequenceNumber: '1',
        capturedAt: new Date().toISOString(),
        width: 640,
        height: 360,
        imageDataUrl: FRAME_DATA_URL,
        imageSha256: 'a'.repeat(64),
      },
      issuedReference: {
        schemaVersion: '1.0.0',
        purpose: 'REGION_CONFIGURATION',
        sourceKind: 'LIVE',
        referenceId: '66666666-6666-4666-8666-666666666201',
        siteId: SITE_ID,
        cameraId: CAM_ID,
        sessionId: SESSION_ID,
        imageSha256: 'a'.repeat(64),
        width: 640,
        height: 360,
        capturedAt: new Date().toISOString(),
        issuedAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 240_000).toISOString(),
        configurationVersion: 4,
        viewRevision: 1,
      },
      image: new Image(),
    };

    render(
      <div>
        <CameraRegionReferenceStatusCard
          reference={reference}
          isExpired={false}
          expectedConfigurationVersion={4}
          isLoading={false}
          error={null}
          canRequest
          isDrawingActive={false}
          onRequestReference={vi.fn()}
        />
        <CameraRegionList
          selectedCameraId={CAM_ID}
          selectedZone={{ id: ZONE_UUID_ID, code: `ZONE-${ZONE_UUID_ID}`, name: 'Scaffold Level 3' }}
          isCameraBaseError={false}
          isLoadingCameras={false}
          allFetchedRegions={[region]}
          visibleLinkedRegions={[region]}
          regionServerTotal={1}
          isRegionsInitialLoading={false}
          regionError={null}
          isRegionBaseError={false}
          isTransientNextRegionError={false}
          isFetchingRegions={false}
          hasNextRegionPage={false}
          canStartDrawing
          isCurrentScopeActive={false}
          onStartEditingRegion={vi.fn()}
          onRetryInitialRegions={vi.fn()}
          onFetchNextRegions={vi.fn()}
        />
      </div>,
    );

    const refDetails = screen.getByTestId('reference-status-details') as HTMLDetailsElement;
    expect(refDetails.open).toBe(false);
    expect(refDetails.contains(screen.getByTestId('reference-captured-time'))).toBe(false);
    expect(refDetails.contains(screen.getByTestId('reference-provenance-summary'))).toBe(true);

    const regionTech = screen.getByTestId(
      `camera-region-list-tech-${REGION_ID}`,
    ) as HTMLDetailsElement;
    expect(regionTech.open).toBe(false);
    expect(regionTech.textContent).toContain('NORMALIZED_0_1');

    const editBtn = screen.getByRole('button', { name: 'Edit Geometry' });
    expect(editBtn.className).toContain('min-h-11');

    await i18n.changeLanguage('vi');
    expect(screen.getByRole('button', { name: 'Sửa vùng' })).toBeTruthy();
  });
});
