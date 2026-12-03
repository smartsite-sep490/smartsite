import type { ApiError } from '@smartsite/api-client';
import type { RegionPolygonDrawerErrorKey } from './region-polygon-drawer-catalog';

export type RegionSaveConflictKind =
  | 'VERSION_CONFLICT'
  | 'REFERENCE_INVALID'
  | 'ZONE_POLICY_HISTORY_UNAVAILABLE'
  | 'PPE_POLICY_CONFLICT'
  | 'CAMERA_INACTIVE'
  | 'GATE_CAMERA_UNSUPPORTED'
  | 'MAX_ACTIVE_REGIONS'
  | 'OTHER_CONFLICT';

export interface RegionSaveConflictClassification {
  kind: RegionSaveConflictKind;
  errorKey: RegionPolygonDrawerErrorKey;
  allowReferenceReload: boolean;
  shouldInvalidateQueries: boolean;
  shouldInvalidatePolicyQuery: boolean;
}

const PPE_POLICY_CONFLICT_MESSAGES = new Set([
  'camera requires policy configuration bundle v2',
  'new region requires an explicit ppe policy choice',
  'initialize camera ppe policies first',
  'region requires explicit ppe policy adoption',
]);

const VERSION_CONFLICT_MESSAGES = new Set([
  'configuration version changed',
  'configuration version conflict',
  'version conflict',
]);

/** Classifies an HTTP 409 region save error so only version/reference conflicts trigger reference reload. */
export function classifyRegionSaveConflict(
  error: ApiError,
  isEditing: boolean,
): RegionSaveConflictClassification {
  const normalized = (error.backendError?.message ?? error.message ?? '').trim().toLowerCase();

  if (VERSION_CONFLICT_MESSAGES.has(normalized)) {
    return {
      kind: 'VERSION_CONFLICT',
      errorKey: isEditing ? 'regionSetup.error.409Edit' : 'regionSetup.error.409',
      allowReferenceReload: true,
      shouldInvalidateQueries: true,
      shouldInvalidatePolicyQuery: false,
    };
  }

  if (
    normalized === 'camera configuration reference is no longer valid' ||
    normalized.startsWith('camera view changed while reading the image')
  ) {
    return {
      kind: 'REFERENCE_INVALID',
      errorKey: 'regionSetup.error.referenceInvalid',
      allowReferenceReload: true,
      shouldInvalidateQueries: true,
      shouldInvalidatePolicyQuery: false,
    };
  }

  if (normalized === 'zone policy history is unavailable') {
    return {
      kind: 'ZONE_POLICY_HISTORY_UNAVAILABLE',
      errorKey: 'regionSetup.error.zonePolicyHistoryUnavailable',
      allowReferenceReload: false,
      shouldInvalidateQueries: false,
      shouldInvalidatePolicyQuery: false,
    };
  }

  if (PPE_POLICY_CONFLICT_MESSAGES.has(normalized)) {
    return {
      kind: 'PPE_POLICY_CONFLICT',
      errorKey: 'regionSetup.error.ppePolicyConflict',
      allowReferenceReload: false,
      shouldInvalidateQueries: true,
      shouldInvalidatePolicyQuery: true,
    };
  }

  if (normalized === 'camera is inactive') {
    return {
      kind: 'CAMERA_INACTIVE',
      errorKey: 'regionSetup.error.cameraChangedOrInactive',
      allowReferenceReload: false,
      shouldInvalidateQueries: true,
      shouldInvalidatePolicyQuery: false,
    };
  }

  if (normalized === 'gate cameras cannot have observation regions') {
    return {
      kind: 'GATE_CAMERA_UNSUPPORTED',
      errorKey: 'regionSetup.error.gateCameraUnsupported',
      allowReferenceReload: false,
      shouldInvalidateQueries: true,
      shouldInvalidatePolicyQuery: false,
    };
  }

  if (normalized === 'camera has the maximum number of active regions') {
    return {
      kind: 'MAX_ACTIVE_REGIONS',
      errorKey: 'regionSetup.error.maxActiveRegions',
      allowReferenceReload: false,
      shouldInvalidateQueries: true,
      shouldInvalidatePolicyQuery: false,
    };
  }

  return {
    kind: 'OTHER_CONFLICT',
    errorKey: 'regionSetup.error.409Generic',
    allowReferenceReload: false,
    shouldInvalidateQueries: false,
    shouldInvalidatePolicyQuery: false,
  };
}
