import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CameraLiveFeeds } from '../src/modules/cameras/camera-live-feeds.js';

test('a stalled subscriber is detached without stalling or closing the healthy viewer', async () => {
  const feeds = new CameraLiveFeeds();
  let source!: ReadableStreamDefaultController<Uint8Array>;
  let cancelled = false;
  const open = async () =>
    new Response(
      new ReadableStream<Uint8Array>({
        start(c) {
          source = c;
        },
        cancel() {
          cancelled = true;
        },
      }),
    );
  const signal = new AbortController().signal;
  const slow = await feeds.subscribe('a', 'generation', signal, open, () => {});
  const fast = await feeds.subscribe('a', 'generation', signal, open, () => {});
  const reader = fast.body!.getReader();
  for (let i = 0; i < 4; i++) {
    source.enqueue(new Uint8Array(512 * 1024));
    assert.equal((await reader.read()).done, false);
  }
  await assert.rejects(slow.body!.getReader().read(), /stalled/);
  assert.equal(cancelled, false);
  await reader.cancel();
  assert.equal(cancelled, true);
});

test('viewer admission remains bounded across camera generations and releases on exit', () => {
  const feeds = new CameraLiveFeeds();
  const a = Array.from({ length: 8 }, () => feeds.reserveViewer('a'));
  const b = Array.from({ length: 8 }, () => feeds.reserveViewer('b'));
  assert.throws(() => feeds.reserveViewer('c'));
  b.pop()!();
  assert.throws(() => feeds.reserveViewer('a'));
  feeds.reserveViewer('c')();
  for (const release of [...a, ...b]) release();
  feeds.reserveViewer('a')();
});
