import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { DataSource } from 'typeorm';
import type { AuthService } from '../src/modules/auth/auth.service.js';
import type { CameraConfigurationService } from '../src/modules/cameras/camera-configuration.service.js';
import type { CameraBrowserUplinkService } from '../src/modules/cameras/camera-browser-uplink.service.js';
import { CameraConfigurationImageService } from '../src/modules/cameras/camera-configuration-image.service.js';
import { createTestConfig } from './support/config.js';
import {
  siteId,
  cameraId,
  otherId,
  baseNowMs,
  jpeg,
  status,
} from './support/camera-configuration-image-fixture.js';

function browserFixture() {
  let reads = 0;
  const state = {
    stopped: false,
    replaced: false,
    revision: 4,
    revoked: false,
    holdRead: undefined as Promise<void> | undefined,
    onRead: undefined as (() => void) | undefined,
    advanceFrame: false,
    now: baseNowMs,
  };
  const frame = {
    leaseId: otherId,
    sequence: 7,
    capturedAt: new Date(baseNowMs - 400).toISOString(),
    width: 120,
    height: 80,
    jpegBytes: jpeg,
  };
  const auth = {
    authenticate: async () => ({
      user: {
        id: otherId,
        isActive: true,
        mustChangePassword: false,
        roleAssignments: [{ role: 'SITE_MANAGER', siteId: state.revoked ? otherId : siteId }],
      },
    }),
  } as unknown as AuthService;
  const cameras = {
    get: async () => ({
      id: cameraId,
      siteId,
      externalId: 'camera-a',
      status: 'ACTIVE',
      configurationVersion: state.revision,
    }),
  } as unknown as CameraConfigurationService;
  const uplink = {
    isEnabled: () => true,
    readFreshFrame: async (_site: string, _camera: string, assigned?: { leaseId: string }) => {
      reads++;
      state.onRead?.();
      await state.holdRead;
      if (reads > 1 && state.stopped) return null;
      if (assigned && state.replaced) return null;
      if (assigned && state.advanceFrame) {
        state.now = baseNowMs + 1800;
        return { ...frame, sequence: 8, capturedAt: new Date(baseNowMs + 1400).toISOString() };
      }
      return frame;
    },
  } as unknown as CameraBrowserUplinkService;
  // An unavailable browser generation must not make initial configuration depend on AI boot.
  const database = {
    query: async () => [
      { generationId: cameraId, streamSessionId: otherId, hostId: 'edge', active: false },
    ],
  } as unknown as DataSource;
  const service = new CameraConfigurationImageService(
    createTestConfig(),
    auth,
    cameras,
    async () => {
      throw Error('AI must not be needed to draw a region');
    },
    () => state.now ?? baseNowMs,
    uplink,
    database,
  );
  return { service, state, pixelReads: () => reads };
}

test('a fresh browser capture supplies configuration before its AI generation can boot', async () => {
  const { service } = browserFixture();
  const image = await service.read('scoped-manager', siteId, cameraId);
  assert.equal(image.frame.sessionId, otherId);
  assert.equal(image.frame.sequenceNumber, '7');
  assert.equal(image.configurationVersion, 4);
  assert.equal(image.sourceKind, 'LIVE');
});

test('a newer verified same-lease frame replaces the image that aged during authorization', async () => {
  const f = browserFixture();
  f.state.advanceFrame = true;
  const image = await f.service.read('scoped-manager', siteId, cameraId);
  assert.equal(image.frame.sequenceNumber, '8');
  assert.equal(image.frame.capturedAt, new Date(baseNowMs + 1400).toISOString());
});

test('a stopped or replaced browser capture cannot release an earlier configuration image', async () => {
  for (const failure of ['stopped', 'replaced'] as const) {
    const { service, state } = browserFixture();
    state[failure] = true;
    await assert.rejects(service.read('scoped-manager', siteId, cameraId), status(503));
  }
});

test('browser configuration bootstrap still requires the requested Site role', async () => {
  const { service, state } = browserFixture();
  state.revoked = true;
  await assert.rejects(service.read('foreign-manager', siteId, cameraId), status(403));
});

test('same-camera admission refuses a second request before reading any more browser pixels', async () => {
  const f = browserFixture();
  let release!: () => void;
  let entered!: () => void;
  f.state.holdRead = new Promise<void>((resolve) => {
    release = resolve;
  });
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  f.state.onRead = entered;
  const pending = f.service.read('scoped-manager', siteId, cameraId);
  await started;
  try {
    await assert.rejects(f.service.read('scoped-manager', siteId, cameraId), status(429));
    assert.equal(f.pixelReads(), 1);
  } finally {
    release();
  }
  await pending;
  await f.service.read('scoped-manager', siteId, cameraId);
});
