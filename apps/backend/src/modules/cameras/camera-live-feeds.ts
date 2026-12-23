import { HttpStatus } from '@nestjs/common';
import { PublicHttpException } from '../../common/http/public-http-exception.js';

interface Subscriber {
  stream: ReadableStreamDefaultController<Uint8Array>;
  skipPartial: boolean;
  detach: () => void;
}

interface Feed {
  stop: AbortController;
  headers: Promise<Response>;
  viewers: Set<Subscriber>;
  partial: boolean;
  started: boolean;
  release: () => void;
}

function busy(): never {
  throw new PublicHttpException(HttpStatus.TOO_MANY_REQUESTS, {
    code: 'RATE_LIMIT_EXCEEDED',
    message: 'Camera stream viewer limit reached',
  });
}

// Share only the transport. Parsing, authorization, freshness, tracking and Face
// enrichment remain independent for each reader. No buffered history on join.
export class CameraLiveFeeds {
  private readonly feeds = new Map<string, Feed>();
  private readonly upstreams = new Map<string, number>();
  private readonly viewers = new Map<string, number>();

  reserveViewer(cameraId: string) {
    return this.take(this.viewers, cameraId, 8, 16);
  }

  reserve(cameraId: string) {
    return this.take(this.upstreams, cameraId, 2, 4);
  }

  private take(counts: Map<string, number>, cameraId: string, perCamera: number, total: number) {
    const count = counts.get(cameraId) ?? 0;
    if (count >= perCamera || [...counts.values()].reduce((a, b) => a + b, 0) >= total) busy();
    counts.set(cameraId, count + 1);
    return () => {
      const left = (counts.get(cameraId) ?? 1) - 1;
      if (left > 0) counts.set(cameraId, left);
      else counts.delete(cameraId);
    };
  }

  async subscribe(
    cameraId: string,
    key: string,
    signal: AbortSignal,
    open: (signal: AbortSignal) => Promise<Response>,
    onJoin: (late: boolean) => void,
  ): Promise<Response> {
    signal.throwIfAborted();
    let feed = this.feeds.get(key);
    if (!feed) {
      const release = this.reserve(cameraId);
      const stop = new AbortController();
      feed = {
        stop,
        headers: Promise.resolve().then(() => open(stop.signal)),
        viewers: new Set(),
        partial: false,
        started: false,
        release,
      };
      this.feeds.set(key, feed);
      void this.pump(key, feed);
    }
    const active = feed;
    onJoin(active.started);
    let subscriber: Subscriber;
    const abort = () => {
      subscriber.stream.error(new Error('Viewer disconnected'));
      detach();
    };
    const detach = () => {
      signal.removeEventListener('abort', abort);
      active.viewers.delete(subscriber);
      if (!active.viewers.size) this.close(key, active);
    };
    const body = new ReadableStream<Uint8Array>(
      {
        start(stream) {
          subscriber = { stream, skipPartial: active.partial, detach };
          active.viewers.add(subscriber);
          signal.addEventListener('abort', abort, { once: true });
        },
        cancel: detach,
      },
      new ByteLengthQueuingStrategy({ highWaterMark: 1_048_576 }),
    );
    const response = await active.headers;
    signal.throwIfAborted();
    return new Response(response.body ? body : null, {
      status: response.status,
      headers: response.headers,
    });
  }

  private close(key: string, feed: Feed) {
    if (this.feeds.get(key) !== feed) return;
    this.feeds.delete(key);
    feed.release();
    feed.stop.abort();
  }

  private async pump(key: string, feed: Feed) {
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    const cancel = () => {
      void reader?.cancel().catch(() => {});
    };
    try {
      const response = await feed.headers;
      reader = response.body?.getReader();
      if (!reader || feed.stop.signal.aborted) return;
      feed.stop.signal.addEventListener('abort', cancel, { once: true });
      while (feed.viewers.size) {
        const chunk = await reader.read();
        if (chunk.done) break;
        if (!chunk.value.length) continue;
        if (chunk.value.length > 1_048_576) throw new Error('Invalid upstream chunk');
        feed.started = true;
        feed.partial = chunk.value.at(-1) !== 10;
        for (const sub of feed.viewers) {
          let data = chunk.value;
          if (sub.skipPartial) {
            const end = data.indexOf(10);
            if (end === -1) continue;
            sub.skipPartial = false;
            data = data.subarray(end + 1);
            if (!data.length) continue;
          }
          if ((sub.stream.desiredSize ?? 0) < data.length) {
            sub.stream.error(new Error('Viewer stalled'));
            sub.detach();
          } else sub.stream.enqueue(data);
        }
      }
    } catch {
      for (const sub of feed.viewers) {
        sub.stream.error(new Error('Camera upstream closed'));
        sub.detach();
      }
    } finally {
      feed.stop.signal.removeEventListener('abort', cancel);
      this.close(key, feed);
      cancel();
      for (const sub of feed.viewers) {
        sub.stream.close();
        sub.detach();
      }
    }
  }
}
