import { SourceSetupError } from '@smartsite/api-client';

export type CameraResumeKnownConflictKind =
  'STALE_CONFIGURATION_OR_OWNER' | 'PPE_POLICY_REQUIRED' | 'BROWSER_UPLINK_ACTIVE';

export type CameraResumeKnownConflictCopyKey =
  | 'cameraSource.resumeKnownConflictStale'
  | 'cameraSource.resumeKnownConflictPpeRequired'
  | 'cameraSource.resumeKnownConflictBrowserUplink';

export type CameraResumeErrorClassification =
  | {
      kind: CameraResumeKnownConflictKind;
      isKnownTerminal: true;
      copyKey: CameraResumeKnownConflictCopyKey;
    }
  | {
      kind: 'UNCERTAIN';
      isKnownTerminal: false;
      copyKey: 'cameraSource.resumeError';
    };

const STALE_CONFIGURATION_OR_OWNER_MESSAGES = new Set([
  'accepted camera configuration or source owner changed',
  'camera source revision changed',
  'physical source assignment changed',
  'physical source assignment is required',
  'camera recovery assignment changed',
]);

const PPE_POLICY_REQUIRED_MESSAGES = new Set([
  'camera ppe policy initialization is required',
  'issued camera policy configuration is unavailable',
]);

const KNOWN_CONFLICT_COPY_KEYS: Record<
  CameraResumeKnownConflictKind,
  CameraResumeKnownConflictCopyKey
> = {
  STALE_CONFIGURATION_OR_OWNER: 'cameraSource.resumeKnownConflictStale',
  PPE_POLICY_REQUIRED: 'cameraSource.resumeKnownConflictPpeRequired',
  BROWSER_UPLINK_ACTIVE: 'cameraSource.resumeKnownConflictBrowserUplink',
};

/** Maps a resume mutation failure so only explicit pre-prepare 409 prerequisites reset command state. */
export function classifyCameraResumeError(error: unknown): CameraResumeErrorClassification {
  if (!(error instanceof SourceSetupError) || error.status !== 409 || error.code !== 'CONFLICT') {
    return { kind: 'UNCERTAIN', isKnownTerminal: false, copyKey: 'cameraSource.resumeError' };
  }

  const normalized = (error.backendMessage ?? '').trim().toLowerCase();

  if (STALE_CONFIGURATION_OR_OWNER_MESSAGES.has(normalized)) {
    return {
      kind: 'STALE_CONFIGURATION_OR_OWNER',
      isKnownTerminal: true,
      copyKey: KNOWN_CONFLICT_COPY_KEYS.STALE_CONFIGURATION_OR_OWNER,
    };
  }

  if (PPE_POLICY_REQUIRED_MESSAGES.has(normalized)) {
    return {
      kind: 'PPE_POLICY_REQUIRED',
      isKnownTerminal: true,
      copyKey: KNOWN_CONFLICT_COPY_KEYS.PPE_POLICY_REQUIRED,
    };
  }

  if (
    normalized ===
    'camera has an active browser uplink session; stop it before resuming a physical source'
  ) {
    return {
      kind: 'BROWSER_UPLINK_ACTIVE',
      isKnownTerminal: true,
      copyKey: KNOWN_CONFLICT_COPY_KEYS.BROWSER_UPLINK_ACTIVE,
    };
  }

  return { kind: 'UNCERTAIN', isKnownTerminal: false, copyKey: 'cameraSource.resumeError' };
}

export function getCameraResumeKnownConflictCopyKey(
  kind: CameraResumeKnownConflictKind,
): CameraResumeKnownConflictCopyKey {
  return KNOWN_CONFLICT_COPY_KEYS[kind];
}

export function getCameraResumeButtonCopyKey(state: {
  isPending: boolean;
  knownConflict: CameraResumeKnownConflictKind | null;
  isError: boolean;
}):
  | 'cameraSource.resuming'
  | 'cameraSource.resumeCurrentConfig'
  | 'cameraSource.retryResume'
  | 'cameraSource.resume' {
  if (state.isPending) return 'cameraSource.resuming';
  if (state.knownConflict) return 'cameraSource.resumeCurrentConfig';
  if (state.isError) return 'cameraSource.retryResume';
  return 'cameraSource.resume';
}
