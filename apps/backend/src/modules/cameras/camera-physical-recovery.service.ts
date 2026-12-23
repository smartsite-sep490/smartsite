import {
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
} from '@nestjs/common';
import { CameraSourceService } from './camera-source.service.js';
import { PhysicalRuntimeRecovery } from './physical-runtime-recovery.js';

type Targets = Awaited<ReturnType<CameraSourceService['backgroundRecoveryTargetsWithOrigin']>>;

@Injectable()
export class CameraPhysicalRecoveryService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly recovery: PhysicalRuntimeRecovery;
  private readonly logger = new Logger(CameraPhysicalRecoveryService.name);
  private timer?: ReturnType<typeof setTimeout>;
  private sweep?: Promise<void>;
  private nextFirst = 0;
  private pending: Targets[] = [];
  private readonly running = new Map<string, Promise<void>>();
  private revision = 0;
  private readonly renewing = new Set<Targets[number]>();
  private stopping = false;
  constructor(private readonly sources: CameraSourceService) {
    this.recovery = new PhysicalRuntimeRecovery(
      (siteId, cameraId) => sources.physicalRuntimeCandidate(siteId, cameraId),
      async (candidate, recheck) => {
        let enteredGate = false;
        try {
          await sources.resumeAfterRuntimeExit(
            {
              cameraId: candidate.cameraId,
              generationId: candidate.status.generationBinding.workerGenerationId,
              streamSessionId: candidate.status.generationBinding.streamSessionId,
            },
            () => {
              enteredGate = true;
              return recheck();
            },
          );
        } catch (error) {
          // CameraSourceService must invoke this gate before /prepare-resume.
          // Lock contention and read-only host failures can precede it.
          if (!enteredGate) return 'PREFLIGHT_FAILED' as const;
          throw error;
        }
        this.logger.log({ event: 'PHYSICAL_RECOVERY_RESUMED', cameraId: candidate.cameraId });
      },
      () => performance.now(),
      30_000,
      3,
      (cameraId) => this.logger.warn({ event: 'PHYSICAL_RECOVERY_UNAVAILABLE', cameraId }),
      (cameraId, reasonCode) =>
        this.logger.warn({
          event: 'PHYSICAL_RECOVERY_BUDGET_EXHAUSTED',
          cameraId,
          reasonCode,
        }),
    );
  }

  onApplicationBootstrap(): void {
    this.scheduleSweep();
  }

  private scheduleSweep(): void {
    if (this.stopping || this.timer || this.sweep || !this.sources.backgroundRecoveryEnabled())
      return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.sweep = this.runSweep()
        .catch(() => {
          this.revision++;
          this.renewing.clear();
          this.pending = [];
          this.recovery.retainScope([]);
          this.logger.warn({ event: 'PHYSICAL_RECOVERY_DISCOVERY_UNAVAILABLE' });
        })
        .finally(() => {
          this.sweep = undefined;
          this.scheduleSweep();
        });
    }, 30_000);
    this.timer.unref();
  }

  private async runSweep(): Promise<void> {
    const targets = await this.sources.backgroundRecoveryTargetsWithOrigin();
    if (this.stopping) return;
    this.revision++;
    this.pending = [];
    // A slow preflight may span several sweeps. Only continuous ownership
    // may finish it. Removing this specific object cancels it even if a
    // later discovery restores the same site/camera/host combination.
    for (const active of this.renewing) {
      if (
        !targets.some(
          (item) =>
            item.renewalDue &&
            item.siteId === active.siteId &&
            item.cameraId === active.cameraId &&
            item.origin === active.origin,
        )
      ) {
        this.renewing.delete(active);
      }
    }
    this.recovery.retainScope(targets);
    // Bounded concurrency keeps an unavailable host from blocking unrelated sites.
    // The host gate admits one restart at a time. A fixed DB order lets two
    // alternating preflight failures monopolize it, starving later cameras.
    if (!targets.length) {
      this.nextFirst = 0;
      return;
    }
    const first = this.nextFirst % targets.length;
    this.nextFirst = (first + 1) % targets.length;
    this.pending = this.recovery.groupByHost([...targets.slice(first), ...targets.slice(0, first)]);
    this.dispatch();
  }

  // Discovery keeps its own cadence. Replace queued work on each sweep, but
  // never overlap two groups at the same origin or exceed four host probes.
  private dispatch(): void {
    while (!this.stopping && this.running.size < 4 && this.pending.length) {
      const group = this.pending.shift()!;
      const host = this.recovery.schedulingKey(group[0]!);
      if (this.running.has(host)) continue;
      const work = this.probeGroup(group, this.revision)
        .catch(() => this.logger.warn({ event: 'PHYSICAL_RECOVERY_PROBE_UNAVAILABLE' }))
        .finally(() => {
          this.running.delete(host);
          this.dispatch();
        });
      this.running.set(host, work);
    }
  }

  private async probeGroup(group: Targets, revision: number): Promise<void> {
    for (const target of group) {
      if (this.stopping || revision !== this.revision || !this.sources.backgroundRecoveryEnabled())
        return;
      if (target.renewalDue) {
        this.renewing.add(target);
        try {
          if (
            await this.sources.renewPhysicalLease(
              target.siteId,
              target.cameraId,
              () => !this.stopping && this.renewing.has(target),
            )
          ) {
            this.logger.log({ event: 'PHYSICAL_LEASE_RENEWED', cameraId: target.cameraId });
            continue;
          }
        } catch {
          this.logger.warn({
            event: 'PHYSICAL_LEASE_RENEWAL_UNAVAILABLE',
            cameraId: target.cameraId,
          });
          continue;
        } finally {
          this.renewing.delete(target);
        }
        if (
          this.stopping ||
          revision !== this.revision ||
          !this.sources.backgroundRecoveryEnabled()
        )
          return;
      }
      await this.recovery.progress(target.siteId, target.cameraId, 'background');
    }
  }

  /** Interactive callers must authorize the monitoring read first. */
  progress(siteId: string, cameraId: string): Promise<void> {
    // Once polling owns recovery, media reads must not join a slow host queue.
    if ((this.timer || this.sweep) && this.sources.backgroundRecoveryEnabled())
      return Promise.resolve();
    return this.recovery.progress(siteId, cameraId);
  }

  async onModuleDestroy(): Promise<void> {
    this.stopping = true;
    clearTimeout(this.timer);
    this.pending = [];
    await Promise.all([this.recovery.onModuleDestroy(), this.sweep, ...this.running.values()]);
  }
}
