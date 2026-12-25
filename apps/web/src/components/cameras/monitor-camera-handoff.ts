import { useEffect } from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import type { AccountResponse } from '@smartsite/api-client';
import type { CameraResponse } from '@smartsite/contracts/management';
import type { WebSession } from '../../features/auth/web-session';
import { getOpaqueTokenNonce } from '../ppe/zone-ppe-scope';
import { getOpaqueInstanceId } from './camera-setup-session';
import { canonicalizeRoleAssignments, hasMonitorRoleAccess } from './monitor-session-scope';

export const MONITOR_CAMERA_HANDOFF_QUERY_PREFIX = 'monitor-camera-handoff' as const;
export const MONITOR_CAMERA_HANDOFF_TTL_MS = 30_000;
const MAX_HANDOFF_ENTRIES = 32;

export function monitorCameraHandoffKey(scopeKey: string, siteId: string, cameraId: string) {
  return [MONITOR_CAMERA_HANDOFF_QUERY_PREFIX, scopeKey, siteId, cameraId] as const;
}

function normalizeApiUrl(apiUrl: string): string {
  return typeof apiUrl === 'string' ? apiUrl.trim().replace(/\/+$/, '') : '';
}

function hasAssignedSiteRole(
  user: Pick<AccountResponse, 'roleAssignments'>,
  siteId: string,
): boolean {
  if (!siteId || !Array.isArray(user.roleAssignments)) return false;
  return user.roleAssignments.some(
    (assignment) =>
      assignment.siteId === siteId &&
      (assignment.role === 'SITE_MANAGER' || assignment.role === 'SAFETY_OFFICER'),
  );
}

function isEligibleCamera(camera: unknown, siteId: string): camera is CameraResponse {
  if (!camera || typeof camera !== 'object') return false;
  const candidate = camera as Partial<CameraResponse>;
  return (
    typeof candidate.id === 'string' &&
    candidate.id.length > 0 &&
    candidate.siteId === siteId &&
    candidate.type !== 'GATE' &&
    candidate.status === 'ACTIVE' &&
    typeof candidate.externalId === 'string' &&
    candidate.externalId.trim().length > 0
  );
}

function extractHttpStatus(error: unknown): number | undefined {
  return error &&
    typeof error === 'object' &&
    'status' in error &&
    typeof (error as { status?: unknown }).status === 'number'
    ? (error as { status: number }).status
    : undefined;
}

function extractSetupCameras(resource: unknown, data: unknown): CameraResponse[] {
  if (!data || typeof data !== 'object') return [];
  if (resource === 'cameras' && 'pages' in data) {
    const pages = (data as { pages?: unknown }).pages;
    if (!Array.isArray(pages)) return [];
    return pages.flatMap((page) =>
      page && typeof page === 'object' && Array.isArray((page as { items?: unknown }).items)
        ? (page as { items: CameraResponse[] }).items
        : [],
    );
  }
  if (resource === 'selected-camera') {
    return [data as CameraResponse];
  }
  return [];
}

export interface MonitorHandoffSessionParams {
  apiUrl: string;
  manager: WebSession | undefined;
  epoch: number | undefined;
  accessToken: string | null | undefined;
  user: AccountResponse | null | undefined;
}

/**
 * Computes a deterministic, non-reversible opaque scope key only for an active,
 * non-expired, epoch- and token-matched managed WebSession.
 */
export function resolveManagedSessionBinding(params: MonitorHandoffSessionParams): string | null {
  const { apiUrl, manager, epoch, accessToken, user } = params;
  const normalizedApiUrl = normalizeApiUrl(apiUrl);
  if (!normalizedApiUrl || !manager || typeof manager.getSnapshot !== 'function') {
    return null;
  }
  if (typeof epoch !== 'number' || !Number.isSafeInteger(epoch) || epoch < 0) {
    return null;
  }
  const token = typeof accessToken === 'string' ? accessToken.trim() : '';
  if (!token || !user || !user.id || !hasMonitorRoleAccess(user)) {
    return null;
  }
  const snapshot = manager.getSnapshot();
  if (
    !snapshot ||
    snapshot.expired ||
    snapshot.logoutUnconfirmed ||
    snapshot.passwordChanged ||
    snapshot.epoch !== epoch ||
    snapshot.token !== accessToken
  ) {
    return null;
  }
  const rolesKey = canonicalizeRoleAssignments(user.roleAssignments);
  const snapshotUser = snapshot.response?.user;
  if (snapshotUser) {
    if (
      snapshotUser.id !== user.id ||
      snapshotUser.isActive === false ||
      snapshotUser.mustChangePassword === true ||
      canonicalizeRoleAssignments(snapshotUser.roleAssignments) !== rolesKey
    ) {
      return null;
    }
  }
  return JSON.stringify([normalizedApiUrl, getOpaqueInstanceId(manager), epoch, user.id, rolesKey]);
}

function matchesCameraSetupQueryKey(
  queryClient: QueryClient,
  queryKey: readonly unknown[],
  params: {
    apiUrl: string;
    manager: WebSession;
    epoch: number;
    accessToken: string;
    user: AccountResponse;
  },
): boolean {
  // Real useCameraSetupWorkspace queryKey shape:
  // [0]='camera-setup', [1]=apiUrl, [2]=session.sessionScope, [3]=user.id,
  // [4]=opaqueTokenNonce, [5]=roleAssignments, [6]=siteId|'sites', [7]='cameras'|'selected-camera'
  const expectedSetupScope = JSON.stringify([
    'main-web-session',
    normalizeApiUrl(params.apiUrl),
    getOpaqueInstanceId(params.manager),
    params.epoch,
    params.user.id,
  ]);
  return (
    queryKey[0] === 'camera-setup' &&
    queryKey[1] === params.apiUrl &&
    queryKey[2] === expectedSetupScope &&
    queryKey[3] === params.user.id &&
    queryKey[4] === getOpaqueTokenNonce(queryClient, params.accessToken)
  );
}

/**
 * Removes camera handoff entries from TanStack Query's QueryCache (sole owner of server state).
 */
export function clearMonitorCameraHandoff(queryClient: QueryClient, siteId?: string): void {
  if (!siteId) {
    queryClient.removeQueries({ queryKey: [MONITOR_CAMERA_HANDOFF_QUERY_PREFIX] });
    return;
  }
  queryClient.removeQueries({
    predicate: (query) =>
      query.queryKey[0] === MONITOR_CAMERA_HANDOFF_QUERY_PREFIX && query.queryKey[2] === siteId,
  });
}

function enforceHandoffBound(queryClient: QueryClient): void {
  const entries = queryClient
    .getQueryCache()
    .findAll({ queryKey: [MONITOR_CAMERA_HANDOFF_QUERY_PREFIX] });
  if (entries.length <= MAX_HANDOFF_ENTRIES) return;
  const sorted = [...entries].sort((a, b) => a.state.dataUpdatedAt - b.state.dataUpdatedAt);
  const excess = sorted.length - MAX_HANDOFF_ENTRIES;
  for (let i = 0; i < excess; i += 1) {
    const oldest = sorted[i];
    if (oldest) {
      queryClient.removeQueries({ queryKey: oldest.queryKey, exact: true });
    }
  }
}

/**
 * Stores observer-verified active camera handoff records exclusively inside TanStack Query's
 * QueryCache with bounded TTL and entry count. Never resets TTL from stale or older cached data.
 * Disabled or GATE cameras immediately evict their cache entry.
 */
export function recordMonitorCameraHandoff(
  params: MonitorHandoffSessionParams & {
    queryClient: QueryClient;
    siteId: string;
    cameras: readonly CameraResponse[];
    updatedAt?: number;
    now?: number;
  },
): void {
  const { queryClient, siteId, cameras, updatedAt, now } = params;
  const scopeKey = resolveManagedSessionBinding(params);
  if (!scopeKey || !params.user || !hasAssignedSiteRole(params.user, siteId)) {
    return;
  }
  const clockNow = now ?? Date.now();
  const recordedAt = updatedAt ?? clockNow;
  if (!Number.isFinite(recordedAt) || recordedAt <= 0 || !Number.isFinite(clockNow)) {
    return;
  }
  const age = clockNow - recordedAt;
  if (age < 0 || age > MONITOR_CAMERA_HANDOFF_TTL_MS) {
    for (const camera of cameras) {
      if (!camera || typeof camera !== 'object' || camera.siteId !== siteId || !camera.id) continue;
      queryClient.removeQueries({
        queryKey: monitorCameraHandoffKey(scopeKey, siteId, camera.id),
        exact: true,
      });
    }
    return;
  }
  let wroteEligible = false;
  for (const camera of cameras) {
    if (!camera || typeof camera !== 'object' || camera.siteId !== siteId || !camera.id) continue;
    const entryKey = monitorCameraHandoffKey(scopeKey, siteId, camera.id);
    const existing = queryClient.getQueryState<CameraResponse>(entryKey);
    if (
      existing &&
      existing.status === 'success' &&
      !existing.isInvalidated &&
      existing.dataUpdatedAt > recordedAt
    ) {
      continue;
    }
    if (isEligibleCamera(camera, siteId)) {
      if (!wroteEligible) {
        queryClient.setQueryDefaults([MONITOR_CAMERA_HANDOFF_QUERY_PREFIX], {
          gcTime: MONITOR_CAMERA_HANDOFF_TTL_MS,
          staleTime: MONITOR_CAMERA_HANDOFF_TTL_MS,
        });
        wroteEligible = true;
      }
      queryClient.setQueryData<CameraResponse>(entryKey, structuredClone(camera), {
        updatedAt: recordedAt,
      });
    } else {
      queryClient.removeQueries({ queryKey: entryKey, exact: true });
    }
  }
  if (wroteEligible) {
    enforceHandoffBound(queryClient);
  }
}

/**
 * Pure, O(1), side-effect-free read of the observer-written handoff entry in QueryCache.
 * Never mutates the cache and never scans unrelated setup queries during render.
 */
export function readMonitorCameraHandoff(
  params: MonitorHandoffSessionParams & {
    queryClient: QueryClient;
    siteId: string;
    cameraId: string;
    now?: number;
  },
): CameraResponse | undefined {
  const { queryClient, siteId, cameraId, now = Date.now() } = params;
  const scopeKey = resolveManagedSessionBinding(params);
  if (!scopeKey || !params.user || !cameraId || !hasAssignedSiteRole(params.user, siteId)) {
    return undefined;
  }
  const entryKey = monitorCameraHandoffKey(scopeKey, siteId, cameraId);
  const state = queryClient.getQueryState<CameraResponse>(entryKey);
  if (
    !state ||
    state.status !== 'success' ||
    state.isInvalidated ||
    state.error !== null ||
    !state.data
  ) {
    return undefined;
  }
  const age = now - state.dataUpdatedAt;
  if (!Number.isFinite(age) || age < 0 || age > MONITOR_CAMERA_HANDOFF_TTL_MS) {
    return undefined;
  }
  if (!isEligibleCamera(state.data, siteId) || state.data.id !== cameraId) {
    return undefined;
  }
  return state.data;
}

export type SetupHandoffSyncAction = 'success' | 'setData' | 'error' | 'invalidate';

export function syncSetupCameraQueryToHandoff(
  params: MonitorHandoffSessionParams & {
    queryClient: QueryClient;
    queryKey: readonly unknown[];
    actionType: SetupHandoffSyncAction;
    data?: unknown;
    error?: unknown;
    updatedAt?: number;
    now?: number;
  },
): void {
  const { queryClient, apiUrl, manager, epoch, accessToken, user, queryKey, actionType, data } =
    params;
  const scopeKey = resolveManagedSessionBinding(params);
  if (!scopeKey || !manager || typeof epoch !== 'number' || !accessToken || !user) {
    return;
  }
  if (
    !matchesCameraSetupQueryKey(queryClient, queryKey, {
      apiUrl,
      manager,
      epoch,
      accessToken,
      user,
    })
  ) {
    return;
  }
  const siteOrSection = queryKey[6];
  const resource = queryKey[7];
  if (actionType === 'error') {
    const status = extractHttpStatus(params.error);
    if (status === 401 || status === 403) {
      clearMonitorCameraHandoff(queryClient);
    } else if (status === 404 && typeof siteOrSection === 'string' && siteOrSection !== 'sites') {
      clearMonitorCameraHandoff(queryClient, siteOrSection);
    }
    return;
  }
  if (actionType === 'invalidate') {
    if (siteOrSection === 'sites') {
      clearMonitorCameraHandoff(queryClient);
    } else if (
      typeof siteOrSection === 'string' &&
      (resource === 'cameras' || resource === 'selected-camera')
    ) {
      clearMonitorCameraHandoff(queryClient, siteOrSection);
    }
    return;
  }
  if (typeof siteOrSection !== 'string' || siteOrSection === 'sites') {
    return;
  }
  const cameras = extractSetupCameras(resource, data);
  if (cameras.length > 0) {
    recordMonitorCameraHandoff({
      queryClient,
      apiUrl,
      manager,
      epoch,
      accessToken,
      user,
      siteId: siteOrSection,
      cameras,
      updatedAt: params.updatedAt,
      now: params.now,
    });
  }
}

/**
 * Observes live same-session camera-setup QueryCache updates only (no initial whole-cache
 * scan that could resurrect stale entries after denial/invalidation) while fresh API checks
 * remain compulsory for every monitoring view and media subscription.
 */
export function useMonitorCameraHandoffObserver(params: MonitorHandoffSessionParams): void {
  const { apiUrl, manager, epoch, accessToken, user } = params;
  const queryClient = useQueryClient();
  useEffect(() => {
    const binding = resolveManagedSessionBinding({ apiUrl, manager, epoch, accessToken, user });
    if (!binding) {
      clearMonitorCameraHandoff(queryClient);
      return;
    }
    const cache = queryClient.getQueryCache();
    return cache.subscribe((event) => {
      if (event.type !== 'updated') return;
      const type = event.action.type;
      if (type === 'success') {
        syncSetupCameraQueryToHandoff({
          queryClient,
          apiUrl,
          manager,
          epoch,
          accessToken,
          user,
          queryKey: event.query.queryKey,
          actionType: 'success',
          data: event.action.data,
          updatedAt: event.query.state.dataUpdatedAt,
        });
      } else if (type === 'error') {
        syncSetupCameraQueryToHandoff({
          queryClient,
          apiUrl,
          manager,
          epoch,
          accessToken,
          user,
          queryKey: event.query.queryKey,
          actionType: 'error',
          error: event.action.error,
        });
      } else if (type === 'invalidate') {
        syncSetupCameraQueryToHandoff({
          queryClient,
          apiUrl,
          manager,
          epoch,
          accessToken,
          user,
          queryKey: event.query.queryKey,
          actionType: 'invalidate',
        });
      }
    });
  }, [queryClient, apiUrl, manager, epoch, accessToken, user]);
}
