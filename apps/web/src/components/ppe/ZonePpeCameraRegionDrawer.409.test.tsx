// @vitest-environment jsdom
import { useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, type SmartSiteManagementClient, type ZoneResponse } from '@smartsite/api-client';
import type { CameraResponse } from '@smartsite/contracts';
import i18n, { LANGUAGE_STORAGE_KEY } from '../../i18n';
import type { EditingRegionScope } from './cameraRegionReferenceUtils';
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

  it('blocks blind re-submit and updates readiness hint on 409 version/reference conflict until a fresh reference is reviewed (EN/VI)', async () => {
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
    const saveBtn = screen.getByRole('button', { name: 'Save Region' }) as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(true);
    expect(screen.queryByText(/Ready to save/i)).toBeNull();
    expect(screen.getByText(/review your preserved draft before saving again/i)).toBeTruthy();
    expect(screen.getByText('Points: 4 / 32')).toBeTruthy();
    expect(onRequestFreshReference).not.toHaveBeenCalled();
    expect(mockClient.createReferenceRegion).toHaveBeenCalledTimes(1);

    await i18n.changeLanguage('vi');
    await waitFor(() => {
      expect(screen.getByText(/rà soát bản nháp đã giữ trước khi lưu lại/i)).toBeTruthy();
    });
  });

  it('handles save timeout and HTTP 504 without auto-retry or draft loss, requiring explicit saved-status check before saving again (EN/VI)', async () => {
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
        .mockRejectedValue(new ApiError('timeout', 'Request timed out', 0)),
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
    await confirmAndSave();

    const errorAlert = await screen.findByTestId('polygon-server-error');
    expect(errorAlert.getAttribute('data-error-kind')).toBe('SAVE_TIMEOUT');
    expect(errorAlert.textContent).toMatch(/timed out/i);
    expect(errorAlert.textContent).toMatch(/may already be saved/i);
    expect(errorAlert.textContent).toMatch(/polygon draft is preserved/i);
    expect(errorAlert.textContent).toMatch(
      /not retried automatically|nothing was retried automatically/i,
    );
    expect(screen.getByText('Points: 4 / 32')).toBeTruthy();

    // Save button stays disabled until user explicitly checks saved status; no automatic retry or invalidation
    const saveBtn = screen.getByRole('button', { name: 'Save Region' }) as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(true);
    expect(screen.queryByText(/Ready to save/i)).toBeNull();
    expect(mockClient.createReferenceRegion).toHaveBeenCalledTimes(1);
    expect(onRequestFreshReference).not.toHaveBeenCalled();
    expect(onSaveSuccess).not.toHaveBeenCalled();
    expect(queryClient.getQueryState(camRegionsKey)?.isInvalidated).toBe(false);

    // Vietnamese parity before clicking check saved status
    await i18n.changeLanguage('vi');
    await waitFor(() => {
      const viAlert = screen.getByTestId('polygon-server-error');
      expect(viAlert.textContent).toMatch(/quá thời gian chờ/i);
      expect(viAlert.textContent).toMatch(/Bản nháp đa giác vẫn được giữ nguyên/i);
      expect(viAlert.textContent).toMatch(/không tự thử lại/i);
    });
    expect(screen.getByTestId('polygon-timeout-check-saved').textContent).toMatch(
      /Kiểm tra trạng thái đã lưu/i,
    );

    await i18n.changeLanguage('en');

    // Manual read-only check invalidates saved queries, preserves draft, never retries write automatically
    const checkBtn = screen.getByTestId('polygon-timeout-check-saved');
    vi.mocked(mockClient.getCamera).mockRejectedValueOnce(new ApiError('http', 'Unavailable', 503));
    fireEvent.click(checkBtn);
    await screen.findByTestId('polygon-timeout-check-failed');
    expect(saveBtn.disabled).toBe(true);
    expect(screen.queryByTestId('polygon-timeout-checked-note')).toBeNull();
    fireEvent.click(checkBtn);
    await waitFor(() => {
      expect(queryClient.getQueryState(camRegionsKey)?.isInvalidated).toBe(true);
    });
    expect((await screen.findByTestId('polygon-timeout-checked-note')).textContent).toMatch(
      /without overwriting your draft/i,
    );
    expect(screen.getByText('Points: 4 / 32')).toBeTruthy();
    expect(mockClient.createReferenceRegion).toHaveBeenCalledTimes(1);
    expect(saveBtn.disabled).toBe(false);

    // Edit mode HTTP 504 also classifies as SAVE_TIMEOUT and preserves draft without auto-overwrite
    cleanup();
    const editQueryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const editCamera = makeCamera(2);
    const editClient = {
      getCamera: vi.fn().mockResolvedValue(editCamera),
      updateReferencePolygon: vi
        .fn()
        .mockRejectedValue(new ApiError('http', 'Gateway Timeout', 504)),
    } as unknown as SmartSiteManagementClient;

    render(
      <QueryClientProvider client={editQueryClient}>
        <ZonePpeCameraRegionDrawer
          apiUrl={API_URL}
          client={editClient}
          token="token-mgr"
          sessionScope="mgr-scope"
          credentialId={1}
          internalNonce={1}
          siteId={SITE_ID}
          selectedCamera={editCamera}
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
    const editAlert = await screen.findByTestId('polygon-server-error');
    expect(editAlert.getAttribute('data-error-kind')).toBe('SAVE_TIMEOUT');
    expect(editAlert.textContent).toMatch(/geometry update may already be saved/i);
    expect(editAlert.textContent).toMatch(/nothing was retried or overwritten automatically/i);
    expect(editClient.updateReferencePolygon).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Points: 3 / 32')).toBeTruthy();
  });

  function renderEditConflict() {
    const onDraftStateChange = vi.fn();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const updateReferencePolygon = vi
      .fn()
      .mockRejectedValueOnce(makeConflictError('Configuration version changed'));
    const mockClient = {
      getCamera: vi.fn().mockResolvedValueOnce(makeCamera(2)).mockResolvedValueOnce(makeCamera(3)),
      updateReferencePolygon,
    } as unknown as SmartSiteManagementClient;

    const initialRef = makeFrozenReference(2, 2);
    const freshRef = makeFrozenReference(3, 3);

    function EditConflictHarness() {
      const [camera, setCamera] = useState<CameraResponse>(() => makeCamera(2));
      const [frozenRef, setFrozenRef] = useState<CameraConfigurationReference>(initialRef);
      const [candidateRef, setCandidateRef] = useState<CameraConfigurationReference | null>(null);
      const [editingRegion, setEditingRegion] = useState<EditingRegionScope>({
        id: REGION_ID,
        version: 1,
        expectedConfigurationVersion: 2,
        initialPoints: [
          [0.1, 0.1],
          [0.5, 0.1],
          [0.5, 0.5],
        ],
      });

      return (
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
            frozenReference={frozenRef}
            candidateReference={candidateRef}
            editingRegion={editingRegion}
            lastSavedDraft={null}
            onDraftStateChange={onDraftStateChange}
            onRequestFreshReference={() => {
              setCamera(makeCamera(3));
              setCandidateRef(freshRef);
            }}
            onAcceptCandidateReference={(candidate) => {
              setFrozenRef(candidate);
              setCandidateRef(null);
              setEditingRegion((prev) => ({
                ...prev,
                draftBaseVersion: prev.draftBaseVersion ?? prev.version,
                version: 2,
                expectedConfigurationVersion: candidate.configurationVersion,
              }));
            }}
            onCancelCandidateReview={() => setCandidateRef(null)}
            onScopeRevoked={vi.fn()}
            onSaveSuccess={vi.fn()}
            onClose={vi.fn()}
          />
        </QueryClientProvider>
      );
    }

    const view = render(<EditConflictHarness />);
    return {
      updateReferencePolygon,
      freshRef,
      onDraftStateChange,
      rerender: () => view.rerender(<EditConflictHarness />),
    };
  }

  it('asks before Escape discards revalidation consent even without a vertex change', async () => {
    renderEditConflict();
    const checkbox = within(screen.getByTestId('region-reference-view-consent')).getByRole(
      'checkbox',
    );
    checkbox.focus();
    fireEvent.click(checkbox);
    fireEvent.keyDown(checkbox, { key: 'Escape' });
    const keep = screen.getByRole('button', { name: /keep editing/i });
    expect(document.activeElement).toBe(keep);
    fireEvent.keyDown(keep, { key: 'Escape' });
    expect(screen.queryByRole('button', { name: /keep editing/i })).toBeNull();
    expect(document.activeElement).toBe(checkbox);
    expect((checkbox as HTMLInputElement).checked).toBe(true);
  });

  it('returns focus to the conflict after keeping the current reference', async () => {
    renderEditConflict();
    await confirmAndSave();
    const reload = await screen.findByTestId('polygon-conflict-reload-reference');
    reload.focus();
    fireEvent.click(reload);
    const keep = await screen.findByRole('button', { name: 'Keep current reference' });
    keep.focus();
    fireEvent.click(keep);
    expect(document.activeElement).toBe(screen.getByTestId('polygon-server-error'));
  });

  it('releases an unchanged polygon after the replacement reference expires', async () => {
    const { freshRef, onDraftStateChange, rerender } = renderEditConflict();
    await confirmAndSave();
    const reload = await screen.findByTestId('polygon-conflict-reload-reference');
    reload.focus();
    fireEvent.click(reload);
    const accept = await screen.findByRole('button', { name: 'Use new reference' });
    expect(document.activeElement).toBe(accept.closest('[role=region]'));
    accept.focus();
    fireEvent.click(accept);
    expect(document.activeElement).toBe(
      screen.getByTestId('polygon-post-conflict-reconfirm-notice'),
    );
    expect(onDraftStateChange).toHaveBeenLastCalledWith({ dirty: true, saving: false });
    const clock = vi
      .spyOn(Date, 'now')
      .mockReturnValue(Date.parse(freshRef.referenceExpiresAt) + 1000);
    try {
      rerender();
      expect(screen.queryByTestId('polygon-post-conflict-reconfirm-notice')).toBeNull();
      expect(onDraftStateChange).toHaveBeenLastCalledWith({ dirty: false, saving: false });
    } finally {
      clock.mockRestore();
    }
  });

  it('clearly shows retained edit draft and reconfirmation requirement after accepting a fresh reference following 409 (EN/VI)', async () => {
    const { updateReferencePolygon, freshRef } = renderEditConflict();
    // Add a 4th point so the edited draft differs from initialPoints
    fireEvent.change(screen.getByLabelText('Point X (0–1)'), { target: { value: '0.1' } });
    fireEvent.change(screen.getByLabelText('Point Y (0–1)'), { target: { value: '0.5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add Point' }));
    expect(screen.getByText('Points: 4 / 32')).toBeTruthy();

    await confirmAndSave();

    const errorAlert = await screen.findByTestId('polygon-server-error');
    expect(errorAlert.getAttribute('data-conflict-kind')).toBe('VERSION_CONFLICT');
    fireEvent.click(screen.getByTestId('polygon-conflict-reload-reference'));

    fireEvent.click(await screen.findByRole('button', { name: 'Use new reference' }));

    // Draft is preserved, consent was cleared, save remains disabled, and EN notice + readiness explain reconfirmation
    expect(screen.getByText('Points: 4 / 32')).toBeTruthy();
    const consentCheckbox = within(screen.getByTestId('region-reference-view-consent')).getByRole(
      'checkbox',
    ) as HTMLInputElement;
    expect(consentCheckbox.checked).toBe(false);
    const saveBtn = screen.getByRole('button', { name: 'Save Region' }) as HTMLButtonElement;
    expect(saveBtn.disabled).toBe(true);
    expect(updateReferencePolygon).toHaveBeenCalledTimes(1);

    const enNotice = screen.getByTestId('polygon-post-conflict-reconfirm-notice');
    expect(enNotice.getAttribute('role')).toBe('status');
    expect(enNotice.textContent).toMatch(/v3/i);
    expect(enNotice.textContent).toMatch(/edited draft retained|unsaved polygon edits are kept/i);
    expect(enNotice.textContent).toMatch(/not been saved yet/i);
    expect(enNotice.textContent).toMatch(/reconfirm the checkbox below/i);
    expect(screen.getByTestId('polygon-save-readiness').textContent).toMatch(
      /retained on v3.*reconfirm/i,
    );

    // Vietnamese parity while waiting for reconfirmation
    await i18n.changeLanguage('vi');
    await waitFor(() => {
      const viNotice = screen.getByTestId('polygon-post-conflict-reconfirm-notice');
      expect(viNotice.textContent).toMatch(/v3/i);
      expect(viNotice.textContent).toMatch(/bản nháp đang sửa.*giữ/i);
      expect(viNotice.textContent).toMatch(/chưa được lưu/i);
      expect(viNotice.textContent).toMatch(/xác nhận lại/i);
    });
    expect(screen.getByTestId('polygon-save-readiness').textContent).toMatch(/v3.*xác nhận lại/i);

    // Once user reconfirms on v3, notice clears and Save Region becomes enabled
    await i18n.changeLanguage('en');
    fireEvent.click(consentCheckbox);
    await waitFor(() => expect(saveBtn.disabled).toBe(false));
    expect(screen.queryByTestId('polygon-post-conflict-reconfirm-notice')).toBeNull();
    expect(screen.getByTestId('polygon-save-readiness').textContent).toMatch(/Ready to save/i);

    // A second concurrent edit must use the new version and the original
    // four points, then block retries again if the server rejects it.
    updateReferencePolygon.mockRejectedValueOnce(
      makeConflictError('Configuration version changed'),
    );
    fireEvent.click(saveBtn);
    await screen.findByTestId('polygon-server-error');
    expect(updateReferencePolygon).toHaveBeenCalledTimes(2);
    const retry = updateReferencePolygon.mock.calls[1]!;
    expect(retry.slice(1, 4)).toEqual([SITE_ID, makeCamera(3).id, REGION_ID]);
    expect(retry[4]).toMatchObject({
      expectedConfigurationVersion: 3,
      referenceId: freshRef.issuedReference.referenceId,
      viewRevision: freshRef.issuedReference.viewRevision,
      confirmReferenceView: true,
      polygon: {
        coordinates: [
          [0.1, 0.1],
          [0.5, 0.1],
          [0.5, 0.5],
          [0.1, 0.5],
        ],
      },
    });
    expect(saveBtn.disabled).toBe(true);
    expect(screen.getByText('Points: 4 / 32')).toBeTruthy();
  });

  it('does not show post-conflict reconfirmation notice after a routine non-conflict reference refresh in edit mode', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const mockClient = {
      getCamera: vi.fn().mockResolvedValue(makeCamera(3)),
      updateReferencePolygon: vi.fn(),
    } as unknown as SmartSiteManagementClient;

    const initialRef = makeFrozenReference(2, 2);
    const freshRef = makeFrozenReference(3, 3);

    function RoutineRefreshHarness() {
      const [camera, setCamera] = useState<CameraResponse>(() => makeCamera(2));
      const [frozenRef, setFrozenRef] = useState<CameraConfigurationReference>(initialRef);
      const [candidateRef, setCandidateRef] = useState<CameraConfigurationReference | null>(
        freshRef,
      );
      const [editingRegion, setEditingRegion] = useState<EditingRegionScope>({
        id: REGION_ID,
        version: 1,
        expectedConfigurationVersion: 2,
        initialPoints: [
          [0.1, 0.1],
          [0.5, 0.1],
          [0.5, 0.5],
        ],
      });

      return (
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
            frozenReference={frozenRef}
            candidateReference={candidateRef}
            editingRegion={editingRegion}
            lastSavedDraft={null}
            onRequestFreshReference={vi.fn()}
            onAcceptCandidateReference={(candidate) => {
              setCamera(makeCamera(3));
              setFrozenRef(candidate);
              setCandidateRef(null);
              setEditingRegion((prev) => ({
                ...prev,
                draftBaseVersion: prev.draftBaseVersion ?? prev.version,
                version: 2,
                expectedConfigurationVersion: candidate.configurationVersion,
              }));
            }}
            onCancelCandidateReview={() => setCandidateRef(null)}
            onScopeRevoked={vi.fn()}
            onSaveSuccess={vi.fn()}
            onClose={vi.fn()}
          />
        </QueryClientProvider>
      );
    }

    render(<RoutineRefreshHarness />);
    fireEvent.click(await screen.findByRole('button', { name: 'Use new reference' }));

    expect(screen.queryByTestId('polygon-post-conflict-reconfirm-notice')).toBeNull();
    expect(screen.getByTestId('polygon-save-readiness').textContent).toMatch(
      /Confirm the reference-image checkbox above/i,
    );
  });

  it('moves keyboard focus to the server error alert on 409 conflict and SAVE_TIMEOUT transitions without dropping focus or vertices', async () => {
    // Case A: 409 conflict focuses polygon-server-error and does not steal focus back on language change
    const queryClientA = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const clientA = {
      getCamera: vi.fn().mockResolvedValue(makeCamera(1)),
      readSavedPpePolicy: vi.fn().mockResolvedValue({
        cameraId: CAMERA_ID,
        regionId: null,
        configurationVersion: 1,
        savedRevision: null,
        policy: null,
      }),
      createReferenceRegion: vi
        .fn()
        .mockRejectedValueOnce(makeConflictError('Configuration version changed')),
    } as unknown as SmartSiteManagementClient;

    render(
      <QueryClientProvider client={queryClientA}>
        <ZonePpeCameraRegionDrawer
          apiUrl={API_URL}
          client={clientA}
          token="token-mgr"
          sessionScope="mgr-scope"
          credentialId={1}
          internalNonce={1}
          siteId={SITE_ID}
          selectedCamera={makeCamera(1)}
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

    await waitFor(() => expect(clientA.readSavedPpePolicy).toHaveBeenCalledTimes(1));
    addFourPolygonPoints();
    await confirmAndSave();

    const conflictAlert = await screen.findByTestId('polygon-server-error');
    expect(conflictAlert.getAttribute('tabindex')).toBe('-1');
    await waitFor(() => expect(document.activeElement).toBe(conflictAlert));
    expect(screen.getByText('Points: 4 / 32')).toBeTruthy();

    // Moving focus to the Reload button and switching language must NOT steal focus back to the alert
    const reloadBtn = screen.getByTestId('polygon-conflict-reload-reference');
    reloadBtn.focus();
    expect(document.activeElement).toBe(reloadBtn);
    await i18n.changeLanguage('vi');
    expect(document.activeElement).toBe(reloadBtn);

    // Case B: SAVE_TIMEOUT focuses alert, then Check saved status finding v2 keeps focus on the 409 alert
    cleanup();
    await i18n.changeLanguage('en');
    const queryClientB = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const clientB = {
      getCamera: vi.fn().mockResolvedValueOnce(makeCamera(1)).mockResolvedValueOnce(makeCamera(2)),
      readSavedPpePolicy: vi.fn().mockResolvedValue({
        cameraId: CAMERA_ID,
        regionId: null,
        configurationVersion: 1,
        savedRevision: null,
        policy: null,
      }),
      createReferenceRegion: vi
        .fn()
        .mockRejectedValueOnce(new ApiError('timeout', 'Request timed out')),
    } as unknown as SmartSiteManagementClient;

    render(
      <QueryClientProvider client={queryClientB}>
        <ZonePpeCameraRegionDrawer
          apiUrl={API_URL}
          client={clientB}
          token="token-mgr"
          sessionScope="mgr-scope"
          credentialId={1}
          internalNonce={1}
          siteId={SITE_ID}
          selectedCamera={makeCamera(1)}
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

    await waitFor(() => expect(clientB.readSavedPpePolicy).toHaveBeenCalledTimes(1));
    addFourPolygonPoints();
    await confirmAndSave();

    const timeoutAlert = await screen.findByTestId('polygon-server-error');
    expect(timeoutAlert.getAttribute('data-error-kind')).toBe('SAVE_TIMEOUT');
    expect(timeoutAlert.getAttribute('tabindex')).toBe('-1');
    await waitFor(() => expect(document.activeElement).toBe(timeoutAlert));
    expect(screen.getByText('Points: 4 / 32')).toBeTruthy();

    const checkSavedBtn = screen.getByTestId('polygon-timeout-check-saved');
    checkSavedBtn.focus();
    fireEvent.click(checkSavedBtn);

    await waitFor(() =>
      expect(screen.getByTestId('polygon-server-error').getAttribute('data-conflict-kind')).toBe(
        'VERSION_CONFLICT',
      ),
    );
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByTestId('polygon-server-error')),
    );
    expect(screen.getByTestId('polygon-conflict-reload-reference')).toBeTruthy();
    expect(screen.getByText('Points: 4 / 32')).toBeTruthy();

    // Case C: SAVE_TIMEOUT -> Check saved status confirms unchanged v1 (button unmounts) -> focus returns to alert, not body
    cleanup();
    const queryClientC = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const clientC = {
      getCamera: vi.fn().mockResolvedValue(makeCamera(1)),
      readSavedPpePolicy: vi.fn().mockResolvedValue({
        cameraId: CAMERA_ID,
        regionId: null,
        configurationVersion: 1,
        savedRevision: null,
        policy: null,
      }),
      createReferenceRegion: vi
        .fn()
        .mockRejectedValueOnce(new ApiError('timeout', 'Request timed out')),
    } as unknown as SmartSiteManagementClient;

    render(
      <QueryClientProvider client={queryClientC}>
        <ZonePpeCameraRegionDrawer
          apiUrl={API_URL}
          client={clientC}
          token="token-mgr"
          sessionScope="mgr-scope"
          credentialId={1}
          internalNonce={1}
          siteId={SITE_ID}
          selectedCamera={makeCamera(1)}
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

    await waitFor(() => expect(clientC.readSavedPpePolicy).toHaveBeenCalledTimes(1));
    addFourPolygonPoints();
    await confirmAndSave();

    const checkBtnC = await screen.findByTestId('polygon-timeout-check-saved');
    checkBtnC.focus();
    fireEvent.click(checkBtnC);

    await screen.findByTestId('polygon-timeout-checked-note');
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByTestId('polygon-server-error')),
    );
    expect(screen.getByText('Points: 4 / 32')).toBeTruthy();
  });

  it('avoids duplicate stale-revision readiness warnings in the inspector when creating a region on a stale reference while preserving vertices', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const mockClient = {
      getCamera: vi.fn().mockResolvedValue(makeCamera(2)),
      readSavedPpePolicy: vi.fn().mockResolvedValue({
        cameraId: CAMERA_ID,
        regionId: null,
        configurationVersion: 2,
        savedRevision: 2,
        policy: { mode: 'EXPLICIT' as const, requiredPpe: ['HARD_HAT' as const] },
      }),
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
          selectedCamera={makeCamera(2)}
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
    expect(screen.getByText('Points: 4 / 32')).toBeTruthy();

    const inspector = document.querySelector(
      '[data-tour-anchor="polygon-frozen-reference"]',
    ) as HTMLElement;
    expect(inspector).not.toBeNull();
    expect(within(inspector).getByTestId('polygon-stale-revision-banner')).toBeTruthy();
    expect(
      within(inspector).getAllByText(/Reference image is on v1 while camera is on v2/i),
    ).toHaveLength(1);
    expect(within(inspector).queryByRole('alert')).toBeNull();
    expect(
      (screen.getByRole('button', { name: 'Save Region' }) as HTMLButtonElement).disabled,
    ).toBe(true);

    // Vietnamese parity: still exactly one stale-revision warning in the inspector
    await i18n.changeLanguage('vi');
    await waitFor(() => {
      expect(
        within(inspector).getAllByText(/Ảnh tham chiếu đang ở v1 trong khi camera đã ở v2/i),
      ).toHaveLength(1);
    });
    expect(screen.getByText('Số điểm: 4 / 32')).toBeTruthy();

    // Without onRequestFreshReference, the fallback policy stale alert still renders once
    await i18n.changeLanguage('en');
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
          selectedCamera={makeCamera(2)}
          selectedZone={ZONE_1}
          frozenReference={makeFrozenReference(1, 2)}
          candidateReference={null}
          lastSavedDraft={null}
          onAcceptCandidateReference={vi.fn()}
          onCancelCandidateReview={vi.fn()}
          onScopeRevoked={vi.fn()}
          onSaveSuccess={vi.fn()}
          onClose={vi.fn()}
        />
      </QueryClientProvider>,
    );

    expect(within(inspector).queryByTestId('polygon-stale-revision-banner')).toBeNull();
    expect(
      within(inspector).getAllByText(/Reference image is on v1 while camera is on v2/i),
    ).toHaveLength(1);
    expect(within(inspector).getByRole('alert')).toBeTruthy();
    expect(screen.getByText('Points: 4 / 32')).toBeTruthy();
  });

  it('retains edited polygon vertices on network loss, requires explicit saved-status check before retrying, and prevents duplicate submits when server already committed (EN/VI)', async () => {
    const initialPoints: [number, number][] = [
      [0.1, 0.1],
      [0.5, 0.1],
      [0.5, 0.5],
    ];
    const editedPoints: [number, number][] = [...initialPoints, [0.1, 0.5]];
    const frozenRefV2 = makeFrozenReference(2, 2);

    // Scenario 1: Network drops during polygon edit save, check fails while offline, then succeeds when uncommitted -> single clean retry succeeds
    const queryClient1 = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const onSaveSuccess1 = vi.fn();
    const updateReferencePolygon1 = vi
      .fn()
      .mockRejectedValueOnce(new ApiError('network', 'Could not connect to the backend.'))
      .mockImplementationOnce(async (_tok, _site, _cam, _reg, command) => ({
        configurationVersion: 3,
        region: {
          id: REGION_ID,
          cameraId: CAMERA_ID,
          zoneId: ZONE_ID,
          polygon: command.polygon,
          coordinateSpace: 'NORMALIZED_0_1',
          version: 2,
          isActive: true,
          createdAt: '2026-12-01T00:00:00.000Z',
          geometryConfirmation: {
            status: 'MANUALLY_CONFIRMED',
            referenceId: command.referenceId,
            viewRevision: command.viewRevision,
            confirmedByUserId: '99999999-9999-4999-8999-999999999999',
            confirmedAt: '2026-12-15T09:00:00.000Z',
          },
        },
      }));
    const client1 = {
      getCamera: vi
        .fn()
        // Preflight for 1st save
        .mockResolvedValueOnce(makeCamera(2))
        // 1st Check saved status while still offline
        .mockRejectedValueOnce(new ApiError('network', 'Offline'))
        // 2nd Check saved status after reconnect (still v2 -> not committed)
        .mockResolvedValueOnce(makeCamera(2))
        // Preflight for verified retry save
        .mockResolvedValueOnce(makeCamera(2)),
      updateReferencePolygon: updateReferencePolygon1,
    } as unknown as SmartSiteManagementClient;

    render(
      <QueryClientProvider client={queryClient1}>
        <ZonePpeCameraRegionDrawer
          apiUrl={API_URL}
          client={client1}
          token="token-mgr"
          sessionScope="mgr-scope"
          credentialId={1}
          internalNonce={1}
          siteId={SITE_ID}
          selectedCamera={makeCamera(2)}
          selectedZone={ZONE_1}
          frozenReference={frozenRefV2}
          candidateReference={null}
          editingRegion={{
            id: REGION_ID,
            version: 1,
            expectedConfigurationVersion: 2,
            initialPoints,
          }}
          lastSavedDraft={null}
          onRequestFreshReference={vi.fn()}
          onAcceptCandidateReference={vi.fn()}
          onCancelCandidateReview={vi.fn()}
          onScopeRevoked={vi.fn()}
          onSaveSuccess={onSaveSuccess1}
          onClose={vi.fn()}
        />
      </QueryClientProvider>,
    );

    fireEvent.change(screen.getByLabelText('Point X (0–1)'), { target: { value: '0.1' } });
    fireEvent.change(screen.getByLabelText('Point Y (0–1)'), { target: { value: '0.5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add Point' }));
    expect(screen.getByText('Points: 4 / 32')).toBeTruthy();

    await confirmAndSave();

    const networkAlert = await screen.findByTestId('polygon-server-error');
    expect(networkAlert.getAttribute('data-error-kind')).toBe('SAVE_NETWORK_LOST');
    expect(networkAlert.getAttribute('tabindex')).toBe('-1');
    expect(networkAlert.textContent).toMatch(/Connection lost/i);
    expect(networkAlert.textContent).toMatch(/draft is preserved/i);
    await waitFor(() => expect(document.activeElement).toBe(networkAlert));

    const saveBtn1 = screen.getByRole('button', { name: 'Save Region' }) as HTMLButtonElement;
    expect(saveBtn1.disabled).toBe(true);
    expect(screen.getByTestId('polygon-save-readiness').textContent).toMatch(/Connection lost/i);
    fireEvent.click(saveBtn1);
    expect(updateReferencePolygon1).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Points: 4 / 32')).toBeTruthy();

    // Vietnamese copy parity while blocked on network loss
    await i18n.changeLanguage('vi');
    await waitFor(() => {
      const viAlert = screen.getByTestId('polygon-server-error');
      expect(viAlert.textContent).toMatch(/Mất kết nối mạng/i);
      expect(screen.getByTestId('polygon-save-readiness').textContent).toMatch(/Mất kết nối mạng/i);
      expect(screen.getByTestId('polygon-timeout-check-saved').textContent).toMatch(
        /Kiểm tra trạng thái đã lưu/i,
      );
    });
    expect(screen.getByText('Số điểm: 4 / 32')).toBeTruthy();

    // Still offline when checking saved status -> keeps Save locked and retains all 4 vertices
    await i18n.changeLanguage('en');
    fireEvent.click(await screen.findByTestId('polygon-timeout-check-saved'));
    await screen.findByTestId('polygon-timeout-check-failed');
    expect(saveBtn1.disabled).toBe(true);
    expect(screen.getByText('Points: 4 / 32')).toBeTruthy();

    // Reconnected & verified unchanged v2 -> unlocks Save and submits retained 4 vertices cleanly
    fireEvent.click(screen.getByTestId('polygon-timeout-check-saved'));
    await screen.findByTestId('polygon-timeout-checked-note');
    await waitFor(() => expect(saveBtn1.disabled).toBe(false));
    expect(screen.getByText('Points: 4 / 32')).toBeTruthy();

    fireEvent.click(saveBtn1);
    await waitFor(() => expect(updateReferencePolygon1).toHaveBeenCalledTimes(2));
    expect(updateReferencePolygon1.mock.calls[1]?.[4]).toMatchObject({
      expectedConfigurationVersion: 2,
      polygon: { coordinates: editedPoints },
    });
    await waitFor(() => expect(onSaveSuccess1).toHaveBeenCalledTimes(1));

    // Scenario 2: Network dropped AFTER server committed v2 -> v3 -> Check saved status blocks duplicate submit and prompts v3 reload
    cleanup();
    const queryClient2 = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const updateReferencePolygon2 = vi
      .fn()
      .mockRejectedValueOnce(new ApiError('network', 'Connection reset by peer'));
    const client2 = {
      getCamera: vi.fn().mockResolvedValueOnce(makeCamera(2)).mockResolvedValueOnce(makeCamera(3)),
      updateReferencePolygon: updateReferencePolygon2,
    } as unknown as SmartSiteManagementClient;

    render(
      <QueryClientProvider client={queryClient2}>
        <ZonePpeCameraRegionDrawer
          apiUrl={API_URL}
          client={client2}
          token="token-mgr"
          sessionScope="mgr-scope"
          credentialId={1}
          internalNonce={1}
          siteId={SITE_ID}
          selectedCamera={makeCamera(2)}
          selectedZone={ZONE_1}
          frozenReference={frozenRefV2}
          candidateReference={null}
          editingRegion={{
            id: REGION_ID,
            version: 1,
            expectedConfigurationVersion: 2,
            initialPoints,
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

    fireEvent.change(screen.getByLabelText('Point X (0–1)'), { target: { value: '0.1' } });
    fireEvent.change(screen.getByLabelText('Point Y (0–1)'), { target: { value: '0.5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add Point' }));
    await confirmAndSave();

    await screen.findByTestId('polygon-timeout-check-saved');
    fireEvent.click(screen.getByTestId('polygon-timeout-check-saved'));

    await waitFor(() =>
      expect(screen.getByTestId('polygon-server-error').getAttribute('data-conflict-kind')).toBe(
        'VERSION_CONFLICT',
      ),
    );
    const saveBtn2 = screen.getByRole('button', { name: 'Save Region' }) as HTMLButtonElement;
    expect(saveBtn2.disabled).toBe(true);
    expect(screen.getByTestId('polygon-conflict-reload-reference')).toBeTruthy();
    expect(updateReferencePolygon2).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Points: 4 / 32')).toBeTruthy();
  });

  it('prevents accidental duplicate submits on rapid double-click of Save Region during polygon editing', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const deferredWrite: { reject: ((error: Error) => void) | null } = { reject: null };
    const updateReferencePolygon = vi.fn().mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          deferredWrite.reject = reject;
        }),
    );
    const getCamera = vi.fn().mockResolvedValue(makeCamera(2));
    const mockClient = {
      getCamera,
      updateReferencePolygon,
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
          selectedCamera={makeCamera(2)}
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

    fireEvent.change(screen.getByLabelText('Point X (0–1)'), { target: { value: '0.1' } });
    fireEvent.change(screen.getByLabelText('Point Y (0–1)'), { target: { value: '0.5' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add Point' }));
    fireEvent.click(
      within(screen.getByTestId('region-reference-view-consent')).getByRole('checkbox'),
    );

    const saveBtn = screen.getByRole('button', { name: 'Save Region' }) as HTMLButtonElement;
    await waitFor(() => expect(saveBtn.disabled).toBe(false));

    // Rapid synchronous double-click before React re-renders isPending=true must submit only once
    act(() => {
      saveBtn.click();
      saveBtn.click();
    });

    await waitFor(() => expect(updateReferencePolygon).toHaveBeenCalledTimes(1));
    expect(getCamera).toHaveBeenCalledTimes(1);

    // Rejecting with network loss keeps draft intact and blocks re-submit until verified
    deferredWrite.reject?.(new ApiError('network', 'Network down'));
    const errorAlert = await screen.findByTestId('polygon-server-error');
    expect(errorAlert.getAttribute('data-error-kind')).toBe('SAVE_NETWORK_LOST');
    expect(saveBtn.disabled).toBe(true);
    expect(screen.getByText('Points: 4 / 32')).toBeTruthy();
  });

  it('offers an immediate in-alert Retry save button after verified network/timeout checks and 500 errors, plus fresh-reference reload when reference expires mid-save (EN/VI)', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const camerasKey = [
      'ppe-monitoring',
      API_URL,
      'mgr-scope',
      1,
      SITE_ID,
      'cameras-for-region',
    ] as const;
    queryClient.setQueryData(camerasKey, { items: [makeCamera(1)], total: 1 });
    const onSaveSuccess = vi.fn();
    const createReferenceRegion = vi
      .fn()
      // 1) Transient 500 server error -> immediate Retry save inside alert
      .mockRejectedValueOnce(new ApiError('http', 'Internal Server Error', 500))
      // 2) Timeout -> Check saved status confirms unchanged v1 -> immediate Retry save inside alert
      .mockRejectedValueOnce(new ApiError('timeout', 'Request timed out'))
      // 3) Retry from in-alert button succeeds with exact 4 retained vertices
      .mockImplementationOnce(async (_tok, _site, _cam, command) => ({
        configurationVersion: 2,
        region: {
          id: REGION_ID,
          cameraId: CAMERA_ID,
          zoneId: ZONE_ID,
          polygon: command.polygon,
          coordinateSpace: 'NORMALIZED_0_1',
          version: 1,
          isActive: true,
          createdAt: '2026-12-01T00:00:00.000Z',
          geometryConfirmation: {
            status: 'MANUALLY_CONFIRMED',
            referenceId: command.referenceId,
            viewRevision: command.viewRevision,
            confirmedByUserId: '99999999-9999-4999-8999-999999999999',
            confirmedAt: '2026-12-15T09:00:00.000Z',
          },
        },
      }));
    const mockClient = {
      getCamera: vi.fn().mockResolvedValue(makeCamera(1)),
      readSavedPpePolicy: vi.fn().mockResolvedValue({
        cameraId: CAMERA_ID,
        regionId: null,
        configurationVersion: 1,
        savedRevision: null,
        policy: null,
      }),
      createReferenceRegion,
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
          selectedCamera={makeCamera(1)}
          selectedZone={ZONE_1}
          frozenReference={makeFrozenReference(1, 2)}
          candidateReference={null}
          lastSavedDraft={null}
          onRequestFreshReference={vi.fn()}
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
    await confirmAndSave();

    // Case 1: 500 error focuses alert, reassures draft is preserved, and offers immediate Retry save (EN + VI)
    const serverError500 = await screen.findByTestId('polygon-server-error');
    expect(serverError500.textContent).toMatch(/draft is preserved/i);
    const retryBtn500 = within(serverError500).getByTestId('polygon-error-retry-save');
    expect(retryBtn500.textContent).toMatch(/Retry save/i);
    expect(screen.getByText('Points: 4 / 32')).toBeTruthy();

    await i18n.changeLanguage('vi');
    await waitFor(() => {
      expect(screen.getByTestId('polygon-server-error').textContent).toMatch(
        /Bản nháp đa giác vẫn được giữ nguyên/i,
      );
      expect(screen.getByTestId('polygon-error-retry-save').textContent).toMatch(/Thử lưu lại/i);
    });
    await i18n.changeLanguage('en');

    // Clicking in-alert Retry save triggers the 2nd attempt (which times out)
    fireEvent.click(screen.getByTestId('polygon-error-retry-save'));
    await waitFor(() => expect(createReferenceRegion).toHaveBeenCalledTimes(2));
    const checkSavedBtn = await screen.findByTestId('polygon-timeout-check-saved');
    expect(screen.queryByTestId('polygon-error-retry-save')).toBeNull();

    // Case 2: Check saved status confirms unchanged v1 -> does NOT invalidate cameras-for-region unnecessarily,
    // and exposes an immediate in-alert Retry save button + retry-ready hint
    fireEvent.click(checkSavedBtn);
    await screen.findByTestId('polygon-timeout-checked-note');
    expect(queryClient.getQueryState(camerasKey)?.isInvalidated).toBe(false);
    const retryAfterCheck = screen.getByTestId('polygon-error-retry-save');
    expect(retryAfterCheck.textContent).toMatch(/Retry save/i);
    expect(screen.getByTestId('polygon-save-readiness').textContent).toMatch(/Retry save/i);

    fireEvent.click(retryAfterCheck);
    await waitFor(() => expect(createReferenceRegion).toHaveBeenCalledTimes(3));
    expect(createReferenceRegion.mock.calls[2]?.[3]?.polygon?.coordinates).toHaveLength(4);
    await waitFor(() => expect(onSaveSuccess).toHaveBeenCalledTimes(1));

    // Case 3: Reference expires mid-save while getCamera is in flight -> alert keeps draft & offers fresh-reference reload button
    cleanup();
    const onRequestFreshRef = vi.fn();
    const soonExpiringRef = makeFrozenReference(1, 2);
    const originalNow = Date.now;
    let nowValue = Date.parse(soonExpiringRef.referenceExpiresAt) - 5_000;
    vi.spyOn(Date, 'now').mockImplementation(() => nowValue);
    try {
      const midSaveClient = {
        getCamera: vi.fn().mockImplementation(async () => {
          // Reference expires before getCamera resolves
          nowValue = Date.parse(soonExpiringRef.referenceExpiresAt) + 1_000;
          return makeCamera(1);
        }),
        readSavedPpePolicy: vi.fn().mockResolvedValue({
          cameraId: CAMERA_ID,
          regionId: null,
          configurationVersion: 1,
          savedRevision: null,
          policy: null,
        }),
        createReferenceRegion: vi.fn(),
      } as unknown as SmartSiteManagementClient;

      render(
        <QueryClientProvider
          client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
        >
          <ZonePpeCameraRegionDrawer
            apiUrl={API_URL}
            client={midSaveClient}
            token="token-mgr"
            sessionScope="mgr-scope"
            credentialId={1}
            internalNonce={1}
            siteId={SITE_ID}
            selectedCamera={makeCamera(1)}
            selectedZone={ZONE_1}
            frozenReference={soonExpiringRef}
            candidateReference={null}
            lastSavedDraft={null}
            onRequestFreshReference={onRequestFreshRef}
            onAcceptCandidateReference={vi.fn()}
            onCancelCandidateReview={vi.fn()}
            onScopeRevoked={vi.fn()}
            onSaveSuccess={vi.fn()}
            onClose={vi.fn()}
          />
        </QueryClientProvider>,
      );

      await waitFor(() => expect(midSaveClient.readSavedPpePolicy).toHaveBeenCalledTimes(1));
      addFourPolygonPoints();
      await confirmAndSave();

      const expiredAlert = await screen.findByTestId('polygon-server-error');
      expect(expiredAlert.textContent).toMatch(/draft is preserved/i);
      const reloadFreshBtn = within(expiredAlert).getByTestId('polygon-conflict-reload-reference');
      fireEvent.click(reloadFreshBtn);
      expect(onRequestFreshRef).toHaveBeenCalledTimes(1);
      expect(screen.getByText('Points: 4 / 32')).toBeTruthy();
      expect(midSaveClient.createReferenceRegion).not.toHaveBeenCalled();
    } finally {
      Date.now = originalNow;
    }
  });

  it('recovers from a stale camera revision (e.g. PPE saved v1->v2 after a 500 or PPE_POLICY_CONFLICT region save failure) by surfacing reference reload inside the error alert while preserving vertices (EN/VI)', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const onRequestFreshReference = vi.fn();
    const onSaveSuccess = vi.fn();
    let currentVersion = 1;
    const createReferenceRegion = vi
      .fn()
      .mockRejectedValueOnce(new ApiError('http', 'Internal Server Error', 500))
      .mockImplementationOnce(async (_tok, _site, _cam, command) => ({
        configurationVersion: 3,
        region: {
          id: REGION_ID,
          cameraId: CAMERA_ID,
          zoneId: ZONE_ID,
          polygon: command.polygon,
          coordinateSpace: 'NORMALIZED_0_1',
          version: 1,
          isActive: true,
          createdAt: '2026-12-01T00:00:00.000Z',
          geometryConfirmation: {
            status: 'MANUALLY_CONFIRMED',
            referenceId: command.referenceId,
            viewRevision: command.viewRevision,
            confirmedByUserId: '99999999-9999-4999-8999-999999999999',
            confirmedAt: '2026-12-15T10:00:00.000Z',
          },
        },
      }));
    const mockClient = {
      getCamera: vi.fn().mockImplementation(async () => makeCamera(currentVersion)),
      readSavedPpePolicy: vi.fn().mockImplementation(async () => ({
        cameraId: CAMERA_ID,
        regionId: null,
        configurationVersion: currentVersion,
        savedRevision: currentVersion,
        policy: null,
      })),
      createReferenceRegion,
    } as unknown as SmartSiteManagementClient;

    const frozenV1 = makeFrozenReference(1, 2);
    const candidateV2 = makeFrozenReference(2, 3);

    function Harness({
      cameraVersion,
      frozen,
      candidate,
      onAccept,
    }: {
      cameraVersion: number;
      frozen: CameraConfigurationReference;
      candidate: CameraConfigurationReference | null;
      onAccept: (ref: CameraConfigurationReference) => void;
    }) {
      return (
        <QueryClientProvider client={queryClient}>
          <ZonePpeCameraRegionDrawer
            apiUrl={API_URL}
            client={mockClient}
            token="token-mgr"
            sessionScope="mgr-scope"
            credentialId={1}
            internalNonce={1}
            siteId={SITE_ID}
            selectedCamera={makeCamera(cameraVersion)}
            selectedZone={ZONE_1}
            frozenReference={frozen}
            candidateReference={candidate}
            lastSavedDraft={null}
            onRequestFreshReference={onRequestFreshReference}
            onAcceptCandidateReference={onAccept}
            onCancelCandidateReview={vi.fn()}
            onScopeRevoked={vi.fn()}
            onSaveSuccess={onSaveSuccess}
            onClose={vi.fn()}
          />
        </QueryClientProvider>
      );
    }

    const onAccept = vi.fn();
    const { rerender } = render(
      <Harness cameraVersion={1} frozen={frozenV1} candidate={null} onAccept={onAccept} />,
    );

    await waitFor(() => expect(mockClient.readSavedPpePolicy).toHaveBeenCalledTimes(1));
    addFourPolygonPoints();
    await confirmAndSave();

    // Initial 500 failure on v1 offers Retry save
    await screen.findByTestId('polygon-error-retry-save');

    // User switches to PPE tab and saves PPE -> camera advances v1 -> v2 while drawer stays parked
    currentVersion = 2;
    rerender(<Harness cameraVersion={2} frozen={frozenV1} candidate={null} onAccept={onAccept} />);

    // Returning to drawer must NOT dead-end: error alert surfaces v2 reference reload + explanatory note, keeping 4 points
    const errorAlert = screen.getByTestId('polygon-server-error');
    expect(within(errorAlert).queryByTestId('polygon-error-retry-save')).toBeNull();
    const staleNote = within(errorAlert).getByTestId('polygon-error-stale-recovery-note');
    expect(staleNote.textContent).toMatch(/v2.*v1|updated to v2/i);
    const reloadV2Btn = within(errorAlert).getByTestId('polygon-conflict-reload-reference');
    expect(reloadV2Btn.textContent).toBe('Load latest reference (v2) & keep draft');
    expect(screen.getByText('Points: 4 / 32')).toBeTruthy();

    await i18n.changeLanguage('vi');
    await waitFor(() => {
      expect(screen.getByTestId('polygon-error-stale-recovery-note').textContent).toMatch(/v2/);
      expect(screen.getByTestId('polygon-conflict-reload-reference').textContent).toMatch(
        /Tải ảnh mới nhất \(v2\)/i,
      );
    });
    await i18n.changeLanguage('en');

    fireEvent.click(screen.getByTestId('polygon-conflict-reload-reference'));
    expect(onRequestFreshReference).toHaveBeenCalledTimes(1);

    // Accepting v2 candidate clears stale error, keeps 4 points, and allows clean retry save on v2
    rerender(
      <Harness cameraVersion={2} frozen={frozenV1} candidate={candidateV2} onAccept={onAccept} />,
    );
    screen.getByRole('button', { name: 'Use new reference' }).focus();
    fireEvent.click(screen.getByRole('button', { name: 'Use new reference' }));
    expect(onAccept).toHaveBeenCalledWith(candidateV2);

    rerender(
      <Harness cameraVersion={2} frozen={candidateV2} candidate={null} onAccept={onAccept} />,
    );
    await waitFor(() => expect(mockClient.readSavedPpePolicy).toHaveBeenCalledTimes(2));
    expect(screen.queryByTestId('polygon-server-error')).toBeNull();
    expect(screen.getByText('Points: 4 / 32')).toBeTruthy();

    const consent = within(screen.getByTestId('region-reference-view-consent')).getByRole('checkbox');
    expect(document.activeElement).toBe(consent);
    expect((consent as HTMLInputElement).checked).toBe(false);

    await confirmAndSave();
    await waitFor(() => expect(createReferenceRegion).toHaveBeenCalledTimes(2));
    expect(createReferenceRegion.mock.calls[1]?.[3]).toMatchObject({
      expectedConfigurationVersion: 2,
    });
    await waitFor(() => expect(onSaveSuccess).toHaveBeenCalledTimes(1));
  });

  it('tracks region-create PPE policy drafts as dirty, reports saving while checking timeout status, and locks the savedPolicy retry button while refetching (EN/VI)', async () => {
    await i18n.changeLanguage('en');
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const onDraftStateChange = vi.fn();
    const deferredPolicyRetry: { resolve: (() => void) | null } = { resolve: null };
    const deferredCheck: { resolve: (() => void) | null } = { resolve: null };
    const frozenV1 = makeFrozenReference(1, 1);

    const savedV1Policy = {
      cameraId: CAMERA_ID,
      regionId: null,
      configurationVersion: 1,
      savedRevision: 1,
      policy: { mode: 'EXPLICIT' as const, requiredPpe: ['HARD_HAT' as const] },
    };

    const readSavedPpePolicy = vi
      .fn()
      // 1st call succeeds on initial drawer open
      .mockResolvedValueOnce(savedV1Policy)
      // 2nd call (during handleCheckTimeoutSavedStatus) fails transiently with 503
      .mockRejectedValueOnce(new ApiError('http', 'PPE policy temporarily unavailable', 503))
      // 3rd call (manual Retry button in savedPolicy alert) stays pending until resolved
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            deferredPolicyRetry.resolve = () => resolve(savedV1Policy);
          }),
      );

    const getCamera = vi
      .fn()
      // Preflight for 1st save
      .mockResolvedValueOnce(makeCamera(1))
      // In-flight check saved status after timeout
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            deferredCheck.resolve = () => resolve(makeCamera(1));
          }),
      );

    const createPolicyReferenceRegion = vi
      .fn()
      .mockRejectedValueOnce(new ApiError('timeout', 'Request timed out'));

    const mockClient = {
      getCamera,
      readSavedPpePolicy,
      createPolicyReferenceRegion,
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
          selectedCamera={makeCamera(1)}
          selectedZone={ZONE_1}
          frozenReference={frozenV1}
          candidateReference={null}
          lastSavedDraft={null}
          onRequestFreshReference={vi.fn()}
          onAcceptCandidateReference={vi.fn()}
          onCancelCandidateReview={vi.fn()}
          onScopeRevoked={vi.fn()}
          onSaveSuccess={vi.fn()}
          onDraftStateChange={onDraftStateChange}
          onClose={vi.fn()}
        />
      </QueryClientProvider>,
    );

    // 1) Choosing a PPE policy mode BEFORE drawing any points marks the drawer dirty
    const policyMode = (await screen.findByLabelText('Policy mode')) as HTMLSelectElement;
    expect(onDraftStateChange).toHaveBeenLastCalledWith({ dirty: false, saving: false });
    fireEvent.change(policyMode, { target: { value: 'INHERIT' } });
    await waitFor(() =>
      expect(onDraftStateChange).toHaveBeenLastCalledWith({ dirty: true, saving: false }),
    );

    // 2) Trigger save timeout, then click Check saved status -> onDraftStateChange reports saving: true while check is in flight
    addFourPolygonPoints();
    await confirmAndSave();
    const checkSavedBtn = await screen.findByTestId('polygon-timeout-check-saved');
    fireEvent.click(checkSavedBtn);

    await waitFor(() =>
      expect(onDraftStateChange).toHaveBeenLastCalledWith({ dirty: true, saving: true }),
    );

    // 3) Check finishes getCamera, then savedPolicy.refetch fails with 503 -> Retry button locks & shows Retrying... while refetching (EN/VI)
    deferredCheck.resolve?.();
    const retryPolicyBtn = (await screen.findByRole('button', {
      name: 'Retry',
    })) as HTMLButtonElement;
    await waitFor(() =>
      expect(onDraftStateChange).toHaveBeenLastCalledWith({ dirty: true, saving: false }),
    );

    fireEvent.click(retryPolicyBtn);
    await waitFor(() => {
      expect(retryPolicyBtn.disabled).toBe(true);
      expect(retryPolicyBtn.getAttribute('aria-busy')).toBe('true');
      expect(retryPolicyBtn.textContent).toMatch(/Retrying/i);
    });
    fireEvent.click(retryPolicyBtn);
    expect(readSavedPpePolicy).toHaveBeenCalledTimes(3);

    await i18n.changeLanguage('vi');
    await waitFor(() => expect(retryPolicyBtn.textContent).toMatch(/Đang thử lại/i));
    await i18n.changeLanguage('en');

    deferredPolicyRetry.resolve?.();
    const restoredPolicyMode = (await screen.findByLabelText('Policy mode')) as HTMLSelectElement;
    expect(restoredPolicyMode.value).toBe('INHERIT');
    expect(screen.getByText('Points: 4 / 32')).toBeTruthy();
  });
});
