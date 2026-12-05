import { afterEach, expect, it, vi } from 'vitest';
import { SmartSiteManagementClient } from '../src/index';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const client = new SmartSiteManagementClient('https://api.example.test');
const args = ['token', id(1), id(2)] as const;
const command = {
  commandId: id(3),
  expectedConfigurationVersion: 4,
  policy: { mode: 'EXPLICIT', requiredPpe: ['GLOVES'] },
} as const;
const receipt = {
  commandId: id(3),
  cameraId: id(2),
  configurationVersion: 5,
  viewRevision: 1,
  bundleSha256: 'a'.repeat(64),
  replayed: true,
};
function reply(value: unknown) {
  const fetchMock = vi.fn<typeof fetch>(async () => Response.json(value));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}
afterEach(() => vi.unstubAllGlobals());

it('routes each command to its scoped endpoint and preserves replay receipts', async () => {
  const request = reply(receipt);
  expect(await client.initializePpePolicy(...args, { ...command, regionPolicies: [] })).toEqual(
    receipt,
  );
  expect(await client.updateCameraPpePolicy(...args, command)).toEqual(receipt);
  expect(await client.updateRegionPpePolicy(...args, id(4), command)).toEqual(receipt);
  expect(await client.activateRegionWithPpePolicy(...args, id(4), command)).toEqual(receipt);
  const base = `https://api.example.test/api/v1/sites/${id(1)}/cameras/${id(2)}/ppe-policy`;
  expect(request.mock.calls.map(([url, init]) => [url, init?.method])).toEqual([
    [base + '/initialize', 'POST'],
    [base, 'PATCH'],
    [base + '/regions/' + id(4), 'PATCH'],
    [base + '/regions/' + id(4) + '/activate', 'POST'],
  ]);
});

it('rejects receipts for a different command, camera, or saved revision', async () => {
  for (const invalid of [
    { ...receipt, commandId: id(9) },
    { ...receipt, cameraId: id(9) },
    { ...receipt, configurationVersion: 4 },
    { ...receipt, bundleSha256: 'invalid' },
  ]) {
    reply(invalid);
    await expect(client.updateCameraPpePolicy(...args, command)).rejects.toMatchObject({
      code: 'invalid-response',
    });
  }
});

const maskCommand = { ...command, policy: { mode: 'EXPLICIT', requiredPpe: ['MASK'] } } as const;

it('routes explicit v2.1 Mask commands without changing legacy endpoints', async () => {
  const request = reply(receipt);
  expect(
    await client.initializePpePolicyV21(...args, { ...maskCommand, regionPolicies: [] }),
  ).toEqual(receipt);
  expect(await client.updateCameraPpePolicyV21(...args, maskCommand)).toEqual(receipt);
  expect(await client.updateRegionPpePolicyV21(...args, id(4), maskCommand)).toEqual(receipt);
  expect(await client.activateRegionWithPpePolicyV21(...args, id(4), maskCommand)).toEqual(receipt);
  const base = `https://api.example.test/api/v1/sites/${id(1)}/cameras/${id(2)}/ppe-policy/v21`;
  expect(request.mock.calls.map(([url, init]) => [url, init?.method])).toEqual([
    [base + '/initialize', 'POST'],
    [base, 'PATCH'],
    [base + '/regions/' + id(4), 'PATCH'],
    [base + '/regions/' + id(4) + '/activate', 'POST'],
  ]);
});

it('keeps Mask out of legacy commands and rejects unsupported v2.1 requirements before fetch', async () => {
  const request = reply(receipt);
  await expect(
    client.updateCameraPpePolicy(...args, maskCommand as unknown as typeof command),
  ).rejects.toThrow(TypeError);
  for (const requiredPpe of [['HARNESS'], ['HOOK'], ['MASK', 'MASK']]) {
    await expect(
      client.updateCameraPpePolicyV21(...args, {
        ...maskCommand,
        policy: { mode: 'EXPLICIT', requiredPpe },
      } as unknown as typeof maskCommand),
    ).rejects.toThrow(TypeError);
  }
  expect(request).not.toHaveBeenCalled();
});

it('v2.1 reads verify scope and six-item policies while legacy reads reject Mask', async () => {
  const saved = {
    cameraId: id(2),
    regionId: null,
    configurationVersion: 5,
    savedRevision: 5,
    policy: maskCommand.policy,
  };
  const request = reply(saved);
  expect(await client.readSavedPpePolicyV21(...args)).toEqual(saved);
  expect(request.mock.calls[0]?.[0]).toBe(
    `https://api.example.test/api/v1/sites/${id(1)}/cameras/${id(2)}/ppe-policy/v21`,
  );
  await expect(client.readSavedPpePolicy(...args)).rejects.toMatchObject({
    code: 'invalid-response',
  });
  for (const invalid of [
    { ...saved, cameraId: id(9) },
    { ...saved, savedRevision: 6 },
    { ...saved, policy: { mode: 'INHERIT' } },
    { ...saved, policy: { mode: 'EXPLICIT', requiredPpe: ['HOOK'] } },
  ]) {
    reply(invalid);
    await expect(client.readSavedPpePolicyV21(...args)).rejects.toMatchObject({
      code: 'invalid-response',
    });
  }
  reply({ ...saved, regionId: id(4), policy: { mode: 'INHERIT' } });
  expect((await client.readSavedPpePolicyV21(...args, id(4))).policy).toEqual({ mode: 'INHERIT' });
});

it('v2.1 receipt checks reject another command or camera and invalid hashes', async () => {
  for (const invalid of [
    { ...receipt, commandId: id(9) },
    { ...receipt, cameraId: id(9) },
    { ...receipt, configurationVersion: 4 },
    { ...receipt, bundleSha256: 'invalid' },
  ]) {
    reply(invalid);
    await expect(client.updateCameraPpePolicyV21(...args, maskCommand)).rejects.toMatchObject({
      code: 'invalid-response',
    });
  }
});
