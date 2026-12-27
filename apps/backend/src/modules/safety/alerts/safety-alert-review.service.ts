import { randomUUID } from 'node:crypto';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsIn,
  IsInt,
  IsObject,
  IsString,
  IsUUID,
  Length,
  Min,
  ValidateNested,
} from 'class-validator';
import { HttpStatus, Injectable } from '@nestjs/common';
import {
  MAX_SAFETY_EPISODE_REVIEW_DECISIONS,
  type SafetyEpisodeReviewResponse,
} from '@smartsite/contracts/safety-episodes';
import { DataSource, type EntityManager } from 'typeorm';
import {
  command,
  conflict,
  invalid,
  missing,
  uuid,
} from '../../../common/configuration/commands.js';
import { PublicHttpException } from '../../../common/http/public-http-exception.js';
import { AlertStatus } from '../../../database/entities/enums.js';
import { SafetyAlertReviewEntity } from '../../../database/entities/safety-alert-review.entity.js';
import { SafetyAlertEntity } from '../../../database/entities/safety-alert.entity.js';

export const REVIEW_TARGET_STATUSES = [AlertStatus.CONFIRMED, AlertStatus.DISMISSED] as const;

export type ReviewTargetStatus = (typeof REVIEW_TARGET_STATUSES)[number];

const ALLOWED_TRANSITIONS: ReadonlyMap<AlertStatus, ReadonlySet<ReviewTargetStatus>> = new Map([
  [AlertStatus.PENDING_REVIEW, new Set([AlertStatus.CONFIRMED, AlertStatus.DISMISSED])],
]);

class ReviewVersion {
  @IsUUID()
  commandId!: string;

  @IsInt()
  @Min(0)
  expectedRevision!: number;
}
class SafetyReviewDecision extends ReviewVersion {
  @IsIn(REVIEW_TARGET_STATUSES)
  targetStatus!: ReviewTargetStatus;
}

export class ReviewSafetyAlertCommand extends SafetyReviewDecision {
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @Length(5, 1000)
  reason!: string;
}

class SafetyEpisodeReviewDecision extends ReviewVersion {
  @IsIn([...REVIEW_TARGET_STATUSES, AlertStatus.CLOSED])
  targetStatus!: ReviewTargetStatus | AlertStatus.CLOSED;

  @IsUUID()
  alertId!: string;
}

export class ReviewSafetyEpisodeCommand {
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @Length(5, 1000)
  reason!: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(MAX_SAFETY_EPISODE_REVIEW_DECISIONS)
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => SafetyEpisodeReviewDecision)
  decisions!: SafetyEpisodeReviewDecision[];
}

export interface SafetyAlertReviewResult {
  alert: SafetyAlertEntity;
  review: SafetyAlertReviewEntity;
  replayed: boolean;
}

export function canReviewTransition(
  fromStatus: AlertStatus,
  toStatus: AlertStatus,
): toStatus is ReviewTargetStatus {
  return ALLOWED_TRANSITIONS.get(fromStatus)?.has(toStatus as ReviewTargetStatus) ?? false;
}

function invalidTransition(fromStatus: AlertStatus, toStatus: AlertStatus): never {
  throw new PublicHttpException(HttpStatus.CONFLICT, {
    code: 'CONFLICT',
    message: `Safety alert cannot transition from ${fromStatus} to ${toStatus}`,
  });
}

@Injectable()
export class SafetyAlertReviewService {
  constructor(private readonly dataSource: DataSource) {}

  async review(
    siteId: string,
    alertId: string,
    actorUserId: string,
    input: ReviewSafetyAlertCommand,
  ): Promise<SafetyAlertReviewResult> {
    const scopedSiteId = uuid(siteId).toLowerCase();
    const scopedAlertId = uuid(alertId).toLowerCase();
    const scopedActorId = uuid(actorUserId).toLowerCase();
    const value = command(ReviewSafetyAlertCommand, input);

    return this.dataSource.transaction(async (manager) => {
      await manager.query('SELECT pg_advisory_xact_lock(hashtext($1))', [
        `safety-alert-review:${value.commandId.toLowerCase()}`,
      ]);
      return this.applyReview(manager, scopedSiteId, scopedAlertId, scopedActorId, value);
    });
  }

  async reviewEpisode(
    siteId: string,
    episodeId: string,
    actorUserId: string,
    input: ReviewSafetyEpisodeCommand,
  ): Promise<SafetyEpisodeReviewResponse> {
    const scopedSiteId = uuid(siteId).toLowerCase();
    const scopedEpisodeId = uuid(episodeId).toLowerCase();
    const scopedActorId = uuid(actorUserId).toLowerCase();
    const { decisions, reason } = command(ReviewSafetyEpisodeCommand, input);
    const normalizedDecisions = decisions.map(({ alertId, commandId, ...decision }) => ({
      ...decision,
      alertId: alertId.toLowerCase(),
      commandId: commandId.toLowerCase(),
    }));
    const alertIds = normalizedDecisions.map(({ alertId }) => alertId);
    const commandIds = normalizedDecisions.map(({ commandId }) => commandId);
    if (
      new Set(alertIds).size !== decisions.length ||
      new Set(commandIds).size !== decisions.length
    ) {
      invalid('Review decisions must refer to distinct alerts and command IDs');
    }

    return this.dataSource.transaction(async (manager) => {
      // Share the single-review command lock and order actual keys consistently across batches.
      await manager.query(
        `SELECT pg_advisory_xact_lock(lock_key)
         FROM (
           SELECT DISTINCT hashtext(command_key) AS lock_key
           FROM unnest($1::text[]) AS keys(command_key)
           ORDER BY lock_key
         ) ordered`,
        [commandIds.map((id) => `safety-alert-review:${id}`)],
      );
      const [episode] = await manager.query(
        'SELECT id FROM safety_episode WHERE id=$1 AND site_id=$2 FOR UPDATE',
        [scopedEpisodeId, scopedSiteId],
      );
      if (!episode) missing();
      const members: { id: string }[] = await manager.query(
        'SELECT id FROM safety_alert WHERE episode_id=$1 AND site_id=$2 AND id=ANY($3::uuid[])',
        [scopedEpisodeId, scopedSiteId, alertIds],
      );
      if (members.length !== decisions.length) missing();

      const findings = new Map<string, SafetyEpisodeReviewResponse['findings'][number]>();
      // Incident creation acquires the same alert locks in ascending UUID order.
      normalizedDecisions.sort((left, right) => left.alertId.localeCompare(right.alertId));
      for (const { alertId, ...decision } of normalizedDecisions) {
        const { alert } = await this.applyReview(
          manager,
          scopedSiteId,
          alertId,
          scopedActorId,
          { ...decision, reason },
          scopedEpisodeId,
        );
        findings.set(alert.id, {
          alertId: alert.id,
          status: alert.status,
          alertRevision: alert.revision,
          incidentId: alert.incidentId ?? null,
        });
      }
      return { findings: alertIds.map((id) => findings.get(id)!) };
    });
  }

  async confirmForHandover(
    manager: EntityManager,
    siteId: string,
    actorId: string,
    pending: { alertId: string; expectedRevision: number }[],
    reason: string,
  ) {
    // Lock episodes before findings, in a consistent order with episode reviews.
    const bindings: { episode_id: string | null }[] = await manager.query(
      "SELECT DISTINCT to_jsonb(a)->>'episode_id' AS episode_id FROM safety_alert a WHERE a.site_id=$1 AND a.id=ANY($2::uuid[])",
      [siteId, pending.map((p) => p.alertId)],
    );
    const episodes = bindings.flatMap((b) => (b.episode_id ? [b.episode_id] : []));
    if (episodes.length)
      await manager.query(
        'SELECT id FROM safety_episode WHERE site_id=$1 AND id=ANY($2::uuid[]) ORDER BY id FOR UPDATE',
        [siteId, episodes],
      );
    for (const { alertId, expectedRevision } of [...pending].sort((a, b) =>
      a.alertId.localeCompare(b.alertId),
    )) {
      await this.applyReview(manager, siteId, alertId, actorId, {
        commandId: randomUUID(),
        expectedRevision,
        targetStatus: AlertStatus.CONFIRMED,
        reason,
      });
    }
  }

  private async applyReview(
    manager: EntityManager,
    scopedSiteId: string,
    scopedAlertId: string,
    scopedActorId: string,
    value: ReviewVersion & {
      reason: string;
      targetStatus: ReviewTargetStatus | AlertStatus.CLOSED;
    },
    expectedEpisodeId?: string,
  ): Promise<SafetyAlertReviewResult> {
    const reviewRepository = manager.getRepository(SafetyAlertReviewEntity);
    const existing = await reviewRepository.findOneBy({ id: value.commandId });
    if (existing) {
      if (
        existing.siteId !== scopedSiteId ||
        existing.alertId !== scopedAlertId ||
        existing.actorUserId !== scopedActorId ||
        existing.toStatus !== value.targetStatus ||
        existing.reason !== value.reason ||
        existing.alertRevision !== value.expectedRevision + 1
      ) {
        conflict('Review command ID is already used with different input');
      }
      const replayAlert = await manager
        .getRepository(SafetyAlertEntity)
        .findOneBy({ id: scopedAlertId, siteId: scopedSiteId });
      if (!replayAlert) missing();
      return { alert: replayAlert, review: existing, replayed: true };
    }

    // Episode before finding: shares the acknowledgement/projection lock order.
    // JSON projection also supports historical schemas without episode_id.
    const [binding]: { episode_id: string | null }[] = await manager.query(
      `SELECT to_jsonb(a)->>'episode_id' AS episode_id FROM safety_alert a WHERE a.id=$1 AND a.site_id=$2`,
      [scopedAlertId, scopedSiteId],
    );
    if (!binding) missing();
    if (expectedEpisodeId && binding.episode_id !== expectedEpisodeId) {
      conflict('Safety episode binding changed; retry the review');
    }
    let episode: { id: string; content_revision: number } | undefined;
    if (binding.episode_id) {
      [episode] = await manager.query(
        'SELECT id,content_revision FROM safety_episode WHERE id=$1 AND site_id=$2 FOR UPDATE',
        [binding.episode_id, scopedSiteId],
      );
      if (!episode) conflict('Safety episode scope is inconsistent');
      if (episode.content_revision === 2147483647) conflict('Safety episode revision exhausted');
    }
    const alertRepository = manager.getRepository(SafetyAlertEntity);
    const alert = await alertRepository
      .createQueryBuilder('alert')
      .setLock('pessimistic_write')
      .where('alert.id = :alertId', { alertId: scopedAlertId })
      .andWhere('alert.siteId = :siteId', { siteId: scopedSiteId })
      .getOne();
    if (!alert) missing();
    const [currentBinding]: { episode_id: string | null }[] = await manager.query(
      `SELECT to_jsonb(a)->>'episode_id' AS episode_id FROM safety_alert a WHERE a.id=$1 AND a.site_id=$2`,
      [scopedAlertId, scopedSiteId],
    );
    // A concurrent projection may have attached a formerly legacy finding while we waited.
    if (!currentBinding || currentBinding.episode_id !== binding.episode_id)
      conflict('Safety episode binding changed; retry the review');
    if (alert.revision !== value.expectedRevision) {
      conflict('Safety alert revision is stale');
    }
    if (value.targetStatus === AlertStatus.CLOSED) {
      if (
        !expectedEpisodeId ||
        alert.incidentId ||
        (alert.status !== AlertStatus.PENDING_REVIEW && alert.status !== AlertStatus.CONFIRMED)
      )
        invalidTransition(alert.status, value.targetStatus);
    } else if (!canReviewTransition(alert.status, value.targetStatus)) {
      invalidTransition(alert.status, value.targetStatus);
    }

    const fromStatus = alert.status;
    alert.status = value.targetStatus;
    alert.revision += 1;
    const updatedAlert = await alertRepository.save(alert);
    const review = await reviewRepository.save({
      id: value.commandId,
      alertId: scopedAlertId,
      siteId: scopedSiteId,
      actorUserId: scopedActorId,
      fromStatus,
      toStatus: value.targetStatus,
      reason: value.reason,
      alertRevision: updatedAlert.revision,
    });
    if (episode) {
      const updated: { id: string }[] = await manager.query(
        `WITH changed AS (UPDATE safety_episode SET content_revision=content_revision+1
            WHERE id=$1 AND site_id=$2 AND content_revision=$3 RETURNING id) SELECT id FROM changed`,
        [episode.id, scopedSiteId, episode.content_revision],
      );
      if (updated.length !== 1) conflict('Safety episode revision changed');
    }
    return { alert: updatedAlert, review, replayed: false };
  }
}
