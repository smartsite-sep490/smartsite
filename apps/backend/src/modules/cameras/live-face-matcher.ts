import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DataSource } from 'typeorm';
import type { BackendEnvironment } from '../../config/environment.js';
import { WorkforceConfigurationService } from '../workforce/directory/workforce-configuration.service.js';
import { HttpFaceEnrollmentAdapter } from '../workforce/identity/face-enrollment.adapter.js';
import { SafetyFaceMatcher } from '../workforce/identity/safety-face-matcher.js';
import { SafetyFaceCandidateReader } from '../workforce/safety-face-candidate.reader.js';
import {
  SafetyFaceProfileMetadataReader,
  type SafetyFaceProfileReference,
} from '../workforce/safety-face-profile.reader.js';
import { SAFETY_FACE_LIVE_CONSENT_VERSION } from '../workforce/safety-face-query-scope.js';

export interface LiveFaceMatch {
  readonly workerId: string;
  readonly displayName: string;
  readonly profileId: string;
  readonly revision: string;
}

const purpose = 'SAFETY_MF05';

/** Short-lived display suggestion only. Never resolves an incident or authorizes entry. */
@Injectable()
export class LiveFaceMatcher {
  private readonly profiles = new SafetyFaceProfileMetadataReader();
  private readonly face?: { matcher: SafetyFaceMatcher; modelVersion: string };
  // Keep the proof server-side for the lifetime of this exact, immutable suggestion.
  private readonly samples = new WeakMap<LiveFaceMatch, AbortSignal>();
  private readonly proofs = new WeakMap<
    LiveFaceMatch,
    { siteId: string; reference: SafetyFaceProfileReference; consentId: string }
  >();

  constructor(
    private readonly db: DataSource,
    config: ConfigService<BackendEnvironment, true>,
    private readonly workers: WorkforceConfigurationService,
  ) {
    const url = config.get('SMARTSITE_AI_IDENTITY_URL', { infer: true });
    const token = config.get('SMARTSITE_AI_SERVICE_TOKEN', { infer: true });
    const modelVersion = config.get('SMARTSITE_AI_IDENTITY_MODEL_VERSION', { infer: true });
    if (!url || !token || !modelVersion) return;
    const candidates = new SafetyFaceCandidateReader(db);
    this.face = {
      modelVersion,
      matcher: new SafetyFaceMatcher(
        {
          readForSafety: (siteId, version, signal) =>
            candidates.readForSafety(
              siteId,
              version,
              signal,
              purpose,
              SAFETY_FACE_LIVE_CONSENT_VERSION,
            ),
        },
        new HttpFaceEnrollmentAdapter(url, token, 2700),
      ),
    };
  }

  /** Only accept an isolated PERSON crop from the trusted live frame. */
  async match({
    siteId,
    jpeg,
    signal,
    onMiss,
  }: {
    siteId: string;
    jpeg: Uint8Array;
    signal: AbortSignal;
    onMiss?: (reason: 'noReference' | 'belowLiveBand' | 'scopeUnavailable' | 'deadline') => void;
  }): Promise<LiveFaceMatch | null> {
    if (!this.face || signal.aborted || jpeg.length > 1_048_576) return null;
    const { matcher, modelVersion } = this.face;
    const result = await matcher.match({
      siteId,
      purpose,
      modelVersion,
      jpeg: Buffer.from(jpeg),
      signal,
    });
    if (signal.aborted || result.state !== 'CANDIDATE_REFERENCE' || result.scoreBand !== 'HIGH') {
      onMiss?.(signal.aborted ? 'deadline' : result.state === 'CANDIDATE_REFERENCE' ? 'belowLiveBand' : 'noReference');
      return null;
    }
    const reference = {
      profileReferenceHash: result.profileReferenceHash,
      profileRevision: result.profileRevision,
      modelVersion,
    };
    const current = await this.current(siteId, reference, signal);
    if (signal.aborted || !current) {
      onMiss?.(signal.aborted ? 'deadline' : 'scopeUnavailable');
      return null;
    }
    this.proofs.set(current.match, { siteId, reference, consentId: current.consentId });
    this.samples.set(current.match, signal);
    return current.match;
  }

  async recheck(
    siteId: string,
    match: LiveFaceMatch,
    signal: AbortSignal = AbortSignal.timeout(1500),
    fresh?: LiveFaceMatch,
  ): Promise<boolean> {
    const proof = this.proofs.get(match);
    if (!proof || proof.siteId !== siteId || signal.aborted) return false;
    if (fresh) {
      // match() just read the live consent and active worker after Face returned.
      // Consume that exact sample once instead of opening a second transaction.
      const next = this.proofs.get(fresh);
      if (fresh === match || this.samples.get(fresh) !== signal || !next) return false;
      this.samples.delete(fresh);
      return (
        next.siteId === siteId &&
        next.consentId === proof.consentId &&
        next.reference.profileReferenceHash === proof.reference.profileReferenceHash &&
        next.reference.modelVersion === proof.reference.modelVersion &&
        next.reference.profileRevision === proof.reference.profileRevision &&
        fresh.workerId === match.workerId &&
        fresh.profileId === match.profileId &&
        fresh.displayName === match.displayName &&
        fresh.revision === match.revision
      );
    }
    const current = await this.current(siteId, proof.reference, signal);
    return (
      !!current &&
      current.consentId === proof.consentId &&
      current.match.profileId === match.profileId &&
      current.match.workerId === match.workerId &&
      current.match.displayName === match.displayName
    );
  }

  private async current(
    siteId: string,
    reference: SafetyFaceProfileReference,
    signal: AbortSignal,
  ) {
    if (signal.aborted) return null;
    try {
      return await this.db.transaction('REPEATABLE READ', async (manager) => {
        if (signal.aborted) return null;
        await manager.query('SET TRANSACTION READ ONLY');
        await manager.query("SET LOCAL statement_timeout = '650ms'");
        if (signal.aborted) return null;
        const profile = await this.profiles.findCurrentForSafety(
          manager,
          siteId,
          reference,
          false,
          purpose,
          SAFETY_FACE_LIVE_CONSENT_VERSION,
        );
        if (
          signal.aborted ||
          profile.state !== 'ELIGIBLE_METADATA' ||
          profile.siteId !== siteId ||
          profile.profileRevision !== reference.profileRevision
        )
          return null;
        const worker = await this.workers.findForReview(manager, siteId, profile.workerId, false);
        if (
          signal.aborted ||
          !worker?.isActive ||
          worker.siteId !== siteId ||
          worker.id !== profile.workerId ||
          !worker.displayName.trim()
        )
          return null;
        return {
          consentId: profile.consentId,
          match: Object.freeze({
            workerId: worker.id,
            displayName: worker.displayName.trim(),
            profileId: profile.profileId,
            revision: profile.profileRevision,
          }),
        };
      });
    } catch {
      // A failed metadata read must remove the name, without interrupting camera playback.
      return null;
    }
  }
}
