/** Read-only, authenticated host evidence. EXITED alone never authorizes a restart. */
export interface SourceRuntimeBinding {
  cameraId: string;
  workerGenerationId: string;
  streamSessionId: string;
}

export interface SourceRuntimeStatusRequest {
  expectedRevision: number;
  generationBinding: SourceRuntimeBinding;
}

/** Applies only to automatic owned-exit preparation; legacy preparation omits the guard. */
export interface SourceRuntimeExitPrepare extends SourceRuntimeStatusRequest {
  commandId: string;
  expectedRuntimeState: 'EXITED';
  configuration: { configurationVersion: number; viewRevision: number; bundleSha256: string };
}

export interface SourceLeaseRenewalPrepare extends SourceRuntimeStatusRequest {
  commandId: string;
  expectedRuntimeState: 'RUNNING';
  purpose: 'LEASE_RENEWAL';
  configuration: SourceRuntimeExitPrepare['configuration'] | { mode: 'CAPTURE_ONLY' };
}

export interface SourceRuntimeStatus {
  schemaVersion: '1.0.0';
  sourceRevision: number;
  generationBinding: SourceRuntimeBinding;
  state: 'RUNNING' | 'EXITED' | 'STOPPED' | 'RECONCILIATION_REQUIRED';
  admissionConfigured: boolean;
  resourcesReady: boolean;
  resourceReason: 'READY' | 'MEMORY_LOW' | 'MEMORY_UNAVAILABLE' | 'NOT_CONFIGURED' | 'NOT_CHECKED';
}

const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const invalid = (): never => {
  throw new TypeError('Invalid source runtime status');
};
function object(value: unknown, keys: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
  const row = value as Record<string, unknown>;
  if (Object.keys(row).length !== keys.length || keys.some((key) => !Object.hasOwn(row, key)))
    invalid();
  return row;
}
function binding(value: unknown): SourceRuntimeBinding {
  const row = object(value, ['cameraId', 'workerGenerationId', 'streamSessionId']);
  for (const entry of Object.values(row))
    if (typeof entry !== 'string' || !uuid.test(entry)) invalid();
  return row as unknown as SourceRuntimeBinding;
}
function revision(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) invalid();
  return value as number;
}

export function parseSourceRuntimeStatusRequest(value: unknown): SourceRuntimeStatusRequest {
  const row = object(value, ['expectedRevision', 'generationBinding']);
  return {
    expectedRevision: revision(row.expectedRevision),
    generationBinding: binding(row.generationBinding),
  };
}

export function parseSourceRuntimeStatus(
  value: unknown,
  expected: SourceRuntimeStatusRequest,
): SourceRuntimeStatus {
  const row = object(value, [
    'schemaVersion',
    'sourceRevision',
    'generationBinding',
    'state',
    'admissionConfigured',
    'resourcesReady',
    'resourceReason',
  ]);
  const request = parseSourceRuntimeStatusRequest(expected);
  const owner = binding(row.generationBinding);
  if (
    row.schemaVersion !== '1.0.0' ||
    revision(row.sourceRevision) !== request.expectedRevision ||
    Object.keys(owner).some(
      (key) =>
        owner[key as keyof SourceRuntimeBinding].toLowerCase() !==
        request.generationBinding[key as keyof SourceRuntimeBinding].toLowerCase(),
    ) ||
    !['RUNNING', 'EXITED', 'STOPPED', 'RECONCILIATION_REQUIRED'].some(
      (state) => state === row.state,
    ) ||
    typeof row.admissionConfigured !== 'boolean' ||
    typeof row.resourcesReady !== 'boolean'
  )
    invalid();
  if (row.state === 'EXITED') {
    if (row.admissionConfigured) {
      if (
        !['READY', 'MEMORY_LOW', 'MEMORY_UNAVAILABLE'].some(
          (reason) => reason === row.resourceReason,
        ) ||
        row.resourcesReady !== (row.resourceReason === 'READY')
      )
        invalid();
    } else if (row.resourceReason !== 'NOT_CONFIGURED' || row.resourcesReady !== false) invalid();
  } else if (row.resourceReason !== 'NOT_CHECKED' || row.resourcesReady !== false) invalid();
  return { ...row, generationBinding: { ...owner } } as unknown as SourceRuntimeStatus;
}
