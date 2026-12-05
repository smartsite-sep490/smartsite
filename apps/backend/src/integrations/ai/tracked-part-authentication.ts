import {
  computeCanonicalPayloadHash,
  computeWorkerEventBindingHash,
  parseWorkerEventDeliveryContext,
  validateTrackedObservationEvent,
  validateTrackedEntryOriginEvent,
  validateTrackedCameraPpeEvent,
  validateTrackedMaskPpeEvent,
} from '@smartsite/contracts';
import type { EntityManager } from 'typeorm';
import { PublicHttpException } from '../../common/http/public-http-exception.js';
import { parseNormalizedCapturedAt } from '../../common/parse-normalized-captured-at.js';
import { CameraEventAdmissionService } from '../../modules/cameras/camera-event-admission.service.js';

/** Server-owned injection only. Synthetic test policy does not qualify a real producer/profile. */
export interface TrackedPartProfilePolicy {
  readonly routeEpoch: string;
  readonly profileSha256: string;
  readonly allowedCameraIds: readonly string[];
  readonly clockToleranceMs: number;
  readonly wireVersion?: keyof typeof trackedValidators;
  /** Explicit server opt-in only; shares the default route epoch, clock and Camera scope. */
  readonly additionalProfiles?: Readonly<{ '1.8.0': string }>;
}
interface EventIdentity {
  schemaVersion: keyof typeof trackedValidators;
  eventId: string;
  cameraExternalId: string;
  streamSessionId: string;
  capturedAt: string;
  frameDimensions: { width: number; height: number };
  continuity: { profileSha256: string };
}
function reject(status: 400 | 409 | 503): never {
  throw new PublicHttpException(status, {
    code:
      status === 400
        ? 'VALIDATION_FAILED'
        : status === 409
          ? 'CONFLICT'
          : 'AI_INGESTION_UNAVAILABLE',
    message: 'Tracked part admission is unavailable',
  });
}
const trackedValidators = {
  '1.5.0': validateTrackedObservationEvent,
  '1.6.0': validateTrackedEntryOriginEvent,
  '1.7.0': validateTrackedCameraPpeEvent,
  '1.8.0': validateTrackedMaskPpeEvent,
};

/** Validate original payloads from immutable tracked storage. */
export function isStoredTrackedPayloadValid(payload: unknown): boolean {
  const version = (payload as { schemaVersion?: unknown } | null)?.schemaVersion;
  return (
    typeof version === 'string' &&
    Object.hasOwn(trackedValidators, version) &&
    trackedValidators[version as keyof typeof trackedValidators](payload).isValid
  );
}
function freezeJson(value: unknown): unknown {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freezeJson(child);
    Object.freeze(value);
  }
  return value;
}

/** Unregistered prototype. Authenticates one original part; does not store/seal a frame or deliver.
 * Both producer intake and stored recovery recheck the issued generation and receipt.
 */
export class TrackedPartAuthenticator {
  private readonly policy?: TrackedPartProfilePolicy;

  constructor(
    private readonly admission: CameraEventAdmissionService,
    policy?: TrackedPartProfilePolicy,
  ) {
    if (policy) {
      const additional = policy.additionalProfiles;
      if (
        !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(policy.routeEpoch) ||
        !/^[a-f0-9]{64}$/.test(policy.profileSha256) ||
        !policy.allowedCameraIds.length ||
        !Number.isSafeInteger(policy.clockToleranceMs) ||
        policy.clockToleranceMs < 0 ||
        (policy.wireVersion !== undefined &&
          !Object.hasOwn(trackedValidators, policy.wireVersion)) ||
        (additional !== undefined &&
          (policy.wireVersion !== '1.7.0' ||
            !additional ||
            typeof additional !== 'object' ||
            ![Object.prototype, null].includes(Object.getPrototypeOf(additional)) ||
            Reflect.ownKeys(additional).length !== 1 ||
            !Object.hasOwn(additional, '1.8.0') ||
            !/^[a-f0-9]{64}$/.test(additional['1.8.0'])))
      )
        throw new Error('Invalid server tracking profile policy');
      this.policy = Object.freeze({
        ...policy,
        allowedCameraIds: Object.freeze([...policy.allowedCameraIds]),
        ...(additional ? { additionalProfiles: Object.freeze({ ...additional }) } : {}),
      });
    }
  }

  async authenticate(
    manager: EntityManager,
    rawPayload: unknown,
    rawContext: unknown,
    secret: string,
  ) {
    return this.bind(manager, rawPayload, rawContext, { secret });
  }

  async recheckStored(
    manager: EntityManager,
    rawPayload: unknown,
    rawContext: unknown,
    storedEventId: string,
  ) {
    return this.bind(manager, rawPayload, rawContext, { storedEventId });
  }

  async authenticateStored(
    manager: EntityManager,
    rawPayload: unknown,
    rawContext: unknown,
    storedEventId: string,
    secret: string,
  ) {
    return this.bind(manager, rawPayload, rawContext, { storedEventId, secret });
  }

  private async bind(
    manager: EntityManager,
    rawPayload: unknown,
    rawContext: unknown,
    authentication: { secret: string; storedEventId?: string } | { storedEventId: string },
  ) {
    if (!manager.queryRunner?.isTransactionActive)
      throw new Error('Tracked authentication requires a transaction');
    if (!this.policy) reject(503);
    // Clone before any await: callers cannot swap the payload while the issued-state lookup runs.
    let payload: unknown;
    try {
      payload = structuredClone(rawPayload);
    } catch {
      reject(400);
    }
    const context = parseWorkerEventDeliveryContext(rawContext);
    const version = (payload as { schemaVersion?: unknown } | null)?.schemaVersion;
    if (typeof version !== 'string' || !Object.hasOwn(trackedValidators, version)) reject(400);
    const validator = trackedValidators[version as keyof typeof trackedValidators];
    if (!context || !validator(payload).isValid) reject(400);
    const event = payload as EventIdentity;
    const isMaskWire = event.schemaVersion === '1.8.0';
    const defaultVersion = this.policy.wireVersion ?? '1.5.0';
    let profileSha256: string;
    if (isMaskWire) {
      const configured =
        defaultVersion === '1.8.0'
          ? this.policy.profileSha256
          : this.policy.additionalProfiles?.['1.8.0'];
      if (!configured) reject(400);
      profileSha256 = configured;
    } else {
      // Existing stored non-Mask recovery keeps its original default-profile semantics.
      if (
        defaultVersion === '1.8.0' ||
        (authentication.storedEventId === undefined && event.schemaVersion !== defaultVersion)
      )
        reject(400);
      profileSha256 = this.policy.profileSha256;
    }
    if (event.streamSessionId.toLowerCase() !== context.streamSessionId.toLowerCase()) reject(400);
    if (event.continuity.profileSha256 !== profileSha256) reject(503);
    const capturedAt = parseNormalizedCapturedAt(event.capturedAt);
    if (!capturedAt) reject(400);
    const payloadHash = computeCanonicalPayloadHash(payload);
    const eventId = event.eventId.toLowerCase();
    const bindingHash = computeWorkerEventBindingHash(payloadHash, context);
    const policy = this.policy;
    const cameraScope = [
      event.cameraExternalId,
      policy.allowedCameraIds,
      capturedAt,
      policy.clockToleranceMs,
      isMaskWire ? '2.1.0' : undefined,
    ] as const;
    if (authentication.storedEventId !== undefined && authentication.storedEventId !== eventId)
      reject(503);
    const witness = { eventId, payloadHash, bindingHash, routeEpoch: policy.routeEpoch };
    const admission =
      'secret' in authentication
        ? authentication.storedEventId === undefined
          ? await this.admission.admit(manager, context, authentication.secret, ...cameraScope)
          : await this.admission.authenticateStoredTracked(
              manager,
              context,
              authentication.secret,
              witness,
              ...cameraScope,
            )
        : await this.admission.recheckStoredTracked(manager, context, witness, ...cameraScope);
    const views = await manager.query<
      Array<{
        width: number;
        height: number;
        sourceWidth: number | null;
        sourceHeight: number | null;
      }>
    >(
      `SELECT v.width, v.height,
         (to_jsonb(v)->>'source_width')::integer AS "sourceWidth",
         (to_jsonb(v)->>'source_height')::integer AS "sourceHeight"
       FROM camera_view_revision v
       WHERE v.camera_id=$1 AND v.site_id=$2 AND v.revision=$3`,
      [admission.camera.id, admission.camera.siteId, String(context.viewRevision)],
    );
    const view = views[0];
    const expectedWidth = view ? (view.sourceWidth ?? view.width) : undefined;
    const expectedHeight = view ? (view.sourceHeight ?? view.height) : undefined;
    if (
      !view ||
      expectedWidth !== event.frameDimensions.width ||
      expectedHeight !== event.frameDimensions.height
    )
      reject(409);
    // Receipt is deliberately absent here, but remains authenticated above and in original binding.
    const scopeSha256 = computeCanonicalPayloadHash({
      siteId: admission.camera.siteId.toLowerCase(),
      cameraId: admission.camera.id.toLowerCase(),
      workerGenerationId: context.workerGenerationId.toLowerCase(),
      streamSessionId: context.streamSessionId.toLowerCase(),
      configurationVersion: context.configurationVersion,
      viewRevision: context.viewRevision,
      bundleSha256: context.bundleSha256,
      profileSha256,
      sourceKind: context.sourceKind,
    });
    return Object.freeze({
      routeEpoch: this.policy.routeEpoch,
      eventId,
      payloadHash,
      payload: freezeJson(payload),
      context: Object.freeze(context),
      bindingHash,
      scopeSha256,
      siteId: admission.camera.siteId,
      cameraId: admission.camera.id,
      classification: admission.classification,
      admittedAt: admission.admittedAt,
    });
  }
}
