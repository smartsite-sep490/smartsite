// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { SmartSiteManagementClient } from '@smartsite/api-client';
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
  },
  { items: [region], total: 1, message: 'Saved regions enabled' },
  { items: [{ ...region, isActive: false }], total: 1, message: 'All linked regions are disabled' },
  { items: [{ ...region, isActive: false }], total: 3, message: 'More regions to check' },
])(
  'distinguishes $message without claiming worker readiness',
  async ({ items, total, message }) => {
    mount(items, total);
    const notice = await screen.findByTestId('region-link-next');
    expect(notice.textContent).toContain(message);
    fireEvent.click(within(notice).getByRole('button'));
    expect(document.activeElement?.textContent).toContain(
      'Existing Regions for this Camera & Zone',
    );
  },
);
