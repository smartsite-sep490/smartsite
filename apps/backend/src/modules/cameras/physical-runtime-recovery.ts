import { isDeepStrictEqual } from 'node:util';
import type { SourceRuntimeStatus } from '@smartsite/contracts';

export interface PhysicalRecoveryCandidate {
  siteId: string;
  cameraId: string;
  hostId: string;
  origin: string;
  configurationVersion: number;
  viewRevision: number | null;
  bundleSha256: string | null;
  status: SourceRuntimeStatus;
}

export const PHYSICAL_RECOVERY_BUDGET_EXHAUSTED_REASON =
  'PHYSICAL_RECOVERY_BUDGET_EXHAUSTED' as const;
export type PhysicalRecoveryBudgetExhaustedReason =
  typeof PHYSICAL_RECOVERY_BUDGET_EXHAUSTED_REASON | 'PHYSICAL_RECOVERY_HISTORY_FULL';

const ready = (
  value: PhysicalRecoveryCandidate | null,
  siteId: string,
  cameraId: string,
): value is PhysicalRecoveryCandidate =>
  value?.status.state === 'EXITED' &&
  value.siteId === siteId &&
  value.cameraId === cameraId &&
  value.status.generationBinding.cameraId === cameraId &&
  value.status.admissionConfigured &&
  value.status.resourcesReady &&
  value.status.resourceReason === 'READY';

/** Shared restart fence for authorized reads and the optional background sweep. */
export class PhysicalRuntimeRecovery {
  // Keep spent generations independently of the current polling cohort.
  // Never evict a spent budget or a command with an uncertain outcome.
  private readonly attempts = new Map<string, Set<string>>();
  private readonly entries = new Map<
    string,
    {
      observed?: PhysicalRecoveryCandidate;
      since: number;
      lastChecked?: number;
      scopeLost?: boolean;
      exhaustedReported?: boolean;
      lastOrigin?: string;
    }
  >();
  private readonly active = new Map<string, Promise<void>>();
  private readonly hostTails = new Map<string, Promise<void>>();
  private stopping = false;

  constructor(
    private readonly inspect: (
      siteId: string,
      cameraId: string,
    ) => Promise<PhysicalRecoveryCandidate | null>,
    private readonly resume: (
      candidate: PhysicalRecoveryCandidate,
      recheck: () => Promise<boolean>,
    ) => Promise<void | 'PREFLIGHT_FAILED'>,
    private readonly now: () => number = () => performance.now(),
    private readonly cooldownMs = 30_000,
    private readonly maxStarts = 3,
    private readonly onUnavailable: (cameraId: string) => void = () => {},
    private readonly onBudgetExhausted: (
      cameraId: string,
      reasonCode: PhysicalRecoveryBudgetExhaustedReason,
    ) => void = () => {},
  ) {
    if (
      !Number.isSafeInteger(cooldownMs) ||
      cooldownMs < 1000 ||
      !Number.isSafeInteger(maxStarts) ||
      maxStarts < 1 ||
      maxStarts > 3
    )
      throw new Error('Invalid physical recovery limits');
  }

  retainScope(targets: readonly { siteId: string; cameraId: string }[]): void {
    const keep = new Set(targets.map((t) => `${t.siteId}/${t.cameraId}`));
    for (const [key, entry] of this.entries) {
      if (keep.has(key)) continue;
      // An absent assignment must earn a fresh cooldown if it returns. Preserve spent budgets.
      entry.observed = undefined;
      entry.exhaustedReported = false;
      if (this.active.has(key)) entry.scopeLost = true;
      else this.entries.delete(key);
    }
  }

  /** Scheduling hint only. Fresh probes still determine scope and host identity. */
  schedulingKey(target: { siteId: string; cameraId: string; origin?: string }): string {
    const key = `${target.siteId}/${target.cameraId}`;
    return target.origin ?? this.entries.get(key)?.lastOrigin ?? `unknown:${key}`;
  }

  groupByHost<T extends { siteId: string; cameraId: string; origin?: string }>(
    targets: readonly T[],
  ): T[][] {
    const groups = new Map<string, T[]>();
    for (const target of targets) {
      const host = this.schedulingKey(target);
      const group = groups.get(host);
      if (group) group.push(target);
      else groups.set(host, [target]);
    }
    return [...groups.values()];
  }

  progress(
    siteId: string,
    cameraId: string,
    mode: 'interactive' | 'background' = 'interactive',
  ): Promise<void> {
    const key = `${siteId}/${cameraId}`;
    if (this.stopping) return Promise.resolve();
    const active = this.active.get(key);
    if (active) return active;
    if (!this.entries.has(key)) {
      if (this.entries.size >= 128) {
        const stale = [...this.entries].find(
          ([id, entry]) => !entry.observed && !this.active.has(id),
        );
        if (!stale) return Promise.resolve();
        this.entries.delete(stale[0]);
      }
      this.entries.set(key, { since: 0 });
    }
    const entry = this.entries.get(key)!;
    if (
      entry.lastChecked !== undefined &&
      this.now() - entry.lastChecked < Math.min(5000, this.cooldownMs)
    )
      return Promise.resolve();
    entry.lastChecked = this.now();
    entry.scopeLost = false;
    const operation = this.run(siteId, cameraId, key, mode)
      .catch(() => {
        // An unavailable/uncertain host is never a restart signal.
        const failed = this.entries.get(key)!;
        failed.observed = undefined;
        failed.exhaustedReported = false;
        this.onUnavailable(cameraId);
      })
      .finally(() => {
        this.active.delete(key);
        if (entry.scopeLost) this.entries.delete(key);
      });
    this.active.set(key, operation);
    return operation;
  }

  private async run(
    siteId: string,
    cameraId: string,
    key: string,
    mode: 'interactive' | 'background',
  ): Promise<void> {
    const entry = this.entries.get(key)!;
    // The sweep timer starts before host I/O finishes. A faster second probe
    // can otherwise miss the cooldown by milliseconds and cost a full sweep.
    if (mode === 'background' && entry.observed) {
      const remaining = Math.ceil(entry.since + this.cooldownMs - this.now());
      if (remaining > 0 && remaining <= 1_000) {
        await new Promise<void>((resolve) => setTimeout(resolve, remaining));
        if (this.stopping || entry.scopeLost) return;
      }
    }
    const candidate = await this.inspect(siteId, cameraId);
    entry.lastOrigin = candidate?.origin;
    if (this.stopping || entry.scopeLost || !ready(candidate, siteId, cameraId)) {
      entry.observed = undefined;
      entry.exhaustedReported = false;
      return;
    }
    // Keep a detached snapshot across asynchronous probes. JSON member
    // order may change at a proxy even when every field is identical.
    const pin = structuredClone(candidate);
    const generation = candidate.status.generationBinding.workerGenerationId;
    if (!isDeepStrictEqual(entry.observed, pin)) {
      entry.observed = pin;
      entry.since = this.now();
      entry.exhaustedReported = false;
      return;
    }
    const attempted = this.attempts.get(key);
    if (this.now() - entry.since < this.cooldownMs || attempted?.has(generation)) return;
    if (attempted && attempted.size >= this.maxStarts) {
      if (!entry.exhaustedReported) {
        entry.exhaustedReported = true;
        this.onBudgetExhausted(cameraId, PHYSICAL_RECOVERY_BUDGET_EXHAUSTED_REASON);
      }
      return;
    }
    // Queue background attempts per origin, even when faster probes always
    // finish first. Interactive reads never queue behind another camera.
    const previous = this.hostTails.get(candidate.origin);
    if (previous && mode === 'interactive') return;
    let release!: () => void;
    const turn = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.hostTails.set(candidate.origin, turn);
    try {
      if (previous) await previous;
      const recheck = async () => {
        if (this.stopping || entry.scopeLost) return false;
        const current = await this.inspect(siteId, cameraId);
        const valid =
          !this.stopping &&
          !entry.scopeLost &&
          ready(current, siteId, cameraId) &&
          isDeepStrictEqual(current, pin);
        if (!valid) entry.observed = undefined;
        return valid;
      };
      if (!(await recheck())) return;
      // Reserve synchronously after waiting for the host. Other hosts can
      // enter this section concurrently. Two full cohorts bound memory.
      if (!attempted && this.attempts.size >= 256) {
        if (!entry.exhaustedReported) {
          entry.exhaustedReported = true;
          this.onBudgetExhausted(cameraId, 'PHYSICAL_RECOVERY_HISTORY_FULL');
        }
        return;
      }
      const budget = attempted ?? new Set<string>();
      this.attempts.set(key, budget);
      // CameraSourceService invokes this gate before sending prepare-resume.
      // A rejected probe also prevents prepare. A later command timeout is ambiguous.
      let refusedBeforePrepare = false;
      let checked = false;
      try {
        const result = await this.resume(candidate, async () => {
          if (checked) return false;
          checked = true;
          refusedBeforePrepare = true;
          if (!(await recheck())) return false;
          refusedBeforePrepare = false;
          return true;
        });
        if (!checked && result === 'PREFLIGHT_FAILED') {
          refusedBeforePrepare = true;
          entry.observed = undefined;
          this.onUnavailable(cameraId);
        }
      } finally {
        if (!refusedBeforePrepare) budget.add(generation);
        else if (!budget.size) this.attempts.delete(key);
      }
    } finally {
      if (this.hostTails.get(candidate.origin) === turn) this.hostTails.delete(candidate.origin);
      release();
    }
  }

  async onModuleDestroy(): Promise<void> {
    this.stopping = true;
    await Promise.allSettled(this.active.values());
  }
}
