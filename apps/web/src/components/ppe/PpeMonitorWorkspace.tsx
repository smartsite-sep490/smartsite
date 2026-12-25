import { PpeBoxGuide } from './PpeBoxGuide';
import { SmartNativeSelect } from '../ui/SmartNativeSelect';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { ApiError } from '@smartsite/api-client';
import type { CameraResponse } from '@smartsite/contracts/management';
import { MonitorWorkspaceTour } from './MonitorWorkspaceTour';
import { useTranslation } from 'react-i18next';
import type { LoginResponse } from '@smartsite/api-client';
import type { SmartSiteManagementClient } from '@smartsite/api-client';
import { useAuth, useManagementClient } from '../../features/auth/auth-session';
import { FourSourceWall, type ScopedWallSnapshot } from './FourSourceWall';
import { FocusedCameraMedia } from './FocusedCameraMedia';
import { MonitorEvidenceDrawer } from './MonitorEvidenceDrawer';
import { useMonitorPages } from './useMonitorPages';
import { useMonitorReadabilityTranslate } from './monitor-readability';
import { registerFeatureCatalog } from '../../i18n/feature-catalog-registry';
import { SAFETY_NAMESPACE } from '../../i18n/runtime';
import { buildCameraSelectionSearch } from '../cameras/camera-navigation';
import {
  clearMonitorCameraHandoff,
  readMonitorCameraHandoff,
  recordMonitorCameraHandoff,
} from '../cameras/monitor-camera-handoff';
import { hasMonitorRoleAccess, useMonitorSessionIdentity } from '../cameras/monitor-session-scope';

registerFeatureCatalog({
  en: {
    'monitor.title': 'PPE monitoring',
    'monitor.site': 'Site',
    'monitor.camera': 'Camera',
    'monitor.choose': 'Select',
    'monitor.loading': 'Loading…',
    'monitor.error': 'Metadata unavailable. Retry.',
    'monitor.retry': 'Retry',
    'monitor.more': 'Load more',
    'monitor.emptySite': 'No sites available.',
    'monitor.linkedSiteUnavailable': 'The linked site is unavailable.',
    'monitor.linkedCameraUnavailable': 'The linked camera is unavailable.',
    'monitor.emptyCamera': 'No active camera in the loaded pages.',
    'monitor.partial': 'More cameras may be on later pages.',
    'monitor.grid': 'Camera grid',
    'monitor.focus': 'Focus',
    'monitor.fullscreen': 'Fullscreen',
    'monitor.fullscreenError': 'Fullscreen is unavailable in this browser.',
    'monitor.paused': 'AI processing is paused. Camera previews are disabled.',
    'monitor.evidence': 'Open safety records',
    'monitor.denied':
      'Camera monitoring requires an active Site Manager or Safety Officer assigned to a site.',
    'monitor.loaded': '{loaded} loaded / {total} reported',
    'monitor.hint':
      'Choose a Site, then select or enlarge a camera. Saved findings are reviewed in safety records.',
  },
  vi: {
    'monitor.title': 'Giám sát bảo hộ',
    'monitor.site': 'Công trường',
    'monitor.camera': 'Camera',
    'monitor.choose': 'Chọn',
    'monitor.loading': 'Đang tải…',
    'monitor.error': 'Không tải được cấu hình. Hãy thử lại.',
    'monitor.retry': 'Thử lại',
    'monitor.more': 'Tải thêm',
    'monitor.emptySite': 'Không có công trường khả dụng.',
    'monitor.linkedSiteUnavailable': 'Công trường trong liên kết không khả dụng.',
    'monitor.linkedCameraUnavailable': 'Camera trong liên kết không khả dụng.',
    'monitor.emptyCamera': 'Chưa có camera hoạt động trong các trang đã tải.',
    'monitor.partial': 'Các trang sau có thể còn camera.',
    'monitor.grid': 'Lưới camera',
    'monitor.focus': 'Tiêu điểm',
    'monitor.fullscreen': 'Toàn màn hình',
    'monitor.fullscreenError': 'Trình duyệt chưa cho phép toàn màn hình.',
    'monitor.paused': 'Đang tạm dừng xử lý AI. Xem trước camera đã tắt.',
    'monitor.evidence': 'Mở hồ sơ an toàn',
    'monitor.denied':
      'Màn giám sát camera dành cho Quản lý công trường hoặc Cán bộ an toàn đang hoạt động và được phân công tại công trường.',
    'monitor.loaded': 'Đã tải {loaded} / tổng báo về {total}',
    'monitor.hint':
      'Chọn công trường rồi chọn hoặc phóng to camera. Xem các phát hiện đã lưu tại hồ sơ an toàn.',
  },
});

type Session = Pick<LoginResponse, 'accessToken' | 'user'>;
type LayoutPreference = 'auto' | 'focus' | 'grid';

interface Props {
  apiUrl: string;
  session: Session;
  aiPaused?: boolean;
  /**
   * Pending P8 dependency: `/incidents?tab=ppe-frames` (`FramePpeInbox`) is not yet integrated
   * on `Main`. Keep disabled (`false`) by default so Main never exposes a broken navigation target;
   * enable once P8 Frame Inbox is composed onto `/incidents`.
   */
  enableFrameInboxLink?: boolean;
}

/**
 * A credential, scope, or client change remounts the display before old pixels can render,
 * while a proven same-session managed WebSession token refresh keeps the workspace mounted
 * and reauthenticates active preview streams with the fresh token.
 */
export function PpeMonitorWorkspace({
  apiUrl,
  session,
  aiPaused = import.meta.env.VITE_AI_WORK_PAUSED === 'true',
  enableFrameInboxLink = false,
}: Props) {
  const { t } = useTranslation(SAFETY_NAMESPACE);
  const { search } = useLocation();
  const params = new URLSearchParams(search);
  const linkedSiteId = params.get('siteId') ?? '';
  const linkedCameraId = linkedSiteId ? (params.get('cameraId') ?? '') : '';
  const client = useManagementClient(apiUrl);
  const { scope, resetting, effectiveSession, managerExpired } = useMonitorSessionIdentity({
    apiUrl,
    client,
    session,
  });
  if (resetting) {
    return null;
  }
  const canRead =
    !managerExpired &&
    Boolean(effectiveSession?.accessToken.trim()) &&
    hasMonitorRoleAccess(effectiveSession?.user);
  if (!canRead || !effectiveSession) {
    return (
      <p
        role="alert"
        className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm font-medium text-amber-950"
      >
        {t('monitor.denied')}
      </p>
    );
  }
  return (
    <MonitorScope
      key={scope}
      apiUrl={apiUrl}
      session={effectiveSession}
      client={client}
      aiPaused={aiPaused}
      enableFrameInboxLink={enableFrameInboxLink}
      scope={scope}
      linkedSiteId={linkedSiteId}
      linkedCameraId={linkedCameraId}
    />
  );
}

function MonitorScope({
  apiUrl,
  session,
  client,
  aiPaused,
  enableFrameInboxLink,
  scope,
  linkedSiteId,
  linkedCameraId,
}: Props & {
  client: SmartSiteManagementClient;
  scope: string;
  linkedSiteId: string;
  linkedCameraId: string;
}) {
  const { t } = useTranslation(SAFETY_NAMESPACE);
  const trMonitor = useMonitorReadabilityTranslate();
  const queryClient = useQueryClient();
  const { manager, epoch } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const [chosenSite, setSite] = useState(linkedSiteId);
  const [prevLinkedSiteId, setPrevLinkedSiteId] = useState(linkedSiteId);
  if (prevLinkedSiteId !== linkedSiteId) {
    setPrevLinkedSiteId(linkedSiteId);
    setSite(linkedSiteId);
  }
  const syncMonitorSelection = useCallback(
    (nextSiteId: string, nextCameraId?: string) => {
      const nextParams = buildCameraSelectionSearch(searchParams.toString(), {
        siteId: nextSiteId,
        cameraId: nextCameraId || undefined,
      });
      if (nextParams.toString() !== searchParams.toString()) {
        setSearchParams(nextParams, { replace: true });
      }
    },
    [searchParams, setSearchParams],
  );
  const selectSite = useCallback(
    (nextSiteId: string) => {
      setSite(nextSiteId);
      syncMonitorSelection(nextSiteId);
    },
    [syncMonitorSelection],
  );
  const sites = useMonitorPages(scope, 'sites', true, (offset, signal) =>
    client.listSites(session.accessToken, { offset, limit: 20 }, { signal }),
  );
  const allowed = useMemo(
    () =>
      new Set(
        session.user.roleAssignments
          .filter((r) => (r.role === 'SAFETY_OFFICER' || r.role === 'SITE_MANAGER') && !!r.siteId)
          .map((r) => r.siteId),
      ),
    [session.user.roleAssignments],
  );
  const visibleSites = sites.rows.filter((site) => allowed.has(site.id));
  const site =
    visibleSites.find((row) => row.id === chosenSite) ??
    (linkedSiteId && chosenSite === linkedSiteId ? undefined : visibleSites[0]);
  // Overlap metadata only. CameraScope still requires a site returned by the API.
  const earlySite =
    sites.isPending && linkedCameraId && chosenSite === linkedSiteId && allowed.has(linkedSiteId)
      ? linkedSiteId
      : '';
  const cameras = useCameraCatalog(scope, client, session, site?.id ?? earlySite);
  const handoffSiteId =
    linkedCameraId &&
    chosenSite === linkedSiteId &&
    allowed.has(linkedSiteId) &&
    !sites.isError &&
    (sites.isPending || Boolean(site))
      ? linkedSiteId
      : '';
  const handoffCamera =
    handoffSiteId && cameras.isPending && !cameras.isError
      ? readMonitorCameraHandoff({
          queryClient,
          apiUrl,
          manager,
          epoch,
          accessToken: session.accessToken,
          user: session.user,
          siteId: handoffSiteId,
          cameraId: linkedCameraId,
        })
      : undefined;
  // listPreviewCameras already enforces UserAuthGuard, active site-role access,
  // site existence, and post-read revocation on the backend. Once it returns the
  // exact active linked camera (or a fresh same-session handoff exists while
  // validation requests are in flight), open Focus media without waiting for GET /sites.
  const hasVerifiedEarlyCamera = Boolean(
    earlySite &&
    !cameras.isPending &&
    !cameras.isError &&
    cameras.rows.some(
      (row) => row.siteId === earlySite && row.id === linkedCameraId && row.status === 'ACTIVE',
    ),
  );
  const activeSite =
    site ??
    (hasVerifiedEarlyCamera || handoffCamera
      ? { id: earlySite || handoffSiteId, code: '', name: '' }
      : undefined);
  const recordSiteId = site?.id ?? earlySite;
  useEffect(() => {
    const siteErrStatus = sites.error instanceof ApiError ? sites.error.status : undefined;
    const camErrStatus = cameras.error instanceof ApiError ? cameras.error.status : undefined;
    if (
      siteErrStatus === 401 ||
      siteErrStatus === 403 ||
      camErrStatus === 401 ||
      camErrStatus === 403
    ) {
      clearMonitorCameraHandoff(queryClient);
      return;
    }
    if (recordSiteId && !cameras.isPending && !cameras.isError && cameras.dataUpdatedAt > 0) {
      const verifiedCameras = cameras.rows.filter((row) => row.siteId === recordSiteId);
      if (verifiedCameras.length > 0) {
        recordMonitorCameraHandoff({
          queryClient,
          apiUrl,
          manager,
          epoch,
          accessToken: session.accessToken,
          user: session.user,
          siteId: recordSiteId,
          cameras: verifiedCameras,
          updatedAt: cameras.dataUpdatedAt,
        });
      }
    }
  }, [
    queryClient,
    apiUrl,
    manager,
    epoch,
    session.accessToken,
    session.user,
    recordSiteId,
    sites.error,
    cameras.isPending,
    cameras.isError,
    cameras.error,
    cameras.rows,
    cameras.dataUpdatedAt,
  ]);
  const canViewSafetyRecords = Boolean(
    site &&
    session.user.roleAssignments.some((r) => r.role === 'SAFETY_OFFICER' && r.siteId === site.id),
  );
  useEffect(() => {
    if (
      (!visibleSites.length || (allowed.has(chosenSite) && !site)) &&
      sites.hasNextPage &&
      !sites.isFetching &&
      !sites.error
    )
      void sites.fetchNextPage({ cancelRefetch: false });
  }, [visibleSites.length, allowed, chosenSite, site, sites]);
  const siteSelector = (
    <label className="flex w-full sm:w-auto sm:flex-[1_1_10rem] sm:min-w-[9.75rem] lg:max-w-[11.75rem] items-center gap-1.5 min-w-0 text-xs font-semibold text-slate-600">
      <span className="shrink-0">{t('monitor.site')}</span>
      <SmartNativeSelect
        name="monitorSite"
        data-tour-anchor="monitor-site-scope"
        className="block h-9 flex-1 min-w-0 max-w-full truncate rounded-lg border border-slate-200/90 bg-white px-2 py-1 text-xs font-medium text-slate-900 shadow-2xs hover:border-slate-300 focus-visible:border-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 disabled:bg-slate-50 disabled:text-slate-500"
        value={site?.id ?? ''}
        onChange={(e) => selectSite(e.target.value)}
        disabled={sites.isPending || !visibleSites.length}
      >
        {!site && <option value="">{t('monitor.choose')}</option>}
        {visibleSites.map((row) => (
          <option key={row.id} value={row.id}>
            {row.code ? `${row.code} · ${row.name}` : row.name}
          </option>
        ))}
      </SmartNativeSelect>
    </label>
  );

  const siteAuthDenied =
    sites.isError &&
    sites.error instanceof ApiError &&
    [401, 403].includes(sites.error.status ?? 0);
  const earlyCameraAuthDenied =
    !site &&
    !siteAuthDenied &&
    Boolean(earlySite) &&
    cameras.isError &&
    cameras.error instanceof ApiError &&
    [401, 403].includes(cameras.error.status ?? 0);

  const siteNotices = (
    <>
      {sites.isPending ? (
        <p role="status" className="w-full text-sm text-slate-600">
          {t('monitor.loading')}
        </p>
      ) : siteAuthDenied ? (
        <div
          role="alert"
          data-testid="monitor-site-auth-error"
          className="w-full rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2 text-sm font-medium text-amber-950"
        >
          {t('monitor.denied')}
        </div>
      ) : sites.isError && !sites.isFetchNextPageError ? (
        <div
          role="alert"
          className="flex w-full flex-wrap items-center justify-between gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2 text-sm text-rose-900"
        >
          <span>{trMonitor('monitor.siteErrorDetail')}</span>
          <button
            type="button"
            className="inline-flex min-h-8 items-center rounded-lg border border-rose-300 bg-white px-3 py-1.5 text-xs font-semibold text-rose-900 hover:bg-rose-100 cursor-pointer"
            onClick={() => void sites.refetch()}
          >
            {t('monitor.error')}
          </button>
        </div>
      ) : linkedSiteId && !site && !sites.hasNextPage ? (
        <div className="flex w-full flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2 text-sm text-amber-950">
          <p role="status">{t('monitor.linkedSiteUnavailable')}</p>
          {visibleSites.length > 0 && (
            <button
              type="button"
              className="inline-flex min-h-8 items-center rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-xs font-semibold text-amber-950 hover:bg-amber-100 cursor-pointer"
              onClick={() => selectSite(visibleSites[0]!.id)}
            >
              {t('monitor.choose')}
            </button>
          )}
        </div>
      ) : !visibleSites.length && !sites.hasNextPage ? (
        <p
          role="status"
          className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-sm text-slate-700"
        >
          {t('monitor.emptySite')}
        </p>
      ) : null}
      {!siteAuthDenied && sites.hasNextPage && (
        <button
          type="button"
          className="inline-flex min-h-9 items-center rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
          disabled={sites.isFetchingNextPage}
          onClick={() => void sites.fetchNextPage()}
        >
          {t(sites.isFetchNextPageError ? 'monitor.retry' : 'monitor.more')}
        </button>
      )}
    </>
  );

  const safetyRecordLinks =
    site && canViewSafetyRecords ? (
      <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5">
        {enableFrameInboxLink && (
          <Link
            data-testid="monitor-frame-inbox-link"
            className="inline-flex min-h-9 sm:min-h-8 max-w-full items-center rounded-lg border border-slate-200/90 bg-white px-2.5 py-1 text-xs font-semibold text-slate-700 sm:whitespace-nowrap hover:border-slate-300 hover:bg-slate-50 hover:text-slate-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900"
            to={`/incidents?tab=ppe-frames&siteId=${encodeURIComponent(site.id)}`}
          >
            {trMonitor('monitor.frameInbox')}
          </Link>
        )}
        <Link
          className="inline-flex min-h-9 sm:min-h-8 max-w-full items-center rounded-lg bg-[#0F172A] px-3 py-1 text-xs font-semibold text-white sm:whitespace-nowrap hover:bg-slate-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900"
          data-tour-anchor="monitor-safety-records"
          to={`/incidents?tab=episodes&siteId=${encodeURIComponent(site.id)}`}
        >
          {t('monitor.evidence')}
        </Link>
      </div>
    ) : null;

  return (
    <section className="space-y-2.5 min-w-0">
      <header className="sr-only">
        <h1>{t('monitor.title')}</h1>
        <p>{t('monitor.hint')}</p>
      </header>
      {aiPaused && !site && (
        <p
          role="status"
          className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-sm text-amber-950"
        >
          {t('monitor.paused')}
        </p>
      )}
      {activeSite ? (
        <CameraScope
          cameras={cameras}
          handoffCamera={handoffCamera}
          {...{ apiUrl, client, session, aiPaused, enableFrameInboxLink, scope }}
          site={activeSite}
          siteSelector={siteSelector}
          siteNotices={siteNotices}
          safetyRecordLinks={safetyRecordLinks}
          canManageCameras={Boolean(
            site &&
            session.user.roleAssignments.some(
              (r) => r.role === 'SITE_MANAGER' && r.siteId === site.id,
            ),
          )}
          isSiteMetadataError={sites.isError}
          canViewSafetyRecords={canViewSafetyRecords}
          linkedCameraId={activeSite.id === linkedSiteId ? linkedCameraId : ''}
          onSyncCameraUrl={syncMonitorSelection}
        />
      ) : (
        <div className="flex min-w-0 flex-wrap items-center gap-2.5 rounded-xl border border-slate-200/90 bg-white px-3 py-2 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
          {siteSelector}
          {earlyCameraAuthDenied ? (
            <div
              role="alert"
              data-testid="monitor-camera-auth-error"
              className="w-full rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-sm font-medium text-amber-950"
            >
              {t('monitor.denied')}
            </div>
          ) : (
            siteNotices
          )}
        </div>
      )}
    </section>
  );
}

function useCameraCatalog(
  scope: string,
  client: SmartSiteManagementClient,
  session: Session,
  siteId: string,
) {
  return useMonitorPages(scope, `cameras:${siteId}`, Boolean(siteId), (offset, signal) =>
    client.listPreviewCameras(session.accessToken, siteId, { offset, limit: 20 }, { signal }),
  );
}
function CameraScope({
  cameras,
  handoffCamera,
  apiUrl,
  client,
  session,
  aiPaused,
  enableFrameInboxLink = false,
  scope,
  site,
  siteSelector,
  siteNotices,
  safetyRecordLinks,
  canManageCameras,
  isSiteMetadataError,
  canViewSafetyRecords,
  linkedCameraId,
  onSyncCameraUrl,
}: Props & {
  client: SmartSiteManagementClient;
  scope: string;
  cameras: ReturnType<typeof useCameraCatalog>;
  handoffCamera?: CameraResponse;
  site: { id: string; name: string; code: string };
  siteSelector: ReactNode;
  siteNotices: ReactNode;
  safetyRecordLinks?: ReactNode;
  canManageCameras: boolean;
  isSiteMetadataError: boolean;
  canViewSafetyRecords: boolean;
  linkedCameraId: string;
  onSyncCameraUrl: (nextSiteId: string, nextCameraId?: string) => void;
}) {
  const { t } = useTranslation(SAFETY_NAMESPACE);
  const trMonitor = useMonitorReadabilityTranslate();
  const siteScopeKey = `${scope}:${site.id}`;
  // A direct camera link must not mount or poll other tiles. In-grid selections keep their layout.
  const initialLayout: LayoutPreference = linkedCameraId ? 'focus' : 'auto';
  const [scopeState, setScopeState] = useState(() => ({
    siteScopeKey,
    chosen: linkedCameraId,
    layoutPreference: initialLayout as LayoutPreference,
    fullscreenError: false,
    evidenceCameraId: null as string | null,
    focusRawMode: false,
    snapshotsByCamera: {} as Record<string, ScopedWallSnapshot>,
  }));
  if (scopeState.siteScopeKey !== siteScopeKey) {
    setScopeState({
      siteScopeKey,
      chosen: linkedCameraId,
      layoutPreference: initialLayout,
      fullscreenError: false,
      evidenceCameraId: null,
      focusRawMode: false,
      snapshotsByCamera: {},
    });
  }
  const activeScopeState =
    scopeState.siteScopeKey === siteScopeKey
      ? scopeState
      : {
          siteScopeKey,
          chosen: linkedCameraId,
          layoutPreference: initialLayout as LayoutPreference,
          fullscreenError: false,
          evidenceCameraId: null,
          focusRawMode: false,
          snapshotsByCamera: {} as Record<string, ScopedWallSnapshot>,
        };
  const chosen = activeScopeState.chosen;
  const layoutPreference = activeScopeState.layoutPreference;
  const fullscreenError = activeScopeState.fullscreenError;
  const evidenceCameraId = activeScopeState.evidenceCameraId;
  const focusRawMode = activeScopeState.focusRawMode;
  const snapshotsByCamera = activeScopeState.snapshotsByCamera;

  const updateScopeState = useCallback(
    (updater: (prev: typeof activeScopeState) => typeof activeScopeState) => {
      setScopeState((prev) =>
        updater(
          prev.siteScopeKey === siteScopeKey
            ? prev
            : {
                siteScopeKey,
                chosen: linkedCameraId,
                layoutPreference: initialLayout,
                fullscreenError: false,
                evidenceCameraId: null,
                focusRawMode: false,
                snapshotsByCamera: {},
              },
        ),
      );
    },
    [siteScopeKey, linkedCameraId, initialLayout],
  );

  const setCamera = useCallback(
    (nextCameraId: string) =>
      updateScopeState((prev) => ({ ...prev, chosen: nextCameraId, focusRawMode: false })),
    [updateScopeState],
  );
  const [prevLinkedCameraId, setPrevLinkedCameraId] = useState(linkedCameraId);
  if (prevLinkedCameraId !== linkedCameraId) {
    setPrevLinkedCameraId(linkedCameraId);
    if (scopeState.siteScopeKey === siteScopeKey && linkedCameraId !== activeScopeState.chosen) {
      setScopeState((prev) => ({
        ...prev,
        chosen: linkedCameraId,
        layoutPreference: initialLayout,
        focusRawMode: false,
      }));
    }
  }
  const selectCamera = useCallback(
    (nextCameraId: string) => {
      setCamera(nextCameraId);
      onSyncCameraUrl(site.id, nextCameraId);
    },
    [onSyncCameraUrl, setCamera, site.id],
  );
  const setLayoutMode = useCallback(
    (nextMode: 'focus' | 'grid') =>
      updateScopeState((prev) => ({
        ...prev,
        layoutPreference: nextMode,
        focusRawMode: nextMode === 'focus' ? prev.focusRawMode : false,
      })),
    [updateScopeState],
  );
  const setFullscreenError = useCallback(
    (nextError: boolean) => updateScopeState((prev) => ({ ...prev, fullscreenError: nextError })),
    [updateScopeState],
  );
  const setEvidenceCameraId = useCallback(
    (nextCameraId: string | null) =>
      updateScopeState((prev) => ({ ...prev, evidenceCameraId: nextCameraId })),
    [updateScopeState],
  );
  const handleTilePreviewUpdate = useCallback(
    (snapshot: ScopedWallSnapshot) => {
      if (snapshot.scope.sessionScope !== scope || snapshot.scope.siteId !== site.id) return;
      const isRestricted =
        snapshot.errorStatus === 401 ||
        snapshot.errorStatus === 403 ||
        snapshot.errorStatus === 404;
      updateScopeState((prev) => ({
        ...prev,
        snapshotsByCamera: {
          ...prev.snapshotsByCamera,
          [snapshot.scope.cameraId]: isRestricted ? { ...snapshot, preview: null } : snapshot,
        },
      }));
    },
    [scope, site.id, updateScopeState],
  );
  const handleTileUnmount = useCallback(
    (cameraId: string) => {
      updateScopeState((prev) => {
        if (!(cameraId in prev.snapshotsByCamera)) return prev;
        const nextSnapshots = { ...prev.snapshotsByCamera };
        delete nextSnapshots[cameraId];
        return { ...prev, snapshotsByCamera: nextSnapshots };
      });
    },
    [updateScopeState],
  );
  const handleFocusSnapshotUpdate = useCallback(
    (snapshot: ScopedWallSnapshot, isRawMode: boolean) => {
      if (snapshot.scope.sessionScope !== scope || snapshot.scope.siteId !== site.id) return;
      const isRestricted =
        snapshot.errorStatus === 401 ||
        snapshot.errorStatus === 403 ||
        snapshot.errorStatus === 404;
      updateScopeState((prev) => ({
        ...prev,
        focusRawMode: isRawMode,
        snapshotsByCamera: {
          ...prev.snapshotsByCamera,
          [snapshot.scope.cameraId]: isRestricted ? { ...snapshot, preview: null } : snapshot,
        },
      }));
    },
    [scope, site.id, updateScopeState],
  );
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showSupplementalObjects, setShowSupplementalObjects] = useState(false);
  const toggleSupplementalObjects = useCallback(
    () => setShowSupplementalObjects((prev) => !prev),
    [],
  );
  const container = useRef<HTMLDivElement>(null);
  const fullscreenBtnRef = useRef<HTMLButtonElement>(null);
  const fullscreenExitBtnRef = useRef<HTMLButtonElement>(null);
  const wasFullscreenRef = useRef(false);
  const pendingFocusTargetRef = useRef<
    { kind: 'focus-exit' } | { kind: 'grid-enlarge'; cameraId: string } | null
  >(null);

  const siteCameras = cameras.rows.filter((row) => row.siteId === site.id);
  const active = siteCameras.filter((row) => row.status === 'ACTIVE');
  const inactiveCount = siteCameras.filter((row) => row.status !== 'ACTIVE').length;
  const verifiedLinkedCamera =
    linkedCameraId && chosen === linkedCameraId
      ? siteCameras.find((row) => row.id === linkedCameraId)
      : undefined;
  const cameraAuthDenied =
    cameras.isError &&
    cameras.error instanceof ApiError &&
    [401, 403].includes(cameras.error.status ?? 0);
  const canOfferSetupRecovery = canManageCameras && !isSiteMetadataError;
  const linkedCameraSetupHref = verifiedLinkedCamera
    ? `/camera-setup?siteId=${encodeURIComponent(site.id)}&cameraId=${encodeURIComponent(verifiedLinkedCamera.id)}`
    : `/camera-setup?siteId=${encodeURIComponent(site.id)}`;
  const verifiedHandoffSelected =
    cameras.isPending &&
    !cameras.isError &&
    handoffCamera &&
    chosen === handoffCamera.id &&
    handoffCamera.siteId === site.id &&
    handoffCamera.status === 'ACTIVE' &&
    handoffCamera.type !== 'GATE'
      ? handoffCamera
      : undefined;
  const selected =
    active.find((row) => row.id === chosen) ??
    verifiedHandoffSelected ??
    (linkedCameraId && chosen === linkedCameraId ? undefined : active[0]);
  const evidenceCamera =
    canViewSafetyRecords && evidenceCameraId
      ? active.find((row) => row.id === evidenceCameraId)
      : undefined;

  // With 1 available camera, open large single-camera Focus stage by default unless operator explicitly chose Grid.
  const focus =
    layoutPreference === 'focus' ? true : layoutPreference === 'grid' ? false : active.length === 1;

  useEffect(() => {
    const handleFullscreenChange = () => {
      const nextIsFullscreen = Boolean(
        document.fullscreenElement && document.fullscreenElement === container.current,
      );
      setIsFullscreen(nextIsFullscreen);
      if (nextIsFullscreen && !wasFullscreenRef.current) {
        wasFullscreenRef.current = true;
        queueMicrotask(() => {
          fullscreenExitBtnRef.current?.focus();
        });
      } else if (!nextIsFullscreen && wasFullscreenRef.current) {
        wasFullscreenRef.current = false;
        queueMicrotask(() => {
          fullscreenBtnRef.current?.focus();
        });
      }
    };
    document.addEventListener('fullscreenchange', handleFullscreenChange);
    return () => document.removeEventListener('fullscreenchange', handleFullscreenChange);
  }, []);

  useEffect(() => {
    const pending = pendingFocusTargetRef.current;
    if (!pending) return;
    pendingFocusTargetRef.current = null;
    queueMicrotask(() => {
      if (pending.kind === 'focus-exit') {
        const target =
          container.current?.querySelector<HTMLElement>('[data-testid="focused-exit-to-grid"]') ??
          document.querySelector<HTMLElement>('[data-testid="monitor-focus-btn"]');
        target?.focus();
      } else {
        const target =
          container.current?.querySelector<HTMLElement>(
            `[data-testid="enlarge-camera-btn-${pending.cameraId}"]`,
          ) ?? document.querySelector<HTMLElement>('[data-testid="monitor-grid-btn"]');
        target?.focus();
      }
    });
  }, [focus, chosen]);

  useEffect(() => {
    if (!focus || isFullscreen || evidenceCameraId || !selected) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (
        document.querySelector(
          '[data-testid="safety-task-tour"], [role="dialog"], [aria-modal="true"]',
        )
      ) {
        return;
      }
      event.preventDefault();
      pendingFocusTargetRef.current = { kind: 'grid-enlarge', cameraId: selected.id };
      setLayoutMode('grid');
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [focus, isFullscreen, evidenceCameraId, selected, setLayoutMode]);

  const wall = selected
    ? [selected, ...active.filter((row) => row.id !== selected.id)].slice(0, 4)
    : [];
  const gridButtonLabel =
    wall.length > 0
      ? trMonitor('monitor.layout.gridCount', { count: wall.length })
      : trMonitor('monitor.layout.grid4');

  const common = {
    apiUrl,
    client,
    token: session.accessToken,
    sessionScope: scope,
    credentialId: 1,
    siteId: site.id,
    siteCode: site.code,
    siteName: site.name,
    enabled: !aiPaused,
    isAiWorkPaused: aiPaused,
    showModelObjects: showSupplementalObjects,
  };

  const hasCameraLoadAlert = Boolean(
    cameraAuthDenied || (cameras.isError && !cameras.isFetchNextPageError),
  );

  return (
    <div className="space-y-2.5">
      <div
        data-testid="ppe-monitor-command-bar"
        className="flex min-w-0 flex-wrap items-center gap-1.5 rounded-xl border border-slate-200/90 bg-white px-2.5 py-2 sm:px-3 shadow-[0_1px_2px_rgba(15,23,42,0.03)]"
      >
        {siteSelector}
        <label className="flex w-full sm:w-auto sm:flex-[1_1_10.5rem] sm:min-w-[10.25rem] lg:max-w-[12.25rem] items-center gap-1.5 min-w-0 text-xs font-semibold text-slate-600">
          <span className="shrink-0">{t('monitor.camera')}</span>
          <SmartNativeSelect
            name="monitorCamera"
            data-tour-anchor="monitor-camera-select"
            className="block h-9 flex-1 min-w-0 max-w-full truncate rounded-lg border border-slate-200/90 bg-white px-2 py-1 text-xs font-medium text-slate-900 shadow-2xs hover:border-slate-300 focus-visible:border-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 disabled:bg-slate-50 disabled:text-slate-500"
            value={selected?.id ?? ''}
            onChange={(e) => selectCamera(e.target.value)}
            disabled={!active.length}
          >
            {!selected && <option value="">{t('monitor.choose')}</option>}
            {active.map((row) => (
              <option key={row.id} value={row.id}>
                {row.code ? `${row.code} · ${row.name}` : row.name}
              </option>
            ))}
          </SmartNativeSelect>
        </label>
        {selected && (
          <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5">
            <div
              role="group"
              aria-label={trMonitor('monitor.layout.groupAria')}
              data-testid="monitor-layout-controls"
              data-tour-anchor="monitor-focus-toggle"
              className="inline-flex min-w-0 max-w-full flex-wrap items-center gap-0.5 rounded-lg bg-slate-100/90 p-0.5 ring-1 ring-inset ring-slate-200/80"
            >
              <button
                type="button"
                data-testid="monitor-grid-btn"
                aria-pressed={!focus}
                onClick={() => setLayoutMode('grid')}
                className="inline-flex min-h-10 min-w-0 max-w-full items-center rounded-md border border-transparent px-2 py-1.5 text-sm font-medium text-slate-600 tabular-nums whitespace-normal sm:whitespace-nowrap text-left break-words [overflow-wrap:anywhere] transition-colors hover:bg-white/80 hover:text-slate-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 aria-pressed:border-[#0F172A] aria-pressed:bg-[#0F172A] aria-pressed:font-semibold aria-pressed:text-white cursor-pointer"
              >
                {gridButtonLabel}
              </button>
              <button
                type="button"
                data-testid="monitor-focus-btn"
                aria-pressed={focus}
                onClick={() => {
                  if (!focus) {
                    pendingFocusTargetRef.current = { kind: 'focus-exit' };
                    setLayoutMode('focus');
                  }
                }}
                className="inline-flex min-h-10 min-w-0 max-w-full items-center rounded-md border border-transparent px-2 py-1.5 text-sm font-medium text-slate-600 tabular-nums whitespace-normal sm:whitespace-nowrap text-left break-words [overflow-wrap:anywhere] transition-colors hover:bg-white/80 hover:text-slate-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 aria-pressed:border-[#0F172A] aria-pressed:bg-[#0F172A] aria-pressed:font-semibold aria-pressed:text-white cursor-pointer"
              >
                {trMonitor('monitor.layout.focus1')}
              </button>
            </div>
            <button
              ref={fullscreenBtnRef}
              type="button"
              data-testid="monitor-fullscreen-btn"
              aria-pressed={isFullscreen}
              className="inline-flex min-h-9 sm:min-h-8 min-w-0 max-w-full items-center rounded-lg border border-slate-200/90 bg-white px-2 py-1 text-xs font-medium text-slate-700 whitespace-normal sm:whitespace-nowrap text-left break-words [overflow-wrap:anywhere] hover:border-slate-300 hover:bg-slate-50 hover:text-slate-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 cursor-pointer"
              data-tour-anchor="monitor-fullscreen"
              onClick={() => {
                setFullscreenError(false);
                if (isFullscreen && document.exitFullscreen) {
                  void document.exitFullscreen().catch(() => setFullscreenError(true));
                  return;
                }
                const pending = container.current?.requestFullscreen?.();
                if (!pending) setFullscreenError(true);
                else void pending.catch(() => setFullscreenError(true));
              }}
            >
              {isFullscreen ? trMonitor('monitor.layout.exitFullscreen') : t('monitor.fullscreen')}
            </button>
            {!focus && (
              <button
                type="button"
                data-testid="monitor-supplemental-objects-toggle"
                aria-pressed={showSupplementalObjects}
                title={t('ppeBoxes.title')}
                aria-label={`${t('ppeBoxes.label')} — ${t('ppeBoxes.title')}`}
                onClick={toggleSupplementalObjects}
                className="inline-flex min-h-9 sm:min-h-8 min-w-0 max-w-full items-center gap-1 rounded-lg border border-slate-200/90 bg-white px-2 py-1 text-xs font-medium text-slate-700 whitespace-normal sm:whitespace-nowrap text-left break-words [overflow-wrap:anywhere] transition-colors hover:border-slate-300 hover:bg-slate-50 hover:text-slate-950 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 aria-pressed:border-sky-600 aria-pressed:bg-sky-50 aria-pressed:font-semibold aria-pressed:text-sky-950 cursor-pointer"
              >
                <span
                  aria-hidden="true"
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                    showSupplementalObjects ? 'bg-sky-500' : 'bg-slate-400'
                  }`}
                />
                <span>{t('ppeBoxes.label')}</span>
              </button>
            )}
          </div>
        )}
        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5 sm:ml-auto">
          <p
            role="status"
            data-testid="monitor-catalog-status"
            className={
              hasCameraLoadAlert
                ? 'sr-only'
                : 'min-w-0 max-w-full rounded-md bg-slate-50 px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-slate-500 ring-1 ring-inset ring-slate-200/80 break-words [overflow-wrap:anywhere]'
            }
          >
            {cameras.isPending
              ? t('monitor.loading')
              : cameras.isError && !cameras.isFetchNextPageError
                ? t('monitor.error')
                : t('monitor.loaded', { loaded: cameras.rows.length, total: cameras.total ?? '—' })}
          </p>
          <MonitorWorkspaceTour
            userId={session.user.id}
            scope={scope}
            observationMode="ppe"
            siteId={site.id}
            selectedCameraId={selected?.id}
            isMetadataReady={
              !cameras.isPending &&
              (!cameras.isError ||
                (cameras.isFetchNextPageError &&
                  !(
                    cameras.error instanceof ApiError &&
                    [401, 403, 404].includes(cameras.error.status ?? 0)
                  )))
            }
            hasActiveCamera={Boolean(selected)}
          />
          {safetyRecordLinks}
        </div>
        {siteNotices}
        {aiPaused && !selected && (
          <p
            role="status"
            className="w-full rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2 text-sm text-amber-950"
          >
            {t('monitor.paused')}
          </p>
        )}
        {cameraAuthDenied ? (
          <div
            role="alert"
            data-testid="monitor-camera-auth-error"
            className="w-full rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-sm font-medium text-amber-950"
          >
            {t('monitor.denied')}
          </div>
        ) : (
          cameras.isError &&
          !cameras.isFetchNextPageError && (
            <div
              role="alert"
              className="flex w-full flex-wrap items-center justify-between gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-sm text-rose-900"
            >
              <span>{trMonitor('monitor.cameraErrorDetail')}</span>
              <button
                type="button"
                className="inline-flex min-h-8 items-center rounded-lg border border-rose-300 bg-white px-3 py-1.5 text-xs font-semibold text-rose-900 hover:bg-rose-100 cursor-pointer"
                onClick={() => void cameras.refetch()}
              >
                {t('monitor.retry')}
              </button>
            </div>
          )
        )}
        {linkedCameraId &&
          chosen === linkedCameraId &&
          !selected &&
          !cameras.isPending &&
          !cameras.isError &&
          (Boolean(verifiedLinkedCamera) || !cameras.hasNextPage) && (
            <div
              data-testid="monitor-linked-camera-empty"
              className="flex w-full flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-sm text-amber-950"
            >
              <div className="min-w-0 flex-1 space-y-0.5">
                <p role="status" className="font-semibold">
                  {t('monitor.linkedCameraUnavailable')}
                </p>
                <p className="text-xs sm:text-sm text-amber-900/80">
                  {verifiedLinkedCamera
                    ? trMonitor(
                        canOfferSetupRecovery
                          ? 'monitor.linkedCameraInactiveHint'
                          : 'monitor.linkedCameraInactiveOfficerHint',
                      )
                    : trMonitor('monitor.linkedCameraHint')}
                </p>
              </div>
              {(canOfferSetupRecovery || active.length > 0) && (
                <div className="flex flex-wrap items-center gap-2">
                  {canOfferSetupRecovery && (
                    <Link
                      data-testid="monitor-linked-camera-setup-link"
                      className="inline-flex min-h-9 items-center rounded-lg border border-amber-300 bg-white px-3.5 py-1.5 text-xs font-semibold text-amber-950 hover:bg-amber-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-900"
                      to={linkedCameraSetupHref}
                    >
                      {trMonitor('monitor.openCameraSetup')}
                    </Link>
                  )}
                  {active.length > 0 && (
                    <button
                      type="button"
                      data-testid="monitor-clear-linked-camera"
                      className="inline-flex min-h-9 items-center rounded-lg border border-amber-300 bg-white px-3.5 py-1.5 text-xs font-semibold text-amber-950 hover:bg-amber-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-900 cursor-pointer"
                      onClick={() => selectCamera(active[0]!.id)}
                    >
                      {trMonitor('monitor.clearLinkedCamera')}
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        {!linkedCameraId && !cameras.isPending && !cameras.isError && !active.length && (
          <div
            data-testid="monitor-no-active-cameras"
            className="w-full space-y-2 rounded-xl border border-slate-200 bg-slate-50 p-4 text-sm text-slate-700"
          >
            <p className="font-semibold text-slate-900">
              {t('monitor.emptyCamera')} {cameras.hasNextPage && t('monitor.partial')}
            </p>
            {inactiveCount > 0 && (
              <p className="text-xs sm:text-sm">
                {trMonitor('monitor.emptyInactiveHint', { inactive: inactiveCount })}
              </p>
            )}
            <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
              <p className="text-xs sm:text-sm text-slate-600">
                {trMonitor('monitor.emptyOfficerHint')}
              </p>
              {canOfferSetupRecovery && (
                <Link
                  data-testid="monitor-inspect-camera-setup"
                  className="inline-flex min-h-9 items-center rounded-lg border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-semibold text-slate-900 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900"
                  to={`/camera-setup?siteId=${encodeURIComponent(site.id)}`}
                >
                  {trMonitor('monitor.openCameraSetup')}
                </Link>
              )}
            </div>
          </div>
        )}
        {!cameraAuthDenied && cameras.hasNextPage && (
          <button
            type="button"
            className="inline-flex min-h-9 items-center rounded-lg border border-slate-300 bg-white px-3.5 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50 cursor-pointer"
            disabled={cameras.isFetchingNextPage}
            onClick={() => void cameras.fetchNextPage()}
          >
            {t(cameras.isFetchNextPageError ? 'monitor.retry' : 'monitor.more')}
          </button>
        )}
      </div>
      {fullscreenError && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-sm text-amber-950"
        >
          <span>{t('monitor.fullscreenError')}</span>
          {!focus && selected && (
            <button
              type="button"
              data-testid="monitor-fullscreen-focus-fallback"
              className="inline-flex min-h-9 items-center rounded-lg border border-amber-300 bg-white px-3.5 py-1.5 text-xs font-semibold text-amber-950 hover:bg-amber-100 cursor-pointer"
              onClick={() => {
                setFullscreenError(false);
                pendingFocusTargetRef.current = { kind: 'focus-exit' };
                setLayoutMode('focus');
              }}
            >
              {trMonitor('monitor.layout.useFocusFallback')}
            </button>
          )}
        </div>
      )}
      <div
        ref={container}
        tabIndex={-1}
        data-monitor-fullscreen={isFullscreen ? 'true' : undefined}
        className={
          isFullscreen ? 'min-w-0 space-y-3 bg-slate-950 p-3 sm:p-4 overflow-y-auto' : 'min-w-0'
        }
      >
        {isFullscreen && selected && (
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-900 px-4 py-2.5 text-white">
            <span className="min-w-0 max-w-full text-sm font-semibold break-words [overflow-wrap:anywhere]">
              {selected.name || selected.code}
            </span>
            <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
              <div
                role="group"
                aria-label={trMonitor('monitor.layout.groupAria')}
                data-testid="monitor-fullscreen-layout-controls"
                className="inline-flex min-w-0 max-w-full flex-wrap items-center gap-1 rounded-xl border border-slate-700 bg-slate-950 p-0.5"
              >
                <button
                  type="button"
                  aria-pressed={!focus}
                  onClick={() => setLayoutMode('grid')}
                  className="inline-flex min-h-10 max-w-full items-center rounded-lg px-3 py-2 text-sm font-medium text-slate-300 tabular-nums whitespace-normal text-left break-words hover:text-white aria-pressed:bg-white aria-pressed:font-semibold aria-pressed:text-slate-950 cursor-pointer"
                >
                  {gridButtonLabel}
                </button>
                <button
                  type="button"
                  aria-pressed={focus}
                  onClick={() => {
                    if (!focus) {
                      pendingFocusTargetRef.current = { kind: 'focus-exit' };
                      setLayoutMode('focus');
                    }
                  }}
                  className="inline-flex min-h-10 max-w-full items-center rounded-lg px-3 py-2 text-sm font-medium text-slate-300 tabular-nums whitespace-normal text-left break-words hover:text-white aria-pressed:bg-white aria-pressed:font-semibold aria-pressed:text-slate-950 cursor-pointer"
                >
                  {trMonitor('monitor.layout.focus1')}
                </button>
              </div>
              <button
                ref={fullscreenExitBtnRef}
                type="button"
                data-testid="monitor-fullscreen-exit-btn"
                onClick={() => {
                  if (document.exitFullscreen) {
                    void document.exitFullscreen().catch(() => setFullscreenError(true));
                  }
                }}
                className="inline-flex min-h-10 max-w-full items-center rounded-lg border border-slate-600 bg-slate-800 px-3.5 py-2 text-sm font-semibold text-white whitespace-normal text-left break-words hover:bg-slate-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white cursor-pointer"
              >
                {trMonitor('monitor.layout.exitFullscreen')}
              </button>
            </div>
          </div>
        )}
        {selected && !focus && showSupplementalObjects && !aiPaused && <PpeBoxGuide />}
        {selected &&
          (focus ? (
            <FocusedCameraMedia
              key={`${siteScopeKey}:${selected.id}`}
              apiUrl={apiUrl}
              client={client}
              token={session.accessToken}
              sessionScope={scope}
              siteId={site.id}
              siteCode={site.code || undefined}
              siteName={site.name || undefined}
              camera={selected}
              aiPaused={!!aiPaused}
              showModelObjects={showSupplementalObjects}
              onToggleModelObjects={toggleSupplementalObjects}
              onOpenEvidence={
                canViewSafetyRecords ? () => setEvidenceCameraId(selected.id) : undefined
              }
              onAiSnapshotUpdate={handleFocusSnapshotUpdate}
              onTransportChoice={() => setLayoutMode('focus')}
              onExitFocus={() => {
                pendingFocusTargetRef.current = { kind: 'grid-enlarge', cameraId: selected.id };
                setLayoutMode('grid');
              }}
            />
          ) : (
            <FourSourceWall
              key={siteScopeKey}
              {...common}
              cameras={wall}
              selectedCameraId={selected.id}
              onSelectCamera={selectCamera}
              onOpenEvidence={canViewSafetyRecords ? (id) => setEvidenceCameraId(id) : undefined}
              onTilePreviewUpdate={handleTilePreviewUpdate}
              onTileUnmount={handleTileUnmount}
              onEnlargeCamera={(id) => {
                pendingFocusTargetRef.current = { kind: 'focus-exit' };
                selectCamera(id);
                setLayoutMode('focus');
              }}
            />
          ))}
        {canViewSafetyRecords && (
          <MonitorEvidenceDrawer
            open={Boolean(evidenceCamera)}
            onClose={() => setEvidenceCameraId(null)}
            siteId={site.id}
            siteCode={site.code}
            siteName={site.name}
            camera={evidenceCamera}
            sessionScope={scope}
            aiPaused={!!aiPaused}
            enableFrameInboxLink={Boolean(enableFrameInboxLink)}
            snapshot={
              evidenceCamera &&
              snapshotsByCamera[evidenceCamera.id]?.scope.token === session.accessToken
                ? snapshotsByCamera[evidenceCamera.id]
                : undefined
            }
            isRawModeActive={Boolean(focus && evidenceCamera?.id === selected?.id && focusRawMode)}
          />
        )}
      </div>
    </div>
  );
}
