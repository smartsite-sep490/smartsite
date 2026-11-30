import { z } from 'zod';
import type { BrowserWorkerStartRequest } from '@smartsite/contracts/browser-worker-control';

export class BrowserWorkerOwnershipUncertainError extends Error {
  constructor() {
    super('Browser worker stop was not confirmed');
    this.name = 'BrowserWorkerOwnershipUncertainError';
  }
}

const replySchema = z
  .object({
    state: z.enum(['RUNNING', 'STOPPED']),
    generationId: z.uuid(),
  })
  .strict();

export interface BrowserWorkerStart {
  siteId: string;
  cameraId: string;
  cameraExternalId: BrowserWorkerStartRequest['cameraExternalId'];
  reader: Omit<BrowserWorkerStartRequest['reader'], 'siteId' | 'cameraId'>;
  generation: BrowserWorkerStartRequest['generation'];
}

/** Only callers that resolve a configured Site host may construct this adapter. */
export class BrowserWorkerHost {
  constructor(
    private readonly origin: string,
    private readonly token: string,
    private readonly fetcher: typeof fetch = globalThis.fetch,
  ) {}

  private async command(
    site: string,
    camera: string,
    generation: string,
    action: 'start' | 'stop' | 'status',
    body?: unknown,
  ) {
    for (const value of [site, camera, generation]) z.uuid().parse(value);
    const response = await this.fetcher(
      new URL(`/v1/browser-workers/${site}/${camera}/${generation}/${action}`, this.origin),
      {
        method: action === 'status' ? 'GET' : 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(action === 'status' ? 2000 : 8000),
        headers: {
          Authorization: 'Bearer ' + this.token,
          'Content-Type': 'application/json',
          'X-SmartSite-Camera-Id': camera,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
    );
    if (
      !response.ok ||
      response.headers.get('content-type')?.split(';')[0] !== 'application/json'
    ) {
      await response.body?.cancel();
      throw new Error('Browser worker host unavailable');
    }
    const reader = response.body?.getReader();
    if (!reader) throw new Error('Browser worker host unavailable');
    let text = '';
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        text += Buffer.from(value).toString('utf8');
        if (text.length > 4096) throw new Error('Browser worker response exceeded limit');
      }
      const reply = replySchema.parse(JSON.parse(text));
      if (reply.generationId.toLowerCase() !== generation.toLowerCase())
        throw new Error('Browser worker binding changed');
      return reply.state;
    } finally {
      await reader.cancel().catch(() => {});
    }
  }

  async start(input: BrowserWorkerStart): Promise<void> {
    const { siteId, cameraId, cameraExternalId, reader, generation } = input;
    try {
      const state = await this.command(siteId, cameraId, generation.workerGenerationId, 'start', {
        cameraExternalId,
        reader: { siteId, cameraId, ...reader },
        generation,
      });
      if (state !== 'RUNNING') throw new Error('Browser worker did not start');
    } catch {
      // A timed-out start may have spawned a child. Never release its generation until fenced.
      await this.stop(siteId, cameraId, generation.workerGenerationId);
      throw new Error('Browser worker start failed; worker stopped');
    }
  }

  async stop(site: string, camera: string, generation: string): Promise<void> {
    try {
      if ((await this.command(site, camera, generation, 'stop', {})) === 'STOPPED') return;
    } catch {
      /* Retain ownership if the host cannot confirm termination. */
    }
    throw new BrowserWorkerOwnershipUncertainError();
  }

  async state(site: string, camera: string, generation: string) {
    return this.command(site, camera, generation, 'status');
  }
}
