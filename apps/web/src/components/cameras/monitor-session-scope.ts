import { useState } from 'react';
import type {
  AccountResponse,
  LoginResponse,
  SmartSiteManagementClient,
} from '@smartsite/api-client';
import { useAuth } from '../../features/auth/auth-session';
import type { WebSession } from '../../features/auth/web-session';

export type MonitorSessionSnapshot = Pick<LoginResponse, 'accessToken' | 'user'>;

interface MonitorScopeState {
  hasSession: boolean;
  token: string;
  userId: string;
  isActive: boolean;
  mustChangePassword: boolean;
  roles: string;
  propUserKey: string;
  snapshotResponse: LoginResponse | null;
  effectiveUser: AccountResponse | null;
  apiUrl: string;
  client: SmartSiteManagementClient;
  manager: WebSession | undefined;
  epoch: number | undefined;
  nonce: string;
}

export function canonicalizeRoleAssignments(
  assignments: readonly AccountResponse['roleAssignments'][number][],
): string {
  const entries = assignments.map((entry) => `${entry.role}\u0000${entry.siteId ?? ''}`).sort();
  return JSON.stringify(entries);
}

function userIdentityKey(user: AccountResponse | null | undefined): string {
  if (!user) return '';
  return `${user.id}\u0001${user.isActive ? '1' : '0'}\u0001${user.mustChangePassword ? '1' : '0'}\u0001${canonicalizeRoleAssignments(user.roleAssignments)}`;
}

function intersectAuthoritativeUsers(
  propUser: AccountResponse,
  snapshotUser: AccountResponse,
): AccountResponse {
  if (userIdentityKey(propUser) === userIdentityKey(snapshotUser)) {
    return snapshotUser;
  }
  const snapshotRoles = new Set(
    snapshotUser.roleAssignments.map((entry) => `${entry.role}\u0000${entry.siteId ?? ''}`),
  );
  return {
    ...snapshotUser,
    isActive: propUser.isActive && snapshotUser.isActive,
    mustChangePassword: propUser.mustChangePassword || snapshotUser.mustChangePassword,
    roleAssignments: propUser.roleAssignments.filter((entry) =>
      snapshotRoles.has(`${entry.role}\u0000${entry.siteId ?? ''}`),
    ),
  };
}

export function hasMonitorRoleAccess(user: AccountResponse | null | undefined): boolean {
  if (!user) return false;
  return Boolean(
    user.isActive &&
    !user.mustChangePassword &&
    user.roleAssignments.some(
      (assignment) =>
        Boolean(assignment.siteId) &&
        (assignment.role === 'SAFETY_OFFICER' || assignment.role === 'SITE_MANAGER'),
    ),
  );
}

export function isProvenManagedTokenRefresh(params: {
  manager: WebSession | undefined;
  epoch: number | undefined;
  previousToken: string;
  nextToken: string;
  nextEffectiveUser: AccountResponse | null;
  nextEffectiveRoles: string;
}): boolean {
  const { manager, epoch, previousToken, nextToken, nextEffectiveUser, nextEffectiveRoles } =
    params;
  if (!manager || typeof epoch !== 'number') return false;
  if (!previousToken.trim() || !nextToken.trim() || !nextEffectiveUser?.id) {
    return false;
  }
  const snapshot = manager.getSnapshot();
  if (snapshot.expired || snapshot.epoch !== epoch || snapshot.token !== nextToken) {
    return false;
  }
  const refreshedUser = snapshot.response?.user;
  if (!refreshedUser) return false;
  return (
    refreshedUser.id === nextEffectiveUser.id &&
    refreshedUser.isActive === nextEffectiveUser.isActive &&
    refreshedUser.mustChangePassword === nextEffectiveUser.mustChangePassword &&
    canonicalizeRoleAssignments(refreshedUser.roleAssignments) === nextEffectiveRoles
  );
}

/**
 * Keeps an opaque workspace scope nonce stable ONLY across a proven same-session managed
 * WebSession access-token refresh (same manager, same epoch, same client/apiUrl, same user,
 * unchanged roles/active/password flags, and matching non-expired refresh snapshot).
 *
 * Any logout/epoch increment, user/role/site-scope/status change (including SiteA -> SiteB
 * returned by `/auth/refresh` before `useCurrentUser` refetches), API origin/client swap, or
 * arbitrary standalone token rotation immediately rotates the nonce, reconciles the effective
 * user scope, and signals a workspace reset before old-scope catalog or preview pixels can render.
 */
export function useMonitorSessionIdentity<TSession extends MonitorSessionSnapshot>(params: {
  apiUrl: string;
  client: SmartSiteManagementClient;
  session: TSession | null | undefined;
}): {
  scope: string;
  resetting: boolean;
  effectiveSession: TSession | null;
  managerExpired: boolean;
} {
  const { apiUrl, client, session } = params;
  const { manager, epoch } = useAuth();

  const snapshot = manager && typeof epoch === 'number' ? manager.getSnapshot() : null;
  const managerExpired = Boolean(snapshot?.expired);
  const nextSnapshotResponse = snapshot?.response ?? null;
  const matchingSnapshotUser =
    session &&
    snapshot &&
    !snapshot.expired &&
    snapshot.epoch === epoch &&
    snapshot.token === session.accessToken &&
    snapshot.response &&
    snapshot.response.user.id === session.user.id
      ? snapshot.response.user
      : null;

  const hasSession = Boolean(session);
  const nextToken = session?.accessToken ?? '';
  const nextPropUserKey = userIdentityKey(session?.user);

  const [identity, setIdentity] = useState<MonitorScopeState>(() => {
    const initialEffectiveUser = session
      ? matchingSnapshotUser
        ? intersectAuthoritativeUsers(session.user, matchingSnapshotUser)
        : session.user
      : null;
    return {
      hasSession,
      token: nextToken,
      userId: initialEffectiveUser?.id ?? '',
      isActive: Boolean(initialEffectiveUser?.isActive),
      mustChangePassword: Boolean(initialEffectiveUser?.mustChangePassword),
      roles: initialEffectiveUser
        ? canonicalizeRoleAssignments(initialEffectiveUser.roleAssignments)
        : '',
      propUserKey: nextPropUserKey,
      snapshotResponse: nextSnapshotResponse,
      effectiveUser: initialEffectiveUser,
      apiUrl,
      client,
      manager,
      epoch,
      nonce: crypto.randomUUID(),
    };
  });

  const propUserChanged = identity.propUserKey !== nextPropUserKey;
  const snapshotResponseChanged = identity.snapshotResponse !== nextSnapshotResponse;

  let nextEffectiveUser: AccountResponse | null;
  if (!session) {
    nextEffectiveUser = null;
  } else if (snapshotResponseChanged && matchingSnapshotUser) {
    nextEffectiveUser = propUserChanged
      ? intersectAuthoritativeUsers(session.user, matchingSnapshotUser)
      : matchingSnapshotUser;
  } else if (propUserChanged || !identity.effectiveUser) {
    nextEffectiveUser = session.user;
  } else {
    nextEffectiveUser = identity.effectiveUser;
  }

  const nextEffectiveUserId = nextEffectiveUser?.id ?? '';
  const nextEffectiveIsActive = Boolean(nextEffectiveUser?.isActive);
  const nextEffectiveMustChangePassword = Boolean(nextEffectiveUser?.mustChangePassword);
  const nextEffectiveRoles = nextEffectiveUser
    ? canonicalizeRoleAssignments(nextEffectiveUser.roleAssignments)
    : '';

  const structuralChanged =
    identity.hasSession !== hasSession ||
    identity.userId !== nextEffectiveUserId ||
    identity.isActive !== nextEffectiveIsActive ||
    identity.mustChangePassword !== nextEffectiveMustChangePassword ||
    identity.roles !== nextEffectiveRoles ||
    identity.apiUrl !== apiUrl ||
    identity.client !== client ||
    identity.manager !== manager ||
    identity.epoch !== epoch;
  const tokenChanged = identity.token !== nextToken;

  let scope = identity.nonce;
  let resetting = false;

  if (structuralChanged) {
    const nextNonce = crypto.randomUUID();
    setIdentity({
      hasSession,
      token: nextToken,
      userId: nextEffectiveUserId,
      isActive: nextEffectiveIsActive,
      mustChangePassword: nextEffectiveMustChangePassword,
      roles: nextEffectiveRoles,
      propUserKey: nextPropUserKey,
      snapshotResponse: nextSnapshotResponse,
      effectiveUser: nextEffectiveUser,
      apiUrl,
      client,
      manager,
      epoch,
      nonce: nextNonce,
    });
    scope = nextNonce;
    resetting = true;
  } else if (tokenChanged) {
    if (
      session &&
      isProvenManagedTokenRefresh({
        manager,
        epoch,
        previousToken: identity.token,
        nextToken,
        nextEffectiveUser,
        nextEffectiveRoles,
      })
    ) {
      setIdentity({
        hasSession,
        token: nextToken,
        userId: nextEffectiveUserId,
        isActive: nextEffectiveIsActive,
        mustChangePassword: nextEffectiveMustChangePassword,
        roles: nextEffectiveRoles,
        propUserKey: nextPropUserKey,
        snapshotResponse: nextSnapshotResponse,
        effectiveUser: nextEffectiveUser,
        apiUrl,
        client,
        manager,
        epoch,
        nonce: identity.nonce,
      });
    } else {
      const nextNonce = crypto.randomUUID();
      setIdentity({
        hasSession,
        token: nextToken,
        userId: nextEffectiveUserId,
        isActive: nextEffectiveIsActive,
        mustChangePassword: nextEffectiveMustChangePassword,
        roles: nextEffectiveRoles,
        propUserKey: nextPropUserKey,
        snapshotResponse: nextSnapshotResponse,
        effectiveUser: nextEffectiveUser,
        apiUrl,
        client,
        manager,
        epoch,
        nonce: nextNonce,
      });
      scope = nextNonce;
      resetting = true;
    }
  } else if (
    propUserChanged ||
    snapshotResponseChanged ||
    identity.effectiveUser !== nextEffectiveUser
  ) {
    setIdentity({
      hasSession,
      token: nextToken,
      userId: nextEffectiveUserId,
      isActive: nextEffectiveIsActive,
      mustChangePassword: nextEffectiveMustChangePassword,
      roles: nextEffectiveRoles,
      propUserKey: nextPropUserKey,
      snapshotResponse: nextSnapshotResponse,
      effectiveUser: nextEffectiveUser,
      apiUrl,
      client,
      manager,
      epoch,
      nonce: identity.nonce,
    });
  }

  const effectiveSession: TSession | null =
    session && nextEffectiveUser
      ? nextEffectiveUser === session.user
        ? session
        : ({ ...session, user: nextEffectiveUser } as TSession)
      : null;

  return { scope, resetting, effectiveSession, managerExpired };
}
