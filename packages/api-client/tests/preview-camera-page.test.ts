import { afterEach, expect, it, vi } from 'vitest';
import { SmartSiteManagementClient } from '../src/management';
const siteId = '11111111-1111-4111-8111-111111111111';
const camera = {
  id: '22222222-2222-4222-8222-222222222222',
  siteId,
  externalId: 'camera',
  code: 'C1',
  name: 'Camera',
  status: 'ACTIVE',
  configurationVersion: 1,
  createdAt: '2026-11-04T00:00:00Z',
};
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
it('uses the scoped read-only path and preserves raw page counts', async () => {
  const fetcher = vi.fn().mockResolvedValue(
    new Response(JSON.stringify({ items: [camera], total: 21 }), {
      headers: { 'content-type': 'application/json' },
    }),
  );
  vi.stubGlobal('fetch', fetcher);
  const page = await new SmartSiteManagementClient('https://backend.example').listPreviewCameras(
    'secret',
    siteId,
    { offset: 20, limit: 20 },
  );
  expect(page.total).toBe(21);
  expect(fetcher).toHaveBeenCalledTimes(1);
  const [url, init] = fetcher.mock.calls[0]!;
  expect(url).toBe(
    `https://backend.example/api/v1/sites/${siteId}/preview-cameras?offset=20&limit=20`,
  );
  expect(init).toMatchObject({
    cache: 'no-store',
    redirect: 'error',
    headers: { Authorization: 'Bearer secret' },
  });
});
it('refuses cross-site, duplicate, invalid-revision and over-limit pages', async () => {
  for (const items of [
    [{ ...camera, siteId: 'other' }],
    [camera, camera],
    [{ ...camera, configurationVersion: 0 }],
  ]) {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ items, total: 30 }), {
          headers: { 'content-type': 'application/json' },
        }),
      ),
    );
    await expect(
      new SmartSiteManagementClient('https://backend.example').listPreviewCameras('t', siteId, {
        limit: 1,
      }),
    ).rejects.toMatchObject({ code: 'invalid-response' });
  }
});
it('rejects invalid paging before fetch and accepts a successful empty page', async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValue(
      new Response('{"items":[],"total":0}', { headers: { 'content-type': 'application/json' } }),
    );
  vi.stubGlobal('fetch', fetcher);
  const client = new SmartSiteManagementClient('https://backend.example');
  await expect(client.listPreviewCameras('t', siteId, { offset: -1 })).rejects.toBeInstanceOf(
    RangeError,
  );
  await expect(client.listPreviewCameras('t', siteId, { limit: 101 })).rejects.toBeInstanceOf(
    RangeError,
  );
  expect(fetcher).not.toHaveBeenCalled();
  expect(await client.listPreviewCameras('t', siteId)).toEqual({ items: [], total: 0 });
});
it('rejects wrong camera IDs, malformed or oversized payloads, and honours abort signals', async () => {
  const client = new SmartSiteManagementClient('https://backend.example');
  for (const body of [
    JSON.stringify({ items: [{ ...camera, id: 'not-a-uuid' }], total: 1 }),
    '{',
    'null',
    JSON.stringify({ items: 'not-an-array', total: 0 }),
    JSON.stringify({ items: [camera], total: 0 }),
    JSON.stringify({ items: [{ ...camera, name: 'x'.repeat(256_001) }], total: 1 }),
  ]) {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(new Response(body, { headers: { 'content-type': 'application/json' } })),
    );
    await expect(client.listPreviewCameras('t', siteId)).rejects.toMatchObject({
      code: 'invalid-response',
    });
  }
  const controller = new AbortController();
  vi.stubGlobal(
    'fetch',
    vi.fn(() => new Promise<Response>(() => {})),
  );
  const pending = client.listPreviewCameras('t', siteId, {}, { signal: controller.signal });
  controller.abort();
  await expect(pending).rejects.toMatchObject({ code: 'cancelled' });
});

it('allows a valid WAN response taking over 3s within the default 8s budget', async () => {
  vi.useFakeTimers();
  const fetcher = vi.fn((_url: string, init?: RequestInit) => {
    return new Promise<Response>((resolve, reject) => {
      const timer = setTimeout(() => {
        resolve(
          new Response(JSON.stringify({ items: [camera], total: 1 }), {
            headers: { 'content-type': 'application/json' },
          }),
        );
      }, 4_500);
      init?.signal?.addEventListener(
        'abort',
        () => {
          clearTimeout(timer);
          reject(new DOMException('The operation was aborted.', 'AbortError'));
        },
        { once: true },
      );
    });
  });
  vi.stubGlobal('fetch', fetcher);

  const client = new SmartSiteManagementClient('https://backend.example');
  const pending = client.listPreviewCameras('secret', siteId);
  void pending.catch(() => {});
  await vi.advanceTimersByTimeAsync(4_500);

  await expect(pending).resolves.toEqual({ items: [camera], total: 1 });
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it('enforces a bounded 8s default timeout, honours explicit timeoutMs overrides, and keeps caller aborts cancelled', async () => {
  vi.useFakeTimers();
  const makeStalledFetch = () =>
    vi.fn((_url: string, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener(
          'abort',
          () => reject(new DOMException('The operation was aborted.', 'AbortError')),
          { once: true },
        );
      });
    });

  const client = new SmartSiteManagementClient('https://backend.example');

  // 1) Default budget stays strictly bounded at 8_000 ms (rejects as 'timeout', never hangs)
  vi.stubGlobal('fetch', makeStalledFetch());
  let settledDefault = false;
  const defaultPending = client.listPreviewCameras('secret', siteId);
  void defaultPending.catch(() => {
    settledDefault = true;
  });
  await vi.advanceTimersByTimeAsync(7_999);
  expect(settledDefault).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  await expect(defaultPending).rejects.toMatchObject({ code: 'timeout' });

  // 2) Explicit timeoutMs override still bounds waiting shorter when requested
  vi.stubGlobal('fetch', makeStalledFetch());
  const shortPending = client.listPreviewCameras('secret', siteId, {}, { timeoutMs: 1_500 });
  void shortPending.catch(() => {});
  await vi.advanceTimersByTimeAsync(1_500);
  await expect(shortPending).rejects.toMatchObject({ code: 'timeout' });

  // 3) Caller AbortSignal always cancels immediately as 'cancelled' (not 'timeout')
  vi.stubGlobal('fetch', makeStalledFetch());
  const controller = new AbortController();
  const abortedPending = client.listPreviewCameras('secret', siteId, {}, { signal: controller.signal });
  void abortedPending.catch(() => {});
  await vi.advanceTimersByTimeAsync(500);
  controller.abort();
  await expect(abortedPending).rejects.toMatchObject({ code: 'cancelled' });
});
