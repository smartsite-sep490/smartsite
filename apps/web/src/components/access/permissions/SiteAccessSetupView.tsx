import { scopeAccessSetupToZone } from './zone-access-readiness';
import { SmartNativeSelect } from '../../ui/SmartNativeSelect';
import { useManagementClient } from '../../../features/auth/auth-session';
import { userErrorMessage } from '../../../i18n/messages';
import { localizedLabel } from '../../../i18n/labels';
import { uiLocale } from '../../../i18n';
import { translate as tr } from '../../../i18n';
import { SAFETY_NAMESPACE } from '../../../i18n/runtime';
import { useTranslation } from 'react-i18next';
import { useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import './zone-permissions-catalog';
import { WorkerFaceZoneStatusCard } from './WorkerFaceZoneStatusCard';

function localTime(offset: number) {
  const date = new Date(Date.now() + offset);
  return new Date(+date - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}
export function SiteAccessSetupView({
  apiUrl,
  token,
  siteId,
  sessionScope,
  siteRoles = [],
  initialWorkerId = '',
  initialZoneId = '',
}: {
  apiUrl: string;
  token: string;
  siteId: string;
  sessionScope: string;
  siteRoles?: readonly string[];
  initialWorkerId?: string;
  initialZoneId?: string;
}) {
  useTranslation();
  const { t: tSafety } = useTranslation(SAFETY_NAMESPACE);

  const client = useManagementClient(apiUrl);
  const cache = useQueryClient();
  const key = ['access-control', apiUrl, sessionScope, siteId, 'access-setup'];
  const setup = useQuery({ queryKey: key, queryFn: () => client.accessSetup(token, siteId) });
  const [participationId, setParticipationId] = useState('');
  const [requestedZoneId, setZoneId] = useState(initialZoneId);
  const zoneId = setup.data?.zones.some((z) => z.id === requestedZoneId) ? requestedZoneId : '';
  const [workerId, setWorkerId] = useState(initialWorkerId);
  const [faceOnly, setFaceOnly] = useState(() => !initialWorkerId || Boolean(initialZoneId));
  const [assignmentId, setAssignmentId] = useState('');
  const [permissionId, setPermissionId] = useState('');
  const [validFrom, setValidFrom] = useState(() => localTime(0));
  const [validUntil, setValidUntil] = useState(() => localTime(8 * 3600_000));
  const [reviewNote, setReviewNote] = useState('');
  const request = useRef<{ fingerprint: string; id: string } | null>(null);
  const canSafetyReview = siteRoles.includes('SAFETY_OFFICER');
  const normalizedWorkerId = workerId.trim().toLowerCase();
  const matchedWorker = normalizedWorkerId
    ? setup.data?.workers.find((w) => w.id.toLowerCase() === normalizedWorkerId)
    : undefined;
  const effectiveWorkerId =
    matchedWorker && (!faceOnly || matchedWorker.faceRegistered === true) ? matchedWorker.id : '';
  const mutation = useMutation({
    mutationFn: async (action: 'contractor' | 'worker' | 'assignment') => {
      if (!zoneId) throw new Error(tSafety('zoneAccessWorkflow.reselectGrant'));
      const interval = {
        validFrom: new Date(validFrom).toISOString(),
        validUntil: new Date(validUntil).toISOString(),
      };
      if (Date.parse(interval.validUntil) <= Date.parse(interval.validFrom))
        throw new Error(tr('site_access_setup_view.end_must_be_later_than_start'));
      const fingerprint = JSON.stringify([
        action,
        participationId,
        zoneId,
        effectiveWorkerId,
        assignmentId,
        permissionId,
        interval,
      ]);
      if (request.current?.fingerprint !== fingerprint)
        request.current = { fingerprint, id: crypto.randomUUID() };
      if (action === 'contractor')
        return client.grantContractorZone(token, siteId, {
          requestId: request.current.id,
          siteContractorId: participationId,
          zoneId,
          ...interval,
        });
      if (action === 'worker') {
        const assignment = setup.data?.assignments.find((a) => a.id === assignmentId);
        const permission = setup.data?.contractorPermissions.find((p) => p.id === permissionId);
        if (
          !assignment ||
          assignment.status !== 'APPROVED' ||
          assignment.workerId !== effectiveWorkerId ||
          !permission ||
          permission.revokedAt ||
          permission.zoneId !== zoneId ||
          permission.siteContractorId !== assignment.siteContractorId ||
          !assignment.validUntil ||
          Date.parse(interval.validFrom) <
            Math.max(Date.parse(assignment.validFrom), Date.parse(permission.validFrom)) ||
          Date.parse(interval.validUntil) >
            Math.min(Date.parse(assignment.validUntil), Date.parse(permission.validUntil))
        )
          throw new Error(tSafety('zoneAccessWorkflow.reselectGrant'));
        return client.grantWorkerZone(token, siteId, {
          requestId: request.current.id,
          workerAssignmentId: assignmentId,
          contractorZonePermissionId: permissionId,
          ...interval,
        });
      }
      return client.createWorkerSiteZoneAssignment(token, effectiveWorkerId, {
        siteId,
        zoneIds: [zoneId],
        ...interval,
      });
    },
    onSuccess: () => {
      request.current = null;
      void cache.invalidateQueries({ queryKey: key });
    },
  });
  const safetyReview = useMutation({
    mutationFn: (id: string) => client.safetyReviewWorkerSiteZoneAssignment(token, id),
    onSuccess: () => cache.invalidateQueries({ queryKey: key }),
  });
  const review = useMutation({
    mutationFn: (input: { id: string; approve: boolean; version: number }) =>
      client.decideWorkerSiteZoneAssignment(token, input.id, input.approve, {
        expectedVersion: input.version,
        reviewNote: reviewNote.trim() || undefined,
      }),
    onSuccess: () => cache.invalidateQueries({ queryKey: key }),
  });
  const revoke = useMutation({
    mutationFn: (input: { id: string; kind: 'worker' | 'contractor' }) =>
      client.revokeZonePermission(token, siteId, input.id, input.kind),
    onSuccess: () => cache.invalidateQueries({ queryKey: key }),
  });
  const revokeAssignment = useMutation({
    mutationFn: (a: { id: string; version: number }) =>
      client.revokeWorkerAssignment(token, a.id, a.version, reviewNote.trim()),
    onSuccess: () => cache.invalidateQueries({ queryKey: key }),
  });
  const data = setup.data;
  if (setup.isPending)
    return <p role="status">{tr('site_access_setup_view.loading_site_access_setup')}</p>;
  if (setup.error)
    return (
      <div role="alert">
        {userErrorMessage(setup.error)}{' '}
        <button onClick={() => void setup.refetch()}>{tr('common.retry')}</button>
      </div>
    );
  if (!data) return null;
  const permissionLabel = (id: string) => {
    const permission = data.contractorPermissions.find((p) => p.id === id);
    return permission
      ? `${data.participations.find((p) => p.id === permission.siteContractorId)?.name ?? tr('common.contractor')} / ${data.zones.find((z) => z.id === permission.zoneId)?.name ?? tr('common.zone')}`
      : tr('common.unavailable_permission');
  };
  const selectedWorker = data.workers.find((w) => w.id === effectiveWorkerId);
  const approvedAssignments = data.assignments.filter(
    (a) => a.status === 'APPROVED' && a.validUntil && a.workerId === effectiveWorkerId,
  );
  const matchingContractorPermissions = data.contractorPermissions.filter(
    (p) =>
      !p.revokedAt &&
      p.zoneId === zoneId &&
      p.siteContractorId === data.assignments.find((a) => a.id === assignmentId)?.siteContractorId,
  );
  const inputClass =
    'mt-1 block w-full min-w-0 max-w-full rounded-lg border border-slate-300 p-2 text-sm';
  return (
    <div className="space-y-6">
      <section className="rounded-2xl border border-amber-200 bg-amber-50/70 p-4 text-xs text-amber-950">
        <p className="font-bold text-amber-950">{tSafety('zoneAccessWorkflow.guideTitle')}</p>
        <p className="mt-1 leading-relaxed text-amber-900">
          {tSafety('zoneAccessWorkflow.guideBody')}
        </p>
      </section>
      <section className="space-y-4 rounded-2xl border bg-white p-6">
        <h2 className="text-lg font-bold">
          {tr('site_access_setup_view.worker_assignments_and_zone_permissions')}
        </h2>
        <p className="text-sm text-slate-600">
          {tr(
            'site_access_setup_view.site_manager_approves_worker_assignments_and_grants_contractor_zones_the_contracto',
          )}
        </p>
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="min-w-0 max-w-full text-xs font-semibold">
            {tr('common.start')}{' '}
            <input
              className={inputClass}
              type="datetime-local"
              value={validFrom}
              onChange={(e) => setValidFrom(e.target.value)}
            />
          </label>
          <label className="min-w-0 max-w-full text-xs font-semibold">
            {tr('common.end')}{' '}
            <input
              className={inputClass}
              type="datetime-local"
              value={validUntil}
              onChange={(e) => setValidUntil(e.target.value)}
            />
          </label>
          <label className="min-w-0 max-w-full text-xs font-semibold">
            {tr('common.zone')}{' '}
            <SmartNativeSelect
              className={inputClass}
              value={zoneId}
              disabled={mutation.isPending}
              onChange={(e) => {
                setZoneId(e.target.value);
                setAssignmentId('');
                setPermissionId('');
                request.current = null;
                mutation.reset();
              }}
            >
              <option value="">{tr('common.select_zone')}</option>
              {data.zones.map((z) => (
                <option key={z.id} value={z.id}>
                  {z.name}
                </option>
              ))}
            </SmartNativeSelect>
          </label>
        </div>
        {data.canGrantContractorZones && (
          <div className="space-y-3 rounded-xl bg-slate-50 p-4">
            <label className="min-w-0 max-w-full text-xs font-semibold">
              {tr('site_access_setup_view.contractor_at_this_site')}{' '}
              <SmartNativeSelect
                className={inputClass}
                value={participationId}
                onChange={(e) => setParticipationId(e.target.value)}
              >
                <option value="">{tr('common.select_contractor')}</option>
                {data.participations.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </SmartNativeSelect>
            </label>
            <button
              className="rounded bg-slate-900 px-4 py-2 text-sm text-white disabled:opacity-50"
              disabled={
                mutation.isPending || !participationId || !zoneId || !validFrom || !validUntil
              }
              onClick={() => mutation.mutate('contractor')}
            >
              {tr('common.grant_contractor_zone')}
            </button>
          </div>
        )}
        {(data.canGrantWorkerZones || data.canGrantContractorZones) && (
          <div className="space-y-3 rounded-xl bg-slate-50 p-4">
            <label className="flex items-center gap-2 text-xs font-semibold">
              <input
                type="checkbox"
                checked={faceOnly}
                onChange={(e) => {
                  setFaceOnly(e.target.checked);
                  setWorkerId('');
                  setAssignmentId('');
                  setPermissionId('');
                  request.current = null;
                  mutation.reset();
                }}
              />
              {tSafety('zoneAccessWorkflow.onlyEnrolled')}
            </label>
            <p className="text-xs text-slate-600">
              {tSafety('zoneAccessWorkflow.faceEnrollmentOnly')}
            </p>
            <label className="min-w-0 max-w-full text-xs font-semibold">
              {tr('common.worker')}{' '}
              <SmartNativeSelect
                className={inputClass}
                value={effectiveWorkerId}
                disabled={mutation.isPending}
                onChange={(e) => {
                  setWorkerId(e.target.value);
                  setAssignmentId('');
                  setPermissionId('');
                  request.current = null;
                  mutation.reset();
                }}
              >
                <option value="">{tr('common.select_worker')}</option>
                {data.workers
                  .filter((w) => !faceOnly || w.faceRegistered === true)
                  .map((w) => (
                    <option key={w.id} value={w.id}>
                      {w.name}
                    </option>
                  ))}
              </SmartNativeSelect>
            </label>
            {faceOnly && !data.workers.some((w) => w.faceRegistered === true) && (
              <p role="status" className="text-xs text-slate-600">
                {tSafety('zoneAccessWorkflow.noEnrolled')}
              </p>
            )}
            {!data.canGrantWorkerZones && (
              <p className="text-xs text-slate-700">
                {tSafety('zoneAccessWorkflow.representativeGrantsWorker')}
              </p>
            )}
            {selectedWorker && (
              <WorkerFaceZoneStatusCard
                apiUrl={apiUrl}
                token={token}
                siteId={siteId}
                sessionScope={sessionScope}
                workerId={selectedWorker.id}
                workerName={selectedWorker.name}
                mode="permissions"
                canReadFaceProfile={
                  (siteRoles.length === 0
                    ? data.canGrantWorkerZones
                    : siteRoles.includes('CONTRACTOR_REPRESENTATIVE')) &&
                  selectedWorker.contractorId !== null
                }
                setupData={zoneId ? scopeAccessSetupToZone(data, zoneId) : data}
              />
            )}
            <button
              className="rounded border px-4 py-2 text-sm disabled:opacity-50"
              disabled={
                !data.canGrantWorkerZones ||
                mutation.isPending ||
                !effectiveWorkerId ||
                !zoneId ||
                !validFrom ||
                !validUntil
              }
              onClick={() => mutation.mutate('assignment')}
            >
              {tr('common.request_site_assignment')}
            </button>
            <label className="block text-xs font-semibold">
              {tr('common.approved_worker_assignment')}{' '}
              <SmartNativeSelect
                className={inputClass}
                value={assignmentId}
                disabled={mutation.isPending}
                onChange={(e) => {
                  setAssignmentId(e.target.value);
                  setPermissionId('');
                }}
              >
                <option value="">{tr('common.select_assignment')}</option>
                {approvedAssignments.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.workerName} · {new Date(a.validUntil!).toLocaleString(uiLocale())}
                  </option>
                ))}
              </SmartNativeSelect>
            </label>
            {approvedAssignments.length === 0 && (
              <p className="text-xs text-slate-600">
                {tSafety('zoneAccessWorkflow.noApprovedAssignmentsHint')}
              </p>
            )}
            <label className="block text-xs font-semibold">
              {tr('common.contractor_zone_permission')}{' '}
              <SmartNativeSelect
                className={inputClass}
                value={permissionId}
                disabled={mutation.isPending}
                onChange={(e) => setPermissionId(e.target.value)}
              >
                <option value="">{tr('common.select_contractor_permission')}</option>
                {matchingContractorPermissions.map((p) => (
                  <option key={p.id} value={p.id}>
                    {permissionLabel(p.id)}
                  </option>
                ))}
              </SmartNativeSelect>
            </label>
            {assignmentId && matchingContractorPermissions.length === 0 && (
              <p className="text-xs text-slate-600">
                {tSafety('zoneAccessWorkflow.noActiveContractorPermissionsHint')}
              </p>
            )}
            <button
              className="rounded bg-slate-900 px-4 py-2 text-sm text-white disabled:opacity-50"
              disabled={
                !data.canGrantWorkerZones ||
                mutation.isPending ||
                !assignmentId ||
                !permissionId ||
                !validFrom ||
                !validUntil
              }
              onClick={() => mutation.mutate('worker')}
            >
              {tr('common.grant_worker_zone')}
            </button>
          </div>
        )}
        {mutation.error && (
          <p role="alert" className="text-sm text-red-700">
            {userErrorMessage(mutation.error)}
          </p>
        )}
        {mutation.isSuccess && (
          <p role="status" className="text-sm text-green-700">
            {tr('common.access_setup_saved')}
          </p>
        )}
      </section>
      <section className="space-y-3 rounded-2xl border bg-white p-6">
        <h3 className="font-bold">{tr('common.site_assignments')}</h3>
        {data.canReviewAssignments && (
          <label className="block text-xs">
            {tr('common.review_reason')}{' '}
            <input
              className={inputClass}
              value={reviewNote}
              maxLength={1000}
              onChange={(e) => setReviewNote(e.target.value)}
            />
          </label>
        )}
        {!data.assignments.length && (
          <p className="text-sm text-slate-500">
            {tr('site_access_setup_view.no_site_assignment_requests')}
          </p>
        )}
        {data.assignments.map((a) => (
          <div
            key={a.id}
            className="flex flex-wrap items-center gap-3 rounded-lg border p-3 text-sm"
          >
            <span>
              {a.workerName} · {localizedLabel(a.status)} ·{' '}
              {a.validUntil
                ? new Date(a.validUntil).toLocaleString(uiLocale())
                : tr('common.expiry_required')}
            </span>
            {a.reviewNote && <span>{a.reviewNote}</span>}
            {data.canReviewAssignments && a.status === 'APPROVED' && (
              <button
                disabled={revokeAssignment.isPending || !reviewNote.trim()}
                onClick={() => revokeAssignment.mutate(a)}
                className="rounded border px-3 py-1"
              >
                {tr('common.revoke_assignment')}
              </button>
            )}
            {canSafetyReview && a.status === 'PENDING' && (
              <button
                type="button"
                disabled={safetyReview.isPending}
                onClick={() => safetyReview.mutate(a.id)}
                className="rounded border border-slate-300 bg-white px-3 py-1 font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50"
              >
                {safetyReview.isPending && safetyReview.variables === a.id
                  ? tSafety('zoneAccessWorkflow.safetyReviewing')
                  : tSafety('zoneAccessWorkflow.safetyReviewAction')}
              </button>
            )}
            {data.canReviewAssignments && ['PENDING', 'SAFETY_REVIEWED'].includes(a.status) && (
              <>
                <button
                  disabled={review.isPending}
                  onClick={() => review.mutate({ id: a.id, approve: true, version: a.version })}
                  className="rounded bg-green-700 px-3 py-1 text-white"
                >
                  {tr('common.approve')}
                </button>
                <button
                  disabled={review.isPending}
                  onClick={() => review.mutate({ id: a.id, approve: false, version: a.version })}
                  className="rounded border px-3 py-1"
                >
                  {tr('common.reject')}
                </button>
              </>
            )}
          </div>
        ))}
        {safetyReview.error && <p role="alert">{userErrorMessage(safetyReview.error)}</p>}
        {review.error && <p role="alert">{userErrorMessage(review.error)}</p>}
        {revokeAssignment.error && <p role="alert">{userErrorMessage(revokeAssignment.error)}</p>}
      </section>
      <section className="space-y-3 rounded-2xl border bg-white p-6">
        <h3 className="font-bold">{tr('common.contractor_zone_permissions')}</h3>
        {!data.contractorPermissions.length && (
          <p className="text-sm text-slate-500">
            {tr('site_access_setup_view.no_contractor_zone_permissions')}
          </p>
        )}
        {data.contractorPermissions.map((p) => (
          <div key={p.id} className="flex flex-wrap gap-3 rounded-lg border p-3 text-sm">
            <span>
              {permissionLabel(p.id)} ·{' '}
              {p.revokedAt
                ? localizedLabel('REVOKED')
                : new Date(p.validUntil).toLocaleString(uiLocale())}
            </span>
            {data.canGrantContractorZones && !p.revokedAt && (
              <button
                disabled={revoke.isPending}
                onClick={() => revoke.mutate({ id: p.id, kind: 'contractor' })}
                className="rounded border px-3 py-1"
              >
                {tr('common.revoke_contractor_zone')}
              </button>
            )}
          </div>
        ))}
        <h3 className="pt-3 font-bold">{tr('common.worker_zone_permissions')}</h3>
        {!data.workerPermissions.length && (
          <p className="text-sm text-slate-500">
            {tr('site_access_setup_view.no_worker_zone_permissions')}
          </p>
        )}
        {data.workerPermissions.map((p) => (
          <div key={p.id} className="flex flex-wrap gap-3 rounded-lg border p-3 text-sm">
            <span>
              {data.assignments.find((a) => a.id === p.workerAssignmentId)?.workerName} ·{' '}
              {permissionLabel(p.contractorZonePermissionId)} ·{' '}
              {p.revokedAt
                ? localizedLabel('REVOKED')
                : new Date(p.validUntil).toLocaleString(uiLocale())}
            </span>
            {data.canGrantWorkerZones && !p.revokedAt && (
              <button
                disabled={revoke.isPending}
                onClick={() => revoke.mutate({ id: p.id, kind: 'worker' })}
                className="rounded border px-3 py-1"
              >
                {tr('common.revoke_worker_zone')}
              </button>
            )}
          </div>
        ))}
        {revoke.error && <p role="alert">{userErrorMessage(revoke.error)}</p>}
      </section>
    </div>
  );
}
