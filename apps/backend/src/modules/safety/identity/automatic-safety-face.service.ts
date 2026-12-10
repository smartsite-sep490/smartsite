import type { DataSource, EntityManager } from 'typeorm';
import { Logger } from '@nestjs/common';
import type { SafetyFaceDrainRequest, SafetyFaceDrainResponse } from '@smartsite/contracts';
import { computeCanonicalPayloadHash, parseSafetyFaceDrainRequest } from '@smartsite/contracts';
import { invalid } from '../../../common/configuration/commands.js';
import { requireAssignedConfigurationAuthority } from '../../cameras/camera-assigned-configuration-authority.js';
import type { TrackedEpisodeFrameQuery } from '../alerts/tracked-episode-frame-query.js';
import type { SafetyFaceMatcher } from '../../workforce/identity/safety-face-matcher.js';
import { SafetyFaceProfileMetadataReader } from '../../workforce/safety-face-profile.reader.js';
import {
  claimSafetyFaceJob,
  finishSafetyFaceJob,
  ownsSafetyFaceJob,
} from './safety-face-job-store.js';

/** A worker-owned HTTP request supplies CPU; no background loop or inference on ingestion. */
export class AutomaticSafetyFaceService {
  private readonly logger = new Logger(AutomaticSafetyFaceService.name);
  private busy = false;
  constructor(
    private readonly db: DataSource,
    private readonly frames: TrackedEpisodeFrameQuery,
    private readonly hosts: () => readonly { id: string; siteIds: readonly string[] }[],
    private readonly face?: { matcher: Pick<SafetyFaceMatcher, 'match'>; modelVersion: string },
  ) {}

  private authorize(manager: EntityManager, request: SafetyFaceDrainRequest, secret: string) {
    return requireAssignedConfigurationAuthority(
      manager,
      {
        siteId: request.siteId,
        cameraId: request.context.cameraId,
        generationId: request.context.workerGenerationId,
        streamSessionId: request.context.streamSessionId,
        secret,
      },
      this.hosts(),
    );
  }
  async drain(raw: unknown, secret: string): Promise<SafetyFaceDrainResponse> {
    const request = parseSafetyFaceDrainRequest(raw);
    if (!request) invalid('Invalid automatic Face worker request');
    await this.db.transaction((manager) => this.authorize(manager, request, secret));
    const response = (state: SafetyFaceDrainResponse['state']): SafetyFaceDrainResponse => ({
      schemaVersion: '1.0.0',
      state,
      processed: state === 'PROCESSED' ? 1 : 0,
    });
    if (!this.face) return response('DISABLED');
    if (this.busy) return response('BUSY');
    this.busy = true;
    try {
      const job = await this.db.transaction(async (manager) => {
        await this.authorize(manager, request, secret);
        return claimSafetyFaceJob(manager, request.siteId, request.context.cameraId);
      });
      if (!job) return response('IDLE');
      const signal = AbortSignal.timeout(4000);
      let prepared: Awaited<ReturnType<TrackedEpisodeFrameQuery['prepareAutomaticFace']>> = {
        state: 'UNAVAILABLE',
      };
      let match: Awaited<ReturnType<SafetyFaceMatcher['match']>> = { state: 'UNAVAILABLE' };
      try {
        prepared = await this.frames.prepareAutomaticFace(
          job.siteId,
          job.episodeId,
          job.purpose,
          signal,
        );
        if (prepared.state === 'READY')
          match = await this.face.matcher.match({
            siteId: job.siteId,
            purpose: job.purpose,
            modelVersion: this.face.modelVersion,
            jpeg: prepared.crop.bytes,
            signal,
          });
      } catch (error) {
        // No exception messages, evidence or credentials in logs.
        this.logger.warn({
          event: 'safety_face_attempt_unavailable',
          episodeId: job.episodeId,
          purpose: job.purpose,
          attempt: job.attempts,
          errorKind: error instanceof Error ? error.name : 'Unknown',
        });
      }
      const savedPrepared = prepared,
        savedMatch = match;
      const finalized = await this.db.transaction('SERIALIZABLE', async (manager) => {
        await this.authorize(manager, request, secret);
        if (!(await ownsSafetyFaceJob(manager, job))) return false;
        if (savedPrepared.state === 'HUMAN_REVIEWED') {
          return finishSafetyFaceJob(manager, job, 'HUMAN_REVIEWED');
        }
        if (
          signal.aborted ||
          savedPrepared.state !== 'READY' ||
          savedMatch.state !== 'CANDIDATE_REFERENCE'
        ) {
          return finishSafetyFaceJob(manager, job, null);
        }
        const current = await this.frames.automaticFaceSource(
          manager,
          job.siteId,
          job.episodeId,
          job.purpose,
          savedPrepared.source,
          { lockForFinalization: true },
        );
        if (current.state === 'HUMAN_REVIEWED') {
          return finishSafetyFaceJob(manager, job, 'HUMAN_REVIEWED');
        }
        if (
          current.state !== 'READY' ||
          current.reference.sha256 !== savedPrepared.reference.sha256 ||
          current.siblingContextDigest !== savedPrepared.siblingContextDigest ||
          computeCanonicalPayloadHash(current.subject) !==
            computeCanonicalPayloadHash(savedPrepared.subject)
        ) {
          return finishSafetyFaceJob(manager, job, null);
        }
        const profile = await new SafetyFaceProfileMetadataReader().findCurrentForSafety(
          manager,
          job.siteId,
          {
            profileReferenceHash: savedMatch.profileReferenceHash,
            profileRevision: savedMatch.profileRevision,
            modelVersion: savedMatch.modelVersion,
          },
          true,
          job.purpose,
        );
        if (profile.state !== 'ELIGIBLE_METADATA') {
          return finishSafetyFaceJob(manager, job, null);
        }
        return finishSafetyFaceJob(manager, job, {
          workerId: profile.workerId,
          profileId: profile.profileId,
          profileRevision: profile.profileRevision,
          consentId: profile.consentId,
          modelVersion: savedMatch.modelVersion,
          scoreBand: savedMatch.scoreBand,
          eventId: current.source.eventId,
          personObservationIndex: current.source.personObservationIndex,
          frameSha256: savedPrepared.crop.frameSha256,
          cropSha256: savedPrepared.crop.cropSha256,
        });
      });
      return response(finalized ? 'PROCESSED' : 'IDLE');
    } finally {
      this.busy = false;
    }
  }
}
