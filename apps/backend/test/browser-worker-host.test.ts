import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BrowserWorkerHost } from '../src/modules/cameras/browser-worker-host.js';

const site = '11111111-1111-4111-8111-111111111111';
const camera = '22222222-2222-4222-8222-222222222222';
const generation = '33333333-3333-4333-8333-333333333333';
const input = {
  siteId: site,
  cameraId: camera,
  cameraExternalId: 'new-camera',
  reader: { leaseId: '44444444-4444-4444-8444-444444444444', readerSecret: 'r'.repeat(43) },
  generation: {
    workerGenerationId: generation,
    streamSessionId: '44444444-4444-4444-8444-444444444444',
    secret: 'g'.repeat(43),
    expiresAt: new Date(Date.now() + 60000).toISOString(),
  },
};

test('browser host start sends private handoff only to fixed trusted origin and verifies status', async () => {
  const calls: { url: string; init?: RequestInit }[] = [];
  const host = new BrowserWorkerHost('https://trusted.example', 'server-token', (async (
    url,
    init,
  ) => {
    calls.push({ url: String(url), init });
    return Response.json({
      state: calls.length === 2 ? 'STOPPED' : 'RUNNING',
      generationId: generation,
    });
  }) as typeof fetch);
  await host.start(input);
  await host.stop(site, camera, generation);
  assert.equal(calls.length, 2);
  assert.equal(
    calls[0]!.url,
    `https://trusted.example/v1/browser-workers/${site}/${camera}/${generation}/start`,
  );
  assert.equal(calls[0]!.init?.redirect, 'error');
  assert.equal(new Headers(calls[0]!.init?.headers).get('x-smartsite-camera-id'), camera);
  assert.equal(JSON.parse(String(calls[0]!.init?.body)).reader.siteId, site);
  assert.ok(!calls[0]!.url.includes(input.reader.readerSecret));
});

test('ambiguous start is fenced by confirmed stop; failed fencing never reports safe failure', async () => {
  for (const stopped of [true, false]) {
    let calls = 0;
    const host = new BrowserWorkerHost('https://trusted.example', 'server-token', (async () => {
      calls++;
      if (calls === 1) throw new Error('private transport details');
      return Response.json({ state: stopped ? 'STOPPED' : 'RUNNING', generationId: generation });
    }) as typeof fetch);
    await assert.rejects(
      host.start(input),
      stopped ? /start failed; worker stopped/ : /stop was not confirmed/,
    );
    assert.equal(calls, 2);
  }
});

test('wrong generation, redirects and malformed replies never establish running or stopped ownership', async () => {
  for (const reply of [
    () => Response.json({ state: 'RUNNING', generationId: camera }),
    () => new Response(null, { status: 302 }),
    () => Response.json({ state: 'STOPPED', generationId: generation, secret: 'bad' }),
  ]) {
    const host = new BrowserWorkerHost('https://trusted.example', 'server-token', (async () =>
      reply()) as typeof fetch);
    await assert.rejects(host.start(input));
  }
});
