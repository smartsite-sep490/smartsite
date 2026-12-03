// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, type SmartSiteManagementClient, type ZoneResponse } from '@smartsite/api-client';
import type { CameraResponse } from '@smartsite/contracts';
import i18n, { LANGUAGE_STORAGE_KEY } from '../../i18n';
import { classifyRegionSaveConflict } from './region-save-conflict';
import type { CameraConfigurationReference } from './useCameraConfigurationReference';
import { ZonePpeCameraRegionDrawer } from './ZonePpeCameraRegionDrawer';

if (typeof globalThis.ResizeObserver !== 'function') {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}

const API_URL = 'https://api.smartsite.local';
const SITE_ID = '11111111-1111-4111-8111-111111111111';
const CAMERA_ID = '22222222-2222-4222-8222-222222222201';
const ZONE_ID = '33333333-3333-4333-8333-333333333301';
const REGION_ID = '77777777-7777-4777-8777-777777777701';

function makeCamera(configurationVersion = 1): CameraResponse {
  return {
    type: 'ZONE',
    gateId: null,
    id: CAMERA_ID,
    siteId: SITE_ID,
    code: 'CAM-RIV-01',
    name: 'Riverside Main Cam',
    externalId: '112',
    status: 'ACTIVE',
    configurationVersion,
    createdAt: '2026-12-01T00:00:00.000Z',
  };
}

const ZONE_1: ZoneResponse = {
  id: ZONE_ID,
  siteId: SITE_ID,
  code: 'ZONE-01',
  name: 'Crane Bay',
  type: 'HAZARDOUS',
  restrictionPolicy: 'NONE',
  requiredPpe: ['HARD_HAT', 'SAFETY_VEST'],
  configurationLocked: false,
  createdAt: '2026-12-01T00:00:00.000Z',
};

function makeFrozenReference(
  configurationVersion = 1,
  viewRevision = 2,
): CameraConfigurationReference {
  const expiresAt = new Date(Date.now() + 240_000).toISOString();
  const capturedIso = new Date(Date.parse(expiresAt) - 60_000).toISOString();
  const sessionId = '44444444-4444-4444-8444-444444444444';
  const imageSha256 = 'a'.repeat(64);
  const mockImage = new Image();
  Object.defineProperty(mockImage, 'naturalWidth', { value: 1280 });
  Object.defineProperty(mockImage, 'naturalHeight', { value: 720 });
  return {
    schemaVersion: 1,
    purpose: 'REGION_CONFIGURATION',
    sourceKind: 'LIVE',
    cameraId: CAMERA_ID,
    siteId: SITE_ID,
    configurationVersion,
    referenceExpiresAt: expiresAt,
    frame: {
      cameraExternalId: '112',
      sessionId,
      sequenceNumber: '1',
      capturedAt: capturedIso,
      width: 1280,
      height: 720,
      imageDataUrl:
        'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=',
      imageSha256,
    },
    issuedReference: {
      schemaVersion: '1.0.0',
      purpose: 'REGION_CONFIGURATION',
      sourceKind: 'LIVE',
      referenceId: '55555555-5555-4555-8555-555555555555',
      siteId: SITE_ID,
      cameraId: CAMERA_ID,
      sessionId,
      imageSha256,
      width: 1280,
      height: 720,
      capturedAt: capturedIso,
      issuedAt: capturedIso,
      expiresAt,
      configurationVersion,
      viewRevision,
    },
    image: mockImage,
  };
}

function makeConflictError(
  message: string,
  path = `/api/v1/sites/${SITE_ID}/cameras/${CAMERA_ID}/reference-regions`,
): ApiError {
  return new ApiError('http', message, 409, {
    success: false,
    statusCode: 409,
    code: 'CONFLICT',
    message,
    requestId: 'req-284',
    timestamp: '2026-12-03T11:00:00.000Z',
    path,
  });
}

function addFourPolygonPoints(): void {
  const xInput = screen.getByLabelText('Point X (0–1)');
  const yInput = screen.getByLabelText('Point Y (0–1)');
  const addBtn = screen.getByRole('button', { name: 'Add Point' });
  for (const [x, y] of [
    ['0.15', '0.20'],
    ['0.75', '0.20'],
    ['0.75', '0.80'],
    ['0.15', '0.80'],
  ] as const) {
    fireEvent.change(xInput, { target: { value: x } });
    fireEvent.change(yInput, { target: { value: y } });
    fireEvent.click(addBtn);
  }
}

async function confirmAndSave(): Promise<void> {
  fireEvent.click(
    within(screen.getByTestId('region-reference-view-consent')).getByRole('checkbox'),
  );
  const saveBtn = screen.getByRole('button', { name: 'Save Region' }) as HTMLButtonElement;
  await waitFor(() => expect(saveBtn.disabled).toBe(false));
  fireEvent.click(saveBtn);
}

describe('classifyRegionSaveConflict', () => {
  it('classifies all known backend 409 conflict categories and fails safe on unknown 409s', () => {
    expect(
      classifyRegionSaveConflict(makeConflictError('Configuration version changed'), false),
    ).toEqual({
      kind: 'VERSION_CONFLICT',
      errorKey: 'regionSetup.error.409',
      allowReferenceReload: true,
      shouldInvalidateQueries: true,
      shouldInvalidatePolicyQuery: false,
    });
    expect(
      classifyRegionSaveConflict(new ApiError('http', 'Configuration version conflict', 409), true),
    ).toEqual({
      kind: 'VERSION_CONFLICT',
      errorKey: 'regionSetup.error.409Edit',
      allowReferenceReload: true,
      shouldInvalidateQueries: true,
      shouldInvalidatePolicyQuery: false,
    });
    expect(
      classifyRegionSaveConflict(
        makeConflictError('Camera configuration reference is no longer valid'),
        false,
      ),
    ).toEqual({
      kind: 'REFERENCE_INVALID',
      errorKey: 'regionSetup.error.referenceInvalid',
      allowReferenceReload: true,
      shouldInvalidateQueries: true,
      shouldInvalidatePolicyQuery: false,
    });
    expect(
      classifyRegionSaveConflict(
        makeConflictError('Camera view changed while reading the image; retry with a fresh image'),
        false,
      ),
    ).toMatchObject({
      kind: 'REFERENCE_INVALID',
      errorKey: 'regionSetup.error.referenceInvalid',
      allowReferenceReload: true,
    });
    expect(
      classifyRegionSaveConflict(
        makeConflictError('  Zone policy history is unavailable  '),
        false,
      ),
    ).toEqual({
      kind: 'ZONE_POLICY_HISTORY_UNAVAILABLE',
      errorKey: 'regionSetup.error.zonePolicyHistoryUnavailable',
      allowReferenceReload: false,
      shouldInvalidateQueries: false,
      shouldInvalidatePolicyQuery: false,
    });
    expect(
      classifyRegionSaveConflict(
        makeConflictError('Camera requires policy configuration bundle v2'),
        false,
      ),
    ).toEqual({
      kind: 'PPE_POLICY_CONFLICT',
      errorKey: 'regionSetup.error.ppePolicyConflict',
      allowReferenceReload: false,
      shouldInvalidateQueries: true,
      shouldInvalidatePolicyQuery: true,
    });
    expect(
      classifyRegionSaveConflict(makeConflictError('Camera is inactive'), false),
    ).toMatchObject({
      kind: 'CAMERA_INACTIVE',
      errorKey: 'regionSetup.error.cameraChangedOrInactive',
      allowReferenceReload: false,
    });
    expect(
      classifyRegionSaveConflict(
        makeConflictError('Gate Cameras cannot have observation Regions'),
        false,
      ),
    ).toMatchObject({
      kind: 'GATE_CAMERA_UNSUPPORTED',
      errorKey: 'regionSetup.error.gateCameraUnsupported',
      allowReferenceReload: false,
    });
    expect(
      classifyRegionSaveConflict(
        makeConflictError('Camera has the maximum number of active regions'),
        false,
      ),
    ).toMatchObject({
      kind: 'MAX_ACTIVE_REGIONS',
      errorKey: 'regionSetup.error.maxActiveRegions',
      allowReferenceReload: false,
    });
    expect(
      classifyRegionSaveConflict(new ApiError('http', 'Something unexpected failed', 409), false),
    ).toEqual({
      kind: 'OTHER_CONFLICT',
      errorKey: 'regionSetup.error.409Generic',
      allowReferenceReload: false,
      shouldInvalidateQueries: false,
      shouldInvalidatePolicyQuery: false,
    });
    expect(classifyRegionSaveConflict(new ApiError('http', '', 409), true)).toMatchObject({
      kind: 'OTHER_CONFLICT',
      errorKey: 'regionSetup.error.409Generic',
      allowReferenceReload: false,
    });
  });
});

describe('ZonePpeCameraRegionDrawer 409 error classification & draft preservation', () => {
  beforeEach(async () => {
    window.localStorage.setItem(LANGUAGE_STORAGE_KEY, 'en');
    await i18n.changeLanguage('en');
  });

  afterEach(async () => {
    cleanup();
    await i18n.changeLanguage('en');
    vi.restoreAllMocks();
  });

  it('reproduces deploy #284: 409 "Zone policy history is unavailable" with configVersion=1/viewRevision=2 preserves 4 draft points, hides reload-v2 button, and guides Zone recovery (EN/VI)', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const camRegionsKey = [
      'ppe-monitoring',
      API_URL,
      'mgr-scope',
      1,
      SITE_ID,
      'cameras',
      CAMERA_ID,
      'regions',
    ];
    queryClient.setQueryData(camRegionsKey, []);
    const onRequestFreshReference = vi.fn();
    const onSaveSuccess = vi.fn();
    const camera = makeCamera(1);

    const mockClient = {
      getCamera: vi.fn().mockResolvedValue(camera),
      readSavedPpePolicy: vi.fn().mockResolvedValue({
        cameraId: CAMERA_ID,
        regionId: null,
        configurationVersion: 1,
        savedRevision: null,
        policy: null,
      }),
      createReferenceRegion: vi
        .fn()
        .mockRejectedValue(makeConflictError('Zone policy history is unavailable')),
    } as unknown as SmartSiteManagementClient;

    render(
      <QueryClientProvider client={queryClient}>
        <ZonePpeCameraRegionDrawer
          apiUrl={API_URL}
          client={mockClient}
          token="token-mgr"
          sessionScope="mgr-scope"
          credentialId={1}
          internalNonce={1}
          siteId={SITE_ID}
          selectedCamera={camera}
          selectedZone={ZONE_1}
          frozenReference={makeFrozenReference(1, 2)}
          candidateReference={null}
          lastSavedDraft={null}
          onRequestFreshReference={onRequestFreshReference}
          onAcceptCandidateReference={vi.fn()}
          onCancelCandidateReview={vi.fn()}
          onScopeRevoked={vi.fn()}
          onSaveSuccess={onSaveSuccess}
          onClose={vi.fn()}
        />
      </QueryClientProvider>,
    );

    await waitFor(() => expect(mockClient.readSavedPpePolicy).toHaveBeenCalledTimes(1));
    addFourPolygonPoints();
    expect(screen.getByText('Points: 4 / 32')).toBeTruthy();

    await confirmAndSave();

    const errorAlert = await screen.findByTestId('polygon-server-error');
    expect(errorAlert.getAttribute('data-conflict-kind')).toBe('ZONE_POLICY_HISTORY_UNAVAILABLE');
    expect(errorAlert.textContent).toMatch(/Zone policy history is unavailable/i);
    expect(errorAlert.textContent).toMatch(/polygon draft is preserved/i);
    expect(errorAlert.textContent).not.toMatch(/v2|updated first/i);

    expect(screen.queryByTestId('polygon-conflict-reload-reference')).toBeNull();
    expect(screen.queryByTestId('polygon-stale-revision-banner')).toBeNull();
    expect(screen.getByText('Points: 4 / 32')).toBeTruthy();
    expect(onRequestFreshReference).not.toHaveBeenCalled();
    expect(onSaveSuccess).not.toHaveBeenCalled();
    expect(queryClient.getQueryState(camRegionsKey)?.isInvalidated).toBe(false);

    await i18n.changeLanguage('vi');
    await waitFor(() => {
      const viAlert = screen.getByTestId('polygon-server-error');
      expect(viAlert.textContent).toMatch(/lịch sử chính sách của Khu vực/i);
      expect(viAlert.textContent).toMatch(/Bản nháp đa giác vẫn được giữ nguyên/i);
      expect(viAlert.textContent).not.toMatch(/phiên bản mới|v2/i);
    });
    expect(screen.queryByTestId('polygon-conflict-reload-reference')).toBeNull();
  });

  it('handles genuine "Configuration version changed" 409 without fabricating v2 when camera stays v1, then displays v2 once camera updates, and preserves 4 points', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const onRequestFreshReference = vi.fn();
    const cameraV1 = makeCamera(1);
    const cameraV2 = makeCamera(2);
    const frozenRef = makeFrozenReference(1, 2);

    const mockClient = {
      getCamera: vi.fn().mockResolvedValue(cameraV1),
      readSavedPpePolicy: vi.fn().mockResolvedValue({
        cameraId: CAMERA_ID,
        regionId: null,
        configurationVersion: 1,
        savedRevision: null,
        policy: null,
      }),
      createReferenceRegion: vi
        .fn()
        .mockRejectedValue(makeConflictError('Configuration version changed')),
    } as unknown as SmartSiteManagementClient;

    const { rerender } = render(
      <QueryClientProvider client={queryClient}>
        <ZonePpeCameraRegionDrawer
          apiUrl={API_URL}
          client={mockClient}
          token="token-mgr"
          sessionScope="mgr-scope"
          credentialId={1}
          internalNonce={1}
          siteId={SITE_ID}
          selectedCamera={cameraV1}
          selectedZone={ZONE_1}
          frozenReference={frozenRef}
          candidateReference={null}
          lastSavedDraft={null}
          onRequestFreshReference={onRequestFreshReference}
          onAcceptCandidateReference={vi.fn()}
          onCancelCandidateReview={vi.fn()}
          onScopeRevoked={vi.fn()}
          onSaveSuccess={vi.fn()}
          onClose={vi.fn()}
        />
      </QueryClientProvider>,
    );

    await waitFor(() => expect(mockClient.readSavedPpePolicy).toHaveBeenCalledTimes(1));
    addFourPolygonPoints();
    await confirmAndSave();

    const errorAlert = await screen.findByTestId('polygon-server-error');
    expect(errorAlert.getAttribute('data-conflict-kind')).toBe('VERSION_CONFLICT');
    const reloadBtnBeforeRefetch = screen.getByTestId('polygon-conflict-reload-reference');
    expect(reloadBtnBeforeRefetch.textContent).toBe('Load fresh reference image & keep draft');
    expect(reloadBtnBeforeRefetch.textContent).not.toContain('v2');
    expect(screen.getByText('Points: 4 / 32')).toBeTruthy();

    // Parent camera query finishes refetching and reveals server configurationVersion = 2
    rerender(
      <QueryClientProvider client={queryClient}>
        <ZonePpeCameraRegionDrawer
          apiUrl={API_URL}
          client={mockClient}
          token="token-mgr"
          sessionScope="mgr-scope"
          credentialId={1}
          internalNonce={1}
          siteId={SITE_ID}
          selectedCamera={cameraV2}
          selectedZone={ZONE_1}
          frozenReference={frozenRef}
          candidateReference={null}
          lastSavedDraft={null}
          onRequestFreshReference={onRequestFreshReference}
          onAcceptCandidateReference={vi.fn()}
          onCancelCandidateReview={vi.fn()}
          onScopeRevoked={vi.fn()}
          onSaveSuccess={vi.fn()}
          onClose={vi.fn()}
        />
      </QueryClientProvider>,
    );

    const reloadBtnAfterRefetch = screen.getByTestId('polygon-conflict-reload-reference');
    expect(reloadBtnAfterRefetch.textContent).toBe('Load latest reference (v2) & keep draft');
    fireEvent.click(reloadBtnAfterRefetch);
    expect(onRequestFreshReference).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Points: 4 / 32')).toBeTruthy();
  });

  it('uses edit-specific conflict copy in editing mode on version conflict', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const camera = makeCamera(2);
    const mockClient = {
      getCamera: vi.fn().mockResolvedValue(camera),
      updateReferencePolygon: vi
        .fn()
        .mockRejectedValue(makeConflictError('Configuration version changed')),
    } as unknown as SmartSiteManagementClient;

    render(
      <QueryClientProvider client={queryClient}>
        <ZonePpeCameraRegionDrawer
          apiUrl={API_URL}
          client={mockClient}
          token="token-mgr"
          sessionScope="mgr-scope"
          credentialId={1}
          internalNonce={1}
          siteId={SITE_ID}
          selectedCamera={camera}
          selectedZone={ZONE_1}
          frozenReference={makeFrozenReference(2, 2)}
          candidateReference={null}
          editingRegion={{
            id: REGION_ID,
            version: 1,
            expectedConfigurationVersion: 2,
            initialPoints: [
              [0.1, 0.1],
              [0.5, 0.1],
              [0.5, 0.5],
            ],
          }}
          lastSavedDraft={null}
          onRequestFreshReference={vi.fn()}
          onAcceptCandidateReference={vi.fn()}
          onCancelCandidateReview={vi.fn()}
          onScopeRevoked={vi.fn()}
          onSaveSuccess={vi.fn()}
          onClose={vi.fn()}
        />
      </QueryClientProvider>,
    );

    await confirmAndSave();

    const errorAlert = await screen.findByTestId('polygon-server-error');
    expect(errorAlert.getAttribute('data-conflict-kind')).toBe('VERSION_CONFLICT');
    expect(errorAlert.textContent).toMatch(/reopen this region from the latest revision/i);
    expect(screen.getByTestId('polygon-conflict-reload-reference').textContent).toBe(
      'Load fresh reference image & keep draft',
    );
  });

  it('handles 409 "Camera configuration reference is no longer valid" without fake v2 and allows loading a fresh reference', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const onRequestFreshReference = vi.fn();
    const camera = makeCamera(1);
    const mockClient = {
      getCamera: vi.fn().mockResolvedValue(camera),
      readSavedPpePolicy: vi.fn().mockResolvedValue({
        cameraId: CAMERA_ID,
        regionId: null,
        configurationVersion: 1,
        savedRevision: null,
        policy: null,
      }),
      createReferenceRegion: vi
        .fn()
        .mockRejectedValue(makeConflictError('Camera configuration reference is no longer valid')),
    } as unknown as SmartSiteManagementClient;

    render(
      <QueryClientProvider client={queryClient}>
        <ZonePpeCameraRegionDrawer
          apiUrl={API_URL}
          client={mockClient}
          token="token-mgr"
          sessionScope="mgr-scope"
          credentialId={1}
          internalNonce={1}
          siteId={SITE_ID}
          selectedCamera={camera}
          selectedZone={ZONE_1}
          frozenReference={makeFrozenReference(1, 2)}
          candidateReference={null}
          lastSavedDraft={null}
          onRequestFreshReference={onRequestFreshReference}
          onAcceptCandidateReference={vi.fn()}
          onCancelCandidateReview={vi.fn()}
          onScopeRevoked={vi.fn()}
          onSaveSuccess={vi.fn()}
          onClose={vi.fn()}
        />
      </QueryClientProvider>,
    );

    await waitFor(() => expect(mockClient.readSavedPpePolicy).toHaveBeenCalledTimes(1));
    addFourPolygonPoints();
    await confirmAndSave();

    const errorAlert = await screen.findByTestId('polygon-server-error');
    expect(errorAlert.getAttribute('data-conflict-kind')).toBe('REFERENCE_INVALID');
    expect(errorAlert.textContent).toMatch(/reference image is no longer valid/i);
    expect(errorAlert.textContent).not.toMatch(/v2|configuration was updated first/i);

    const reloadBtn = screen.getByTestId('polygon-conflict-reload-reference');
    expect(reloadBtn.textContent).toBe('Load fresh reference image & keep draft');
    fireEvent.click(reloadBtn);
    expect(onRequestFreshReference).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Points: 4 / 32')).toBeTruthy();
  });

  it('handles non-version 409 conflicts (PPE policy, max regions, unknown 409) without reload loop or fake v2 while preserving draft', async () => {
    for (const scenario of [
      {
        message: 'Camera requires policy configuration bundle v2',
        expectedKind: 'PPE_POLICY_CONFLICT',
        expectedText: /PPE policy configuration changed/i,
        expectPolicyInvalidated: true,
      },
      {
        message: 'Camera has the maximum number of active regions',
        expectedKind: 'MAX_ACTIVE_REGIONS',
        expectedText: /maximum number of active regions \(64\)/i,
        expectPolicyInvalidated: false,
      },
      {
        message: 'Unhandled future backend conflict',
        expectedKind: 'OTHER_CONFLICT',
        expectedText: /server state conflict/i,
        expectPolicyInvalidated: false,
      },
    ]) {
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const camera = makeCamera(1);
      const mockClient = {
        getCamera: vi.fn().mockResolvedValue(camera),
        readSavedPpePolicy: vi.fn().mockResolvedValue({
          cameraId: CAMERA_ID,
          regionId: null,
          configurationVersion: 1,
          savedRevision: null,
          policy: null,
        }),
        createReferenceRegion: vi.fn().mockRejectedValue(makeConflictError(scenario.message)),
      } as unknown as SmartSiteManagementClient;

      render(
        <QueryClientProvider client={queryClient}>
          <ZonePpeCameraRegionDrawer
            apiUrl={API_URL}
            client={mockClient}
            token="token-mgr"
            sessionScope="mgr-scope"
            credentialId={1}
            internalNonce={1}
            siteId={SITE_ID}
            selectedCamera={camera}
            selectedZone={ZONE_1}
            frozenReference={makeFrozenReference(1, 2)}
            candidateReference={null}
            lastSavedDraft={null}
            onRequestFreshReference={vi.fn()}
            onAcceptCandidateReference={vi.fn()}
            onCancelCandidateReview={vi.fn()}
            onScopeRevoked={vi.fn()}
            onSaveSuccess={vi.fn()}
            onClose={vi.fn()}
          />
        </QueryClientProvider>,
      );

      await waitFor(() => expect(mockClient.readSavedPpePolicy).toHaveBeenCalledTimes(1));
      addFourPolygonPoints();
      await confirmAndSave();

      const errorAlert = await screen.findByTestId('polygon-server-error');
      expect(errorAlert.getAttribute('data-conflict-kind')).toBe(scenario.expectedKind);
      expect(errorAlert.textContent).toMatch(scenario.expectedText);
      expect(screen.queryByTestId('polygon-conflict-reload-reference')).toBeNull();
      expect(screen.getByText('Points: 4 / 32')).toBeTruthy();
      await waitFor(() => {
        expect(mockClient.readSavedPpePolicy).toHaveBeenCalledTimes(
          scenario.expectPolicyInvalidated ? 2 : 1,
        );
      });

      cleanup();
    }
  });

  it('continues delegating 403 responses to onScopeRevoked', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const onScopeRevoked = vi.fn();
    const camera = makeCamera(1);
    const mockClient = {
      getCamera: vi.fn().mockResolvedValue(camera),
      readSavedPpePolicy: vi.fn().mockResolvedValue({
        cameraId: CAMERA_ID,
        regionId: null,
        configurationVersion: 1,
        savedRevision: null,
        policy: null,
      }),
      createReferenceRegion: vi.fn().mockRejectedValue(new ApiError('http', 'Forbidden', 403)),
    } as unknown as SmartSiteManagementClient;

    render(
      <QueryClientProvider client={queryClient}>
        <ZonePpeCameraRegionDrawer
          apiUrl={API_URL}
          client={mockClient}
          token="token-mgr"
          sessionScope="mgr-scope"
          credentialId={1}
          internalNonce={1}
          siteId={SITE_ID}
          selectedCamera={camera}
          selectedZone={ZONE_1}
          frozenReference={makeFrozenReference(1, 2)}
          candidateReference={null}
          lastSavedDraft={null}
          onRequestFreshReference={vi.fn()}
          onAcceptCandidateReference={vi.fn()}
          onCancelCandidateReview={vi.fn()}
          onScopeRevoked={onScopeRevoked}
          onSaveSuccess={vi.fn()}
          onClose={vi.fn()}
        />
      </QueryClientProvider>,
    );

    await waitFor(() => expect(mockClient.readSavedPpePolicy).toHaveBeenCalledTimes(1));
    addFourPolygonPoints();
    await confirmAndSave();

    await waitFor(() => expect(onScopeRevoked).toHaveBeenCalledWith(403));
  });
});
