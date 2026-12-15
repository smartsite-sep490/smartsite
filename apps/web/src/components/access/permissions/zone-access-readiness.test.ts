import { describe, expect, it } from 'vitest';
import type { AccessSetupResponse, FaceProfileResponse } from '@smartsite/contracts';
import {
  buildWorkerFaceEnrollmentHref,
  buildZonePermissionsHref,
  classifyFaceProfileReadiness,
  evaluateWorkerZoneAccessReadiness,
  summarizeRegisteredWorkersZoneAccess,
} from './zone-access-readiness';

const NOW = new Date('2026-12-10T10:00:00.000Z');

function makeSetup(overrides: Partial<AccessSetupResponse> = {}): AccessSetupResponse {
  return {
    canReviewAssignments: false,
    canGrantContractorZones: false,
    canGrantWorkerZones: true,
    participations: [
      {
        id: 'part-1',
        contractorId: 'contractor-1',
        name: 'Contractor One',
        validFrom: '2026-12-01T00:00:00.000Z',
        validUntil: '2026-12-31T23:59:59.000Z',
      },
    ],
    workers: [{ id: 'worker-1', name: 'Nguyen Van A', contractorId: 'contractor-1' }],
    zones: [
      { id: 'zone-1', name: 'Crane Zone A' },
      { id: 'zone-2', name: 'Electrical Room' },
    ],
    assignments: [],
    contractorPermissions: [],
    workerPermissions: [],
    ...overrides,
  };
}

describe('evaluateWorkerZoneAccessReadiness', () => {
  it('returns WORKER_UNAVAILABLE when the worker is not in scoped access setup', () => {
    const result = evaluateWorkerZoneAccessReadiness(makeSetup(), 'unknown-worker', NOW);
    expect(result.hasActiveConfiguredPermission).toBe(false);
    expect(result.activeZoneNames).toEqual([]);
    expect(result.nextAction).toBe('WORKER_UNAVAILABLE');
  });

  it('requires Contractor Zone permission from Site Manager when none is active for the worker contractor', () => {
    const result = evaluateWorkerZoneAccessReadiness(makeSetup(), 'worker-1', NOW);
    expect(result.hasActiveConfiguredPermission).toBe(false);
    expect(result.activeContractorPermissionCount).toBe(0);
    expect(result.nextAction).toBe('AWAIT_CONTRACTOR_ZONE');
  });

  it('asks Representative to request a site assignment when contractor zone is active but no assignment exists', () => {
    const setup = makeSetup({
      contractorPermissions: [
        {
          id: 'cp-1',
          siteContractorId: 'part-1',
          zoneId: 'zone-1',
          validFrom: '2026-12-05T00:00:00.000Z',
          validUntil: '2026-12-20T00:00:00.000Z',
          revokedAt: null,
        },
      ],
    });
    const result = evaluateWorkerZoneAccessReadiness(setup, 'worker-1', NOW);
    expect(result.hasActiveConfiguredPermission).toBe(false);
    expect(result.assignmentState).toBe('NONE');
    expect(result.nextAction).toBe('REQUEST_SITE_ASSIGNMENT');
  });

  it('waits for Site Manager approval when assignment is PENDING or SAFETY_REVIEWED', () => {
    for (const status of ['PENDING', 'SAFETY_REVIEWED'] as const) {
      const setup = makeSetup({
        contractorPermissions: [
          {
            id: 'cp-1',
            siteContractorId: 'part-1',
            zoneId: 'zone-1',
            validFrom: '2026-12-05T00:00:00.000Z',
            validUntil: '2026-12-20T00:00:00.000Z',
            revokedAt: null,
          },
        ],
        assignments: [
          {
            id: 'asg-1',
            workerId: 'worker-1',
            workerName: 'Nguyen Van A',
            siteContractorId: 'part-1',
            status,
            validFrom: '2026-12-05T00:00:00.000Z',
            validUntil: '2026-12-20T00:00:00.000Z',
            version: 1,
            reviewNote: null,
          },
        ],
      });
      const result = evaluateWorkerZoneAccessReadiness(setup, 'worker-1', NOW);
      expect(result.hasActiveConfiguredPermission).toBe(false);
      expect(result.assignmentState).toBe(status);
      expect(result.nextAction).toBe('AWAIT_MANAGER_APPROVAL');
    }
  });

  it('prompts Representative to grant a Worker Zone permission once assignment is APPROVED and contractor zone is active', () => {
    const setup = makeSetup({
      contractorPermissions: [
        {
          id: 'cp-1',
          siteContractorId: 'part-1',
          zoneId: 'zone-1',
          validFrom: '2026-12-05T00:00:00.000Z',
          validUntil: '2026-12-20T00:00:00.000Z',
          revokedAt: null,
        },
      ],
      assignments: [
        {
          id: 'asg-1',
          workerId: 'worker-1',
          workerName: 'Nguyen Van A',
          siteContractorId: 'part-1',
          status: 'APPROVED',
          validFrom: '2026-12-05T00:00:00.000Z',
          validUntil: '2026-12-20T00:00:00.000Z',
          version: 2,
          reviewNote: null,
        },
      ],
    });
    const result = evaluateWorkerZoneAccessReadiness(setup, 'worker-1', NOW);
    expect(result.hasActiveConfiguredPermission).toBe(false);
    expect(result.assignmentState).toBe('APPROVED');
    expect(result.nextAction).toBe('GRANT_WORKER_ZONE');
  });

  it('reports configured active zone names only when worker permission, approved assignment, contractor permission, and participation are all active and bounded', () => {
    const setup = makeSetup({
      contractorPermissions: [
        {
          id: 'cp-1',
          siteContractorId: 'part-1',
          zoneId: 'zone-1',
          validFrom: '2026-12-05T00:00:00.000Z',
          validUntil: '2026-12-20T00:00:00.000Z',
          revokedAt: null,
        },
        {
          id: 'cp-revoked',
          siteContractorId: 'part-1',
          zoneId: 'zone-2',
          validFrom: '2026-12-05T00:00:00.000Z',
          validUntil: '2026-12-20T00:00:00.000Z',
          revokedAt: '2026-12-09T00:00:00.000Z',
        },
      ],
      assignments: [
        {
          id: 'asg-1',
          workerId: 'worker-1',
          workerName: 'Nguyen Van A',
          siteContractorId: 'part-1',
          status: 'APPROVED',
          validFrom: '2026-12-05T00:00:00.000Z',
          validUntil: '2026-12-20T00:00:00.000Z',
          version: 2,
          reviewNote: null,
        },
      ],
      workerPermissions: [
        {
          id: 'wp-1',
          workerAssignmentId: 'asg-1',
          contractorZonePermissionId: 'cp-1',
          validFrom: '2026-12-06T00:00:00.000Z',
          validUntil: '2026-12-15T00:00:00.000Z',
          revokedAt: null,
        },
        {
          id: 'wp-parent-revoked',
          workerAssignmentId: 'asg-1',
          contractorZonePermissionId: 'cp-revoked',
          validFrom: '2026-12-06T00:00:00.000Z',
          validUntil: '2026-12-15T00:00:00.000Z',
          revokedAt: null,
        },
      ],
    });
    const result = evaluateWorkerZoneAccessReadiness(setup, 'worker-1', NOW);
    expect(result.hasActiveConfiguredPermission).toBe(true);
    expect(result.activeZoneNames).toEqual(['Crane Zone A']);
    expect(result.nextAction).toBe('CONFIGURED_ZONE_PERMISSIONS');
  });

  it('excludes expired or revoked worker permissions and fails closed on non-contained intervals', () => {
    const setup = makeSetup({
      contractorPermissions: [
        {
          id: 'cp-1',
          siteContractorId: 'part-1',
          zoneId: 'zone-1',
          validFrom: '2026-12-05T00:00:00.000Z',
          validUntil: '2026-12-12T00:00:00.000Z',
          revokedAt: null,
        },
      ],
      assignments: [
        {
          id: 'asg-1',
          workerId: 'worker-1',
          workerName: 'Nguyen Van A',
          siteContractorId: 'part-1',
          status: 'APPROVED',
          validFrom: '2026-12-05T00:00:00.000Z',
          validUntil: '2026-12-15T00:00:00.000Z',
          version: 2,
          reviewNote: null,
        },
      ],
      workerPermissions: [
        {
          id: 'wp-revoked',
          workerAssignmentId: 'asg-1',
          contractorZonePermissionId: 'cp-1',
          validFrom: '2026-12-06T00:00:00.000Z',
          validUntil: '2026-12-11T00:00:00.000Z',
          revokedAt: '2026-12-10T09:00:00.000Z',
        },
        {
          id: 'wp-exceeds-parent',
          workerAssignmentId: 'asg-1',
          contractorZonePermissionId: 'cp-1',
          validFrom: '2026-12-06T00:00:00.000Z',
          validUntil: '2026-12-14T00:00:00.000Z',
          revokedAt: null,
        },
      ],
    });
    const result = evaluateWorkerZoneAccessReadiness(setup, 'worker-1', NOW);
    expect(result.hasActiveConfiguredPermission).toBe(false);
    expect(result.activeZoneNames).toEqual([]);
    expect(result.nextAction).toBe('GRANT_WORKER_ZONE');
  });

  it('fails closed when now is an invalid Date (NaN)', () => {
    const setup = makeSetup({
      contractorPermissions: [
        {
          id: 'cp-1',
          siteContractorId: 'part-1',
          zoneId: 'zone-1',
          validFrom: '2026-12-05T00:00:00.000Z',
          validUntil: '2026-12-20T00:00:00.000Z',
          revokedAt: null,
        },
      ],
      assignments: [
        {
          id: 'asg-1',
          workerId: 'worker-1',
          workerName: 'Nguyen Van A',
          siteContractorId: 'part-1',
          status: 'APPROVED',
          validFrom: '2026-12-05T00:00:00.000Z',
          validUntil: '2026-12-20T00:00:00.000Z',
          version: 2,
          reviewNote: null,
        },
      ],
      workerPermissions: [
        {
          id: 'wp-1',
          workerAssignmentId: 'asg-1',
          contractorZonePermissionId: 'cp-1',
          validFrom: '2026-12-06T00:00:00.000Z',
          validUntil: '2026-12-15T00:00:00.000Z',
          revokedAt: null,
        },
      ],
    });
    const result = evaluateWorkerZoneAccessReadiness(setup, 'worker-1', new Date('invalid'));
    expect(result.hasActiveConfiguredPermission).toBe(false);
    expect(result.activeZoneNames).toEqual([]);
    expect(result.activeContractorPermissionCount).toBe(0);
    expect(result.assignmentState).toBe('NONE');
    expect(result.nextAction).toBe('AWAIT_CONTRACTOR_ZONE');
  });

  it('ignores expired or out-of-scope PENDING/SAFETY_REVIEWED assignments when computing nextAction', () => {
    const setup = makeSetup({
      contractorPermissions: [
        {
          id: 'cp-1',
          siteContractorId: 'part-1',
          zoneId: 'zone-1',
          validFrom: '2026-12-05T00:00:00.000Z',
          validUntil: '2026-12-20T00:00:00.000Z',
          revokedAt: null,
        },
      ],
      assignments: [
        {
          id: 'asg-expired-pending',
          workerId: 'worker-1',
          workerName: 'Nguyen Van A',
          siteContractorId: 'part-1',
          status: 'PENDING',
          validFrom: '2026-12-01T00:00:00.000Z',
          validUntil: '2026-12-09T00:00:00.000Z',
          version: 1,
          reviewNote: null,
        },
        {
          id: 'asg-other-participation',
          workerId: 'worker-1',
          workerName: 'Nguyen Van A',
          siteContractorId: 'part-other',
          status: 'SAFETY_REVIEWED',
          validFrom: '2026-12-05T00:00:00.000Z',
          validUntil: '2026-12-20T00:00:00.000Z',
          version: 2,
          reviewNote: null,
        },
      ],
    });
    const result = evaluateWorkerZoneAccessReadiness(setup, 'worker-1', NOW);
    expect(result.assignmentState).toBe('NONE');
    expect(result.nextAction).toBe('REQUEST_SITE_ASSIGNMENT');
  });

  it('keeps future-dated APPROVED assignments and Contractor Zone grants actionable without marking worker permission active yet', () => {
    const setup = makeSetup({
      participations: [
        {
          id: 'part-1',
          contractorId: 'contractor-1',
          name: 'Contractor One',
          validFrom: '2026-12-01T00:00:00.000Z',
          validUntil: null,
        },
      ],
      contractorPermissions: [
        {
          id: 'cp-tomorrow',
          siteContractorId: 'part-1',
          zoneId: 'zone-1',
          validFrom: '2026-12-11T00:00:00.000Z',
          validUntil: '2026-12-15T00:00:00.000Z',
          revokedAt: null,
        },
      ],
      assignments: [
        {
          id: 'asg-tomorrow',
          workerId: 'worker-1',
          workerName: 'Nguyen Van A',
          siteContractorId: 'part-1',
          status: 'APPROVED',
          validFrom: '2026-12-11T00:00:00.000Z',
          validUntil: '2026-12-15T00:00:00.000Z',
          version: 2,
          reviewNote: null,
        },
      ],
      workerPermissions: [
        {
          id: 'wp-tomorrow',
          workerAssignmentId: 'asg-tomorrow',
          contractorZonePermissionId: 'cp-tomorrow',
          validFrom: '2026-12-11T08:00:00.000Z',
          validUntil: '2026-12-11T17:00:00.000Z',
          revokedAt: null,
        },
      ],
    });
    const result = evaluateWorkerZoneAccessReadiness(setup, 'worker-1', NOW);
    expect(result.hasActiveConfiguredPermission).toBe(false);
    expect(result.activeZoneNames).toEqual([]);
    expect(result.activeContractorPermissionCount).toBe(1);
    expect(result.assignmentState).toBe('APPROVED');
    expect(result.nextAction).toBe('GRANT_WORKER_ZONE');
  });

  it('handles worker without contractorId and inclusive-start / exclusive-end / future-revoked boundaries', () => {
    const noContractor = evaluateWorkerZoneAccessReadiness(
      makeSetup({
        workers: [{ id: 'worker-unaffiliated', name: 'Unaffiliated', contractorId: null }],
      }),
      'worker-unaffiliated',
      NOW,
    );
    expect(noContractor.hasActiveConfiguredPermission).toBe(false);
    expect(noContractor.nextAction).toBe('AWAIT_CONTRACTOR_ZONE');

    const setup = makeSetup({
      contractorPermissions: [
        {
          id: 'cp-1',
          siteContractorId: 'part-1',
          zoneId: 'zone-1',
          validFrom: '2026-12-10T10:00:00.000Z',
          validUntil: '2026-12-10T18:00:00.000Z',
          revokedAt: '2026-12-10T12:00:00.000Z',
        },
      ],
      assignments: [
        {
          id: 'asg-1',
          workerId: 'worker-1',
          workerName: 'Nguyen Van A',
          siteContractorId: 'part-1',
          status: 'APPROVED',
          validFrom: '2026-12-10T10:00:00.000Z',
          validUntil: '2026-12-10T18:00:00.000Z',
          version: 2,
          reviewNote: null,
        },
      ],
      workerPermissions: [
        {
          id: 'wp-1',
          workerAssignmentId: 'asg-1',
          contractorZonePermissionId: 'cp-1',
          validFrom: '2026-12-10T10:00:00.000Z',
          validUntil: '2026-12-10T18:00:00.000Z',
          revokedAt: null,
        },
      ],
    });
    // At exact validFrom (before future revokedAt): active
    expect(
      evaluateWorkerZoneAccessReadiness(setup, 'worker-1', new Date('2026-12-10T10:00:00.000Z'))
        .hasActiveConfiguredPermission,
    ).toBe(true);
    // At exact revokedAt: revoked
    expect(
      evaluateWorkerZoneAccessReadiness(setup, 'worker-1', new Date('2026-12-10T12:00:00.000Z'))
        .hasActiveConfiguredPermission,
    ).toBe(false);
    // At exact validUntil: expired
    expect(
      evaluateWorkerZoneAccessReadiness(setup, 'worker-1', new Date('2026-12-10T18:00:00.000Z'))
        .hasActiveConfiguredPermission,
    ).toBe(false);
  });
});

describe('classifyFaceProfileReadiness', () => {
  const activeV2: FaceProfileResponse = {
    id: 'fp-1',
    workerId: 'worker-1',
    userId: 'user-1',
    modelVersion: 'buffalo_l',
    status: 'ACTIVE',
    consentVersion: 'v2.0-2026',
    consentedAt: '2026-12-10T08:00:00.000Z',
    createdAt: '2026-12-10T08:00:00.000Z',
    revokedAt: null,
  };

  it('labels registered profile policy without claiming SAFETY_MF06 consent opt-in is verified', () => {
    expect(
      classifyFaceProfileReadiness(undefined, {
        enabled: false,
        isPending: false,
        isError: false,
      }),
    ).toEqual({
      kind: 'RESTRICTED',
      consentVersion: null,
      zoneConsentStatus: 'UNAVAILABLE',
    });
    expect(
      classifyFaceProfileReadiness(undefined, {
        enabled: true,
        isPending: false,
        isError: true,
        isForbidden: true,
      }),
    ).toEqual({
      kind: 'RESTRICTED',
      consentVersion: null,
      zoneConsentStatus: 'UNAVAILABLE',
    });
    expect(classifyFaceProfileReadiness(undefined, { isPending: true, isError: false })).toEqual({
      kind: 'LOADING',
      consentVersion: null,
      zoneConsentStatus: 'UNAVAILABLE',
    });
    expect(classifyFaceProfileReadiness(undefined, { isPending: false, isError: true })).toEqual({
      kind: 'UNAVAILABLE',
      consentVersion: null,
      zoneConsentStatus: 'UNAVAILABLE',
    });
    expect(classifyFaceProfileReadiness(null, { isPending: false, isError: false })).toEqual({
      kind: 'NOT_ENROLLED',
      consentVersion: null,
      zoneConsentStatus: 'UNAVAILABLE',
    });
    expect(classifyFaceProfileReadiness(activeV2, { isPending: false, isError: false })).toEqual({
      kind: 'REGISTERED_CURRENT_POLICY',
      consentVersion: 'v2.0-2026',
      zoneConsentStatus: 'UNAVAILABLE',
    });
    expect(
      classifyFaceProfileReadiness(
        { ...activeV2, consentVersion: 'v1.0-2026' },
        { isPending: false, isError: false },
      ),
    ).toEqual({
      kind: 'REGISTERED_OLDER_POLICY',
      consentVersion: 'v1.0-2026',
      zoneConsentStatus: 'UNAVAILABLE',
    });
    expect(
      classifyFaceProfileReadiness(
        { ...activeV2, status: 'REVOKED' },
        { isPending: false, isError: false },
      ),
    ).toEqual({
      kind: 'REVOKED',
      consentVersion: 'v2.0-2026',
      zoneConsentStatus: 'UNAVAILABLE',
    });
    expect(
      classifyFaceProfileReadiness(
        { ...activeV2, status: 'DELETED' },
        { isPending: false, isError: false },
      ),
    ).toEqual({
      kind: 'DELETED',
      consentVersion: 'v2.0-2026',
      zoneConsentStatus: 'UNAVAILABLE',
    });
    expect(
      classifyFaceProfileReadiness(
        { ...activeV2, status: 'NEEDS_REENROLL' },
        { isPending: false, isError: false },
      ),
    ).toEqual({
      kind: 'NEEDS_REENROLL',
      consentVersion: 'v2.0-2026',
      zoneConsentStatus: 'UNAVAILABLE',
    });
  });
});

describe('summarizeRegisteredWorkersZoneAccess', () => {
  it('scopes Face-registered workers to the requested zone and excludes non-enrolled workers', () => {
    const setup = makeSetup({
      workers: [
        { id: 'worker-1', name: 'Lan', contractorId: 'contractor-1', faceRegistered: true },
        { id: 'worker-2', name: 'Minh', contractorId: 'contractor-1', faceRegistered: true },
        { id: 'worker-3', name: 'NoFace', contractorId: 'contractor-1', faceRegistered: false },
      ],
      contractorPermissions: [
        {
          id: 'cp-1',
          siteContractorId: 'part-1',
          zoneId: 'zone-1',
          validFrom: '2026-12-05T00:00:00.000Z',
          validUntil: '2026-12-20T00:00:00.000Z',
          revokedAt: null,
        },
      ],
      assignments: [
        {
          id: 'asg-1',
          workerId: 'worker-1',
          workerName: 'Lan',
          siteContractorId: 'part-1',
          status: 'APPROVED',
          validFrom: '2026-12-05T00:00:00.000Z',
          validUntil: '2026-12-20T00:00:00.000Z',
          version: 1,
          reviewNote: null,
        },
        {
          id: 'asg-2',
          workerId: 'worker-2',
          workerName: 'Minh',
          siteContractorId: 'part-1',
          status: 'APPROVED',
          validFrom: '2026-12-05T00:00:00.000Z',
          validUntil: '2026-12-20T00:00:00.000Z',
          version: 1,
          reviewNote: null,
        },
      ],
      workerPermissions: [
        {
          id: 'wp-1',
          workerAssignmentId: 'asg-1',
          contractorZonePermissionId: 'cp-1',
          validFrom: '2026-12-06T00:00:00.000Z',
          validUntil: '2026-12-15T00:00:00.000Z',
          revokedAt: null,
        },
      ],
    });

    const zone1 = summarizeRegisteredWorkersZoneAccess(setup, 'zone-1', NOW);
    expect(zone1.enrolledCount).toBe(2);
    expect(zone1.configuredCount).toBe(1);
    expect(zone1.needsSetupCount).toBe(1);
    expect(zone1.entries.map((entry) => [entry.worker.id, entry.readiness.nextAction])).toEqual([
      ['worker-1', 'CONFIGURED_ZONE_PERMISSIONS'],
      ['worker-2', 'GRANT_WORKER_ZONE'],
    ]);

    const zone2 = summarizeRegisteredWorkersZoneAccess(setup, 'zone-2', NOW);
    expect(zone2.enrolledCount).toBe(2);
    expect(zone2.configuredCount).toBe(0);
    expect(zone2.needsSetupCount).toBe(2);
    expect(zone2.entries.map((entry) => entry.readiness.nextAction)).toEqual([
      'AWAIT_CONTRACTOR_ZONE',
      'AWAIT_CONTRACTOR_ZONE',
    ]);
  });
});

describe('deep-link builders', () => {
  it('builds safe URL-encoded deep links for zone permissions and face enrollment', () => {
    expect(buildZonePermissionsHref('site-alpha')).toBe('/zone-permissions?siteId=site-alpha');
    expect(buildZonePermissionsHref('site-alpha', 'worker-1')).toBe(
      '/zone-permissions?siteId=site-alpha&workerId=worker-1',
    );
    expect(buildWorkerFaceEnrollmentHref('site-alpha', 'worker-1')).toBe(
      '/worker-documents?siteId=site-alpha&workerId=worker-1&tab=face',
    );
  });
});
