import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { parseRegionPpePolicy } from '@smartsite/contracts/camera-ppe-policy';
import { CAMERA_BUTTON_STYLES } from '../cameras/camera-dialog-styles';
import { EffectivePpePreviewBox } from '../cameras/CameraPpeOverview';
import { PolicyFields } from '../cameras/CameraPpePolicyPanel';
import {
  parseSavedCameraPolicy,
  resolveDraftEffectivePreview,
} from '../cameras/camera-ppe-policy-model';
import {
  ApiError,
  SmartSiteManagementClient,
  type ReferenceRegionMutationResponse,
  type ZoneResponse,
} from '@smartsite/api-client';
import type { CameraResponse, RegionMutationResponse } from '@smartsite/contracts';
import { parseRegionGeometryConfirmation } from '@smartsite/contracts/camera-region-geometry-confirmation';
import { SAFETY_NAMESPACE } from '../../i18n/runtime';
import { IconAlertTriangle } from '../icons';
import { CameraRegionCandidateReviewPanel } from './CameraRegionReferenceControls';
import { RegionPolygonCanvasEditor } from './RegionPolygonCanvasEditor';
import { RegionPolygonTaskTour } from './RegionPolygonTaskTour';
import { RegionReferenceViewConsentCheckbox } from './RegionReferenceViewConsentCheckbox';
import {
  LocalRegionValidationError,
  type EditingRegionScope,
  type RegionReferenceValidationErrorKey,
  getConfigurationReferenceIdentity,
  isConfigurationReferenceExpiredAt,
  isConfigurationReferenceScopeMatched,
  useConfigurationReferenceExpired,
} from './cameraRegionReferenceUtils';
import {
  registerRegionPolygonDrawerCatalog,
  type RegionPolygonDrawerErrorKey,
} from './region-polygon-drawer-catalog';
import './region-polygon-editor-catalog';
import {
  validatePolygonGeometry,
  type NormalizedPoint,
  type RegionPolygonValidationKey,
} from './region-polygon-geometry';
import {
  classifyRegionSaveConflict,
  type RegionSaveConflictClassification,
} from './region-save-conflict';
import type { CameraConfigurationReference } from './useCameraConfigurationReference';

registerRegionPolygonDrawerCatalog();

export interface ZonePpeCameraRegionDrawerProps {
  apiUrl: string;
  client?: SmartSiteManagementClient;
  token: string;
  sessionScope: string;
  credentialId: number;
  internalNonce: number;
  siteId: string;
  selectedCamera: CameraResponse;
  selectedZone: ZoneResponse;
  frozenReference: CameraConfigurationReference;
  candidateReference: CameraConfigurationReference | null;
  editingRegion?: EditingRegionScope | null;
  tourUserId?: string | null;
  lastSavedDraft: string | null;
  saveDisabled?: boolean;
  isLoadingReference?: boolean;
  onRequestFreshReference?: () => void;
  onAcceptCandidateReference: (candidate: CameraConfigurationReference) => void;
  onCancelCandidateReview: () => void;
  onScopeRevoked: (status: number) => void;
  onSaveSuccess: (
    data: RegionMutationResponse,
    savedDraftKey: string,
    savedPoints: NormalizedPoint[],
  ) => void;
  onDraftStateChange?: (state: { dirty: boolean; saving: boolean }) => void;
  onClose: () => void;
}

function invalidateRegionMutationQueries(
  queryClient: QueryClient,
  props: ZonePpeCameraRegionDrawerProps,
): void {
  const { apiUrl, sessionScope, internalNonce, credentialId, siteId, selectedCamera } = props;
  const keys = [
    [
      'ppe-monitoring',
      apiUrl,
      sessionScope,
      internalNonce,
      siteId,
      'cameras',
      selectedCamera.id,
      'regions',
    ],
    ['ppe-monitoring', apiUrl, sessionScope, internalNonce, siteId, 'cameras-for-region'],
    ['ppe-monitoring', apiUrl, sessionScope, credentialId, siteId, 'zones'],
    ['zone-admin', apiUrl, sessionScope, siteId, selectedCamera.id],
  ];
  for (const queryKey of keys) {
    queryClient.invalidateQueries({ queryKey });
  }
  queryClient.invalidateQueries({
    predicate: ({ queryKey }) =>
      queryKey[0] === 'camera-setup' &&
      queryKey[1] === apiUrl &&
      queryKey[2] === sessionScope &&
      queryKey[4] === credentialId &&
      (queryKey[6] === 'ppe-policy' ||
        (queryKey[6] === siteId &&
          (queryKey[7] === 'cameras' ||
            (queryKey[7] === 'selected-camera' && queryKey[8] === selectedCamera.id) ||
            (queryKey[7] === 'application-status' && queryKey[8] === selectedCamera.id)))),
  });
}

const drawerClientKeys = new WeakMap<SmartSiteManagementClient, number>();
let nextDrawerClientKey = 0;

export function ZonePpeCameraRegionDrawer(props: ZonePpeCameraRegionDrawerProps) {
  const client = useMemo(
    () => props.client ?? new SmartSiteManagementClient(props.apiUrl),
    [props.apiUrl, props.client],
  );
  let clientKey = drawerClientKeys.get(client);
  if (clientKey === undefined) {
    clientKey = ++nextDrawerClientKey;
    drawerClientKeys.set(client, clientKey);
  }
  const drawerScopeKey = [
    clientKey,
    props.apiUrl.trim(),
    props.token.trim(),
    props.sessionScope.trim(),
    props.credentialId,
    props.internalNonce,
    props.siteId.trim(),
    props.selectedCamera.id.trim(),
    props.selectedZone.id.trim(),
    props.editingRegion
      ? `${props.editingRegion.id}:${props.editingRegion.draftBaseVersion ?? props.editingRegion.version}`
      : 'create',
  ].join('::');
  // Unmounting the previous owner/scope aborts its write and suppresses callbacks.
  return <ZonePpeCameraRegionDrawerContent key={drawerScopeKey} {...props} client={client} />;
}

function ZonePpeCameraRegionDrawerContent(
  props: ZonePpeCameraRegionDrawerProps & { client: SmartSiteManagementClient },
) {
  registerRegionPolygonDrawerCatalog();
  const {
    siteId,
    selectedCamera,
    selectedZone,
    frozenReference,
    candidateReference,
    editingRegion,
    lastSavedDraft,
    saveDisabled = false,
    isLoadingReference = false,
    onRequestFreshReference,
    onDraftStateChange,
  } = props;
  const { t } = useTranslation(SAFETY_NAMESPACE);
  const queryClient = useQueryClient();
  const client = props.client;
  const [policyDraft, setPolicyDraft] = useState<Parameters<typeof PolicyFields>[0]['value']>({
    mode: '',
  });
  const savedPolicy = useQuery({
    queryKey: [
      'region-create-policy',
      props.apiUrl,
      props.sessionScope,
      props.credentialId,
      props.internalNonce,
      siteId,
      selectedCamera.id,
      frozenReference.configurationVersion,
    ],
    queryFn: ({ signal }) =>
      client.readSavedPpePolicy(props.token, siteId, selectedCamera.id, null, { signal }),
    enabled: !editingRegion,
    retry: false,
  });
  const usesV2 = Boolean(savedPolicy.data?.policy);
  const policyError = savedPolicy.error;
  const { onScopeRevoked } = props;
  useEffect(() => {
    if (
      policyError instanceof ApiError &&
      [401, 403, 404].includes(policyError.status ?? 0) &&
      policyError.status !== undefined
    ) {
      onScopeRevoked(policyError.status);
    }
  }, [policyError, onScopeRevoked]);
  const ppePolicy = parseRegionPpePolicy(policyDraft);
  const savedCameraPolicy = parseSavedCameraPolicy(savedPolicy.data);
  const createRegionPreview =
    usesV2 && policyDraft.mode ? resolveDraftEffectivePreview(savedCameraPolicy, ppePolicy) : null;
  const policyReady = Boolean(
    editingRegion ||
    (savedPolicy.isSuccess &&
      !savedPolicy.isFetching &&
      savedPolicy.data.configurationVersion === frozenReference.configurationVersion &&
      (!usesV2 || ppePolicy)),
  );

  const initialPoints = useMemo(() => editingRegion?.initialPoints ?? [], [editingRegion]);
  const [draftPoints, setDraftPoints] = useState<NormalizedPoint[]>(() =>
    initialPoints.map(([x, y]) => [x, y]),
  );
  const [confirmedConsentKey, setConfirmedConsentKey] = useState<string | null>(null);
  const [validationErrorKey, setValidationErrorKey] = useState<
    RegionReferenceValidationErrorKey | RegionPolygonValidationKey | null
  >(null);
  const [serverErrorKey, setServerErrorKey] = useState<RegionPolygonDrawerErrorKey | null>(null);
  const [serverConflict, setServerConflict] = useState<RegionSaveConflictClassification | null>(
    null,
  );
  const [serverErrorKind, setServerErrorKind] = useState<
    'SAVE_TIMEOUT' | 'SAVE_NETWORK_LOST' | null
  >(null);
  const [timeoutChecked, setTimeoutChecked] = useState(false);
  const [checkingSave, setCheckingSave] = useState(false);
  const [checkFailed, setCheckFailed] = useState(false);
  const [postConflictAcceptedRefIdentity, setPostConflictAcceptedRefIdentity] = useState<
    string | null
  >(null);
  const serverErrorAlertRef = useRef<HTMLDivElement>(null);
  const [serverErrorFocusSeq, setServerErrorFocusSeq] = useState(0);
  const lastFocusedServerErrorSeqRef = useRef(0);
  const queueServerErrorFocus = () => setServerErrorFocusSeq((seq) => seq + 1);

  const validationError = validationErrorKey ? t(validationErrorKey) : null;
  const serverError = serverErrorKey ? t(serverErrorKey) : null;

  useEffect(() => {
    if (
      !serverError ||
      serverErrorFocusSeq === 0 ||
      serverErrorFocusSeq === lastFocusedServerErrorSeqRef.current
    ) {
      return;
    }
    const alertEl = serverErrorAlertRef.current;
    if (!alertEl) return;
    lastFocusedServerErrorSeqRef.current = serverErrorFocusSeq;
    alertEl.focus({ preventScroll: true });
    alertEl.scrollIntoView?.({ block: 'center', behavior: 'instant' });
  }, [serverError, serverErrorFocusSeq]);

  const isReferenceExpired = useConfigurationReferenceExpired(frozenReference);
  const isCandidateExpired = useConfigurationReferenceExpired(candidateReference);
  const currentDraftKey = JSON.stringify(draftPoints);
  const currentConsentBindingKey = `${getConfigurationReferenceIdentity(frozenReference)}::${currentDraftKey}`;
  const isReferenceScopeValid = isConfigurationReferenceScopeMatched(
    frozenReference,
    siteId,
    selectedCamera,
  );
  const isReferenceViewConfirmed =
    !isReferenceExpired &&
    isReferenceScopeValid &&
    confirmedConsentKey === currentConsentBindingKey;

  const isMountedRef = useRef(true);
  const contextRef = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    contextRef.current?.focus({ preventScroll: true });
    contextRef.current?.scrollIntoView?.({ block: 'start' });
  }, []);
  const abortControllerRef = useRef<AbortController | null>(null);
  const submittingRef = useRef(false);
  const checkingSaveRef = useRef(false);
  const onDraftStateChangeRef = useRef(onDraftStateChange);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      submittingRef.current = false;
      checkingSaveRef.current = false;
      abortControllerRef.current?.abort();
      onDraftStateChangeRef.current?.({ dirty: false, saving: false });
    };
  }, []);

  const createRegionMutation = useMutation({
    retry: false,
    mutationFn: async (submittedPoints: NormalizedPoint[]) => {
      try {
        const geoErrorKey = validatePolygonGeometry(submittedPoints);
        if (geoErrorKey) throw new LocalRegionValidationError(geoErrorKey);
        const submittedDraftKey = JSON.stringify(submittedPoints);
        if (submittedDraftKey === lastSavedDraft) {
          throw new LocalRegionValidationError('regionSetup.validation.alreadySaved');
        }
        if (
          isConfigurationReferenceExpiredAt(frozenReference, Date.now()) ||
          !isConfigurationReferenceScopeMatched(frozenReference, siteId, selectedCamera)
        ) {
          throw new LocalRegionValidationError('regionSetup.error.referenceExpired');
        }
        const submittedConsentKey = `${getConfigurationReferenceIdentity(frozenReference)}::${submittedDraftKey}`;
        if (!isReferenceViewConfirmed || confirmedConsentKey !== submittedConsentKey) {
          throw new Error('regionSetup.error.saveDefault');
        }
        const confirmReferenceView: true = isReferenceViewConfirmed;

        const controller = new AbortController();
        abortControllerRef.current = controller;
        const freshCamera = await client.getCamera(props.token, siteId, selectedCamera.id, {
          signal: controller.signal,
        });

        if (!isMountedRef.current || controller.signal.aborted) {
          throw new LocalRegionValidationError('regionSetup.error.cancelled');
        }
        if (
          isConfigurationReferenceExpiredAt(frozenReference, Date.now()) ||
          !isConfigurationReferenceScopeMatched(frozenReference, siteId, selectedCamera)
        ) {
          throw new LocalRegionValidationError('regionSetup.error.referenceExpired');
        }
        if (
          freshCamera.id !== selectedCamera.id ||
          freshCamera.siteId !== siteId ||
          freshCamera.status !== 'ACTIVE' ||
          freshCamera.externalId !== selectedCamera.externalId ||
          freshCamera.externalId !== frozenReference.frame.cameraExternalId
        ) {
          throw new LocalRegionValidationError('regionSetup.error.cameraChangedOrInactive');
        }

        const expectedConfigurationVersion = frozenReference.configurationVersion;
        if (
          frozenReference.issuedReference.configurationVersion !== expectedConfigurationVersion ||
          (editingRegion &&
            editingRegion.expectedConfigurationVersion !== expectedConfigurationVersion) ||
          freshCamera.configurationVersion !== expectedConfigurationVersion
        ) {
          throw new ApiError('http', 'Configuration version conflict', 409);
        }

        const reqOpts = { signal: controller.signal };
        const baseCommand = {
          expectedConfigurationVersion,
          referenceId: frozenReference.issuedReference.referenceId,
          viewRevision: frozenReference.issuedReference.viewRevision,
          confirmReferenceView,
          polygon: { coordinates: submittedPoints },
        };
        if (editingRegion) {
          return await client.updateReferencePolygon(
            props.token,
            siteId,
            selectedCamera.id,
            editingRegion.id,
            baseCommand,
            reqOpts,
          );
        }
        const createCommand = { ...baseCommand, zoneId: selectedZone.id };
        if (usesV2 && ppePolicy) {
          return await client.createPolicyReferenceRegion(
            props.token,
            siteId,
            selectedCamera.id,
            { ...createCommand, ppePolicy },
            reqOpts,
          );
        }
        return await client.createReferenceRegion(
          props.token,
          siteId,
          selectedCamera.id,
          createCommand,
          reqOpts,
        );
      } finally {
        submittingRef.current = false;
      }
    },
    onSuccess: (data: ReferenceRegionMutationResponse, submittedPoints: NormalizedPoint[]) => {
      if (!isMountedRef.current) return;
      let confirmed: boolean;
      try {
        const confirmation = parseRegionGeometryConfirmation(data.region?.geometryConfirmation);
        confirmed =
          confirmation.status === 'MANUALLY_CONFIRMED' &&
          confirmation.referenceId === frozenReference.issuedReference.referenceId &&
          confirmation.viewRevision === frozenReference.issuedReference.viewRevision;
      } catch {
        confirmed = false;
      }
      if (
        !confirmed ||
        data.configurationVersion !== frozenReference.configurationVersion + 1 ||
        data.region.cameraId !== selectedCamera.id ||
        data.region.zoneId !== selectedZone.id ||
        (editingRegion && data.region.id !== editingRegion.id)
      ) {
        setServerConflict(null);
        setServerErrorKey('regionSetup.error.wrongScope');
        return;
      }
      setPostConflictAcceptedRefIdentity(null);
      invalidateRegionMutationQueries(queryClient, props);
      props.onSaveSuccess(
        data,
        JSON.stringify(submittedPoints),
        submittedPoints.map(([x, y]) => [x, y]),
      );
    },
    onError: (err: unknown) => {
      if (!isMountedRef.current) return;
      if (err instanceof ApiError) {
        if (err.status === 401 || err.status === 403 || err.status === 404) {
          props.onScopeRevoked(err.status);
          return;
        }
        if (err.status === 409) {
          const conflict = classifyRegionSaveConflict(err, Boolean(editingRegion));
          setPostConflictAcceptedRefIdentity(null);
          setServerErrorKind(null);
          setTimeoutChecked(false);
          setServerErrorKey(conflict.errorKey);
          setServerConflict(conflict);
          queueServerErrorFocus();
          if (conflict.shouldInvalidateQueries) {
            invalidateRegionMutationQueries(queryClient, props);
          }
          if (conflict.shouldInvalidatePolicyQuery) {
            queryClient.invalidateQueries({
              queryKey: [
                'region-create-policy',
                props.apiUrl,
                props.sessionScope,
                props.credentialId,
                props.internalNonce,
                siteId,
                selectedCamera.id,
              ],
            });
          }
          return;
        }
        if (err.code === 'cancelled') return;
        if (err.code === 'timeout' || err.status === 408 || err.status === 504) {
          setPostConflictAcceptedRefIdentity(null);
          setServerConflict(null);
          setServerErrorKind('SAVE_TIMEOUT');
          setCheckFailed(false);
          setTimeoutChecked(false);
          setServerErrorKey(
            editingRegion ? 'regionSetup.error.saveTimeoutEdit' : 'regionSetup.error.saveTimeout',
          );
          queueServerErrorFocus();
          return;
        }
        if (err.code === 'network' || err.status === 502 || err.status === 503) {
          setPostConflictAcceptedRefIdentity(null);
          setServerConflict(null);
          setServerErrorKind('SAVE_NETWORK_LOST');
          setCheckFailed(false);
          setTimeoutChecked(false);
          setServerErrorKey(
            editingRegion
              ? 'regionSetup.error.saveNetworkLostEdit'
              : 'regionSetup.error.saveNetworkLost',
          );
          queueServerErrorFocus();
          return;
        }
      }
      if (err instanceof Error && err.name === 'AbortError') return;
      setPostConflictAcceptedRefIdentity(null);
      setServerConflict(null);
      setServerErrorKind(null);
      setTimeoutChecked(false);
      setServerErrorKey(
        err instanceof LocalRegionValidationError ? err.errorKey : 'regionSetup.error.saveDefault',
      );
      queueServerErrorFocus();
    },
  });

  const handleDraftPointsChange = (nextPoints: NormalizedPoint[]) => {
    setConfirmedConsentKey(null);
    setDraftPoints(nextPoints);
  };

  const isBlockedByConflictReload = Boolean(serverConflict?.allowReferenceReload);
  const isUncertainSaveError =
    serverErrorKind === 'SAVE_TIMEOUT' || serverErrorKind === 'SAVE_NETWORK_LOST';
  const isBlockedByUncertainSave = isUncertainSaveError && !timeoutChecked;

  const handleCheckTimeoutSavedStatus = async () => {
    if (
      submittingRef.current ||
      checkingSaveRef.current ||
      createRegionMutation.isPending ||
      checkingSave
    ) {
      return;
    }
    checkingSaveRef.current = true;
    const controller = new AbortController();
    abortControllerRef.current = controller;
    setCheckingSave(true);
    setTimeoutChecked(false);
    setCheckFailed(false);
    try {
      const fresh = await client.getCamera(props.token, siteId, selectedCamera.id, {
        signal: controller.signal,
      });
      if (!isMountedRef.current || controller.signal.aborted) return;
      if (
        fresh.id !== selectedCamera.id ||
        fresh.siteId !== siteId ||
        fresh.externalId !== selectedCamera.externalId ||
        fresh.status !== 'ACTIVE'
      ) {
        setCheckFailed(true);
        queueServerErrorFocus();
        return;
      }
      if (fresh.configurationVersion !== frozenReference.configurationVersion) {
        invalidateRegionMutationQueries(queryClient, props);
        const conflict = classifyRegionSaveConflict(
          new ApiError('http', 'Configuration version conflict', 409),
          Boolean(editingRegion),
        );
        setServerErrorKind(null);
        setServerConflict(conflict);
        setServerErrorKey(conflict.errorKey);
        queueServerErrorFocus();
        return;
      }
      queryClient.invalidateQueries({
        queryKey: [
          'ppe-monitoring',
          props.apiUrl,
          props.sessionScope,
          props.internalNonce,
          siteId,
          'cameras',
          selectedCamera.id,
          'regions',
        ],
      });
      if (!editingRegion) await savedPolicy.refetch({ throwOnError: true });
      if (isMountedRef.current && !controller.signal.aborted) {
        setTimeoutChecked(true);
        queueServerErrorFocus();
      }
    } catch (error) {
      if (!isMountedRef.current || controller.signal.aborted) return;
      if (
        error instanceof ApiError &&
        (error.status === 401 || error.status === 403 || error.status === 404)
      ) {
        props.onScopeRevoked(error.status);
        return;
      }
      setCheckFailed(true);
      queueServerErrorFocus();
    } finally {
      checkingSaveRef.current = false;
      if (isMountedRef.current) setCheckingSave(false);
    }
  };

  const handleSaveRegion = () => {
    if (
      saveDisabled ||
      submittingRef.current ||
      checkingSaveRef.current ||
      createRegionMutation.isPending ||
      checkingSave ||
      !policyReady ||
      isBlockedByConflictReload ||
      isBlockedByUncertainSave
    ) {
      return;
    }
    if (
      isConfigurationReferenceExpiredAt(frozenReference, Date.now()) ||
      !isConfigurationReferenceScopeMatched(frozenReference, siteId, selectedCamera)
    ) {
      return setValidationErrorKey('regionSetup.error.referenceExpired');
    }
    const geoErrorKey = validatePolygonGeometry(draftPoints);
    if (geoErrorKey) return setValidationErrorKey(geoErrorKey);
    if (currentDraftKey === lastSavedDraft) {
      return setValidationErrorKey('regionSetup.validation.alreadySaved');
    }
    if (!isReferenceViewConfirmed) return;
    submittingRef.current = true;
    setValidationErrorKey(null);
    setServerConflict(null);
    setServerErrorKind(null);
    setTimeoutChecked(false);
    setServerErrorKey(null);
    createRegionMutation.mutate(draftPoints.map(([x, y]) => [x, y]));
  };

  const handleAcceptCandidate = () => {
    if (
      !candidateReference ||
      createRegionMutation.isPending ||
      isConfigurationReferenceExpiredAt(candidateReference, Date.now()) ||
      !isConfigurationReferenceScopeMatched(candidateReference, siteId, selectedCamera)
    ) {
      return;
    }
    const acceptedAfterEditConflict = Boolean(
      editingRegion &&
      (serverConflict?.allowReferenceReload ||
        (Boolean(serverError) && (isReferenceRevisionStale || isReferenceExpired))),
    );
    const acceptedRefIdentity = getConfigurationReferenceIdentity(candidateReference);
    setConfirmedConsentKey(null);
    setValidationErrorKey(null);
    setServerConflict(null);
    setServerErrorKind(null);
    setTimeoutChecked(false);
    setServerErrorKey(null);
    setPostConflictAcceptedRefIdentity(acceptedAfterEditConflict ? acceptedRefIdentity : null);
    props.onAcceptCandidateReference(candidateReference);
  };

  const { width, height, imageDataUrl } = frozenReference.frame;
  const hasPolicyDraft = Boolean(!editingRegion && usesV2 && policyDraft.mode !== '');
  const canvasFrame = useMemo(
    () => ({ width, height, imageDataUrl }),
    [height, imageDataUrl, width],
  );
  const targetCameraVersion = Math.max(
    selectedCamera.configurationVersion,
    editingRegion?.expectedConfigurationVersion ?? 0,
    !editingRegion && savedPolicy.isSuccess ? savedPolicy.data.configurationVersion : 0,
  );
  const isReferenceRevisionStale =
    frozenReference.configurationVersion !== selectedCamera.configurationVersion ||
    Boolean(
      editingRegion &&
      editingRegion.expectedConfigurationVersion !== frozenReference.configurationVersion,
    ) ||
    Boolean(
      !editingRegion &&
      savedPolicy.isSuccess &&
      savedPolicy.data.configurationVersion !== frozenReference.configurationVersion,
    );
  const geometryErrorKey = draftPoints.length >= 3 ? validatePolygonGeometry(draftPoints) : null;
  const isConsentDisabled =
    createRegionMutation.isPending || isReferenceExpired || !isReferenceScopeValid;
  const canRecoverByReferenceReload =
    !isBlockedByUncertainSave &&
    serverConflict?.kind !== 'GATE_CAMERA_UNSUPPORTED' &&
    serverConflict?.kind !== 'MAX_ACTIVE_REGIONS' &&
    serverConflict?.kind !== 'ZONE_POLICY_HISTORY_UNAVAILABLE';
  const needsReferenceReloadAfterError = Boolean(
    canRecoverByReferenceReload && (isReferenceRevisionStale || isReferenceExpired),
  );
  const canReloadReferenceForServerError = Boolean(
    serverConflict?.allowReferenceReload ||
    serverErrorKey === 'regionSetup.error.referenceExpired' ||
    needsReferenceReloadAfterError,
  );
  const showReloadInServerErrorAlert = Boolean(
    onRequestFreshReference && !candidateReference && canReloadReferenceForServerError,
  );
  const showStaleRecoveryNoteInServerError = Boolean(
    showReloadInServerErrorAlert &&
    !serverConflict?.allowReferenceReload &&
    serverErrorKey !== 'regionSetup.error.referenceExpired' &&
    needsReferenceReloadAfterError,
  );
  const canSavePolygon =
    !saveDisabled &&
    isReferenceViewConfirmed &&
    policyReady &&
    !isReferenceRevisionStale &&
    !geometryErrorKey &&
    !isBlockedByConflictReload &&
    !isBlockedByUncertainSave &&
    !checkingSave;
  const showRetrySaveInServerErrorAlert = Boolean(
    canSavePolygon &&
    draftPoints.length >= 3 &&
    !isReferenceExpired &&
    currentDraftKey !== lastSavedDraft &&
    ((isUncertainSaveError && timeoutChecked) ||
      (!serverConflict &&
        !isUncertainSaveError &&
        serverErrorKey === 'regionSetup.error.saveDefault')),
  );
  const showStaleRevisionBanner = Boolean(
    !serverError &&
    (isReferenceRevisionStale || isReferenceExpired) &&
    onRequestFreshReference &&
    !candidateReference,
  );
  const isPostConflictReconfirmPending = Boolean(
    editingRegion &&
    isReferenceScopeValid &&
    postConflictAcceptedRefIdentity &&
    postConflictAcceptedRefIdentity === getConfigurationReferenceIdentity(frozenReference) &&
    !candidateReference &&
    !serverError &&
    !isReferenceExpired &&
    !isReferenceRevisionStale &&
    !isReferenceViewConfirmed &&
    draftPoints.length > 0 &&
    currentDraftKey !== lastSavedDraft,
  );
  const reconfirmRef = useRef<HTMLDivElement>(null);
  const consentRef = useRef<HTMLInputElement>(null);
  const reviewing = Boolean(candidateReference);
  const wasReviewing = useRef(reviewing);
  useEffect(() => {
    const reviewClosed = wasReviewing.current && !reviewing;
    wasReviewing.current = reviewing;
    if (reviewing || document.activeElement !== document.body) return;
    if (!reviewClosed && !isPostConflictReconfirmPending) return;
    const consent = consentRef.current;
    const target =
      reconfirmRef.current ??
      serverErrorAlertRef.current ??
      (consent && !consent.disabled && !consent.checked ? consent : contextRef.current);
    target?.focus({ preventScroll: true });
    target?.scrollIntoView?.({ block: 'center' });
  }, [reviewing, isPostConflictReconfirmPending]);
  // A revalidation may only change consent, with no polygon edit. Keep
  // unresolved saves, but an expired replacement is not a pending edit.
  const hasPendingRevalidationOrError = Boolean(
    currentDraftKey !== lastSavedDraft &&
    isReferenceScopeValid &&
    draftPoints.length > 0 &&
    (isBlockedByUncertainSave ||
      isBlockedByConflictReload ||
      (editingRegion && (isReferenceViewConfirmed || isPostConflictReconfirmPending))),
  );
  const isDirty =
    (currentDraftKey !== JSON.stringify(initialPoints) && currentDraftKey !== lastSavedDraft) ||
    hasPolicyDraft ||
    hasPendingRevalidationOrError;
  useEffect(() => {
    onDraftStateChangeRef.current = onDraftStateChange;
    onDraftStateChange?.({
      dirty: isDirty,
      saving: createRegionMutation.isPending || checkingSave,
    });
  }, [isDirty, createRegionMutation.isPending, checkingSave, onDraftStateChange]);
  const reloadReferenceButtonLabel =
    serverConflict?.kind !== 'REFERENCE_INVALID' &&
    targetCameraVersion > frozenReference.configurationVersion
      ? t('regionSetup.error.409ReloadBtn', { version: targetCameraVersion })
      : t('regionSetup.error.409ReloadFreshBtn');
  const hasPpePolicyControls = Boolean(
    !editingRegion &&
    usesV2 &&
    savedPolicy.isSuccess &&
    !savedPolicy.isFetching &&
    savedPolicy.data?.configurationVersion === frozenReference.configurationVersion,
  );
  const saveReadinessHint = isReferenceExpired
    ? t('regionSetup.drawer.readinessExpired')
    : currentDraftKey === lastSavedDraft
      ? t('regionSetup.drawer.readinessAlreadySaved')
      : isReferenceRevisionStale
        ? t('regionSetup.drawer.readinessRevisionStale', {
            refVersion: frozenReference.configurationVersion,
            camVersion: targetCameraVersion,
          })
        : isBlockedByConflictReload
          ? t('regionSetup.error.readinessConflictReload')
          : isBlockedByUncertainSave
            ? t(
                serverErrorKind === 'SAVE_NETWORK_LOST'
                  ? 'regionSetup.error.readinessNetworkCheck'
                  : 'regionSetup.error.readinessTimeoutCheck',
              )
            : draftPoints.length < 3
              ? t('regionSetup.drawer.readinessMinPoints', { remaining: 3 - draftPoints.length })
              : geometryErrorKey
                ? t(geometryErrorKey)
                : !isReferenceViewConfirmed
                  ? isPostConflictReconfirmPending
                    ? t('regionSetup.error.readinessConflictReconfirm', {
                        version: frozenReference.configurationVersion,
                      })
                    : t('regionSetup.drawer.readinessConfirmView')
                  : !policyReady
                    ? t('regionSetup.drawer.readinessPolicy')
                    : isUncertainSaveError && timeoutChecked
                      ? t('regionSetup.error.readinessRetryNow')
                      : t('regionSetup.drawer.readinessReady');

  const cameraDisplayLabel =
    selectedCamera.name.trim() && selectedCamera.name.trim() !== selectedCamera.code.trim()
      ? `${selectedCamera.name} · ${selectedCamera.code}`
      : selectedCamera.code;
  const authoringContextSummary = editingRegion
    ? t('regionSetup.drawer.imageContextEditingSummary', {
        zoneName: selectedZone.name,
        regionVersion: editingRegion.version,
        cameraLabel: cameraDisplayLabel,
        sourceKind: frozenReference.sourceKind,
        version: frozenReference.configurationVersion,
        width,
        height,
      })
    : t('regionSetup.drawer.imageContextSummary', {
        zoneName: selectedZone.name,
        cameraLabel: cameraDisplayLabel,
        sourceKind: frozenReference.sourceKind,
        version: frozenReference.configurationVersion,
        width,
        height,
      });

  return (
    <div className="min-w-0 space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 min-w-0">
        <div className="min-w-0 flex-1 basis-[14rem] space-y-0.5">
          <p
            data-testid="polygon-authoring-context"
            ref={contextRef}
            tabIndex={-1}
            title={authoringContextSummary}
            className="scroll-mt-24 min-w-0 break-words [overflow-wrap:anywhere] text-xs sm:text-sm font-semibold leading-snug text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2"
          >
            {authoringContextSummary}
          </p>
          <details
            data-testid="polygon-authoring-tech-details"
            className="text-[11px] text-slate-500"
          >
            <summary className="min-h-7 py-0.5 sm:min-h-0 sm:py-0 cursor-pointer select-none font-medium text-slate-500 hover:text-slate-800">
              {t('regionSetup.drawer.technicalDetailsSummary')}
            </summary>
            <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-0.5 font-mono text-[11px] text-slate-600 break-all">
              <span className="select-all">
                {t('regionSetup.drawer.technicalZoneCode', { code: selectedZone.code })}
              </span>
              <span className="text-slate-500 select-all">
                {t('regionSetup.drawer.technicalZoneId', { id: selectedZone.id })}
              </span>
              <span className="text-slate-500 select-all">
                {t('regionSetup.drawer.technicalSourceId', { id: selectedCamera.externalId })}
              </span>
              {editingRegion && (
                <span className="text-slate-500 select-all">
                  {t('regionSetup.drawer.technicalRegionId', {
                    id: editingRegion.id,
                    version: editingRegion.version,
                  })}
                </span>
              )}
            </div>
          </details>
        </div>
        <RegionPolygonTaskTour
          apiUrl={props.apiUrl}
          sessionScope={props.sessionScope}
          credentialId={props.credentialId}
          internalNonce={props.internalNonce}
          siteId={siteId}
          selectedCamera={selectedCamera}
          selectedZone={selectedZone}
          frozenReference={frozenReference}
          editingRegion={editingRegion}
          tourUserId={props.tourUserId}
          isReferenceExpired={isReferenceExpired}
          isSaving={createRegionMutation.isPending}
          hasPpePolicyControls={hasPpePolicyControls}
        />
      </div>
      {candidateReference && (
        <CameraRegionCandidateReviewPanel
          candidateReference={candidateReference}
          isCandidateExpired={isCandidateExpired}
          draftPoints={draftPoints}
          isSaving={createRegionMutation.isPending}
          onAcceptCandidate={handleAcceptCandidate}
          onCancelReview={props.onCancelCandidateReview}
        />
      )}
      <RegionPolygonCanvasEditor
        hasPendingChanges={isDirty}
        points={draftPoints}
        initialPoints={initialPoints}
        lastSavedDraft={lastSavedDraft}
        editingRegion={
          editingRegion ? { id: editingRegion.id, version: editingRegion.version } : null
        }
        frame={canvasFrame}
        isImageStale={isReferenceExpired}
        isSaving={createRegionMutation.isPending}
        canSave={canSavePolygon}
        saveReadinessHint={saveReadinessHint}
        inspectorSlot={
          <div data-tour-anchor="polygon-frozen-reference" className="min-w-0 space-y-2.5">
            {editingRegion?.needsViewRevalidation && (
              <div
                role="status"
                data-testid="polygon-revalidation-banner"
                className="rounded-lg border border-amber-300 bg-amber-50 p-2.5 text-xs text-amber-950 flex items-start gap-2"
              >
                <IconAlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
                <span className="min-w-0 break-words">
                  {t('regionSetup.drawer.revalidationBanner')}
                </span>
              </div>
            )}
            {validationError && (
              <div
                role="alert"
                className="rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-800 flex items-center gap-2"
              >
                <IconAlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />
                <span>{validationError}</span>
              </div>
            )}
            {serverError && (
              <div
                ref={serverErrorAlertRef}
                tabIndex={-1}
                role="alert"
                data-testid="polygon-server-error"
                data-conflict-kind={serverConflict?.kind ?? undefined}
                data-error-kind={serverErrorKind ?? undefined}
                className="scroll-mt-24 rounded-lg border border-red-200 bg-red-50 p-2.5 text-xs text-red-800 space-y-2 focus:outline-2 focus:outline-offset-2 focus:outline-red-900"
              >
                <div className="flex items-start gap-2">
                  <IconAlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-red-600" />
                  <span className="min-w-0 break-words">{serverError}</span>
                </div>
                {isUncertainSaveError && timeoutChecked && (
                  <p
                    role="status"
                    data-testid="polygon-timeout-checked-note"
                    className="rounded-md border border-red-200/80 bg-white/80 px-2 py-1.5 text-xs text-slate-700 break-words"
                  >
                    {t('regionSetup.error.timeoutCheckedNote')}
                  </p>
                )}
                {isUncertainSaveError && checkFailed && (
                  <p data-testid="polygon-timeout-check-failed">
                    {t('regionSetup.error.timeoutCheckFailed')}
                  </p>
                )}
                {isUncertainSaveError && !timeoutChecked && (
                  <div className="flex justify-end">
                    <button
                      type="button"
                      data-testid="polygon-timeout-check-saved"
                      disabled={createRegionMutation.isPending || checkingSave}
                      aria-busy={checkingSave}
                      onClick={handleCheckTimeoutSavedStatus}
                      className="inline-flex min-h-11 sm:min-h-8 items-center justify-center rounded-lg border border-red-300 bg-white px-3 py-1 text-xs font-semibold text-red-900 hover:bg-red-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-900 transition-colors cursor-pointer disabled:opacity-50"
                    >
                      {t('regionSetup.error.timeoutCheckBtn')}
                    </button>
                  </div>
                )}
                {showRetrySaveInServerErrorAlert && (
                  <div className="flex justify-end">
                    <button
                      type="button"
                      data-testid="polygon-error-retry-save"
                      disabled={createRegionMutation.isPending || checkingSave}
                      aria-busy={createRegionMutation.isPending || undefined}
                      onClick={handleSaveRegion}
                      className="inline-flex min-h-11 sm:min-h-8 items-center justify-center rounded-lg border border-red-300 bg-white px-3 py-1 text-xs font-semibold text-red-900 hover:bg-red-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-900 transition-colors cursor-pointer disabled:opacity-50"
                    >
                      {t('regionSetup.error.retrySaveBtn')}
                    </button>
                  </div>
                )}
                {showStaleRecoveryNoteInServerError && (
                  <p
                    role="status"
                    data-testid="polygon-error-stale-recovery-note"
                    className="rounded-md border border-red-200/80 bg-white/80 px-2 py-1.5 text-xs text-slate-700 break-words"
                  >
                    {isReferenceRevisionStale
                      ? t('regionSetup.error.staleRevisionRecoveryNote', {
                          refVersion: frozenReference.configurationVersion,
                          camVersion: targetCameraVersion,
                        })
                      : t('regionSetup.error.expiredReferenceRecoveryNote')}
                  </p>
                )}
                {showReloadInServerErrorAlert && (
                  <div className="flex justify-end">
                    <button
                      type="button"
                      data-testid="polygon-conflict-reload-reference"
                      disabled={isLoadingReference || createRegionMutation.isPending}
                      onClick={onRequestFreshReference}
                      className="inline-flex min-h-11 sm:min-h-8 items-center justify-center rounded-lg border border-red-300 bg-white px-3 py-1 text-xs font-semibold text-red-900 hover:bg-red-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-red-900 transition-colors cursor-pointer disabled:opacity-50"
                    >
                      {reloadReferenceButtonLabel}
                    </button>
                  </div>
                )}
              </div>
            )}
            {showStaleRevisionBanner && (
              <div
                role="status"
                data-testid="polygon-stale-revision-banner"
                className="rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-950 space-y-2"
              >
                <p className="min-w-0 break-words">
                  {isReferenceRevisionStale
                    ? t('regionSetup.drawer.readinessRevisionStale', {
                        refVersion: frozenReference.configurationVersion,
                        camVersion: targetCameraVersion,
                      })
                    : t('regionSetup.drawer.readinessExpired')}
                </p>
                <div className="flex justify-end">
                  <button
                    type="button"
                    data-testid="polygon-stale-reload-reference"
                    disabled={isLoadingReference || createRegionMutation.isPending}
                    onClick={onRequestFreshReference}
                    className="inline-flex min-h-11 sm:min-h-8 items-center justify-center rounded-lg border border-amber-300 bg-white px-3 py-1 text-xs font-semibold text-amber-950 hover:bg-amber-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-900 transition-colors cursor-pointer disabled:opacity-50"
                  >
                    {reloadReferenceButtonLabel}
                  </button>
                </div>
              </div>
            )}
            {editingRegion && (
              <p className="rounded-lg border border-slate-200/80 bg-white px-2.5 py-2 text-xs text-slate-600 break-words">
                {t('regionSetup.drawer.editGeometryPpeNote')}
              </p>
            )}
            {!editingRegion &&
              (savedPolicy.isError ? (
                <div
                  role="alert"
                  className="rounded-lg border border-rose-200 bg-rose-50 p-2.5 text-xs text-rose-900 flex flex-wrap items-center justify-between gap-2"
                >
                  <span>{t('cameraPpe.error')}</span>
                  <button
                    type="button"
                    disabled={savedPolicy.isFetching}
                    aria-busy={savedPolicy.isFetching || undefined}
                    className={`${CAMERA_BUTTON_STYLES.compactSecondary} min-h-11 sm:min-h-8`}
                    onClick={() => {
                      if (savedPolicy.isFetching) return;
                      void savedPolicy.refetch();
                    }}
                  >
                    {t(savedPolicy.isFetching ? 'cameraPpe.retrying' : 'cameraPpe.retry')}
                  </button>
                </div>
              ) : savedPolicy.isPending ? (
                <p role="status">{t('cameraPpe.loading')}</p>
              ) : savedPolicy.data?.configurationVersion !==
                frozenReference.configurationVersion ? (
                !showStaleRevisionBanner && !showReloadInServerErrorAlert && !candidateReference ? (
                  <p
                    role="alert"
                    className="rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-xs text-amber-900"
                  >
                    {t('regionSetup.drawer.readinessRevisionStale', {
                      refVersion: frozenReference.configurationVersion,
                      camVersion:
                        savedPolicy.data?.configurationVersion ??
                        selectedCamera.configurationVersion,
                    })}
                  </p>
                ) : null
              ) : (
                usesV2 && (
                  <fieldset disabled={createRegionMutation.isPending} className="min-w-0 space-y-2">
                    <PolicyFields
                      value={policyDraft}
                      onChange={(nextPolicy) => {
                        setPolicyDraft(nextPolicy);
                        if (serverConflict?.kind === 'PPE_POLICY_CONFLICT') {
                          setServerConflict(null);
                          setServerErrorKey(null);
                        }
                      }}
                      allowInherit
                      label={t('regionSetup.drawer.regionPpePolicyLegend')}
                    />
                    {policyDraft.mode && <EffectivePpePreviewBox effective={createRegionPreview} />}
                  </fieldset>
                )
              ))}
            {isPostConflictReconfirmPending && (
              <div
                role="status"
                ref={reconfirmRef}
                tabIndex={-1}
                data-testid="polygon-post-conflict-reconfirm-notice"
                className="focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-800 rounded-lg border border-sky-200 bg-sky-50 p-2.5 text-xs leading-relaxed text-sky-950 space-y-1"
              >
                <p className="font-semibold text-sky-950">
                  {t('regionSetup.error.409AcceptedDraftTitle', {
                    version: frozenReference.configurationVersion,
                  })}
                </p>
                <p className="min-w-0 break-words [overflow-wrap:anywhere]">
                  {t('regionSetup.error.409AcceptedReconfirmNotice')}
                </p>
              </div>
            )}
            <RegionReferenceViewConsentCheckbox
              inputRef={consentRef}
              checked={isReferenceViewConfirmed}
              disabled={isConsentDisabled}
              onCheckedChange={(nextChecked) => {
                if (
                  createRegionMutation.isPending ||
                  isConfigurationReferenceExpiredAt(frozenReference, Date.now()) ||
                  !isReferenceScopeValid
                ) {
                  return;
                }
                setConfirmedConsentKey(nextChecked ? currentConsentBindingKey : null);
              }}
            />
          </div>
        }
        onChangePoints={handleDraftPointsChange}
        onValidationError={setValidationErrorKey}
        onClearServerError={() => {
          if (isBlockedByUncertainSave || isBlockedByConflictReload) return;
          setServerConflict(null);
          setServerErrorKind(null);
          setTimeoutChecked(false);
          setServerErrorKey(null);
        }}
        onSaveRegion={handleSaveRegion}
        onClose={props.onClose}
      />
    </div>
  );
}
