import { afterEach, expect, it, vi } from 'vitest';
import { cameraSourceClient, SourceSetupError } from '../src/camera-source';
const id = '11111111-1111-4111-8111-111111111111';
const command = { commandId: id, expectedRevision: 4, expectedConfigurationVersion: 12 };
const result = {
  state: 'STARTED',
  commandId: id,
  sourceRevision: 4,
  currentGenerationId: id,
  configurationVersion: 12,
  viewRevision: 7,
  bundleSha256: 'a'.repeat(64),
};
afterEach(() => vi.unstubAllGlobals());
it('posts only the public resume command and validates the configuration-bound startup result', async () => {
  const request = vi.fn<typeof fetch>(async () => Response.json(result));
  vi.stubGlobal('fetch', request);
  expect(
    await cameraSourceClient.resume!(
      'https://api.example.test',
      'token',
      'site',
      'camera',
      'edge',
      command,
      new AbortController().signal,
    ),
  ).toEqual(result);
  expect(request.mock.calls[0]?.[0]).toBe(
    'https://api.example.test/api/v1/sites/site/cameras/camera/source-hosts/edge/resume',
  );
  expect(JSON.parse(String(request.mock.calls[0]?.[1]?.body))).toEqual(command);
});
it('rejects wrong revision, hash or running-source-only response without retrying', async () => {
  for (const changed of [
    { configurationVersion: 13 },
    { sourceRevision: 5 },
    { bundleSha256: 'wrong' },
    { state: 'RUNNING' },
  ]) {
    const request = vi.fn<typeof fetch>(async () => Response.json({ ...result, ...changed }));
    vi.stubGlobal('fetch', request);
    await expect(
      cameraSourceClient.resume!(
        'https://api.example.test',
        'token',
        'site',
        'camera',
        'edge',
        command,
        new AbortController().signal,
      ),
    ).rejects.toBeInstanceOf(SourceSetupError);
    expect(request).toHaveBeenCalledTimes(1);
  }
});

it('attaches valid bounded BackendErrorEnvelope code and backendMessage to SourceSetupError on 409 without leaking raw text into Error.message', async () => {
  const envelope = {
    success: false,
    statusCode: 409,
    code: 'CONFLICT',
    message: 'Accepted camera configuration or source owner changed',
    requestId: 'req-resume-409',
    timestamp: '2026-12-03T12:30:00.000Z',
    path: '/api/v1/sites/site/cameras/camera/source-hosts/edge/resume',
  };
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(
      async () =>
        new Response(JSON.stringify(envelope), {
          status: 409,
          headers: { 'content-type': 'application/json; charset=utf-8' },
        }),
    ),
  );

  let caught: unknown;
  try {
    await cameraSourceClient.resume!(
      'https://api.example.test',
      'token',
      'site',
      'camera',
      'edge',
      command,
      new AbortController().signal,
    );
  } catch (error) {
    caught = error;
  }

  expect(caught).toBeInstanceOf(SourceSetupError);
  const setupError = caught as SourceSetupError & {
    code?: string;
    backendMessage?: string;
    backendError?: unknown;
  };
  expect(setupError.status).toBe(409);
  expect(setupError.message).toBe('Camera source operation failed');
  expect(setupError.code).toBe('CONFLICT');
  expect(setupError.backendMessage).toBe('Accepted camera configuration or source owner changed');
  expect(setupError.backendError).toEqual(envelope);
});

it('fails safe with undefined backend metadata on empty, non-JSON, malformed, mismatched, or oversized (>16KB) 409/503 responses', async () => {
  const cases: Array<{ status: number; response: () => Response }> = [
    { status: 409, response: () => new Response(null, { status: 409 }) },
    {
      status: 409,
      response: () =>
        new Response('gateway error text', {
          status: 409,
          headers: { 'content-type': 'text/plain' },
        }),
    },
    {
      status: 409,
      response: () =>
        new Response('{not-json', {
          status: 409,
          headers: { 'content-type': 'application/json' },
        }),
    },
    {
      status: 409,
      response: () =>
        new Response(JSON.stringify({ message: 'Missing envelope fields' }), {
          status: 409,
          headers: { 'content-type': 'application/json' },
        }),
    },
    {
      status: 409,
      response: () =>
        new Response(
          JSON.stringify({
            success: false,
            statusCode: 400,
            code: 'CONFLICT',
            message: 'Accepted camera configuration or source owner changed',
            requestId: 'req-mismatch',
            timestamp: '2026-12-03T12:30:00.000Z',
            path: '/api/v1/test',
          }),
          { status: 409, headers: { 'content-type': 'application/json' } },
        ),
    },
    {
      status: 409,
      response: () =>
        new Response(
          JSON.stringify({
            success: false,
            statusCode: 409,
            code: 'CONFLICT',
            message: 'x'.repeat(17_000),
            requestId: 'req-big',
            timestamp: '2026-12-03T12:30:00.000Z',
            path: '/api/v1/test',
          }),
          { status: 409, headers: { 'content-type': 'application/json' } },
        ),
    },
    {
      status: 503,
      response: () => new Response('upstream unavailable', { status: 503 }),
    },
  ];

  for (const item of cases) {
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>(async () => item.response()),
    );
    let caught: unknown;
    try {
      await cameraSourceClient.resume!(
        'https://api.example.test',
        'token',
        'site',
        'camera',
        'edge',
        command,
        new AbortController().signal,
      );
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(SourceSetupError);
    const setupError = caught as SourceSetupError & {
      code?: string;
      backendMessage?: string;
      backendError?: unknown;
    };
    expect(setupError.status).toBe(item.status);
    expect(setupError.code).toBeUndefined();
    expect(setupError.backendMessage).toBeUndefined();
    expect(setupError.backendError).toBeUndefined();
  }
});
