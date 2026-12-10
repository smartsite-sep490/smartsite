import type { SourceRuntimeStatus } from '@smartsite/contracts';

export interface PhysicalRecoveryCandidate {
  siteId: string;
  cameraId: string;
  hostId: string;
  origin: string;
  configurationVersion: number;
  viewRevision: number;
  bundleSha256: string;
  status: SourceRuntimeStatus;
}

const identity = (value: PhysicalRecoveryCandidate) => JSON.stringify(value);
const ready = (value: PhysicalRecoveryCandidate | null): value is PhysicalRecoveryCandidate =>
  value?.status.state === 'EXITED' &&
  value.status.admissionConfigured &&
  value.status.resourcesReady &&
  value.status.resourceReason === 'READY';

/** Request-driven only: no idle timers, blind 503 retries or generation reuse. */
export class PhysicalRuntimeRecovery {
  private readonly entries = new Map<
    string,
    {
      observed?: string;
      since: number;
      starts: number;
      attempted: Set<string>;
      lastChecked?: number;
      eligible: boolean;
    }
  >();
  private readonly active = new Map<string, Promise<void>>();
  private readonly hosts = new Set<string>();
  private stopping = false;

  constructor(
    private readonly inspect: (
      siteId: string,
      cameraId: string,
    ) => Promise<PhysicalRecoveryCandidate | null>,
    private readonly resume: (
      candidate: PhysicalRecoveryCandidate,
      recheck: () => Promise<boolean>,
    ) => Promise<void>,
    private readonly now: () => number = () => performance.now(),
    private readonly cooldownMs = 30_000,
    private readonly maxStarts = 3,
    private readonly onUnavailable: (cameraId: string) => void = () => {},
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

  progress(siteId: string, cameraId: string): Promise<void> {
    const key = `${siteId}/${cameraId}`;
    if (this.stopping) return Promise.resolve();
    const active = this.active.get(key);
    if (active) return active;
    if (!this.entries.has(key)) {
      if (this.entries.size >= 128) {
        const stale = [...this.entries].find(
          ([id, entry]) => !entry.eligible && entry.starts === 0 && !this.active.has(id),
        );
        if (!stale) return Promise.resolve();
        this.entries.delete(stale[0]);
      }
      this.entries.set(key, { since: 0, starts: 0, attempted: new Set(), eligible: false });
    }
    const entry = this.entries.get(key)!;
    if (
      entry.lastChecked !== undefined &&
      this.now() - entry.lastChecked < Math.min(5000, this.cooldownMs)
    )
      return Promise.resolve();
    entry.lastChecked = this.now();
    const operation = this.run(siteId, cameraId, key)
      .catch(() => {
        // An unavailable/uncertain host is never a restart signal.
        this.entries.get(key)!.observed = undefined;
        this.onUnavailable(cameraId);
      })
      .finally(() => {
        this.active.delete(key);
      });
    this.active.set(key, operation);
    return operation;
  }

  private async run(siteId: string, cameraId: string, key: string): Promise<void> {
    const entry = this.entries.get(key)!;
    const candidate = await this.inspect(siteId, cameraId);
    entry.eligible = candidate !== null;
    if (this.stopping || !ready(candidate)) {
      entry.observed = undefined;
      return;
    }
    const pin = identity(candidate);
    if (entry.observed !== pin) {
      entry.observed = pin;
      entry.since = this.now();
      return;
    }
    if (
      this.now() - entry.since < this.cooldownMs ||
      entry.starts >= this.maxStarts ||
      entry.attempted.has(pin) ||
      this.hosts.has(candidate.origin)
    )
      return;
    this.hosts.add(candidate.origin);
    try {
      const recheck = async () => {
        if (this.stopping) return false;
        const current = await this.inspect(siteId, cameraId);
        return !this.stopping && ready(current) && identity(current) === pin;
      };
      if (!(await recheck())) return;
      entry.starts++;
      entry.attempted.add(pin);
      await this.resume(candidate, recheck);
    } finally {
      this.hosts.delete(candidate.origin);
    }
  }

  async onModuleDestroy(): Promise<void> {
    this.stopping = true;
    await Promise.allSettled(this.active.values());
  }
}
