import type { SafetyOperationsView } from '../safety/safety-operations-navigation';
import { SmartNativeSelect } from '../ui/SmartNativeSelect';
import { loadAllPages } from '../workforce/load-all-pages';
import { useManagementClient } from '../../features/auth/auth-session';
import { SafetyOverviewView } from '../safety/SafetyOverviewView';
import { SafetyChecklistsView } from '../safety/SafetyChecklistsView';
import { WorkerDocumentReviewView } from '../safety/WorkerDocumentReviewView';
import { AlertWorkContext } from '../safety/AlertWorkContext';
import type { RelatedAlertFilter } from '../safety/safety-context';
import { localizedLabel } from '../../i18n/labels';
import { userErrorMessage } from '../../i18n/messages';
import { uiLocale } from '../../i18n';
import { translate as tr } from '../../i18n';
import { useTranslation } from 'react-i18next';
import { StatusBadge, WorkflowDetailTabs, WorkflowSplit } from '../safety/SafetyWorkflowUi';
import { IncidentView } from '../safety/IncidentView';
import { useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link, useInRouterContext } from 'react-router-dom';
import type { FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ApiError,
  type LoginResponse,
  type SafetyAlertResponse,
  type SafetyAlertReviewTargetStatus,
  type SafetyAlertStatus,
  type SafetyAlertType,
} from '@smartsite/api-client';
import { SafetyAlertReviewForm } from './SafetyAlertReviewForm';
import { notifyWorkflowSuccess, notifyWorkflowFailure } from '../safety/workflow-feedback';
import { SafetyAlertEvidencePanel } from './SafetyAlertEvidencePanel';
import { resetWorkflowDetailScroll } from '../safety/safety-workflow';
import { SafetyInboxContext } from '../safety-episodes/safety-inbox-context';
import { refreshSafetyInbox } from '../safety-episodes/refresh-safety-inbox';
import {
  buildMultiAlertIncidentHref,
  MAX_MULTI_ALERT_IDS,
} from '../safety-episodes/tracked-episode-finding-link';
import { SAFETY_NAMESPACE } from '../../i18n/runtime';

export interface SafetyAlertsViewProps {
  view?: SafetyOperationsView;
  onViewChange?: (
    view: SafetyOperationsView,
    siteId: string,
    options?: { relatedAlertFilter?: RelatedAlertFilter },
  ) => void;
  onSiteChange?: (siteId: string) => void;
  onRecordSelect?: (kind: 'alertId' | 'incidentId', id: string, siteId: string) => void;
  onAlertIdsConsumed?: (createdIncidentId?: string) => void;
  apiUrl: string;
  authenticatedSession?: Pick<LoginResponse, 'accessToken' | 'user'>;
  onSignOut?: () => void;
  initialSiteId?: string;
  initialAlertId?: string;
  initialRelatedAlertFilter?: RelatedAlertFilter;
  initialAlertIds?: readonly string[];
  suggestedWorkerId?: string;
  initialIncidentId?: string;
  initialChecklistId?: string;
  initialActionId?: string;
  initialDocumentWorkerId?: string;
  initialStatus?: 'ALL' | SafetyAlertStatus;
  initialType?: 'ALL' | SafetyAlertType;
}

const statusOptions: readonly SafetyAlertStatus[] = [
  'PENDING_REVIEW',
  'CONFIRMED',
  'DISMISSED',
  'CLOSED',
];

const alertTypeOptions: readonly SafetyAlertType[] = ['PPE_VIOLATION', 'RESTRICTED_ZONE_INTRUSION'];
const alertPageSize = 20;

function formatLabel(value: string): string {
  const translated = localizedLabel(value);
  return translated !== value
    ? translated
    : value
        .toLowerCase()
        .split('_')
        .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
        .join(' ');
}

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString(uiLocale());
}

function errorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 401)
      return tr('safety_alert_evidence_utils.your_session_is_no_longer_valid_sign_in_again');
    if (error.status === 403)
      return tr('safety_alerts_view.this_account_cannot_view_the_selected_site_alerts');
    if (error.status === 404)
      return tr('safety_alerts_view.the_requested_safety_alert_or_site_was_not_found');
    if (error.status === 409)
      return tr(
        'safety_alerts_view.this_alert_changed_while_you_were_reviewing_it_the_latest_record_has_been_loaded_r',
      );
    if (error.code === 'network') return tr('safety_alerts_view.could_not_connect_to_the_backend');
    return userErrorMessage(error);
  }
  return error instanceof Error
    ? userErrorMessage(error)
    : tr('access_control_view.the_request_could_not_be_completed');
}

function statusTone(status: SafetyAlertStatus): string {
  if (status === 'PENDING_REVIEW') return 'bg-[#FBF3DB] text-[#956400] border-[#EAEAEA]';
  if (status === 'CONFIRMED') return 'bg-[#FDEBEC] text-[#9F2F2D] border-[#EAEAEA]';
  return 'bg-[#F7F6F3] text-[#6B6B6B] border-[#EAEAEA]';
}

function AlertRow({
  alert,
  selected,
  onSelect,
}: {
  alert: SafetyAlertResponse;
  selected: boolean;
  onSelect(): void;
}) {
  useTranslation();

  return (
    <button
      type="button"
      onClick={onSelect}
      aria-current={selected ? 'true' : undefined}
      className={`w-full min-w-0 rounded-lg border p-3 sm:p-4 text-left transition-colors ${
        selected
          ? 'border-[#F66B17] bg-[#FBF3DB]/30'
          : 'border-[#EAEAEA] bg-white hover:border-[#2F3437]/15 hover:bg-[#F7F6F3]'
      }`}
    >
      <div className="flex flex-wrap lg:flex-nowrap items-start justify-between gap-3 lg:gap-2 min-w-0">
        <div className="min-w-0 lg:flex-1">
          <p className="text-xs font-bold uppercase tracking-widest text-[#6B6B6B] lg:sr-only">
            {formatLabel(alert.alertType)}
          </p>
          <p className="mt-1 lg:mt-0 lg:text-sm lg:leading-[18px] font-semibold text-[#2F3437] break-words line-clamp-2">
            {formatLabel(alert.candidateSubtype)}
          </p>
        </div>
        <span
          className={`shrink-0 rounded-full border px-2.5 py-1 text-[11px] font-bold ${statusTone(alert.status)}`}
        >
          {formatLabel(alert.status)}
        </span>
      </div>
      <div className="workflow-alert-meta mt-3 lg:mt-1 flex flex-wrap gap-x-4 lg:gap-x-2 gap-y-1 lg:gap-y-0 text-xs lg:text-[11px] lg:leading-4 text-[#6B6B6B]">
        <span>{tr('common.value_detections', { value1: alert.detectionCount })}</span>
        <span
          className="workflow-alert-time"
          title={tr('common.last_seen_value', { value1: formatDate(alert.lastDetectedAt) })}
        >
          <span className="lg:hidden">
            {tr('common.last_seen_value', { value1: formatDate(alert.lastDetectedAt) })}
          </span>
          <time
            className="hidden lg:inline"
            dateTime={alert.lastDetectedAt}
            aria-label={tr('common.last_seen_value', { value1: formatDate(alert.lastDetectedAt) })}
          >
            {formatDate(alert.lastDetectedAt)}
          </time>
        </span>
        <span
          className="lg:truncate"
          title={alert.zoneId ? tr('safetyUi.zoneRecorded') : tr('common.no_resolved_zone')}
        >
          {alert.zoneId ? tr('safetyUi.zoneRecorded') : tr('common.no_resolved_zone')}
        </span>
      </div>
    </button>
  );
}

type WorkspaceTab = 'Overview' | 'Alerts' | 'Incidents' | 'Checklists' | 'Documents';
function initialWorkspaceTab(session: Pick<LoginResponse, 'user'>): WorkspaceTab {
  const roles = session.user.roleAssignments;
  return roles.some(({ role }) => role === 'SAFETY_OFFICER')
    ? 'Overview'
    : roles.some(({ role }) => role === 'CONTRACTOR_REPRESENTATIVE')
      ? 'Incidents'
      : 'Checklists';
}

export function SafetyAlertsView({
  view,
  onViewChange,
  onSiteChange,
  onRecordSelect,
  onAlertIdsConsumed,
  apiUrl,
  authenticatedSession,
  onSignOut,
  initialSiteId,
  initialAlertId,
  initialRelatedAlertFilter,
  initialAlertIds,
  suggestedWorkerId,
  initialIncidentId,
  initialChecklistId,
  initialActionId,
  initialDocumentWorkerId,
  initialStatus,
  initialType,
}: SafetyAlertsViewProps) {
  const inbox = useContext(SafetyInboxContext);
  const detailOnly = Boolean(inbox?.detailOnly);
  const { t: tSafety } = useTranslation(SAFETY_NAMESPACE);
  useTranslation();

  const client = useManagementClient(apiUrl);
  const inRouter = useInRouterContext();
  const queryClient = useQueryClient();
  const [workspaceTab, setWorkspaceTab] = useState<WorkspaceTab>(
    view ??
      (initialDocumentWorkerId
        ? 'Documents'
        : initialIncidentId || (initialAlertIds && initialAlertIds.length > 0)
          ? 'Incidents'
          : initialChecklistId
            ? 'Checklists'
            : initialAlertId || initialType || initialStatus
              ? 'Alerts'
              : authenticatedSession
                ? initialWorkspaceTab(authenticatedSession)
                : 'Alerts'),
  );
  const [previousView, setPreviousView] = useState(view);
  if (view !== previousView) {
    setPreviousView(view);
    if (view) setWorkspaceTab(view);
  }
  const [relatedAlertFilter, setRelatedAlertFilter] = useState(initialRelatedAlertFilter);
  const [previousRelatedAlertFilter, setPreviousRelatedAlertFilter] =
    useState(initialRelatedAlertFilter);
  if (previousRelatedAlertFilter !== initialRelatedAlertFilter) {
    setPreviousRelatedAlertFilter(initialRelatedAlertFilter);
    setRelatedAlertFilter(initialRelatedAlertFilter);
  }
  const [relatedChecklistFilter, setRelatedChecklistFilter] =
    useState<import('../safety/safety-context').RelatedChecklistFilter>();
  const [requestedChecklistId, setRequestedChecklistId] = useState(initialChecklistId ?? '');
  const [createdIncidentId, setCreatedIncidentId] = useState('');
  const [checklistDraft, setChecklistDraft] = useState<{ teamId: string; day: string }>();
  const [incidentReturn, setIncidentReturn] = useState<'Overview' | 'Checklists'>();
  const [previousChecklistLink, setPreviousChecklistLink] = useState(initialChecklistId);
  if (previousChecklistLink !== initialChecklistId) {
    setPreviousChecklistLink(initialChecklistId);
    if (initialChecklistId) {
      setRelatedChecklistFilter(undefined);
      setChecklistDraft(undefined);
      setRequestedChecklistId(initialChecklistId);
      setWorkspaceTab('Checklists');
    }
  }
  const incidentLink = (initialIncidentId ?? '') + ':' + (initialActionId ?? '');
  const [previousIncidentLink, setPreviousIncidentLink] = useState(incidentLink);
  if (previousIncidentLink !== incidentLink) {
    setPreviousIncidentLink(incidentLink);
    if (initialIncidentId) {
      setCreatedIncidentId('');
      setRelatedAlertFilter(undefined);
      setRelatedChecklistFilter(undefined);
      setIncidentReturn(undefined);
      setWorkspaceTab('Incidents');
    }
  }
  const [incidentSourceAlert, setIncidentSourceAlert] = useState('');
  const [incidentSourceAlertIds, setIncidentSourceAlertIds] = useState<string[]>(() =>
    initialAlertIds?.length ? [...initialAlertIds] : [],
  );
  const initialAlertIdsKey = (initialAlertIds ?? []).join(',');
  const [previousInitialAlertIdsKey, setPreviousInitialAlertIdsKey] = useState(initialAlertIdsKey);
  if (previousInitialAlertIdsKey !== initialAlertIdsKey) {
    setPreviousInitialAlertIdsKey(initialAlertIdsKey);
    const nextAlertIds = initialAlertIds?.length ? [...initialAlertIds] : [];
    setIncidentSourceAlertIds(nextAlertIds);
    if (nextAlertIds.length > 0) {
      setCreatedIncidentId('');
      setRelatedAlertFilter(undefined);
      setRelatedChecklistFilter(undefined);
      setIncidentReturn(undefined);
      setIncidentSourceAlert('');
      setWorkspaceTab('Incidents');
    }
  }
  const alertPanelId = useId();
  const [alertDetailTab, setAlertDetailTab] = useState('review');
  const alertDetailScroll = useRef<HTMLDivElement>(null);
  const [mobileAlertDetail, setMobileAlertDetail] = useState(!!initialAlertId);
  const [localSession, setSession] = useState<LoginResponse | null>(null);
  const session = authenticatedSession ?? localSession;
  const externalSession = authenticatedSession !== undefined;
  const [sessionScope, setSessionScope] = useState<string>(() => crypto.randomUUID());
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [requestedSiteId, setRequestedSiteId] = useState(initialSiteId ?? '');
  const [requestedAlertId, setRequestedAlertId] = useState(initialAlertId ?? '');
  const [status, setStatus] = useState<'ALL' | SafetyAlertStatus>(initialStatus ?? 'ALL');
  const [type, setType] = useState<'ALL' | SafetyAlertType>(initialType ?? 'ALL');
  const [offset, setOffset] = useState(0);
  const [reviewReason, setReviewReason] = useState('');
  const [previousInboxStatus, setPreviousInboxStatus] = useState(inbox?.status);
  if (previousInboxStatus !== inbox?.status) {
    setPreviousInboxStatus(inbox?.status);
    setOffset(0);
  }
  const activeSession = useRef<{ token: string; userId: string; sessionScope: string } | null>(
    null,
  );
  const lifecycleGeneration = useRef(0);
  const externalScope = useRef(sessionScope);

  // Minimal appropriate mount semantics: adjust filters when navigation initial* props change without useEffect
  const [prevInitialType, setPrevInitialType] = useState(initialType);
  if (prevInitialType !== initialType) {
    setPrevInitialType(initialType);
    setType(initialType ?? 'ALL');
  }

  const [prevInitialStatus, setPrevInitialStatus] = useState(initialStatus);
  if (prevInitialStatus !== initialStatus) {
    setPrevInitialStatus(initialStatus);
    setStatus(initialStatus ?? 'ALL');
  }

  const [prevInitialAlertId, setPrevInitialAlertId] = useState(initialAlertId);
  if (prevInitialAlertId !== initialAlertId) {
    setPrevInitialAlertId(initialAlertId);
    setRequestedAlertId(initialAlertId ?? '');
    setReviewReason('');
    if (initialAlertId) {
      setWorkspaceTab('Alerts');
      setAlertDetailTab('review');
      setRelatedAlertFilter(initialRelatedAlertFilter);
      setMobileAlertDetail(true);
    }
  }

  const removeSessionQueries = useCallback(
    (scope: string) => {
      void queryClient.cancelQueries({ queryKey: ['sites', apiUrl, scope] });
      void queryClient.cancelQueries({ queryKey: ['safety-alerts', apiUrl, scope] });
      void queryClient.cancelQueries({ queryKey: ['safety-alert', apiUrl, scope] });
      void queryClient.cancelQueries({ queryKey: ['safety-workflow', apiUrl, scope] });
      queryClient.removeQueries({ queryKey: ['safety-workflow', apiUrl, scope] });
      for (const mutation of queryClient.getMutationCache().getAll())
        if (mutation.options.meta?.safetySession === scope)
          queryClient.getMutationCache().remove(mutation);
      // Cancel sensitive in-flight queries
      void queryClient.cancelQueries({ queryKey: ['safety-alert-evidence', apiUrl, scope] });
      void queryClient.cancelQueries({ queryKey: ['observation-identity-context', apiUrl, scope] });
      void queryClient.cancelQueries({ queryKey: ['observation-identity-workers', apiUrl, scope] });
      void queryClient.cancelQueries({
        queryKey: ['observation-identity-decisions', apiUrl, scope],
      });

      // Evict all session and identity data from TanStack cache
      queryClient.removeQueries({ queryKey: ['sites', apiUrl, scope] });
      queryClient.removeQueries({ queryKey: ['safety-alerts', apiUrl, scope] });
      queryClient.removeQueries({ queryKey: ['safety-alert', apiUrl, scope] });
      queryClient.removeQueries({ queryKey: ['safety-alert-evidence', apiUrl, scope] });
      queryClient.removeQueries({ queryKey: ['observation-identity-context', apiUrl, scope] });
      queryClient.removeQueries({ queryKey: ['observation-identity-workers', apiUrl, scope] });
      queryClient.removeQueries({ queryKey: ['observation-identity-decisions', apiUrl, scope] });
    },
    [apiUrl, queryClient],
  );

  const login = useMutation({
    mutationFn: async () => {
      const generation = lifecycleGeneration.current;
      const result = await client.login(username, password);
      const canReviewSafetyAlerts = result.user.roleAssignments.some(
        ({ role, siteId }) => ['SAFETY_OFFICER', 'SITE_MANAGER'].includes(role) && siteId !== null,
      );
      if (!canReviewSafetyAlerts) {
        await client.logout().catch(() => undefined);
        throw new Error(
          tr(
            'safety_alerts_view.a_global_admin_or_site_scoped_safety_contractor_representative_or_manager_role_is',
          ),
        );
      }
      if (result.user.mustChangePassword) {
        await client.logout().catch(() => undefined);
        throw new Error(
          tr('safety_alerts_view.change_the_temporary_password_before_opening_safety_alerts'),
        );
      }
      if (generation !== lifecycleGeneration.current) {
        void client.logout().catch(() => undefined);
        return;
      }
      const freshScope = crypto.randomUUID();
      activeSession.current = {
        token: result.accessToken,
        userId: result.user.id,
        sessionScope: freshScope,
      };
      setWorkspaceTab(
        initialAlertId || initialType || initialStatus ? 'Alerts' : initialWorkspaceTab(result),
      );
      setSession(result);
      setSessionScope(freshScope);
      setIncidentSourceAlert('');
      setIncidentSourceAlertIds([]);
      setPassword('');
      // Do not retain LoginResponse in TanStack mutation data because it contains the access token.
    },
  });

  useEffect(() => {
    if (authenticatedSession)
      activeSession.current = {
        token: authenticatedSession.accessToken,
        userId: authenticatedSession.user.id,
        sessionScope,
      };
  }, [authenticatedSession, sessionScope]);

  useEffect(() => {
    lifecycleGeneration.current += 1;
    const scope = externalScope.current;
    return () => {
      lifecycleGeneration.current += 1;
      const current = activeSession.current;
      activeSession.current = null;
      if (externalSession) {
        removeSessionQueries(scope);
        return;
      }
      if (!current) return;
      removeSessionQueries(current.sessionScope);
      void client.logout().catch(() => undefined);
    };
  }, [client, removeSessionQueries, externalSession]);

  const token = session?.accessToken ?? '';
  const sites = useQuery({
    queryKey: ['sites', apiUrl, sessionScope],
    queryFn: ({ signal }) =>
      loadAllPages((options) => client.listSites(token, options, { signal }), signal),
    enabled: token.length > 0 && !detailOnly,
  });

  const siteIdsForCurrentTab = useMemo(
    () =>
      new Set(
        session?.user.roleAssignments.flatMap(({ role, siteId }) =>
          siteId &&
          (['SAFETY_OFFICER', 'SITE_MANAGER'].includes(role) ||
            (['Incidents', 'Checklists'].includes(workspaceTab) &&
              role === 'CONTRACTOR_REPRESENTATIVE'))
            ? [siteId.toLowerCase()]
            : [],
        ) ?? [],
      ),
    [session, workspaceTab],
  );
  const visibleSites = useMemo(
    () => sites.data?.items.filter((site) => siteIdsForCurrentTab.has(site.id.toLowerCase())) ?? [],
    [siteIdsForCurrentTab, sites.data?.items],
  );

  const matchedRequestedSite = requestedSiteId
    ? visibleSites.find((site) => site.id.toLowerCase() === requestedSiteId.toLowerCase())
    : undefined;
  const alertSiteUnavailable = !!requestedSiteId && sites.isSuccess && !matchedRequestedSite;
  const selectedSiteId = detailOnly
    ? (inbox?.activeSiteId ?? requestedSiteId)
    : alertSiteUnavailable
      ? ''
      : (matchedRequestedSite?.id ?? visibleSites[0]?.id ?? '');

  const [prevInitialSiteId, setPrevInitialSiteId] = useState(initialSiteId);
  if (prevInitialSiteId !== initialSiteId) {
    setPrevInitialSiteId(initialSiteId);
    if (initialSiteId !== selectedSiteId) {
      setIncidentReturn(undefined);
      setRelatedAlertFilter(undefined);
      setChecklistDraft(undefined);
      setRelatedChecklistFilter(undefined);
      setRequestedChecklistId(initialChecklistId ?? '');
      setCreatedIncidentId('');
      setRequestedAlertId(initialAlertId ?? '');
      setReviewReason('');
      setMobileAlertDetail(!!initialAlertId);
      setIncidentSourceAlert('');
      setIncidentSourceAlertIds(initialAlertIds?.length ? [...initialAlertIds] : []);
    }
    setRequestedSiteId(initialSiteId ?? '');
  }

  useEffect(() => {
    if (view && view !== workspaceTab) {
      onViewChange?.(workspaceTab, selectedSiteId, {
        relatedAlertFilter: workspaceTab === 'Alerts' ? relatedAlertFilter : undefined,
      });
    }
  }, [view, workspaceTab, onViewChange, selectedSiteId, relatedAlertFilter]);
  const canReviewSafety =
    session?.user.roleAssignments.some(
      (r) =>
        r.role === 'SAFETY_OFFICER' && r.siteId?.toLowerCase() === selectedSiteId.toLowerCase(),
    ) ?? false;
  const canAlerts = session?.user.roleAssignments.some(
    (r) => r.role === 'SAFETY_OFFICER' && r.siteId?.toLowerCase() === selectedSiteId.toLowerCase(),
  );
  const canOverview = session?.user.roleAssignments.some(
    (r) =>
      ['SAFETY_OFFICER', 'SITE_MANAGER', 'CONTRACTOR_REPRESENTATIVE'].includes(r.role) &&
      r.siteId?.toLowerCase() === selectedSiteId.toLowerCase(),
  );
  const queueStatus = inbox?.status ?? status;
  const alerts = useQuery({
    queryKey: [
      'safety-alerts',
      apiUrl,
      sessionScope,
      selectedSiteId,
      queueStatus,
      type,
      offset,
      relatedAlertFilter,
    ],
    queryFn: ({ signal }) =>
      client.listSafetyAlerts(
        token,
        selectedSiteId,
        {
          offset,
          limit: alertPageSize,
          ...(queueStatus === 'ALL' ? {} : { status: queueStatus }),
          ...(type === 'ALL' ? {} : { type }),
          ...(relatedAlertFilter ?? {}),
        },
        { signal },
      ),
    enabled:
      token.length > 0 &&
      selectedSiteId.length > 0 &&
      !!canAlerts &&
      workspaceTab === 'Alerts' &&
      !detailOnly,
  });
  if (alerts.data && offset > 0 && offset >= alerts.data.total) {
    setOffset(Math.max(0, Math.floor((alerts.data.total - 1) / alertPageSize) * alertPageSize));
  }

  const selectedAlertId = detailOnly
    ? (inbox?.activeAlertId ?? '')
    : requestedAlertId || (inbox ? '' : (alerts.data?.items[0]?.id ?? ''));
  const currentReviewRecord = useRef('');
  const reviewRecord = JSON.stringify([sessionScope, selectedSiteId, selectedAlertId]);
  useEffect(() => {
    currentReviewRecord.current = reviewRecord;
  }, [reviewRecord]);

  const detail = useQuery({
    queryKey: ['safety-alert', apiUrl, sessionScope, selectedSiteId, selectedAlertId],
    queryFn: ({ signal }) =>
      client.getSafetyAlert(token, selectedSiteId, selectedAlertId, { signal }),
    enabled:
      token.length > 0 &&
      selectedSiteId.length > 0 &&
      selectedAlertId.length > 0 &&
      !!canAlerts &&
      workspaceTab === 'Alerts',
  });

  const detailAccessDenied =
    detail.error instanceof ApiError && [401, 403, 404].includes(detail.error.status ?? 0);
  useEffect(() => {
    if (!detailAccessDenied) return;
    for (const prefix of [
      'safety-alert-evidence',
      'observation-identity-context',
      'observation-identity-workers',
      'observation-identity-decisions',
    ]) {
      const queryKey = [prefix, apiUrl, sessionScope, selectedSiteId, selectedAlertId];
      void queryClient.cancelQueries({ queryKey });
      queryClient.removeQueries({ queryKey });
    }
    const contextKey = [
      'safety-workflow',
      apiUrl,
      sessionScope,
      selectedSiteId,
      'alert-context',
      selectedAlertId,
    ];
    void queryClient.cancelQueries({ queryKey: contextKey });
    queryClient.removeQueries({ queryKey: contextKey });
  }, [detailAccessDenied, apiUrl, sessionScope, selectedSiteId, selectedAlertId, queryClient]);

  const hasAlertQueueFilter = Boolean(selectedSiteId && workspaceTab === 'Alerts' && canAlerts);
  const hasSelectedAlertSummary = Boolean(
    hasAlertQueueFilter && detail.data && !detailAccessDenied,
  );
  const detections = detail.data?.detections ?? [];
  const previewDetection =
    detections.find((item) => item.evidence?.some((e) => e.available)) ?? detections[0];
  const visibleDetections =
    alertDetailTab === 'evidence' ? detections : previewDetection ? [previewDetection] : [];
  const canCreateIncidentFromAlert = Boolean(
    hasSelectedAlertSummary &&
    canReviewSafety &&
    detail.data?.status === 'CONFIRMED' &&
    !detail.data?.incidentId,
  );
  const selectedForIncident = inbox?.selectedAlertIds ?? [];
  const incidentHref =
    inbox &&
    buildMultiAlertIncidentHref(
      selectedSiteId,
      selectedForIncident.length
        ? selectedForIncident
        : canCreateIncidentFromAlert && detailOnly
          ? [selectedAlertId]
          : [],
    );
  const inFlightReviews = useRef(new Set<string>());
  const review = useMutation({
    mutationFn: async (input: {
      targetStatus: SafetyAlertReviewTargetStatus;
      siteId: string;
      alertId: string;
      expectedRevision: number;
      reason: string;
      record: string;
      sessionScope: string;
      inboxScope?: string;
    }) => {
      return client.reviewSafetyAlert(token, input.siteId, input.alertId, {
        commandId: crypto.randomUUID(),
        expectedRevision: input.expectedRevision,
        targetStatus: input.targetStatus,
        reason: input.reason,
      });
    },
    onSuccess: async (result, input) => {
      if (activeSession.current?.sessionScope !== input.sessionScope) return;
      if (currentReviewRecord.current === input.record) {
        if (!input.inboxScope) setRequestedAlertId(result.alert.id);
        setReviewReason('');
      }
      queryClient.setQueryData<typeof detail.data>(
        ['safety-alert', apiUrl, input.sessionScope, input.siteId, input.alertId],
        (current) =>
          current && current.revision <= result.alert.revision
            ? { ...current, ...result.alert }
            : current,
      );
      notifyWorkflowSuccess();
      await Promise.all([
        queryClient.invalidateQueries({
          queryKey: ['safety-alerts', apiUrl, input.sessionScope, input.siteId],
        }),
        queryClient.invalidateQueries({
          queryKey: ['safety-alert', apiUrl, input.sessionScope, input.siteId, input.alertId],
        }),
        queryClient.invalidateQueries({
          queryKey: ['safety-workflow', apiUrl, input.sessionScope, input.siteId],
        }),
        refreshSafetyInbox(queryClient, input.inboxScope),
      ]);
    },
    onError: async (error, input) => {
      if (activeSession.current?.sessionScope !== input.sessionScope) return;
      notifyWorkflowFailure(error);
      if (error instanceof ApiError && error.status === 409) {
        if (currentReviewRecord.current === input.record) setReviewReason('');
        await Promise.all([
          queryClient.invalidateQueries({
            queryKey: ['safety-alerts', apiUrl, input.sessionScope, input.siteId],
          }),
          queryClient.invalidateQueries({
            queryKey: ['safety-alert', apiUrl, input.sessionScope, input.siteId, input.alertId],
          }),
          refreshSafetyInbox(queryClient, input.inboxScope),
        ]);
      }
    },
  });
  const submitReview = (status: SafetyAlertReviewTargetStatus) => {
    if (
      inFlightReviews.current.has(reviewRecord) ||
      !canReviewSafety ||
      !detail.data ||
      detail.isError ||
      detail.isFetching ||
      reviewReason.trim().length < 5 ||
      detail.data.status !== 'PENDING_REVIEW'
    )
      return;
    inFlightReviews.current.add(reviewRecord);
    void review
      .mutateAsync({
        targetStatus: status,
        siteId: selectedSiteId,
        alertId: detail.data.id,
        expectedRevision: detail.data.revision,
        reason: reviewReason,
        record: reviewRecord,
        sessionScope,
        inboxScope: inbox?.scope,
      })
      .catch(() => {})
      .finally(() => inFlightReviews.current.delete(reviewRecord));
  };
  const reviewError = review.variables?.record === reviewRecord ? review.error : undefined;

  const resetReviewDraft = () => {
    review.reset();
    setReviewReason('');
  };

  const handleLogin = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    login.mutate();
  };

  const handleLogout = () => {
    setIncidentReturn(undefined);
    setRelatedAlertFilter(undefined);
    setRelatedChecklistFilter(undefined);
    setChecklistDraft(undefined);
    if (externalSession) {
      removeSessionQueries(sessionScope);
      onSignOut?.();
      return;
    }
    const current = activeSession.current;
    activeSession.current = null;
    if (current) removeSessionQueries(current.sessionScope);
    login.reset();
    setSession(null);
    setSessionScope('');
    setIncidentSourceAlert('');
    setIncidentSourceAlertIds([]);
    setRequestedSiteId('');
    setRequestedAlertId('');
    setOffset(0);
    setReviewReason('');
    if (current) void client.logout().catch(() => undefined);
  };

  if (!session) {
    return (
      <div className="mx-auto max-w-lg rounded-lg border border-[#EAEAEA] bg-white p-7">
        <p className="text-xs font-bold uppercase tracking-[0.15em] text-[#6B6B6B]">
          {tr('common.site_safety_workspace')}
        </p>
        <h1 className="mt-2 text-2xl font-bold text-[#2F3437]">
          {tr('common.safety_alert_queue')}
        </h1>
        <p className="mt-2 text-sm leading-6 text-[#6B6B6B]">
          {tr(
            'safety_alerts_view.sign_in_with_your_site_role_to_manage_incidents_corrective_work_and_safety_tasks_o',
          )}
        </p>
        <form className="mt-6 space-y-4" onSubmit={handleLogin}>
          <label className="block text-sm font-semibold text-[#2F3437]">
            {tr('common.username')}
            <input
              required
              autoComplete="username"
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              className="mt-1.5 w-full rounded-md border border-[#EAEAEA] px-3 py-2.5 font-normal outline-none focus:border-[#F66B17] focus:ring-2 focus:ring-[#F66B17]/10"
            />
          </label>
          <label className="block text-sm font-semibold text-[#2F3437]">
            {tr('common.password')}
            <input
              required
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              className="mt-1.5 w-full rounded-md border border-[#EAEAEA] px-3 py-2.5 font-normal outline-none focus:border-[#F66B17] focus:ring-2 focus:ring-[#F66B17]/10"
            />
          </label>
          {login.error && (
            <p role="alert" className="rounded-md bg-[#FDEBEC] px-3 py-2 text-sm text-[#9F2F2D]">
              {errorMessage(login.error)}
            </p>
          )}
          <button
            type="submit"
            disabled={login.isPending}
            className="w-full rounded-md bg-[#111111] px-4 py-2.5 text-sm font-bold text-white hover:bg-[#333333] disabled:cursor-wait disabled:opacity-60"
          >
            {login.isPending ? tr('common.signing_in') : tr('common.sign_in')}
          </button>
        </form>
      </div>
    );
  }

  if (detailOnly && !selectedAlertId) return null;

  const contextControls = (
    <div className="flex min-w-0 flex-wrap items-center gap-3">
      <label className="flex min-w-0 w-full sm:w-auto flex-wrap sm:flex-nowrap items-center gap-2.5 text-sm font-semibold text-slate-700">
        <span className="shrink-0">{tr('common.site_fa7955')}</span>
        <SmartNativeSelect
          value={selectedSiteId}
          onChange={(event) => {
            setRelatedAlertFilter(undefined);
            setRelatedChecklistFilter(undefined);
            setIncidentReturn(undefined);
            setChecklistDraft(undefined);
            setRequestedChecklistId('');
            setCreatedIncidentId('');
            setRequestedSiteId(event.target.value);
            onSiteChange?.(event.target.value);
            setMobileAlertDetail(false);
            setIncidentSourceAlert('');
            setIncidentSourceAlertIds([]);
            setRequestedAlertId('');
            setOffset(0);
            resetReviewDraft();
          }}
          disabled={sites.isPending || visibleSites.length === 0}
          className="h-10 w-full sm:w-80 min-w-0 truncate rounded-xl border border-slate-300 bg-white px-3.5 text-sm font-medium text-slate-900 shadow-2xs transition-colors hover:border-slate-400 focus-visible:border-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900"
        >
          {alertSiteUnavailable && (
            <option value="" disabled>
              {tr('accounts.selectSite')}
            </option>
          )}
          {visibleSites.map((site) => (
            <option key={site.id} value={site.id}>
              {site.code} · {site.name}
            </option>
          ))}
        </SmartNativeSelect>
      </label>
      {(!externalSession || (!inRouter && Boolean(onSignOut))) && (
        <button
          type="button"
          onClick={handleLogout}
          className="inline-flex h-10 items-center rounded-xl border border-slate-300 bg-white px-3.5 text-sm font-semibold text-slate-800 hover:bg-slate-50 shrink-0 max-w-full truncate"
        >
          {tr('common.sign_out_value', { value1: session.user.displayName })}
        </button>
      )}
    </div>
  );

  return (
    <div
      data-testid="safety-operations-fullwidth-root"
      className={
        view && !detailOnly
          ? 'safety-operations-screen'
          : 'w-full min-w-0 space-y-3.5 text-slate-900'
      }
    >
      {alertSiteUnavailable && <p role="alert">{tr('ppeNotifications.targetUnavailable')}</p>}
      {view !== 'Incidents' && !detailOnly && (
        <div
          className={
            view
              ? 'safety-workspace-context'
              : 'rounded-2xl border border-slate-200/90 bg-white shadow-2xs min-w-0'
          }
        >
          <header className="flex flex-col gap-3 px-4 py-3.5 sm:px-5 lg:flex-row lg:items-center lg:justify-between min-w-0">
            {view === 'Alerts' && !inbox && (
              <h1 className="text-xl font-bold">{tr('labels.ALERTS')}</h1>
            )}
            {!view && (
              <div className="min-w-0">
                <h1 className="text-2xl sm:text-[26px] font-bold tracking-tight text-slate-950">
                  {tr('common.safety_operations')}
                </h1>
                <p className="mt-0.5 text-xs sm:text-[13px] text-slate-500">
                  {tr(
                    'safety_alerts_view.review_alerts_manage_corrective_work_and_verify_safety_tasks_for_your_site',
                  )}
                </p>
              </div>
            )}
            {contextControls}
          </header>

          {!view && (
            <nav
              className="flex flex-wrap items-center gap-1 border-t border-slate-100 bg-slate-50/70 px-3 py-2 sm:px-4 rounded-b-2xl"
              aria-label={tr('common.safety_workspace')}
            >
              {(
                [
                  'Overview',
                  'Alerts',
                  'Incidents',
                  'Checklists',
                  ...(canReviewSafety ? ['Documents' as const] : []),
                ] as const
              ).map((tab) => (
                <button
                  type="button"
                  key={tab}
                  aria-pressed={workspaceTab === tab}
                  disabled={
                    (tab === 'Alerts' && !canAlerts) || (tab === 'Overview' && !canOverview)
                  }
                  onClick={() => setWorkspaceTab(tab)}
                  className={
                    'min-h-9 rounded-xl px-3.5 py-1.5 text-sm font-semibold transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ' +
                    (workspaceTab === tab
                      ? 'bg-[#0F172A] text-white shadow-2xs'
                      : 'text-slate-700 hover:bg-white hover:text-slate-950')
                  }
                >
                  {tab === 'Documents' ? tr('documents.reviewQueue') : localizedLabel(tab)}
                </button>
              ))}
            </nav>
          )}
        </div>
      )}
      <section
        data-tour-anchor="alerts-queue-filter"
        className={
          'grid gap-3 sm:gap-4 rounded-2xl border border-slate-200/90 bg-white p-4 shadow-2xs grid-cols-1 sm:grid-cols-2 min-w-0 ' +
          (workspaceTab === 'Alerts' && canAlerts && !detailOnly
            ? mobileAlertDetail
              ? 'hidden lg:grid'
              : ''
            : 'hidden')
        }
      >
        {workspaceTab === 'Alerts' && canAlerts && !detailOnly && (
          <>
            {!inbox && (
              <label className="min-w-0 text-xs font-bold uppercase tracking-wider text-[#6B6B6B]">
                {tr('common.status')}
                <SmartNativeSelect
                  value={status}
                  onChange={(event) => {
                    setStatus(event.target.value as 'ALL' | SafetyAlertStatus);
                    setRequestedAlertId('');
                    setOffset(0);
                    resetReviewDraft();
                  }}
                  className="mt-1.5 w-full min-w-0 truncate rounded-md border border-[#EAEAEA] bg-white px-3 py-2 text-sm font-semibold text-[#2F3437]"
                >
                  <option value="ALL">{tr('common.all_statuses_8ee573')}</option>
                  {statusOptions.map((value) => (
                    <option key={value} value={value}>
                      {formatLabel(value)}
                    </option>
                  ))}
                </SmartNativeSelect>
              </label>
            )}
            <label className="min-w-0 text-xs font-bold uppercase tracking-wider text-[#6B6B6B] sm:col-span-2 lg:col-span-1">
              {tr('common.alert_type')}
              <SmartNativeSelect
                value={type}
                onChange={(event) => {
                  setType(event.target.value as 'ALL' | SafetyAlertType);
                  setRequestedAlertId('');
                  setOffset(0);
                  resetReviewDraft();
                }}
                className="mt-1.5 w-full min-w-0 truncate rounded-md border border-[#EAEAEA] bg-white px-3 py-2 text-sm font-semibold text-[#2F3437]"
              >
                <option value="ALL">{tr('common.all_types')}</option>
                {alertTypeOptions.map((value) => (
                  <option key={value} value={value}>
                    {formatLabel(value)}
                  </option>
                ))}
              </SmartNativeSelect>
            </label>
          </>
        )}
      </section>

      {!detailOnly && sites.isPending && (
        <p className="rounded-lg bg-white p-5 text-sm">{tr('common.loading_sites_c334d0')}</p>
      )}
      {!detailOnly && sites.error && (
        <p role="alert" className="rounded-lg bg-[#FDEBEC] p-5 text-sm text-[#9F2F2D]">
          {errorMessage(sites.error)}
        </p>
      )}
      {!detailOnly && sites.data && visibleSites.length === 0 && (
        <p className="rounded-lg bg-white p-5 text-sm text-[#6B6B6B]">
          {tr('safety_alerts_view.no_site_with_safety_workflow_access_is_assigned_to_this_account')}
        </p>
      )}

      {selectedSiteId && canReviewSafety && workspaceTab === 'Documents' && (
        <WorkerDocumentReviewView
          key={selectedSiteId + sessionScope}
          client={client}
          token={token}
          siteId={selectedSiteId}
          scope={sessionScope}
          initialWorkerId={initialDocumentWorkerId}
        />
      )}
      {!detailOnly && selectedSiteId && canOverview && (
        <section hidden={workspaceTab !== 'Overview'}>
          <SafetyOverviewView
            key={'overview' + sessionScope + selectedSiteId}
            client={client}
            apiUrl={apiUrl}
            scope={sessionScope}
            token={token}
            siteId={selectedSiteId}
            user={session.user}
            active={workspaceTab === 'Overview'}
            canAlerts={!!canAlerts}
            canAssign={session.user.roleAssignments.some(
              (r) =>
                r.role === 'SAFETY_OFFICER' &&
                r.siteId?.toLowerCase() === selectedSiteId.toLowerCase(),
            )}
            onAlerts={(filter) => {
              setRelatedAlertFilter(filter);
              setStatus('ALL');
              setType('ALL');
              setRequestedAlertId('');
              setOffset(0);
              setWorkspaceTab('Alerts');
            }}
            onViewChecklists={(teamId, day, name) => {
              setRelatedChecklistFilter({
                teamId,
                fromDate: day,
                toDate: day,
                timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
                caption: name + ' · ' + day,
              });
              setRequestedChecklistId('');
              setWorkspaceTab('Checklists');
            }}
            onChecklist={(teamId, day) => {
              setChecklistDraft({ teamId, day });
              setWorkspaceTab('Checklists');
            }}
          />
        </section>
      )}
      {!detailOnly && selectedSiteId && (
        <section hidden={workspaceTab !== 'Checklists'}>
          <SafetyChecklistsView
            key={JSON.stringify([
              sessionScope,
              selectedSiteId,
              requestedChecklistId,
              relatedChecklistFilter?.teamId,
              relatedChecklistFilter?.fromDate,
              relatedChecklistFilter?.toDate,
              relatedChecklistFilter?.timezone,
            ])}
            client={client}
            apiUrl={apiUrl}
            scope={sessionScope}
            token={token}
            siteId={selectedSiteId}
            user={session.user}
            active={workspaceTab === 'Checklists'}
            context={relatedChecklistFilter}
            onClearContext={() => setRelatedChecklistFilter(undefined)}
            onBackToOverview={() => setWorkspaceTab('Overview')}
            initialChecklistId={requestedChecklistId}
            draft={checklistDraft}
            onDraftConsumed={() => setChecklistDraft(undefined)}
            onIncident={(id) => {
              setIncidentReturn('Checklists');
              setCreatedIncidentId(id);
              setIncidentSourceAlert('');
              setIncidentSourceAlertIds([]);
              setWorkspaceTab('Incidents');
            }}
          />
        </section>
      )}
      {workspaceTab === 'Alerts' && relatedAlertFilter && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg bg-[var(--surface-bone)] p-3">
          <p className="text-sm">
            {tr('safety_workspace.related_alerts_value1', { value1: relatedAlertFilter.caption })}
          </p>
          <div className="flex gap-2">
            <button
              className="text-sm font-semibold underline"
              onClick={() => setWorkspaceTab('Overview')}
            >
              {tr('safety_workspace.back_to_overview')}
            </button>
            <button
              className="text-sm font-semibold underline"
              onClick={() => {
                setRelatedAlertFilter(undefined);
                setOffset(0);
                onViewChange?.('Alerts', selectedSiteId);
              }}
            >
              {tr('safety_workspace.clear_context_filter')}
            </button>
          </div>
        </div>
      )}

      {selectedSiteId && workspaceTab === 'Incidents' && (
        <IncidentView
          context={view ? contextControls : undefined}
          onBack={incidentReturn ? () => setWorkspaceTab(incidentReturn) : undefined}
          backLabel={
            incidentReturn === 'Overview'
              ? tr('safety_workspace.back_to_overview')
              : tr('safety_workspace.back_to_checklists')
          }
          onOpenChecklist={(id) => {
            setRelatedChecklistFilter(undefined);
            setChecklistDraft(undefined);
            setRequestedChecklistId(id);
            setWorkspaceTab('Checklists');
          }}
          initialIncidentId={createdIncidentId || initialIncidentId}
          initialActionId={initialActionId}
          onSelect={(id) => onRecordSelect?.('incidentId', id, selectedSiteId)}
          key={sessionScope + selectedSiteId}
          client={client}
          apiUrl={apiUrl}
          scope={sessionScope}
          token={token}
          siteId={selectedSiteId}
          user={session.user}
          initialAlertId={incidentSourceAlert}
          initialAlertIds={incidentSourceAlertIds}
          suggestedWorkerId={
            incidentSourceAlertIds.join(',') === initialAlertIdsKey ? suggestedWorkerId : undefined
          }
          onSourceConsumed={(createdId) => {
            if (createdId) setCreatedIncidentId(createdId);
            setIncidentSourceAlert('');
            setIncidentSourceAlertIds([]);
            onAlertIdsConsumed?.(createdId);
          }}
        />
      )}
      {selectedSiteId && workspaceTab === 'Alerts' && canAlerts && (
        <WorkflowSplit
          className={
            detailOnly
              ? 'min-w-0'
              : 'workflow-split grid items-start gap-5 lg:grid-cols-[minmax(240px,0.65fr)_minmax(0,1.35fr)] min-w-0'
          }
        >
          {!detailOnly && (
            <section
              aria-label={tr('common.alert_list')}
              className={
                'workflow-list-pane min-w-0 ' + (mobileAlertDetail ? 'hidden lg:flex' : '')
              }
            >
              <div className="flex items-center justify-between gap-3">
                <div>
                  <h2 className="text-lg font-bold text-[#111111]">{tr('common.alert_queue')}</h2>
                  {alerts.data && (
                    <p className="text-xs text-[#6B6B6B]">
                      {alerts.data.total === 0
                        ? tr('common.0_alerts')
                        : tr('common.value_value_of_value', {
                            value1: offset + 1,
                            value2: Math.min(offset + alerts.data.items.length, alerts.data.total),
                            value3: alerts.data.total,
                          })}
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    void alerts.refetch();
                    if (selectedAlertId) void detail.refetch();
                  }}
                  className="text-sm font-semibold text-[#F66B17] hover:text-[#D94E07] cursor-pointer"
                >
                  {tr('common.refresh')}
                </button>
              </div>
              <div className="workflow-list-items space-y-3">
                {alerts.isPending && (
                  <p className="rounded-lg bg-white p-5 text-sm">{tr('common.loading_alerts')}</p>
                )}
                {alerts.error && (
                  <p role="alert" className="rounded-lg bg-[#FDEBEC] p-5 text-sm text-[#9F2F2D]">
                    {errorMessage(alerts.error)}
                  </p>
                )}
                {alerts.data?.items.length === 0 && (
                  <p className="rounded-lg border border-dashed border-[#EAEAEA] bg-white p-8 text-center text-sm text-[#6B6B6B]">
                    {tr('safety_alerts_view.no_alerts_match_the_selected_site_and_filters')}
                  </p>
                )}
                {alerts.data?.items.map((alert) => (
                  <AlertRow
                    key={alert.id}
                    alert={alert}
                    selected={selectedAlertId === alert.id}
                    onSelect={() => {
                      if (alert.id !== selectedAlertId) resetReviewDraft();
                      setRequestedAlertId(alert.id);
                      onRecordSelect?.('alertId', alert.id, selectedSiteId);
                      setAlertDetailTab('review');
                      resetWorkflowDetailScroll(alertDetailScroll.current);
                      setMobileAlertDetail(true);
                    }}
                  />
                ))}
              </div>
              {alerts.data && alerts.data.total > alertPageSize && (
                <div className="flex items-center justify-end gap-2 pt-2">
                  <button
                    type="button"
                    disabled={offset === 0 || alerts.isFetching}
                    onClick={() => {
                      resetReviewDraft();
                      setRequestedAlertId('');
                      setMobileAlertDetail(false);
                      setOffset((value) => Math.max(0, value - alertPageSize));
                    }}
                    className="rounded-md border border-[#EAEAEA] bg-white px-3 py-2 text-xs font-bold text-[#2F3437] hover:bg-[#F7F6F3] disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {tr('common.previous')}
                  </button>
                  <button
                    type="button"
                    disabled={
                      offset + alerts.data.items.length >= alerts.data.total || alerts.isFetching
                    }
                    onClick={() => {
                      resetReviewDraft();
                      setRequestedAlertId('');
                      setMobileAlertDetail(false);
                      setOffset((value) => value + alertPageSize);
                    }}
                    className="rounded-md border border-[#EAEAEA] bg-white px-3 py-2 text-xs font-bold text-[#2F3437] hover:bg-[#F7F6F3] disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {tr('common.next')}
                  </button>
                </div>
              )}
            </section>
          )}

          <aside
            aria-label={tr('common.alert_detail')}
            className={
              'workflow-detail-pane min-w-0 ' +
              (!detailOnly && !mobileAlertDetail ? 'hidden lg:flex' : '')
            }
          >
            <button
              type="button"
              className={`mb-4 min-h-10 rounded-lg border border-[var(--border)] px-3 py-2 text-sm font-semibold ${detailOnly ? 'self-start' : 'lg:hidden'}`}
              onClick={() => (detailOnly ? inbox?.closeDetail() : setMobileAlertDetail(false))}
            >
              {tr('common.back_to_alerts')}
            </button>
            <div className="workflow-detail-navigation">
              <div className="workflow-detail-heading flex items-center justify-between gap-3">
                <h2 className="text-lg font-bold text-[#111111]">{tr('common.alert_detail')}</h2>
                {selectedAlertId && (
                  <button
                    type="button"
                    onClick={() => void detail.refetch()}
                    className="text-xs font-semibold text-[#F66B17] hover:text-[#D94E07] cursor-pointer"
                  >
                    {tr('common.refresh_detail')}
                  </button>
                )}
              </div>
              <WorkflowDetailTabs
                panelId={alertPanelId}
                value={alertDetailTab}
                onChange={(next) => {
                  setAlertDetailTab(next);
                  resetWorkflowDetailScroll(alertDetailScroll.current);
                }}
                options={[
                  { value: 'review', label: tr('safetyUi.review') },
                  { value: 'evidence', label: tr('safetyUi.evidence') },
                  { value: 'history', label: tr('safetyUi.history') },
                ]}
              />
              {hasSelectedAlertSummary && (incidentHref || canCreateIncidentFromAlert) && (
                <div className="flex flex-wrap items-center gap-3 border-t border-[var(--border)] px-3 py-2 sm:px-5">
                  {inbox && canCreateIncidentFromAlert && (
                    <label className="flex items-center gap-2 text-sm">
                      <input
                        type="checkbox"
                        checked={selectedForIncident.includes(selectedAlertId)}
                        disabled={
                          selectedForIncident.length >= MAX_MULTI_ALERT_IDS &&
                          !selectedForIncident.includes(selectedAlertId)
                        }
                        onChange={() => inbox.toggleAlert(selectedAlertId)}
                      />
                      {tSafety('unifiedInbox.pickForIncident')}
                    </label>
                  )}
                  {incidentHref ? (
                    <Link
                      data-tour-anchor="alerts-followup"
                      className="inline-flex min-h-10 items-center rounded-lg bg-[var(--action-primary)] px-4 text-sm font-semibold text-white"
                      to={incidentHref}
                    >
                      {selectedForIncident.length > 0
                        ? tSafety('unifiedInbox.createIncidentFromSelected', {
                            count: selectedForIncident.length,
                          })
                        : tr('safety_alerts_view.create_incident_from_alert')}
                    </Link>
                  ) : (
                    <button
                      type="button"
                      data-tour-anchor="alerts-followup"
                      className="min-h-10 rounded-lg bg-[var(--action-primary)] px-4 py-2 text-sm font-semibold text-white hover:bg-[var(--action-primary-hover)]"
                      onClick={() => {
                        setIncidentReturn(relatedAlertFilter ? 'Overview' : undefined);
                        setIncidentSourceAlertIds([]);
                        setIncidentSourceAlert(selectedAlertId);
                        setWorkspaceTab('Incidents');
                      }}
                    >
                      {tr('safety_alerts_view.create_incident_from_alert')}
                    </button>
                  )}
                </div>
              )}
            </div>
            <div
              className="workflow-detail-content"
              role="tabpanel"
              id={alertPanelId}
              aria-labelledby={alertPanelId + '-' + alertDetailTab}
              ref={alertDetailScroll}
            >
              {!selectedAlertId && (
                <p className="mt-4 text-sm text-[#6B6B6B]">
                  {tr('safety_alerts_view.select_an_alert_to_inspect_its_sources')}
                </p>
              )}
              {detail.isPending && selectedAlertId && (
                <p className="mt-4 text-sm text-[#6B6B6B]">{tr('common.loading_alert_detail')}</p>
              )}
              {detail.error && (
                <p role="alert" className="mt-4 rounded-md bg-[#FDEBEC] p-3 text-sm text-[#9F2F2D]">
                  {errorMessage(detail.error)}
                </p>
              )}
              {detail.data && !detailAccessDenied && (
                <div className="mt-4 space-y-5 min-w-0">
                  <div
                    hidden={alertDetailTab === 'history'}
                    data-tour-anchor="alerts-case-summary"
                    className="space-y-5 min-w-0"
                  >
                    <div>
                      <h3 className="text-sm font-bold text-[#2F3437]">
                        {tr('common.evidence_amp_sources')}
                      </h3>
                      <div className="mt-2 space-y-2">
                        {visibleDetections.map((detection) => (
                          <div
                            key={`${detail.data.id}:${detection.eventId}`}
                            className="rounded-md bg-[#F7F6F3] p-3 text-xs min-w-0"
                          >
                            <div className="flex justify-between gap-3">
                              <span className="font-mono font-semibold text-[#2F3437]">
                                {detection.cameraExternalId}
                              </span>
                              <span className="font-bold text-[#346538]">
                                {formatLabel(detection.processingStatus)}
                              </span>
                            </div>
                            <p className="mt-1 text-[#6B6B6B]">
                              {formatDate(detection.capturedAt)}
                            </p>
                            <SafetyAlertEvidencePanel
                              client={client}
                              apiUrl={apiUrl}
                              sessionScope={sessionScope}
                              token={token}
                              siteId={selectedSiteId}
                              alertId={detail.data.id}
                              detection={detection}
                              canReviewIdentity={canReviewSafety}
                              autoPreview={detection === previewDetection}
                            />
                          </div>
                        ))}
                        {detections.length === 0 && (
                          <p className="rounded-md bg-[#F7F6F3] p-3 text-sm text-[#6B6B6B]">
                            {tr('safety_alerts_view.no_source_observation_is_linked_to_this_alert')}
                          </p>
                        )}
                      </div>
                    </div>
                    <dl
                      hidden={alertDetailTab !== 'review'}
                      className="grid grid-cols-1 sm:grid-cols-2 gap-3 sm:gap-4 text-sm min-w-0"
                    >
                      <div>
                        <dt className="text-[#6B6B6B]">{tr('common.candidate_identity')}</dt>
                        <dd className="mt-1 font-semibold text-[#2F3437] break-words line-clamp-2">
                          {detail.data.candidateWorkerId
                            ? tr('safetyUi.identityReference')
                            : tr('common.unknown')}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[#6B6B6B]">{tr('common.detections')}</dt>
                        <dd className="mt-1 font-semibold text-[#2F3437]">
                          {detail.data.detectionsTotal}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[#6B6B6B]">{tr('common.status')}</dt>
                        <dd className="mt-1 font-semibold text-[#2F3437] break-words line-clamp-2">
                          <StatusBadge value={detail.data.status} />
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[#6B6B6B]">{tr('common.first_seen')}</dt>
                        <dd className="mt-1 font-semibold text-[#2F3437] break-words line-clamp-2">
                          {formatDate(detail.data.firstDetectedAt)}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[#6B6B6B]">{tr('common.last_seen')}</dt>
                        <dd className="mt-1 font-semibold text-[#2F3437] break-words line-clamp-2">
                          {formatDate(detail.data.lastDetectedAt)}
                        </dd>
                      </div>
                    </dl>
                    <AlertWorkContext
                      client={client}
                      apiUrl={apiUrl}
                      scope={sessionScope}
                      token={token}
                      siteId={selectedSiteId}
                      user={session.user}
                      alertId={detail.data.id}
                      revision={detail.data.revision}
                    />
                  </div>
                  <section hidden={alertDetailTab !== 'history'} className="min-w-0">
                    <h3 className="text-sm font-bold text-[#2F3437]">
                      {tr('common.review_history_value', { value1: detail.data.reviewsTotal })}
                    </h3>
                    <div className="mt-2 space-y-2">
                      {detail.data.reviews.map((item) => (
                        <article
                          key={item.id}
                          className="rounded-md border border-[#EAEAEA] p-3 text-xs min-w-0"
                        >
                          <div className="flex flex-wrap justify-between gap-2">
                            <span className="font-bold text-[#2F3437] break-words">
                              {formatLabel(item.fromStatus)} → {formatLabel(item.toStatus)}
                            </span>
                            <time className="text-[#6B6B6B]">{formatDate(item.createdAt)}</time>
                          </div>
                          <p className="mt-2 whitespace-pre-wrap break-words text-[#2F3437]">
                            {item.reason}
                          </p>
                        </article>
                      ))}
                      {detail.data.reviews.length === 0 && (
                        <p className="rounded-md bg-[#F7F6F3] p-3 text-sm text-[#6B6B6B]">
                          {tr('safety_alerts_view.no_review_decision_has_been_recorded')}
                        </p>
                      )}
                    </div>
                  </section>
                </div>
              )}
            </div>
            {detail.data && !detailAccessDenied && alertDetailTab === 'review' && (
              <footer className="workflow-detail-footer workflow-alert-footer">
                <div className="w-full space-y-2">
                  {canReviewSafety && detail.data.status === 'PENDING_REVIEW' && (
                    <SafetyAlertReviewForm
                      key={detail.data.id}
                      reason={reviewReason}
                      onReasonChange={(value) => {
                        setReviewReason(value);
                        if (reviewError) review.reset();
                      }}
                      pending={
                        detail.isFetching ||
                        (review.isPending && review.variables?.record === reviewRecord)
                      }
                      error={reviewError}
                      onSubmit={submitReview}
                    />
                  )}
                  {inbox && reviewError instanceof ApiError && reviewError.status === 409 && (
                    <p role="status" className="text-sm">
                      {tSafety('unifiedInbox.reviewConflict')}
                    </p>
                  )}
                </div>
              </footer>
            )}
          </aside>
        </WorkflowSplit>
      )}
    </div>
  );
}
