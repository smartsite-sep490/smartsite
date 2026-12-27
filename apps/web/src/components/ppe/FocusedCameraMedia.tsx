import { PpeBoxGuide } from './PpeBoxGuide';
import { useContext, useEffect, useMemo, useState } from 'react';
import { QueryClientContext } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { type SmartSiteManagementClient } from '@smartsite/api-client';
import type { CameraResponse } from '@smartsite/contracts/management';
import { formatClockTime } from '../cameras/monitoringUtils';
import { useScopedCameraPreview } from '../cameras/useScopedCameraPreview';
import { useScopedCameraMedia } from '../cameras/useScopedCameraMedia';
import { ScopedRealtimePreviewCanvas } from '../cameras/ScopedRealtimePreviewCanvas';
import { RawCameraMediaCanvas } from '../cameras/RawCameraMediaCanvas';
import { LocalBrowserMediaPreview } from '../cameras/LocalBrowserMediaPreview';
import {
  DEFAULT_MAX_STATIC_GEOMETRY_AGE_MS,
  matchesTrackingContext,
  resolveLiveOverlayAlignment,
  forLivePlayback,
  selectLivePixels,
  zonePolygonsRevisionSignature,
} from '../cameras/liveOverlayAlignment';
import {
  SUPPLEMENTAL_POSITIVE_MODEL_OBJECT_CLASSES,
  toScopedOverlayMetadataPreview,
  type ScopedDecodedPreview,
} from '../cameras/scopedRealtimePreview';
import {
  BrowserCaptureContext,
  sameBrowserCaptureCamera,
} from '../cameras/useSessionBrowserCameraUplink';
import { IconShield } from '../icons';
import { registerFeatureCatalog } from '../../i18n/feature-catalog-registry';
import { SAFETY_NAMESPACE } from '../../i18n/runtime';
import { CameraObservationZones } from './CameraObservationZones';
import { RecentPpe } from './RecentPpe';
import { useFourSourceWallTranslate } from './four-source-wall-catalog';
import type { ScopedWallSnapshot } from './FourSourceWall';
import {
  isSafeDisplaySourceId,
  resolveMonitorTelemetryState,
  useMonitorReadabilityTranslate,
} from './monitor-readability';
import {
  buildLiveUiContinuitySnapshot,
  isSameLiveUiContinuitySource,
  isSameOpeningAwaitingAiState,
  isSameOpeningRevealState,
  isSameRetainedStaticGeometry,
  LIVE_OPENING_AWAITING_AI_LAG_GRACE_MS,
  LIVE_OPENING_REVEAL_MAX_WAIT_MS,
  quantizeLiveLagMs,
  resolveLiveUiGapBridge,
  resolveOpeningAwaitingAiState,
  resolveOpeningRevealState,
  resolveRetainedStaticGeometry,
  type LiveUiContinuitySnapshot,
  type OpeningAwaitingAiState,
  type OpeningRevealState,
  type ResolveOpeningAwaitingAiInput,
  type ResolveOpeningRevealInput,
  type RetainedStaticZoneGeometry,
  type StabilizedPeopleState,
} from './focusedLiveUiStability';
import { useCameraObservationZones } from './useCameraObservationZones';

registerFeatureCatalog({
  en: {
    'focus.context.camera': 'Camera',
    'focus.context.site': 'Site',
    'focus.ai': 'AI snapshot',
    'focus.live': 'Live source video',
    'focus.views': 'Camera view',
    'focus.loading': 'Connecting…',
    'focus.unavailable': 'This source is unavailable.',
    'focus.liveLimit':
      'Live viewing is limited. Close another live view of this camera or select AI snapshot.',
    'focus.retry': 'Retry',
    'focus.paused': 'Camera media is disabled while AI work is paused.',
  },
  vi: {
    'focus.context.camera': 'Camera',
    'focus.context.site': 'Công trường',
    'focus.ai': 'Ảnh phân tích AI',
    'focus.live': 'Video trực tiếp',
    'focus.views': 'Chế độ camera',
    'focus.loading': 'Đang kết nối…',
    'focus.unavailable': 'Nguồn này chưa khả dụng.',
    'focus.liveLimit':
      'Đang giới hạn lượt xem trực tiếp. Đóng bớt tab đang xem camera này hoặc chọn Ảnh phân tích AI.',
    'focus.retry': 'Thử lại',
    'focus.paused': 'Đang tạm dừng tác vụ AI; xem camera đã tắt.',
  },
});

interface Props {
  apiUrl: string;
  client: SmartSiteManagementClient;
  token: string;
  sessionScope: string;
  siteId: string;
  siteCode?: string;
  siteName?: string;
  camera: CameraResponse;
  aiPaused: boolean;
  observationMode?: 'ppe' | 'zone';
  showModelObjects?: boolean;
  onToggleModelObjects?: () => void;
  onExitFocus?: () => void;
  onOpenEvidence?: () => void;
  onTransportChoice?: () => void;
  onAiSnapshotUpdate?: (snapshot: ScopedWallSnapshot, isRawMode: boolean) => void;
}

function FocusedCameraZoneContext({
  apiUrl,
  client,
  token,
  sessionScope,
  siteId,
  siteCode,
  siteName,
  camera,
  onErrorStatusChange,
}: {
  apiUrl: string;
  client: SmartSiteManagementClient;
  token: string;
  sessionScope: string;
  siteId: string;
  siteCode?: string;
  siteName?: string;
  camera: CameraResponse;
  onErrorStatusChange: (errorStatus: number | null) => void;
}) {
  const zonesState = useCameraObservationZones({
    apiUrl,
    client,
    token,
    sessionScope,
    credentialId: 1,
    siteId,
    cameraId: camera.id,
    configurationVersion: camera.configurationVersion,
  });

  useEffect(() => {
    onErrorStatusChange(zonesState.errorStatus);
  }, [zonesState.errorStatus, onErrorStatusChange]);

  return (
    <div data-testid="focused-zone-context" className="min-w-0 max-w-full">
      <CameraObservationZones
        siteCode={siteCode}
        siteName={siteName}
        cameraId={camera.id}
        cameraCode={camera.code ?? ''}
        cameraName={camera.name ?? ''}
        isSelected={false}
        zonesState={zonesState}
        showCameraAndSiteRows={false}
        maxInlineZones={2}
      />
    </div>
  );
}

function useOpeningRevealGate(input: Omit<ResolveOpeningRevealInput, 'previous'>): {
  holdOpeningReveal: boolean;
  sessionId: string | null;
} {
  const [openingReveal, setOpeningReveal] = useState<OpeningRevealState | null>(null);
  const resolution = resolveOpeningRevealState({
    ...input,
    previous: openingReveal,
  });

  if (!isSameOpeningRevealState(openingReveal, resolution.state)) {
    setOpeningReveal(resolution.state);
  }

  const waitScopeKey =
    resolution.state &&
    resolution.state.waiting &&
    !resolution.state.revealed &&
    !resolution.state.timedOut
      ? resolution.state.scopeKey
      : null;

  useEffect(() => {
    if (!waitScopeKey) return;
    const timer = window.setTimeout(() => {
      setOpeningReveal((prev) =>
        prev && prev.scopeKey === waitScopeKey && prev.waiting && !prev.revealed
          ? { ...prev, timedOut: true }
          : prev,
      );
    }, LIVE_OPENING_REVEAL_MAX_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [waitScopeKey]);

  return {
    holdOpeningReveal: resolution.holdOpeningReveal,
    sessionId: resolution.state?.sessionId ?? null,
  };
}

function useOpeningAwaitingAiHold(
  input: Omit<ResolveOpeningAwaitingAiInput, 'previous'>,
): boolean {
  const [openingAwaitingAi, setOpeningAwaitingAi] = useState<OpeningAwaitingAiState | null>(null);
  const resolution = resolveOpeningAwaitingAiState({
    ...input,
    previous: openingAwaitingAi,
  });

  if (!isSameOpeningAwaitingAiState(openingAwaitingAi, resolution.state)) {
    setOpeningAwaitingAi(resolution.state);
  }

  const target =
    resolution.state &&
    !resolution.state.matched &&
    !resolution.state.lagGraceExpired &&
    resolution.state.lagStartedCapturedMs !== null
      ? resolution.state
      : null;

  useEffect(() => {
    if (!target) return;
    const timer = window.setTimeout(() => {
      setOpeningAwaitingAi((prev) =>
        prev === target ? { ...prev, lagGraceExpired: true } : prev,
      );
    }, LIVE_OPENING_AWAITING_AI_LAG_GRACE_MS);
    return () => window.clearTimeout(timer);
  }, [target]);

  return resolution.holdAwaitingAi;
}

/** Mounted with a camera/credential key: only the selected transport can request media. */
export function FocusedCameraMedia({
  camera,
  aiPaused,
  observationMode = 'ppe',
  showModelObjects,
  onToggleModelObjects,
  siteCode,
  siteName,
  onExitFocus,
  onOpenEvidence,
  onTransportChoice,
  onAiSnapshotUpdate,
  ...scope
}: Props) {
  const { t } = useTranslation(SAFETY_NAMESPACE);
  const tWall = useFourSourceWallTranslate();
  const trMonitor = useMonitorReadabilityTranslate();
  const queryClient = useContext(QueryClientContext);
  const browserCapture = useContext(BrowserCaptureContext);
  const canLoadZones = Boolean(
    queryClient && typeof scope.client?.getCameraObservationZones === 'function',
  );
  const [zonesErrorStatus, setZonesErrorStatus] = useState<number | null>(null);
  const [mode, setMode] = useState<'live' | 'ai'>('live');
  const [liveContinuity, setLiveContinuity] = useState<LiveUiContinuitySnapshot | null>(null);
  const [retainedStaticGeometry, setRetainedStaticGeometry] =
    useState<RetainedStaticZoneGeometry | null>(null);
  const [committedStageScopeKey, setCommittedStageScopeKey] = useState<string | null>(null);
  const [recentPpeSlotScopeKey, setRecentPpeSlotScopeKey] = useState<string | null>(null);
  const [internalShowModelObjects, setInternalShowModelObjects] = useState(false);
  const effectiveShowModelObjects = showModelObjects ?? internalShowModelObjects;
  const handleToggleModelObjects =
    onToggleModelObjects ?? (() => setInternalShowModelObjects((prev) => !prev));
  const showSupplementalObjectsOverlay = observationMode === 'ppe' && effectiveShowModelObjects;
  const options = { ...scope, cameraId: camera.id, cameraExternalId: camera.externalId };

  // Capturing-browser native MediaStream is ONLY a labeled fallback while waiting for
  // server raw + AI metadata or when no AI live stream is available. Never paint AI boxes
  // onto native <video>; switch automatically to RawCameraMediaCanvas once matched live AI arrives.
  const isSameBrowserCaptureUploading = Boolean(
    !aiPaused &&
    mode === 'live' &&
    browserCapture &&
    sameBrowserCaptureCamera(browserCapture.target, {
      apiUrl: scope.apiUrl,
      token: scope.token,
      siteId: scope.siteId,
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

  // Optional legacy AI snapshot inspection stays separate; default Live mode consumes
  // multiplexed raw media + pixel-free overlay-metadata without redundant GET /preview polling.
  const snapshot = useScopedCameraPreview({
    ...options,
    enabled: !aiPaused && mode === 'ai',
  });
  // Both capturing browsers and remote viewers subscribe to the live AI multiplexed stream.
  const transport = useScopedCameraMedia({
    ...options,
    enabled: !aiPaused && mode === 'live',
    isLive: mode === 'live',
    overlayMetadataVersion: 2,
    livePlayback: true,
    startupUplinkReady,
  });
  const raw = forLivePlayback(transport);
  const current = mode === 'ai' ? snapshot : raw;
  const effectiveErrorStatus =
    current.errorStatus === 401 || zonesErrorStatus === 401 ? 401 : (current.errorStatus ?? null);
  const denied = [401, 403, 404].includes(effectiveErrorStatus ?? 0);

  const matchedPresentation = raw.matchedPresentation ?? null;
  const isPresentationLatched = Boolean(raw.hasMatchedPresentation);
  const presentationOverlayMetadata = matchedPresentation?.overlayMetadata ?? raw.overlayMetadata;
  const liveOverlayFrame = useMemo(
    () =>
      presentationOverlayMetadata
        ? toScopedOverlayMetadataPreview(presentationOverlayMetadata)
        : null,
    [presentationOverlayMetadata],
  );
  const presentationImage = matchedPresentation?.image ?? raw.image;
  const presentationFrame = matchedPresentation?.frame ?? raw.frame;
  const overlayAlignment = useMemo(
    () =>
      resolveLiveOverlayAlignment({
        aiPaused,
        observationMode,
        expectedCameraExternalId: camera.externalId,
        rawStatus: raw.status,
        rawImage: presentationImage,
        rawFrame: presentationFrame,
        preview: null,
        overlayMetadata: liveOverlayFrame,
        candidatePreviews: matchedPresentation && liveOverlayFrame ? [liveOverlayFrame] : [],
        previewSourceKind: liveOverlayFrame ? 'LIVE' : null,
        previewStatus: liveOverlayFrame
          ? 'LIVE'
          : raw.status === 'CONNECTING'
            ? 'CONNECTING'
            : 'UNAVAILABLE',
        previewErrorStatus: effectiveErrorStatus,
        previewIsLoading: raw.status === 'CONNECTING',
        maxMovingLagMs: 0,
        maxPreviewAheadMs: 0,
        allowApproximate: false,
        forbidMovingOverlay: !matchedPresentation,
        geometryRevisionStale: zonesErrorStatus === 409,
      }),
    [
      aiPaused,
      observationMode,
      camera.externalId,
      raw.status,
      presentationImage,
      presentationFrame,
      liveOverlayFrame,
      matchedPresentation,
      effectiveErrorStatus,
      zonesErrorStatus,
    ],
  );
  const hasAlignedLiveOverlay =
    !aiPaused && mode === 'live' && overlayAlignment.status === 'ALIGNED_EXACT';
  const pixels = selectLivePixels(raw, camera.externalId, overlayAlignment, hasAlignedLiveOverlay);
  const rawDisplayLiveImage = pixels?.image ?? null;
  const rawDisplayLiveFrame = pixels?.frame ?? null;
  const rawDisplayReady = !aiPaused && mode === 'live' && Boolean(rawDisplayLiveImage);
  const rawHasAiMultiplexed = Boolean(
    rawDisplayReady &&
    (hasAlignedLiveOverlay ||
      overlayAlignment.staticGeometry !== null ||
      (observationMode === 'zone' &&
        retainedStaticGeometry !== null &&
        overlayAlignment.status === 'UNAVAILABLE') ||
      overlayAlignment.status === 'STALE_TIME_ALIGNMENT' ||
      overlayAlignment.status === 'PREVIEW_AHEAD_OF_RAW'),
  );
  const rawUnavailable =
    raw.status === 'HALTED' || raw.status === 'UNAVAILABLE' || raw.status === 'STALLED';
  const showLocalFallback = Boolean(
    !aiPaused &&
    mode === 'live' &&
    localBrowserStream &&
    !denied &&
    effectiveErrorStatus !== 429 &&
    !rawHasAiMultiplexed &&
    !isPresentationLatched,
  );
  const stageScopeKey = JSON.stringify([
    scope.apiUrl,
    scope.sessionScope,
    scope.siteId,
    camera.id,
    observationMode,
    mode,
  ]);
  const { holdOpeningReveal, sessionId: openingRevealSessionId } = useOpeningRevealGate({
    scopeKey: stageScopeKey,
    mode,
    aiPaused,
    denied,
    // Never replace a publishing browser's preview with a connecting screen.
    showLocalFallback: showLocalFallback || Boolean(localBrowserStream),
    hasExactAlignment: hasAlignedLiveOverlay,
    effectiveErrorStatus,
    zonesErrorStatus,
    rawStatus: raw.status,
    rawError: raw.error,
    hasLivePixelFrame: Boolean(rawDisplayLiveImage && rawDisplayLiveFrame),
    frameSessionId: rawDisplayLiveFrame?.sessionId,
    frameSequenceNumber: rawDisplayLiveFrame?.sequenceNumber,
    committedFrameRemainingTtlMs: raw.committedFrameRemainingTtlMs,
  });
  const displayLiveImage = holdOpeningReveal ? null : rawDisplayLiveImage;
  const displayLiveFrame = holdOpeningReveal ? null : rawDisplayLiveFrame;
  const rawReady = !aiPaused && mode === 'live' && Boolean(displayLiveImage);
  const summaryPacket =
    hasAlignedLiveOverlay &&
    matchedPresentation?.overlayMetadata.overlayStage === 'TRACKED_ANALYSIS'
      ? matchedPresentation.overlayMetadata
      : raw.trackedOverlayMetadata;
  const hasVisibleAlignedLiveOverlay =
    hasAlignedLiveOverlay && !showLocalFallback && !holdOpeningReveal;
  const recentPacket =
    hasVisibleAlignedLiveOverlay &&
    zonesErrorStatus !== 409 &&
    observationMode === 'ppe' &&
    mode === 'live' &&
    !aiPaused &&
    !denied &&
    !showLocalFallback &&
    raw.status === 'LIVE' &&
    summaryPacket &&
    summaryPacket.cameraExternalId === camera.externalId &&
    summaryPacket.sessionId === displayLiveFrame?.sessionId &&
    overlayAlignment.overlay &&
    matchesTrackingContext(summaryPacket, overlayAlignment.overlay) &&
    summaryPacket.overlayStage === 'TRACKED_ANALYSIS'
      ? summaryPacket
      : null;
  const pending =
    mode === 'ai'
      ? snapshot.isLoading
      : !showLocalFallback &&
        (holdOpeningReveal ||
          raw.status === 'CONNECTING' ||
          (isPresentationLatched && !rawReady && raw.status === 'LIVE'));
  const present =
    !aiPaused &&
    (mode === 'ai' ? !!snapshot.preview : showLocalFallback || Boolean(displayLiveImage));
  const liveOverlayWithheldForLag =
    !aiPaused &&
    mode === 'live' &&
    !showLocalFallback &&
    rawReady &&
    ((overlayAlignment.status === 'STALE_TIME_ALIGNMENT' &&
      (overlayAlignment.timeDeltaMs ?? 0) > 0) ||
      overlayAlignment.status === 'PREVIEW_AHEAD_OF_RAW');
  const liveAlignedPreview = useMemo<ScopedDecodedPreview | null>(() => {
    const matchedOverlay =
      overlayAlignment.status === 'ALIGNED_EXACT' ? overlayAlignment.overlay : null;
    if (!hasVisibleAlignedLiveOverlay || !rawDisplayLiveImage || !matchedOverlay) return null;
    if (matchedOverlay.overlayStage === 'PRELIMINARY_OBJECT_PREVIEW') {
      const tracked = raw.trackedPresentation;
      if (!tracked || !matchesTrackingContext(tracked.overlayMetadata, matchedOverlay)) return null;
      // Evidence keeps its original analyzed pixels; it is never painted over newer live video.
      return {
        image: tracked.image,
        frame: {
          ...toScopedOverlayMetadataPreview(tracked.overlayMetadata),
          imageDataUrl: tracked.frame.imageDataUrl,
        },
      };
    }
    return {
      image: rawDisplayLiveImage,
      frame: {
        cameraExternalId: matchedOverlay.cameraExternalId,
        sessionId: matchedOverlay.sessionId,
        sequenceNumber: matchedOverlay.sequenceNumber,
        capturedAt: matchedOverlay.capturedAt,
        width: matchedOverlay.width,
        height: matchedOverlay.height,
        imageDataUrl: rawDisplayLiveFrame?.imageDataUrl ?? '',
        zoneAnchor: matchedOverlay.zoneAnchor,
        zonePolygons: matchedOverlay.zonePolygons,
        detections: [...matchedOverlay.detections],
        zoneDetections: [...matchedOverlay.zoneDetections],
        ...(matchedOverlay.modelObjects ? { modelObjects: matchedOverlay.modelObjects } : {}),
      },
    };
  }, [
    hasVisibleAlignedLiveOverlay,
    rawDisplayLiveImage,
    rawDisplayLiveFrame?.imageDataUrl,
    overlayAlignment,
    raw.trackedPresentation,
  ]);

  const aiStatus =
    mode !== 'ai'
      ? present
        ? 'LIVE'
        : pending
          ? 'CONNECTING'
          : 'UNAVAILABLE'
      : (snapshot.status ??
        (snapshot.isLoading ? 'CONNECTING' : snapshot.preview ? 'LIVE' : 'UNAVAILABLE'));
  const displayedAiPreview = !aiPaused
    ? mode === 'ai'
      ? (snapshot.preview ?? null)
      : liveAlignedPreview
    : null;
  const displayedAiSourceKind = !aiPaused
    ? mode === 'ai'
      ? (snapshot.sourceKind ?? null)
      : hasVisibleAlignedLiveOverlay
        ? (matchedPresentation?.overlayMetadata.sourceKind ??
          raw.overlayMetadata?.sourceKind ??
          'LIVE')
        : null
    : null;
  const displayedAiCapturedAt = !aiPaused
    ? mode === 'ai'
      ? (snapshot.capturedAt ?? snapshot.preview?.frame?.capturedAt ?? null)
      : hasVisibleAlignedLiveOverlay
        ? (liveAlignedPreview?.frame.capturedAt ?? null)
        : null
    : null;
  const isPreliminaryPresentation =
    hasVisibleAlignedLiveOverlay &&
    overlayAlignment.overlay?.overlayStage === 'PRELIMINARY_OBJECT_PREVIEW';
  // Use the same analyzed pixels as the evidence viewer. The latest metadata
  // can already belong to a later frame, or have no matching image at all.
  const hasTrackedLiveAnalysis = liveAlignedPreview !== null;
  const detectionsCount =
    mode === 'ai'
      ? (snapshot.preview?.frame?.detections?.length ?? 0)
      : (liveAlignedPreview?.frame.detections.length ?? 0);
  const isNonSnapshotMode = !aiPaused && mode !== 'ai';
  const isRawWithoutAi = !aiPaused && mode === 'live' && !hasVisibleAlignedLiveOverlay;
  const telemetry = resolveMonitorTelemetryState({
    isAiPaused: aiPaused,
    hasActiveAiPreview: (mode === 'ai' && Boolean(snapshot.preview)) || hasTrackedLiveAnalysis,
    detectionsCount,
    status: pending ? 'CONNECTING' : aiStatus,
    errorStatus: effectiveErrorStatus,
    isRawTransport: isRawWithoutAi,
    hasActiveRawMedia: present,
  });

  useEffect(() => {
    if (!onAiSnapshotUpdate) return;
    onAiSnapshotUpdate(
      {
        scope: {
          apiUrl: scope.apiUrl,
          credentialId: 1,
          sessionScope: scope.sessionScope,
          siteId: scope.siteId,
          cameraId: camera.id,
          client: scope.client,
          token: scope.token,
        },
        preview: displayedAiPreview,
        status: aiPaused ? 'UNAVAILABLE' : pending ? 'CONNECTING' : aiStatus,
        sourceKind: displayedAiSourceKind,
        capturedAt: displayedAiCapturedAt,
        errorStatus: effectiveErrorStatus,
        receivedAt: Date.now(),
      },
      isRawWithoutAi,
    );
  }, [
    scope.apiUrl,
    scope.sessionScope,
    scope.siteId,
    scope.client,
    scope.token,
    camera.id,
    aiPaused,
    mode,
    isRawWithoutAi,
    pending,
    aiStatus,
    displayedAiPreview,
    displayedAiSourceKind,
    displayedAiCapturedAt,
    effectiveErrorStatus,
    onAiSnapshotUpdate,
  ]);

  const capturedIso =
    mode === 'ai'
      ? (snapshot.capturedAt ?? snapshot.preview?.frame?.capturedAt ?? null)
      : showLocalFallback
        ? (browserCapture?.controller.lastAcceptedAt ?? null)
        : (displayLiveFrame?.capturedAt ?? null);
  const parsedCaptured = capturedIso ? new Date(capturedIso) : null;
  const formattedTime =
    parsedCaptured && !Number.isNaN(parsedCaptured.getTime())
      ? formatClockTime(parsedCaptured)
      : null;

  const waitingForFreshLiveFrame =
    !denied &&
    mode === 'live' &&
    effectiveErrorStatus !== 429 &&
    (raw.status === 'STALLED' ||
      raw.error === 'Camera connection did not supply a fresh video frame.');
  const unavailableMessageKey = denied
    ? 'focus.unavailableDenied'
    : mode === 'ai'
      ? 'focus.unavailableAi'
      : waitingForFreshLiveFrame
        ? 'focus.waitingFreshSource'
        : 'focus.unavailableSource';
  const retryDisabled =
    effectiveErrorStatus === 429 || (mode === 'ai' && Boolean(snapshot.isPolling));

  const cameraActionName = camera.name
    ? camera.code && camera.code !== camera.name
      ? `${camera.name} (${camera.code})`
      : camera.name
    : camera.code;

  const trackingPending = isPreliminaryPresentation && !hasTrackedLiveAnalysis;
  const hasExplicitTrackingContextMismatch = Boolean(
    isPreliminaryPresentation &&
      raw.trackedPresentation &&
      overlayAlignment.overlay &&
      !matchesTrackingContext(raw.trackedPresentation.overlayMetadata, overlayAlignment.overlay),
  );
  const liveContinuityBaseScopeKey = JSON.stringify([
    scope.apiUrl,
    scope.sessionScope,
    scope.siteId,
    camera.id,
    camera.externalId,
    observationMode,
    mode,
  ]);
  const liveContinuityScopeKey = JSON.stringify([
    scope.apiUrl,
    scope.sessionScope,
    scope.siteId,
    camera.id,
    camera.externalId,
    observationMode,
    mode,
    displayLiveFrame?.sessionId ?? '',
    displayLiveFrame?.width ?? 0,
    displayLiveFrame?.height ?? 0,
  ]);
  const nextCommittedStageScopeKey =
    present && !aiPaused && !denied
      ? stageScopeKey
      : aiPaused || denied || (committedStageScopeKey !== null && committedStageScopeKey !== stageScopeKey)
        ? null
        : committedStageScopeKey;

  if (nextCommittedStageScopeKey !== committedStageScopeKey) {
    setCommittedStageScopeKey(nextCommittedStageScopeKey);
  }

  const hasCommittedStage = nextCommittedStageScopeKey === stageScopeKey;
  const staticGeometryResolution = resolveRetainedStaticGeometry({
    previous: retainedStaticGeometry,
    scopeKey: liveContinuityScopeKey,
    observationMode,
    mode,
    aiPaused,
    showLocalFallback,
    effectiveErrorStatus,
    zonesErrorStatus,
    rawStatus: raw.status,
    present,
    rawReady,
    expectedCameraExternalId: camera.externalId,
    frameCameraExternalId: displayLiveFrame?.cameraExternalId,
    frameCapturedAt: displayLiveFrame?.capturedAt,
    overlayCapturedAt: presentationOverlayMetadata?.capturedAt,
    overlayAlignment,
  });
  const effectiveStaticGeometry =
    overlayAlignment.staticGeometry ?? staticGeometryResolution.retained?.geometry ?? null;

  if (!isSameRetainedStaticGeometry(retainedStaticGeometry, staticGeometryResolution.retained)) {
    setRetainedStaticGeometry(staticGeometryResolution.retained);
  }

  const bridgingStaticGeometry = staticGeometryResolution.isBridging
    ? staticGeometryResolution.retained
    : null;
  const bridgingStaticFrameCapturedMs =
    bridgingStaticGeometry && displayLiveFrame?.capturedAt
      ? Date.parse(displayLiveFrame.capturedAt)
      : NaN;
  const bridgingStaticRemainingMs = bridgingStaticGeometry
    ? Math.max(
        0,
        DEFAULT_MAX_STATIC_GEOMETRY_AGE_MS -
          (Number.isFinite(bridgingStaticFrameCapturedMs)
            ? Math.max(0, bridgingStaticFrameCapturedMs - bridgingStaticGeometry.capturedMs)
            : 0),
      )
    : null;

  useEffect(() => {
    if (!bridgingStaticGeometry || bridgingStaticRemainingMs === null) return;
    const timer = window.setTimeout(() => {
      setRetainedStaticGeometry((prev) => (prev === bridgingStaticGeometry ? null : prev));
    }, bridgingStaticRemainingMs);
    return () => window.clearTimeout(timer);
  }, [bridgingStaticGeometry, bridgingStaticRemainingMs]);

  const alignedGeometrySignature =
    hasVisibleAlignedLiveOverlay && overlayAlignment.status === 'ALIGNED_EXACT'
      ? zonePolygonsRevisionSignature(overlayAlignment.overlay.zonePolygons)
      : '';
  const alignedPeopleState: StabilizedPeopleState | null =
    telemetry.peopleState.kind === 'ACTIVE_COUNT' ||
    telemetry.peopleState.kind === 'ZERO_CLEAR_FRAME'
      ? telemetry.peopleState
      : null;
  const preliminaryAwaitingTracked = Boolean(
    hasVisibleAlignedLiveOverlay &&
      trackingPending &&
      !hasExplicitTrackingContextMismatch &&
      liveContinuity?.kind === 'SYNCED',
  );
  const preliminaryBridge = preliminaryAwaitingTracked
    ? resolveLiveUiGapBridge({
        snapshot: liveContinuity,
        baseScopeKey: liveContinuityBaseScopeKey,
        scopeKey: liveContinuityScopeKey,
        mode,
        aiPaused,
        showLocalFallback,
        effectiveErrorStatus,
        rawError: raw.error,
        zonesErrorStatus,
        rawStatus: raw.status,
        present,
        rawReady,
        hasCommittedStage,
        isPresentationLatched,
        expectedCameraExternalId: camera.externalId,
        frameCameraExternalId: displayLiveFrame?.cameraExternalId,
        frameCapturedAt: displayLiveFrame?.capturedAt,
        overlayAlignment,
        preliminaryAwaitingTracked: true,
      })
    : null;
  const canRecordLiveContinuity = Boolean(
    hasVisibleAlignedLiveOverlay &&
      !preliminaryBridge &&
      mode === 'live' &&
      !aiPaused &&
      !showLocalFallback &&
      effectiveErrorStatus === null &&
      zonesErrorStatus !== 409 &&
      raw.status === 'LIVE' &&
      present &&
      rawReady &&
      displayLiveFrame?.sessionId &&
      displayLiveFrame.cameraExternalId === camera.externalId &&
      (trackingPending || alignedPeopleState !== null),
  );
  const nonAlignedBridge = !hasVisibleAlignedLiveOverlay
    ? resolveLiveUiGapBridge({
        snapshot: liveContinuity,
        baseScopeKey: liveContinuityBaseScopeKey,
        scopeKey: liveContinuityScopeKey,
        mode,
        aiPaused,
        showLocalFallback,
        effectiveErrorStatus,
        rawError: raw.error,
        zonesErrorStatus,
        rawStatus: raw.status,
        present,
        rawReady,
        hasCommittedStage,
        isPresentationLatched,
        expectedCameraExternalId: camera.externalId,
        frameCameraExternalId: displayLiveFrame?.cameraExternalId,
        frameCapturedAt: displayLiveFrame?.capturedAt,
        overlayAlignment,
      })
    : null;
  const activeBridge = preliminaryBridge ?? nonAlignedBridge;
  const nextLiveContinuity: LiveUiContinuitySnapshot | null =
    canRecordLiveContinuity && displayLiveFrame
      ? buildLiveUiContinuitySnapshot({
          baseScopeKey: liveContinuityBaseScopeKey,
          scopeKey: liveContinuityScopeKey,
          sequenceNumber: displayLiveFrame.sequenceNumber,
          capturedAt: displayLiveFrame.capturedAt,
          geometrySignature: alignedGeometrySignature,
          trackingPending,
          isPreliminaryWithTracked: isPreliminaryPresentation && hasTrackedLiveAnalysis,
          peopleState: alignedPeopleState,
        })
      : (activeBridge?.snapshot ?? null);

  if (!isSameLiveUiContinuitySource(liveContinuity, nextLiveContinuity)) {
    setLiveContinuity(nextLiveContinuity);
  }

  const gapBridge = activeBridge?.snapshot ?? null;
  const activeBridgeGraceMs = activeBridge?.graceMs ?? null;
  const stalledRebufferActive = activeBridge?.reason === 'STALLED_REBUFFER';
  const hasVisibleRecentPpeRow = Boolean(
    recentPacket &&
      recentPacket.detections.some(
        (person) =>
          person.trackId != null &&
          ((person.confirmedMissingItems?.length ?? 0) > 0 ||
            Object.values(person.ppeStatus ?? {}).some(
              (status) => status === 'MISSING' || status === 'PRESENT',
            )),
      ),
  );
  const nextRecentPpeSlotScopeKey = hasVisibleRecentPpeRow
    ? liveContinuityBaseScopeKey
    : gapBridge !== null && recentPpeSlotScopeKey === liveContinuityBaseScopeKey
      ? recentPpeSlotScopeKey
      : null;

  if (nextRecentPpeSlotScopeKey !== recentPpeSlotScopeKey) {
    setRecentPpeSlotScopeKey(nextRecentPpeSlotScopeKey);
  }

  const keepRecentPpeSpacer =
    !recentPacket &&
    observationMode === 'ppe' &&
    mode === 'live' &&
    !aiPaused &&
    !denied &&
    gapBridge !== null &&
    nextRecentPpeSlotScopeKey === liveContinuityBaseScopeKey;

  useEffect(() => {
    if (!gapBridge || activeBridgeGraceMs === null) return;
    const timer = window.setTimeout(() => {
      setLiveContinuity((prev) => (prev === gapBridge ? null : prev));
    }, activeBridgeGraceMs);
    return () => window.clearTimeout(timer);
  }, [gapBridge, activeBridgeGraceMs]);

  const holdOpeningAwaitingAi = useOpeningAwaitingAiHold({
    scopeKey: liveContinuityScopeKey,
    mode,
    aiPaused,
    showLocalFallback,
    effectiveErrorStatus,
    zonesErrorStatus,
    rawStatus: raw.status,
    present,
    rawReady,
    hasVisibleAlignedLiveOverlay,
    isPresentationLatched,
    deferredOpener: Boolean(
      displayLiveFrame && openingRevealSessionId === displayLiveFrame.sessionId,
    ),
    liveOverlayWithheldForLag,
    frameCapturedAt: displayLiveFrame?.capturedAt,
  });

  const effectiveLiveOverlayWithheldForLag = liveOverlayWithheldForLag && !holdOpeningAwaitingAi;

  const keepSteadyStageHeight =
    present ||
    (hasCommittedStage &&
      mode === 'live' &&
      !aiPaused &&
      !denied &&
      effectiveErrorStatus === null &&
      (pending || waitingForFreshLiveFrame));

  const effectiveAlignedUi = hasVisibleAlignedLiveOverlay || gapBridge !== null;
  const effectiveTrackingPending =
    gapBridge !== null
      ? gapBridge.kind === 'TRACKING_PENDING'
      : hasVisibleAlignedLiveOverlay
        ? trackingPending
        : false;
  const effectivePeopleState =
    gapBridge?.kind === 'SYNCED'
      ? gapBridge.peopleState
      : hasVisibleAlignedLiveOverlay
        ? telemetry.peopleState
        : telemetry.peopleState;
  const effectiveLiveChromePresent = present || stalledRebufferActive;
  const showLiveLatestAnalysisPrefix =
    mode === 'live' &&
    effectiveAlignedUi &&
    !effectiveTrackingPending &&
    (effectivePeopleState.kind === 'ACTIVE_COUNT' ||
      effectivePeopleState.kind === 'ZERO_CLEAR_FRAME');
  const effectiveActiveRawWithoutAi =
    !aiPaused && mode === 'live' && !effectiveAlignedUi && present;

  const isLiveBadge =
    !effectiveTrackingPending &&
    !aiPaused &&
    effectiveLiveChromePresent &&
    ((mode === 'ai' && snapshot.sourceKind !== 'REPLAY') || effectiveAlignedUi);
  const isReplayBadge =
    !aiPaused && !isNonSnapshotMode && present && snapshot.sourceKind === 'REPLAY';

  const liveSourceStateLabel = showLocalFallback
    ? rawUnavailable
      ? trMonitor('monitor.state.liveLocalNoAi')
      : trMonitor('monitor.state.liveLocalCamera')
    : effectiveAlignedUi
      ? trMonitor(
          effectiveTrackingPending ? 'monitor.state.trackingPending' : 'monitor.state.liveMonitoring',
        )
      : rawReady && overlayAlignment.status === 'STALE_GEOMETRY_REVISION'
        ? trMonitor('monitor.state.refreshZones')
        : effectiveLiveOverlayWithheldForLag
          ? trMonitor('monitor.state.liveOverlayPausedLag')
          : trMonitor('monitor.state.livePendingAi');

  const liveHintText = aiPaused
    ? null
    : showLocalFallback
      ? trMonitor('monitor.liveHint.local')
      : effectiveAlignedUi
        ? effectiveTrackingPending
          ? trMonitor('monitor.liveHint.preliminary')
          : trMonitor('monitor.liveHint.monitoring')
        : rawReady && overlayAlignment.status === 'STALE_GEOMETRY_REVISION'
          ? trMonitor('monitor.liveHint.refreshZones')
          : effectiveLiveOverlayWithheldForLag
            ? trMonitor('monitor.liveHint.lag')
            : present
              ? trMonitor('monitor.liveHint.pending')
              : pending
                ? trMonitor('monitor.liveHint.connecting')
                : denied
                  ? trMonitor('monitor.state.accessRestrictedHint')
                  : effectiveErrorStatus === 429
                    ? tWall('ppe.viewport.snapshotCooldown429')
                    : waitingForFreshLiveFrame
                      ? trMonitor('monitor.liveHint.waitingFresh')
                      : trMonitor('monitor.liveHint.unavailable');

  return (
    <section className="flex min-w-0 flex-col overflow-hidden rounded-xl border border-slate-800/90 bg-[#090E1A] text-white shadow-sm">
      <header
        data-testid="focused-camera-metadata"
        className="flex min-h-[3.25rem] min-w-0 flex-wrap items-center justify-between gap-2 border-b border-white/10 bg-[#090E1A] px-3.5 py-2"
      >
        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
          <h2
            title={cameraActionName}
            className="min-w-0 max-w-full text-sm sm:text-[15px] font-semibold tracking-tight text-white break-words [overflow-wrap:anywhere]"
          >
            {camera.name || camera.code}
          </h2>
          <span
            data-testid="focused-source-state"
            className={`inline-flex max-w-full items-center gap-1.5 text-xs font-semibold whitespace-normal break-words [overflow-wrap:anywhere] ${
              isLiveBadge
                ? 'text-emerald-300'
                : aiPaused ||
                    effectiveActiveRawWithoutAi ||
                    isReplayBadge ||
                    effectiveTrackingPending
                  ? 'text-amber-200'
                  : pending
                    ? 'text-slate-200'
                    : 'text-rose-200'
            }`}
          >
            <span
              className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                isLiveBadge
                  ? 'bg-emerald-400'
                  : isReplayBadge ||
                      aiPaused ||
                      effectiveActiveRawWithoutAi ||
                      effectiveTrackingPending
                    ? 'bg-amber-400'
                    : pending
                      ? 'bg-slate-400'
                      : 'bg-rose-400'
              }`}
            />
            <span>
              {aiPaused
                ? trMonitor('monitor.state.aiPaused')
                : isNonSnapshotMode && effectiveLiveChromePresent
                  ? liveSourceStateLabel
                  : present
                    ? snapshot.sourceKind === 'REPLAY'
                      ? tWall('ppe.wall.sourceReplay')
                      : tWall('ppe.wall.sourceLive')
                    : pending
                      ? tWall('ppe.wall.sourceConnecting')
                      : telemetry.failureKind === 'ACCESS_RESTRICTED'
                        ? trMonitor('monitor.state.accessRestricted')
                        : telemetry.failureKind === 'CAMERA_UNAVAILABLE' || isNonSnapshotMode
                          ? trMonitor('monitor.state.cameraUnavailable')
                          : trMonitor('monitor.state.aiUnavailable')}
            </span>
          </span>
          {formattedTime && (
            <span className="font-mono text-xs font-medium tabular-nums text-slate-400">
              {formattedTime}
            </span>
          )}
        </div>

        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5">
          <div
            role="group"
            aria-label={t('focus.views')}
            className="inline-flex min-w-0 max-w-full flex-wrap items-center gap-0.5 rounded-lg border border-white/15 bg-slate-900/90 p-0.5"
          >
            {(['live', 'ai'] as const).map((view) => (
              <button
                key={view}
                type="button"
                aria-pressed={mode === view}
                className="inline-flex min-h-8 min-w-0 max-w-full items-center rounded-md border border-transparent px-2.5 py-1 text-xs font-medium text-slate-300 whitespace-normal sm:whitespace-nowrap text-left break-words [overflow-wrap:anywhere] transition-colors hover:bg-white/10 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white aria-pressed:border-white aria-pressed:bg-white aria-pressed:font-semibold aria-pressed:text-slate-950 cursor-pointer"
                onClick={() => {
                  onTransportChoice?.();
                  setMode(view);
                }}
              >
                {t(`focus.${view}`)}
              </button>
            ))}
          </div>
          {observationMode === 'ppe' && (
            <button
              type="button"
              data-testid="focused-supplemental-objects-toggle"
              aria-pressed={effectiveShowModelObjects}
              title={t('ppeBoxes.title')}
              aria-label={`${t('ppeBoxes.label')} — ${t('ppeBoxes.title')}`}
              onClick={handleToggleModelObjects}
              className="inline-flex min-h-8 min-w-0 max-w-full items-center gap-1.5 rounded-lg border border-white/15 bg-white/5 px-2.5 py-1 text-xs font-medium text-slate-200 whitespace-normal sm:whitespace-nowrap text-left break-words [overflow-wrap:anywhere] transition-colors hover:bg-white/15 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white aria-pressed:border-sky-400/70 aria-pressed:bg-sky-500/20 aria-pressed:font-semibold aria-pressed:text-sky-100 cursor-pointer"
            >
              <span
                aria-hidden="true"
                className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                  effectiveShowModelObjects ? 'bg-sky-400' : 'bg-slate-500'
                }`}
              />
              <span>{t('ppeBoxes.label')}</span>
            </button>
          )}
          {onOpenEvidence && (
            <button
              type="button"
              data-testid="focused-evidence-btn"
              aria-label={`${tWall('ppe.common.evidence')}: ${cameraActionName}`}
              aria-haspopup="dialog"
              onClick={onOpenEvidence}
              className="inline-flex min-h-8 min-w-0 max-w-full items-center gap-1.5 rounded-lg border border-white/15 bg-white/10 px-2.5 py-1 text-xs font-semibold text-white whitespace-normal sm:whitespace-nowrap text-left break-words [overflow-wrap:anywhere] hover:bg-white/20 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white cursor-pointer"
            >
              <IconShield className="h-3.5 w-3.5 shrink-0" />
              <span>{tWall('ppe.common.evidence')}</span>
            </button>
          )}
          {onExitFocus && (
            <button
              type="button"
              data-testid="focused-exit-to-grid"
              onClick={onExitFocus}
              className="inline-flex min-h-8 min-w-0 max-w-full items-center rounded-lg border border-white/15 bg-transparent px-2.5 py-1 text-xs font-medium text-slate-300 whitespace-normal sm:whitespace-nowrap text-left break-words [overflow-wrap:anywhere] hover:bg-white/10 hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white cursor-pointer"
            >
              {trMonitor('focus.backToGrid')}
            </button>
          )}
        </div>
      </header>

      <div
        data-testid="focused-camera-stage"
        className={
          present
            ? 'relative aspect-video w-full sm:min-h-[18rem] lg:aspect-auto lg:h-[clamp(21rem,calc(100dvh-20rem),42rem)] [[data-monitor-fullscreen=true]_&]:lg:h-[clamp(26rem,calc(100dvh-9rem),58rem)] bg-[#070A10] text-white overflow-hidden'
            : keepSteadyStageHeight
              ? 'relative flex aspect-video w-full sm:min-h-[18rem] lg:aspect-auto lg:h-[clamp(21rem,calc(100dvh-20rem),42rem)] [[data-monitor-fullscreen=true]_&]:lg:h-[clamp(26rem,calc(100dvh-9rem),58rem)] items-center justify-center bg-[#070A10] text-white overflow-hidden'
              : 'relative flex min-h-[13rem] sm:min-h-[15rem] w-full items-center justify-center [[data-monitor-fullscreen=true]_&]:min-h-[18rem] bg-[#070A10] text-white overflow-hidden'
        }
      >
        {!aiPaused && mode === 'ai' && snapshot.preview && (
          <ScopedRealtimePreviewCanvas
            preview={snapshot.preview}
            mode={observationMode}
            showModelObjects={showSupplementalObjectsOverlay}
            filterClasses={
              observationMode === 'ppe' ? SUPPLEMENTAL_POSITIVE_MODEL_OBJECT_CLASSES : undefined
            }
            modelObjectMode={observationMode === 'ppe' ? 'supplemental-positive' : undefined}
            hideFrameDetailsOverlay
          />
        )}
        {!aiPaused && mode === 'live' && showLocalFallback && localBrowserStream && (
          <LocalBrowserMediaPreview
            stream={localBrowserStream}
            ariaLabel={trMonitor('monitor.localCanvas.ariaLabel')}
          />
        )}
        {!aiPaused && mode === 'live' && !showLocalFallback && (
          <div
            data-testid="focused-live-media-layer"
            aria-hidden={!present || undefined}
            className={
              present ? 'h-full w-full' : 'pointer-events-none absolute inset-0 overflow-hidden'
            }
          >
            <RawCameraMediaCanvas
              image={displayLiveImage}
              frame={displayLiveFrame}
              staticGeometry={showLocalFallback || holdOpeningReveal ? null : effectiveStaticGeometry}
              alignedOverlay={hasVisibleAlignedLiveOverlay ? overlayAlignment.overlay : null}
              compactTrack={Boolean(
                recentPacket && recentPacket.sessionId === displayLiveFrame?.sessionId,
              )}
              overlayStatus={overlayAlignment.status}
              observationMode={observationMode}
              showModelObjects={showSupplementalObjectsOverlay}
              filterClasses={
                observationMode === 'ppe' ? SUPPLEMENTAL_POSITIVE_MODEL_OBJECT_CLASSES : undefined
              }
            />
          </div>
        )}
        {!present && !stalledRebufferActive && (
          <div
            role="status"
            className="relative z-10 flex w-full min-w-0 flex-col items-center justify-center gap-3 px-4 py-6 sm:px-6 sm:py-8 text-center"
          >
            <p className="min-w-0 max-w-md text-sm font-medium text-slate-200 leading-relaxed break-words [overflow-wrap:anywhere]">
              {aiPaused
                ? t('focus.paused')
                : pending
                  ? t('focus.loading')
                  : mode === 'live' && !denied && effectiveErrorStatus === 429
                    ? t('focus.liveLimit')
                    : trMonitor(unavailableMessageKey)}
            </p>
            {!aiPaused &&
              !pending &&
              mode === 'live' &&
              raw.status === 'UNAVAILABLE' &&
              effectiveErrorStatus === 503 && (
                <p className="max-w-md text-sm text-sky-200">{trMonitor('monitor.liveRetry')}</p>
              )}
            {!aiPaused && !pending && !denied && effectiveErrorStatus === 429 && (
              <p className="min-w-0 max-w-md text-xs text-slate-300 leading-relaxed break-words [overflow-wrap:anywhere]">
                {tWall('ppe.viewport.snapshotCooldown429')}
              </p>
            )}
            {!aiPaused && !pending && !denied && (
              <button
                type="button"
                disabled={retryDisabled}
                className="inline-flex min-h-10 min-w-0 max-w-full items-center rounded-lg border border-white/30 bg-white px-4 py-2 text-sm font-semibold text-slate-950 whitespace-normal break-words [overflow-wrap:anywhere] hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white cursor-pointer disabled:cursor-not-allowed disabled:opacity-50"
                onClick={current.retry}
              >
                {t('focus.retry')}
              </button>
            )}
          </div>
        )}
      </div>

      {showSupplementalObjectsOverlay && !aiPaused && !denied && <PpeBoxGuide />}
      {recentPacket ? (
        <RecentPpe
          key={JSON.stringify([camera.id, recentPacket.sessionId])}
          packet={recentPacket}
        />
      ) : keepRecentPpeSpacer ? (
        <div
          aria-hidden="true"
          data-testid="focused-recent-ppe-spacer"
          className="min-h-9 bg-slate-950"
        />
      ) : null}
      <div
        data-testid="focused-telemetry-strip"
        className="flex min-h-[4rem] min-w-0 flex-wrap items-start sm:items-center justify-between gap-x-3 gap-y-1.5 border-t border-white/10 bg-[#090E1A] px-3.5 py-2 text-xs text-slate-300"
      >
        <div className="flex min-w-0 max-w-full flex-1 basis-full sm:basis-auto flex-col gap-1">
          <div className="flex min-w-0 max-w-full flex-col gap-0.5">
            <span
              data-testid="focused-people-state"
              className={`min-h-[1.25rem] min-w-0 max-w-full font-medium leading-relaxed tabular-nums whitespace-normal break-words [overflow-wrap:anywhere] ${
                effectiveTrackingPending
                  ? 'text-slate-200'
                  : effectivePeopleState.kind === 'ACTIVE_COUNT'
                    ? 'font-semibold text-emerald-300'
                    : effectivePeopleState.kind === 'ZERO_CLEAR_FRAME'
                      ? 'text-slate-300'
                      : effectivePeopleState.kind === 'CONNECTING' ||
                          (effectivePeopleState.kind === 'RAW_SOURCE_NO_AI' &&
                            present &&
                            !showLocalFallback &&
                            overlayAlignment.status !== 'STALE_GEOMETRY_REVISION')
                        ? 'text-slate-200'
                        : 'text-amber-300'
              }`}
            >
              {showLiveLatestAnalysisPrefix && (
                <span className="text-slate-300">{trMonitor('monitor.people.latest')} · </span>
              )}
              {effectiveTrackingPending
                ? trMonitor('monitor.people.analyzing')
                : effectivePeopleState.kind === 'ACTIVE_COUNT'
                  ? tWall('ppe.wall.personDetectionsCount', { count: effectivePeopleState.count })
                  : effectivePeopleState.kind === 'ZERO_CLEAR_FRAME'
                    ? tWall('ppe.wall.noPersonDetectionsDisclaimer')
                    : effectivePeopleState.kind === 'PAUSED'
                      ? trMonitor('monitor.people.paused')
                      : effectivePeopleState.kind === 'RAW_SOURCE_NO_AI'
                        ? showLocalFallback
                          ? rawUnavailable
                            ? trMonitor('monitor.people.liveLocalNoAi')
                            : trMonitor('monitor.people.liveLocalSeparateAi')
                          : !present
                            ? pending
                              ? trMonitor('monitor.people.connecting')
                              : trMonitor('monitor.people.unavailable')
                            : rawReady && overlayAlignment.status === 'STALE_GEOMETRY_REVISION'
                              ? trMonitor('monitor.people.staleZones')
                              : effectiveLiveOverlayWithheldForLag
                                ? trMonitor('monitor.people.liveOverlayLag', {
                                    lagMs: quantizeLiveLagMs(overlayAlignment.timeDeltaMs),
                                  })
                                : trMonitor('monitor.people.liveAwaitingAi')
                        : effectivePeopleState.kind === 'CONNECTING'
                          ? trMonitor('monitor.people.connecting')
                          : trMonitor('monitor.people.unavailable')}
            </span>
            {mode !== 'ai' && liveHintText && (
              <span
                data-testid="focused-raw-source-notice"
                className="min-h-[1.25rem] min-w-0 max-w-full text-xs leading-relaxed text-slate-300 whitespace-normal break-words [overflow-wrap:anywhere]"
              >
                {liveHintText}
              </span>
            )}
          </div>
          {canLoadZones && (
            <FocusedCameraZoneContext
              apiUrl={scope.apiUrl}
              client={scope.client}
              token={scope.token}
              sessionScope={scope.sessionScope}
              siteId={scope.siteId}
              siteCode={siteCode}
              siteName={siteName}
              camera={camera}
              onErrorStatusChange={setZonesErrorStatus}
            />
          )}
        </div>

        <details
          data-testid="focused-technical-details"
          className="min-w-0 max-w-full text-xs text-slate-300 open:basis-full"
        >
          <summary className="inline-flex min-h-8 min-w-0 max-w-full cursor-pointer items-center rounded-lg border border-white/15 bg-white/5 px-3 py-1 font-medium text-slate-200 hover:bg-white/15 hover:text-white select-none whitespace-normal text-left break-words [overflow-wrap:anywhere]">
            {trMonitor('monitor.tech.summary')}
          </summary>

          <dl className="mt-2.5 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 border-t border-white/10 pt-2.5 text-xs text-slate-300">
            <dt className="font-semibold text-slate-300">{t('focus.context.camera')}</dt>
            <dd className="min-w-0 break-words [overflow-wrap:anywhere]">
              {camera.code && camera.code !== camera.name
                ? `${camera.code} · ${camera.name}`
                : camera.name || camera.code}
            </dd>
            {(siteCode || siteName) && (
              <>
                <dt className="font-semibold text-slate-300">{t('focus.context.site')}</dt>
                <dd className="min-w-0 break-words [overflow-wrap:anywhere]">
                  {siteCode && siteName ? `${siteCode} · ${siteName}` : siteCode || siteName}
                </dd>
              </>
            )}
          </dl>
          <div className="mt-2 flex flex-wrap items-center gap-3 font-mono text-xs tabular-nums text-slate-300 break-all">
            {isSafeDisplaySourceId(camera.externalId) && (
              <span>
                {trMonitor('monitor.tech.sourceId')} {camera.externalId}
              </span>
            )}
            <span>
              {tWall('mf06.detail.field.cameraId')} {camera.id}
            </span>
            {typeof camera.configurationVersion === 'number' && (
              <span>
                {trMonitor('monitor.tech.configVersion', {
                  version: camera.configurationVersion,
                })}
              </span>
            )}
          </div>
        </details>
      </div>
    </section>
  );
}
