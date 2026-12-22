import { SafeAppLink } from './SafeAppLink';
import {
  createWorkerLabel,
  isActionableParticipation,
  isExpiredParticipation,
  scopeAccessSetupToZone,
  summarizeRegisteredWorkersZoneAccess,
  type WorkerZoneNextAction,
} from './zone-access-readiness';
import { SmartNativeSelect } from '../../ui/SmartNativeSelect';
import { useManagementClient } from '../../../features/auth/auth-session';
import { userErrorMessage } from '../../../i18n/messages';
import { localizedLabel } from '../../../i18n/labels';
import { uiLocale } from '../../../i18n';
import { translate as tr } from '../../../i18n';
import { SAFETY_NAMESPACE } from '../../../i18n/runtime';
import { registerFeatureCatalog } from '../../../i18n/feature-catalog-registry';
import { useTranslation } from 'react-i18next';
import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import './zone-permissions-catalog';
import { WorkerFaceZoneStatusCard } from './WorkerFaceZoneStatusCard';

registerFeatureCatalog({
  en: {
    'workerGrant.expired':
      'Participation for {{name}} has expired. Renew it before granting access.',
    'workerGrant.openSite': 'Open Site setup',
    'workerGrant.selectContractor': 'Select contractor · {{name}}',
    'workerGrant.context': 'Worker and Zone',
    'workerGrant.noMatch':
      'No matching contractor at this Site. Check the worker profile and contractor participation, or clear the Worker selection to manage contractors separately.',
    'workerGrant.clear': 'Clear worker selection',
    'workerGrant.contractorHint':
      'Check the contractor and dates before granting access. The representative handles individual worker access.',
    'workerGrant.workerMissing':
      'This worker is unavailable with the current filter. Check the enrollment or select another worker.',
    'workerGrant.zoneMissing':
      'The requested Zone is unavailable here. Select a Zone before continuing.',
    'workerGrant.range': 'Allowed time range',
    'workerGrant.useRange': 'Use allowed time range',
    'workerGrant.noRange': 'No shared time range. Check the assignment and both contractor dates.',
    'workerGrant.adjust': 'Choose start and end times within this range.',
    'workerGrant.useContractorDates': 'Use contractor participation dates',
    'workerGrant.contractorDates': 'Choose dates within the contractor’s Site participation.',
    'workerGrant.zoneChangedCleared':
      'Switched to {{zone}}. Previous worker and grant selections were cleared — choose a worker for this Zone.',
    'workerGrant.zoneClearedReset':
      'Zone cleared. Previous worker and grant selections were cleared — select a Zone and worker before continuing.',
    'workerGrant.workerFilteredByFace':
      'This worker does not have an active Face enrollment and is hidden by the current filter. Clear the selection or show all workers to review assignments.',
    'workerGrant.showAllWorkers': 'Show all workers',
    'workerGrant.pendingAssignmentHint':
      'A Site assignment request for this worker is already awaiting review. Wait for Site Manager approval instead of sending a duplicate request.',
    'workerGrant.approvedAssignmentReady':
      'This worker already has an approved Site assignment — no new assignment request is needed. Select it below with the Contractor Zone permission to grant access.',
    'workerGrant.selectApprovedAssignment': 'Select approved assignment',
    'workerGrant.selectApprovedAndPermission': 'Select approved assignment & contractor permission',
  },
  vi: {
    'workerGrant.expired':
      'Nhà thầu {{name}} đã hết hạn tham gia công trường. Hãy gia hạn trước khi cấp quyền.',
    'workerGrant.openSite': 'Mở thiết lập công trường',
    'workerGrant.selectContractor': 'Chọn nhà thầu · {{name}}',
    'workerGrant.context': 'Công nhân và khu vực',
    'workerGrant.noMatch':
      'Không tìm thấy nhà thầu của công nhân tại công trường này. Kiểm tra hồ sơ và danh sách nhà thầu, hoặc bỏ chọn công nhân để quản lý nhà thầu riêng.',
    'workerGrant.clear': 'Bỏ chọn công nhân',
    'workerGrant.contractorHint':
      'Kiểm tra nhà thầu và thời hạn trước khi cấp quyền. Đại diện nhà thầu cấp quyền riêng cho từng công nhân.',
    'workerGrant.workerMissing':
      'Không tìm thấy công nhân với bộ lọc hiện tại. Kiểm tra đăng ký khuôn mặt hoặc chọn người khác.',
    'workerGrant.zoneMissing':
      'Không tìm thấy khu vực đã chọn tại đây. Hãy chọn khu vực để tiếp tục.',
    'workerGrant.range': 'Thời gian có thể cấp quyền',
    'workerGrant.useRange': 'Dùng khoảng thời gian này',
    'workerGrant.noRange':
      'Không có khoảng thời gian chung. Kiểm tra thời hạn phân công, thời gian tham gia công trường và quyền của nhà thầu.',
    'workerGrant.adjust': 'Chọn giờ bắt đầu và kết thúc trong khoảng này.',
    'workerGrant.useContractorDates': 'Dùng thời hạn tham gia của nhà thầu',
    'workerGrant.contractorDates': 'Chọn thời gian trong thời hạn nhà thầu tham gia công trường.',
    'workerGrant.zoneChangedCleared':
      'Đã chuyển sang khu vực {{zone}}. Đã xóa lựa chọn công nhân và quyền trước đó — hãy chọn công nhân cho khu vực này.',
    'workerGrant.zoneClearedReset':
      'Đã bỏ chọn khu vực. Đã xóa lựa chọn công nhân và quyền trước đó — hãy chọn khu vực và công nhân trước khi tiếp tục.',
    'workerGrant.workerFilteredByFace':
      'Công nhân này chưa có hồ sơ khuôn mặt đang hoạt động nên đang bị ẩn bởi bộ lọc hiện tại. Hãy bỏ chọn công nhân hoặc hiện tất cả công nhân để xem phân công.',
    'workerGrant.showAllWorkers': 'Hiện tất cả công nhân',
    'workerGrant.pendingAssignmentHint':
      'Đề nghị phân công cho công nhân này đang chờ xem xét. Hãy chờ Quản lý công trường phê duyệt thay vì gửi trùng yêu cầu.',
    'workerGrant.approvedAssignmentReady':
      'Công nhân này đã có phân công công trường được duyệt — không cần gửi thêm đề nghị phân công. Hãy chọn phân công và quyền khu vực của nhà thầu bên dưới để cấp quyền.',
    'workerGrant.selectApprovedAssignment': 'Chọn phân công đã duyệt',
    'workerGrant.selectApprovedAndPermission': 'Chọn phân công đã duyệt & quyền nhà thầu',
  },
});

function registeredWorkerStatusKey(action: WorkerZoneNextAction): string {
  switch (action) {
    case 'CONFIGURED_ZONE_PERMISSIONS':
      return 'zoneAccessWorkflow.registeredWorkerStatusConfigured';
    case 'GRANT_WORKER_ZONE':
      return 'zoneAccessWorkflow.registeredWorkerStatusReadyToGrant';
    case 'AWAIT_MANAGER_APPROVAL':
      return 'zoneAccessWorkflow.registeredWorkerStatusAwaitingApproval';
    case 'REQUEST_SITE_ASSIGNMENT':
      return 'zoneAccessWorkflow.registeredWorkerStatusNeedsAssignment';
    case 'AWAIT_CONTRACTOR_ZONE':
      return 'zoneAccessWorkflow.registeredWorkerStatusNeedsContractorZone';
    default:
      return 'zoneAccessWorkflow.registeredWorkerStatusUnavailable';
  }
}

function registeredWorkerStatusTone(action: WorkerZoneNextAction): string {
  if (action === 'CONFIGURED_ZONE_PERMISSIONS') {
    return 'border-blue-200 bg-blue-50 text-blue-900';
  }
  if (action === 'GRANT_WORKER_ZONE') {
    return 'border-sky-200 bg-sky-50 text-sky-900';
  }
  if (action === 'AWAIT_MANAGER_APPROVAL' || action === 'REQUEST_SITE_ASSIGNMENT') {
    return 'border-amber-200 bg-amber-50 text-amber-900';
  }
  return 'border-slate-200 bg-slate-100 text-slate-700';
}

function localTime(timestamp: number) {
  const date = new Date(timestamp);
  return new Date(+date - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}
type GrantPeriod = { validFrom: string; validUntil: string | null };
function intersectGrantPeriods(...windows: GrantPeriod[]) {
  // Round inward because the form has minute precision.
  const from = Math.ceil(Math.max(...windows.map((w) => Date.parse(w.validFrom))) / 60000) * 60000;
  const until =
    Math.floor(
      Math.min(
        ...windows.map((w) => (w.validUntil === null ? Infinity : Date.parse(w.validUntil))),
      ) / 60000,
    ) * 60000;
  return from < until ? { from, until } : null;
}
function grantWindow(nowMs: number, ...windows: GrantPeriod[]) {
  if (!Number.isFinite(nowMs)) return null;
  const range = intersectGrantPeriods(...windows);
  return range && range.until > nowMs ? range : null;
}
export function SiteAccessSetupView({
  apiUrl,
  token,
  siteId,
  sessionScope,
  siteRoles = [],
  initialWorkerId = '',
  initialZoneId = '',
  onResolvedZoneChange,
}: {
  apiUrl: string;
  token: string;
  siteId: string;
  sessionScope: string;
  siteRoles?: readonly string[];
  initialWorkerId?: string;
  initialZoneId?: string;
  onResolvedZoneChange?: (zoneId: string) => void;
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
  useEffect(() => {
    // A cached catalog can predate the Zone linked from Camera Setup.
    if (!setup.isSuccess || setup.fetchStatus !== 'idle') return;
    onResolvedZoneChange?.(zoneId);
  }, [setup.isSuccess, setup.fetchStatus, zoneId, onResolvedZoneChange]);
  const [workerId, setWorkerId] = useState(initialWorkerId);
  const [faceOnly, setFaceOnly] = useState(() => !initialWorkerId || Boolean(initialZoneId));
  const [assignmentId, setAssignmentId] = useState('');
  const [permissionId, setPermissionId] = useState('');
  const [validFrom, setValidFrom] = useState(() => localTime(Date.now()));
  const [validUntil, setValidUntil] = useState(() => localTime(Date.now() + 8 * 3600_000));
  const [reviewNote, setReviewNote] = useState('');
  const [zoneChangeCleared, setZoneChangeCleared] = useState<{ zoneName: string | null } | null>(
    null,
  );
  const request = useRef<{ fingerprint: string; id: string } | null>(null);
  const submittingRef = useRef(false);
  useEffect(
    () => () => {
      submittingRef.current = false;
    },
    [],
  );
  const canSafetyReview = siteRoles.includes('SAFETY_OFFICER');
  const normalizedWorkerId = workerId.trim().toLowerCase();
  const matchedWorker = normalizedWorkerId
    ? setup.data?.workers.find((w) => w.id.toLowerCase() === normalizedWorkerId)
    : undefined;
  const effectiveWorkerId =
    matchedWorker && (!faceOnly || matchedWorker.faceRegistered === true) ? matchedWorker.id : '';
  const data = setup.data;
  const selectedWorker = effectiveWorkerId ? matchedWorker : undefined;
  const selectedZone = data?.zones.find((z) => z.id === zoneId);
  const nowMs = new Date().getTime();
  const grantable = data?.participations.filter((p) => isActionableParticipation(p, nowMs)) ?? [];
  const workerContractors = grantable.filter(
    (p) => selectedWorker?.contractorId && p.contractorId === selectedWorker.contractorId,
  );
  const suggestedContractor = workerContractors?.length === 1 ? workerContractors[0] : undefined;
  const expired =
    !workerContractors.length && selectedWorker?.contractorId
      ? data?.participations.find(
          (p) => p.contractorId === selectedWorker.contractorId && isExpiredParticipation(p, nowMs),
        )
      : undefined;
  const grantableById = new Map(grantable.map((p) => [p.id, p]));
  const approvedAssignments =
    data?.assignments.filter(
      (a) =>
        a.status === 'APPROVED' &&
        a.validUntil &&
        a.workerId === effectiveWorkerId &&
        data.participations.some(
          (p) => p.id === a.siteContractorId && p.contractorId === selectedWorker?.contractorId,
        ),
    ) ?? [];
  const actionableApprovedAssignments = approvedAssignments.filter((a) => {
    if (!a.siteContractorId || !a.validUntil) return false;
    const parent = grantableById.get(a.siteContractorId);
    return Boolean(parent && grantWindow(nowMs, parent, a) !== null);
  });
  const hasPendingAssignment = Boolean(
    effectiveWorkerId &&
    data?.assignments.some((a) => {
      if (
        a.workerId !== effectiveWorkerId ||
        (a.status !== 'PENDING' && a.status !== 'SAFETY_REVIEWED') ||
        !a.siteContractorId ||
        !a.validUntil
      ) {
        return false;
      }
      const parent = grantableById.get(a.siteContractorId);
      return Boolean(
        parent &&
        parent.contractorId === selectedWorker?.contractorId &&
        grantWindow(nowMs, parent, a) !== null,
      );
    }),
  );
  const suggestedAssignment =
    actionableApprovedAssignments.length === 1 ? actionableApprovedAssignments[0] : undefined;
  const suggestedParticipation = suggestedAssignment?.siteContractorId
    ? grantableById.get(suggestedAssignment.siteContractorId)
    : undefined;
  const suggestedAssignmentPermissions =
    suggestedAssignment && suggestedParticipation && zoneId
      ? (data?.contractorPermissions.filter(
          (p) =>
            !p.revokedAt &&
            p.zoneId === zoneId &&
            p.siteContractorId === suggestedAssignment.siteContractorId &&
            grantWindow(nowMs, suggestedParticipation, suggestedAssignment, p) !== null,
        ) ?? [])
      : [];
  const suggestedPermission =
    suggestedAssignmentPermissions.length === 1 ? suggestedAssignmentPermissions[0] : undefined;
  const assignment = approvedAssignments.find((a) => a.id === assignmentId);
  const contractor = data?.participations.find((p) => p.id === assignment?.siteContractorId);
  const matchingContractorPermissions =
    data?.contractorPermissions.filter(
      (p) =>
        assignment &&
        !p.revokedAt &&
        p.zoneId === zoneId &&
        contractor &&
        p.siteContractorId === contractor.id &&
        grantWindow(nowMs, contractor, assignment, p) !== null,
    ) ?? [];
  const permission = matchingContractorPermissions.find((p) => p.id === permissionId);
  const participation = grantable.find(
    (p) =>
      p.id === participationId &&
      (!selectedWorker || p.contractorId === selectedWorker.contractorId),
  );
  const range =
    contractor && assignment && permission
      ? grantWindow(nowMs, contractor, assignment, permission)
      : null;
  const start = Date.parse(validFrom),
    end = Date.parse(validUntil);
  const validDates = start < end;
  const fits = (bounds: ReturnType<typeof grantWindow>) =>
    Boolean(validDates && bounds && start >= bounds.from && end <= bounds.until);
  const canGrantWorker = data?.canGrantWorkerZones && selectedWorker && zoneId && fits(range);
  const contractorRange = participation ? grantWindow(nowMs, participation) : null;
  const canGrantContractor =
    data?.canGrantContractorZones && participation && zoneId && fits(contractorRange);
  const mutation = useMutation({
    mutationFn: async (action: 'contractor' | 'worker' | 'assignment') => {
      try {
        if (
          !zoneId ||
          (action === 'worker' && !canGrantWorker) ||
          (action === 'contractor' && !canGrantContractor) ||
          (action === 'assignment' &&
            (!effectiveWorkerId ||
              !data?.canGrantWorkerZones ||
              hasPendingAssignment ||
              !workerContractors.length))
        )
          throw new Error(tSafety('zoneAccessWorkflow.reselectGrant'));
        if (!validDates) throw new Error(tr('site_access_setup_view.end_must_be_later_than_start'));
        const interval = {
          validFrom: new Date(validFrom).toISOString(),
          validUntil: new Date(validUntil).toISOString(),
        };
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
          return await client.grantContractorZone(token, siteId, {
            requestId: request.current.id,
            siteContractorId: participationId,
            zoneId,
            ...interval,
          });
        if (action === 'worker') {
          return await client.grantWorkerZone(token, siteId, {
            requestId: request.current.id,
            workerAssignmentId: assignmentId,
            contractorZonePermissionId: permissionId,
            ...interval,
          });
        }
        return await client.createWorkerSiteZoneAssignment(token, effectiveWorkerId, {
          siteId,
          zoneIds: [zoneId],
          ...interval,
        });
      } finally {
        submittingRef.current = false;
      }
    },
    onSuccess: () => {
      request.current = null;
      void cache.invalidateQueries({ queryKey: key });
    },
  });
  const submitAction = (action: 'contractor' | 'worker' | 'assignment') => {
    if (submittingRef.current || mutation.isPending) return;
    submittingRef.current = true;
    mutation.mutate(action);
  };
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
  const workerLabel = createWorkerLabel(data);
  const workerById = new Map(data.workers.map((w) => [w.id, w]));
  const assignmentWorkerLabel = (assignmentItem: (typeof data.assignments)[number]) => {
    const worker = workerById.get(assignmentItem.workerId);
    return worker ? workerLabel(worker) : assignmentItem.workerName;
  };
  const requestedZoneMissing = Boolean(requestedZoneId && !selectedZone);
  const workerHiddenByFaceFilter = Boolean(
    faceOnly && matchedWorker && matchedWorker.faceRegistered !== true,
  );
  const registeredSummary = summarizeRegisteredWorkersZoneAccess(data, zoneId, new Date(nowMs));
  const chooseWorker = (id: string) => {
    setWorkerId(id);
    chooseParticipation('');
  };
  const chooseParticipation = (id: string) => {
    setParticipationId(id);
    setAssignmentId('');
    setPermissionId('');
    setZoneChangeCleared(null);
    request.current = null;
    mutation.reset();
  };
  const permissionLabel = (id: string) => {
    const permission = data.contractorPermissions.find((p) => p.id === id);
    return permission
      ? `${data.participations.find((p) => p.id === permission.siteContractorId)?.name ?? tr('common.contractor')} / ${data.zones.find((z) => z.id === permission.zoneId)?.name ?? tr('common.zone')}`
      : tr('common.unavailable_permission');
  };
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
      <section className="space-y-4 rounded-2xl border bg-white p-4 sm:p-6">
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
              disabled={mutation.isPending}
              onChange={(e) => {
                setValidFrom(e.target.value);
                mutation.reset();
              }}
            />
          </label>
          <label className="min-w-0 max-w-full text-xs font-semibold">
            {tr('common.end')}{' '}
            <input
              className={inputClass}
              type="datetime-local"
              value={validUntil}
              disabled={mutation.isPending}
              onChange={(e) => {
                setValidUntil(e.target.value);
                mutation.reset();
              }}
            />
          </label>
          <label className="min-w-0 max-w-full text-xs font-semibold">
            {tr('common.zone')}{' '}
            <SmartNativeSelect
              className={inputClass}
              value={zoneId}
              disabled={mutation.isPending}
              onChange={(e) => {
                const nextZoneId = e.target.value;
                const hadPreviousZone = Boolean(requestedZoneId);
                const hadSelectionToClear =
                  hadPreviousZone &&
                  Boolean(workerId || participationId || assignmentId || permissionId);
                const nextZoneName = data.zones.find((z) => z.id === nextZoneId)?.name ?? null;
                setZoneId(nextZoneId);
                // A deep link may preselect the person before the first Zone.
                // Changing an existing Zone requires a fresh choice.
                chooseWorker(hadPreviousZone ? '' : effectiveWorkerId);
                setZoneChangeCleared(hadSelectionToClear ? { zoneName: nextZoneName } : null);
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
        {zoneChangeCleared && (
          <p
            role="status"
            data-testid="zone-change-reset-notice"
            className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700 [overflow-wrap:anywhere]"
          >
            {zoneChangeCleared.zoneName
              ? tSafety('workerGrant.zoneChangedCleared', { zone: zoneChangeCleared.zoneName })
              : tSafety('workerGrant.zoneClearedReset')}
          </p>
        )}
        {requestedZoneMissing && (
          <p role="alert" className="text-sm text-amber-900">
            {tSafety('workerGrant.zoneMissing')}
          </p>
        )}
        {workerId && !selectedWorker && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950"
          >
            <p className="min-w-0 flex-1">
              {workerHiddenByFaceFilter
                ? tSafety('workerGrant.workerFilteredByFace')
                : tSafety('workerGrant.workerMissing')}
            </p>
            <div className="flex flex-wrap gap-2">
              {workerHiddenByFaceFilter && (
                <button
                  type="button"
                  disabled={mutation.isPending}
                  onClick={() => {
                    setFaceOnly(false);
                    setParticipationId('');
                    setAssignmentId('');
                    setPermissionId('');
                    setZoneChangeCleared(null);
                    request.current = null;
                    mutation.reset();
                  }}
                  className="min-h-10 rounded-lg border border-amber-300 bg-white px-3 text-xs font-semibold text-amber-950 hover:bg-amber-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#F66B17]"
                >
                  {tSafety('workerGrant.showAllWorkers')}
                </button>
              )}
              <button
                type="button"
                disabled={mutation.isPending}
                onClick={() => chooseWorker('')}
                className="min-h-10 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-800 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#F66B17]"
              >
                {tSafety('workerGrant.clear')}
              </button>
            </div>
          </div>
        )}
        {validFrom && validUntil && !validDates && (
          <p role="alert" className="text-sm text-red-700">
            {tr('site_access_setup_view.end_must_be_later_than_start')}
          </p>
        )}
        {data.canGrantContractorZones && (
          <div className="space-y-3 rounded-xl bg-slate-50 p-4">
            {selectedWorker && selectedZone && (
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-sky-200 bg-white p-3">
                <div className="min-w-0 text-sm">
                  <p className="text-xs font-semibold text-slate-600">
                    {tSafety('workerGrant.context')}
                  </p>
                  <strong className="break-words">
                    {workerLabel(selectedWorker)} · {selectedZone.name}
                  </strong>
                  <p className="mt-1 text-xs text-slate-700">
                    {expired
                      ? tSafety('workerGrant.expired', { name: expired.name })
                      : tSafety(
                          workerContractors?.length
                            ? 'workerGrant.contractorHint'
                            : 'workerGrant.noMatch',
                        )}
                  </p>
                  {expired && (
                    <SafeAppLink
                      className="text-sm font-semibold text-sky-800 underline"
                      to={`/site-setup?siteId=${encodeURIComponent(siteId)}`}
                      label={tSafety('workerGrant.openSite')}
                    />
                  )}
                </div>
                {!workerContractors?.length && (
                  <button
                    type="button"
                    disabled={mutation.isPending}
                    onClick={() => chooseWorker('')}
                    className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-semibold"
                  >
                    {tSafety('workerGrant.clear')}
                  </button>
                )}
                {suggestedContractor && !participation && (
                  <button
                    type="button"
                    disabled={mutation.isPending}
                    className="rounded-lg border border-sky-700 px-3 py-2 text-sm font-semibold text-sky-900 hover:bg-sky-50 focus-visible:outline-2"
                    onClick={() => chooseParticipation(suggestedContractor.id)}
                  >
                    {tSafety('workerGrant.selectContractor', { name: suggestedContractor.name })}
                  </button>
                )}
              </div>
            )}
            <label className="min-w-0 max-w-full text-xs font-semibold">
              {tr('site_access_setup_view.contractor_at_this_site')}{' '}
              <SmartNativeSelect
                className={inputClass}
                value={participation?.id ?? ''}
                disabled={mutation.isPending}
                onChange={(e) => chooseParticipation(e.target.value)}
              >
                <option value="">{tr('common.select_contractor')}</option>
                {(selectedWorker ? workerContractors : grantable).map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </SmartNativeSelect>
            </label>
            {participation && zoneId && !canGrantContractor && (
              <div
                role="status"
                className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900"
              >
                <p>
                  {tSafety('workerGrant.contractorDates')}{' '}
                  {new Date(participation.validFrom).toLocaleString(uiLocale())}
                  {participation.validUntil && (
                    <> – {new Date(participation.validUntil).toLocaleString(uiLocale())}</>
                  )}
                </p>
                {contractorRange && Number.isFinite(contractorRange.until) && (
                  <button
                    type="button"
                    disabled={mutation.isPending}
                    className="min-h-10 rounded-md border border-amber-300 bg-white px-3 font-semibold"
                    onClick={() => {
                      setValidFrom(localTime(contractorRange.from));
                      setValidUntil(localTime(contractorRange.until));
                      mutation.reset();
                    }}
                  >
                    {tSafety('workerGrant.useContractorDates')}
                  </button>
                )}
              </div>
            )}
            <button
              type="button"
              className="rounded bg-slate-900 px-4 py-2 text-sm text-white disabled:opacity-50"
              disabled={mutation.isPending || !canGrantContractor}
              onClick={() => submitAction('contractor')}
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
                disabled={mutation.isPending}
                onChange={(e) => {
                  setFaceOnly(e.target.checked);
                  chooseWorker('');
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
                onChange={(e) => chooseWorker(e.target.value)}
              >
                <option value="">{tr('common.select_worker')}</option>
                {data.workers
                  .filter((w) => !faceOnly || w.faceRegistered === true)
                  .map((w) => (
                    <option key={w.id} value={w.id}>
                      {workerLabel(w)}
                    </option>
                  ))}
              </SmartNativeSelect>
            </label>
            {faceOnly && !data.workers.some((w) => w.faceRegistered === true) && (
              <p role="status" className="text-xs text-slate-600">
                {tSafety('zoneAccessWorkflow.noEnrolled')}
              </p>
            )}
            {!requestedZoneMissing && registeredSummary.enrolledCount > 0 && (
              <div
                data-testid="registered-workers-zone-discovery"
                className="space-y-2 rounded-lg border border-slate-200 bg-white p-3"
              >
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <p className="text-xs font-bold text-slate-900 [overflow-wrap:anywhere]">
                    {selectedZone
                      ? tSafety('zoneAccessWorkflow.registeredWorkersForZoneTitle', {
                          zone: selectedZone.name,
                        })
                      : tSafety('zoneAccessWorkflow.registeredWorkersForSiteTitle')}
                  </p>
                  <p className="text-xs font-medium text-slate-600">
                    {tSafety('zoneAccessWorkflow.registeredWorkersSummary', {
                      enrolled: registeredSummary.enrolledCount,
                      configured: registeredSummary.configuredCount,
                      needsSetup: registeredSummary.needsSetupCount,
                    })}
                  </p>
                </div>
                <p className="text-xs text-slate-600">
                  {tSafety('zoneAccessWorkflow.registeredWorkersDisclaimer')}
                </p>
                <ul className="max-h-60 divide-y divide-slate-200 overflow-y-auto rounded-lg border border-slate-200">
                  {registeredSummary.entries.map(({ worker, readiness }) => {
                    const isSelected = effectiveWorkerId === worker.id;
                    return (
                      <li key={worker.id}>
                        <button
                          type="button"
                          aria-pressed={isSelected}
                          disabled={mutation.isPending}
                          onClick={() => chooseWorker(worker.id)}
                          className={`flex min-h-11 w-full flex-col items-start gap-1.5 px-3 py-2.5 text-left text-xs transition-colors focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[#F66B17] disabled:opacity-50 sm:flex-row sm:items-center sm:justify-between sm:gap-2 sm:py-2 ${
                            isSelected
                              ? 'bg-sky-50 font-semibold text-slate-950'
                              : 'hover:bg-slate-50 text-slate-800'
                          }`}
                        >
                          <span className="w-full min-w-0 [overflow-wrap:anywhere] sm:w-auto sm:flex-1">
                            {workerLabel(worker)}
                          </span>
                          <span
                            className={`inline-flex max-w-full shrink-0 rounded-full border px-2 py-0.5 text-xs font-semibold ${registeredWorkerStatusTone(readiness.nextAction)}`}
                          >
                            {tSafety(registeredWorkerStatusKey(readiness.nextAction))}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
            {!data.canGrantWorkerZones && (
              <p className="text-xs text-slate-700">
                {tSafety('zoneAccessWorkflow.representativeGrantsWorker')}
              </p>
            )}
            {selectedWorker && !requestedZoneMissing && (
              <WorkerFaceZoneStatusCard
                apiUrl={apiUrl}
                token={token}
                siteId={siteId}
                sessionScope={sessionScope}
                workerId={selectedWorker.id}
                workerName={workerLabel(selectedWorker)}
                mode="permissions"
                canReadFaceProfile={
                  (siteRoles.length === 0
                    ? data.canGrantWorkerZones
                    : siteRoles.includes('CONTRACTOR_REPRESENTATIVE')) &&
                  selectedWorker.contractorId !== null
                }
                setupData={zoneId ? scopeAccessSetupToZone(data, zoneId) : data}
                selectedZoneName={selectedZone?.name}
              />
            )}
            {data.canGrantWorkerZones && (
              <>
                <button
                  type="button"
                  className="rounded border px-4 py-2 text-sm disabled:opacity-50"
                  disabled={
                    !data.canGrantWorkerZones ||
                    mutation.isPending ||
                    !effectiveWorkerId ||
                    !zoneId ||
                    !validDates ||
                    hasPendingAssignment ||
                    !workerContractors.length
                  }
                  onClick={() => submitAction('assignment')}
                >
                  {tr('common.request_site_assignment')}
                </button>
                {selectedWorker && !requestedZoneMissing && hasPendingAssignment && (
                  <p
                    role="status"
                    data-testid="worker-pending-assignment-hint"
                    className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-950"
                  >
                    {tSafety('workerGrant.pendingAssignmentHint')}
                  </p>
                )}
                {selectedWorker &&
                  selectedZone &&
                  actionableApprovedAssignments.length > 0 &&
                  !assignment && (
                    <div
                      role="status"
                      data-testid="worker-approved-assignment-hint"
                      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-sky-200 bg-white p-3 text-xs text-slate-700"
                    >
                      <p className="min-w-0 flex-1 leading-relaxed">
                        {tSafety('workerGrant.approvedAssignmentReady')}
                      </p>
                      {suggestedAssignment && (
                        <button
                          type="button"
                          disabled={mutation.isPending}
                          onClick={() => {
                            setAssignmentId(suggestedAssignment.id);
                            setPermissionId(suggestedPermission?.id ?? '');
                            mutation.reset();
                          }}
                          className="min-h-10 shrink-0 rounded-lg border border-sky-700 bg-white px-3 text-xs font-semibold text-sky-900 hover:bg-sky-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 disabled:opacity-50"
                        >
                          {tSafety(
                            suggestedPermission
                              ? 'workerGrant.selectApprovedAndPermission'
                              : 'workerGrant.selectApprovedAssignment',
                          )}
                        </button>
                      )}
                    </div>
                  )}
                <label className="block text-xs font-semibold">
                  {tr('common.approved_worker_assignment')}{' '}
                  <SmartNativeSelect
                    className={inputClass}
                    value={assignment?.id ?? ''}
                    disabled={mutation.isPending}
                    onChange={(e) => {
                      setAssignmentId(e.target.value);
                      setPermissionId('');
                      mutation.reset();
                    }}
                  >
                    <option value="">{tr('common.select_assignment')}</option>
                    {approvedAssignments.map((a) => (
                      <option key={a.id} value={a.id}>
                        {assignmentWorkerLabel(a)} ·{' '}
                        {new Date(a.validUntil!).toLocaleString(uiLocale())}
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
                    value={permission?.id ?? ''}
                    disabled={mutation.isPending || !assignment || !zoneId}
                    onChange={(e) => {
                      setPermissionId(e.target.value);
                      mutation.reset();
                    }}
                  >
                    <option value="">{tr('common.select_contractor_permission')}</option>
                    {matchingContractorPermissions.map((p) => (
                      <option key={p.id} value={p.id}>
                        {permissionLabel(p.id)} · {new Date(p.validFrom).toLocaleString(uiLocale())}{' '}
                        – {new Date(p.validUntil).toLocaleString(uiLocale())}
                      </option>
                    ))}
                  </SmartNativeSelect>
                </label>
                {assignment && zoneId && matchingContractorPermissions.length === 0 && (
                  <p className="text-xs text-slate-600">
                    {tSafety('zoneAccessWorkflow.noActiveContractorPermissionsHint')}
                  </p>
                )}
                {data.canGrantWorkerZones && selectedWorker && permission && contractor && (
                  <div
                    role="status"
                    className={`space-y-1 rounded-lg border p-3 text-sm ${canGrantWorker ? 'border-sky-200 bg-sky-50 text-sky-950' : 'border-amber-200 bg-amber-50 text-amber-950'}`}
                  >
                    <p className="break-words font-semibold">
                      {workerLabel(selectedWorker)} · {permissionLabel(permission.id)}
                    </p>
                    {range ? (
                      <>
                        <p>
                          {tSafety('workerGrant.range')} ·{' '}
                          {new Date(range.from).toLocaleString(uiLocale())} –{' '}
                          {new Date(range.until).toLocaleString(uiLocale())}
                        </p>
                        {!canGrantWorker && (
                          <>
                            <p>{tSafety('workerGrant.adjust')}</p>
                            <button
                              type="button"
                              disabled={mutation.isPending}
                              className="min-h-10 rounded-md border border-amber-300 bg-white px-3 font-semibold"
                              onClick={() => {
                                setValidFrom(localTime(range.from));
                                setValidUntil(localTime(range.until));
                                mutation.reset();
                              }}
                            >
                              {tSafety('workerGrant.useRange')}
                            </button>
                          </>
                        )}
                      </>
                    ) : (
                      <p>{tSafety('workerGrant.noRange')}</p>
                    )}
                  </div>
                )}
                <button
                  type="button"
                  className="rounded bg-slate-900 px-4 py-2 text-sm text-white disabled:opacity-50"
                  disabled={!canGrantWorker || mutation.isPending}
                  onClick={() => submitAction('worker')}
                >
                  {tr('common.grant_worker_zone')}
                </button>
              </>
            )}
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
              {assignmentWorkerLabel(a)} · {localizedLabel(a.status)} ·{' '}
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
        {data.workerPermissions.map((p) => {
          const workerAssignment = data.assignments.find((a) => a.id === p.workerAssignmentId);
          return (
            <div key={p.id} className="flex flex-wrap gap-3 rounded-lg border p-3 text-sm">
              <span>
                {workerAssignment ? assignmentWorkerLabel(workerAssignment) : undefined} ·{' '}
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
          );
        })}
        {revoke.error && <p role="alert">{userErrorMessage(revoke.error)}</p>}
      </section>
    </div>
  );
}
