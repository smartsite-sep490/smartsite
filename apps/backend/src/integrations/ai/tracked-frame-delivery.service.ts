import { Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import {
  parseTrackedPartDeliveryResponse,
  type TrackedPartDeliveryResponse,
} from '@smartsite/contracts';
import { databaseErrorCode, isTransientDatabaseFailure } from '../../common/database-errors.js';
import { missing } from '../../common/configuration/commands.js';
import { PublicHttpException } from '../../common/http/public-http-exception.js';
import { TrackedFrameAdmission } from './tracked-frame-admission.js';
import { TrackedFrameRecovery } from './tracked-frame-recovery.js';
import { TrackedFramePrototypeStore } from './tracked-frame-storage.js';

type AdmissionOutcome = Awaited<ReturnType<TrackedFrameAdmission['processRequest']>>;

function unavailable(): never {
  throw new PublicHttpException(503, {
    code: 'AI_INGESTION_UNAVAILABLE',
    message: 'Tracked part delivery is temporarily unavailable',
  });
}

function mapFrameOutcome(outcome: AdmissionOutcome): unknown {
  switch (outcome.kind) {
    case 'SEALED':
      return { status: 'SEALED', result: outcome.result };
    case 'PENDING_PARTS':
      return { status: 'PENDING', reason: 'PENDING_PARTS' };
    case 'PENDING_PREDECESSOR':
      return { status: 'PENDING', reason: outcome.reason };
    case 'REVIEW_ONLY':
      return { status: 'REVIEW_ONLY', reason: outcome.reason };
    case 'NOT_FOUND':
      return unavailable();
  }
}

/**
 * Application orchestration for explicit single-roundtrip tracked-part delivery in REQUEST_DRIVEN mode.
 * Preserves full repeated authentication (Step 1 raw store + Step 2 receipt-bound admission) and
 * never derives admission keys from untrusted raw request parameters.
 */
@Injectable()
export class TrackedFrameDeliveryService {
  private readonly logger = new Logger(TrackedFrameDeliveryService.name);

  constructor(
    private readonly source: DataSource,
    private readonly store: TrackedFramePrototypeStore,
    private readonly admission: TrackedFrameAdmission,
    private readonly recovery: TrackedFrameRecovery,
  ) {}

  async deliver(
    event: unknown,
    context: unknown,
    secret: string,
  ): Promise<TrackedPartDeliveryResponse> {
    if (!this.recovery.isRequestDriven) missing();
    const started = performance.now();
    let retried = false;
    let phase = 'store';
    // Retry only a rolled-back transaction. Never repeat a completed stage,
    // a cancelled query, recovery side effects or an ambiguous connection loss.
    const transaction = async <T>(run: () => Promise<T>): Promise<T> => {
      try {
        return await run();
      } catch (error) {
        const code = databaseErrorCode(error);
        if (
          error instanceof PublicHttpException ||
          retried ||
          performance.now() - started >= 500 ||
          !(code === '40001' || code === '40P01' || code === '55P03')
        ) throw error;
        retried = true;
        return run();
      }
    };
    try {
      const { receipt } = await transaction(() =>
        this.store.store(this.source, event, context, secret),
      );
      phase = 'admission';
      const { key, outcome } = await transaction(() =>
        this.admission.processStoredReceipt(this.source, receipt, secret),
      );
      phase = 'recovery';

      let finalOutcome: AdmissionOutcome = outcome;
      if (outcome.kind === 'PENDING_PARTS') {
        await this.recovery.progressCamera(key);
      } else if (outcome.kind === 'PENDING_PREDECESSOR') {
        await this.recovery.progressCamera(key);
        finalOutcome = await this.admission.processRequest(this.source, key, secret);
      }

      const validated = parseTrackedPartDeliveryResponse({
        schemaVersion: '1.0.0',
        kind: 'TRACKED_PART_DELIVERED',
        receipt,
        frame: mapFrameOutcome(finalOutcome),
      });
      if (!validated) unavailable();
      return validated;
    } catch (error) {
      if (error instanceof PublicHttpException) throw error;
      if (!isTransientDatabaseFailure(error)) throw error;
      const code = databaseErrorCode(error);
      this.logger.warn({
        event: 'tracked_delivery_database_unavailable',
        phase,
        retried,
        elapsedMs: Math.round(performance.now() - started),
        reason: code && ['57014', '40001', '40P01', '55P03', '55000'].includes(code)
          ? code
          : 'connection',
      });
      unavailable();
    }
  }
}
