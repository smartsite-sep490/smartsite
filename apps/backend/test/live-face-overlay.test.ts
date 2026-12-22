import assert from 'node:assert/strict';
import { test } from 'node:test';
import sharp from 'sharp';
import type {
  CameraOverlayV2Frame,
  CameraMediaFrame,
  CameraPreviewDetection,
} from '@smartsite/contracts/camera-preview';
import { LiveFaceOverlay } from '../src/modules/cameras/live-face-overlay.js';
import type { LiveFaceMatch } from '../src/modules/cameras/live-face-matcher.js';
const person: CameraPreviewDetection = {
  confidence: 0.88,
  trackId: 7,
  active: false,
  label: 'person',
  alertState: 'COMPLIANT',
  boundingBox: { x1: 0.2, y1: 0.15, x2: 0.6, y2: 0.85 },
};
const match: LiveFaceMatch = {
  workerId: 'w',
  displayName: 'Test Worker',
  revision: '1',
  profileId: 'p',
};
async function fixture() {
  const image = await sharp({
    create: { width: 640, height: 360, channels: 3, background: '#123456' },
  })
    .jpeg()
    .toBuffer();
  let now = Date.now(),
    seq = 0;
  const controller = new AbortController();
  const config = { result: Promise.resolve<LiveFaceMatch | null>(match), valid: true, calls: 0 };
  let done: () => void = () => {};
  let observed: Promise<void>;
  const overlay = new LiveFaceOverlay(
    {
      async match(input) {
        assert.equal(input.siteId, 'site');
        assert.equal((await sharp(input.jpeg).metadata()).width, 256);
        config.calls++;
        const found = await config.result;
        setImmediate(done);
        return found;
      },
      async recheck() {
        return config.valid;
      },
    },
    'site',
    controller.signal,
    () => now,
  );
  function frame(people = [person], sessionId = 's', delay = 700) {
    now += delay;
    observed = new Promise((resolve) => {
      done = resolve;
    });
    const common = {
      sessionId,
      cameraExternalId: 'cam',
      sequenceNumber: String(++seq),
      capturedAt: new Date(now).toISOString(),
    };
    const raw: CameraMediaFrame = {
      ...common,
      type: 'media-frame',
      mediaVersion: 1,
      width: 640,
      height: 360,
      imageDataUrl: 'data:image/jpeg;base64,' + image.toString('base64'),
    };
    assert.equal(overlay.serialize(raw), JSON.stringify(raw));
    const analysis: CameraOverlayV2Frame = {
      ...common,
      type: 'overlay-metadata',
      sourceKind: 'LIVE',
      overlayVersion: 2,
      overlayStage: 'TRACKED_ANALYSIS',
      width: 1280,
      height: 720,
      detections: people,
      zoneDetections: people,
      zonePolygons: [],
    };
    const result = JSON.parse(overlay.serialize(analysis)) as typeof analysis;
    assert.deepEqual(result.detections, result.zoneDetections);
    assert.equal(people[0]?.liveFace, undefined);
    return result.detections[0]?.liveFace;
  }
  return { frame, config, controller, wait: () => observed };
}
test(
  'compliant subject requires two distinct observations, correct crop and current consent',
  { timeout: 4000 },
  async () => {
    const f = await fixture();
    assert.equal(f.frame(), undefined);
    await f.wait();
    assert.equal(f.frame(), undefined);
    await f.wait();
    f.config.valid = false;
    const name = f.frame();
    assert.equal(name?.displayName, match.displayName);
    assert.deepEqual(Object.keys(name!).sort(), ['displayName', 'expiresAt']);
    await f.wait();
    assert.equal(f.frame(), undefined);
    f.controller.abort();
  },
);
test(
  'overlap, session change, disappearance or jump invalidate a stable suggestion',
  { timeout: 6000 },
  async () => {
    for (const reset of ['overlap', 'session', 'gap', 'jump']) {
      const f = await fixture();
      f.frame();
      await f.wait();
      f.frame();
      await f.wait();
      assert.ok(f.frame(undefined, 's', 50));
      const people =
        reset === 'overlap'
          ? [person, { ...person, trackId: 2 }]
          : reset === 'jump'
            ? [{ ...person, boundingBox: { ...person.boundingBox, x1: 0.65, x2: 0.95 } }]
            : [person];
      assert.equal(
        f.frame(people, reset === 'session' ? 'new' : 's', reset === 'gap' ? 1200 : 50),
        undefined,
      );
      f.controller.abort();
    }
  },
);
test(
  'delayed Face result after loss of the track cannot label the replacement',
  { timeout: 4000 },
  async () => {
    const f = await fixture();
    let release!: (m: LiveFaceMatch) => void;
    f.config.result = new Promise((resolve) => {
      release = resolve;
    });
    f.frame();
    while (!f.config.calls) await new Promise((resolve) => setTimeout(resolve, 5));
    f.frame([]);
    release(match);
    await f.wait();
    f.frame();
    await f.wait();
    assert.equal(f.frame(undefined, 's', 100), undefined);
    f.controller.abort();
  },
);
