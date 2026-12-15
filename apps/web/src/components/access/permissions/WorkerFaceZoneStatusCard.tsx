import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Link, useInRouterContext } from 'react-router-dom';
import { ApiError } from '@smartsite/api-client';
import type { AccessSetupResponse } from '@smartsite/contracts';
import { useManagementClient } from '../../../features/auth/auth-session';
import { translate as tr } from '../../../i18n';
import { localizedLabel } from '../../../i18n/labels';
import { SAFETY_NAMESPACE } from '../../../i18n/runtime';
import { IconAlertTriangle, IconShield } from '../../icons';
import './zone-permissions-catalog';
import {
  buildWorkerFaceEnrollmentHref,
  buildZonePermissionsHref,
  classifyFaceProfileReadiness,
  ENROLLMENT_CONSENT_VERSION_V2,
  evaluateWorkerZoneAccessReadiness,
  type FaceProfileReadiness,
  type WorkerZoneAccessReadiness,
} from './zone-access-readiness';

export interface WorkerFaceZoneStatusCardProps {
  apiUrl: string;
  token: string;
  siteId: string;
  sessionScope: string;
  workerId: string;
  workerName: string;
  mode: 'enrollment' | 'permissions';
  canReadFaceProfile: boolean;
  setupData?: AccessSetupResponse;
  selectedZoneName?: string;
}

function SafeAppLink({ to, label }: { to: string; label: string }) {
  const inRouter = useInRouterContext();
  const className =
    'inline-flex items-center rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#F66B17]';
  if (inRouter) {
    return (
      <Link to={to} className={className}>
        {label}
      </Link>
    );
  }
  return (
    <a href={to} className={className}>
      {label}
    </a>
  );
}

function faceBadgeLabel(
  face: FaceProfileReadiness,
  tSafety: (key: string, options?: Record<string, unknown>) => string,
): string {
  switch (face.kind) {
    case 'RESTRICTED':
      return tSafety('zoneAccessWorkflow.faceRestricted');
    case 'REGISTERED_CURRENT_POLICY':
      return tSafety('zoneAccessWorkflow.faceRegisteredCurrent', {
        version: face.consentVersion || ENROLLMENT_CONSENT_VERSION_V2,
      });
    case 'REGISTERED_OLDER_POLICY':
      return tSafety('zoneAccessWorkflow.faceRegisteredOlder', {
        version: face.consentVersion || tr('common.unknown'),
      });
    case 'REVOKED':
      return tSafety('zoneAccessWorkflow.faceRevoked');
    case 'DELETED':
      return tSafety('zoneAccessWorkflow.faceDeleted');
    case 'NEEDS_REENROLL':
      return tSafety('zoneAccessWorkflow.faceNeedsReenroll');
    default:
      return tSafety('zoneAccessWorkflow.faceNotEnrolled');
  }
}

function faceBadgeTone(kind: FaceProfileReadiness['kind']): string {
  if (kind === 'REGISTERED_CURRENT_POLICY') {
    return 'bg-slate-100 text-slate-800 border-slate-300';
  }
  if (kind === 'REGISTERED_OLDER_POLICY' || kind === 'NEEDS_REENROLL') {
    return 'bg-amber-50 text-amber-900 border-amber-200';
  }
  if (kind === 'REVOKED' || kind === 'DELETED') {
    return 'bg-red-50 text-red-800 border-red-200';
  }
  return 'bg-slate-100 text-slate-700 border-slate-200';
}

function nextActionCopy(
  readiness: WorkerZoneAccessReadiness,
  tSafety: (key: string, options?: Record<string, unknown>) => string,
): string {
  switch (readiness.nextAction) {
    case 'CONFIGURED_ZONE_PERMISSIONS':
      return tSafety('zoneAccessWorkflow.nextActionConfigured');
    case 'GRANT_WORKER_ZONE':
      return tSafety('zoneAccessWorkflow.nextActionGrantWorkerZone');
    case 'AWAIT_MANAGER_APPROVAL':
      return tSafety('zoneAccessWorkflow.nextActionAwaitManagerApproval', {
        status: localizedLabel(readiness.assignmentState),
      });
    case 'REQUEST_SITE_ASSIGNMENT':
      return tSafety('zoneAccessWorkflow.nextActionRequestAssignment');
    case 'AWAIT_CONTRACTOR_ZONE':
      return tSafety('zoneAccessWorkflow.nextActionAwaitContractorZone');
    default:
      return tSafety('zoneAccessWorkflow.nextActionWorkerUnavailable');
  }
}

export function WorkerFaceZoneStatusCard({
  apiUrl,
  token,
  siteId,
  sessionScope,
  workerId,
  workerName,
  mode,
  canReadFaceProfile,
  setupData,
  selectedZoneName,
}: WorkerFaceZoneStatusCardProps) {
  useTranslation();
  const { t: tSafety } = useTranslation(SAFETY_NAMESPACE);
  const client = useManagementClient(apiUrl);

  const faceQuery = useQuery({
    queryKey: ['access-control', apiUrl, sessionScope, siteId, workerId, 'face-profile'],
    enabled: canReadFaceProfile && Boolean(token && siteId && workerId),
    queryFn: async () => {
      try {
        return await client.getFaceProfile(token, workerId);
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) return null;
        throw error;
      }
    },
  });

  const setupQuery = useQuery({
    queryKey: ['access-control', apiUrl, sessionScope, siteId, 'access-setup'],
    enabled: setupData === undefined && Boolean(token && siteId && workerId),
    queryFn: () => client.accessSetup(token, siteId),
  });

  const effectiveSetup = setupData ?? setupQuery.data;
  const isFaceForbidden = faceQuery.error instanceof ApiError && faceQuery.error.status === 403;
  const face = classifyFaceProfileReadiness(faceQuery.data, {
    enabled: canReadFaceProfile,
    isPending: canReadFaceProfile && faceQuery.isPending,
    isError: canReadFaceProfile && faceQuery.isError,
    isForbidden: isFaceForbidden,
  });
  const readiness = effectiveSetup
    ? evaluateWorkerZoneAccessReadiness(effectiveSetup, workerId)
    : null;

  return (
    <section
      data-testid="worker-face-zone-status-card"
      className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/70 p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <IconShield className="h-4 w-4 shrink-0 text-[#F66B17]" />
          <h3 className="text-sm font-bold text-slate-900">
            {tSafety('zoneAccessWorkflow.statusCardTitle')}
          </h3>
        </div>
        <span className="text-xs font-semibold text-slate-600">{workerName}</span>
      </div>

      <div className="grid gap-3 md:grid-cols-2">
        {/* Column 1: Face registration & consent (separate from Zone access) */}
        <div className="space-y-2 rounded-lg border border-slate-200 bg-white p-3.5">
          <p className="text-xs font-bold uppercase tracking-wider text-slate-600">
            {tSafety('zoneAccessWorkflow.faceColumnTitle')}
          </p>

          {face.kind === 'LOADING' ? (
            <p role="status" className="text-xs text-slate-600">
              {tSafety('zoneAccessWorkflow.faceLoading')}
            </p>
          ) : face.kind === 'UNAVAILABLE' ? (
            <div role="alert" className="space-y-2 text-xs text-red-700">
              <p className="flex items-center gap-1.5 font-medium">
                <IconAlertTriangle className="h-3.5 w-3.5 shrink-0" />
                <span>{tSafety('zoneAccessWorkflow.faceUnavailable')}</span>
              </p>
              <button
                type="button"
                onClick={() => void faceQuery.refetch()}
                className="rounded border border-red-200 bg-red-50 px-2.5 py-1 text-xs font-semibold text-red-800 hover:bg-red-100"
              >
                {tr('common.retry')}
              </button>
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-1.5">
                <span
                  className={`inline-flex rounded-full border px-2.5 py-0.5 text-xs font-semibold ${faceBadgeTone(face.kind)}`}
                >
                  {faceBadgeLabel(face, tSafety)}
                </span>
                {(face.kind === 'REGISTERED_CURRENT_POLICY' ||
                  face.kind === 'REGISTERED_OLDER_POLICY') && (
                  <span className="inline-flex rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-xs font-medium text-amber-900">
                    {tSafety('zoneAccessWorkflow.faceZoneConsentUnavailable')}
                  </span>
                )}
              </div>
              <p className="text-xs leading-relaxed text-slate-600">
                {face.kind === 'RESTRICTED'
                  ? tSafety('zoneAccessWorkflow.faceRestrictedDetail')
                  : face.kind === 'REGISTERED_CURRENT_POLICY'
                    ? tSafety('zoneAccessWorkflow.faceRegisteredCurrentDetail', {
                        version: face.consentVersion || ENROLLMENT_CONSENT_VERSION_V2,
                      })
                    : face.kind === 'REGISTERED_OLDER_POLICY'
                      ? tSafety('zoneAccessWorkflow.faceRegisteredOlderDetail', {
                          version: face.consentVersion || tr('common.unknown'),
                        })
                      : tSafety('zoneAccessWorkflow.faceNotReadyDetail')}
              </p>
            </>
          )}

          {mode === 'permissions' && (
            <div className="pt-1">
              <SafeAppLink
                to={buildWorkerFaceEnrollmentHref(siteId, workerId)}
                label={tSafety('zoneAccessWorkflow.openFaceEnrollmentLink')}
              />
            </div>
          )}
        </div>

        {/* Column 2: Configured Zone permissions & next step (distinct from entry Allowed) */}
        <div className="space-y-2 rounded-lg border border-slate-200 bg-white p-3.5">
          <p className="text-xs font-bold uppercase tracking-wider text-slate-600">
            {tSafety('zoneAccessWorkflow.zoneColumnTitle')}
          </p>
          {selectedZoneName ? (
            <p className="text-xs font-medium text-slate-700 [overflow-wrap:anywhere]">
              {tSafety('zoneAccessWorkflow.selectedZoneScope', { zone: selectedZoneName })}
            </p>
          ) : mode === 'permissions' ? (
            <p className="text-xs text-slate-600">
              {tSafety('zoneAccessWorkflow.allZonesScopeHint')}
            </p>
          ) : null}

          {setupData === undefined && setupQuery.isPending ? (
            <p role="status" className="text-xs text-slate-600">
              {tSafety('zoneAccessWorkflow.zoneLoading')}
            </p>
          ) : setupData === undefined && setupQuery.isError ? (
            <div role="alert" className="space-y-2 text-xs text-red-700">
              <p className="flex items-center gap-1.5 font-medium">
                <IconAlertTriangle className="h-3.5 w-3.5 shrink-0" />
                <span>{tSafety('zoneAccessWorkflow.zoneUnavailable')}</span>
              </p>
              <button
                type="button"
                onClick={() => void setupQuery.refetch()}
                className="rounded border border-red-200 bg-red-50 px-2.5 py-1 text-xs font-semibold text-red-800 hover:bg-red-100"
              >
                {tr('common.retry')}
              </button>
            </div>
          ) : readiness ? (
            <>
              <span
                className={`inline-flex rounded-full border px-2.5 py-0.5 text-xs font-semibold ${
                  readiness.hasActiveConfiguredPermission
                    ? 'border-blue-200 bg-blue-50 text-blue-900'
                    : 'border-amber-200 bg-amber-50 text-amber-900'
                }`}
              >
                {readiness.hasActiveConfiguredPermission
                  ? tSafety('zoneAccessWorkflow.zoneConfiguredBadge', {
                      count: readiness.activeZoneNames.length,
                    })
                  : tSafety('zoneAccessWorkflow.zoneNotGrantedBadge')}
              </span>
              {readiness.hasActiveConfiguredPermission && (
                <p className="text-xs leading-relaxed text-slate-700">
                  {tSafety('zoneAccessWorkflow.zoneConfiguredDetail', {
                    zones: readiness.activeZoneNames.join(', '),
                  })}
                </p>
              )}
              <p className="text-xs leading-relaxed text-slate-600">
                <span className="font-semibold text-slate-800">
                  {tSafety('zoneAccessWorkflow.nextActionLabel')}
                </span>{' '}
                {nextActionCopy(readiness, tSafety)}
              </p>
            </>
          ) : null}

          {mode === 'enrollment' && (
            <div className="pt-1">
              <SafeAppLink
                to={buildZonePermissionsHref(siteId, workerId)}
                label={tSafety('zoneAccessWorkflow.openZonePermissionsLink')}
              />
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
