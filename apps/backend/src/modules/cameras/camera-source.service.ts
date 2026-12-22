import { HttpException, Inject, Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PublicHttpException } from '../../common/http/public-http-exception.js';
import { conflict, invalid, missing, uuid } from '../../common/configuration/commands.js';
import type { BackendEnvironment } from '../../config/environment.js';
import { AuthService } from '../auth/auth.service.js';
import { UserRole } from '../../database/entities/user.entity.js';
import { CameraConfigurationService } from './camera-configuration.service.js';
import { DataSource } from 'typeorm';
import { randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import {
  type PhysicalSourceAssignment,
  bootstrapCameraWorkerGeneration,
  renewCameraWorkerGeneration,
} from './camera-worker-generations.js';
import { activateTestedCameraSource } from './camera-source-activation.js';
import { readNegotiatedCameraPolicyBundle } from './camera-policy-bundle-reader.js';
import { resumeAcceptedCameraSource } from './camera-source-resume.js';
import { hasActiveBrowserUplinkLease } from './camera-source-ownership.js';
import { openCameraSessionConnection } from './camera-session-connection.js';
import {
  parseSourceRuntimeStatus,
  type SourceConfigurationResumeResult,
} from '@smartsite/contracts';
import type { PhysicalRecoveryCandidate } from './physical-runtime-recovery.js';
import {
  hostSupportsSite,
  sourceCapabilitiesSchema,
  sourceDraftSchema,
  sourceHostsSchema,
  sourceProbeSchema,
  sourceActivationCommandSchema,
  sourceActivationStateSchema,
  sourceConfigurationResumeSchema,
  sourceResumeStatusSchema,
} from './camera-source-contract.js';

type RuntimeResumeResult =
  | SourceConfigurationResumeResult
  | {
      state: 'STARTED';
      mode: 'CAPTURE_ONLY';
      commandId: string;
      sourceRevision: number;
      currentGenerationId: string;
    };

// Never downgrade a tracked generation or an invalidated bundle into capture.
const captureOnlyEligible = `(to_jsonb(g)->>'observation_route_mode' IS NULL AND c.type<>'GATE'
 AND to_jsonb(g)->>'browser_host_id' IS NULL AND to_jsonb(g)->>'physical_host_id' IS NOT NULL
 AND NOT EXISTS (SELECT 1 FROM camera_view_revision cv WHERE cv.camera_id=c.id AND cv.is_current AND cv.source_kind<>'LIVE')
 AND NOT EXISTS (SELECT 1 FROM camera_configuration_bundle cb WHERE cb.camera_id=c.id AND cb.view_revision=v.revision))`;
const recoveryJoins = `LEFT JOIN camera_view_revision v ON v.camera_id=c.id AND v.site_id=c.site_id AND v.is_current AND v.source_kind='LIVE'
 LEFT JOIN camera_configuration_bundle b ON b.camera_id=c.id AND b.site_id=c.site_id
 AND b.configuration_version=c.configuration_version AND b.view_revision=v.revision`;

// Reserve time for scoped preflight, drain and commit. Never rotate an expired lease.
const renewalWindow =
  "(g.expires_at > clock_timestamp()+interval '90 seconds' AND g.expires_at <= clock_timestamp()+interval '5 minutes')";

// Discovery never authorizes a start.
const physicalAssignmentScope = `FROM camera c JOIN camera_worker_generation g ON g.camera_id=c.id AND g.site_id=c.site_id
       ${recoveryJoins}
       WHERE c.status='ACTIVE' AND c.type<>'GATE' AND (b.bundle_sha256 IS NOT NULL OR ${captureOnlyEligible})
         AND g.is_current AND g.revoked_at IS NULL AND g.superseded_at IS NULL
         AND g.issued_at<=clock_timestamp() AND g.expires_at>clock_timestamp()
         AND (g.observation_route_mode='EPISODE_TRACKED' OR g.observation_route_mode IS NULL)
         AND to_jsonb(g)->>'physical_host_id' IS NOT NULL
         AND to_jsonb(g)->>'physical_source_kind'='LIVE'
         AND to_jsonb(g)->>'physical_probe_receipt_id' IS NOT NULL
         AND to_jsonb(g)->>'physical_activation_command_id' IS NOT NULL
         AND to_jsonb(g)->>'browser_reader_sha256' IS NULL
         AND to_jsonb(g)->>'browser_host_id' IS NULL`;

export const CAMERA_SOURCE_FETCH = Symbol('CAMERA_SOURCE_FETCH');
class CameraSourceScopeMissing extends Error {}
class CameraSourceCapacityUnavailable extends PublicHttpException {
  constructor() {
    super(409, { code: 'CONFLICT', message: 'Camera source host is busy' });
  }
}
class CameraSourceHostProbeFailure extends PublicHttpException {
  constructor(
    status: 400 | 503 | 504,
    readonly tryNextHost: boolean,
  ) {
    super(status, {
      code: status === 400 ? 'BAD_REQUEST' : 'SERVICE_UNAVAILABLE',
      message:
        status === 503 ? 'Camera source host is unavailable' : 'Camera source operation failed',
    });
  }
}
const unavailable = (): never => {
  throw new PublicHttpException(503, {
    code: 'SERVICE_UNAVAILABLE',
    message: 'Camera source host is unavailable',
  });
};

async function boundedBody(response: Response, signal: AbortSignal): Promise<unknown> {
  if (
    !response.body ||
    response.headers.get('content-type')?.split(';')[0] !== 'application/json'
  ) {
    void response.body?.cancel().catch(() => {});
    unavailable();
  }
  const length = response.headers.get('content-length');
  if (length !== null && (!/^\d+$/.test(length) || Number(length) > 400000)) {
    void response.body?.cancel().catch(() => {});
    unavailable();
  }
  const reader = response.body!.getReader(),
    chunks: Uint8Array[] = [];
  let total = 0;
  let onAbort: () => void = () => {};
  const aborted = new Promise<never>((_, reject) => {
    onAbort = () => reject(new Error('Source operation cancelled'));
    signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    if (signal.aborted) unavailable();
    while (true) {
      const next = await Promise.race([reader.read(), aborted]);
      if (next.done) break;
      total += next.value.length;
      if (total > 400000) unavailable();
      chunks.push(next.value);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown;
  } finally {
    signal.removeEventListener('abort', onAbort);
    void reader.cancel().catch(() => {});
  }
}

@Injectable()
export class CameraSourceService {
  constructor(
    private readonly config: ConfigService<BackendEnvironment, true>,
    private readonly auth: AuthService,
    private readonly cameras: CameraConfigurationService,
    @Optional()
    @Inject(CAMERA_SOURCE_FETCH)
    private readonly fetcher: typeof fetch = globalThis.fetch,
    @Optional() private readonly database?: DataSource,
  ) {}

  private async authorize(token: string, siteId: string, write: boolean) {
    const { user } = await this.auth.authenticate(token);
    if (
      user.mustChangePassword ||
      !user.roleAssignments.some(
        (r) =>
          r.siteId !== null &&
          r.siteId.toLowerCase() === siteId &&
          (r.role === UserRole.SITE_MANAGER || (!write && r.role === UserRole.SAFETY_OFFICER)),
      )
    )
      throw new PublicHttpException(403, { code: 'FORBIDDEN', message: 'Forbidden' });
  }

  private hosts(siteId: string) {
    return this.configuredHosts().filter((h) => hostSupportsSite(h, siteId));
  }

  private configuredHosts() {
    try {
      const configured = this.config.get('SMARTSITE_AI_SOURCE_HOSTS', { infer: true });
      const hosts = sourceHostsSchema.parse(configured ? JSON.parse(configured) : []);
      if (new Set(hosts.map((h) => h.id)).size !== hosts.length) unavailable();
      for (const host of hosts) {
        const url = new URL(host.origin);
        const local = ['127.0.0.1', '[::1]'].includes(url.hostname);
        if (
          url.username ||
          url.password ||
          url.pathname !== '/' ||
          url.search ||
          url.hash ||
          !(
            url.protocol === 'https:' ||
            (url.protocol === 'http:' &&
              local &&
              this.config.get('NODE_ENV', { infer: true }) !== 'production')
          )
        )
          unavailable();
      }
      return hosts;
    } catch {
      return unavailable();
    }
  }

  private async monitoringCamera(siteId: string, cameraId: string) {
    const camera = await this.cameras.get(siteId, cameraId);
    if (camera.siteId !== siteId) missing();
    // Reject before any host operation; the generation issuer also rechecks under lock.
    if ('type' in camera && camera.type === 'GATE')
      conflict('Gate Cameras cannot run monitoring workers');
    return camera;
  }

  private async call(
    origin: string,
    path: string,
    body: unknown,
    signal: AbortSignal,
    cameraId: string,
    expectedMissing?: 'resume' | 'scope',
  ) {
    if (signal.aborted) unavailable();
    const token = this.config.get('SMARTSITE_AI_SERVICE_TOKEN', { infer: true });
    if (!token) unavailable();
    const response = await this.fetcher(new URL(path, origin), {
      method: body === undefined ? 'GET' : 'POST',
      redirect: 'error',
      signal,
      headers: {
        Authorization: 'Bearer ' + token,
        'Content-Type': 'application/json',
        'X-SmartSite-Camera-Id': uuid(cameraId).toLowerCase(),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok) {
      if (path.endsWith('/probe') && [400, 401, 403, 504].includes(response.status)) {
        const status = response.status === 400 ? 400 : response.status === 504 ? 504 : 503;
        let value: unknown;
        try {
          value = await boundedBody(response, signal);
        } catch {
          throw new CameraSourceHostProbeFailure(status, false);
        }
        const expectedCode =
          response.status === 400
            ? 'SOURCE_NOT_ALLOWED'
            : response.status === 504
              ? 'SOURCE_TEST_TIMEOUT'
              : undefined;
        const tryNextHost =
          expectedCode !== undefined &&
          value !== null &&
          typeof value === 'object' &&
          !Array.isArray(value) &&
          Object.keys(value).length === 1 &&
          Object.hasOwn(value, 'code') &&
          (value as { code: unknown }).code === expectedCode;
        throw new CameraSourceHostProbeFailure(status, tryNextHost);
      }
      if (expectedMissing && response.status === 404) {
        const value = await boundedBody(response, signal);
        if (
          value &&
          typeof value === 'object' &&
          !Array.isArray(value) &&
          Object.keys(value).length === 1 &&
          Object.hasOwn(value, 'code') &&
          (value as { code: unknown }).code ===
            (expectedMissing === 'resume' ? 'SOURCE_RESUME_NOT_FOUND' : 'SOURCE_SCOPE_NOT_FOUND')
        ) {
          if (expectedMissing === 'scope') throw new CameraSourceScopeMissing();
          return undefined;
        }
        unavailable();
      }
      if (response.status === 409 && path.endsWith('/probe')) {
        const value = await boundedBody(response, signal);
        if (
          value &&
          typeof value === 'object' &&
          !Array.isArray(value) &&
          Object.keys(value).length === 1 &&
          Object.hasOwn(value, 'code') &&
          ['SOURCE_BUSY', 'CAMERA_BINDING_UNAVAILABLE'].includes((value as { code: string }).code)
        )
          throw new CameraSourceCapacityUnavailable();
      }
      void response.body?.cancel().catch(() => {});
      if ([400, 409, 504].includes(response.status))
        throw new PublicHttpException(response.status, {
          code:
            response.status === 400
              ? 'BAD_REQUEST'
              : response.status === 409
                ? 'CONFLICT'
                : 'SERVICE_UNAVAILABLE',
          message: 'Camera source operation failed',
        });
      unavailable();
    }
    return boundedBody(response, signal);
  }

  async list(token: string, siteValue: string, cameraValue: string, signal?: AbortSignal) {
    const siteId = uuid(siteValue),
      cameraId = uuid(cameraValue);
    await this.authorize(token, siteId, false);
    const camera = await this.monitoringCamera(siteId, cameraId);
    const hosts = await Promise.all(
      this.hosts(siteId).map(async (host) => {
        try {
          const budget = signal
            ? AbortSignal.any([signal, AbortSignal.timeout(5000)])
            : AbortSignal.timeout(5000);
          const parsed = sourceCapabilitiesSchema.parse(
            await this.call(
              host.origin,
              `/v1/source-control/${siteId}/${encodeURIComponent(camera.externalId)}/capabilities`,
              undefined,
              budget,
              cameraId,
              'scope',
            ),
          );
          if (parsed.hostId !== host.id) unavailable();
          // Recovery negotiation is private to the supervisor.
          delete parsed.captureResumeSupported;
          return {
            id: host.id,
            label: host.label,
            available: true as const,
            ...(parsed.applySupported &&
              parsed.sourceRevision !== undefined &&
              parsed.sourceKinds.includes('RTSP') && {
                automaticRtspProbeSupported: true as const,
              }),
            capabilities: parsed,
          };
        } catch (error) {
          return {
            id: host.id,
            label: host.label,
            available: false as const,
            reason:
              error instanceof CameraSourceScopeMissing
                ? ('CAMERA_UNBOUND' as const)
                : ('AGENT_UNAVAILABLE' as const),
          };
        }
      }),
    );
    await this.authorize(token, siteId, false);
    return { hosts };
  }

  async probeAutomaticRtsp(
    token: string,
    siteValue: string,
    cameraValue: string,
    input: unknown,
    signal?: AbortSignal,
  ) {
    const siteId = uuid(siteValue);
    const cameraId = uuid(cameraValue);
    await this.authorize(token, siteId, true);
    const draft = sourceDraftSchema.safeParse(input);
    if (!draft.success || draft.data.kind !== 'RTSP') invalid('Invalid RTSP camera source');
    const { endpoint, username, password } = draft.data;
    try {
      const url = new URL(endpoint);
      const host = url.hostname.replace(/^\[|\]$/g, '');
      if (
        /[\s\p{Cc}]/u.test(endpoint) ||
        !['rtsp:', 'rtsps:'].includes(url.protocol) ||
        !isIP(host) ||
        url.username ||
        url.password ||
        url.hash ||
        !url.pathname ||
        (url.port && (Number(url.port) < 1 || Number(url.port) > 65535)) ||
        (username === undefined) !== (password === undefined) ||
        (username !== undefined && (!username || /[\p{Cc}]/u.test(username + password)))
      )
        invalid('Invalid RTSP camera source');
    } catch {
      invalid('Invalid RTSP camera source');
    }
    const deadline = AbortSignal.timeout(20000);
    const budget = signal ? AbortSignal.any([deadline, signal]) : deadline;
    const { hosts } = await this.list(token, siteId, cameraId, budget);
    for (const host of hosts) {
      if (
        !host.available ||
        !host.automaticRtspProbeSupported ||
        host.capabilities.sourceRevision === undefined
      )
        continue;
      if (budget.aborted) unavailable();
      try {
        const result = await this.probe(token, siteId, cameraId, host.id, draft.data, budget);
        return { hostId: host.id, sourceRevision: host.capabilities.sourceRevision, result };
      } catch (error) {
        if (error instanceof CameraSourceHostProbeFailure) {
          if (error.tryNextHost) continue;
          throw error;
        }
        if (error instanceof CameraSourceCapacityUnavailable) continue;
        if (!(error instanceof HttpException) || error.getStatus() !== 503) throw error;
      }
    }
    return unavailable();
  }

  async probe(
    token: string,
    siteValue: string,
    cameraValue: string,
    hostId: string,
    input: unknown,
    signal?: AbortSignal,
  ) {
    const siteId = uuid(siteValue),
      cameraId = uuid(cameraValue);
    await this.authorize(token, siteId, true);
    const camera = await this.monitoringCamera(siteId, cameraId);
    if (camera.siteId !== siteId) missing();
    const host = this.hosts(siteId).find((h) => h.id === hostId);
    if (!host) missing();
    const draft = sourceDraftSchema.safeParse(input);
    if (!draft.success) invalid('Invalid camera source');
    try {
      const budget = signal
        ? AbortSignal.any([signal, AbortSignal.timeout(15000)])
        : AbortSignal.timeout(15000);
      const value = sourceProbeSchema.parse(
        await this.call(
          host.origin,
          `/v1/source-control/${siteId}/${encodeURIComponent(camera.externalId)}/probe`,
          draft.data,
          budget,
          cameraId,
        ),
      );
      if (
        value.frame.width * value.frame.height > 8000000 ||
        (draft.data.kind === 'VIDEO' ? value.sourceKind !== 'REPLAY' : value.sourceKind !== 'LIVE')
      )
        unavailable();
      await this.authorize(token, siteId, true);
      return value;
    } catch (error) {
      if (error instanceof HttpException) throw error;
      return unavailable();
    }
  }

  async resume(
    token: string,
    siteValue: string,
    cameraValue: string,
    hostId: string,
    input: unknown,
  ): Promise<SourceConfigurationResumeResult> {
    const result = await this.resumeWithAuthority(
      () => this.authorize(token, uuid(siteValue), true),
      siteValue,
      cameraValue,
      hostId,
      input,
    );
    if ('mode' in result) return unavailable();
    return result;
  }

  backgroundRecoveryEnabled(): boolean {
    return (
      this.config.get('SMARTSITE_AI_PHYSICAL_RECOVERY_BACKGROUND', { infer: true }) === true &&
      this.physicalRecoveryEnabled() &&
      !!this.database
    );
  }

  private physicalRecoveryEnabled(): boolean {
    return (
      this.config.get('SMARTSITE_AI_PHYSICAL_RECOVERY_ENABLED', { infer: true }) === true &&
      this.config.get('SMARTSITE_AI_SOURCE_APPLY_ENABLED', { infer: true }) === true &&
      this.config.get('AI_TRACKED_FRAME_RUNTIME_ENABLED', { infer: true }) === true &&
      this.config.get('AI_TRACKED_FRAME_RUNTIME_POLICY', { infer: true })?.recovery
        .automaticResume === undefined
    );
  }

  async backgroundRecoveryTargets(): Promise<Array<{ siteId: string; cameraId: string }>> {
    return (await this.backgroundRecoveryTargetsWithOrigin()).map(({ siteId, cameraId }) => ({
      siteId,
      cameraId,
    }));
  }

  async backgroundRecoveryTargetsWithOrigin(): Promise<
    Array<{ siteId: string; cameraId: string; origin?: string; renewalDue?: boolean }>
  > {
    if (!this.backgroundRecoveryEnabled() || !this.database) return [];
    const hosts = this.configuredHosts();
    const originsByHost = new Map(hosts.map((host) => [host.id, host.origin]));
    const scopes = hosts.flatMap((host) =>
      host.siteIds.map((site) => ({ host: host.id, site: site.toLowerCase() })),
    );
    if (!scopes.length) return [];
    const targets = await this.database.query<
      Array<{ siteId: string; cameraId: string; hostId?: string; renewalDue: boolean }>
    >(
      `SELECT DISTINCT c.site_id AS "siteId", c.id AS "cameraId", to_jsonb(g)->>'physical_host_id' AS "hostId", ${renewalWindow} AS "renewalDue"
       ${physicalAssignmentScope}
       AND EXISTS (SELECT 1 FROM jsonb_to_recordset($1::jsonb) AS h(host text,site text)
         WHERE h.host=to_jsonb(g)->>'physical_host_id' AND (h.site='*' OR h.site=c.site_id::text))
       ORDER BY c.id LIMIT 129`,
      [JSON.stringify(scopes)],
    );
    if (targets.length > 128) throw new Error('Physical recovery scope exceeds capacity');
    return targets.map(({ siteId, cameraId, hostId, renewalDue }) => {
      const origin = hostId ? originsByHost.get(hostId) : undefined;
      return origin
        ? { siteId, cameraId, origin, ...(renewalDue ? { renewalDue: true } : {}) }
        : { siteId, cameraId };
    });
  }

  async renewPhysicalLease(
    siteId: string,
    cameraId: string,
    stillScheduled: () => boolean,
  ): Promise<boolean> {
    const enabled = () => stillScheduled() && this.backgroundRecoveryEnabled();
    if (!enabled()) return false;
    const candidate = await this.physicalRuntimeCandidate(siteId, cameraId, true);
    if (
      !candidate ||
      candidate.status.state !== 'RUNNING' ||
      !candidate.status.admissionConfigured ||
      !enabled()
    )
      return false;
    const binding = candidate.status.generationBinding;
    await this.resumeAfterFailure(
      {
        cameraId,
        generationId: binding.workerGenerationId,
        streamSessionId: binding.streamSessionId,
      },
      async () => enabled(),
      'renew',
    );
    return true;
  }

  async physicalRuntimeCandidate(
    siteValue: string,
    cameraValue: string,
    expiringOnly = false,
  ): Promise<PhysicalRecoveryCandidate | null> {
    if (!this.physicalRecoveryEnabled() || !this.database) return null;
    const siteId = uuid(siteValue),
      cameraId = uuid(cameraValue);
    const rows = await this.database.query<
      Array<{
        externalId: string;
        hostId: string;
        sourceRevision: string;
        generationId: string;
        streamSessionId: string;
        configurationVersion: string;
        viewRevision: string | null;
        bundleSha256: string | null;
      }>
    >(
      `SELECT c.external_id AS "externalId", to_jsonb(g)->>'physical_host_id' AS "hostId",
       to_jsonb(g)->>'physical_source_revision' AS "sourceRevision",g.id AS "generationId",g.stream_session_id AS "streamSessionId",
       c.configuration_version AS "configurationVersion",v.revision AS "viewRevision",b.bundle_sha256 AS "bundleSha256"
       ${physicalAssignmentScope} AND c.id=$1 AND c.site_id=$2 ${expiringOnly ? `AND ${renewalWindow}` : ''}`,
      [cameraId, siteId],
    );
    if (rows.length !== 1) return null;
    const row = rows[0]!;
    const host = this.hosts(siteId).find((item) => item.id === row.hostId);
    const sourceRevision = Number(row.sourceRevision);
    if (!host || !Number.isSafeInteger(sourceRevision) || sourceRevision < 1) return null;
    const path = `/v1/source-control/${siteId}/${encodeURIComponent(row.externalId)}`;
    const capabilities = sourceCapabilitiesSchema.parse(
      await this.call(
        host.origin,
        path + '/capabilities',
        undefined,
        AbortSignal.timeout(5000),
        cameraId,
      ),
    );
    if (
      capabilities.hostId !== host.id ||
      capabilities.runtimeStatusSupported !== true ||
      (row.bundleSha256 === null && capabilities.captureResumeSupported !== true) ||
      capabilities.configurationResumeSupported !== true ||
      capabilities.sourceRevision !== sourceRevision
    )
      return null;
    const request = {
      expectedRevision: sourceRevision,
      generationBinding: {
        cameraId,
        workerGenerationId: uuid(row.generationId),
        streamSessionId: uuid(row.streamSessionId),
      },
    };
    const status = parseSourceRuntimeStatus(
      await this.call(
        host.origin,
        path + '/runtime-status',
        request,
        AbortSignal.timeout(5000),
        cameraId,
      ),
      request,
    );
    return {
      siteId,
      cameraId,
      hostId: host.id,
      origin: host.origin,
      configurationVersion: Number(row.configurationVersion),
      viewRevision: row.viewRevision === null ? null : Number(row.viewRevision),
      bundleSha256: row.bundleSha256,
      status,
    };
  }

  /** Internal Backend recovery only; no HTTP route or browser credential bypass. */
  async resumeAfterSourceGap(
    source: Readonly<{ cameraId: string; generationId: string; streamSessionId: string }>,
    gapStillCurrent: () => Promise<boolean>,
  ): Promise<SourceConfigurationResumeResult> {
    const result = await this.resumeAfterFailure(source, gapStillCurrent, 'gap');
    if ('mode' in result) return unavailable();
    return result;
  }

  async resumeAfterRuntimeExit(
    source: Readonly<{ cameraId: string; generationId: string; streamSessionId: string }>,
    stillExited: () => Promise<boolean>,
  ): Promise<RuntimeResumeResult> {
    return this.resumeAfterFailure(source, stillExited, 'exit');
  }

  private async resumeAfterFailure(
    source: Readonly<{ cameraId: string; generationId: string; streamSessionId: string }>,
    failureStillCurrent: () => Promise<boolean>,
    reason: 'gap' | 'exit' | 'renew',
  ): Promise<RuntimeResumeResult> {
    const background = reason !== 'gap';
    const cameraId = uuid(source.cameraId),
      owner = {
        generationId: uuid(source.generationId),
        streamSessionId: uuid(source.streamSessionId),
      };
    const policy = this.config.get('AI_TRACKED_FRAME_RUNTIME_POLICY', { infer: true });
    const automatic = policy?.recovery.automaticResume;
    const enabled = (assigned: boolean) => {
      const current = this.config.get('AI_TRACKED_FRAME_RUNTIME_POLICY', { infer: true });
      return (
        this.config.get('AI_TRACKED_FRAME_RUNTIME_ENABLED', { infer: true }) === true &&
        this.config.get('SMARTSITE_AI_SOURCE_APPLY_ENABLED', { infer: true }) === true &&
        (background
          ? assigned &&
            this.config.get('SMARTSITE_AI_PHYSICAL_RECOVERY_ENABLED', { infer: true }) === true &&
            current?.recovery.automaticResume === undefined
          : current?.recovery.automaticResume !== undefined &&
            (assigned ||
              (current.recovery.automaticResume.hostId === automatic?.hostId &&
                current.profile.allowedCameraIds.includes(cameraId) &&
                (this.config.get('AI_CONFIGURATION_CAMERA_IDS', { infer: true }) ?? []).includes(
                  cameraId,
                ))))
      );
    };
    if ((!automatic && !background) || !enabled(true) || !this.database) return unavailable();
    const database = this.database!;
    const rows = await database.query<
      Array<{
        site_id: string;
        external_id: string;
        configuration_version: string;
        view_revision: string | null;
        bundle_sha256: string | null;
        physical_host_id: string | null;
        physical_source_kind: string | null;
        physical_source_revision: string | null;
        physical_probe_receipt_id: string | null;
        physical_activation_command_id: string | null;
      }>
    >(
      `SELECT c.site_id,c.external_id,c.configuration_version,v.revision AS view_revision,b.bundle_sha256,
         to_jsonb(g)->>'physical_host_id' AS physical_host_id,
         to_jsonb(g)->>'physical_source_kind' AS physical_source_kind,
         to_jsonb(g)->>'physical_source_revision' AS physical_source_revision,
         to_jsonb(g)->>'physical_probe_receipt_id' AS physical_probe_receipt_id,
         to_jsonb(g)->>'physical_activation_command_id' AS physical_activation_command_id
       FROM camera c JOIN camera_worker_generation g ON g.camera_id=c.id AND g.site_id=c.site_id
       ${recoveryJoins}
       WHERE c.id=$1 AND c.status='ACTIVE' AND g.id=$2 AND g.stream_session_id=$3 AND (b.bundle_sha256 IS NOT NULL OR ($4::boolean AND ${captureOnlyEligible}))
         AND g.is_current AND g.revoked_at IS NULL AND g.superseded_at IS NULL
         AND g.expires_at>clock_timestamp() AND g.issued_at<=clock_timestamp()
         AND to_jsonb(g)->>'browser_reader_sha256' IS NULL
         AND (g.observation_route_mode='EPISODE_TRACKED' OR ($4::boolean AND g.observation_route_mode IS NULL))`,
      [cameraId, owner.generationId, owner.streamSessionId, background],
    );
    const snapshot = rows[0];
    if (rows.length !== 1 || !snapshot) conflict('Camera recovery source changed');
    const physicalFields = [
      snapshot.physical_host_id,
      snapshot.physical_source_kind,
      snapshot.physical_source_revision,
      snapshot.physical_probe_receipt_id,
      snapshot.physical_activation_command_id,
    ];
    const assigned = physicalFields.some((value) => value != null);
    if (
      assigned &&
      (physicalFields.some((value) => value == null) ||
        snapshot.physical_source_kind !== 'LIVE' ||
        !Number.isSafeInteger(Number(snapshot.physical_source_revision)) ||
        Number(snapshot.physical_source_revision) < 1)
    )
      conflict('Camera recovery assignment changed');
    if (!enabled(assigned)) unavailable();
    const siteId = uuid(snapshot.site_id),
      hostId = assigned ? snapshot.physical_host_id! : automatic!.hostId,
      host = this.hosts(siteId).find((h) => h.id === hostId);
    if (!host) return unavailable();
    let renewed = false;
    const authorize = async () => {
      if (
        !enabled(assigned) ||
        !this.hosts(siteId).some((h) => h.id === hostId && h.origin === host.origin)
      )
        unavailable();
      const matches = await database.query(
        `SELECT 1 FROM camera c JOIN camera_worker_generation g ON g.camera_id=c.id AND g.site_id=c.site_id
         ${recoveryJoins}
         WHERE c.id=$1 AND c.site_id=$2 AND c.status='ACTIVE' AND c.configuration_version=$5
           AND c.external_id=$8 AND g.id=$3 AND g.stream_session_id=$4
           AND g.is_current AND g.revoked_at IS NULL AND g.superseded_at IS NULL
           AND g.expires_at>clock_timestamp() AND g.issued_at<=clock_timestamp()
           AND to_jsonb(g)->>'browser_reader_sha256' IS NULL
           AND (g.observation_route_mode='EPISODE_TRACKED' OR ($9::boolean AND g.observation_route_mode IS NULL))
           AND v.revision IS NOT DISTINCT FROM $6 AND b.bundle_sha256 IS NOT DISTINCT FROM $7
           AND (b.bundle_sha256 IS NOT NULL OR ${captureOnlyEligible})
           AND ((NOT $10::boolean AND to_jsonb(g)->>'physical_host_id' IS NULL
             AND to_jsonb(g)->>'physical_source_kind' IS NULL
             AND to_jsonb(g)->>'physical_source_revision' IS NULL
             AND to_jsonb(g)->>'physical_probe_receipt_id' IS NULL
             AND to_jsonb(g)->>'physical_activation_command_id' IS NULL)
             OR ($10::boolean AND to_jsonb(g)->>'physical_host_id'=$11
             AND to_jsonb(g)->>'physical_source_kind'='LIVE'
             AND to_jsonb(g)->>'physical_source_revision'=$12
             AND to_jsonb(g)->>'physical_probe_receipt_id'=$13
             AND to_jsonb(g)->>'physical_activation_command_id' IS NOT NULL
             AND to_jsonb(g)->>'browser_reader_sha256' IS NULL))`,
        [
          cameraId,
          siteId,
          owner.generationId,
          owner.streamSessionId,
          snapshot!.configuration_version,
          snapshot!.view_revision,
          snapshot!.bundle_sha256,
          snapshot!.external_id,
          renewed || background,
          assigned,
          hostId,
          snapshot.physical_source_revision,
          snapshot.physical_probe_receipt_id,
        ],
      );
      if (matches.length !== 1 || (!background && !renewed && !(await failureStillCurrent())))
        conflict('Camera recovery source or configuration changed');
    };
    await authorize();
    let capabilities: ReturnType<typeof sourceCapabilitiesSchema.parse>;
    try {
      capabilities = sourceCapabilitiesSchema.parse(
        await this.call(
          host!.origin,
          `/v1/source-control/${siteId}/${encodeURIComponent(snapshot!.external_id)}/capabilities`,
          undefined,
          AbortSignal.timeout(5000),
          cameraId,
        ),
      );
    } catch (error) {
      if (error instanceof HttpException) throw error;
      return unavailable();
    }
    if (
      capabilities.hostId !== hostId ||
      capabilities.configurationResumeSupported !== true ||
      capabilities.sourceRevision === undefined ||
      (assigned && capabilities.sourceRevision !== Number(snapshot.physical_source_revision))
    )
      unavailable();
    return this.resumeWithAuthority(
      authorize,
      siteId,
      cameraId,
      hostId,
      {
        commandId: randomUUID(),
        expectedRevision: capabilities.sourceRevision,
        expectedConfigurationVersion: Number(snapshot!.configuration_version),
      },
      owner,
      () => {
        renewed = true;
      },
      assigned,
      background
        ? {
            state: reason === 'renew' ? 'RUNNING' : 'EXITED',
            recheck: async () => {
              if (!(await failureStillCurrent())) conflict('Camera runtime recovery state changed');
              if (reason === 'renew') {
                const checked = await this.physicalRuntimeCandidate(siteId, cameraId, true);
                if (
                  !checked ||
                  checked.origin !== host.origin ||
                  checked.hostId !== hostId ||
                  checked.status.state !== 'RUNNING' ||
                  !checked.status.admissionConfigured ||
                  checked.status.generationBinding.workerGenerationId !== owner.generationId ||
                  checked.status.generationBinding.streamSessionId !== owner.streamSessionId ||
                  checked.configurationVersion !== Number(snapshot.configuration_version) ||
                  checked.bundleSha256 !== snapshot.bundle_sha256 ||
                  !(await failureStillCurrent())
                )
                  conflict('Camera renewal target changed');
              }
            },
          }
        : undefined,
      background && snapshot.bundle_sha256 === null,
    );
  }

  private async resumeWithAuthority(
    authorize: () => Promise<void>,
    siteValue: string,
    cameraValue: string,
    hostId: string,
    input: unknown,
    expectedSource?: { generationId: string; streamSessionId: string },
    onIssued?: () => void,
    assignedRecovery = false,
    guard?: { state: 'RUNNING' | 'EXITED'; recheck: () => Promise<void> },
    captureOnly = false,
  ): Promise<RuntimeResumeResult> {
    const siteId = uuid(siteValue),
      cameraId = uuid(cameraValue);
    await authorize();
    const command = sourceConfigurationResumeSchema.safeParse(input);
    if (!command.success) invalid('Invalid camera configuration resume');
    const camera = await this.monitoringCamera(siteId, cameraId),
      host = this.hosts(siteId).find((h) => h.id === hostId);
    const staticCameraIds = this.config.get('AI_CONFIGURATION_CAMERA_IDS', { infer: true }) ?? [];
    const staticallyAllowed = staticCameraIds.includes(cameraId);
    if (!host || camera.siteId !== siteId) missing();
    if (
      this.config.get('SMARTSITE_AI_SOURCE_APPLY_ENABLED', { infer: true }) !== true ||
      !this.database
    )
      unavailable();
    const database = this.database!,
      session = await openCameraSessionConnection(database),
      runner = session.runner;
    let locked = false;
    try {
      const [lock] = await runner.query(
        "SELECT pg_try_advisory_lock(hashtext(current_schema() || ':source-apply'),hashtext($1)) AS acquired",
        [cameraId],
      );
      locked = lock?.acquired === true;
      if (!locked)
        throw new PublicHttpException(409, {
          code: 'CONFLICT',
          message: 'Camera source operation in progress',
        });
      if (await hasActiveBrowserUplinkLease(runner, siteId, cameraId)) {
        conflict(
          'Camera has an active browser uplink session; stop it before resuming a physical source',
        );
      }
      const path = `/v1/source-control/${siteId}/${encodeURIComponent(camera.externalId)}`;
      const capabilities = sourceCapabilitiesSchema.parse(
        await this.call(
          host!.origin,
          path + '/capabilities',
          undefined,
          AbortSignal.timeout(5000),
          cameraId,
        ),
      );
      if (capabilities.hostId !== hostId || capabilities.configurationResumeSupported !== true)
        unavailable();
      if (capabilities.sourceRevision !== command.data.expectedRevision)
        throw new PublicHttpException(409, {
          code: 'CONFLICT',
          message: 'Camera source revision changed',
        });
      if (
        captureOnly &&
        (!assignedRecovery || !guard || capabilities.captureResumeSupported !== true)
      )
        unavailable();
      const { expected, policyBundle } = await database.transaction(
        'REPEATABLE READ',
        async (manager) => {
          const rows = await manager.query<
            Array<{
              configuration_version: string;
              view_revision: string | null;
              bundle_sha256: string | null;
              generation_id: string;
              stream_session_id: string;
              external_id: string;
              physical_host_id: string | null;
              physical_source_kind: string | null;
              physical_source_revision: string | null;
              physical_probe_receipt_id: string | null;
              physical_activation_command_id: string | null;
            }>
          >(
            `SELECT c.configuration_version,v.revision AS view_revision,b.bundle_sha256,g.id AS generation_id,g.stream_session_id,c.external_id,
              to_jsonb(g)->>'physical_host_id' AS physical_host_id,
              to_jsonb(g)->>'physical_source_kind' AS physical_source_kind,
              to_jsonb(g)->>'physical_source_revision' AS physical_source_revision,
              to_jsonb(g)->>'physical_probe_receipt_id' AS physical_probe_receipt_id,
              to_jsonb(g)->>'physical_activation_command_id' AS physical_activation_command_id
             FROM camera c JOIN camera_worker_generation g ON g.camera_id=c.id AND g.site_id=c.site_id AND g.is_current AND g.revoked_at IS NULL AND g.superseded_at IS NULL
             ${recoveryJoins}
             WHERE c.id=$1 AND c.site_id=$2 AND c.status='ACTIVE'
               AND ${captureOnly ? `(b.bundle_sha256 IS NULL AND ${captureOnlyEligible})` : 'b.bundle_sha256 IS NOT NULL'}
               AND ($3::boolean OR g.expires_at>clock_timestamp()) AND g.issued_at<=clock_timestamp()
               AND to_jsonb(g)->>'browser_reader_sha256' IS NULL`,
            // A scoped Manager can renew expired metadata after trusted stopped proof.
            // Autonomous recovery still requires a currently valid owner.
            [cameraId, siteId, expectedSource === undefined],
          );
          const row = rows[0];
          if (
            rows.length !== 1 ||
            !row ||
            (expectedSource &&
              (row.generation_id !== expectedSource.generationId ||
                row.stream_session_id !== expectedSource.streamSessionId)) ||
            row.external_id !== camera.externalId ||
            Number(row.configuration_version) !== command.data.expectedConfigurationVersion ||
            !Number.isSafeInteger(Number(row.view_revision))
          )
            throw new PublicHttpException(409, {
              code: 'CONFLICT',
              message: 'Accepted camera configuration or source owner changed',
            });
          if (captureOnly) {
            if (row.bundle_sha256 !== null) conflict('Camera configuration changed');
            return { expected: row, policyBundle: null };
          }
          if (!row.bundle_sha256) conflict('Accepted configuration missing');
          const policy = await readNegotiatedCameraPolicyBundle(manager, cameraId);
          if (
            policy.cameraId !== cameraId ||
            policy.cameraExternalId !== row.external_id ||
            policy.configurationVersion !== command.data.expectedConfigurationVersion ||
            policy.viewRevision !== Number(row.view_revision) ||
            policy.bundleSha256 !== row.bundle_sha256
          )
            conflict('Accepted camera configuration or source owner changed');
          return { expected: row, policyBundle: policy };
        },
      );
      const physicalFields = [
        expected.physical_host_id,
        expected.physical_source_kind,
        expected.physical_source_revision,
        expected.physical_probe_receipt_id,
        expected.physical_activation_command_id,
      ];
      let assignment: PhysicalSourceAssignment | undefined;
      if (assignedRecovery && !expectedSource) conflict('Camera recovery assignment changed');
      if (!staticallyAllowed && physicalFields.some((value) => value == null))
        conflict('Physical source assignment is required');
      if (assignedRecovery && physicalFields.some((value) => value == null))
        conflict('Camera recovery assignment changed');
      if (physicalFields.some((value) => value !== null)) {
        if (
          physicalFields.some((value) => value === null) ||
          expected.physical_host_id !== hostId ||
          expected.physical_source_kind !== 'LIVE' ||
          Number(expected.physical_source_revision) !== command.data.expectedRevision
        )
          conflict('Physical source assignment changed');
        assignment = {
          hostId,
          sourceKind: 'LIVE',
          sourceRevision: command.data.expectedRevision,
          probeReceiptId: uuid(expected.physical_probe_receipt_id!).toLowerCase(),
          activationCommandId: command.data.commandId,
        };
      }
      const configuration =
        policyBundle === null
          ? null
          : {
              configurationVersion: policyBundle.configurationVersion,
              viewRevision: policyBundle.viewRevision,
              bundleSha256: policyBundle.bundleSha256,
            };
      const reauthorize = async () => {
        await authorize();
        if (
          this.config.get('SMARTSITE_AI_SOURCE_APPLY_ENABLED', { infer: true }) !== true ||
          !this.hosts(siteId).some((h) => h.id === hostId && h.origin === host.origin)
        )
          conflict('Physical source host changed');
      };
      const requireRunningOwner = async () => {
        const rows = await database.query(
          `SELECT 1 FROM camera_worker_generation g
           WHERE g.camera_id=$1 AND g.site_id=$2 AND g.id=$3 AND g.stream_session_id=$4
             AND g.is_current AND g.revoked_at IS NULL AND g.superseded_at IS NULL
             AND g.issued_at<=clock_timestamp() AND g.expires_at>clock_timestamp()`,
          [cameraId, siteId, expected.generation_id, expected.stream_session_id],
        );
        if (rows.length !== 1) conflict('Camera source must stop before expired owner renewal');
      };
      const known = await this.call(
        host!.origin,
        path + '/resume-status',
        { commandId: command.data.commandId },
        AbortSignal.timeout(5000),
        cameraId,
        'resume',
      );
      if (known !== undefined) {
        if (!configuration) return conflict('Capture command already exists');
        const status = sourceResumeStatusSchema.parse(known);
        if (
          status.commandId !== command.data.commandId ||
          status.sourceRevision !== command.data.expectedRevision ||
          status.generationBinding.cameraId !== cameraId ||
          status.configuration.configurationVersion !== configuration.configurationVersion ||
          status.configuration.viewRevision !== configuration.viewRevision ||
          status.configuration.bundleSha256 !== configuration.bundleSha256
        )
          throw new PublicHttpException(409, {
            code: 'CONFLICT',
            message: 'Configuration resume command changed',
          });
        if (status.state === 'RUNNING') {
          const resumed = status.newGenerationBinding;
          if (
            !resumed ||
            resumed.workerGenerationId !== expected.generation_id ||
            resumed.streamSessionId !== expected.stream_session_id
          )
            throw new PublicHttpException(409, {
              code: 'CONFLICT',
              message: 'Configuration resume owner changed',
            });
          await reauthorize();
          await requireRunningOwner();
          return {
            state: 'STARTED',
            commandId: status.commandId,
            sourceRevision: status.sourceRevision,
            currentGenerationId: expected.generation_id,
            ...configuration,
          };
        }
        if (
          status.state !== 'PREPARED' ||
          status.generationBinding.workerGenerationId !== expected.generation_id ||
          status.generationBinding.streamSessionId !== expected.stream_session_id
        )
          throw new PublicHttpException(409, {
            code: 'CONFLICT',
            message: 'Configuration resume requires reconciliation',
          });
      }
      const remote = async (suffix: string, body: unknown) =>
        sourceActivationStateSchema.parse(
          await this.call(host.origin, path + suffix, body, AbortSignal.timeout(45000), cameraId),
        );
      const running = await resumeAcceptedCameraSource(command.data, expected.generation_id, {
        authorize: reauthorize,
        prepare: async () => {
          await guard?.recheck();
          const prepared = await remote('/prepare-resume', {
            ...(guard?.state === 'RUNNING'
              ? { expectedRuntimeState: 'RUNNING', purpose: 'LEASE_RENEWAL' }
              : guard
                ? { expectedRuntimeState: 'EXITED' }
                : {}),
            commandId: command.data.commandId,
            expectedRevision: command.data.expectedRevision,
            generationBinding: {
              cameraId,
              workerGenerationId: expected.generation_id,
              streamSessionId: expected.stream_session_id,
            },
            configuration: configuration ?? { mode: 'CAPTURE_ONLY' },
          });
          if (prepared.state === 'RUNNING') await requireRunningOwner();
          return prepared;
        },
        issue: async (owner, id) => {
          const currentHost = this.hosts(siteId).find((h) => h.id === hostId);
          if (!currentHost || currentHost.origin !== host.origin)
            conflict('Physical source host changed');
          const issued = await renewCameraWorkerGeneration(
            database,
            cameraId,
            assignment ? [cameraId] : staticCameraIds,
            43200000,
            undefined,
            owner,
            id,
            configuration
              ? {
                  ...configuration,
                  streamSessionId: expected.stream_session_id,
                }
              : undefined,
            assignment,
            configuration
              ? undefined
              : {
                  configurationVersion: command.data.expectedConfigurationVersion,
                  streamSessionId: expected.stream_session_id,
                  viewRevision:
                    expected.view_revision === null ? null : Number(expected.view_revision),
                },
          );
          if (expectedSource) {
            expectedSource.generationId = issued.workerGenerationId;
            expectedSource.streamSessionId = issued.streamSessionId;
          }
          onIssued?.();
          return issued;
        },
        commit: (commandId, generation) => remote('/commit-resume', { commandId, generation }),
      });
      return {
        state: 'STARTED',
        commandId: running.commandId,
        sourceRevision: running.sourceRevision,
        currentGenerationId: running.currentGenerationId,
        ...(configuration ?? { mode: 'CAPTURE_ONLY' as const }),
      };
    } catch (error) {
      if (error instanceof HttpException) throw error;
      return unavailable();
    } finally {
      let releaseError: Error | undefined;
      try {
        if (locked)
          await runner.query(
            "SELECT pg_advisory_unlock(hashtext(current_schema() || ':source-apply'),hashtext($1))",
            [cameraId],
          );
      } catch {
        releaseError = new Error('Camera source lock release failed');
      } finally {
        await session.close(releaseError);
      }
    }
  }

  async apply(
    token: string,
    siteValue: string,
    cameraValue: string,
    hostId: string,
    input: unknown,
  ) {
    const siteId = uuid(siteValue),
      cameraId = uuid(cameraValue);
    await this.authorize(token, siteId, true);
    const parsed = sourceActivationCommandSchema.safeParse(input);
    if (!parsed.success) invalid('Invalid source activation');
    const camera = await this.monitoringCamera(siteId, cameraId);
    const host = this.hosts(siteId).find((h) => h.id === hostId);
    if (!host || camera.siteId !== siteId) missing();
    // Source activation is separately opt-in; connection testing alone grants no issuance.
    if (
      this.config.get('SMARTSITE_AI_SOURCE_APPLY_ENABLED', { infer: true }) !== true ||
      !this.database
    )
      unavailable();
    const session = await openCameraSessionConnection(this.database!),
      runner = session.runner;
    let locked = false;
    try {
      const [lock] = await runner.query(
        "SELECT pg_try_advisory_lock(hashtext(current_schema() || ':source-apply'),hashtext($1)) AS acquired",
        [cameraId],
      );
      locked = lock?.acquired === true;
      if (!locked)
        throw new PublicHttpException(409, {
          code: 'CONFLICT',
          message: 'Camera source operation in progress',
        });
      if (await hasActiveBrowserUplinkLease(runner, siteId, cameraId)) {
        conflict(
          'Camera has an active browser uplink session; stop it before applying a physical source',
        );
      }
      const path = `/v1/source-control/${siteId}/${encodeURIComponent(camera.externalId)}`;
      const reauthorize = async () => {
        await this.authorize(token, siteId, true);
        if (
          this.config.get('SMARTSITE_AI_SOURCE_APPLY_ENABLED', { infer: true }) !== true ||
          !this.hosts(siteId).some((h) => h.id === hostId && h.origin === host.origin)
        )
          conflict('Physical source host changed');
      };
      const remote = async (suffix: string, body: unknown) =>
        sourceActivationStateSchema.parse(
          await this.call(host.origin, path + suffix, body, AbortSignal.timeout(45000), cameraId),
        );
      return await activateTestedCameraSource(parsed.data, {
        authorize: reauthorize,
        prepare: (command) => remote('/prepare', command),
        issue: async (expected, command) => {
          const currentHost = this.hosts(siteId).find((h) => h.id === hostId);
          if (!currentHost || currentHost.origin !== host.origin)
            conflict('Physical source host changed');
          const assignment: PhysicalSourceAssignment = {
            hostId,
            sourceKind: 'LIVE',
            sourceRevision: parsed.data.expectedRevision + 1,
            probeReceiptId: parsed.data.receiptId,
            activationCommandId: command,
          };
          const generation =
            expected === null
              ? await bootstrapCameraWorkerGeneration(
                  this.database!,
                  cameraId,
                  [cameraId],
                  43200000,
                  undefined,
                  assignment,
                )
              : await renewCameraWorkerGeneration(
                  this.database!,
                  cameraId,
                  [cameraId],
                  43200000,
                  undefined,
                  expected,
                  command,
                  undefined,
                  assignment,
                );
          // The old process has stopped and no new process may start before old geometry is retired.
          await this.database!.transaction(async (manager) => {
            const rows = await manager.query(
              'SELECT id FROM camera WHERE id=$1 AND site_id=$2 FOR UPDATE',
              [cameraId, siteId],
            );
            if (rows.length !== 1) missing();
            await manager.query(
              'UPDATE camera_view_revision SET is_current=false,retired_at=clock_timestamp() WHERE camera_id=$1 AND site_id=$2 AND is_current=true',
              [cameraId, siteId],
            );
          });
          return generation;
        },
        commit: (commandId, generation) => remote('/commit', { commandId, generation }),
      });
    } catch (error) {
      if (error instanceof HttpException) throw error;
      return unavailable();
    } finally {
      let releaseError: Error | undefined;
      try {
        if (locked)
          await runner.query(
            "SELECT pg_advisory_unlock(hashtext(current_schema() || ':source-apply'),hashtext($1))",
            [cameraId],
          );
      } catch {
        releaseError = new Error('Camera source lock release failed');
      } finally {
        await session.close(releaseError);
      }
    }
  }
}
