// @vitest-environment jsdom
import type { PropsWithChildren } from 'react';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ApiError, SmartSiteManagementClient, type ZoneResponse } from '@smartsite/api-client';
import { afterEach, expect, it, vi } from 'vitest';
import { useZonePpeCameraRegionPanel } from './useZonePpeCameraRegionPanel';
import type { CameraConfigurationReference } from './useCameraConfigurationReference';

const reference = vi.hoisted(() => ({ current: null as CameraConfigurationReference | null }));
vi.mock('./useCameraConfigurationReference', () => ({
  useCameraConfigurationReference: () => ({
    reference: reference.current,
    error: null,
    isLoading: false,
    request: vi.fn(),
  }),
}));
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  reference.current = null;
});

const siteId = '11111111-1111-4111-8111-111111111111';
const camera = {
  id: '22222222-2222-4222-8222-222222222222',
  siteId,
  externalId: 'camera-a',
  code: 'CA',
  name: 'Camera A',
  type: 'ZONE' as const,
  gateId: null,
  status: 'ACTIVE' as const,
  configurationVersion: 1,
  createdAt: '2026-01-01T00:00:00Z',
};
const baseZone: ZoneResponse = {
  id: 'zone-0',
  siteId,
  code: 'A0',
  name: 'Zone 0',
  type: 'STANDARD',
  restrictionPolicy: 'NONE',
  requiredPpe: [],
  configurationLocked: false,
  createdAt: '2026-01-01T00:00:00Z',
};
const zones: ZoneResponse[] = Array.from({ length: 20 }, (_, index) => ({
  ...baseZone,
  id: `zone-${index}`,
  code: `A${index}`,
  name: `Zone ${index}`,
}));
const created: ZoneResponse = {
  ...baseZone,
  id: 'new-zone-21',
  code: 'Z21',
  name: 'Controlled Zone',
  restrictionPolicy: 'AUTHORIZATION_REQUIRED',
};

function mount() {
  const client = new SmartSiteManagementClient('https://api.example.test');
  vi.spyOn(client, 'listCameras').mockResolvedValue({ items: [camera], total: 1 });
  vi.spyOn(client, 'listRegions').mockResolvedValue({ items: [], total: 0 });
  const getZone = vi.spyOn(client, 'getZone').mockResolvedValue(created);
  const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function wrapper({ children }: PropsWithChildren) {
    return <QueryClientProvider client={cache}>{children}</QueryClientProvider>;
  }
  const hook = renderHook(
    () =>
      useZonePpeCameraRegionPanel({
        apiUrl: 'https://api.example.test',
        client,
        token: 'token',
        sessionScope: 'manager-a',
        credentialId: 1,
        internalNonce: 1,
        siteId,
        zones,
      }),
    { wrapper },
  );
  return { ...hook, getZone };
}

it('keeps a newly saved 21st Zone selected and uses its ID in the drawing command scope', async () => {
  const capturedAt = new Date().toISOString();
  const expiresAt = new Date(Date.now() + 240_000).toISOString();
  const sessionId = '33333333-3333-4333-8333-333333333333';
  const imageSha256 = 'a'.repeat(64);
  reference.current = {
    schemaVersion: 1,
    purpose: 'REGION_CONFIGURATION',
    sourceKind: 'LIVE',
    siteId,
    cameraId: camera.id,
    configurationVersion: 1,
    referenceExpiresAt: expiresAt,
    frame: {
      cameraExternalId: camera.externalId,
      sessionId,
      sequenceNumber: '1',
      capturedAt,
      width: 640,
      height: 360,
      imageSha256,
      imageDataUrl: 'data:image/jpeg;base64,/9j/2Q==',
    },
    issuedReference: {
      schemaVersion: '1.0.0',
      purpose: 'REGION_CONFIGURATION',
      sourceKind: 'LIVE',
      referenceId: '44444444-4444-4444-8444-444444444444',
      siteId,
      cameraId: camera.id,
      sessionId,
      capturedAt,
      issuedAt: capturedAt,
      expiresAt,
      width: 640,
      height: 360,
      imageSha256,
      viewRevision: 1,
      configurationVersion: 1,
    },
    image: new Image(),
  };
  const { result, getZone } = mount();
  await waitFor(() => expect(result.current.selectedCameraId).toBe(camera.id));
  act(() => result.current.handleZoneSaved(created));
  await waitFor(() => expect(getZone).toHaveBeenCalledWith('token', siteId, created.id));
  await waitFor(() => expect(result.current.canStartDrawing).toBe(true));
  expect(result.current.selectedZoneId).toBe(created.id);
  expect(result.current.zones).toHaveLength(21);
  act(() => result.current.handleStartDrawing());
  expect(result.current.drawingScope?.zoneId).toBe(created.id);
});

it('does not fall back to a different Zone when the saved Zone becomes unavailable', async () => {
  const { result, getZone } = mount();
  getZone.mockRejectedValue(new ApiError('http', 'Denied', 403));
  act(() => result.current.handleZoneSaved(created));
  await waitFor(() => expect(result.current.selectedZoneId).toBe(''));
  expect(result.current.selectedZone).toBeNull();
  expect(result.current.canStartDrawing).toBe(false);
});
