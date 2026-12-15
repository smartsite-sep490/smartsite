// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { LoginResponse } from '@smartsite/api-client';
import i18n from '../../i18n';
import { RestrictedZoneView } from './RestrictedZoneView';

const SITE_ID = 'bbe51b92-6d9e-4eeb-9d0e-bbf6aac4ddf3';
const CAMERA_ID = '1105fc6a-3af5-400b-b6cd-4183ea55c6ab';
const SESSION_ID = '871de8ac-1111-4111-8111-111111111111';

globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver;

const mockUseScopedCameraMedia = vi.fn();
vi.mock('../cameras/useScopedCameraMedia', () => ({
  useScopedCameraMedia: (...args: unknown[]) => mockUseScopedCameraMedia(...args),
}));

const mockZoneClient = {
  listSites: async () => ({
    items: [{ id: SITE_ID, code: 'RIVERSIDE', name: 'Khu căn hộ Riverside Bình An' }],
    total: 1,
  }),
  listCameras: async () => ({
    items: [
      {
        id: CAMERA_ID,
        siteId: SITE_ID,
        code: 'oghamcom',
        name: 'Camera o ga',
        externalId: 'oghamcom',
        status: 'ACTIVE',
        configurationVersion: 4,
      },
    ],
    total: 1,
  }),
  listRegions: async () => ({
    items: [
      {
        id: '39f46c1f-7900-4000-8000-000000000001',
        siteId: SITE_ID,
        cameraId: CAMERA_ID,
        zoneId: '1829d839-0000-4000-8000-000000000001',
        name: 'KV-AP',
        geometryVersion: 4,
        polygon: {
          coordinates: [
            [0.05, 0.1],
            [0.95, 0.1],
            [0.95, 0.95],
            [0.05, 0.95],
          ],
        },
        isActive: true,
      },
    ],
    total: 1,
  }),
  listZones: async () => ({
    items: [
      {
        id: '1829d839-0000-4000-8000-000000000001',
        siteId: SITE_ID,
        code: 'KV-AP',
        name: 'KV-AP',
        restrictionPolicy: 'NONE',
      },
    ],
    total: 1,
  }),
  getCameraObservationZones: async () => ({
    cameraId: CAMERA_ID,
    configurationVersion: 4,
    zones: [{ zoneId: '1829d839-0000-4000-8000-000000000001', code: 'KV-AP', name: 'KV-AP' }],
  }),
};

vi.mock('../../features/auth/auth-session', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../features/auth/auth-session')>()),
  useManagementClient: () => mockZoneClient,
}));

function createMockContext() {
  return {
    font: '',
    textBaseline: 'alphabetic',
    strokeStyle: '',
    fillStyle: '',
    lineWidth: 1,
    save: vi.fn(),
    restore: vi.fn(),
    drawImage: vi.fn(),
    clearRect: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    closePath: vi.fn(),
    stroke: vi.fn(),
    strokeRect: vi.fn(),
    fillRect: vi.fn(),
    fillText: vi.fn(),
    strokeText: vi.fn(),
    measureText: vi.fn((text: string) => ({ width: text.length * 6 })),
  };
}

let ctx: ReturnType<typeof createMockContext>;

beforeEach(async () => {
  await i18n.changeLanguage('vi');
  ctx = createMockContext();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
    ctx as unknown as CanvasRenderingContext2D,
  );
});

afterEach(async () => {
  cleanup();
  await i18n.changeLanguage('en');
  vi.restoreAllMocks();
});

it('RestrictedZoneView -> FocusedCameraMedia -> RawCameraMediaCanvas never paints raw PPE labels (Mask 81%, Goggles 34%, Hardhat, Safety Vest) in Zones while preserving two visible people and same-frame KV-AP polygon', async () => {
  const rawImage = { naturalWidth: 640, naturalHeight: 480 } as HTMLImageElement;
  const rawFrame = {
    cameraExternalId: 'oghamcom',
    sessionId: SESSION_ID,
    sequenceNumber: '1744',
    capturedAt: '2026-12-09T09:52:00.000Z',
    width: 640,
    height: 480,
  };
  const zonePolygons = [
    {
      regionId: '39f46c1f-7900-4000-8000-000000000001',
      geometryVersion: 4,
      coordinates: [
        [0.05, 0.1],
        [0.95, 0.1],
        [0.95, 0.95],
        [0.05, 0.95],
      ] as [number, number][],
    },
  ];
  const preliminaryOverlay = {
    type: 'overlay-metadata' as const,
    overlayVersion: 2 as const,
    overlayStage: 'PRELIMINARY_OBJECT_PREVIEW' as const,
    sourceKind: 'LIVE' as const,
    cameraExternalId: 'oghamcom',
    sessionId: SESSION_ID,
    sequenceNumber: '1744',
    capturedAt: '2026-12-09T09:52:00.000Z',
    width: 640,
    height: 480,
    zoneAnchor: 'BOX_CENTER' as const,
    zonePolygons,
    detections: [],
    zoneDetections: [],
    modelObjects: {
      modelFamily: 'yolo11s' as const,
      experimental: true as const,
      scope: 'OBJECT_DETECTION_ONLY' as const,
      artifactId: 'person-anchored-ppe',
      artifactSha256: 'e'.repeat(64),
      detections: [
        {
          classId: 0,
          className: 'Person' as const,
          confidence: 0.93,
          boundingBox: {
            x1: 0.4,
            y1: 0.15,
            x2: 0.85,
            y2: 0.98,
            coordinateSpace: 'NORMALIZED_0_1' as const,
          },
        },
        {
          classId: 0,
          className: 'Person' as const,
          confidence: 0.86,
          boundingBox: {
            x1: 0.15,
            y1: 0.25,
            x2: 0.35,
            y2: 0.85,
            coordinateSpace: 'NORMALIZED_0_1' as const,
          },
        },
        {
          classId: 11,
          className: 'Mask' as const,
          confidence: 0.81,
          boundingBox: {
            x1: 0.45,
            y1: 0.2,
            x2: 0.78,
            y2: 0.72,
            coordinateSpace: 'NORMALIZED_0_1' as const,
          },
        },
        {
          classId: 9,
          className: 'Goggles' as const,
          confidence: 0.34,
          boundingBox: {
            x1: 0.52,
            y1: 0.28,
            x2: 0.68,
            y2: 0.36,
            coordinateSpace: 'NORMALIZED_0_1' as const,
          },
        },
        {
          classId: 1,
          className: 'Hardhat' as const,
          confidence: 0.88,
          boundingBox: {
            x1: 0.5,
            y1: 0.14,
            x2: 0.7,
            y2: 0.26,
            coordinateSpace: 'NORMALIZED_0_1' as const,
          },
        },
        {
          classId: 3,
          className: 'Safety Vest' as const,
          confidence: 0.84,
          boundingBox: {
            x1: 0.46,
            y1: 0.45,
            x2: 0.8,
            y2: 0.88,
            coordinateSpace: 'NORMALIZED_0_1' as const,
          },
        },
      ],
    },
  };

  mockUseScopedCameraMedia.mockReturnValue({
    image: rawImage,
    frame: rawFrame,
    overlayMetadata: preliminaryOverlay,
    overlayCandidates: [preliminaryOverlay],
    matchedPresentation: {
      image: rawImage,
      frame: rawFrame,
      overlayMetadata: preliminaryOverlay,
    },
    hasMatchedPresentation: true,
    status: 'LIVE',
    errorStatus: null,
    retry: vi.fn(),
  });

  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const managerSession = {
    accessToken: 'manager-token',
    user: {
      id: 'manager-1',
      username: 'test.manager',
      displayName: 'Test Manager',
      isActive: true,
      mustChangePassword: false,
      roleAssignments: [{ role: 'SITE_MANAGER', siteId: SITE_ID }],
    },
  } as Pick<LoginResponse, 'accessToken' | 'user'>;

  const { unmount } = render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/zones?siteId=${SITE_ID}&cameraId=${CAMERA_ID}`]}>
        <RestrictedZoneView
          apiUrl="http://api.invalid"
          authenticatedSession={managerSession}
          linkedSiteId={SITE_ID}
          linkedCameraId={CAMERA_ID}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );

  try {
    await waitFor(() => expect(screen.getByTestId('raw-camera-media-canvas')).toBeTruthy());
    expect(screen.queryByTestId('focused-supplemental-objects-toggle')).toBeNull();

    const paintedLabels = ctx.fillText.mock.calls.map(([label]) => String(label));
    expect(paintedLabels).toContain('Người 93%');
    expect(paintedLabels).toContain('Người 86%');
    expect(
      paintedLabels.some((label) =>
        /Mask|Goggles|Hardhat|Safety Vest|Gloves|Boots|Harness|Hook|Khẩu trang|Kính|Mũ|Áo/i.test(
          label,
        ),
      ),
    ).toBe(false);
    // Same-frame KV-AP polygon is preserved
    expect(ctx.stroke).toHaveBeenCalled();
  } finally {
    unmount();
    client.clear();
  }
});
