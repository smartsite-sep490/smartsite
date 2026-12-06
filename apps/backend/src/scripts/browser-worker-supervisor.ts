import { randomBytes } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import type { DataSource } from 'typeorm';
import type { CameraBrowserUplinkService } from '../modules/cameras/camera-browser-uplink.service.js';
import { BROWSER_READER_TTL_MS } from '../modules/cameras/camera-source-ownership.js';
import {
  bootstrapBrowserWorkerGeneration,
  revokeCameraWorkerGeneration,
} from '../modules/cameras/camera-worker-generations.js';
import type { OwnedWorker } from './camera-worker-supervisor.js';

type Generation = Awaited<ReturnType<typeof bootstrapBrowserWorkerGeneration>>;

interface BrowserReader {
  leaseId: string;
  readerSecret: string;
}

interface BrowserWorkerPorts {
  findLease(): Promise<string | null>;
  findRenewableLease?(leaseId: string, secret: string): Promise<string | null>;
  claimReader(leaseId: string, secret: string, skipCurrentFrame?: boolean): Promise<boolean>;
  issue(leaseId: string, secret: string, previousGenerationId?: string): Promise<Generation>;
  retire(generationId: string, reader: BrowserReader): Promise<void>;
  /** Resolve with the owned process once it starts. Rejection means no child started. */
  launch(reader: BrowserReader, generation: Generation): Promise<OwnedWorker>;
}

export type BrowserWorkerOwnershipPhase = 'BEFORE_ISSUE' | 'ACTIVE' | 'UNCERTAIN';

function isOwnershipUncertainError(error: unknown): boolean {
  return error instanceof Error && error.name === 'BrowserWorkerOwnershipUncertainError';
}

/** One trusted supervisor per configured camera, reconciling one capture lease at a time. */
export class BrowserWorkerSupervisor {
  private active?: {
    reader: BrowserReader;
    worker: OwnedWorker;
    grantDeadline: number;
    generationExpiresAt: number;
    generationId: string;
    exited: boolean;
  };
  private attemptedLease?: string;
  private stoppedOwner?: { leaseId: string; generationId: string };
  private initialRetiredGenerationId?: string;
  private ownershipUncertain = false;
  private starts = 0;

  constructor(
    private readonly ports: BrowserWorkerPorts,
    private readonly maximumStarts = Infinity,
    initialRetiredGenerationId?: string,
    private readonly monotonicNow: () => number = () => performance.now(),
  ) {
    this.initialRetiredGenerationId = initialRetiredGenerationId;
  }

  get ownershipPhase(): BrowserWorkerOwnershipPhase {
    if (this.ownershipUncertain) return 'UNCERTAIN';
    return this.active ? 'ACTIVE' : 'BEFORE_ISSUE';
  }

  async reconcile(): Promise<{ startError: unknown } | undefined> {
    if (this.ownershipUncertain) return;
    let lease: string | null;
    const active = this.active;
    if (active) {
      const generationCurrent = Date.now() < active.generationExpiresAt && !active.exited;
      if (this.ports.findRenewableLease) {
        if (generationCurrent) {
          let renewableLease: string | null;
          try {
            renewableLease = await this.ports.findRenewableLease(
              active.reader.leaseId,
              active.reader.readerSecret,
            );
          } catch {
            if (this.monotonicNow() < active.grantDeadline) {
              return;
            }
            await this.close();
            this.stoppedOwner = {
              leaseId: active.reader.leaseId,
              generationId: active.generationId,
            };
            return;
          }
          if (renewableLease === active.reader.leaseId) {
            const nextGrantDeadline = this.monotonicNow() + BROWSER_READER_TTL_MS;
            let renewed: boolean;
            try {
              renewed = await this.ports.claimReader(renewableLease, active.reader.readerSecret);
            } catch {
              if (this.monotonicNow() < active.grantDeadline) {
                return;
              }
              await this.close();
              this.stoppedOwner = {
                leaseId: active.reader.leaseId,
                generationId: active.generationId,
              };
              return;
            }
            if (renewed) {
              active.grantDeadline = nextGrantDeadline;
              return;
            }
          }
        }
        await this.close();
        this.stoppedOwner = { leaseId: active.reader.leaseId, generationId: active.generationId };
        lease = await this.ports.findLease();
      } else {
        try {
          lease = await this.ports.findLease();
        } catch {
          if (generationCurrent && this.monotonicNow() < active.grantDeadline) {
            return;
          }
          await this.close();
          this.stoppedOwner = { leaseId: active.reader.leaseId, generationId: active.generationId };
          return;
        }
        if (generationCurrent && lease === active.reader.leaseId) {
          const nextGrantDeadline = this.monotonicNow() + BROWSER_READER_TTL_MS;
          let renewed: boolean;
          try {
            renewed = await this.ports.claimReader(lease, active.reader.readerSecret);
          } catch {
            if (this.monotonicNow() < active.grantDeadline) {
              return;
            }
            await this.close();
            this.stoppedOwner = {
              leaseId: active.reader.leaseId,
              generationId: active.generationId,
            };
            return;
          }
          if (renewed) {
            active.grantDeadline = nextGrantDeadline;
            return;
          }
        } else if (
          generationCurrent &&
          lease === null &&
          this.monotonicNow() < active.grantDeadline
        ) {
          // The frame may simply be late. The original grant cannot live beyond its deadline.
          return;
        }
        await this.close();
        this.stoppedOwner = { leaseId: active.reader.leaseId, generationId: active.generationId };
      }
    } else {
      lease = await this.ports.findLease();
    }
    if (!lease || this.starts >= this.maximumStarts) return;
    const previousGenerationId =
      (this.stoppedOwner?.leaseId === lease ? this.stoppedOwner.generationId : undefined) ??
      this.initialRetiredGenerationId;
    if (lease === this.attemptedLease && previousGenerationId === undefined) return;
    const readerSecret = randomBytes(32).toString('base64url');
    const grantDeadline = this.monotonicNow() + BROWSER_READER_TTL_MS;
    if (!(await this.ports.claimReader(lease, readerSecret, previousGenerationId !== undefined)))
      return;
    // Consume the recovery permission before issuing. An ambiguous write is never retried.
    this.stoppedOwner = undefined;
    this.initialRetiredGenerationId = undefined;
    this.attemptedLease = lease;
    let generation: Generation;
    try {
      generation = await this.ports.issue(lease, readerSecret, previousGenerationId);
    } catch (issueError) {
      this.ownershipUncertain = true;
      throw issueError;
    }
    const generationExpiresAt = Date.parse(generation.expiresAt);
    if (generation.streamSessionId !== lease) {
      this.ownershipUncertain = true;
      throw new Error('Browser generation could not be started safely');
    }
    const reader = { leaseId: lease, readerSecret };
    this.starts++;
    let worker: OwnedWorker;
    try {
      if (!(generationExpiresAt > Date.now()) || this.monotonicNow() >= grantDeadline)
        throw new Error('Browser generation could not be started safely');
      worker = await this.ports.launch(reader, generation);
    } catch (startError) {
      if (isOwnershipUncertainError(startError)) {
        this.ownershipUncertain = true;
        throw startError;
      }
      try {
        await this.ports.retire(generation.workerGenerationId, reader);
      } catch (retirementError) {
        this.ownershipUncertain = true;
        throw new AggregateError(
          [startError, retirementError],
          'Browser worker start failed and authority could not be retired',
          { cause: retirementError },
        );
      }
      this.stoppedOwner = { leaseId: lease, generationId: generation.workerGenerationId };
      return { startError };
    }
    const started = {
      reader,
      worker,
      grantDeadline,
      generationExpiresAt,
      generationId: generation.workerGenerationId,
      exited: false,
    };
    this.active = started;
    const markExited = () => {
      started.exited = true;
    };
    void worker.exited.then(markExited, markExited);
  }

  async close(): Promise<void> {
    if (!this.active) return;
    try {
      await this.active.worker.stop();
    } catch (stopError) {
      if (isOwnershipUncertainError(stopError)) this.ownershipUncertain = true;
      throw stopError;
    }
    try {
      await this.ports.retire(this.active.generationId, this.active.reader);
    } catch (retireError) {
      this.ownershipUncertain = true;
      throw retireError;
    }
    this.active = undefined;
  }

  async run(signal: AbortSignal, onStartFailed?: () => void): Promise<'CANCELLED' | 'EXHAUSTED'> {
    try {
      while (!signal.aborted) {
        if (await this.reconcile()) onStartFailed?.();
        if (!this.active && this.starts >= this.maximumStarts) return 'EXHAUSTED';
        await delay(1000, undefined, { signal });
      }
    } catch (error) {
      if (!(signal.aborted && error instanceof Error && error.name === 'AbortError')) throw error;
    } finally {
      await this.close();
    }
    return 'CANCELLED';
  }
}

export function createBrowserWorkerSupervisor(
  camera: {
    siteId: string;
    cameraId: string;
    leaseMs: number;
    allowedCameraIds: readonly string[];
    maximumStarts?: number;
    initialRetiredGenerationId?: string;
    hostId?: string;
  },
  capture: Pick<
    CameraBrowserUplinkService,
    'findAssignableBrowserLease' | 'claimBrowserFrameReader' | 'releaseBrowserFrameReader'
  > &
    Partial<Pick<CameraBrowserUplinkService, 'findRenewableBrowserLease'>>,
  database: DataSource,
  launch: BrowserWorkerPorts['launch'],
): BrowserWorkerSupervisor {
  const { siteId, cameraId, leaseMs, allowedCameraIds, hostId } = camera;
  if (
    hostId !== undefined &&
    (typeof hostId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(hostId))
  )
    throw new Error('Invalid browser worker host binding');
  const allowed = [...allowedCameraIds];
  return new BrowserWorkerSupervisor(
    {
      findLease: async () =>
        (await capture.findAssignableBrowserLease(siteId, cameraId, hostId))?.leaseId ?? null,
      ...(capture.findRenewableBrowserLease
        ? {
            findRenewableLease: async (leaseId: string, secret: string) =>
              (await capture.findRenewableBrowserLease!(siteId, cameraId, leaseId, secret, hostId))
                ?.leaseId ?? null,
          }
        : {}),
      claimReader: (leaseId, secret, skipCurrentFrame) =>
        capture.claimBrowserFrameReader(
          siteId,
          cameraId,
          leaseId,
          secret,
          skipCurrentFrame,
          hostId,
        ),
      issue: (leaseId, readerSecret, previousGenerationId) =>
        bootstrapBrowserWorkerGeneration(database, cameraId, allowed, leaseMs, {
          siteId,
          leaseId,
          readerSecret,
          previousGenerationId,
          ...(hostId !== undefined ? { hostId } : {}),
        }),
      retire: async (generationId, reader) => {
        await revokeCameraWorkerGeneration(database, cameraId, allowed, generationId);
        await capture.releaseBrowserFrameReader(
          siteId,
          cameraId,
          reader.leaseId,
          reader.readerSecret,
        );
      },
      launch,
    },
    camera.maximumStarts,
    camera.initialRetiredGenerationId,
  );
}
