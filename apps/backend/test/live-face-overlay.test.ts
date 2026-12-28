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
  let observedSignal: AbortSignal | undefined;
  const overlay = new LiveFaceOverlay(
    {
      async match(input) {
        assert.equal(input.siteId, 'site');
        assert.equal((await sharp(input.jpeg).metadata()).width, 256);
        observedSignal = input.signal;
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
  let replay = () => {};
  function frame(
    people = [person],
    sessionId = 's',
    delay = 700,
    modelBoxes?: (typeof person.boundingBox)[],
    ahead = 0,
    payloadSize = 0,
    stepMs = 65,
  ) {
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
    for (let i = 1; i <= ahead; i++) {
      now += stepMs;
      overlay.serialize({
        ...raw,
        imageDataUrl: payloadSize ? 'x'.repeat(payloadSize) : raw.imageDataUrl,
        sequenceNumber: String(++seq),
        capturedAt: new Date(now).toISOString(),
      });
    }
    const analysis: CameraOverlayV2Frame = {
      ...common,
      type: 'overlay-metadata',
      sourceKind: 'LIVE',
      overlayVersion: 2,
      overlayStage: 'TRACKED_ANALYSIS',
      width: 1280,
      height: 720,
      ...(modelBoxes
        ? {
            modelObjects: {
              modelFamily: 'yolo11s' as const,
              experimental: true as const,
              scope: 'OBJECT_DETECTION_ONLY' as const,
              artifactId: 'fixture',
              artifactSha256: '0'.repeat(64),
              detections: modelBoxes.map((box) => ({
                classId: 0,
                className: 'Person' as const,
                confidence: 0.9,
                boundingBox: { ...box, coordinateSpace: 'NORMALIZED_0_1' as const },
              })),
            },
          }
        : {}),
      detections: people,
      zoneDetections: people,
      zonePolygons: [],
    };
    replay = () => {
      assert.equal(overlay.serialize(analysis), JSON.stringify(analysis));
    };
    const result = JSON.parse(overlay.serialize(analysis)) as typeof analysis;
    assert.deepEqual(result.detections, result.zoneDetections);
    assert.equal(people[0]?.liveFace, undefined);
    return result.detections[0]?.liveFace;
  }
  return {
    frame,
    replay: () => replay(),
    config,
    controller,
    wait: () => observed,
    now: () => now,
    lastSignal: () => observedSignal,
    stats: () => overlay.summary(),
  };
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
    assert.equal(f.lastSignal()?.aborted, true);
    assert.equal(f.controller.signal.aborted, false);
    release(match);
    await f.wait();
    f.frame();
    await f.wait();
    assert.equal(f.frame(undefined, 's', 100), undefined);
    assert.equal(f.frame(), undefined);
    await f.wait();
    assert.equal(f.frame(undefined, 's', 100)?.displayName, match.displayName);
    f.controller.abort();
  },
);

test(
  'a second raw person without a track suppresses an established name immediately',
  { timeout: 4000 },
  async () => {
    const f = await fixture();
    const box = person.boundingBox;
    f.frame(undefined, 's', 700, [box]);
    await f.wait();
    f.frame(undefined, 's', 700, [box]);
    await f.wait();
    assert.ok(f.frame(undefined, 's', 50, [box]));
    assert.equal(f.frame(undefined, 's', 50, [box, { ...box, x1: 0.45, x2: 0.85 }]), undefined);
    assert.equal(f.frame(undefined, 's', 50, [box]), undefined);
    f.controller.abort();
  },
);

test(
  'exact frame remains available when six newer video frames precede tracked analysis',
  { timeout: 4000 },
  async () => {
    const f = await fixture();
    for (let i = 0; i < 2; i++) {
      assert.equal(f.frame(undefined, 's', 300, undefined, 6), undefined);
      await f.wait();
    }
    assert.equal(f.frame(undefined, 's', 300, undefined, 6)?.displayName, match.displayName);
    f.controller.abort();
  },
);

test(
  'evicted, expired and over-budget pairs invalidate previous matching evidence',
  { timeout: 4000 },
  async () => {
    for (const [ahead, size, stepMs] of [
      [32, 0, 30],
      [31, 0, 65],
      [12, 380000, 65],
    ] as const) {
      const f = await fixture();
      f.frame();
      await f.wait();
      f.frame();
      await f.wait();
      assert.equal(f.frame(undefined, 's', 10)?.displayName, match.displayName);
      assert.equal(f.frame(undefined, 's', 300, undefined, ahead, size, stepMs), undefined);
      assert.equal(f.frame(undefined, 's', 10), undefined);
      f.controller.abort();
    }
  },
);

test(
  'live diagnostics distinguish pairing loss from withheld matches without identity data',
  { timeout: 4000 },
  async () => {
    const f = await fixture();
    f.frame(undefined, 's', 300, undefined, 32, 0, 30);
    f.config.result = Promise.resolve(null);
    f.frame();
    await f.wait();
    f.config.result = Promise.resolve(match);
    f.frame();
    await f.wait();
    f.frame();
    await f.wait();
    f.frame(undefined, 's', 10);
    assert.deepEqual(f.stats(), {
      trackedFrames: 5,
      rejectedPairs: 1,
      eligibleFrames: 4,
      capacitySkips: 0,
      matchRequests: 3,
      noCandidate: 1,
      noReference: 0,
      belowLiveBand: 0,
      scopeUnavailable: 0,
      deadline: 0,
      errors: 0,
      namedFrames: 1,
    });
    f.controller.abort();
  },
);

test(
  'replayed analysis neither counts as a second sample nor erases fresh evidence',
  { timeout: 4000 },
  async () => {
    const f = await fixture();
    assert.equal(f.frame(), undefined);
    await f.wait();
    f.replay();
    assert.equal(f.frame(), undefined);
    await f.wait();
    f.replay();
    assert.equal(f.frame(undefined, 's', 100)?.displayName, match.displayName);
    f.controller.abort();
  },
);

test(
  'slow HIGH matches agree on continuous video without extending the visible label lifetime',
  { timeout: 6000 },
  async () => {
    for (const valid of [true, false]) {
      const f = await fixture();
      try {
        for (let sample = 0; sample < 2; sample++) {
          let resolve!: (value: LiveFaceMatch) => void;
          f.config.result = new Promise((r) => {
            resolve = r;
          });
          assert.equal(f.frame(undefined, 's', 100), undefined);

          for (let i = 0; i < 4; i++) assert.equal(f.frame(undefined, 's', 400), undefined);
          if (sample === 1) f.config.valid = valid;
          resolve(match);
          await f.wait();
        }
        assert.equal(f.config.calls, 2);
        const shown = f.frame(undefined, 's', 100);
        assert.equal(shown?.displayName, valid ? match.displayName : undefined);
        if (shown) assert.equal(Date.parse(shown.expiresAt) - f.now(), 1300);
        await f.wait();
      } finally {
        f.controller.abort();
      }
    }
  },
);

test('two separate people: confirm the first HIGH promptly, then sample the waiting track', { timeout: 5000 }, async () => {
  const f = await fixture();
  const people = [
    { ...person, boundingBox: { ...person.boundingBox, x1: 0, x2: 0.4 } },
    { ...person, trackId: 8, boundingBox: { ...person.boundingBox, x1: 0.6, x2: 1 } },
  ];
  try {
    assert.equal(f.frame(people), undefined);
    await f.wait();
    assert.equal(f.frame(people), undefined);
    await f.wait();
    f.config.result = Promise.resolve(null);
    const shown = f.frame(people);
    await f.wait();
    assert.equal(shown?.displayName, match.displayName);
    // The third sample was for the other person. Its miss must not erase the first.
    assert.equal(f.frame(people, 's', 100)?.displayName, match.displayName);
    assert.equal(f.config.calls, 3);
  } finally {
    f.controller.abort();
  }
});

test(
  'one isolated continuous 1 Hz webcam track can show two fresh HIGH matches',
  { timeout: 6000 },
  async () => {
    for (const mode of ['stable', 'drift', 'second', 'skip', 'changed', 'expired', 'overlap']) {
      const f = await fixture();
      const slow = () => f.frame(undefined, 's', 1013);
      assert.equal(slow(), undefined);
      await f.wait();
      assert.equal(f.frame(undefined, 's', 1013, undefined, mode === 'skip' ? 1 : 0), undefined);
      await f.wait();
      const shifted = { ...person, boundingBox: { ...person.boundingBox, x1: 0.28, x2: 0.68 } };
      const other = {
        ...person,
        trackId: 8,
        boundingBox: { ...person.boundingBox, x1: 0.61, x2: 0.99 },
      };
      const people =
        mode === 'drift'
          ? [shifted]
          : mode === 'second'
            ? [person, other]
            : mode === 'changed'
              ? [{ ...person, trackId: 8 }]
              : mode === 'overlap'
                ? [person, { ...person, trackId: 8 }]
                : [person];
      assert.equal(
        f.frame(people, 's', mode === 'expired' ? 1200 : 1013)?.displayName,
        mode === 'stable' ? match.displayName : undefined,
        mode,
      );
      f.controller.abort();
    }
  },
);
