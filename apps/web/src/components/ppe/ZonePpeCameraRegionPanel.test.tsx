// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ApiError, type SmartSiteManagementClient } from '@smartsite/api-client';
import type { RegionResponse, ZoneResponse } from '@smartsite/contracts/management';
import i18n from '../../i18n';
import { ZonePpeCameraRegionPanel } from './ZonePpeCameraRegionPanel';

const siteId = '11111111-1111-4111-8111-111111111111';
const cameraId = '00000000-0000-4000-8000-000000000101';
const zone: ZoneResponse = {
  id: '22222222-2222-4222-8222-222222222201',
  siteId,
  code: 'WEST',
  name: 'West',
  type: 'HAZARDOUS',
  restrictionPolicy: 'NONE',
  requiredPpe: ['HARD_HAT'],
  configurationLocked: false,
  createdAt: '2026-11-01T00:00:00.000Z',
};
const region: RegionResponse = {
  id: '77777777-7777-4777-8777-777777777701',
  cameraId,
  zoneId: zone.id,
  polygon: {
    coordinates: [
      [0.1, 0.2],
      [0.6, 0.3],
      [0.2, 0.7],
    ],
  },
  coordinateSpace: 'NORMALIZED_0_1',
  version: 1,
  isActive: true,
  createdAt: zone.createdAt,
};

beforeEach(async () => {
  await i18n.changeLanguage('en');
});
afterEach(cleanup);

function mount(
  items: RegionResponse[],
  total = items.length,
  pending?: Promise<{ items: RegionResponse[]; total: number }>,
) {
  const camera = {
    id: cameraId,
    siteId,
    code: 'C1',
    name: 'Camera 1',
    externalId: 'cam-1',
    createdAt: zone.createdAt,
    status: 'ACTIVE',
    type: 'ZONE',
    gateId: null,
    configurationVersion: 1,
  };
  const getCameraConfigurationReference = vi.fn();
  const client = {
    listCameras: vi.fn().mockResolvedValue({ items: [camera], total: 1 }),
    listRegions: vi.fn().mockResolvedValue(pending ?? { items, total }),
    getCameraConfigurationReference,
  } as unknown as SmartSiteManagementClient;
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ZonePpeCameraRegionPanel
        embedded
        apiUrl="http://localhost"
        client={client}
        token="token"
        sessionScope="scope"
        credentialId={1}
        siteId={siteId}
        initialRegionId={pending ? region.id : undefined}
        zones={
          pending
            ? [zone, { ...zone, id: '22222222-2222-4222-8222-222222222202', name: 'East' }]
            : [zone]
        }
      />
    </QueryClientProvider>,
  );
  return getCameraConfigurationReference;
}

it('offers a single explicit draw action for an unlinked Zone and prevents duplicate requests', async () => {
  const reference = mount([{ ...region, zoneId: '22222222-2222-4222-8222-222222222202' }]);
  reference.mockReturnValue(new Promise(() => {}));
  const notice = await screen.findByTestId('region-link-next');
  expect(notice.textContent).toContain('No region linked');
  expect(reference).not.toHaveBeenCalled();
  const action = screen.getByRole('button', { name: 'Get image and draw region' });
  expect(screen.getAllByRole('button', { name: 'Get image and draw region' })).toHaveLength(1);
  fireEvent.click(action);
  fireEvent.click(action);
  expect(reference).toHaveBeenCalledTimes(1);
  expect(action.getAttribute('aria-busy')).toBe('true');
});

it('keeps the chosen Zone when a deep link resolves after starting to draw', async () => {
  let finish!: (page: { items: RegionResponse[]; total: number }) => void;
  const reference = mount(
    [],
    1,
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  reference.mockReturnValue(new Promise(() => {}));
  fireEvent.click(await screen.findByRole('button', { name: 'Get image and draw region' }));
  expect(reference).toHaveBeenCalledTimes(1);
  await act(async () =>
    finish({ items: [{ ...region, zoneId: '22222222-2222-4222-8222-222222222202' }], total: 1 }),
  );
  await screen.findByTestId('region-link-next');
  expect((screen.getByLabelText('Select Zone') as HTMLSelectElement).value).toBe(zone.id);
});

it.each([
  {
    items: [
      {
        ...region,
        geometryConfirmation: {
          status: 'NEEDS_REVALIDATION' as const,
          referenceId: '66666666-6666-4666-8666-666666666601',
          viewRevision: 2,
          confirmedByUserId: '99999999-9999-4999-8999-999999999999',
          confirmedAt: '2026-11-17T08:00:00.000Z',
        },
      },
    ],
    total: 1,
    message: 'Review the saved boundaries',
    expectedEmbeddedNotice: true,
  },
  {
    items: [region],
    total: 1,
    message: 'Saved regions enabled',
    expectedEmbeddedNotice: false,
  },
  {
    items: [{ ...region, isActive: false }],
    total: 1,
    message: 'All linked regions are disabled',
    expectedEmbeddedNotice: true,
  },
  {
    items: [{ ...region, isActive: false }],
    total: 3,
    message: 'More regions to check',
    expectedEmbeddedNotice: true,
  },
])(
  'distinguishes $message without claiming worker readiness',
  async ({ items, total, message, expectedEmbeddedNotice }) => {
    mount(items, total);
    if (!expectedEmbeddedNotice) {
      await screen.findByText(/Existing Regions for this Camera & Zone/i);
      expect(screen.queryByTestId('region-link-next')).toBeNull();
      return;
    }
    const notice = await screen.findByTestId('region-link-next');
    expect(notice.textContent).toContain(message);
    fireEvent.click(within(notice).getByRole('button'));
    expect(document.activeElement?.textContent).toContain(
      'Existing Regions for this Camera & Zone',
    );
  },
);

it('preserves the drawn polygon and selected camera when background camera refresh fails transiently after a 409 save error, while still closing on 403 denial', async () => {
  const cam2Id = '00000000-0000-4000-8000-000000000102';
  const cam1 = {
    id: cameraId,
    siteId,
    code: 'CAM-01',
    name: 'North Gate Camera',
    externalId: 'cam-1',
    createdAt: zone.createdAt,
    status: 'ACTIVE' as const,
    type: 'ZONE' as const,
    gateId: null,
    configurationVersion: 1,
  };
  const cam2 = {
    ...cam1,
    id: cam2Id,
    code: 'CAM-02',
    name: 'South Yard Camera',
    externalId: 'cam-2',
  };
  const nowIso = new Date().toISOString();
  const expIso = new Date(Date.now() + 240_000).toISOString();
  const sha = 'b'.repeat(64);
  const tinyJpegBytes = new Uint8Array([
    0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x01, 0x68, 0x02, 0x80, 0x01, 0x01, 0x11, 0x00, 0xff,
    0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x00, 0xff, 0xd9,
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
    const listCameras = vi
      .fn()
      // Initial load returns both CAM-01 and CAM-02
      .mockResolvedValueOnce({ items: [cam1, cam2], total: 2 })
      // Background refetch triggered by 409 fails transiently with 503
      .mockRejectedValueOnce(new ApiError('http', 'Service Unavailable', 503))
      // Later manual retry returns 403 hard scope denial
      .mockRejectedValueOnce(new ApiError('http', 'Forbidden', 403));

    const getCameraConfigurationReference = vi.fn().mockResolvedValue({
      viewValidity: 'UNCONFIRMED',
      image: {
        schemaVersion: 1,
        purpose: 'REGION_CONFIGURATION',
        sourceKind: 'LIVE',
        siteId,
        cameraId: cam2Id,
        configurationVersion: 1,
        referenceExpiresAt: expIso,
        frame: {
          cameraExternalId: cam2.externalId,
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
        referenceId: '66666666-6666-4666-8666-666666666602',
        siteId,
        cameraId: cam2Id,
        sessionId: 'ffffffff-ffff-4fff-8fff-fffffffffff2',
        imageSha256: sha,
        width: 640,
        height: 360,
        capturedAt: nowIso,
        issuedAt: nowIso,
        expiresAt: expIso,
        configurationVersion: 1,
        viewRevision: 1,
      },
    });

    const client = {
      listCameras,
      listRegions: vi.fn().mockResolvedValue({ items: [], total: 0 }),
      getCamera: vi.fn().mockResolvedValue(cam2),
      getCameraConfigurationReference,
      readSavedPpePolicy: vi.fn().mockResolvedValue({
        cameraId: cam2Id,
        regionId: null,
        configurationVersion: 1,
        savedRevision: null,
        policy: null,
      }),
      createReferenceRegion: vi
        .fn()
        .mockRejectedValueOnce(new ApiError('http', 'Configuration version changed', 409)),
    } as unknown as SmartSiteManagementClient;

    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <ZonePpeCameraRegionPanel
          embedded
          apiUrl="http://localhost"
          client={client}
          token="token"
          sessionScope="scope"
          credentialId={1}
          siteId={siteId}
          initialCameraId={cam2Id}
          zones={[zone]}
        />
      </QueryClientProvider>,
    );

    // In embedded mode the camera is already anchored by the parent workspace; verify cam2Id is scoped when drawing
    fireEvent.click(await screen.findByRole('button', { name: 'Get image and draw region' }));
    const authoringCtx = await screen.findByTestId('polygon-authoring-context');
    expect(authoringCtx.textContent).toContain('CAM-02');

    // Draw 4 vertices on CAM-02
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
    fireEvent.click(
      within(screen.getByTestId('region-reference-view-consent')).getByRole('checkbox'),
    );
    const saveBtn = screen.getByRole('button', { name: 'Save Region' }) as HTMLButtonElement;
    await waitFor(() => expect(saveBtn.disabled).toBe(false));
    fireEvent.click(saveBtn);

    // 409 triggers background listCameras refetch which fails transiently with 503
    await waitFor(() => expect(listCameras).toHaveBeenCalledTimes(2));

    // Must KEEP selected CAM-02, KEEP the 4-point polygon draft, and KEEP the 409 recovery alert + reload action
    expect(screen.getByTestId('polygon-authoring-context').textContent).toContain('CAM-02');
    expect(screen.getByTestId('polygon-server-error')).toBeTruthy();
    expect(screen.getByText('Points: 4 / 32')).toBeTruthy();
    const reloadRefBtn = screen.getByTestId(
      'polygon-conflict-reload-reference',
    ) as HTMLButtonElement;
    expect(reloadRefBtn.disabled).toBe(false);

    // Hard 403 scope denial on retry must still fail closed and revoke the drawing session
    fireEvent.click(screen.getByRole('button', { name: 'Retry loading cameras' }));
    await waitFor(() => expect(listCameras).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(screen.queryByTestId('polygon-authoring-context')).toBeNull());
  } finally {
    globalThis.Image = origImage;
  }
});

it('propagates unsaved CameraZonePolicyPanel create-Zone draft into draft guard and notifies onUnauthorized on accessSetup 401 (F4 / F5)', async () => {
  const onDraftStateChange = vi.fn();
  const onUnauthorized = vi.fn();
  const restrictedZone: ZoneResponse = {
    ...zone,
    restrictionPolicy: 'AUTHORIZATION_REQUIRED',
  };
  const accessSetup = vi.fn().mockRejectedValue(new ApiError('http', 'Unauthorized', 401));
  const client = {
    listCameras: vi.fn().mockResolvedValue({
      items: [
        {
          id: cameraId,
          siteId,
          code: 'CAM-01',
          name: 'West Camera',
          externalId: 'cam-west',
          status: 'ACTIVE',
          type: 'ZONE',
          gateId: null,
          configurationVersion: 2,
          createdAt: zone.createdAt,
        },
      ],
      total: 1,
    }),
    listRegions: vi.fn().mockResolvedValue({ items: [region], total: 1 }),
    getCamera: vi.fn(),
    getCameraConfigurationReference: vi.fn(),
    readSavedPpePolicy: vi.fn().mockResolvedValue({
      cameraId,
      regionId: null,
      configurationVersion: 2,
      savedRevision: 2,
      policy: { mode: 'EXPLICIT', requiredPpe: ['HARD_HAT'] },
    }),
    accessSetup,
  } as unknown as SmartSiteManagementClient;

  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <ZonePpeCameraRegionPanel
        embedded
        apiUrl="http://localhost"
        client={client}
        token="token"
        sessionScope="scope-f4-f5"
        credentialId={1}
        siteId={siteId}
        initialCameraId={cameraId}
        zones={[restrictedZone]}
        onDraftStateChange={onDraftStateChange}
        onUnauthorized={onUnauthorized}
      />
    </QueryClientProvider>,
  );

  // F5: 401 on accessSetup notifies onUnauthorized
  await waitFor(() => expect(onUnauthorized).toHaveBeenCalledTimes(1));

  // F4: typing into Create Zone dialog emits dirty=true to parent draft guard
  fireEvent.click(await screen.findByRole('button', { name: 'Create Zone' }));
  const dialog = await screen.findByRole('dialog');
  fireEvent.change(within(dialog).getByLabelText('Zone name'), {
    target: { value: 'Unsaved Zone Draft' },
  });
  await waitFor(() =>
    expect(onDraftStateChange).toHaveBeenLastCalledWith({
      dirty: true,
      saving: false,
    }),
  );
});

it.each([false, true])(
  'restores the requested zone without granting on an unrelated fallback (unavailable=%s)',
  async (unavailable) => {
    const secondZone: ZoneResponse = {
      ...zone,
      id: '22222222-2222-4222-8222-222222222202',
      code: 'SUB',
      name: 'Substation Bay',
      restrictionPolicy: 'AUTHORIZATION_REQUIRED',
    };
    const onSelectZone = vi.fn();
    const client = {
      listCameras: vi.fn().mockResolvedValue({
        items: [
          {
            id: cameraId,
            siteId,
            code: 'CAM-01',
            name: 'West Camera',
            externalId: 'cam-west',
            status: 'ACTIVE',
            type: 'ZONE',
            gateId: null,
            configurationVersion: 2,
            createdAt: zone.createdAt,
          },
        ],
        total: 1,
      }),
      listRegions: vi.fn().mockResolvedValue({ items: [], total: 0 }),
      getCamera: vi.fn(),
      getCameraConfigurationReference: vi.fn(),
      readSavedPpePolicy: vi.fn().mockResolvedValue({
        cameraId,
        regionId: null,
        configurationVersion: 2,
        savedRevision: 2,
        policy: { mode: 'EXPLICIT', requiredPpe: ['HARD_HAT'] },
      }),
      accessSetup: vi.fn().mockResolvedValue({
        canReviewAssignments: true,
        canGrantContractorZones: true,
        canGrantWorkerZones: false,
        zones: [
          { id: zone.id, name: zone.name },
          { id: secondZone.id, name: secondZone.name },
        ],
        participations: [],
        contractorPermissions: [],
        assignments: [],
        workerPermissions: [],
        workers: [],
      }),
    } as unknown as SmartSiteManagementClient;

    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <ZonePpeCameraRegionPanel
          embedded
          apiUrl="http://localhost"
          client={client}
          token="token"
          sessionScope="scope-zone-return"
          credentialId={1}
          siteId={siteId}
          initialCameraId={cameraId}
          initialZoneId={secondZone.id}
          onSelectZone={onSelectZone}
          zones={unavailable ? [zone] : [zone, secondZone]}
        />
      </QueryClientProvider>,
    );

    const zonePicker = (await screen.findByLabelText('Select Zone')) as HTMLSelectElement;
    if (unavailable) {
      expect(zonePicker.value).toBe('');
      expect(screen.queryByRole('link', { name: /Manage access permissions/i })).toBeNull();
    } else {
      expect(zonePicker.value).toBe(secondZone.id);

      const grantLink = await screen.findByRole('link', { name: /Manage access permissions/i });
      expect(grantLink.getAttribute('href')).toBe(
        `/zone-permissions?siteId=${siteId}&zoneId=${secondZone.id}&cameraId=${cameraId}`,
      );
    }
    fireEvent.change(zonePicker, { target: { value: zone.id } });
    expect(onSelectZone).toHaveBeenCalledWith(zone.id);
  },
);
