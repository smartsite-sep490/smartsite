// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SmartSiteManagementClient } from '@smartsite/api-client';
import type { CameraResponse, ZoneResponse } from '@smartsite/contracts/management';
import i18n, { LANGUAGE_STORAGE_KEY } from '../../i18n';
import { SAFETY_NAMESPACE } from '../../i18n/runtime';
import './CameraSetupContextPanel';
import './camera-setup-tour-model';
import './camera-application-status-copy';
import './camera-ppe-policy-copy';
import { registerCameraRegionPanelCatalog } from '../ppe/camera-region-panel-catalog';
import '../ppe/RegionPolygonTaskTour';
import '../zones/zone-monitor-catalog';
import { RegionPolygonCanvasEditor } from '../ppe/RegionPolygonCanvasEditor';
import { ZonePpeCameraRegionDrawer } from '../ppe/ZonePpeCameraRegionDrawer';
import type { CameraConfigurationReference } from '../ppe/useCameraConfigurationReference';

registerCameraRegionPanelCatalog();

if (typeof globalThis.ResizeObserver !== 'function') {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}

const SITE_ID = '11111111-1111-4111-8111-111111111111';
const CAMERA_ID = '22222222-2222-4222-8222-222222222222';
const ZONE_ID = '33333333-3333-4333-8333-333333333333';

const CAMERA_FIXTURE: CameraResponse = {
  type: 'ZONE',
  gateId: null,
  id: CAMERA_ID,
  siteId: SITE_ID,
  code: 'CAM-01',
  name: 'North Yard Camera',
  externalId: 'camera-a',
  status: 'ACTIVE',
  configurationVersion: 4,
  createdAt: '2026-11-18T00:00:00.000Z',
};

const ZONE_FIXTURE: ZoneResponse = {
  id: ZONE_ID,
  siteId: SITE_ID,
  code: 'ZONE-NORTH',
  name: 'North Yard',
  type: 'HAZARDOUS',
  restrictionPolicy: 'AUTHORIZATION_REQUIRED',
  requiredPpe: ['HARD_HAT', 'SAFETY_VEST'],
  configurationLocked: false,
  createdAt: '2026-11-18T00:00:00.000Z',
};

function makeFrozenReference(): CameraConfigurationReference {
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
    configurationVersion: 4,
    referenceExpiresAt: expiresAt,
    frame: {
      cameraExternalId: 'camera-a',
      sessionId,
      sequenceNumber: '1',
      capturedAt: capturedIso,
      width: 1280,
      height: 720,
      imageDataUrl: 'data:image/jpeg;base64,AA==',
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
      configurationVersion: 4,
      viewRevision: 2,
    },
    image: mockImage,
  };
}

describe('Task 8 Setup UX polish', () => {
  beforeEach(async () => {
    window.localStorage.setItem(LANGUAGE_STORAGE_KEY, 'vi');
    await i18n.changeLanguage('vi');
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('uses a production-ready title in apps/web/index.html without dev environment wording', () => {
    const html = readFileSync(resolve(process.cwd(), 'index.html'), 'utf8');
    expect(html).not.toMatch(/Môi trường phát triển|Development Environment/i);
    expect(html).toMatch(/<title>SmartSite/i);
  });

  it('removes worker, edge worker, Backend, AI process, raw UUID, and internal v2 jargon from Vietnamese setup copy', () => {
    const viKeys = [
      'cameraSetup.stage4Title',
      'cameraSetup.stage4Body',
      'cameraSetup.savedConfigVersionStatus',
      'cameraSetup.savedMetadataOnlyActiveHint',
      'cameraSetup.savedMetadataOnlyReadOnlyActiveHint',
      'cameraSetup.savedMetadataOnlyReadOnlyInactiveHint',
      'cameraSetup.revisionDistinctionDisclosure',
      'cameraSetup.revisionDistinctionReadOnlyDisclosure',
      'cameraSetup.tour.ppePolicy.readOnly.body',
      'cameraSetup.tour.regions.active.body',
      'cameraSetup.tour.save.manager.title',
      'cameraSetup.tour.save.manager.body',
      'cameraSetup.tour.save.readOnly.title',
      'cameraSetup.tour.save.readOnly.body',
      'cameraSetup.tour.checklist.empty.title',
      'cameraSetup.tour.checklist.empty.body',
      'cameraSetup.checklist.overall.savedOnly',
      'cameraSetup.checklist.overall.applied',
      'cameraSetup.checklist.step.application',
      'cameraSetup.checklist.app.applied',
      'cameraSetup.checklist.app.pending',
      'cameraSetup.checklist.app.checking',
      'cameraSetup.checklist.app.stale',
      'cameraSetup.checklist.app.rejected',
      'cameraSetup.checklist.app.unavailable',
      'regionSetup.feedback.saved',
      'regionSetup.feedback.reloadHint',
      'regionSetup.feedback.jumpToApplyBtn',
      'regionPolygon.tour.save.create.title',
      'regionPolygon.tour.save.create.body',
      'regionPolygon.tour.save.edit.title',
      'regionPolygon.tour.save.edit.body',
      'cameraPpe.absent',
      'cameraPpe.cameraUninitializedNote',
      'cameraPpe.effectiveUnknownUninitialized',
      'cameraPpe.savedConfigOnlyMeta',
      'cameraPpe.regionSyncUnconfigured',
      'zoneMonitor.inspectorRail.aiBoundaryNote',
      'zoneMonitor.standalone.signInHint',
      'zoneMonitor.standalone.signInBeforeSave',
      'zoneMonitor.standalone.sessionNote',
    ];

    for (const key of viKeys) {
      const value = i18n.t(key, {
        ns: SAFETY_NAMESPACE,
        lng: 'vi',
        version: 4,
        configVersion: 4,
        id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        count: 1,
        code: 'CAM-01',
      });
      expect(value, `VI key ${key} must resolve`).not.toBe(key);
      expect(value, `VI key ${key}`).not.toMatch(
        /\bworker\b|edge worker|\bBackend\b|tiến trình AI|bản v2|\(v2\)|PPE v2|chính sách v2|camera v2|aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/i,
      );
    }

    // EN regionSetup.feedback.saved must also omit raw UUID {id} and AI worker wording
    const enSaved = i18n.t('regionSetup.feedback.saved', {
      ns: SAFETY_NAMESPACE,
      lng: 'en',
      version: 4,
      id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    });
    expect(enSaved).not.toBe('regionSetup.feedback.saved');
    expect(enSaved).not.toContain('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
    expect(enSaved).not.toMatch(/AI worker/i);
  });

  it('uses xl 2-column layout and sticky Save footer without backdrop-blur-xs, with consent directly above footer', async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    const client = {
      readSavedPpePolicy: vi.fn().mockResolvedValue({
        cameraId: CAMERA_ID,
        regionId: null,
        configurationVersion: 4,
        savedRevision: 4,
        policy: { mode: 'EXPLICIT', requiredPpe: ['HARD_HAT'] },
      }),
      createRegion: vi.fn(),
      updateRegion: vi.fn(),
    } as unknown as SmartSiteManagementClient;
    const ref = makeFrozenReference();

    render(
      <QueryClientProvider client={queryClient}>
        <ZonePpeCameraRegionDrawer
          apiUrl="https://api.example.test"
          client={client}
          token="tok"
          sessionScope="scope"
          credentialId={1}
          internalNonce={1}
          siteId={SITE_ID}
          selectedCamera={CAMERA_FIXTURE}
          selectedZone={ZONE_FIXTURE}
          frozenReference={ref}
          candidateReference={null}
          editingRegion={null}
          lastSavedDraft={null}
          isLoadingReference={false}
          onRequestFreshReference={vi.fn()}
          onAcceptCandidateReference={vi.fn()}
          onCancelCandidateReview={vi.fn()}
          onScopeRevoked={vi.fn()}
          onSaveSuccess={vi.fn()}
          onClose={vi.fn()}
        />
      </QueryClientProvider>,
    );

    const layout = await screen.findByTestId('polygon-authoring-layout');
    expect(layout.className).toContain('xl:grid-cols-');
    expect(layout.className).not.toContain('2xl:grid-cols-');

    const footer = screen.getByTestId('polygon-editor-footer');
    expect(footer.className).toContain('sticky');
    expect(footer.className).toContain('bottom-0');
    expect(footer.className).not.toContain('backdrop-blur-xs');

    const inspector = screen.getByTestId('polygon-inspector-column');
    const policyFieldsets = await within(inspector).findAllByRole('group');
    const policyFieldset = policyFieldsets[0]!;
    const consentCheckbox = within(inspector).getByRole('checkbox', {
      name: /xác nhận|confirm|kiểm tra vùng/i,
    });
    expect(
      Boolean(
        policyFieldset.compareDocumentPosition(consentCheckbox) & Node.DOCUMENT_POSITION_FOLLOWING,
      ),
    ).toBe(true);
  });

  it('keeps RegionPolygonCanvasEditor standalone layout clean too', () => {
    const ref = makeFrozenReference();
    render(
      <RegionPolygonCanvasEditor
        points={[]}
        initialPoints={[]}
        lastSavedDraft={null}
        frame={ref.frame}
        isSaving={false}
        isImageStale={false}
        canSave={false}
        onChangePoints={vi.fn()}
        onValidationError={vi.fn()}
        onClearServerError={vi.fn()}
        onSaveRegion={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    expect(screen.getByTestId('polygon-editor-footer')).toBeTruthy();
  });
});
