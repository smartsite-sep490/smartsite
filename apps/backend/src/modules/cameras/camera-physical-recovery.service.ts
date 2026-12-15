import { Injectable, Logger, type OnModuleDestroy } from '@nestjs/common';
import { CameraSourceService } from './camera-source.service.js';
import { PhysicalRuntimeRecovery } from './physical-runtime-recovery.js';

@Injectable()
export class CameraPhysicalRecoveryService implements OnModuleDestroy {
  private readonly recovery: PhysicalRuntimeRecovery;
  private readonly logger = new Logger(CameraPhysicalRecoveryService.name);
  constructor(sources: CameraSourceService) {
    this.recovery = new PhysicalRuntimeRecovery(
      (siteId, cameraId) => sources.physicalRuntimeCandidate(siteId, cameraId),
      async (candidate, recheck) => {
        await sources.resumeAfterRuntimeExit(
          {
            cameraId: candidate.cameraId,
            generationId: candidate.status.generationBinding.workerGenerationId,
            streamSessionId: candidate.status.generationBinding.streamSessionId,
          },
          recheck,
        );
      },
      () => performance.now(),
      30_000,
      3,
      (cameraId) => this.logger.warn({ event: 'PHYSICAL_RECOVERY_UNAVAILABLE', cameraId }),
    );
  }

  /** Caller must authorize the monitoring read first. Idle services do no work. */
  progress(siteId: string, cameraId: string): Promise<void> {
    return this.recovery.progress(siteId, cameraId);
  }

  onModuleDestroy(): Promise<void> {
    return this.recovery.onModuleDestroy();
  }
}
