import { teamText } from '../../team-attendance/team-attendance-copy';
import { SmartNativeSelect } from '../../ui/SmartNativeSelect';
import { useManagementClient } from '../../../features/auth/auth-session';
import { localizedError, localizeMessage, userErrorMessage } from '../../../i18n/messages';
import { localizedLabel } from '../../../i18n/labels';
import { uiLocale } from '../../../i18n';
import { translate as tr } from '../../../i18n';
import { useTranslation } from 'react-i18next';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError } from '@smartsite/api-client';
import type { FaceGateDecisionResponse, FaceGateVerificationResponse } from '@smartsite/contracts';
import { useGateCatalog } from '../useGateCatalog';
import { GateCatalogNotice } from '../GateCatalogNotice';
import type {
  QrFallbackResponse,
  WorkerQrVerificationCommand,
  AccessAttemptResponse,
  GateEventResponse,
  GateQrSessionReason,
} from '@smartsite/contracts';
import { QrScannerView } from './QrScannerView';
import { inspectGateCamera } from '../enrollment/gateCameraReadiness';
import { GateCameraSession } from '../enrollment/gateCameraSession';
import {
  IconAlertTriangle,
  IconBuilding2,
  IconCamera,
  IconCheck,
  IconClock,
  IconKey,
  IconRefresh,
  IconX,
} from '../../icons';
import {
  captureFrameBlob,
  createSafePreviewUrl,
  getSafeReasonMessage,
  resolveGateUiState,
  revokeSafePreviewUrl,
  retainGateWorker,
} from '../enrollment/faceGateUtils';

export interface GateDeskEventRecord {
  id: string;
  timestamp: string;
  workerName: string;
  workerExternalId: string;
  contractorName: string;
  direction: 'IN' | 'OUT';
  method: 'FACE' | 'QR' | 'MANUAL';
  outcome: 'ALLOWED' | 'DENIED' | 'MANUAL_REVIEW';
  reasonCode: string;
  gateName: string;
}

export interface SecurityGateDeskViewProps {
  isSecurityOfficer?: boolean;
  apiUrl: string;
  token?: string;
  sessionScope: string;
  selectedSiteId: string;
  sites: Array<{ id: string; name: string }>;
  onSelectSite: (siteId: string) => void;
}

function getGateFaceMessage(reasonCode: string): string {
  const map: Record<string, string> = {
    FACE_QUALITY_ACCEPTED: tr('common.face_quality_accepted'),
    FACE_NOT_FOUND: tr('security_gate_desk_view.no_face_detected_position_face_within_viewfinder'),
    FACE_MULTIPLE_FOUND: tr(
      'security_gate_desk_view.multiple_faces_detected_only_one_person_at_a_time',
    ),
    FACE_TOO_SMALL: tr('worker_enrollment_view.face_is_too_far_step_closer_to_the_camera'),
    FACE_TOO_CLOSE: tr('security_gate_desk_view.face_is_too_close_step_back_slightly'),
    FACE_CLIPPED: tr('security_gate_desk_view.face_clipped_at_edge_center_your_face'),
    FACE_NOT_CENTERED: tr('security_gate_desk_view.face_off_center_align_with_center_frame'),
    FACE_TOO_DARK: tr('worker_enrollment_view.lighting_too_dim_face_toward_a_light_source'),
    FACE_TOO_BRIGHT: tr('security_gate_desk_view.lighting_too_bright_avoid_strong_direct_glare'),
    FACE_BLURRY: tr('security_gate_desk_view.image_blurry_hold_still_during_scan'),
    FACE_HEAD_TILTED: tr('security_gate_desk_view.head_is_tilted_keep_head_upright'),
    FACE_TURN_TOO_FAR: tr('security_gate_desk_view.turned_too_far_face_the_camera_directly'),
    FACE_POSE_FRONT_REQUIRED: tr('security_gate_desk_view.look_directly_at_the_camera'),
    FACE_NOT_CLEAR: tr(
      'security_gate_desk_view.face_not_clearly_visible_hold_still_and_remove_coverings',
    ),
    FACE_LANDMARKS_UNAVAILABLE: tr(
      'security_gate_desk_view.facial_landmarks_not_clear_remove_coverings_and_pose_directly',
    ),
    FACE_IMAGE_INVALID: tr('security_gate_desk_view.image_unreadable_hold_still_for_retake'),
  };
  return (
    map[reasonCode] ??
    tr('security_gate_desk_view.face_quality_insufficient_adjust_position_and_hold_still')
  );
}

export function SecurityGateDeskView(props: SecurityGateDeskViewProps) {
  const client = useManagementClient(props.apiUrl);
  const gateCatalog = useGateCatalog(
    client,
    props.apiUrl,
    props.sessionScope,
    props.token,
    props.selectedSiteId,
    true,
  );
  const gates = gateCatalog.error ? [] : (gateCatalog.data?.items ?? []);
  const [requestedGate, setSelectedGateId] = useState('');
  const selectedGateId = gates.some((g) => g.id === requestedGate)
    ? requestedGate
    : (gates[0]?.id ?? '');
  const [direction, setDirection] = useState<'IN' | 'OUT'>('IN');
  // A new operator workspace must not retain another Site's pending attempts or QR sessions.
  return (
    <ScopedSecurityGateDeskView
      key={JSON.stringify([
        props.apiUrl,
        props.sessionScope,
        props.selectedSiteId,
        props.isSecurityOfficer,
        selectedGateId,
      ])}
      {...props}
      {...{
        gateCatalog,
        gates,
        selectedGateId,
        setSelectedGateId,
        direction,
        setDirection,
      }}
    />
  );
}

function ScopedSecurityGateDeskView({
  isSecurityOfficer = false,
  apiUrl,
  token,
  sessionScope,
  selectedSiteId,
  sites,
  onSelectSite,
  gateCatalog,
  gates,
  selectedGateId,
  setSelectedGateId,
  direction,
  setDirection,
}: SecurityGateDeskViewProps & {
  gateCatalog: ReturnType<typeof useGateCatalog>;
  gates: import('@smartsite/contracts').GateResponse[];
  selectedGateId: string;
  setSelectedGateId: (id: string) => void;
  direction: 'IN' | 'OUT';
  setDirection: (direction: 'IN' | 'OUT') => void;
}) {
  useTranslation();

  const client = useManagementClient(apiUrl);
  const queryClient = useQueryClient();
  // Gate selection & direction

  // Camera state
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const cameraMountedRef = useRef(false);
  const cameraSessionRef = useRef<GateCameraSession | null>(null);
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [cameraDevices, setCameraDevices] = useState<MediaDeviceInfo[]>([]);
  const [cameraDeviceId, setCameraDeviceId] = useState('');
  const cameraDeviceRef = useRef('');
  const scanGeneration = useRef(0);
  useEffect(
    () => () => {
      scanGeneration.current += 1;
    },
    [apiUrl, sessionScope, selectedSiteId, selectedGateId, direction, token],
  );
  const scanBusy = useRef(false);
  const presenceSession = useRef('');
  const [scanMessage, setScanMessage] = useState(tr('common.awaiting_face'));

  // In-memory frame preview (never stored in localStorage/sessionStorage)
  const capturedPreviewUrlRef = useRef<string | null>(null);
  const [capturedPreviewUrl, setCapturedPreviewUrl] = useState<string | null>(null);

  // Verification state
  const [isScanning, setIsScanning] = useState(false);
  const [networkError, setNetworkError] = useState(false);
  const [lastDecision, setLastDecision] = useState<FaceGateDecisionResponse | null>(null);
  const [currentAttempt, setCurrentAttempt] = useState<AccessAttemptResponse | null>(null);
  const [reviewNote, setReviewNote] = useState('');
  const [passagePurpose, setPassagePurpose] = useState<'' | 'WORK' | 'OTHER'>('');
  const [repeatNotice, setRepeatNotice] = useState('');
  const [separatePassage, setSeparatePassage] = useState(false);
  const [confirmedEvent, setConfirmedEvent] = useState<GateEventResponse | null>(null);
  const [candidateWorker, setCandidateWorker] = useState<
    FaceGateVerificationResponse['worker'] | null
  >(null);
  const handleNoScheduleDenial = useCallback(() => {
    setCurrentAttempt((attempt) =>
      attempt ? { ...attempt, status: 'DENIED', scheduleStatus: 'NO_SCHEDULE' } : null,
    );
    setLastDecision({
      technicalOutcome: 'MATCHED',
      authorization: 'DENIED',
      reasonCode: 'NO_SCHEDULE',
      qrFallbackAllowed: false,
    });
    setCandidateWorker((worker) =>
      worker ? { ...worker, scheduleStatus: 'NO_SCHEDULE' } : worker,
    );
    setScanMessage(getSafeReasonMessage('NO_SCHEDULE'));
    setConfirmedEvent(null);
    setRepeatNotice('');
    setSeparatePassage(false);
  }, []);
  const passageKey = useRef<{ attemptId: string; idempotencyKey: string } | null>(null);
  const passage = useMutation<GateEventResponse, Error, number>({
    mutationFn: () => {
      if (!currentAttempt) throw new Error(tr('security_gate_desk_view.verify_the_worker_first'));
      if (passageKey.current?.attemptId !== currentAttempt.id)
        passageKey.current = { attemptId: currentAttempt.id, idempotencyKey: crypto.randomUUID() };
      const note = reviewNote.trim() || undefined;
      return client.confirmGatePassage(token!, selectedSiteId, currentAttempt.id, {
        idempotencyKey: passageKey.current.idempotencyKey,
        reviewNote: note,
        ...(direction === 'IN' && currentAttempt.scheduleStatus !== 'SCHEDULED' && passagePurpose
          ? { passagePurpose }
          : {}),
        separatePassage: separatePassage || undefined,
      });
    },
    onSuccess: (event, generation) => {
      if (generation !== scanGeneration.current || !cameraMountedRef.current) return;
      setRepeatNotice('');
      setSeparatePassage(false);
      setCurrentAttempt(null);
      setConfirmedEvent(event);
      setScanMessage(teamText('teamWeb.gateRecordedShort'));
      void queryClient.invalidateQueries({
        queryKey: ['attendance', apiUrl, sessionScope, selectedSiteId],
      });
      void queryClient.invalidateQueries({
        queryKey: ['attendance-days', apiUrl, sessionScope, selectedSiteId],
      });
      setLogOffset(0);
      void queryClient.invalidateQueries({
        queryKey: ['gate-access-logs', apiUrl, sessionScope, selectedSiteId, selectedGateId],
      });
    },
    onError: (error, generation) => {
      if (generation !== scanGeneration.current || !cameraMountedRef.current) return;
      if (error instanceof ApiError && error.backendError?.code === 'WORKER_NO_SCHEDULE') {
        handleNoScheduleDenial();
        return;
      }
      if (
        error instanceof ApiError &&
        error.backendError?.code === 'GATE_PASSAGE_ALREADY_RECORDED'
      ) {
        setRepeatNotice(error.message);
        setSeparatePassage(false);
        setReviewNote('');
      }
    },
  });

  // QR Fallback modal state
  const [qrModalOpen, setQrModalOpen] = useState(false);
  const [qrCodeInput, setQrCodeInput] = useState('');
  const [fallback, setFallback] = useState<QrFallbackResponse | null>(null);
  const [qrResult, setQrResult] = useState<Awaited<
    ReturnType<typeof client.verifyWorkerQr>
  > | null>(null);
  const qrResultMessage = qrResult
    ? `${localizedLabel(qrResult.authorization)}: ${qrResult.worker.displayName} · ${getSafeReasonMessage(qrResult.reasonCode)}`
    : '';
  const qrCommand = useRef<WorkerQrVerificationCommand | null>(null);
  const fallbackMutation = useMutation<
    QrFallbackResponse,
    Error,
    { generation: number; reason?: GateQrSessionReason }
  >({
    mutationFn: ({ reason }) =>
      reason
        ? client.openCameraQrFallback(token!, selectedSiteId, selectedGateId, direction, reason)
        : client.openCameraQrFallback(token!, selectedSiteId, selectedGateId, direction),
    onSuccess: (r, { generation }) => {
      if (generation !== scanGeneration.current || !cameraMountedRef.current) return;
      setFallback(r);
      setQrModalOpen(true);
    },
  });
  const qrVerification = useMutation({
    mutationFn: ({ input }: { input: WorkerQrVerificationCommand; generation: number }) =>
      client.verifyWorkerQr(token!, selectedSiteId, selectedGateId, input),
    onSuccess: (r, { generation }) => {
      if (generation !== scanGeneration.current || !cameraMountedRef.current) return;
      setRepeatNotice('');
      setSeparatePassage(false);
      setQrResult(r);
      setQrModalOpen(false);
      setCandidateWorker(r.worker);
      setCurrentAttempt(r.attempt ?? null);
      setPassagePurpose('');
      setReviewNote('');
      setScanMessage(
        r.authorization === 'ALLOWED' || r.reasonCode === 'NO_SCHEDULE'
          ? teamText('teamWeb.gateAwaitingShort')
          : getSafeReasonMessage(r.reasonCode),
      );
      setQrCodeInput('');
      setFallback(null);
      qrCommand.current = null;
      setLogOffset(0);
      void queryClient.invalidateQueries({
        queryKey: ['gate-access-logs', apiUrl, sessionScope, selectedSiteId, selectedGateId],
      });
    },
  });
  const qrProcessing = qrVerification.isPending;

  // Recent Gate Events log
  const [logOffset, setLogOffset] = useState(0);
  const logLimit = 20;
  const logQueryKey = [
    'gate-access-logs',
    apiUrl,
    sessionScope,
    selectedSiteId,
    selectedGateId,
    logOffset,
  ];
  const accessLogs = useQuery({
    queryKey: logQueryKey,
    enabled: !!token && !!selectedSiteId && !!selectedGateId,
    queryFn: () =>
      client.listGateAccessLogs(token!, selectedSiteId, selectedGateId, {
        offset: logOffset,
        limit: logLimit,
      }),
    refetchInterval: logOffset === 0 ? 15_000 : false,
  });
  const recentEvents: GateDeskEventRecord[] = (accessLogs.data?.items ?? []).map((log) => ({
    id: log.id,
    timestamp: new Date(log.createdAt).toLocaleString(uiLocale()),
    workerName: log.workerName ?? tr('common.unknown'),
    workerExternalId: log.workerExternalId ?? '—',
    contractorName: log.contractorName ?? '—',
    direction: log.direction,
    method: log.method ?? 'FACE',
    outcome: log.decision.authorization,
    reasonCode: log.decision.reasonCode,
    gateName: gates.find((g) => g.id === log.gateId)?.name ?? '—',
  }));

  // Safe preview URL update helper
  const updateCapturedPreview = useCallback((blob: Blob | null) => {
    if (!blob) {
      if (capturedPreviewUrlRef.current) {
        revokeSafePreviewUrl(capturedPreviewUrlRef.current);
        capturedPreviewUrlRef.current = null;
      }
      setCapturedPreviewUrl(null);
      return;
    }
    const newUrl = createSafePreviewUrl(blob, capturedPreviewUrlRef.current);
    capturedPreviewUrlRef.current = newUrl;
    setCapturedPreviewUrl(newUrl);
  }, []);

  // Initialize and tear down webcam
  const startCamera = useCallback(() => {
    setCameraActive(false);
    setCameraError(null);
    return cameraSessionRef.current?.start(cameraDeviceRef.current);
  }, []);

  const stopCamera = useCallback(() => {
    scanGeneration.current += 1;
    presenceSession.current = '';
    cameraSessionRef.current?.stop();
    setCameraActive(false);
  }, []);

  // Cleanup on unmount
  useEffect(() => {
    cameraMountedRef.current = true;
    const cameraSession = new GateCameraSession({
      video: () => videoRef.current,
      ready: (devices, deviceId) => {
        setCameraError(null);
        setCameraActive(true);
        setCameraDevices(devices);
        cameraDeviceRef.current = deviceId;
        setCameraDeviceId(deviceId);
      },
      failed: (message) => {
        scanGeneration.current += 1;
        presenceSession.current = '';
        setCameraActive(false);
        setCameraError(message);
        setIsScanning(false);
        setScanMessage(message);
      },
    });
    cameraSessionRef.current = cameraSession;
    void cameraSession.start(cameraDeviceRef.current);
    return () => {
      cameraMountedRef.current = false;
      scanGeneration.current += 1;
      presenceSession.current = '';
      cameraSession.stop();
      cameraSessionRef.current = null;
      if (capturedPreviewUrlRef.current) {
        revokeSafePreviewUrl(capturedPreviewUrlRef.current);
        capturedPreviewUrlRef.current = null;
      }
    };
  }, [updateCapturedPreview]);

  // Presence checks do not create gate events; only a confirmed new face is verified.
  const handleScanFace = useCallback(async () => {
    if (scanBusy.current || !token || !selectedSiteId || !selectedGateId) return;
    const video = videoRef.current;
    if (!video || !cameraActive) {
      setCameraError(tr('security_gate_desk_view.webcam_feed_is_not_running'));
      return;
    }

    scanBusy.current = true;
    const generation = scanGeneration.current;

    try {
      const blocked = inspectGateCamera(video);
      if (blocked) {
        setScanMessage(blocked);
        return;
      }
      const frameBlob = await captureFrameBlob(video, { maxWidth: 1280, quality: 0.9 });
      if (generation !== scanGeneration.current || !cameraMountedRef.current) return;
      if (!presenceSession.current) presenceSession.current = crypto.randomUUID();
      const presence = await client.observeGateFace(
        token!,
        selectedSiteId,
        selectedGateId,
        presenceSession.current,
        frameBlob,
      );
      if (generation !== scanGeneration.current || !cameraMountedRef.current) return;
      if (presence.state !== 'NEW_FACE' && presence.state !== 'AI_UNAVAILABLE') {
        if (presence.state === 'SAME_FACE')
          setScanMessage(
            tr(
              'security_gate_desk_view.worker_already_scanned_awaiting_next_worker_or_step_out_of_frame',
            ),
          );
        else if (presence.state === 'WAITING') {
          setScanMessage(tr('security_gate_desk_view.face_detected_hold_still_to_verify'));
        } else {
          setScanMessage(getGateFaceMessage(presence.reasonCode));
        }
        return;
      }
      setIsScanning(true);
      setScanMessage(
        tr('security_gate_desk_view.new_face_detected_verifying_gate_access_clearance'),
      );
      updateCapturedPreview(frameBlob);

      try {
        const data = await client.verifyFaceGate(
          token!,
          selectedSiteId,
          selectedGateId,
          frameBlob,
          direction,
        );
        if (generation !== scanGeneration.current || !cameraMountedRef.current) return;
        setLastDecision(data.decision);
        setCurrentAttempt(data.attempt ?? null);
        setFallback(data.fallback ?? null);
        // Historical display only: unknown scans never inherit this worker's identity or access.
        setCandidateWorker((previous) => retainGateWorker(previous, data.worker));
        setPassagePurpose('');
        setReviewNote('');
        if (
          data.decision?.authorization === 'ALLOWED' &&
          data.attempt?.id &&
          (direction === 'OUT' || data.attempt.scheduleStatus === 'SCHEDULED')
        ) {
          try {
            if (passageKey.current?.attemptId !== data.attempt.id)
              passageKey.current = {
                attemptId: data.attempt.id,
                idempotencyKey: crypto.randomUUID(),
              };
            const event = await client.confirmGatePassage(token!, selectedSiteId, data.attempt.id, {
              idempotencyKey: passageKey.current.idempotencyKey,
            });
            if (generation === scanGeneration.current && cameraMountedRef.current) {
              setConfirmedEvent(event);
              setCurrentAttempt(null);
            }
            void queryClient.invalidateQueries({
              queryKey: ['attendance', apiUrl, sessionScope, selectedSiteId],
            });
            void queryClient.invalidateQueries({
              queryKey: ['attendance-days', apiUrl, sessionScope, selectedSiteId],
            });
          } catch (error) {
            if (generation !== scanGeneration.current || !cameraMountedRef.current) return;
            setScanMessage(error instanceof Error ? error.message : tr('errors.unexpected'));
            if (error instanceof ApiError && error.backendError?.code === 'WORKER_NO_SCHEDULE')
              handleNoScheduleDenial();
            if (
              error instanceof ApiError &&
              error.backendError?.code === 'GATE_PASSAGE_ALREADY_RECORDED'
            ) {
              setRepeatNotice(error.message);
              setSeparatePassage(false);
              setReviewNote('');
              setScanMessage(error.message);
            }
            // Keep attempt for manual confirmation if auto-confirm is blocked
          }
        }
        setLogOffset(0);
        await queryClient.invalidateQueries({
          queryKey: ['gate-access-logs', apiUrl, sessionScope, selectedSiteId, selectedGateId],
        });
      } catch {
        if (generation !== scanGeneration.current || !cameraMountedRef.current) return;
        // Network or connection failure
        setNetworkError(true);
      }
    } catch {
      if (generation !== scanGeneration.current || !cameraMountedRef.current) return;
      setNetworkError(true);
    } finally {
      if (generation === scanGeneration.current) scanBusy.current = false;
      if (generation === scanGeneration.current && cameraMountedRef.current) setIsScanning(false);
    }
  }, [
    apiUrl,
    client,
    queryClient,
    sessionScope,
    cameraActive,
    direction,
    selectedGateId,
    selectedSiteId,
    token,
    updateCapturedPreview,
    handleNoScheduleDenial,
    setFallback,
  ]);

  useEffect(() => {
    if (
      !cameraActive ||
      networkError ||
      !selectedSiteId ||
      !selectedGateId ||
      !token ||
      qrModalOpen ||
      fallback
    )
      return;
    if (currentAttempt && candidateWorker) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      if (cancelled) return;
      await handleScanFace();
      if (!cancelled) timer = setTimeout(() => void tick(), 1_000);
    };
    timer = setTimeout(() => void tick(), 1_000);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [
    cameraActive,
    handleScanFace,
    networkError,
    selectedGateId,
    selectedSiteId,
    token,
    qrModalOpen,
    fallback,
    currentAttempt,
    candidateWorker,
  ]);

  // Reset scan to prepare for next worker
  const handleResetScan = () => {
    scanGeneration.current += 1;
    presenceSession.current = '';
    setIsScanning(false);
    setScanMessage(tr('common.awaiting_face'));
    updateCapturedPreview(null);
    setLastDecision(null);
    setCurrentAttempt(null);
    setConfirmedEvent(null);
    passageKey.current = null;
    setReviewNote('');
    setPassagePurpose('');
    setRepeatNotice('');
    setSeparatePassage(false);
    setCandidateWorker(null);
    setNetworkError(false);
    setFallback(null);
    setQrCodeInput('');
    setQrResult(null);
    setQrModalOpen(false);
    fallbackMutation.reset();
    qrVerification.reset();
    passage.reset();
    qrCommand.current = null;
  };

  // Face decisions are already saved by the Backend. Never fabricate clearance logs.
  const handleRecordGateEvent = () => {
    handleResetScan();
  };
  const openDirectQr = () => {
    handleResetScan();
    stopCamera();
    fallbackMutation.mutate({ generation: scanGeneration.current, reason: 'OPERATOR_QR_SELECTED' });
  };

  const handleConfirmQrFallback = () => {
    if (!fallback || !token) return;
    const old = qrCommand.current;
    const input =
      old &&
      old.token === qrCodeInput.trim() &&
      old.direction === fallback.direction &&
      old.fallbackSessionId === fallback.id
        ? old
        : {
            token: qrCodeInput.trim(),
            direction: fallback.direction,
            requestId: crypto.randomUUID(),
            fallbackSessionId: fallback.id,
          };
    qrCommand.current = input;
    setQrResult(null);
    qrVerification.mutate({ input, generation: scanGeneration.current });
  };

  const uiState = resolveGateUiState({
    technicalOutcome: lastDecision?.technicalOutcome,
    authorization: lastDecision?.authorization,
    isNetworkError: networkError,
  });
  const deniedScan =
    lastDecision?.authorization === 'DENIED' ||
    qrResult?.authorization === 'DENIED' ||
    currentAttempt?.status === 'DENIED';
  const resultLabel = confirmedEvent
    ? teamText('teamWeb.gateRecordedShort')
    : currentAttempt?.status === 'READY'
      ? teamText('teamWeb.gateAwaitingShort')
      : qrResult
        ? localizedLabel(qrResult.authorization)
        : lastDecision || networkError
          ? uiState.label
          : teamText('teamWeb.gateReady');
  const resultDescription = confirmedEvent
    ? null
    : currentAttempt?.status === 'READY'
      ? null
      : qrResult
        ? getSafeReasonMessage(qrResult.reasonCode)
        : lastDecision || networkError
          ? uiState.safeDescription
          : teamText('teamWeb.gateReadyHint');
  const resultBadge = confirmedEvent
    ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
    : deniedScan
      ? 'border-rose-200 bg-rose-50 text-rose-800'
      : currentAttempt?.status === 'READY'
        ? 'border-blue-200 bg-blue-50 text-blue-800'
        : lastDecision || networkError
          ? uiState.badgeClass
          : 'border-slate-200 bg-slate-50 text-slate-600';

  return (
    <div className="space-y-6">
      {fallbackMutation.error && (
        <p
          role="alert"
          className="rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800"
        >
          {userErrorMessage(fallbackMutation.error)}
        </p>
      )}
      {/* Top Bar: Gate Console Strip */}
      <section className="rounded-2xl border border-slate-200/80 bg-white p-4 sm:p-5 shadow-xs space-y-4">
        {/* Row 1: Site, Gate & Direction */}
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-4 sm:gap-6 min-w-0">
            {/* Active Site Picker */}
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-orange-50 border border-orange-200/60 text-[#F66B17] shadow-2xs">
                <IconBuilding2 className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <label
                  htmlFor="gate-site-select"
                  className="block text-[10px] font-bold uppercase tracking-wider text-slate-400"
                >
                  {tr('common.active_site')}
                </label>
                <SmartNativeSelect
                  id="gate-site-select"
                  value={selectedSiteId}
                  onChange={(e) => {
                    handleResetScan();
                    onSelectSite(e.target.value);
                  }}
                  className="mt-0.5 rounded-lg border border-slate-200 bg-slate-50/60 px-3 py-1.5 text-xs font-bold text-slate-800 transition-all hover:bg-white hover:border-slate-300 focus:border-[#F66B17] focus:bg-white focus:ring-2 focus:ring-[#F66B17]/15 focus:outline-none cursor-pointer"
                >
                  {sites.map((site) => (
                    <option key={site.id} value={site.id}>
                      {site.name}
                    </option>
                  ))}
                </SmartNativeSelect>
              </div>
            </div>

            <div className="h-8 w-px bg-slate-200/80 hidden sm:block" />

            {/* Access Gate Picker */}
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-slate-100 border border-slate-200/60 text-slate-600 shadow-2xs">
                <IconKey className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <label
                  htmlFor="gate-selector"
                  className="block text-[10px] font-bold uppercase tracking-wider text-slate-400"
                >
                  {tr('common.access_gate')}
                </label>
                <SmartNativeSelect
                  id="gate-selector"
                  value={selectedGateId}
                  disabled={isScanning || !gates.length}
                  onChange={(e) => {
                    handleResetScan();
                    setSelectedGateId(e.target.value);
                  }}
                  className="mt-0.5 rounded-lg border border-slate-200 bg-slate-50/60 px-3 py-1.5 text-xs font-bold text-slate-800 transition-all hover:bg-white hover:border-slate-300 focus:border-[#F66B17] focus:bg-white focus:ring-2 focus:ring-[#F66B17]/15 focus:outline-none disabled:bg-slate-100 disabled:text-slate-400 cursor-pointer"
                >
                  {gates.map((gate) => (
                    <option key={gate.id} value={gate.id}>
                      {gate.name} ({gate.code})
                    </option>
                  ))}
                </SmartNativeSelect>
              </div>
            </div>
          </div>

          {/* Direction Switcher (IN vs OUT) */}
          <div className="flex flex-wrap items-center gap-3 ml-auto">
            <button
              type="button"
              onClick={openDirectQr}
              disabled={
                !isSecurityOfficer ||
                !token ||
                !selectedGateId ||
                isScanning ||
                qrProcessing ||
                fallbackMutation.isPending ||
                deniedScan
              }
              className="inline-flex min-h-10 items-center justify-center gap-2 rounded-xl bg-orange-700 px-4 py-2 text-sm font-bold text-white shadow-xs hover:bg-orange-800 disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-orange-500"
            >
              <IconKey className="h-4 w-4" />
              {fallbackMutation.isPending
                ? tr('common.opening_session')
                : teamText('teamWeb.scanQr')}
            </button>
            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400 hidden sm:inline-block">
              {tr('common.direction')}
            </span>
            <div className="inline-flex rounded-xl border border-slate-200 bg-slate-100/90 p-1 shadow-2xs">
              <button
                type="button"
                disabled={isScanning}
                onClick={() => {
                  handleResetScan();
                  setDirection('IN');
                }}
                className={`flex items-center gap-2 rounded-lg px-3.5 py-1.5 text-xs font-bold transition-all cursor-pointer ${
                  direction === 'IN'
                    ? 'bg-emerald-600 text-white shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <span
                  className={`h-2 w-2 rounded-full ${direction === 'IN' ? 'bg-white' : 'bg-emerald-500'}`}
                />
                <span>{tr('common.in_check_in')}</span>
              </button>
              <button
                type="button"
                disabled={isScanning}
                onClick={() => {
                  handleResetScan();
                  setDirection('OUT');
                }}
                className={`flex items-center gap-2 rounded-lg px-3.5 py-1.5 text-xs font-bold transition-all cursor-pointer ${
                  direction === 'OUT'
                    ? 'bg-blue-600 text-white shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                <span
                  className={`h-2 w-2 rounded-full ${direction === 'OUT' ? 'bg-white' : 'bg-blue-500'}`}
                />
                <span>{tr('common.out_check_out')}</span>
              </button>
            </div>
          </div>
        </div>

        {/* Gate availability */}
        <GateCatalogNotice query={gateCatalog} />
      </section>

      {/* Main Split: Camera Feed & Decision Desk Panel */}
      <div className="grid gap-6 lg:grid-cols-12">
        {/* Left Column: Live Webcam Viewport (7 Cols) */}
        <div className="space-y-3 lg:col-span-7">
          {/* Camera Device Selector & Status Banner */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200/90 bg-white px-4 py-2.5 shadow-2xs">
            <div className="flex items-center gap-2.5">
              <IconCamera className="h-4 w-4 text-[#F66B17]" />
              <label
                htmlFor="gate-camera-device-select"
                className="text-xs font-bold uppercase tracking-wider text-slate-700"
              >
                {tr('common.camera_device')}
              </label>
              <SmartNativeSelect
                id="gate-camera-device-select"
                value={cameraDeviceId}
                disabled={isScanning}
                className="rounded-lg border border-slate-200 bg-slate-50/80 px-2.5 py-1 text-xs font-semibold text-slate-800 focus:border-[#F66B17] focus:bg-white focus:outline-none"
                onChange={(event) => {
                  cameraDeviceRef.current = event.target.value;
                  setCameraDeviceId(event.target.value);
                  handleResetScan();
                  stopCamera();
                  void startCamera();
                }}
              >
                <option value="">{tr('common.default_camera')}</option>
                {cameraDevices.map((device, index) => (
                  <option key={device.deviceId} value={device.deviceId}>
                    {device.label || tr('common.camera_value', { value1: index + 1 })}
                  </option>
                ))}
              </SmartNativeSelect>
            </div>

            <div className="flex items-center gap-2">
              <span
                className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-bold ${cameraActive ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-500'}`}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${cameraActive ? 'bg-emerald-500 animate-pulse' : 'bg-slate-400'}`}
                />
                {cameraActive ? tr('common.live_720p') : localizedLabel('OFFLINE')}
              </span>
            </div>
          </div>

          <div className="relative aspect-4/3 w-full overflow-hidden rounded-2xl border-2 border-slate-800 bg-slate-950 shadow-md">
            {/* Live Video Preview */}
            <video
              ref={videoRef}
              playsInline
              muted
              className={`h-full w-full object-cover ${cameraActive ? 'block' : 'hidden'}`}
            />

            {/* Tactical Viewfinder Corners */}
            <div className="pointer-events-none absolute top-3 left-3 h-4 w-4 rounded-tl border-t-2 border-l-2 border-[#F66B17]/90" />
            <div className="pointer-events-none absolute top-3 right-3 h-4 w-4 rounded-tr border-t-2 border-r-2 border-[#F66B17]/90" />
            <div className="pointer-events-none absolute bottom-3 left-3 h-4 w-4 rounded-bl border-b-2 border-l-2 border-[#F66B17]/90" />
            <div className="pointer-events-none absolute bottom-3 right-3 h-4 w-4 rounded-br border-b-2 border-r-2 border-[#F66B17]/90" />

            {/* Inactive or Error Overlay */}
            {!cameraActive && (
              <div className="flex h-full w-full flex-col items-center justify-center p-6 text-center text-slate-400">
                <IconCamera className="mb-3 h-12 w-12 text-slate-600" />
                <p className="text-sm font-semibold text-slate-300">
                  {tr('common.webcam_not_active')}
                </p>
                {cameraError && !!selectedGateId && (
                  <div className="mt-2 max-w-sm space-y-2">
                    <p className="text-xs text-red-400">{localizeMessage(cameraError)}</p>
                    {lastDecision?.authorization !== 'DENIED' && (
                      <button
                        type="button"
                        disabled={!token || fallbackMutation.isPending}
                        className="inline-flex items-center justify-center gap-2 rounded-xl bg-amber-500 hover:bg-amber-600 px-3.5 py-2.5 text-xs font-bold text-white shadow-xs transition-all disabled:opacity-50"
                        onClick={() => {
                          stopCamera();
                          qrVerification.reset();
                          setQrResult(null);
                          fallbackMutation.mutate({ generation: scanGeneration.current });
                        }}
                      >
                        <IconKey className="h-3.5 w-3.5" />
                        <span>
                          {fallbackMutation.isPending
                            ? tr('common.opening_session')
                            : tr('security_gate_desk_view.camera_error_use_fallback_qr')}
                        </span>
                      </button>
                    )}
                  </div>
                )}
                <button
                  type="button"
                  onClick={() => {
                    handleResetScan();
                    stopCamera();
                    void startCamera();
                  }}
                  className="mt-4 inline-flex items-center gap-2 rounded-xl bg-orange-600 px-4 py-2 text-xs font-bold text-white hover:bg-orange-700 shadow-sm transition-all"
                >
                  <IconRefresh className="h-4 w-4" /> {tr('common.restart_camera')}
                </button>
              </div>
            )}

            {/* Gate Overlay Tag */}
            {cameraActive && (
              <div className="pointer-events-none absolute top-3.5 left-3.5 z-10 flex items-center gap-2 rounded-full bg-black/60 px-3 py-1 text-[11px] font-bold text-white backdrop-blur-md border border-white/10">
                <span className="h-2 w-2 rounded-full bg-emerald-500 animate-pulse" />
                <span>
                  {tr('common.gate_value', {
                    value1: gates.find((g) => g.id === selectedGateId)?.name ?? selectedGateId,
                  })}
                </span>
              </div>
            )}

            {/* Face Alignment Frame Guide */}
            {cameraActive && (
              <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                <div className="h-64 w-52 rounded-4xl border-2 border-dashed border-white/50 shadow-inner">
                  <div className="flex h-full items-end justify-center pb-2">
                    <span className="rounded-full bg-black/70 px-3 py-0.5 text-[11px] font-semibold text-white/90 backdrop-blur-xs border border-white/10">
                      {tr('security_gate_desk_view.align_face_within_frame')}
                    </span>
                  </div>
                </div>
              </div>
            )}

            {/* In-Memory Snapshot Thumbnail Badge */}
            {capturedPreviewUrl && (
              <div className="absolute top-3.5 right-3.5 z-10 rounded-xl border border-white/20 bg-black/80 p-1.5 backdrop-blur-md shadow-lg">
                <img
                  src={capturedPreviewUrl}
                  alt={tr('security_gate_desk_view.captured_scan_frame_in_memory')}
                  className="h-16 w-20 rounded-lg object-cover"
                />
                <span className="mt-1 block text-center text-[9px] font-bold tracking-wider text-slate-300 uppercase">
                  {tr('common.last_frame')}
                </span>
              </div>
            )}

            {/* Processing Indicator */}
            {isScanning && (
              <div className="absolute inset-0 z-20 flex flex-col items-center justify-center bg-black/60 backdrop-blur-xs">
                <div className="h-10 w-10 animate-spin rounded-full border-4 border-[#F66B17] border-t-transparent" />
                <p className="mt-3 text-sm font-bold text-white">{tr('common.analyzing_face')}</p>
              </div>
            )}
          </div>

          {/* Automatic one-frame scan with an explicit next-scan control. */}
          <div className="flex items-center justify-between gap-3 rounded-2xl border border-orange-200/90 bg-orange-50/70 p-3 shadow-2xs">
            <div className="flex items-center gap-2.5 pl-1">
              <span className="h-2.5 w-2.5 rounded-full bg-[#F66B17] animate-pulse shrink-0" />
              <span role="status" aria-live="polite" className="text-xs font-bold text-orange-950">
                {localizeMessage(scanMessage)}
              </span>
            </div>

            {(lastDecision || networkError || qrResult || currentAttempt || confirmedEvent) && (
              <button
                type="button"
                onClick={handleResetScan}
                className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-100 shadow-2xs transition-all"
              >
                {tr('security_gate_desk_view.clear_new_scan')}
              </button>
            )}
          </div>
        </div>

        {/* Right Column: Authorization & Technical Result Panel (5 Cols) */}
        <div className="space-y-4 lg:col-span-5">
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs">
            {/* Header: Outcome Badge */}
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
              <span className="text-xs font-bold tracking-wider text-slate-500 uppercase">
                {tr('common.last_scan_result')}
              </span>
              <span
                className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-bold ${resultBadge}`}
              >
                {deniedScan ? (
                  <IconX className="h-3.5 w-3.5" />
                ) : confirmedEvent ? (
                  <IconCheck className="h-3.5 w-3.5" />
                ) : (
                  <IconKey className="h-3.5 w-3.5" />
                )}
                {localizedLabel(direction)}
              </span>
            </div>

            <div className="mt-5 space-y-2">
              <p role="status" className="text-xl font-bold tracking-tight text-slate-900">
                {resultLabel}
              </p>
              {resultDescription && (
                <p className="text-sm leading-relaxed text-slate-600">
                  {lastDecision?.reasonCode && lastDecision.authorization === 'DENIED' && !qrResult
                    ? getSafeReasonMessage(lastDecision.reasonCode)
                    : resultDescription}
                </p>
              )}
              {lastDecision?.reasonCode &&
                !deniedScan &&
                !qrResult &&
                !currentAttempt &&
                !confirmedEvent && (
                  <p className="text-xs leading-relaxed text-slate-500">
                    {getSafeReasonMessage(lastDecision.reasonCode)}
                  </p>
                )}
            </div>

            {/* Candidate Worker Card (if identified) */}
            {candidateWorker && (
              <div className="mt-5 rounded-xl border border-slate-100 bg-slate-50 p-4">
                {!currentAttempt && !qrResult && lastDecision?.technicalOutcome !== 'MATCHED' && (
                  <p className="mb-3 text-[11px] leading-relaxed text-slate-500">
                    {tr(
                      'security_gate_desk_view.last_identified_worker_retained_until_another_worker_is_identified_not_clearance_f',
                    )}
                  </p>
                )}
                <div className="flex items-center gap-3">
                  <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-slate-900 text-sm font-bold text-white shadow-xs">
                    {candidateWorker.displayName.slice(0, 2).toUpperCase()}
                  </div>
                  <div className="min-w-0 flex-1">
                    <h4 className="break-words text-xl font-bold text-slate-900">
                      {candidateWorker.displayName}
                    </h4>
                    <p className="text-xs text-slate-600">
                      {tr('common.account_value', { value1: candidateWorker.username })}
                    </p>
                    <p className="mt-1 break-words text-base font-semibold text-slate-800">
                      {candidateWorker.contractorName}
                    </p>
                  </div>
                </div>
              </div>
            )}

            {currentAttempt &&
              ['READY', 'PENDING'].includes(currentAttempt.status) &&
              candidateWorker && (
                <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-4 shadow-xs">
                  <div className="flex items-center gap-3">
                    <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-orange-50 text-[#F66B17] border border-orange-100/60 font-bold">
                      ✓
                    </div>
                    <div>
                      <p className="font-bold text-slate-900 text-sm">
                        {tr(
                          'security_gate_desk_view.verification_recorded_confirm_the_actual_passage_for_value',
                          { value1: candidateWorker.displayName },
                        )}
                      </p>
                      {currentAttempt.scheduleStatus === 'SCHEDULED' && (
                        <p className="text-xs text-emerald-700 font-medium mt-0.5">
                          {teamText('teamWeb.gateScheduled')}
                        </p>
                      )}
                    </div>
                  </div>

                  {direction === 'IN' && currentAttempt.scheduleStatus !== 'SCHEDULED' && (
                    <label className="block text-xs font-semibold text-slate-700">
                      {tr('gatePurpose.label')}
                      <select
                        aria-label={tr('gatePurpose.label')}
                        value={passagePurpose}
                        onChange={(event) =>
                          setPassagePurpose(event.target.value as '' | 'WORK' | 'OTHER')
                        }
                        className="mt-1 block w-full rounded-xl border border-slate-300 p-2 text-sm"
                      >
                        <option value="">{tr('gatePurpose.choose')}</option>
                        {currentAttempt.scheduleStatus === 'OUTSIDE_SHIFT' && (
                          <option value="WORK">{tr('gatePurpose.work')}</option>
                        )}
                        <option value="OTHER">{tr('gatePurpose.other')}</option>
                      </select>
                      {currentAttempt.scheduleStatus === 'NO_SCHEDULE' && (
                        <span role="status" className="mt-2 block">
                          {tr('gatePurpose.noSchedule')}
                        </span>
                      )}
                      {currentAttempt.scheduleStatus === 'SHIFTS_ENDED' && (
                        <span role="status" className="mt-2 block">
                          {tr('gatePurpose.shiftsEnded')}
                        </span>
                      )}
                    </label>
                  )}
                  {Boolean(
                    passagePurpose === 'OTHER' ||
                    repeatNotice ||
                    separatePassage ||
                    (passage.error instanceof ApiError &&
                      passage.error.backendError?.code === 'GATE_PASSAGE_ALREADY_RECORDED'),
                  ) && (
                    <label className="block text-xs font-semibold text-slate-700">
                      {tr('gatePurpose.reason')}
                      <input
                        className="mt-1 block w-full rounded-xl border border-slate-300 p-2 text-sm focus-visible:outline-2 focus-visible:outline-orange-500"
                        value={reviewNote}
                        maxLength={1000}
                        onChange={(e) => setReviewNote(e.target.value)}
                      />
                    </label>
                  )}

                  <button
                    className="w-full sm:w-auto rounded-xl bg-slate-900 px-5 py-2.5 text-sm font-bold text-white hover:bg-slate-800 transition-colors disabled:opacity-50 cursor-pointer shadow-xs"
                    disabled={
                      passage.isPending ||
                      (direction === 'IN' &&
                        currentAttempt.scheduleStatus !== 'SCHEDULED' &&
                        (!passagePurpose ||
                          (passagePurpose === 'OTHER' && reviewNote.trim().length < 5))) ||
                      (Boolean(
                        repeatNotice ||
                        (passage.error instanceof ApiError &&
                          passage.error.backendError?.code === 'GATE_PASSAGE_ALREADY_RECORDED'),
                      ) &&
                        (!separatePassage || reviewNote.trim().length < 5)) ||
                      (direction === 'IN' &&
                        currentAttempt.scheduleStatus !== 'SCHEDULED' &&
                        !isSecurityOfficer)
                    }
                    onClick={() => passage.mutate(scanGeneration.current)}
                  >
                    {tr('common.confirm_actual_passage')}
                  </button>
                  {(repeatNotice ||
                    (passage.error instanceof ApiError &&
                      passage.error.backendError?.code === 'GATE_PASSAGE_ALREADY_RECORDED')) && (
                    <div className="space-y-2">
                      <p role="status">{localizedError(repeatNotice || passage.error?.message)}</p>
                      {isSecurityOfficer && (
                        <label className="flex items-center gap-2 text-sm">
                          <input
                            type="checkbox"
                            checked={separatePassage}
                            onChange={(event) => setSeparatePassage(event.target.checked)}
                          />
                          {tr(
                            'security_gate_desk_view.this_is_a_separate_physical_passage_not_a_repeated_scan',
                          )}
                        </label>
                      )}
                      <button type="button" onClick={handleResetScan}>
                        {tr('common.dismiss_repeated_scan')}
                      </button>
                    </div>
                  )}
                  {passage.error && <p role="alert">{userErrorMessage(passage.error)}</p>}
                  {direction === 'IN' &&
                    currentAttempt.scheduleStatus !== 'SCHEDULED' &&
                    !isSecurityOfficer && (
                      <p className="text-sm text-amber-700">
                        {tr(
                          'security_gate_desk_view.security_must_verify_and_confirm_entry_outside_a_scheduled_shift',
                        )}
                      </p>
                    )}
                </section>
              )}

            {/* Actions for Security Officer */}
            <div className="mt-5 space-y-2">
              {confirmedEvent && (
                <div>
                  <button
                    type="button"
                    onClick={handleRecordGateEvent}
                    className="flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 py-3 text-xs font-bold text-white shadow-sm hover:bg-emerald-700 transition-all"
                  >
                    <IconCheck className="h-4 w-4" /> {tr('common.scan_next_worker')}
                  </button>
                </div>
              )}

              {/* Expose QR fallback when verification is inconclusive (never on DENIED) */}
              {uiState.canUseQrFallback && (
                <button
                  type="button"
                  onClick={() => {
                    stopCamera();
                    qrVerification.reset();
                    setQrResult(null);
                    setQrModalOpen(true);
                  }}
                  className="flex w-full items-center justify-center gap-2 rounded-xl border border-amber-300 bg-amber-100/90 py-3 text-xs font-bold text-amber-950 hover:bg-amber-200 transition-all"
                >
                  <span>{tr('security_gate_desk_view.launch_dynamic_qr_fallback')}</span>
                </button>
              )}

              {/* Manual Review Action */}
              {uiState.type === 'MANUAL_REVIEW' && lastDecision?.reasonCode !== 'NO_SCHEDULE' && (
                <button
                  type="button"
                  disabled
                  className="w-full rounded-xl bg-blue-700 py-2.5 text-xs font-bold text-white hover:bg-blue-800"
                >
                  {tr('security_gate_desk_view.manual_clearance_is_not_implemented')}
                </button>
              )}

              {/* Retry on Network Failure */}
              {uiState.isRetry && (
                <button
                  type="button"
                  onClick={handleScanFace}
                  className="flex w-full items-center justify-center gap-2 rounded-xl bg-red-600 py-3 text-xs font-bold text-white hover:bg-red-700 transition-all"
                >
                  <IconRefresh className="h-4 w-4" /> {tr('common.retry_scan')}
                </button>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* QR Fallback Modal */}
      {qrModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-xs">
          <div
            role="dialog"
            aria-modal="true"
            aria-label={teamText('teamWeb.qrTitle')}
            className="max-h-[90dvh] overflow-y-auto w-full max-w-md rounded-2xl border border-slate-200 bg-white p-6 shadow-2xl"
          >
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <div className="flex items-center gap-2">
                <IconKey className="h-5 w-5 text-[#F66B17]" />
                <h3 className="font-bold text-slate-900">{teamText('teamWeb.qrTitle')}</h3>
              </div>
              <button
                type="button"
                aria-label={tr('security_gate_desk_view.close_qr_fallback_modal')}
                onClick={() => setQrModalOpen(false)}
                className="rounded-lg p-1 text-slate-400 hover:text-slate-600"
              >
                <IconX className="h-5 w-5" />
              </button>
            </div>

            <div className="mt-4 space-y-4">
              {fallback && (
                <div className="rounded-2xl border border-blue-200 bg-blue-50/80 p-4 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold text-blue-900 flex items-center gap-1.5">
                      <IconKey className="h-3.5 w-3.5 text-blue-600" />
                      {tr('common.worker_fallback_session')}
                    </span>
                    <span className="inline-flex items-center gap-1 rounded-md bg-blue-100 px-2 py-0.5 text-[11px] font-bold text-blue-800">
                      {tr('common.direction_value', { value1: localizedLabel(fallback.direction) })}
                    </span>
                  </div>
                  <p className="text-[11px] text-blue-700">
                    {tr('common.expires')}{' '}
                    <span className="font-semibold">
                      {new Date(fallback.expiresAt).toLocaleTimeString(uiLocale())}
                    </span>
                  </p>
                </div>
              )}
              <QrScannerView disabled={qrProcessing || !fallback} onScan={setQrCodeInput} />
              {qrVerification.error && (
                <div
                  role="alert"
                  className="flex items-center gap-2 rounded-xl border border-rose-200 bg-rose-50 p-3 text-xs font-semibold text-rose-700"
                >
                  <IconAlertTriangle className="h-4 w-4 shrink-0 text-rose-500" />
                  <span>{userErrorMessage(qrVerification.error)}</span>
                </div>
              )}
              {qrResultMessage && (
                <div
                  role="status"
                  className={`flex items-center gap-2 rounded-xl border p-3 text-xs font-semibold ${qrResult?.authorization === 'ALLOWED' ? 'border-emerald-200 bg-emerald-50 text-emerald-800' : qrResult?.authorization === 'DENIED' ? 'border-rose-200 bg-rose-50 text-rose-800' : 'border-amber-200 bg-amber-50 text-amber-900'}`}
                >
                  {qrResult?.authorization === 'ALLOWED' ? (
                    <IconCheck className="h-4 w-4 shrink-0 text-emerald-600" />
                  ) : (
                    <IconAlertTriangle className="h-4 w-4 shrink-0" />
                  )}
                  <span>{qrResultMessage}</span>
                </div>
              )}
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 leading-relaxed">
                {teamText('teamWeb.directQrHint')}
              </div>

              <div>
                <label
                  htmlFor="qr-code-input"
                  className="block text-xs font-bold uppercase tracking-wider text-slate-700"
                >
                  {tr('security_gate_desk_view.worker_qr_code_or_token')}
                </label>
                <input
                  id="qr-code-input"
                  type="text"
                  placeholder={tr('security_gate_desk_view.worker_code_example')}
                  autoCapitalize="characters"
                  autoComplete="off"
                  disabled={qrProcessing}
                  value={qrCodeInput}
                  onChange={(e) => setQrCodeInput(e.target.value)}
                  className="mt-1.5 w-full rounded-xl border border-slate-200 bg-slate-50/50 px-3.5 py-2.5 text-sm font-mono focus:border-[#F66B17] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#F66B17]/15"
                />
              </div>

              <div className="flex items-center justify-end gap-3 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setQrModalOpen(false)}
                  className="rounded-xl border border-slate-200 px-4 py-2 text-xs font-bold text-slate-600 hover:bg-slate-50"
                >
                  {tr('common.cancel')}
                </button>
                <button
                  type="button"
                  disabled={!fallback || !qrCodeInput.trim() || qrProcessing}
                  onClick={handleConfirmQrFallback}
                  className="rounded-xl bg-emerald-600 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-50 shadow-xs"
                >
                  {qrProcessing
                    ? tr('common.verifying')
                    : tr('common.confirm_value_qr', { value1: direction })}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Recent verification decisions */}
      <section className="rounded-2xl border border-slate-200/90 bg-white p-5 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-slate-100 text-slate-700">
              <IconClock className="h-4 w-4" />
            </div>
            <div>
              <h3 className="font-bold text-slate-900">
                {tr('security_gate_desk_view.gate_access_clearance_audit_trail')}
              </h3>
            </div>
          </div>
          <span className="rounded-full bg-slate-100 px-3 py-1 text-xs font-semibold text-slate-600">
            {tr('common.value_entries_recorded', { value1: recentEvents.length })}
          </span>
        </div>

        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-left text-xs text-slate-700">
            <thead className="border-b border-slate-200 bg-slate-50 text-[11px] font-bold uppercase tracking-wider text-slate-500">
              <tr>
                <th className="px-3.5 py-3">{tr('common.timestamp')}</th>
                <th className="px-3.5 py-3">{tr('common.worker')}</th>
                <th className="px-3.5 py-3">{tr('common.worker_id')}</th>
                <th className="px-3.5 py-3">{tr('common.direction_9c8a95')}</th>
                <th className="px-3.5 py-3">{tr('common.method')}</th>
                <th className="px-3.5 py-3">{tr('common.clearance')}</th>
                <th className="px-3.5 py-3">{tr('common.gate')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {accessLogs.isPending && (
                <tr>
                  <td colSpan={7} className="p-6 text-center text-xs text-slate-500">
                    <div className="flex items-center justify-center gap-2">
                      <div className="h-4 w-4 animate-spin rounded-full border-2 border-[#F66B17] border-t-transparent" />
                      <span>{tr('security_gate_desk_view.loading_gate_access_logs')}</span>
                    </div>
                  </td>
                </tr>
              )}
              {accessLogs.isError && (
                <tr>
                  <td
                    colSpan={7}
                    role="alert"
                    className="p-4 text-center text-xs text-red-700 bg-red-50"
                  >
                    {tr('security_gate_desk_view.unable_to_load_access_logs')}{' '}
                    <button
                      type="button"
                      onClick={() => void accessLogs.refetch()}
                      className="font-bold underline hover:text-red-900"
                    >
                      {tr('common.retry')}
                    </button>
                  </td>
                </tr>
              )}
              {!accessLogs.isPending && !accessLogs.isError && recentEvents.length === 0 && (
                <tr>
                  <td colSpan={7} className="p-8 text-center text-xs text-slate-400">
                    {tr('security_gate_desk_view.no_gate_events_recorded_for_this_session_yet')}
                  </td>
                </tr>
              )}
              {recentEvents.map((evt) => (
                <tr key={evt.id} className="hover:bg-slate-50/80 transition-colors">
                  <td className="px-3.5 py-2.5 font-mono text-slate-500">{evt.timestamp}</td>
                  <td className="px-3.5 py-2.5 font-bold text-slate-900">{evt.workerName}</td>
                  <td className="px-3.5 py-2.5 font-mono text-slate-600">{evt.workerExternalId}</td>
                  <td className="px-3.5 py-2.5">
                    <span
                      className={`inline-block rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                        evt.direction === 'IN'
                          ? 'bg-emerald-100 text-emerald-800'
                          : 'bg-blue-100 text-blue-800'
                      }`}
                    >
                      {localizedLabel(evt.direction)}
                    </span>
                  </td>
                  <td className="px-3.5 py-2.5">
                    <span className="rounded bg-slate-100 px-2 py-0.5 font-mono text-[11px] font-semibold text-slate-700">
                      {localizedLabel(evt.method)}
                    </span>
                  </td>
                  <td className="px-3.5 py-2.5">
                    <span
                      className={`inline-flex items-center gap-1 font-bold ${
                        evt.outcome === 'ALLOWED'
                          ? 'text-emerald-700'
                          : evt.outcome === 'MANUAL_REVIEW'
                            ? 'text-amber-700'
                            : 'text-red-700'
                      }`}
                    >
                      {evt.outcome === 'ALLOWED' ? (
                        <>
                          <IconCheck className="h-3.5 w-3.5" />
                          <span>{tr('common.allowed')}</span>
                        </>
                      ) : evt.outcome === 'MANUAL_REVIEW' ? (
                        <>
                          <IconClock className="h-3.5 w-3.5" />
                          <span>{tr('common.awaiting_confirmation')}</span>
                        </>
                      ) : (
                        <>
                          <IconX className="h-3.5 w-3.5" />
                          <span>{tr('common.denied')}</span>
                        </>
                      )}
                    </span>
                    {evt.outcome !== 'ALLOWED' && (
                      <p className="mt-1 max-w-xs text-[11px] text-slate-600">
                        {getSafeReasonMessage(evt.reasonCode)}
                      </p>
                    )}
                  </td>
                  <td className="px-3.5 py-2.5 font-medium text-slate-600">{evt.gateName}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <nav
          aria-label={tr('security_gate_desk_view.gate_access_clearance_audit_trail')}
          className="mt-4 flex items-center justify-between text-xs"
        >
          <button
            type="button"
            disabled={logOffset === 0 || accessLogs.isFetching}
            onClick={() => setLogOffset(Math.max(0, logOffset - logLimit))}
            className="rounded-lg border px-3 py-2 disabled:opacity-40"
          >
            {tr('common.previous')}
          </button>
          <span>{Math.floor(logOffset / logLimit) + 1}</span>
          <button
            type="button"
            disabled={!accessLogs.data?.hasMore || accessLogs.isFetching || !!accessLogs.error}
            onClick={() => setLogOffset(logOffset + logLimit)}
            className="rounded-lg border px-3 py-2 disabled:opacity-40"
          >
            {tr('common.next')}
          </button>
        </nav>
      </section>
    </div>
  );
}
