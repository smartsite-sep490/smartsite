import React, { useContext, useEffect, useMemo, useState } from 'react';
import type { CameraResponse } from '@smartsite/contracts/management';
import type { SmartSiteManagementClient } from '@smartsite/api-client';
import {
  useScopedCameraPreview,
  type ScopedPreviewStatus,
} from '../cameras/useScopedCameraPreview';
import { useScopedCameraMedia } from '../cameras/useScopedCameraMedia';
import { ScopedRealtimePreviewCanvas as RealtimePreviewCanvas } from '../cameras/ScopedRealtimePreviewCanvas';
import { RawCameraMediaCanvas } from '../cameras/RawCameraMediaCanvas';
import { LocalBrowserMediaPreview } from '../cameras/LocalBrowserMediaPreview';
import {
  matchesTrackingContext,
  resolveLiveOverlayAlignment,
  forLivePlayback,
  selectLivePixels,
} from '../cameras/liveOverlayAlignment';
import {
  filterModelObjectDetections,
  SUPPLEMENTAL_POSITIVE_MODEL_OBJECT_CLASSES,
  toScopedOverlayMetadataPreview,
  type ScopedDecodedPreview as DecodedPreview,
} from '../cameras/scopedRealtimePreview';
import {
  BrowserCaptureContext,
  sameBrowserCaptureCamera,
} from '../cameras/useSessionBrowserCameraUplink';
import { IconAlertTriangle, IconCamera, IconMaximize, IconShield } from '../icons';
import { formatClockTime } from '../cameras/monitoringUtils';
import { CameraObservationZones } from './CameraObservationZones';
import { useCameraObservationZones } from './useCameraObservationZones';
import { useFourSourceWallTranslate } from './four-source-wall-catalog';
import {
  resolveMonitorTelemetryState,
  useMonitorReadabilityTranslate,
} from './monitor-readability';

export interface ScopedWallSnapshot {
  scope: {
    apiUrl: string;
    credentialId: number;
    sessionScope: string;
    siteId: string;
    cameraId: string;
    client: SmartSiteManagementClient;
    token: string;
  };
  preview: DecodedPreview | null;
  status: ScopedPreviewStatus;
  sourceKind: 'LIVE' | 'REPLAY' | null;
  capturedAt: string | null;
  errorStatus: number | null;
  receivedAt: number;
}

const UUID_SUBSTRING_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

function formatSingleLinkedZoneChip(zone: { code: string; name: string } | undefined): {
  label: string | null;
  title: string | undefined;
} {
  if (!zone) {
    return { label: null, title: undefined };
  }
  const trimmedName = zone.name.trim();
  const trimmedCode = zone.code.trim();
  const label =
    UUID_SUBSTRING_RE.test(trimmedCode) && trimmedName ? trimmedName : trimmedCode || trimmedName;
  const title =
    trimmedName && trimmedCode && trimmedName !== trimmedCode
      ? `${trimmedName} (${trimmedCode})`
      : label;
  return { label: label || null, title: title || undefined };
}

export interface FourSourceWallTileProps {
  apiUrl: string;
  client: SmartSiteManagementClient;
  token: string;
  sessionScope: string;
  credentialId: number;
  siteId: string;
  siteCode?: string;
  siteName?: string;
  camera: CameraResponse;
  cameraCountInGrid?: number;
  isSelected: boolean;
  isTourEnlargeAnchor?: boolean;
  onSelect: (cameraId: string) => void;
  onEnlarge?: (cameraId: string) => void;
  onOpenEvidence?: (cameraId: string) => void;
  enabled: boolean;
  isAiWorkPaused?: boolean;
  showModelObjects: boolean;
  filterClasses?: readonly string[];
  isApplying?: boolean;
  onPreviewUpdate?: (snapshot: ScopedWallSnapshot) => void;
  onTileUnmount?: (cameraId: string) => void;
}

export function FourSourceWallTile(props: FourSourceWallTileProps) {
  const {
    apiUrl,
    client,
    token,
    sessionScope,
    credentialId,
    siteId,
    siteCode,
    siteName,
    camera,
    cameraCountInGrid = 4,
    isSelected,
    isTourEnlargeAnchor,
    onSelect,
    onEnlarge,
    onOpenEvidence,
    enabled,
    isAiWorkPaused = false,
    showModelObjects,
    filterClasses,
    isApplying,
    onPreviewUpdate,
    onTileUnmount,
  } = props;
  const t = useFourSourceWallTranslate();
  const trMonitor = useMonitorReadabilityTranslate();
  const browserCapture = useContext(BrowserCaptureContext);
  const tileActive =
    !isAiWorkPaused && enabled && Boolean(token && sessionScope && siteId && camera.id);
  const canStreamLiveVideo = typeof client?.streamCameraVideo === 'function';
  // Selected grid tile uses the single-camera Live AI multiplexed stream (Backend caps global
  // /video-stream viewers at 4 per instance); unselected tiles stay on bounded 1s snapshots.
  const liveStreamRequested = Boolean(
    tileActive && isSelected && camera.externalId && canStreamLiveVideo,
  );
  const isSameBrowserCaptureUploading = Boolean(
    liveStreamRequested &&
    browserCapture &&
    sameBrowserCaptureCamera(browserCapture.target, {
      apiUrl,
      token,
      siteId,
      cameraId: camera.id,
      supported: true,
      canWrite: true,
      cameraInactive: false,
      onRevoked: () => {},
    }) &&
    browserCapture.controller.phase === 'uploading',
  );
  const localBrowserStream =
    isSameBrowserCaptureUploading &&
    !browserCapture?.controller.uplinkStalled &&
    browserCapture?.controller.stream
      ? browserCapture.controller.stream
      : null;
  const startupUplinkReady = Boolean(
    isSameBrowserCaptureUploading && browserCapture?.controller.transportMode === 'wss',
  );

  const [snapshotFallbackScope, setSnapshotFallbackScope] = useState<string | null>(null);
  const liveScopeKey = `${sessionScope}:${siteId}:${camera.id}:${camera.externalId}`;
  const transport = useScopedCameraMedia({
    apiUrl,
    client,
    token,
    sessionScope,
    siteId,
    cameraId: camera.id,
    cameraExternalId: camera.externalId,
    enabled: liveStreamRequested,
    isLive: liveStreamRequested,
    overlayMetadataVersion: 2,
    livePlayback: true,
    startupUplinkReady,
  });
  const liveMedia = forLivePlayback(transport);
  const matchedPresentation = liveMedia.matchedPresentation ?? null;
  const isPresentationLatched = Boolean(liveMedia.hasMatchedPresentation);
  const presentationOverlayMetadata =
    matchedPresentation?.overlayMetadata ?? liveMedia.overlayMetadata;
  const liveOverlayFrame = useMemo(
    () =>
      presentationOverlayMetadata
        ? toScopedOverlayMetadataPreview(presentationOverlayMetadata)
        : null,
    [presentationOverlayMetadata],
  );
  const presentationImage = matchedPresentation?.image ?? liveMedia.image;
  const presentationFrame = matchedPresentation?.frame ?? liveMedia.frame;
  const zonesState = useCameraObservationZones({
    apiUrl,
    client,
    token,
    sessionScope,
    credentialId,
    siteId,
    cameraId: camera.id,
    configurationVersion: camera.configurationVersion,
  });
  // Fold zones 401 BEFORE gating local fallback / snapshot fallback / Retry (fail closed).
  const liveAccessDenied =
    [401, 403, 404].includes(liveMedia.errorStatus ?? 0) || zonesState.errorStatus === 401;
  const liveRateLimited = liveMedia.errorStatus === 429;
  const liveSourceUnavailable =
    liveMedia.status === 'HALTED' ||
    liveMedia.status === 'UNAVAILABLE' ||
    liveMedia.status === 'STALLED';
  const overlayAlignment = useMemo(
    () =>
      resolveLiveOverlayAlignment({
        aiPaused: isAiWorkPaused,
        observationMode: 'ppe',
        expectedCameraExternalId: camera.externalId,
        rawStatus: liveMedia.status,
        rawImage: presentationImage,
        rawFrame: presentationFrame,
        preview: null,
        overlayMetadata: liveOverlayFrame,
        candidatePreviews: matchedPresentation && liveOverlayFrame ? [liveOverlayFrame] : [],
        previewSourceKind: liveOverlayFrame ? 'LIVE' : null,
        previewStatus: liveOverlayFrame
          ? 'LIVE'
          : liveMedia.status === 'CONNECTING'
            ? 'CONNECTING'
            : 'UNAVAILABLE',
        previewErrorStatus: liveAccessDenied
          ? zonesState.errorStatus === 401
            ? 401
            : liveMedia.errorStatus
          : liveMedia.errorStatus,
        previewIsLoading: liveMedia.status === 'CONNECTING',
        maxMovingLagMs: 0,
        maxPreviewAheadMs: 0,
        allowApproximate: false,
        forbidMovingOverlay: !matchedPresentation,
        geometryRevisionStale: zonesState.errorStatus === 409,
      }),
    [
      isAiWorkPaused,
      camera.externalId,
      liveMedia.status,
      presentationImage,
      presentationFrame,
      liveOverlayFrame,
      matchedPresentation,
      liveAccessDenied,
      liveMedia.errorStatus,
      zonesState.errorStatus,
    ],
  );
  const exactLiveOverlayReady = Boolean(
    liveStreamRequested && overlayAlignment.status === 'ALIGNED_EXACT',
  );
  const pixels = selectLivePixels(
    liveMedia,
    camera.externalId,
    overlayAlignment,
    exactLiveOverlayReady,
  );
  const displayLiveImage = pixels?.image ?? null;
  const displayLiveFrame = pixels?.frame ?? null;
  const liveRawReady = Boolean(liveStreamRequested && displayLiveImage);
  const liveHasAiMultiplexed = Boolean(
    liveRawReady &&
    (exactLiveOverlayReady ||
      overlayAlignment.staticGeometry !== null ||
      overlayAlignment.status === 'STALE_TIME_ALIGNMENT' ||
      overlayAlignment.status === 'PREVIEW_AHEAD_OF_RAW'),
  );
  const showLocalFallback = Boolean(
    liveStreamRequested &&
    localBrowserStream &&
    !liveAccessDenied &&
    !liveRateLimited &&
    !liveHasAiMultiplexed &&
    !isPresentationLatched,
  );
  const hasAlignedLiveOverlay = Boolean(exactLiveOverlayReady && !showLocalFallback);
  const liveOverlayWithheldForLag = Boolean(
    liveStreamRequested &&
    !showLocalFallback &&
    liveRawReady &&
    ((overlayAlignment.status === 'STALE_TIME_ALIGNMENT' &&
      (overlayAlignment.timeDeltaMs ?? 0) > 0) ||
      overlayAlignment.status === 'PREVIEW_AHEAD_OF_RAW'),
  );
  const hasPositiveAiLag = Boolean(
    liveOverlayWithheldForLag &&
    overlayAlignment.status === 'STALE_TIME_ALIGNMENT' &&
    (overlayAlignment.timeDeltaMs ?? 0) > 0,
  );
  // Fall back to snapshot polling on the selected tile ONLY when /video-stream is genuinely
  // unavailable/halted (e.g. REPLAY-only camera) and NOT auth-denied or rate-limited.
  // Keep fallback sticky across useScopedCameraMedia's 2s UNAVAILABLE -> CONNECTING retry cycle
  // until a real live frame arrives or auth/scope changes, preventing REPLAY <-> CONNECTING flicker.
  const liveUnavailableForFallback = Boolean(
    liveStreamRequested &&
    !showLocalFallback &&
    !liveRawReady &&
    !liveAccessDenied &&
    !liveRateLimited &&
    (liveMedia.status === 'HALTED' || liveMedia.status === 'UNAVAILABLE'),
  );
  const stickyFallbackActive = Boolean(
    liveStreamRequested &&
    snapshotFallbackScope === liveScopeKey &&
    !showLocalFallback &&
    !liveRawReady &&
    !liveAccessDenied &&
    !liveRateLimited,
  );
  // Adjust sticky fallback scope synchronously during render (same pattern as PpeMonitorWorkspace)
  // so UNAVAILABLE -> CONNECTING never flashes before REPLAY fallback stabilizes.
  if (liveUnavailableForFallback && snapshotFallbackScope !== liveScopeKey) {
    setSnapshotFallbackScope(liveScopeKey);
  } else if (
    snapshotFallbackScope !== null &&
    (!liveStreamRequested ||
      liveRawReady ||
      liveAccessDenied ||
      liveRateLimited ||
      snapshotFallbackScope !== liveScopeKey)
  ) {
    setSnapshotFallbackScope(null);
  }
  const useSnapshotFallback =
    !isSelected || !canStreamLiveVideo || liveUnavailableForFallback || stickyFallbackActive;
  const scopedPreview = useScopedCameraPreview({
    apiUrl,
    client,
    token,
    sessionScope,
    siteId,
    cameraId: camera.id,
    cameraExternalId: camera.externalId,
    enabled: tileActive && useSnapshotFallback,
    cadenceMs: isSelected ? 500 : 1000,
  });

  const liveAlignedPreview = useMemo<DecodedPreview | null>(() => {
    const matchedOverlay =
      overlayAlignment.status === 'ALIGNED_EXACT' ? overlayAlignment.overlay : null;
    if (!hasAlignedLiveOverlay || !displayLiveImage || !matchedOverlay) return null;
    if (matchedOverlay.overlayStage === 'PRELIMINARY_OBJECT_PREVIEW') {
      const tracked = liveMedia.trackedPresentation;
      if (!tracked || !matchesTrackingContext(tracked.overlayMetadata, matchedOverlay)) return null;
      return {
        image: tracked.image,
        frame: {
          ...toScopedOverlayMetadataPreview(tracked.overlayMetadata),
          imageDataUrl: tracked.frame.imageDataUrl,
        },
      };
    }
    return {
      image: displayLiveImage,
      frame: {
        cameraExternalId: matchedOverlay.cameraExternalId,
        sessionId: matchedOverlay.sessionId,
        sequenceNumber: matchedOverlay.sequenceNumber,
        capturedAt: matchedOverlay.capturedAt,
        width: matchedOverlay.width,
        height: matchedOverlay.height,
        imageDataUrl: displayLiveFrame?.imageDataUrl ?? '',
        zoneAnchor: matchedOverlay.zoneAnchor,
        zonePolygons: matchedOverlay.zonePolygons,
        detections: [...matchedOverlay.detections],
        zoneDetections: [...matchedOverlay.zoneDetections],
        ...(matchedOverlay.modelObjects ? { modelObjects: matchedOverlay.modelObjects } : {}),
      },
    };
  }, [
    hasAlignedLiveOverlay,
    displayLiveImage,
    displayLiveFrame?.imageDataUrl,
    overlayAlignment,
    liveMedia.trackedPresentation,
  ]);

  const usingLiveTransport = Boolean(liveStreamRequested && !useSnapshotFallback);
  const {
    preview: rawPreview,
    status: rawStatus,
    sourceKind: rawSourceKind,
    capturedAt: rawCapturedAt,
    errorStatus: snapshotErrorStatus,
    retry: snapshotRetry,
    isPolling,
  } = scopedPreview;
  const [drawnScope, setDrawnScope] = useState<string | null>(null);
  const retainSurface =
    usingLiveTransport &&
    !isAiWorkPaused &&
    !(isApplying && isSelected) &&
    !showLocalFallback &&
    !liveAccessDenied &&
    !liveRateLimited;
  const nextDrawnScope =
    retainSurface &&
    (liveRawReady ||
      (drawnScope === liveScopeKey &&
        (liveMedia.status === 'STALLED' || liveMedia.status === 'CONNECTING')))
      ? liveScopeKey
      : null;
  if (drawnScope !== nextDrawnScope) setDrawnScope(nextDrawnScope);
  // STALLED clears expired media before the live transport's recovery deadline.
  // Keep the surface mounted, but never show the previous image or overlays.
  const awaitingFreshFrame = nextDrawnScope !== null && !liveRawReady;
  const preview = isAiWorkPaused ? null : usingLiveTransport ? liveAlignedPreview : rawPreview;
  const status: ScopedPreviewStatus = isAiWorkPaused
    ? 'UNAVAILABLE'
    : usingLiveTransport
      ? showLocalFallback || liveRawReady
        ? 'LIVE'
        : awaitingFreshFrame ||
            liveMedia.status === 'CONNECTING' ||
            (isPresentationLatched && !liveRawReady && liveMedia.status === 'LIVE')
          ? 'CONNECTING'
          : 'UNAVAILABLE'
      : rawStatus;
  const sourceKind = isAiWorkPaused
    ? null
    : usingLiveTransport
      ? hasAlignedLiveOverlay
        ? (matchedPresentation?.overlayMetadata.sourceKind ??
          liveMedia.overlayMetadata?.sourceKind ??
          'LIVE')
        : null
      : rawSourceKind;
  const capturedAt = isAiWorkPaused
    ? null
    : usingLiveTransport
      ? showLocalFallback
        ? (browserCapture?.controller.lastAcceptedAt ?? null)
        : (overlayAlignment.overlay?.capturedAt ?? displayLiveFrame?.capturedAt ?? null)
      : rawCapturedAt;
  const errorStatus = usingLiveTransport ? liveMedia.errorStatus : snapshotErrorStatus;
  const retry = () => {
    // A selected live tile can be displaying a failed snapshot during reconnect.
    // Let the media hook enforce its own cooldown and in-flight guard.
    if (liveStreamRequested && !liveAccessDenied && !liveRateLimited) liveMedia.retry();
    if (!usingLiveTransport) snapshotRetry();
  };
  const effectiveErrorStatus =
    errorStatus === 401 || zonesState.errorStatus === 401 ? 401 : errorStatus;
  const bothUnavailable =
    (liveUnavailableForFallback || stickyFallbackActive) &&
    !usingLiveTransport &&
    effectiveErrorStatus !== 401 &&
    effectiveErrorStatus !== 403 &&
    effectiveErrorStatus !== 429;
  const waitingForFreshLiveFrame = Boolean(
    usingLiveTransport &&
    !liveAccessDenied &&
    !liveRateLimited &&
    (liveMedia.status === 'STALLED' ||
      liveMedia.error === 'Camera connection did not supply a fresh video frame.'),
  );
  const retryDisabled =
    (!usingLiveTransport && isPolling) ||
    effectiveErrorStatus === 429 ||
    effectiveErrorStatus === 401 ||
    effectiveErrorStatus === 403;

  useEffect(() => {
    onPreviewUpdate?.({
      scope: { apiUrl, client, token, sessionScope, credentialId, siteId, cameraId: camera.id },
      preview,
      status,
      sourceKind,
      capturedAt,
      errorStatus: effectiveErrorStatus,
      receivedAt: Date.now(),
    });
  }, [
    apiUrl,
    client,
    token,
    sessionScope,
    credentialId,
    siteId,
    camera.id,
    preview,
    status,
    sourceKind,
    capturedAt,
    effectiveErrorStatus,
    onPreviewUpdate,
  ]);

  useEffect(() => {
    return () => {
      onTileUnmount?.(camera.id);
    };
  }, [camera.id, onTileUnmount]);

  const isReplay = !usingLiveTransport && (status === 'REPLAY' || sourceKind === 'REPLAY');
  const isLiveUnaligned =
    usingLiveTransport && (showLocalFallback || (liveRawReady && !hasAlignedLiveOverlay));
  const effectiveFilterClasses = filterClasses ?? SUPPLEMENTAL_POSITIVE_MODEL_OBJECT_CLASSES;
  const detectionsCount = preview?.frame.detections.length ?? 0;
  const preliminary =
    hasAlignedLiveOverlay &&
    overlayAlignment.overlay?.overlayStage === 'PRELIMINARY_OBJECT_PREVIEW';
  const trackingPending = preliminary && !preview;
  const isLive = usingLiveTransport
    ? hasAlignedLiveOverlay && !trackingPending
    : status === 'LIVE' || sourceKind === 'LIVE';
  const modelObjectsCount = filterModelObjectDetections(preview?.frame.modelObjects, {
    filterClasses: effectiveFilterClasses,
    supplementalPositiveOnly: true,
  }).length;
  const cameraActionName = camera.name ? `${camera.name} (${camera.code})` : camera.code;
  const parsedCapturedAt = capturedAt ? new Date(capturedAt) : null;
  const formattedCapturedAt =
    parsedCapturedAt && !Number.isNaN(parsedCapturedAt.getTime())
      ? formatClockTime(parsedCapturedAt)
      : '--:--:--';
  const telemetry = resolveMonitorTelemetryState({
    isAiPaused: isAiWorkPaused,
    hasActiveAiPreview: Boolean(preview),
    detectionsCount,
    status,
    errorStatus: effectiveErrorStatus,
    isRawTransport: isLiveUnaligned,
    hasActiveRawMedia: showLocalFallback || liveRawReady,
  });
  const liveBadgeText = showLocalFallback
    ? liveSourceUnavailable
      ? trMonitor('monitor.state.liveLocalNoAi')
      : trMonitor('monitor.state.liveLocalCamera')
    : hasAlignedLiveOverlay
      ? trMonitor(trackingPending ? 'monitor.state.trackingPending' : 'monitor.state.liveSynced')
      : liveRawReady && overlayAlignment.status === 'STALE_GEOMETRY_REVISION'
        ? trMonitor('monitor.state.refreshZones')
        : liveOverlayWithheldForLag
          ? trMonitor('monitor.state.liveOverlayPausedLag')
          : trMonitor('monitor.state.livePendingAi');
  const singleZoneDisplay =
    zonesState.zones.length === 1 ? formatSingleLinkedZoneChip(zonesState.zones[0]) : null;
  const linkedZoneSummary =
    zonesState.zones.length === 1
      ? (singleZoneDisplay?.label ?? null)
      : zonesState.zones.length > 1
        ? trMonitor('monitor.zones.linkedCount', {
            count: Math.max(zonesState.total, zonesState.zones.length),
          })
        : null;
  const linkedZoneTitle =
    zonesState.zones.length === 1 ? singleZoneDisplay?.title : (linkedZoneSummary ?? undefined);

  const detailsSummary = React.useRef<HTMLElement>(null);
  // Retry disappears while refetching. Keep keyboard navigation on this tile.
  const retryButtonRef = React.useCallback((button: HTMLButtonElement | null) => {
    if (!button) return;
    return () => {
      if (button.ownerDocument.activeElement === button) {
        detailsSummary.current?.focus({ preventScroll: true });
      }
    };
  }, []);

  const zoneContext = (
    <CameraObservationZones
      siteCode={siteCode}
      siteName={siteName}
      cameraId={camera.id}
      cameraCode={camera.code}
      cameraName={camera.name}
      isSelected={false}
      zonesState={zonesState}
      retryButtonRef={retryButtonRef}
      showCameraAndSiteRows={!zonesState.isBaseError}
    />
  );
  const stageHeightClass =
    cameraCountInGrid === 1
      ? 'lg:h-[clamp(17.5rem,calc(100dvh-23.5rem),36rem)] [[data-monitor-fullscreen=true]_&]:lg:h-[clamp(22rem,calc(100dvh-10rem),52rem)]'
      : cameraCountInGrid === 2
        ? 'lg:h-[clamp(15rem,calc(100dvh-21rem),26rem)] [[data-monitor-fullscreen=true]_&]:lg:h-[clamp(20rem,calc(100dvh-10.5rem),36rem)]'
        : 'lg:h-[clamp(11.5rem,calc((100dvh-20.5rem)/2),19.5rem)] [[data-monitor-fullscreen=true]_&]:lg:h-[clamp(15rem,calc((100dvh-10.5rem)/2),26rem)]';

  return (
    <div
      role="group"
      data-testid={`wall-tile-${camera.id}`}
      aria-label={t(isSelected ? 'ppe.wall.tileAriaFocused' : 'ppe.wall.tileAriaAvailable', {
        camera: camera.name || camera.code,
      })}
      onClick={() => onSelect(camera.id)}
      className={`relative min-w-0 rounded-xl border transition-all flex flex-col overflow-hidden cursor-pointer select-none bg-[#0B0F17] ${
        isSelected
          ? 'border-amber-400/90 ring-1 ring-amber-400/40 shadow-2xs'
          : 'border-slate-800 hover:border-slate-700'
      }`}
    >
      <div className="relative z-10 px-3.5 py-2.5 bg-slate-950/95 border-b border-white/10 flex flex-wrap items-center justify-between text-white gap-x-3 gap-y-1 pointer-events-none">
        <div className="flex min-w-[11rem] flex-1 items-center gap-2 overflow-hidden">
          <span
            title={
              camera.name && camera.code && camera.name !== camera.code
                ? `${camera.name} (${camera.code})`
                : camera.name || camera.code
            }
            className="pointer-events-auto min-w-0 flex-1 font-semibold text-sm tracking-tight text-white truncate"
          >
            {camera.name || camera.code}
          </span>
          {isSelected && (
            <span
              data-testid={`focused-badge-${camera.id}`}
              className="rounded-md border border-amber-400/35 bg-amber-400/15 px-1.5 py-0.5 text-[11px] font-medium text-amber-200 shrink-0"
            >
              {t('ppe.wall.context.focusedBadge')}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0 ml-auto">
          <span
            data-testid={`wall-source-badge-${camera.id}`}
            className={`inline-flex items-center gap-1.5 text-xs font-semibold ${
              isAiWorkPaused
                ? 'text-amber-200'
                : isLive
                  ? 'text-emerald-300'
                  : isReplay || isLiveUnaligned || trackingPending
                    ? 'text-amber-200'
                    : 'text-slate-300'
            }`}
          >
            <span
              className={`w-1.5 h-1.5 rounded-full ${
                isLive
                  ? 'bg-emerald-400'
                  : isReplay || isAiWorkPaused || isLiveUnaligned || trackingPending
                    ? 'bg-amber-400'
                    : 'bg-slate-400'
              }`}
            />
            {isAiWorkPaused
              ? t('ppe.badge.aiPaused')
              : usingLiveTransport && (showLocalFallback || liveRawReady)
                ? liveBadgeText
                : isReplay
                  ? t('ppe.wall.sourceReplay')
                  : isLive
                    ? t('ppe.wall.sourceLive')
                    : status === 'CONNECTING'
                      ? t('ppe.wall.sourceConnecting')
                      : t('ppe.wall.sourceUnavailable')}
          </span>
          <span className="font-mono text-[11px] font-medium tabular-nums text-slate-400">
            {formattedCapturedAt}
          </span>
        </div>
      </div>

      <div
        data-testid={`wall-video-viewport-${camera.id}`}
        onDoubleClick={(e) => {
          if (!onEnlarge) return;
          e.stopPropagation();
          onEnlarge(camera.id);
        }}
        className={`relative aspect-video w-full lg:aspect-auto ${stageHeightClass} bg-[#070A10] overflow-hidden`}
      >
        {nextDrawnScope !== null && (
          <div className="absolute inset-0" aria-hidden={awaitingFreshFrame || undefined}>
            <RawCameraMediaCanvas
              image={displayLiveImage}
              frame={displayLiveFrame}
              staticGeometry={overlayAlignment.staticGeometry}
              alignedOverlay={hasAlignedLiveOverlay ? overlayAlignment.overlay : null}
              overlayStatus={overlayAlignment.status}
              observationMode="ppe"
              showModelObjects={showModelObjects}
              filterClasses={effectiveFilterClasses}
            />
          </div>
        )}
        {isAiWorkPaused ? (
          <div
            data-testid={`wall-paused-${camera.id}`}
            className="absolute inset-0 flex items-center justify-center text-white p-4 text-center"
          >
            <div className="flex items-center gap-2 px-3.5 py-2 rounded-xl bg-slate-900/90 border border-slate-700/80">
              <IconCamera className="w-4 h-4 text-amber-400 shrink-0" />
              <p className="text-sm font-medium text-white">{t('ppe.viewport.pausedTitle')}</p>
            </div>
          </div>
        ) : isApplying && isSelected ? (
          <div
            data-testid={`wall-applying-${camera.id}`}
            className="absolute inset-0 flex flex-col items-center justify-center text-white/80 p-4 text-center space-y-2"
          >
            <div className="w-5 h-5 rounded-full border-2 border-amber-400 border-t-transparent animate-spin" />
            <p className="text-sm font-semibold text-amber-300">
              {t('ppe.viewport.applyingTitle')}
            </p>
            <p className="text-xs text-slate-300">{t('ppe.wall.awaitingSnapshot')}</p>
          </div>
        ) : showLocalFallback && localBrowserStream ? (
          <LocalBrowserMediaPreview
            stream={localBrowserStream}
            ariaLabel={trMonitor('monitor.localCanvas.ariaLabel')}
          />
        ) : usingLiveTransport && liveRawReady ? null : !usingLiveTransport && preview ? (
          <RealtimePreviewCanvas
            preview={preview}
            mode="ppe"
            showModelObjects={showModelObjects}
            filterClasses={effectiveFilterClasses}
            modelObjectMode="supplemental-positive"
            hideFrameDetailsOverlay
          />
        ) : status === 'CONNECTING' ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center text-slate-200 p-4 text-center gap-2">
            <div className="w-5 h-5 rounded-full border-2 border-slate-400 border-t-transparent animate-spin" />
            <p className="text-sm font-medium">
              {usingLiveTransport
                ? trMonitor('monitor.wall.connectingLive')
                : t('ppe.wall.connectingSnapshot', { cadence: isSelected ? '500ms' : '1s' })}
            </p>
          </div>
        ) : (
          <div className="absolute inset-0 flex flex-col items-center justify-center text-slate-200 p-4 text-center space-y-2">
            <IconAlertTriangle className="w-5 h-5 text-amber-400 shrink-0" />
            <p className="text-xs font-bold uppercase tracking-wider text-amber-300">
              {usingLiveTransport
                ? trMonitor('monitor.wall.liveUnavailable')
                : bothUnavailable
                  ? t('ppe.wall.bothUnavailable')
                  : t('ppe.wall.snapshotUnavailable')}
            </p>
            <span
              data-testid={`wall-failure-kind-${camera.id}`}
              className="rounded-md border border-white/15 bg-white/10 px-2.5 py-0.5 text-xs font-medium text-slate-200"
            >
              {telemetry.failureKind === 'ACCESS_RESTRICTED'
                ? trMonitor('monitor.state.accessRestricted')
                : telemetry.failureKind === 'CAMERA_UNAVAILABLE' || usingLiveTransport
                  ? trMonitor('monitor.state.cameraUnavailable')
                  : trMonitor('monitor.state.aiUnavailable')}
            </span>
            <p className="text-xs leading-relaxed text-slate-300 max-w-xs break-words [overflow-wrap:anywhere]">
              {telemetry.failureKind === 'ACCESS_RESTRICTED'
                ? trMonitor('monitor.state.accessRestrictedHint')
                : bothUnavailable
                  ? t('ppe.wall.bothUnavailableHelp')
                  : waitingForFreshLiveFrame
                    ? trMonitor('focus.waitingFreshSource')
                    : telemetry.failureKind === 'CAMERA_UNAVAILABLE' || usingLiveTransport
                      ? trMonitor('monitor.state.cameraUnavailableHint')
                      : trMonitor('monitor.state.aiUnavailableHint')}
            </p>
            {liveStreamRequested &&
              ((liveMedia.status === 'UNAVAILABLE' && liveMedia.errorStatus === 503) ||
                waitingForFreshLiveFrame) &&
              telemetry.failureKind !== 'ACCESS_RESTRICTED' &&
              errorStatus !== 429 && (
                <p role="status" className="max-w-xs text-xs text-sky-200">
                  {trMonitor('monitor.liveRetry')}
                </p>
              )}
            {errorStatus === 429 && (
              <p role="status" aria-live="polite" className="text-xs text-slate-300">
                {t('ppe.viewport.snapshotCooldown429')}
              </p>
            )}
            {token && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  retry();
                }}
                disabled={retryDisabled}
                className="pointer-events-auto inline-flex min-h-9 items-center rounded-lg bg-white px-3.5 py-1.5 text-xs font-semibold text-slate-950 hover:bg-slate-100 transition-colors cursor-pointer mt-1 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {t('mf06.detail.retry')}
              </button>
            )}
          </div>
        )}
      </div>

      <div
        data-testid={`wall-metadata-bar-${camera.id}`}
        className="relative z-10 flex-1 flex flex-col justify-between gap-2 px-3.5 py-2 bg-[#090E1A] border-t border-white/10 text-white text-xs"
      >
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <span
            data-testid={`wall-people-state-${camera.id}`}
            className={`min-w-0 flex-1 leading-relaxed tabular-nums break-words [overflow-wrap:anywhere] ${
              telemetry.peopleState.kind === 'ACTIVE_COUNT'
                ? 'font-semibold text-emerald-300'
                : telemetry.peopleState.kind === 'ZERO_CLEAR_FRAME'
                  ? 'text-slate-300'
                  : 'text-amber-300'
            }`}
          >
            {preliminary && preview && (
              <span className="text-slate-300">{trMonitor('monitor.people.latest')} · </span>
            )}
            {preliminary && !preview
              ? trMonitor('monitor.people.analyzing')
              : telemetry.peopleState.kind === 'ACTIVE_COUNT'
                ? t('ppe.wall.personDetectionsCount', { count: telemetry.peopleState.count })
                : telemetry.peopleState.kind === 'ZERO_CLEAR_FRAME'
                  ? t('ppe.wall.noPersonDetectionsDisclaimer')
                  : telemetry.peopleState.kind === 'PAUSED'
                    ? trMonitor('monitor.people.paused')
                    : telemetry.peopleState.kind === 'RAW_SOURCE_NO_AI'
                      ? showLocalFallback
                        ? liveSourceUnavailable
                          ? trMonitor('monitor.people.liveLocalNoAi')
                          : trMonitor('monitor.people.liveLocalSeparateAi')
                        : overlayAlignment.status === 'STALE_GEOMETRY_REVISION'
                          ? trMonitor('monitor.liveHint.refreshZones')
                          : hasPositiveAiLag
                            ? trMonitor('monitor.people.liveOverlayLag', {
                                lagMs: Math.max(1, Math.round(overlayAlignment.timeDeltaMs ?? 0)),
                              })
                            : trMonitor('monitor.people.liveAwaitingAi')
                      : telemetry.peopleState.kind === 'CONNECTING'
                        ? trMonitor('monitor.people.connecting')
                        : trMonitor('monitor.people.unavailable')}
          </span>
          {linkedZoneSummary && (
            <span
              data-testid={`wall-zone-chip-${camera.id}`}
              title={linkedZoneTitle}
              className="pointer-events-auto max-w-[13rem] truncate rounded-md border border-white/15 bg-white/5 px-2 py-0.5 text-xs font-medium text-slate-300 shrink-0"
            >
              {linkedZoneSummary}
            </span>
          )}
        </div>
        {usingLiveTransport && liveRawReady && !showLocalFallback && liveOverlayWithheldForLag && (
          <p
            data-testid={`wall-overlay-recovery-hint-${camera.id}`}
            className="min-w-0 text-xs leading-relaxed text-slate-300 break-words [overflow-wrap:anywhere]"
          >
            {trMonitor('monitor.liveHint.lagGrid')}
          </p>
        )}

        {zonesState.isBaseError && zoneContext}
        <div className="flex flex-wrap items-center justify-between gap-2 pointer-events-auto">
          <details
            data-testid={`wall-tile-details-${camera.id}`}
            onClick={(e) => e.stopPropagation()}
            className="text-xs text-slate-300 min-w-0 shrink-0 open:basis-full open:order-last"
          >
            <summary
              ref={detailsSummary}
              className="inline-flex min-h-9 items-center cursor-pointer font-medium text-sm text-slate-200 hover:text-white select-none px-3 py-1.5 rounded-lg border border-white/15 bg-white/5 hover:bg-white/15 transition-colors"
            >
              {t('ppe.common.details')}
            </summary>
            <div className="mt-2 pt-2 border-t border-white/15 space-y-2 max-h-32 overflow-y-auto overscroll-contain pr-1">
              {!zonesState.isBaseError && zoneContext}
              <div className="flex flex-wrap items-center gap-3 text-xs font-mono tabular-nums text-slate-400">
                <span>
                  {t('mf06.detail.field.cameraId')} {camera.id}
                </span>
                {!isAiWorkPaused && (
                  <span>
                    {t('ppe.wall.cadenceLabel', { cadence: isSelected ? '500ms' : '1s' })}
                  </span>
                )}
                {!isAiWorkPaused && showModelObjects && modelObjectsCount > 0 && (
                  <span className="text-sky-300 font-semibold">
                    {t('ppe.wall.rawObjectsCount', { count: modelObjectsCount })}
                  </span>
                )}
              </div>
            </div>
          </details>

          <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2 sm:ml-auto">
            <button
              type="button"
              data-testid={`focus-btn-${camera.id}`}
              aria-label={`${t(isSelected ? 'ppe.overview.selectedAria' : 'ppe.overview.selectTitle')}: ${camera.name || camera.code}`}
              aria-pressed={isSelected}
              onClick={(e) => {
                e.stopPropagation();
                onSelect(camera.id);
              }}
              className={`inline-flex min-h-9 items-center px-3 py-1.5 rounded-lg text-sm font-medium transition-colors cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white ${
                isSelected
                  ? 'border border-amber-400/40 bg-amber-400/15 font-semibold text-amber-200'
                  : 'border border-white/15 bg-transparent text-slate-300 hover:bg-white/10 hover:text-white'
              }`}
            >
              {isSelected ? t('ppe.overview.selectedAria') : t('ppe.overview.selectTitle')}
            </button>

            {onEnlarge && (
              <button
                type="button"
                data-testid={`enlarge-camera-btn-${camera.id}`}
                data-tour-anchor={
                  (isTourEnlargeAnchor ?? isSelected) ? 'monitor-enlarge' : undefined
                }
                aria-label={`${t('ppe.wall.enlargeCameraBtn')}: ${cameraActionName}`}
                onClick={(e) => {
                  e.stopPropagation();
                  onEnlarge(camera.id);
                }}
                className="inline-flex min-h-9 items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-semibold bg-white/15 text-white hover:bg-white/25 transition-colors cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
              >
                <IconMaximize className="w-4 h-4 shrink-0" />
                <span>{t('ppe.wall.enlargeCameraBtn')}</span>
              </button>
            )}

            {onOpenEvidence && (
              <button
                type="button"
                data-testid={`tile-evidence-btn-${camera.id}`}
                aria-label={`${t('ppe.common.evidence')}: ${cameraActionName}`}
                aria-haspopup="dialog"
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenEvidence(camera.id);
                }}
                className="inline-flex min-h-9 items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-semibold border border-white/15 bg-white/5 text-slate-100 hover:bg-white/15 transition-colors cursor-pointer focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white"
              >
                <IconShield className="w-4 h-4 shrink-0" />
                <span>{t('ppe.common.evidence')}</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

export interface FourSourceWallProps {
  apiUrl: string;
  client: SmartSiteManagementClient;
  token: string;
  sessionScope: string;
  credentialId: number;
  siteId: string;
  siteCode?: string;
  siteName?: string;
  selectedCameraId: string;
  onSelectCamera: (cameraId: string) => void;
  onEnlargeCamera?: (cameraId: string) => void;
  onOpenEvidence?: (cameraId: string) => void;
  cameras: CameraResponse[];
  enabled: boolean;
  isAiWorkPaused?: boolean;
  showModelObjects: boolean;
  filterClasses?: readonly string[];
  getFilterClassesForCamera?: (camera: CameraResponse) => readonly string[] | undefined;
  isApplying?: boolean;
  onTilePreviewUpdate?: (snapshot: ScopedWallSnapshot) => void;
  onTileUnmount?: (cameraId: string) => void;
}

export function FourSourceWall(props: FourSourceWallProps) {
  const {
    apiUrl,
    client,
    token,
    sessionScope,
    credentialId,
    siteId,
    siteCode,
    siteName,
    selectedCameraId,
    onSelectCamera,
    onEnlargeCamera,
    onOpenEvidence,
    cameras,
    enabled,
    isAiWorkPaused = false,
    showModelObjects,
    filterClasses,
    getFilterClassesForCamera,
    isApplying,
    onTilePreviewUpdate,
    onTileUnmount,
  } = props;
  const t = useFourSourceWallTranslate();
  const activeCameras = useMemo(() => cameras.slice(0, 4), [cameras]);

  if (activeCameras.length === 0) {
    return (
      <div
        data-testid="wall-empty-state"
        className="rounded-2xl border border-slate-200 bg-white p-8 text-center space-y-2 shadow-xs"
      >
        <p className="text-sm font-semibold text-slate-800">{t('ppe.wall.emptyTitle')}</p>
        <p className="text-xs sm:text-sm text-slate-600">{t('ppe.wall.emptyDesc')}</p>
      </div>
    );
  }

  const hasSelectedInWall = activeCameras.some((c) => c.id === selectedCameraId);
  const gridColumnsClass =
    activeCameras.length === 1 ? 'grid-cols-1 gap-4' : 'grid-cols-1 lg:grid-cols-2 gap-3.5';

  return (
    <div
      data-testid="four-source-wall-grid"
      className={`grid ${gridColumnsClass} items-stretch w-full min-w-0`}
    >
      {activeCameras.map((camera, idx) => (
        <FourSourceWallTile
          key={camera.id}
          apiUrl={apiUrl}
          client={client}
          token={token}
          sessionScope={sessionScope}
          credentialId={credentialId}
          siteId={siteId}
          siteCode={siteCode}
          siteName={siteName}
          camera={camera}
          cameraCountInGrid={activeCameras.length}
          isSelected={camera.id === selectedCameraId}
          isTourEnlargeAnchor={hasSelectedInWall ? camera.id === selectedCameraId : idx === 0}
          onSelect={onSelectCamera}
          onEnlarge={onEnlargeCamera}
          onOpenEvidence={onOpenEvidence}
          enabled={enabled && !isAiWorkPaused}
          isAiWorkPaused={isAiWorkPaused}
          showModelObjects={showModelObjects}
          filterClasses={
            getFilterClassesForCamera ? getFilterClassesForCamera(camera) : filterClasses
          }
          isApplying={Boolean(isApplying && camera.id === selectedCameraId)}
          onPreviewUpdate={onTilePreviewUpdate}
          onTileUnmount={onTileUnmount}
        />
      ))}
    </div>
  );
}
