import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import type { AccountResponse } from '@smartsite/api-client';
import type { CameraResponse } from '@smartsite/contracts/management';
import type { WebSession } from '../../features/auth/web-session';
import { getOpaqueTokenNonce } from '../ppe/zone-ppe-scope';
import { getOpaqueInstanceId } from './camera-setup-session';
import {
  clearMonitorCameraHandoff,
  MONITOR_CAMERA_HANDOFF_QUERY_PREFIX,
  MONITOR_CAMERA_HANDOFF_TTL_MS,
  readMonitorCameraHandoff,
  recordMonitorCameraHandoff,
  syncSetupCameraQueryToHandoff,
} from './monitor-camera-handoff';

const API_URL = 'https://backend.example';
const SITE_A = '11111111-1111-4111-8111-111111111111';
const SITE_B = '22222222-2222-4222-8222-222222222222';
const CAM_1 = '33333333-3333-4333-8333-333333333333';

const user = (overrides?: Partial<AccountResponse>): AccountResponse => ({
  id: 'user-1',
  username: 'manager',
  displayName: 'Site Manager',
  isActive: true,
  mustChangePassword: false,
  roleAssignments: [{ role: 'SITE_MANAGER', siteId: SITE_A }],
  ...overrides,
});

const camera = (overrides?: Partial<CameraResponse>): CameraResponse => ({
  type: 'ZONE',
  gateId: null,
  id: CAM_1,
  siteId: SITE_A,
  externalId: 'tapo-1',
  code: 'C1',
  name: 'Tapo',
  status: 'ACTIVE',
  configurationVersion: 5,
  createdAt: '2026-12-25T00:00:00.000Z',
  ...overrides,
});

const createManager = (snapshotOverrides?: Partial<ReturnType<WebSession['getSnapshot']>>) =>
  ({
    getSnapshot: () => ({
      token: 'tok-1',
      epoch: 1,
      expired: false,
      logoutUnconfirmed: false,
      passwordChanged: false,
      response: {
        accessToken: 'tok-1',
        tokenType: 'Bearer',
        accessTokenExpiresAt: '2026-12-26T00:00:00.000Z',
        refreshTokenExpiresAt: '2026-12-27T00:00:00.000Z',
        user: user(),
      },
      ...snapshotOverrides,
    }),
  }) as unknown as WebSession;

describe('monitor-camera-handoff', () => {
  it('records and reads an active ZONE camera exclusively via QueryCache within TTL and without raw tokens in keys', () => {
    const queryClient = new QueryClient();
    const manager = createManager();
    const account = user();
    const now = 1_000_000;

    recordMonitorCameraHandoff({
      queryClient,
      apiUrl: API_URL,
      manager,
      epoch: 1,
      accessToken: 'tok-1',
      user: account,
      siteId: SITE_A,
      cameras: [camera()],
      now,
    });

    const allKeys = queryClient
      .getQueryCache()
      .findAll({ queryKey: [MONITOR_CAMERA_HANDOFF_QUERY_PREFIX] })
      .map((q) => JSON.stringify(q.queryKey));
    expect(allKeys).toHaveLength(1);
    expect(allKeys[0]).not.toContain('tok-1');

    expect(
      readMonitorCameraHandoff({
        queryClient,
        apiUrl: API_URL,
        manager,
        epoch: 1,
        accessToken: 'tok-1',
        user: account,
        siteId: SITE_A,
        cameraId: CAM_1,
        now: now + MONITOR_CAMERA_HANDOFF_TTL_MS,
      }),
    ).toEqual(camera());

    expect(
      readMonitorCameraHandoff({
        queryClient,
        apiUrl: API_URL,
        manager,
        epoch: 1,
        accessToken: 'tok-1',
        user: account,
        siteId: SITE_A,
        cameraId: CAM_1,
        now: now + MONITOR_CAMERA_HANDOFF_TTL_MS + 1,
      }),
    ).toBeUndefined();
  });

  it('uses QueryCache as sole owner: queryClient.clear() and invalidateQueries() immediately invalidate handoff', async () => {
    const queryClient = new QueryClient();
    const manager = createManager();
    const account = user();
    const now = 2_000_000;

    recordMonitorCameraHandoff({
      queryClient,
      apiUrl: API_URL,
      manager,
      epoch: 1,
      accessToken: 'tok-1',
      user: account,
      siteId: SITE_A,
      cameras: [camera()],
      now,
    });

    await queryClient.invalidateQueries({ queryKey: [MONITOR_CAMERA_HANDOFF_QUERY_PREFIX] });
    expect(
      readMonitorCameraHandoff({
        queryClient,
        apiUrl: API_URL,
        manager,
        epoch: 1,
        accessToken: 'tok-1',
        user: account,
        siteId: SITE_A,
        cameraId: CAM_1,
        now: now + 100,
      }),
    ).toBeUndefined();

    recordMonitorCameraHandoff({
      queryClient,
      apiUrl: API_URL,
      manager,
      epoch: 1,
      accessToken: 'tok-1',
      user: account,
      siteId: SITE_A,
      cameras: [camera()],
      now,
    });
    queryClient.clear();
    expect(
      readMonitorCameraHandoff({
        queryClient,
        apiUrl: API_URL,
        manager,
        epoch: 1,
        accessToken: 'tok-1',
        user: account,
        siteId: SITE_A,
        cameraId: CAM_1,
        now: now + 100,
      }),
    ).toBeUndefined();
  });

  it('reads directly from an existing live camera-setup QueryCache entry and lets INACTIVE override prior handoff', () => {
    const queryClient = new QueryClient();
    const manager = createManager();
    const account = user();
    const now = 3_000_000;
    const setupScope = JSON.stringify([
      'main-web-session',
      API_URL,
      getOpaqueInstanceId(manager),
      1,
      account.id,
    ]);
    const nonce = getOpaqueTokenNonce(queryClient, 'tok-1');
    const camerasKey = [
      'camera-setup',
      API_URL,
      setupScope,
      account.id,
      nonce,
      account.roleAssignments,
      SITE_A,
      'cameras',
    ];

    queryClient.setQueryData(
      camerasKey,
      { pages: [{ items: [camera()], total: 1 }], pageParams: [0] },
      { updatedAt: now },
    );

    expect(
      queryClient.getQueryCache().findAll({ queryKey: [MONITOR_CAMERA_HANDOFF_QUERY_PREFIX] }),
    ).toHaveLength(0);
    expect(
      readMonitorCameraHandoff({
        queryClient,
        apiUrl: API_URL,
        manager,
        epoch: 1,
        accessToken: 'tok-1',
        user: account,
        siteId: SITE_A,
        cameraId: CAM_1,
        now: now + 100,
      }),
    ).toEqual(camera());

    recordMonitorCameraHandoff({
      queryClient,
      apiUrl: API_URL,
      manager,
      epoch: 1,
      accessToken: 'tok-1',
      user: account,
      siteId: SITE_A,
      cameras: [camera()],
      now,
    });
    queryClient.setQueryData(
      camerasKey,
      { pages: [{ items: [camera({ status: 'INACTIVE' })], total: 1 }], pageParams: [0] },
      { updatedAt: now + 50 },
    );
    expect(
      readMonitorCameraHandoff({
        queryClient,
        apiUrl: API_URL,
        manager,
        epoch: 1,
        accessToken: 'tok-1',
        user: account,
        siteId: SITE_A,
        cameraId: CAM_1,
        now: now + 100,
      }),
    ).toBeUndefined();
    expect(
      queryClient.getQueryCache().findAll({ queryKey: [MONITOR_CAMERA_HANDOFF_QUERY_PREFIX] }),
    ).toHaveLength(0);
  });

  it('isolates handoff across epoch, expiry, token, user, role, and unassigned sites', () => {
    const queryClient = new QueryClient();
    const manager = createManager();
    const account = user();

    recordMonitorCameraHandoff({
      queryClient,
      apiUrl: API_URL,
      manager,
      epoch: 1,
      accessToken: 'tok-1',
      user: account,
      siteId: SITE_A,
      cameras: [camera()],
      now: 10_000,
    });

    expect(
      readMonitorCameraHandoff({
        queryClient,
        apiUrl: API_URL,
        manager: createManager({ epoch: 2 }),
        epoch: 2,
        accessToken: 'tok-1',
        user: account,
        siteId: SITE_A,
        cameraId: CAM_1,
        now: 10_100,
      }),
    ).toBeUndefined();

    expect(
      readMonitorCameraHandoff({
        queryClient,
        apiUrl: API_URL,
        manager: createManager({ expired: true }),
        epoch: 1,
        accessToken: 'tok-1',
        user: account,
        siteId: SITE_A,
        cameraId: CAM_1,
        now: 10_100,
      }),
    ).toBeUndefined();

    expect(
      readMonitorCameraHandoff({
        queryClient,
        apiUrl: API_URL,
        manager,
        epoch: 1,
        accessToken: 'tok-other',
        user: account,
        siteId: SITE_A,
        cameraId: CAM_1,
        now: 10_100,
      }),
    ).toBeUndefined();

    expect(
      readMonitorCameraHandoff({
        queryClient,
        apiUrl: API_URL,
        manager,
        epoch: 1,
        accessToken: 'tok-1',
        user: user({ id: 'user-2' }),
        siteId: SITE_A,
        cameraId: CAM_1,
        now: 10_100,
      }),
    ).toBeUndefined();

    expect(
      readMonitorCameraHandoff({
        queryClient,
        apiUrl: API_URL,
        manager,
        epoch: 1,
        accessToken: 'tok-1',
        user: user({ roleAssignments: [{ role: 'SAFETY_OFFICER', siteId: SITE_A }] }),
        siteId: SITE_A,
        cameraId: CAM_1,
        now: 10_100,
      }),
    ).toBeUndefined();

    expect(
      readMonitorCameraHandoff({
        queryClient,
        apiUrl: API_URL,
        manager,
        epoch: 1,
        accessToken: 'tok-1',
        user: account,
        siteId: SITE_B,
        cameraId: CAM_1,
        now: 10_100,
      }),
    ).toBeUndefined();
  });

  it('never records GATE cameras and evicts cameras that turn INACTIVE', () => {
    const queryClient = new QueryClient();
    const manager = createManager();
    const account = user();

    recordMonitorCameraHandoff({
      queryClient,
      apiUrl: API_URL,
      manager,
      epoch: 1,
      accessToken: 'tok-1',
      user: account,
      siteId: SITE_A,
      cameras: [camera(), camera({ id: 'gate-1', type: 'GATE', gateId: 'g-1' })],
      now: 50_000,
    });
    expect(
      readMonitorCameraHandoff({
        queryClient,
        apiUrl: API_URL,
        manager,
        epoch: 1,
        accessToken: 'tok-1',
        user: account,
        siteId: SITE_A,
        cameraId: 'gate-1',
        now: 50_100,
      }),
    ).toBeUndefined();

    recordMonitorCameraHandoff({
      queryClient,
      apiUrl: API_URL,
      manager,
      epoch: 1,
      accessToken: 'tok-1',
      user: account,
      siteId: SITE_A,
      cameras: [camera({ status: 'INACTIVE' })],
      now: 50_200,
    });
    expect(
      readMonitorCameraHandoff({
        queryClient,
        apiUrl: API_URL,
        manager,
        epoch: 1,
        accessToken: 'tok-1',
        user: account,
        siteId: SITE_A,
        cameraId: CAM_1,
        now: 50_300,
      }),
    ).toBeUndefined();
  });

  it('syncs camera-setup infinite cameras and selected-camera queries and clears on 401/403 or invalidation', () => {
    const queryClient = new QueryClient();
    const manager = createManager();
    const account = user();
    const setupScope = JSON.stringify([
      'main-web-session',
      API_URL,
      getOpaqueInstanceId(manager),
      1,
      account.id,
    ]);
    const nonce = getOpaqueTokenNonce(queryClient, 'tok-1');
    const camerasKey = [
      'camera-setup',
      API_URL,
      setupScope,
      account.id,
      nonce,
      account.roleAssignments,
      SITE_A,
      'cameras',
    ];
    const selectedKey = [
      'camera-setup',
      API_URL,
      setupScope,
      account.id,
      nonce,
      account.roleAssignments,
      SITE_A,
      'selected-camera',
      CAM_1,
    ];

    syncSetupCameraQueryToHandoff({
      queryClient,
      apiUrl: API_URL,
      manager,
      epoch: 1,
      accessToken: 'tok-1',
      user: account,
      queryKey: camerasKey,
      actionType: 'success',
      data: { pages: [{ items: [camera()], total: 1 }] },
      now: 1000,
    });
    expect(
      readMonitorCameraHandoff({
        queryClient,
        apiUrl: API_URL,
        manager,
        epoch: 1,
        accessToken: 'tok-1',
        user: account,
        siteId: SITE_A,
        cameraId: CAM_1,
        now: 1100,
      }),
    ).toEqual(camera());

    syncSetupCameraQueryToHandoff({
      queryClient,
      apiUrl: API_URL,
      manager,
      epoch: 1,
      accessToken: 'tok-1',
      user: account,
      queryKey: camerasKey,
      actionType: 'invalidate',
      now: 1200,
    });
    expect(
      readMonitorCameraHandoff({
        queryClient,
        apiUrl: API_URL,
        manager,
        epoch: 1,
        accessToken: 'tok-1',
        user: account,
        siteId: SITE_A,
        cameraId: CAM_1,
        now: 1300,
      }),
    ).toBeUndefined();

    syncSetupCameraQueryToHandoff({
      queryClient,
      apiUrl: API_URL,
      manager,
      epoch: 1,
      accessToken: 'tok-1',
      user: account,
      queryKey: selectedKey,
      actionType: 'success',
      data: camera(),
      now: 1400,
    });
    expect(
      readMonitorCameraHandoff({
        queryClient,
        apiUrl: API_URL,
        manager,
        epoch: 1,
        accessToken: 'tok-1',
        user: account,
        siteId: SITE_A,
        cameraId: CAM_1,
        now: 1500,
      }),
    ).toEqual(camera());

    syncSetupCameraQueryToHandoff({
      queryClient,
      apiUrl: API_URL,
      manager,
      epoch: 1,
      accessToken: 'tok-1',
      user: account,
      queryKey: camerasKey,
      actionType: 'error',
      error: { status: 401 },
      now: 1550,
    });
    expect(
      readMonitorCameraHandoff({
        queryClient,
        apiUrl: API_URL,
        manager,
        epoch: 1,
        accessToken: 'tok-1',
        user: account,
        siteId: SITE_A,
        cameraId: CAM_1,
        now: 1560,
      }),
    ).toBeUndefined();

    recordMonitorCameraHandoff({
      queryClient,
      apiUrl: API_URL,
      manager,
      epoch: 1,
      accessToken: 'tok-1',
      user: account,
      siteId: SITE_A,
      cameras: [camera()],
      now: 1580,
    });
    syncSetupCameraQueryToHandoff({
      queryClient,
      apiUrl: API_URL,
      manager,
      epoch: 1,
      accessToken: 'tok-1',
      user: account,
      queryKey: camerasKey,
      actionType: 'error',
      error: { status: 403 },
      now: 1600,
    });
    expect(
      readMonitorCameraHandoff({
        queryClient,
        apiUrl: API_URL,
        manager,
        epoch: 1,
        accessToken: 'tok-1',
        user: account,
        siteId: SITE_A,
        cameraId: CAM_1,
        now: 1700,
      }),
    ).toBeUndefined();

    clearMonitorCameraHandoff(queryClient);
  });
});
