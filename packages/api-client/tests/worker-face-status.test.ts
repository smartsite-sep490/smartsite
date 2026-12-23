import { afterEach, expect, it, vi } from 'vitest';
import { SmartSiteManagementClient } from '../src/index';

afterEach(() => vi.unstubAllGlobals());

it('reads own face status with the selected Site and no Worker or biometric payload', async () => {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ status: 'ACTIVE' })));
  vi.stubGlobal('fetch', fetchMock);
  const client = new SmartSiteManagementClient('https://api.example.test');
  expect(await client.myWorkerFaceStatus('synthetic-token', 'site/one')).toEqual({
    status: 'ACTIVE',
  });
  const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
  expect(url).toBe('https://api.example.test/api/v1/sites/site%2Fone/workers/me/face-status');
  expect(init.method).toBe('GET');
  expect(new Headers(init.headers).get('Authorization')).toBe('Bearer synthetic-token');
  expect(init.body).toBeUndefined();
});

it('sends only the Worker-selected Safety Face purposes during personal confirmation', async () => {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ id: 'session-one' })));
  vi.stubGlobal('fetch', fetchMock);
  const client = new SmartSiteManagementClient('https://api.example.test');
  await Reflect.apply(client.confirmWorkerFaceConsent, client, [
    'session-one',
    'a'.repeat(64),
    ['SAFETY_MF05'],
  ]);
  const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
  expect(JSON.parse(init.body as string)).toEqual({
    consentToken: 'a'.repeat(64),
    workerConfirmed: true,
    safetyPurposes: ['SAFETY_MF05'],
  });
});

it('sends the live consent version only on explicit opt-in', async () => {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({ id: 'session-one' })));
  vi.stubGlobal('fetch', fetchMock);
  const client = new SmartSiteManagementClient('https://api.example.test');
  await client.confirmWorkerFaceConsent(
    'session-one',
    'a'.repeat(64),
    ['SAFETY_MF05'],
    'mf05-live-v1',
  );
  const [, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
  expect(JSON.parse(init.body as string)).toEqual({
    consentToken: 'a'.repeat(64),
    workerConfirmed: true,
    safetyPurposes: ['SAFETY_MF05'],
    liveConsentVersion: 'mf05-live-v1',
  });
});
