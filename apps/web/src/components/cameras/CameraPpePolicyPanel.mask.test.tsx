// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ApiError } from '@smartsite/api-client';
import i18n from '../../i18n';
import { CameraPpePolicyPanel } from './CameraPpePolicyPanel';

const cameraId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const regionId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const base = { cameraId, regionId: null, configurationVersion: 4, savedRevision: 4 };
const receipt = {
  cameraId,
  configurationVersion: 5,
  viewRevision: 1,
  bundleSha256: 'a'.repeat(64),
  replayed: false,
};

afterEach(cleanup);

function clientFixture(adopted = false) {
  let current = adopted;
  const readSavedPpePolicy = vi.fn(async (_token, _site, _camera, region) => {
    if (current) throw new ApiError('http', 'Camera policy version cannot downgrade', 409);
    return {
      ...base,
      regionId: region,
      policy: {
        mode: 'EXPLICIT' as const,
        requiredPpe: [region ? ('GOGGLES' as const) : ('HARD_HAT' as const)],
      },
    };
  });
  const readSavedPpePolicyV21 = vi.fn(async (_token, _site, _camera, region) => ({
    ...base,
    regionId: region,
    policy: current
      ? {
          mode: 'EXPLICIT' as const,
          requiredPpe: region ? ['GOGGLES' as const] : ['HARD_HAT' as const, 'MASK' as const],
        }
      : null,
  }));
  const initializePpePolicyV21 = vi.fn(async (_token, _site, _camera, command) => {
    current = true;
    return { ...receipt, commandId: command.commandId };
  });
  return {
    readSavedPpePolicy,
    readSavedPpePolicyV21,
    initializePpePolicyV21,
    listRegions: vi.fn().mockResolvedValue({
      items: [
        {
          id: regionId,
          cameraId,
          zoneId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
          version: 1,
          isActive: true,
          coordinateSpace: 'NORMALIZED_0_1',
          polygon: [
            { x: 0, y: 0 },
            { x: 1, y: 0 },
            { x: 1, y: 1 },
          ],
        },
      ],
      total: 1,
    }),
    initializePpePolicy: vi.fn(),
    updateCameraPpePolicy: vi.fn(),
    updateRegionPpePolicy: vi.fn(),
    activateRegionWithPpePolicy: vi.fn(),
    updateCameraPpePolicyV21: vi.fn().mockResolvedValue(receipt),
    updateRegionPpePolicyV21: vi.fn().mockResolvedValue(receipt),
    activateRegionWithPpePolicyV21: vi.fn().mockResolvedValue(receipt),
  };
}

async function show(client: ReturnType<typeof clientFixture>) {
  await i18n.changeLanguage('en');
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <CameraPpePolicyPanel
        cameraId={cameraId}
        canWrite
        expandSignal={1}
        context={{
          client,
          token: 'synthetic',
          siteId: 'site-test',
          setupKey: ['mask-panel'],
          onUnauthorized: vi.fn(),
        }}
      />
    </QueryClientProvider>,
  );
}

it('reloads an adopted Mask policy without falling back to the downgrade-denied legacy endpoint', async () => {
  const client = clientFixture(true);
  await show(client);
  const mask = await screen.findByRole('checkbox', { name: 'Mask' });
  expect((mask as HTMLInputElement).checked).toBe(true);
  expect(client.readSavedPpePolicy).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Save PPE policy' }));
  await waitFor(() => expect(client.updateCameraPpePolicyV21).toHaveBeenCalledTimes(1));
  expect(client.updateCameraPpePolicy).not.toHaveBeenCalled();
});

it('blocks mixed revisions on mask upgrade and retains the draft while reloading region rules', async () => {
  const client = clientFixture();
  let stale = true;
  const read = client.readSavedPpePolicy.getMockImplementation()!;
  client.readSavedPpePolicy.mockImplementation(async (token, site, camera, region) => {
    const result = await read(token, site, camera, region);
    return region && stale ? { ...result, configurationVersion: 3 } : result;
  });
  await show(client);
  const mask = await screen.findByRole('checkbox', { name: 'Mask' });
  await screen.findByTestId(`camera-ppe-region-card-${regionId}`);
  fireEvent.click(mask);
  const save = screen.getByRole('button', { name: 'Save PPE policy' }) as HTMLButtonElement;
  await waitFor(() => expect(save.disabled).toBe(true));
  fireEvent.click(save);
  expect(client.initializePpePolicyV21).not.toHaveBeenCalled();
  stale = false;
  fireEvent.click(await screen.findByRole('button', { name: 'Reload PPE policies' }));
  await waitFor(() => expect(save.disabled).toBe(false));
  expect((screen.getByRole('checkbox', { name: 'Mask' }) as HTMLInputElement).checked).toBe(true);
  fireEvent.click(save);
  await waitFor(() => expect(client.initializePpePolicyV21).toHaveBeenCalledTimes(1));
  expect(client.initializePpePolicyV21.mock.calls[0]?.[3]).toMatchObject({
    expectedConfigurationVersion: 4,
    policy: { mode: 'EXPLICIT', requiredPpe: ['HARD_HAT', 'MASK'] },
    regionPolicies: [{ regionId, policy: { mode: 'EXPLICIT', requiredPpe: ['GOGGLES'] } }],
  });
});

it('upgrades only on explicit save and retains every active Region policy', async () => {
  const client = clientFixture();
  await show(client);
  const mask = await screen.findByRole('checkbox', { name: 'Mask' });
  await waitFor(() =>
    expect(client.readSavedPpePolicy).toHaveBeenCalledWith(
      'synthetic',
      'site-test',
      cameraId,
      regionId,
      expect.anything(),
    ),
  );
  expect(client.initializePpePolicyV21).not.toHaveBeenCalled();
  fireEvent.click(mask);
  fireEvent.click(screen.getByRole('button', { name: 'Save PPE policy' }));
  await waitFor(() => expect(client.initializePpePolicyV21).toHaveBeenCalledTimes(1));
  expect(client.initializePpePolicyV21.mock.calls[0]?.[3]).toMatchObject({
    expectedConfigurationVersion: 4,
    policy: { mode: 'EXPLICIT', requiredPpe: ['HARD_HAT', 'MASK'] },
    regionPolicies: [{ regionId, policy: { mode: 'EXPLICIT', requiredPpe: ['GOGGLES'] } }],
  });
  expect(client.updateCameraPpePolicy).not.toHaveBeenCalled();
});

it('keeps a five-item camera on its existing version when Mask is not selected', async () => {
  const client = clientFixture();
  await show(client);
  await screen.findByRole('checkbox', { name: 'Mask' });
  fireEvent.click(screen.getByRole('button', { name: 'Save PPE policy' }));
  await waitFor(() => expect(client.updateCameraPpePolicy).toHaveBeenCalledTimes(1));
  expect(client.initializePpePolicyV21).not.toHaveBeenCalled();
});

it('reloads Region queries under the new version after adoption denies legacy reads', async () => {
  const client = clientFixture();
  await show(client);
  fireEvent.click(await screen.findByRole('checkbox', { name: 'Mask' }));
  await waitFor(() =>
    expect(client.readSavedPpePolicy).toHaveBeenCalledWith(
      'synthetic',
      'site-test',
      cameraId,
      regionId,
      expect.anything(),
    ),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Save PPE policy' }));
  await waitFor(() => expect(client.initializePpePolicyV21).toHaveBeenCalledTimes(1));
  await waitFor(() =>
    expect(client.readSavedPpePolicyV21).toHaveBeenCalledWith(
      'synthetic',
      'site-test',
      cameraId,
      regionId,
      expect.anything(),
    ),
  );
});

it('retains the same versioned command and region bindings after a lost response', async () => {
  const client = clientFixture();
  client.initializePpePolicyV21.mockRejectedValueOnce(new ApiError('network', 'Response lost'));
  await show(client);
  fireEvent.click(await screen.findByRole('checkbox', { name: 'Mask' }));
  await waitFor(() =>
    expect(client.readSavedPpePolicy).toHaveBeenCalledWith(
      'synthetic',
      'site-test',
      cameraId,
      regionId,
      expect.anything(),
    ),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Save PPE policy' }));
  await waitFor(() => expect(client.initializePpePolicyV21).toHaveBeenCalledTimes(1));
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Save PPE policy' }).hasAttribute('disabled')).toBe(
      false,
    ),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Save PPE policy' }));
  await waitFor(() => expect(client.initializePpePolicyV21).toHaveBeenCalledTimes(2));
  expect(client.initializePpePolicyV21.mock.calls[1]?.[3]).toEqual(
    client.initializePpePolicyV21.mock.calls[0]?.[3],
  );
});
