import {
  Inject,
  Injectable,
  Logger,
  Optional,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import type { BackendEnvironment } from '../../config/environment.js';
import {
  type BrowserWorkerOwnershipPhase,
  type BrowserWorkerSupervisor,
  createBrowserWorkerSupervisor,
} from '../../scripts/browser-worker-supervisor.js';
import { BrowserWorkerHost, BrowserWorkerOwnershipUncertainError } from './browser-worker-host.js';
import { CameraBrowserUplinkService } from './camera-browser-uplink.service.js';
import { hostSupportsSite } from './camera-source-contract.js';
import {
  BROWSER_DISPATCH_FAILURE_COOLDOWN_MS,
  BROWSER_DISPATCH_GENERATION_TTL_MS,
  BROWSER_DISPATCH_INTERVAL_MS,
  BROWSER_DISPATCH_MAX_ACTIVE_CAMERAS,
  BROWSER_DISPATCH_MAX_COOLDOWN_ENTRIES,
  BROWSER_DISPATCH_MAX_STATUS_FAILURES,
  BROWSER_DISPATCH_METADATA_LIMIT,
  createRemoteOwnedBrowserWorker,
  findAuthorizedActiveBrowserCapture,
  hostsForSite,
  listFreshAuthorizedBrowserCaptures,
  parseValidatedBrowserSourceHosts,
  reconcileExistingCameraGenerationOwner,
  tryAcquireBrowserDispatchLock,
  type BrowserCaptureMetadataCandidate,
  type BrowserDispatchLock,
  type BrowserWorkerHostFactory,
  type RemoteOwnedWorker,
  type ValidatedBrowserSourceHost,
} from './camera-browser-worker-dispatch.js';
import {
  BROWSER_SESSION_GENERATION_MAX_MS,
  revokeCameraWorkerGeneration,
} from './camera-worker-generations.js';
import { readIssuedCameraPolicyBundle } from './camera-policy-bundle-reader.js';

const DEFAULT_DEV_SERVICE_TOKEN = 'smartsite_local_dev_service_token_only';
const DEFAULT_LOCK_CONTENTION_COOLDOWN_MS = 10_000;
const DEFAULT_STARTUP_PROGRESS_MAX_WAIT_MS = 2_000;

async function waitBounded(task: Promise<void>, maxWaitMs: number): Promise<void> {
  if (maxWaitMs <= 0) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      task,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, maxWaitMs);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

export interface ProgressCameraOptions {
  readonly startupOnly?: boolean;
  readonly maxWaitMs?: number;
}

type LivenessAwareDispatchLock = BrowserDispatchLock & {
  isAlive?: () => Promise<boolean>;
};

export const CAMERA_BROWSER_WORKER_RUNTIME_OPTIONS = Symbol(
  'CAMERA_BROWSER_WORKER_RUNTIME_OPTIONS',
);

export interface BrowserWorkerSupervisorCameraConfig {
  readonly siteId: string;
  readonly cameraId: string;
  readonly leaseMs: number;
  readonly allowedCameraIds: readonly string[];
  readonly maximumStarts?: number;
  readonly hostId?: string;
  readonly initialRetiredGenerationId?: string;
}

export type BrowserWorkerSupervisorFactory = (
  camera: BrowserWorkerSupervisorCameraConfig,
  capture: CameraBrowserUplinkService,
  database: DataSource,
  launch: Parameters<typeof createBrowserWorkerSupervisor>[3],
) => BrowserWorkerSupervisor;

export type { BrowserWorkerHostFactory };

export interface CameraBrowserWorkerRuntimeOptions {
  readonly intervalMs?: number;
  readonly generationTtlMs?: number;
  readonly maxActiveCameras?: number;
  readonly metadataLimit?: number;
  readonly maxStatusFailures?: number;
  readonly failureCooldownMs?: number;
  readonly lockContentionCooldownMs?: number;
  readonly startupProgressMaxWaitMs?: number;
  readonly clock?: () => number;
  readonly fetcher?: typeof fetch;
  readonly createHost?: BrowserWorkerHostFactory;
  readonly createSupervisor?: BrowserWorkerSupervisorFactory;
  readonly isConfigurationReady?: (cameraId: string) => Promise<boolean>;
  readonly revokeGeneration?: typeof revokeCameraWorkerGeneration;
  readonly logger?: Pick<Logger, 'warn' | 'error'>;
}

type OwnerFenceReason = 'CLOSE_FAILED' | 'UNRESOLVED_ISSUANCE';

interface ActiveDispatchOwner {
  readonly siteId: string;
  readonly cameraId: string;
  readonly hostId: string;
  readonly hostOrigin: string;
  readonly lock: BrowserDispatchLock;
  readonly supervisor: BrowserWorkerSupervisor;
  activeWorker?: RemoteOwnedWorker;
  lastProgressAt: number;
  consecutiveStatusFailures: number;
  fenceReason: OwnerFenceReason | null;
}

interface ValidatedRuntimeConfiguration {
  readonly hosts: readonly ValidatedBrowserSourceHost[];
  readonly serviceToken: string;
  readonly previewSources: Readonly<Record<string, string>>;
}

/**
 * Production NestJS runtime managing bounded, multi-Backend-exclusive dispatch of browser
 * camera readers onto configured Site hosts using per-camera non-blocking task tracking.
 */
@Injectable()
export class CameraBrowserWorkerRuntime implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger: Pick<Logger, 'warn' | 'error'>;
  private readonly intervalMs: number;
  private readonly generationTtlMs: number;
  private readonly maxActiveCameras: number;
  private readonly metadataLimit: number;
  private readonly maxStatusFailures: number;
  private readonly failureCooldownMs: number;
  private readonly lockContentionCooldownMs: number;
  private readonly startupProgressMaxWaitMs: number;
  private readonly clock: () => number;
  private readonly createHost: BrowserWorkerHostFactory;
  private readonly createSupervisor: BrowserWorkerSupervisorFactory;
  private readonly isConfigurationReady: (cameraId: string) => Promise<boolean>;
  private readonly revokeGeneration: typeof revokeCameraWorkerGeneration;

  private readonly owners = new Map<string, ActiveDispatchOwner>();
  private readonly cameraTasks = new Map<string, Promise<void>>();
  private readonly startingCameras = new Set<string>();
  private readonly retryCooldownUntil = new Map<string, number>();
  private readonly siteHostCursor = new Map<string, number>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private activeTick: Promise<boolean> | undefined;
  private shuttingDown = false;

  constructor(
    private readonly config: ConfigService<BackendEnvironment, true>,
    private readonly database: DataSource,
    private readonly capture: CameraBrowserUplinkService,
    @Optional()
    @Inject(CAMERA_BROWSER_WORKER_RUNTIME_OPTIONS)
    options?: CameraBrowserWorkerRuntimeOptions,
  ) {
    this.logger = options?.logger ?? new Logger(CameraBrowserWorkerRuntime.name);
    this.intervalMs = options?.intervalMs ?? BROWSER_DISPATCH_INTERVAL_MS;
    this.generationTtlMs =
      options?.generationTtlMs ??
      (config.get('SMARTSITE_AI_BROWSER_SESSION_GENERATIONS_ENABLED', { infer: true }) === true
        ? // Preserve the legacy 120s-request/300s-host clock headroom across machines.
          BROWSER_SESSION_GENERATION_MAX_MS - 180_000
        : BROWSER_DISPATCH_GENERATION_TTL_MS);
    this.maxActiveCameras = options?.maxActiveCameras ?? BROWSER_DISPATCH_MAX_ACTIVE_CAMERAS;
    this.metadataLimit = options?.metadataLimit ?? BROWSER_DISPATCH_METADATA_LIMIT;
    this.maxStatusFailures = options?.maxStatusFailures ?? BROWSER_DISPATCH_MAX_STATUS_FAILURES;
    this.failureCooldownMs = options?.failureCooldownMs ?? BROWSER_DISPATCH_FAILURE_COOLDOWN_MS;
    this.lockContentionCooldownMs =
      options?.lockContentionCooldownMs ?? DEFAULT_LOCK_CONTENTION_COOLDOWN_MS;
    this.startupProgressMaxWaitMs =
      options?.startupProgressMaxWaitMs ?? DEFAULT_STARTUP_PROGRESS_MAX_WAIT_MS;
    this.clock = options?.clock ?? Date.now;
    this.createHost =
      options?.createHost ??
      ((origin, token) => new BrowserWorkerHost(origin, token, options?.fetcher));
    this.createSupervisor = options?.createSupervisor ?? createBrowserWorkerSupervisor;
    this.isConfigurationReady =
      options?.isConfigurationReady ??
      (async (cameraId) => {
        try {
          await readIssuedCameraPolicyBundle(this.database, cameraId);
          return true;
        } catch {
          return false;
        }
      });
    this.revokeGeneration = options?.revokeGeneration ?? revokeCameraWorkerGeneration;
  }

  activeCount(): number {
    return this.owners.size;
  }

  fencedCount(): number {
    let count = 0;
    for (const owner of this.owners.values()) {
      if (owner.fenceReason !== null) count += 1;
    }
    return count;
  }

  cooldownCount(): number {
    return this.retryCooldownUntil.size;
  }

  async waitForIdle(): Promise<void> {
    if (this.activeTick) {
      await this.activeTick.catch(() => {});
    }
    while (this.cameraTasks.size > 0) {
      await Promise.all([...this.cameraTasks.values()]);
    }
  }

  private occupiedSlots(): number {
    const unique = new Set<string>(this.owners.keys());
    for (const cameraId of this.startingCameras) unique.add(cameraId);
    return unique.size;
  }

  private pruneRetryCooldowns(nowMs: number): void {
    for (const [cameraId, until] of this.retryCooldownUntil) {
      if (until <= nowMs) {
        this.retryCooldownUntil.delete(cameraId);
      }
    }
  }

  private recordCooldown(cameraId: string, durationMs: number): void {
    const nowMs = this.clock();
    this.pruneRetryCooldowns(nowMs);
    this.retryCooldownUntil.delete(cameraId);
    while (this.retryCooldownUntil.size >= BROWSER_DISPATCH_MAX_COOLDOWN_ENTRIES) {
      const oldest = this.retryCooldownUntil.keys().next().value;
      if (oldest === undefined) break;
      this.retryCooldownUntil.delete(oldest);
    }
    this.retryCooldownUntil.set(cameraId, nowMs + durationMs);
  }

  private recordFailureCooldown(cameraId: string): void {
    this.recordCooldown(cameraId, this.failureCooldownMs);
  }

  private async safeReleaseLock(
    lock: BrowserDispatchLock,
    siteId: string,
    cameraId: string,
  ): Promise<void> {
    try {
      await lock.release();
    } catch {
      this.logger.warn({
        event: 'browser_dispatch_lock_release_failed',
        siteId,
        cameraId,
      });
    }
  }

  private async isLockAlive(lock: BrowserDispatchLock): Promise<boolean> {
    const candidate = lock as LivenessAwareDispatchLock;
    if (typeof candidate.isAlive !== 'function') return true;
    try {
      return (await candidate.isAlive()) === true;
    } catch {
      return false;
    }
  }

  private selectPreferredSiteHost(
    siteId: string,
    siteHosts: readonly ValidatedBrowserSourceHost[],
  ): ValidatedBrowserSourceHost {
    const cursor = this.siteHostCursor.get(siteId) ?? 0;
    return siteHosts[cursor % siteHosts.length]!;
  }

  private advanceSiteHostCursor(siteId: string): void {
    this.siteHostCursor.set(siteId, (this.siteHostCursor.get(siteId) ?? 0) + 1);
  }

  private scheduleCameraTask(cameraId: string, work: () => Promise<void>): boolean {
    if (this.cameraTasks.has(cameraId)) return false;
    const task = work()
      .catch(() => {
        /* Safe structured warnings are logged at the failure site. */
      })
      .finally(() => {
        if (this.cameraTasks.get(cameraId) === task) {
          this.cameraTasks.delete(cameraId);
        }
      });
    this.cameraTasks.set(cameraId, task);
    return true;
  }

  private resolveRuntimeConfig(): ValidatedRuntimeConfiguration | null {
    if (this.config.get('BROWSER_CAMERA_UPLINK_ENABLED', { infer: true }) !== true) return null;
    if (this.config.get('SMARTSITE_AI_SOURCE_APPLY_ENABLED', { infer: true }) !== true) return null;

    const serviceToken = this.config.get('SMARTSITE_AI_SERVICE_TOKEN', { infer: true });
    const nodeEnv = this.config.get('NODE_ENV', { infer: true });
    if (
      typeof serviceToken !== 'string' ||
      serviceToken.trim().length === 0 ||
      /\s/.test(serviceToken) ||
      (nodeEnv === 'production' && serviceToken === DEFAULT_DEV_SERVICE_TOKEN)
    ) {
      return null;
    }

    const hosts = parseValidatedBrowserSourceHosts(this.config);
    if (hosts.length === 0) return null;

    const previewSources = this.config.get('SMARTSITE_AI_PREVIEW_SOURCES', { infer: true }) ?? {};
    return { hosts, serviceToken, previewSources };
  }

  onApplicationBootstrap(): void {
    if (this.shuttingDown || this.timer || this.activeTick) return;
    if (!this.resolveRuntimeConfig()) return;
    this.scheduleNextTick();
  }

  private scheduleNextTick(): void {
    if (this.shuttingDown || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.tick().finally(() => {
        if (
          !this.shuttingDown &&
          (this.resolveRuntimeConfig() !== null ||
            this.owners.size > 0 ||
            this.cameraTasks.size > 0)
        ) {
          this.scheduleNextTick();
        }
      });
    }, this.intervalMs);
    this.timer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    this.shuttingDown = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
    await this.waitForIdle();
    await Promise.all([...this.owners.values()].map((owner) => this.closeOwner(owner)));
    if (this.owners.size > 0) {
      this.logger.warn({
        event: 'browser_dispatch_shutdown_incomplete_fenced',
        fencedCount: this.fencedCount(),
        remainingCount: this.owners.size,
      });
      await Promise.all(
        [...this.owners.values()].map((owner) =>
          this.safeReleaseLock(owner.lock, owner.siteId, owner.cameraId),
        ),
      );
    }
  }

  async tick(): Promise<boolean> {
    if (this.shuttingDown || this.activeTick) return false;
    const runtimeConfig = this.resolveRuntimeConfig();
    if (!runtimeConfig && this.owners.size === 0 && this.cameraTasks.size === 0) return false;

    const run = this.executeTick(runtimeConfig).finally(() => {
      if (this.activeTick === run) this.activeTick = undefined;
    });
    this.activeTick = run;
    return run;
  }

  /** Keep this camera's lifecycle inside an authenticated request on request-based hosts. */
  async progressCamera(
    siteId: string,
    cameraId: string,
    options?: ProgressCameraOptions,
  ): Promise<void> {
    if (this.shuttingDown) return;
    siteId = siteId.toLowerCase();
    cameraId = cameraId.toLowerCase();
    const startupOnly = options?.startupOnly === true;
    const owner = this.owners.get(cameraId);
    if (owner && owner.siteId !== siteId) return;
    // On request-based runtimes the background tick can be suspended. A successful
    // upload must not assume an old owner handle proves the worker is still alive.
    // Skip normal uploads and use the existing scoped supervisor only after two
    // missed dispatch intervals. Pending tasks still coalesce without blocking ACKs.
    if (owner && startupOnly && this.clock() - owner.lastProgressAt < 2 * this.intervalMs) return;
    const pending = this.cameraTasks.get(cameraId);
    if (pending) {
      if (startupOnly) return;
      await pending;
      return;
    }
    const runtimeConfig = this.resolveRuntimeConfig();
    if (owner) {
      this.scheduleCameraTask(cameraId, () => this.reconcileOwned(owner, runtimeConfig));
    } else {
      if (
        !runtimeConfig ||
        this.occupiedSlots() >= this.maxActiveCameras ||
        this.startingCameras.has(cameraId) ||
        (this.retryCooldownUntil.get(cameraId) ?? 0) > this.clock() ||
        hostsForSite(runtimeConfig.hosts, siteId).length === 0
      )
        return;
      this.startingCameras.add(cameraId);
      this.scheduleCameraTask(cameraId, async () => {
        try {
          const capture = await findAuthorizedActiveBrowserCapture(
            this.database,
            siteId,
            cameraId,
            new Date(this.clock()),
            true,
          );
          if (!capture || Object.hasOwn(runtimeConfig.previewSources, capture.cameraExternalId))
            return;
          await this.startCandidateCamera({ siteId, cameraId, ...capture }, runtimeConfig);
        } catch {
          this.recordFailureCooldown(cameraId);
          this.logger.warn({ event: 'browser_dispatch_request_progress_failed', siteId, cameraId });
        } finally {
          this.startingCameras.delete(cameraId);
        }
      });
    }
    // Await the task itself, not only discovery; returning earlier loses CPU after the response.
    const task = this.cameraTasks.get(cameraId);
    if (!task) return;
    const maxWaitMs =
      options?.maxWaitMs ?? (startupOnly ? this.startupProgressMaxWaitMs : undefined);
    if (maxWaitMs !== undefined && Number.isFinite(maxWaitMs)) {
      await waitBounded(task, maxWaitMs);
      return;
    }
    await task;
  }

  /** A committed uplink stop must also settle the owner before its last request ends. */
  async settleStoppedCamera(siteId: string, cameraId: string): Promise<void> {
    siteId = siteId.toLowerCase();
    cameraId = cameraId.toLowerCase();
    await this.cameraTasks.get(cameraId);
    const owner = this.owners.get(cameraId);
    if (!owner || owner.siteId !== siteId) return;
    this.scheduleCameraTask(cameraId, () =>
      this.reconcileOwned(owner, this.resolveRuntimeConfig()),
    );
    await this.cameraTasks.get(cameraId);
  }

  private async closeOwner(owner: ActiveDispatchOwner): Promise<boolean> {
    if (owner.fenceReason === 'UNRESOLVED_ISSUANCE' || !owner.activeWorker) {
      // Never treat a supervisor.close() no-op as proof when no active worker handle exists.
      owner.activeWorker = undefined;
      owner.fenceReason = 'UNRESOLVED_ISSUANCE';
      this.logger.warn({
        event: 'browser_dispatch_unresolved_issuance_fenced',
        siteId: owner.siteId,
        cameraId: owner.cameraId,
        hostId: owner.hostId,
      });
      return false;
    }

    const worker = owner.activeWorker;
    try {
      await owner.supervisor.close();
      if (!worker.isConfirmedStopped()) {
        owner.activeWorker = undefined;
        owner.fenceReason = 'UNRESOLVED_ISSUANCE';
        this.logger.warn({
          event: 'browser_dispatch_close_unconfirmed_retained_fence',
          siteId: owner.siteId,
          cameraId: owner.cameraId,
          hostId: owner.hostId,
        });
        return false;
      }
    } catch {
      owner.fenceReason = 'CLOSE_FAILED';
      this.logger.warn({
        event: 'browser_dispatch_close_retained_fence',
        siteId: owner.siteId,
        cameraId: owner.cameraId,
        hostId: owner.hostId,
      });
      return false;
    }
    owner.activeWorker = undefined;
    owner.fenceReason = null;
    this.owners.delete(owner.cameraId);
    await this.safeReleaseLock(owner.lock, owner.siteId, owner.cameraId);
    return true;
  }

  private buildLaunchPort(
    ownerRef: { current?: ActiveDispatchOwner },
    siteId: string,
    cameraId: string,
    host: ValidatedBrowserSourceHost,
    serviceToken: string,
  ): Parameters<typeof createBrowserWorkerSupervisor>[3] {
    return async (reader, generation) => {
      if (this.shuttingDown) {
        throw new Error('Browser worker dispatch is shutting down');
      }
      const owner = ownerRef.current!;
      const hostAdapter = this.createHost(host.origin, serviceToken);
      const remoteWorker = createRemoteOwnedBrowserWorker({
        siteId,
        cameraId,
        hostId: host.id,
        generationId: generation.workerGenerationId,
        host: hostAdapter,
        logger: this.logger,
      });
      const cameraExternalId =
        (
          await findAuthorizedActiveBrowserCapture(
            this.database,
            siteId,
            cameraId,
            new Date(this.clock()),
          )
        )?.cameraExternalId ?? '';
      if (!cameraExternalId || this.shuttingDown) {
        throw new Error('Browser capture became unavailable before launch');
      }
      try {
        await hostAdapter.start({
          siteId,
          cameraId,
          cameraExternalId,
          reader,
          generation,
        });
        owner.activeWorker = remoteWorker;
        owner.consecutiveStatusFailures = 0;
        return remoteWorker;
      } catch (error) {
        if (error instanceof BrowserWorkerOwnershipUncertainError) {
          remoteWorker.markExited();
          owner.activeWorker = remoteWorker;
          owner.fenceReason = 'CLOSE_FAILED';
          this.logger.warn({
            event: 'browser_dispatch_uncertain_start_fenced',
            siteId,
            cameraId,
            hostId: host.id,
            generationId: generation.workerGenerationId.toLowerCase(),
          });
          return remoteWorker;
        }
        throw error;
      }
    };
  }

  private async reconcileOwned(
    owner: ActiveDispatchOwner,
    runtimeConfig: ValidatedRuntimeConfiguration | null,
  ): Promise<void> {
    owner.lastProgressAt = this.clock();
    if (this.shuttingDown || owner.fenceReason !== null || !runtimeConfig) {
      await this.closeOwner(owner);
      return;
    }

    if (!(await this.isLockAlive(owner.lock))) {
      this.logger.warn({
        event: 'browser_dispatch_lock_lost',
        siteId: owner.siteId,
        cameraId: owner.cameraId,
        hostId: owner.hostId,
      });
      await this.closeOwner(owner);
      return;
    }

    const hostStillValid = runtimeConfig.hosts.some(
      (host) =>
        host.id === owner.hostId &&
        host.origin === owner.hostOrigin &&
        hostSupportsSite(host, owner.siteId),
    );
    if (!hostStillValid) {
      await this.closeOwner(owner);
      return;
    }

    let authorized: { cameraExternalId: string; leaseId: string } | null;
    try {
      authorized = await findAuthorizedActiveBrowserCapture(
        this.database,
        owner.siteId,
        owner.cameraId,
        new Date(this.clock()),
      );
    } catch {
      this.logger.warn({
        event: 'browser_dispatch_auth_recheck_failed',
        siteId: owner.siteId,
        cameraId: owner.cameraId,
      });
      return;
    }

    if (!authorized || Object.hasOwn(runtimeConfig.previewSources, authorized.cameraExternalId)) {
      await this.closeOwner(owner);
      return;
    }

    if (owner.activeWorker && !owner.activeWorker.isExited()) {
      const status = await owner.activeWorker.pollStatus();
      if (status === 'RUNNING') {
        owner.consecutiveStatusFailures = 0;
      } else if (status === 'STOPPED') {
        owner.activeWorker.markExited();
        await Promise.resolve();
      } else {
        owner.consecutiveStatusFailures += 1;
        if (owner.consecutiveStatusFailures >= this.maxStatusFailures) {
          this.logger.warn({
            event: 'browser_dispatch_status_threshold_exceeded',
            siteId: owner.siteId,
            cameraId: owner.cameraId,
            hostId: owner.hostId,
          });
          owner.activeWorker.markExited();
          await Promise.resolve();
        }
      }
    }

    const previousWorker = owner.activeWorker;
    if (
      (!previousWorker || previousWorker.isExited()) &&
      !(await this.isConfigurationReady(owner.cameraId))
    ) {
      this.recordCooldown(owner.cameraId, this.lockContentionCooldownMs);
      await this.closeOwner(owner);
      return;
    }
    let shouldReleaseCleanOwner = false;
    try {
      const outcome = await owner.supervisor.reconcile();
      if (owner.fenceReason !== null) {
        return;
      }
      if (
        previousWorker &&
        previousWorker.isConfirmedStopped() &&
        owner.activeWorker === previousWorker
      ) {
        owner.activeWorker = undefined;
      }
      if (outcome?.startError && owner.activeWorker === undefined) {
        this.recordFailureCooldown(owner.cameraId);
        this.advanceSiteHostCursor(owner.siteId);
        this.logger.warn({
          event: 'browser_dispatch_reconcile_start_failed',
          siteId: owner.siteId,
          cameraId: owner.cameraId,
          hostId: owner.hostId,
        });
      }
      if (!owner.activeWorker) {
        shouldReleaseCleanOwner = true;
      }
    } catch {
      const supervisorPhase = (owner.supervisor as { ownershipPhase?: BrowserWorkerOwnershipPhase })
        .ownershipPhase;
      const cleanBeforeNewIssue =
        (!owner.activeWorker ||
          (previousWorker !== undefined &&
            owner.activeWorker === previousWorker &&
            previousWorker.isConfirmedStopped())) &&
        owner.fenceReason === null &&
        supervisorPhase === 'BEFORE_ISSUE';
      if (cleanBeforeNewIssue) {
        owner.activeWorker = undefined;
        this.recordFailureCooldown(owner.cameraId);
        this.logger.warn({
          event: 'browser_dispatch_pre_issue_failed',
          siteId: owner.siteId,
          cameraId: owner.cameraId,
          hostId: owner.hostId,
        });
        shouldReleaseCleanOwner = true;
      } else if (owner.activeWorker && !owner.activeWorker.isConfirmedStopped()) {
        owner.fenceReason = 'CLOSE_FAILED';
        this.logger.warn({
          event: 'browser_dispatch_reconcile_failed_retained_fence',
          siteId: owner.siteId,
          cameraId: owner.cameraId,
          hostId: owner.hostId,
        });
      } else {
        owner.activeWorker = undefined;
        owner.fenceReason = 'UNRESOLVED_ISSUANCE';
        this.logger.warn({
          event: 'browser_dispatch_unresolved_issuance_fenced',
          siteId: owner.siteId,
          cameraId: owner.cameraId,
          hostId: owner.hostId,
        });
      }
    }
    if (shouldReleaseCleanOwner) {
      this.owners.delete(owner.cameraId);
      await this.safeReleaseLock(owner.lock, owner.siteId, owner.cameraId);
    }
  }

  private async startCandidateCamera(
    candidate: BrowserCaptureMetadataCandidate,
    runtimeConfig: ValidatedRuntimeConfiguration,
  ): Promise<void> {
    if (this.shuttingDown) return;
    const siteId = candidate.siteId.toLowerCase();
    const cameraId = candidate.cameraId.toLowerCase();
    const siteHosts = hostsForSite(runtimeConfig.hosts, siteId);
    if (siteHosts.length === 0) return;
    // The browser worker requests policy v2 during boot. Do not repeatedly issue
    // generations while the Manager is still drawing regions/choosing PPE.
    if (!(await this.isConfigurationReady(cameraId))) {
      this.recordCooldown(cameraId, this.lockContentionCooldownMs);
      return;
    }

    let lock: BrowserDispatchLock | null;
    try {
      lock = await tryAcquireBrowserDispatchLock(this.database, cameraId);
    } catch {
      this.recordCooldown(cameraId, this.lockContentionCooldownMs);
      this.logger.warn({ event: 'browser_dispatch_lock_failed', siteId, cameraId });
      return;
    }
    if (!lock) {
      this.recordCooldown(cameraId, this.lockContentionCooldownMs);
      return;
    }

    if (this.shuttingDown) {
      await this.safeReleaseLock(lock, siteId, cameraId);
      return;
    }

    let reconciled: Awaited<ReturnType<typeof reconcileExistingCameraGenerationOwner>>;
    try {
      const preferredHost = this.selectPreferredSiteHost(siteId, siteHosts);
      reconciled = await reconcileExistingCameraGenerationOwner({
        database: this.database,
        siteId,
        cameraId,
        candidateLeaseId: candidate.leaseId,
        siteHosts,
        preferredHost,
        serviceToken: runtimeConfig.serviceToken,
        createHost: this.createHost,
        logger: this.logger,
        revokeGeneration: this.revokeGeneration,
      });
    } catch {
      this.recordFailureCooldown(cameraId);
      await this.safeReleaseLock(lock, siteId, cameraId);
      this.logger.warn({ event: 'browser_dispatch_start_aborted', siteId, cameraId });
      return;
    }

    if (reconciled.status !== 'READY' || this.shuttingDown) {
      if (reconciled.status === 'FAIL_CLOSED') {
        this.recordFailureCooldown(cameraId);
      }
      await this.safeReleaseLock(lock, siteId, cameraId);
      return;
    }

    if (!(await this.isLockAlive(lock)) || this.shuttingDown) {
      if (!this.shuttingDown) {
        this.recordFailureCooldown(cameraId);
        this.logger.warn({ event: 'browser_dispatch_lock_lost', siteId, cameraId });
      }
      await this.safeReleaseLock(lock, siteId, cameraId);
      return;
    }

    const ownerRef: { current?: ActiveDispatchOwner } = {};
    const chosenHost = reconciled.host;
    let supervisor: BrowserWorkerSupervisor;
    try {
      supervisor = this.createSupervisor(
        {
          siteId,
          cameraId,
          leaseMs: this.generationTtlMs,
          allowedCameraIds: [cameraId],
          hostId: chosenHost.id,
          ...(reconciled.initialRetiredGenerationId !== undefined
            ? { initialRetiredGenerationId: reconciled.initialRetiredGenerationId }
            : {}),
        },
        this.capture,
        this.database,
        this.buildLaunchPort(ownerRef, siteId, cameraId, chosenHost, runtimeConfig.serviceToken),
      );
    } catch {
      this.recordFailureCooldown(cameraId);
      await this.safeReleaseLock(lock, siteId, cameraId);
      this.logger.warn({ event: 'browser_dispatch_start_aborted', siteId, cameraId });
      return;
    }

    const owner: ActiveDispatchOwner = {
      siteId,
      cameraId,
      hostId: chosenHost.id,
      hostOrigin: chosenHost.origin,
      lock,
      supervisor,
      lastProgressAt: this.clock(),
      consecutiveStatusFailures: 0,
      fenceReason: null,
    };
    ownerRef.current = owner;

    let shouldReleaseLock = false;
    try {
      const outcome = await supervisor.reconcile();
      if (owner.activeWorker || owner.fenceReason !== null) {
        this.retryCooldownUntil.delete(cameraId);
        this.owners.set(cameraId, owner);
      } else {
        if (outcome?.startError) {
          this.recordFailureCooldown(cameraId);
          this.advanceSiteHostCursor(siteId);
        }
        shouldReleaseLock = true;
      }
    } catch {
      const supervisorPhase = (supervisor as { ownershipPhase?: BrowserWorkerOwnershipPhase })
        .ownershipPhase;
      if (!owner.activeWorker && owner.fenceReason === null && supervisorPhase === 'BEFORE_ISSUE') {
        this.recordFailureCooldown(cameraId);
        this.logger.warn({
          event: 'browser_dispatch_pre_issue_failed',
          siteId,
          cameraId,
          hostId: chosenHost.id,
        });
        shouldReleaseLock = true;
      } else {
        if (owner.activeWorker && !owner.activeWorker.isConfirmedStopped()) {
          owner.fenceReason = 'CLOSE_FAILED';
        } else {
          owner.activeWorker = undefined;
          owner.fenceReason = 'UNRESOLVED_ISSUANCE';
        }
        this.retryCooldownUntil.delete(cameraId);
        this.owners.set(cameraId, owner);
        this.logger.warn({
          event:
            owner.fenceReason === 'UNRESOLVED_ISSUANCE'
              ? 'browser_dispatch_unresolved_issuance_fenced'
              : 'browser_dispatch_start_failed_retained_fence',
          siteId,
          cameraId,
          hostId: owner.hostId,
        });
      }
    }
    if (shouldReleaseLock) {
      await this.safeReleaseLock(lock, siteId, cameraId);
    }
  }

  private async executeTick(runtimeConfig: ValidatedRuntimeConfiguration | null): Promise<boolean> {
    // 1. Schedule non-blocking concurrent owner reconciliations first so renewals never wait behind discovery or slow starts.
    for (const owner of [...this.owners.values()]) {
      if (this.shuttingDown) break;
      this.scheduleCameraTask(owner.cameraId, () => this.reconcileOwned(owner, runtimeConfig));
    }

    if (this.shuttingDown || !runtimeConfig) {
      return this.owners.size > 0 || this.cameraTasks.size > 0;
    }
    if (this.occupiedSlots() >= this.maxActiveCameras) return true;

    const nowMs = this.clock();
    this.pruneRetryCooldowns(nowMs);

    let candidates: BrowserCaptureMetadataCandidate[];
    try {
      candidates = await listFreshAuthorizedBrowserCaptures(
        this.database,
        runtimeConfig.hosts,
        new Date(nowMs),
        this.metadataLimit,
      );
    } catch {
      this.logger.warn({ event: 'browser_dispatch_discovery_failed' });
      return true;
    }

    for (const candidate of candidates) {
      if (this.shuttingDown || this.occupiedSlots() >= this.maxActiveCameras) break;
      const siteId = candidate.siteId.toLowerCase();
      const cameraId = candidate.cameraId.toLowerCase();
      if (
        this.owners.has(cameraId) ||
        this.startingCameras.has(cameraId) ||
        this.cameraTasks.has(cameraId) ||
        (this.retryCooldownUntil.get(cameraId) ?? 0) > nowMs ||
        Object.hasOwn(runtimeConfig.previewSources, candidate.cameraExternalId)
      ) {
        continue;
      }
      if (hostsForSite(runtimeConfig.hosts, siteId).length === 0) continue;

      this.startingCameras.add(cameraId);
      const scheduled = this.scheduleCameraTask(cameraId, async () => {
        try {
          await this.startCandidateCamera(candidate, runtimeConfig);
        } finally {
          this.startingCameras.delete(cameraId);
        }
      });
      if (!scheduled) {
        this.startingCameras.delete(cameraId);
      }
    }

    return true;
  }
}
