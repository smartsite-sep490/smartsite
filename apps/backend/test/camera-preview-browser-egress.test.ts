import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { DataSource } from 'typeorm';
import type { BackendEnvironment } from '../src/config/environment.js';
import { CameraStatus } from '../src/database/entities/enums.js';
import { UserRole } from '../src/database/entities/user.entity.js';
import type { AuthService, AuthenticatedUser } from '../src/modules/auth/auth.service.js';
import type { CameraConfigurationService } from '../src/modules/cameras/camera-configuration.service.js';
import { CameraBrowserUplinkService } from '../src/modules/cameras/camera-browser-uplink.service.js';
import { CameraPreviewService } from '../src/modules/cameras/camera-preview.service.js';

const SITE_A = '11111111-1111-4111-8111-111111111111';
const SITE_B = '22222222-2222-4222-8222-222222222222';
const CAMERA_ID = '33333333-3333-4333-8333-333333333333';
const LEASE_1 = '44444444-4444-4444-8444-444444444441';
const LEASE_2 = '44444444-4444-4444-8444-444444444442';
const VIEWER_USER = '55555555-5555-4555-8555-555555555555';
const VIEWER_SESSION = '66666666-6666-4666-8666-666666666666';

function makeValidJpeg(payloadBytes: number, fillByte: number): Buffer {
  const header = Buffer.from([
    0xff,
    0xd8, // SOI
    0xff,
    0xc0, // SOF0 (640x480)
    0x00,
    0x0b,
    0x08,
    0x01,
    0xe0,
    0x02,
    0x80,
    0x01,
    0x01,
    0x11,
    0x00,
    0xff,
    0xda, // SOS
    0x00,
    0x08,
    0x01,
    0x01,
    0x00,
    0x00,
    0x3f,
    0x00,
  ]);
  const eoi = Buffer.from([0xff, 0xd9]);
  const scanLen = Math.max(16, payloadBytes - header.length - eoi.length);
  return Buffer.concat([header, Buffer.alloc(scanLen, fillByte), eoi]);
}

type StoredRowState = {
  active: boolean;
  leaseId: string;
  sequence: number;
  width: number;
  height: number;
  capturedAtMs: number;
  jpegBytes: Buffer;
};

function buildUnitHarness() {
  let nowMs = Date.parse('2026-11-29T12:00:00.000Z');
  const state = {
    uplinkEnabled: true,
    previewSources: {} as Record<string, string>,
    viewerRole: UserRole.SAFETY_OFFICER as UserRole,
    viewerSiteId: SITE_A as string | null,
    viewerRevoked: false,
    cameraStatus: CameraStatus.ACTIVE,
    cameraExternalId: 'cam-browser-1',
    row: {
      active: true,
      leaseId: LEASE_1,
      sequence: 1,
      width: 640,
      height: 480,
      capturedAtMs: nowMs,
      jpegBytes: makeValidJpeg(96_000, 0x11),
    } as StoredRowState | null,
    frameQueries: [] as { sql: string; params: unknown[]; returnedJpegBytes: number }[],
    onBeforePollQuery: undefined as ((pollIndex: number) => void) | undefined,
  };

  const config = {
    get(key: keyof BackendEnvironment) {
      if (key === 'BROWSER_CAMERA_UPLINK_ENABLED') return state.uplinkEnabled;
      if (key === 'SMARTSITE_AI_PREVIEW_SOURCES') return state.previewSources;
      if (key === 'SMARTSITE_AI_SERVICE_TOKEN') return 'test-service-token';
      return undefined;
    },
  } as unknown as ConfigService<BackendEnvironment, true>;

  const auth = {
    authenticate: async () => {
      if (state.viewerRevoked) throw new UnauthorizedException();
      return {
        sessionId: VIEWER_SESSION,
        clientType: 'WEB',
        user: {
          id: VIEWER_USER,
          username: 'viewer',
          displayName: 'Viewer',
          isActive: true,
          mustChangePassword: false,
          roleAssignments: [{ role: state.viewerRole, siteId: state.viewerSiteId }],
        } satisfies Partial<AuthenticatedUser> as AuthenticatedUser,
      };
    },
  } as unknown as AuthService;

  const cameras = {
    get: async () => ({
      id: CAMERA_ID,
      siteId: SITE_A,
      externalId: state.cameraExternalId,
      type: 'ZONE',
      status: state.cameraStatus,
      code: 'CAM-B1',
      name: 'Browser Cam',
      configurationVersion: 1,
      createdAt: new Date('2026-11-29T00:00:00.000Z'),
    }),
  } as unknown as CameraConfigurationService;

  let readQueryCount = 0;
  const db = {
    query: async (sql: string, params: unknown[] = []) => {
      if (!sql.includes('FROM camera_browser_uplink_frame')) {
        return [];
      }
      readQueryCount += 1;
      state.onBeforePollQuery?.(readQueryCount);

      // Evaluate SQL predicates including assigned filter ($4/$5) and CASE byte skipping ($7/$8).
      const row = state.row;
      if (!row || !row.active) {
        state.frameQueries.push({ sql, params, returnedJpegBytes: 0 });
        return [];
      }
      const querySiteId = String(params[1] ?? '').toLowerCase();
      if (querySiteId !== SITE_A) {
        state.frameQueries.push({ sql, params, returnedJpegBytes: 0 });
        return [];
      }
      const assignedLease = typeof params[3] === 'string' ? params[3] : null;
      const afterSequence = Number(params[4] ?? 0);
      if (assignedLease && row.leaseId.toLowerCase() !== assignedLease.toLowerCase()) {
        state.frameQueries.push({ sql, params, returnedJpegBytes: 0 });
        return [];
      }
      if (row.sequence <= afterSequence) {
        state.frameQueries.push({ sql, params, returnedJpegBytes: 0 });
        return [];
      }

      const sqlSkipsUnchanged = sql.includes('CASE') && sql.includes('END AS jpeg_bytes');
      const skipLease = typeof params[6] === 'string' ? params[6] : null;
      const skipSeq = Number(params[7] ?? 0);
      const isUnchangedMatch =
        sqlSkipsUnchanged &&
        skipLease !== null &&
        row.leaseId.toLowerCase() === skipLease.toLowerCase() &&
        row.sequence <= skipSeq;

      const projected = {
        lease_id: row.leaseId,
        sequence: row.sequence,
        width: isUnchangedMatch ? null : row.width,
        height: isUnchangedMatch ? null : row.height,
        captured_at: new Date(row.capturedAtMs),
        jpeg_bytes: isUnchangedMatch ? null : row.jpegBytes,
      };
      state.frameQueries.push({
        sql,
        params,
        returnedJpegBytes: projected.jpeg_bytes ? projected.jpeg_bytes.byteLength : 0,
      });
      return [projected];
    },
  } as unknown as DataSource;

  const uplink = new CameraBrowserUplinkService(config, auth, cameras, db, () => nowMs);
  const preview = new CameraPreviewService(config, auth, cameras, globalThis.fetch, uplink);

  return {
    state,
    uplink,
    preview,
    advanceClock(ms: number) {
      nowMs += ms;
    },
    nowMs: () => nowMs,
  };
}

test('browser preview polling skips repeated JPEG DB transfer on unchanged frame while delivering new sequence and replacement lease', async () => {
  const h = buildUnitHarness();
  const jpeg1 = h.state.row!.jpegBytes;
  const jpeg2 = makeValidJpeg(92_000, 0x22);
  const jpeg3 = makeValidJpeg(88_000, 0x33);

  const abort = new AbortController();
  const stream = h.preview.video('tok', SITE_A, CAMERA_ID, abort.signal);
  try {
    const f1 = await stream.next();
    assert.equal(f1.done, false);
    assert.equal(f1.value?.sessionId, LEASE_1);
    assert.equal(f1.value?.sequenceNumber, '1');
    assert.equal(f1.value?.imageDataUrl, `data:image/jpeg;base64,${jpeg1.toString('base64')}`);

    // Poll queries #2..#6 are unchanged (LEASE_1, seq=1); query #7 gets seq=2 on LEASE_1;
    // query #8 gets replacement lease LEASE_2 starting back at seq=1.
    h.state.onBeforePollQuery = (queryNum) => {
      if (queryNum === 7) {
        h.state.row = {
          active: true,
          leaseId: LEASE_1,
          sequence: 2,
          width: 640,
          height: 480,
          capturedAtMs: h.nowMs(),
          jpegBytes: jpeg2,
        };
      } else if (queryNum === 8) {
        h.state.row = {
          active: true,
          leaseId: LEASE_2,
          sequence: 1,
          width: 640,
          height: 480,
          capturedAtMs: h.nowMs(),
          jpegBytes: jpeg3,
        };
      }
    };

    const f2 = await stream.next();
    assert.equal(f2.done, false);
    assert.equal(f2.value?.sessionId, LEASE_1);
    assert.equal(f2.value?.sequenceNumber, '2');
    assert.equal(f2.value?.imageDataUrl, `data:image/jpeg;base64,${jpeg2.toString('base64')}`);

    const f3 = await stream.next();
    assert.equal(f3.done, false);
    assert.equal(f3.value?.sessionId, LEASE_2);
    assert.equal(f3.value?.sequenceNumber, '1');
    assert.equal(f3.value?.imageDataUrl, `data:image/jpeg;base64,${jpeg3.toString('base64')}`);
  } finally {
    abort.abort();
    await stream.return(undefined);
  }

  // Initial read transferred jpeg1; the 5 identical polls (#2..#6) MUST transfer 0 JPEG bytes!
  assert.equal(h.state.frameQueries[0]?.returnedJpegBytes, jpeg1.byteLength);
  for (let i = 1; i <= 5; i += 1) {
    assert.equal(
      h.state.frameQueries[i]?.returnedJpegBytes,
      0,
      `identical poll #${i + 1} unexpectedly transferred JPEG bytes`,
    );
  }
  assert.equal(h.state.frameQueries[6]?.returnedJpegBytes, jpeg2.byteLength);
  assert.equal(h.state.frameQueries[7]?.returnedJpegBytes, jpeg3.byteLength);
});

test('unchanged polling still fails closed on stop, staleness, revoked viewer, capability-off, and source replacement without frozen LIVE', async () => {
  for (const scenario of [
    'stopped',
    'stale',
    'viewer_revoked',
    'capability_off',
    'source_replaced',
  ] as const) {
    const h = buildUnitHarness();
    const abort = new AbortController();
    const stream = h.preview.video('tok', SITE_A, CAMERA_ID, abort.signal);
    try {
      const first = await stream.next();
      assert.equal(first.done, false);

      // Let 1 unchanged poll pass cleanly first, then inject failure on the next tick.
      h.state.onBeforePollQuery = (queryNum) => {
        if (queryNum !== 3) return;
        if (scenario === 'stopped') h.state.row = null;
        if (scenario === 'stale') h.advanceClock(2000);
      };

      if (scenario === 'viewer_revoked') {
        setTimeout(() => {
          h.state.viewerRevoked = true;
        }, 200);
      } else if (scenario === 'capability_off') {
        setTimeout(() => {
          h.state.uplinkEnabled = false;
        }, 200);
      } else if (scenario === 'source_replaced') {
        setTimeout(() => {
          h.state.previewSources = { 'cam-browser-1': 'http://127.0.0.1:8090' };
        }, 200);
      }

      if (scenario === 'viewer_revoked') {
        await assert.rejects(stream.next(), (err: unknown) => err instanceof UnauthorizedException);
      } else {
        const done = await stream.next();
        assert.equal(
          done.done,
          true,
          `expected ${scenario} to terminate stream without frozen LIVE`,
        );
      }

      // Verify poll #2 (unchanged healthy) did NOT transfer JPEG bytes.
      assert.equal(h.state.frameQueries[1]?.returnedJpegBytes, 0);
    } finally {
      abort.abort();
      await stream.return(undefined);
    }
  }
});

test('AI/one-shot readFreshFrame callers retain existing null semantics for assigned lease/afterSequence and cross-site denial', async () => {
  const h = buildUnitHarness();
  const initial = await h.uplink.readFreshFrame(SITE_A, CAMERA_ID);
  assert.equal(initial?.leaseId, LEASE_1);
  assert.equal(initial?.sequence, 1);

  assert.equal(
    await h.uplink.readFreshFrame(SITE_A, CAMERA_ID, { leaseId: LEASE_1, afterSequence: 1 }),
    null,
  );
  assert.equal(
    await h.uplink.readFreshFrame(SITE_A, CAMERA_ID, { leaseId: LEASE_2, afterSequence: 0 }),
    null,
  );
  assert.equal(
    await h.uplink.readFreshFrame(SITE_B, CAMERA_ID, { leaseId: LEASE_1, afterSequence: 0 }),
    null,
  );
});
