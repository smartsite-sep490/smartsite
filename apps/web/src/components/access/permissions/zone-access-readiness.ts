import type { AccessSetupResponse, FaceProfileResponse } from '@smartsite/contracts';

export const ENROLLMENT_CONSENT_VERSION_V2 = 'v2.0-2026' as const;

export type WorkerZoneNextAction =
  | 'WORKER_UNAVAILABLE'
  | 'AWAIT_CONTRACTOR_ZONE'
  | 'REQUEST_SITE_ASSIGNMENT'
  | 'AWAIT_MANAGER_APPROVAL'
  | 'GRANT_WORKER_ZONE'
  | 'CONFIGURED_ZONE_PERMISSIONS';

export type WorkerAssignmentReadinessState = 'NONE' | 'PENDING' | 'SAFETY_REVIEWED' | 'APPROVED';

export interface WorkerZoneAccessReadiness {
  workerFound: boolean;
  hasActiveConfiguredPermission: boolean;
  activeZoneNames: readonly string[];
  activeContractorPermissionCount: number;
  assignmentState: WorkerAssignmentReadinessState;
  nextAction: WorkerZoneNextAction;
}

export type FaceProfileReadinessKind =
  | 'LOADING'
  | 'RESTRICTED'
  | 'UNAVAILABLE'
  | 'NOT_ENROLLED'
  | 'REGISTERED_CURRENT_POLICY'
  | 'REGISTERED_OLDER_POLICY'
  | 'REVOKED'
  | 'DELETED'
  | 'NEEDS_REENROLL';

export interface FaceProfileReadiness {
  kind: FaceProfileReadinessKind;
  consentVersion: string | null;
  /** FaceProfileResponse does not expose safetyPurposes; never treat ACTIVE + v2 as SAFETY_MF06 proof. */
  zoneConsentStatus: 'UNAVAILABLE';
}

function parseMs(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const parsed = Date.parse(iso);
  return Number.isFinite(parsed) ? parsed : null;
}

export function isWindowActive(
  validFrom: string,
  validUntil: string | null,
  revokedAt: string | null | undefined,
  atMs: number,
): boolean {
  if (!Number.isFinite(atMs)) return false;
  const fromMs = parseMs(validFrom);
  if (fromMs === null || fromMs > atMs) return false;
  if (validUntil !== null) {
    const untilMs = parseMs(validUntil);
    if (untilMs === null || untilMs <= atMs) return false;
  }
  if (revokedAt) {
    const revokedMs = parseMs(revokedAt);
    if (revokedMs === null || revokedMs <= atMs) return false;
  }
  return true;
}

function isNotExpiredAndNotRevoked(
  validFrom: string,
  validUntil: string | null,
  revokedAt: string | null | undefined,
  atMs: number,
): boolean {
  if (!Number.isFinite(atMs)) return false;
  const fromMs = parseMs(validFrom);
  if (fromMs === null) return false;
  if (validUntil !== null) {
    const untilMs = parseMs(validUntil);
    if (untilMs === null || untilMs <= fromMs || untilMs <= atMs) return false;
  }
  if (revokedAt) {
    const revokedMs = parseMs(revokedAt);
    if (revokedMs === null || revokedMs <= atMs) return false;
  }
  return true;
}

type Participation = AccessSetupResponse['participations'][number];

export function createWorkerLabel(data?: AccessSetupResponse) {
  const names = new Set<string>();
  const duplicates = new Set<string>();
  const suffixes = new Set<string>();
  const collisions = new Set<string>();
  const normalizeName = (name: string) =>
    name.normalize().trim().replace(/\s+/g, ' ').toLowerCase();
  for (const worker of data?.workers ?? []) {
    const name = normalizeName(worker.name);
    const suffix = worker.id.slice(-8);
    if (names.has(name)) duplicates.add(name);
    if (suffixes.has(suffix)) collisions.add(suffix);
    names.add(name);
    suffixes.add(suffix);
  }
  const now = new Date().getTime();
  const contractors = new Map<string, string>();
  for (const p of data?.participations ?? []) {
    if (
      isActionableParticipation(p, now) &&
      (!contractors.has(p.contractorId) || isActiveParticipation(p, now))
    ) {
      contractors.set(p.contractorId, p.name);
    }
  }
  return (worker: AccessSetupResponse['workers'][number]) => {
    if (!duplicates.has(normalizeName(worker.name))) return worker.name;
    const company = worker.contractorId && contractors.get(worker.contractorId);
    const suffix = worker.id.slice(-8);
    return [worker.name, company, collisions.has(suffix) ? worker.id : suffix]
      .filter(Boolean)
      .join(' · ');
  };
}

export function isActionableParticipation(p: Participation, atMs: number): boolean {
  return isNotExpiredAndNotRevoked(p.validFrom, p.validUntil, null, atMs);
}

export function isActiveParticipation(p: Participation, atMs: number): boolean {
  return isWindowActive(p.validFrom, p.validUntil, null, atMs);
}

export function isExpiredParticipation(p: Participation, atMs: number): boolean {
  const from = parseMs(p.validFrom);
  const until = parseMs(p.validUntil);
  return from !== null && until !== null && until > from && until <= atMs;
}

export function isContained(
  childFrom: string,
  childUntil: string,
  parentFrom: string,
  parentUntil: string | null,
): boolean {
  const cFrom = parseMs(childFrom);
  const cUntil = parseMs(childUntil);
  const pFrom = parseMs(parentFrom);
  const pUntil = parentUntil === null ? null : parseMs(parentUntil);
  if (cFrom === null || cUntil === null || pFrom === null) return false;
  if (parentUntil !== null && pUntil === null) return false;
  return cUntil > cFrom && cFrom >= pFrom && (pUntil === null || cUntil <= pUntil);
}

/**
 * Pure UI readiness summary derived strictly from existing Backend `AccessSetupResponse`.
 * Does NOT authorize Restricted Zone entry; Backend evaluates full policy, team permissions,
 * and DENY overrides at entry time.
 */
export function evaluateWorkerZoneAccessReadiness(
  setup: AccessSetupResponse,
  workerId: string,
  now: Date = new Date(),
): WorkerZoneAccessReadiness {
  const worker = setup.workers.find((candidate) => candidate.id === workerId);
  if (!worker) {
    return {
      workerFound: false,
      hasActiveConfiguredPermission: false,
      activeZoneNames: [],
      activeContractorPermissionCount: 0,
      assignmentState: 'NONE',
      nextAction: 'WORKER_UNAVAILABLE',
    };
  }

  const atMs = now.getTime();
  if (!Number.isFinite(atMs)) {
    return {
      workerFound: true,
      hasActiveConfiguredPermission: false,
      activeZoneNames: [],
      activeContractorPermissionCount: 0,
      assignmentState: 'NONE',
      nextAction: 'AWAIT_CONTRACTOR_ZONE',
    };
  }
  const participationById = new Map(setup.participations.map((p) => [p.id, p]));
  const zoneById = new Map(setup.zones.map((z) => [z.id, z]));
  const contractorPermissionById = new Map(setup.contractorPermissions.map((p) => [p.id, p]));

  const workerParticipations = setup.participations.filter(
    (p) =>
      worker.contractorId !== null &&
      p.contractorId === worker.contractorId &&
      isNotExpiredAndNotRevoked(p.validFrom, p.validUntil, null, atMs),
  );
  const workerParticipationIds = new Set(workerParticipations.map((p) => p.id));

  const availableContractorPermissions = setup.contractorPermissions.filter((cp) => {
    if (!workerParticipationIds.has(cp.siteContractorId)) return false;
    const participation = participationById.get(cp.siteContractorId);
    if (!participation) return false;
    return (
      isNotExpiredAndNotRevoked(cp.validFrom, cp.validUntil, cp.revokedAt, atMs) &&
      isContained(cp.validFrom, cp.validUntil, participation.validFrom, participation.validUntil)
    );
  });

  const workerAssignments = setup.assignments.filter((a) => a.workerId === workerId);
  const actionableApprovedAssignments = workerAssignments.filter((a) => {
    if (
      a.status !== 'APPROVED' ||
      a.siteContractorId === null ||
      a.validUntil === null ||
      !workerParticipationIds.has(a.siteContractorId)
    ) {
      return false;
    }
    const participation = participationById.get(a.siteContractorId);
    if (!participation) return false;
    return (
      isNotExpiredAndNotRevoked(a.validFrom, a.validUntil, null, atMs) &&
      isContained(a.validFrom, a.validUntil, participation.validFrom, participation.validUntil)
    );
  });
  const activeApprovedById = new Map(
    actionableApprovedAssignments
      .filter((a) => isWindowActive(a.validFrom, a.validUntil, null, atMs))
      .map((a) => [a.id, a]),
  );

  const activeZoneNamesSet = new Set<string>();
  for (const wp of setup.workerPermissions) {
    const assignment = activeApprovedById.get(wp.workerAssignmentId);
    if (!assignment || !assignment.validUntil || !assignment.siteContractorId) continue;
    const cp = contractorPermissionById.get(wp.contractorZonePermissionId);
    if (!cp || cp.siteContractorId !== assignment.siteContractorId) continue;
    const participation = participationById.get(cp.siteContractorId);
    if (!participation) continue;
    if (
      !isWindowActive(wp.validFrom, wp.validUntil, wp.revokedAt, atMs) ||
      !isWindowActive(cp.validFrom, cp.validUntil, cp.revokedAt, atMs) ||
      !isWindowActive(participation.validFrom, participation.validUntil, null, atMs)
    ) {
      continue;
    }
    if (
      !isContained(wp.validFrom, wp.validUntil, assignment.validFrom, assignment.validUntil) ||
      !isContained(wp.validFrom, wp.validUntil, cp.validFrom, cp.validUntil) ||
      !isContained(wp.validFrom, wp.validUntil, participation.validFrom, participation.validUntil)
    ) {
      continue;
    }
    const zone = zoneById.get(cp.zoneId);
    activeZoneNamesSet.add(zone?.name ?? cp.zoneId);
  }

  const activeZoneNames = [...activeZoneNamesSet].sort();
  const isActionablePending = (assignment: AccessSetupResponse['assignments'][number]): boolean => {
    if (!assignment.siteContractorId || !assignment.validUntil) return false;
    if (!workerParticipationIds.has(assignment.siteContractorId)) return false;
    const participation = participationById.get(assignment.siteContractorId);
    if (!participation) return false;
    return (
      isNotExpiredAndNotRevoked(assignment.validFrom, assignment.validUntil, null, atMs) &&
      isContained(
        assignment.validFrom,
        assignment.validUntil,
        participation.validFrom,
        participation.validUntil,
      )
    );
  };
  const hasSafetyReviewed = workerAssignments.some(
    (a) => a.status === 'SAFETY_REVIEWED' && isActionablePending(a),
  );
  const hasPending = workerAssignments.some(
    (a) => a.status === 'PENDING' && isActionablePending(a),
  );
  const assignmentState: WorkerAssignmentReadinessState =
    actionableApprovedAssignments.length > 0
      ? 'APPROVED'
      : hasSafetyReviewed
        ? 'SAFETY_REVIEWED'
        : hasPending
          ? 'PENDING'
          : 'NONE';

  let nextAction: WorkerZoneNextAction;
  if (activeZoneNames.length > 0) {
    nextAction = 'CONFIGURED_ZONE_PERMISSIONS';
  } else if (availableContractorPermissions.length === 0) {
    nextAction = 'AWAIT_CONTRACTOR_ZONE';
  } else if (assignmentState === 'APPROVED') {
    nextAction = 'GRANT_WORKER_ZONE';
  } else if (assignmentState === 'SAFETY_REVIEWED' || assignmentState === 'PENDING') {
    nextAction = 'AWAIT_MANAGER_APPROVAL';
  } else {
    nextAction = 'REQUEST_SITE_ASSIGNMENT';
  }

  return {
    workerFound: true,
    hasActiveConfiguredPermission: activeZoneNames.length > 0,
    activeZoneNames,
    activeContractorPermissionCount: availableContractorPermissions.length,
    assignmentState,
    nextAction,
  };
}

export function classifyFaceProfileReadiness(
  profile: FaceProfileResponse | null | undefined,
  state: { enabled?: boolean; isPending: boolean; isError: boolean; isForbidden?: boolean },
): FaceProfileReadiness {
  if (state.enabled === false || state.isForbidden) {
    return { kind: 'RESTRICTED', consentVersion: null, zoneConsentStatus: 'UNAVAILABLE' };
  }
  if (state.isPending) {
    return { kind: 'LOADING', consentVersion: null, zoneConsentStatus: 'UNAVAILABLE' };
  }
  if (state.isError) {
    return { kind: 'UNAVAILABLE', consentVersion: null, zoneConsentStatus: 'UNAVAILABLE' };
  }
  if (!profile) {
    return { kind: 'NOT_ENROLLED', consentVersion: null, zoneConsentStatus: 'UNAVAILABLE' };
  }
  if (profile.status === 'ACTIVE') {
    return {
      kind:
        profile.consentVersion === ENROLLMENT_CONSENT_VERSION_V2
          ? 'REGISTERED_CURRENT_POLICY'
          : 'REGISTERED_OLDER_POLICY',
      consentVersion: profile.consentVersion,
      zoneConsentStatus: 'UNAVAILABLE',
    };
  }
  if (profile.status === 'REVOKED') {
    return {
      kind: 'REVOKED',
      consentVersion: profile.consentVersion,
      zoneConsentStatus: 'UNAVAILABLE',
    };
  }
  if (profile.status === 'DELETED') {
    return {
      kind: 'DELETED',
      consentVersion: profile.consentVersion,
      zoneConsentStatus: 'UNAVAILABLE',
    };
  }
  return {
    kind: 'NEEDS_REENROLL',
    consentVersion: profile.consentVersion,
    zoneConsentStatus: 'UNAVAILABLE',
  };
}

export function buildZonePermissionsHref(siteId: string, workerId?: string): string {
  const params = new URLSearchParams({ siteId });
  if (workerId) params.set('workerId', workerId);
  return `/zone-permissions?${params.toString()}`;
}

export function buildWorkerFaceEnrollmentHref(siteId: string, workerId: string): string {
  const params = new URLSearchParams({ siteId, workerId, tab: 'face' });
  return `/worker-documents?${params.toString()}`;
}

export function scopeAccessSetupToZone(
  data: AccessSetupResponse,
  zoneId: string,
): AccessSetupResponse {
  return {
    ...data,
    contractorPermissions: data.contractorPermissions.filter((p) => p.zoneId === zoneId),
  };
}

export interface RegisteredWorkerZoneStatus {
  worker: AccessSetupResponse['workers'][number];
  readiness: WorkerZoneAccessReadiness;
}

export interface RegisteredWorkersZoneSummary {
  enrolledCount: number;
  configuredCount: number;
  needsSetupCount: number;
  entries: readonly RegisteredWorkerZoneStatus[];
}

export function summarizeRegisteredWorkersZoneAccess(
  setup: AccessSetupResponse,
  zoneId: string,
  now: Date = new Date(),
): RegisteredWorkersZoneSummary {
  const scopedSetup = zoneId ? scopeAccessSetupToZone(setup, zoneId) : setup;
  const entries: RegisteredWorkerZoneStatus[] = setup.workers
    .filter((worker) => worker.faceRegistered === true)
    .map((worker) => ({
      worker,
      readiness: evaluateWorkerZoneAccessReadiness(scopedSetup, worker.id, now),
    }));
  const configuredCount = entries.filter(
    (entry) => entry.readiness.hasActiveConfiguredPermission,
  ).length;
  return {
    enrolledCount: entries.length,
    configuredCount,
    needsSetupCount: entries.length - configuredCount,
    entries,
  };
}
