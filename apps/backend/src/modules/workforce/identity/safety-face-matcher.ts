import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { SafetyFaceCandidateReader } from '../safety-face-candidate.reader.js';
import { isSafetyFacePurpose, type SafetyFacePurpose } from '../safety-face-query-scope.js';
import type { FaceVerificationAdapter } from './face-enrollment.adapter.js';

export interface SafetyFaceMatchInput {
  siteId: string;
  purpose: SafetyFacePurpose;
  modelVersion: string;
  /** Only the server-verified original PERSON crop; never a client-supplied Worker ID. */
  jpeg: Buffer;
  signal: AbortSignal;
}
export type SafetyFaceMatch =
  | { state: 'UNAVAILABLE' }
  | {
      state: 'CANDIDATE_REFERENCE';
      profileReferenceHash: string;
      profileRevision: string;
      modelVersion: string;
      scoreBand: 'LOW' | 'MEDIUM' | 'HIGH';
    };

/** Outside database locks. Caller must recheck consent/revision before exposing a Worker. */
export class SafetyFaceMatcher {
  constructor(
    private readonly candidates: Pick<SafetyFaceCandidateReader, 'readForSafety'>,
    private readonly verifier: FaceVerificationAdapter,
  ) {}

  async match(input: SafetyFaceMatchInput): Promise<SafetyFaceMatch> {
    const unavailable = { state: 'UNAVAILABLE' } as const;
    if (
      input.signal.aborted ||
      !z.uuid().safeParse(input.siteId).success ||
      !isSafetyFacePurpose(input.purpose) ||
      !input.modelVersion ||
      input.modelVersion.length > 128 ||
      input.modelVersion.trim() !== input.modelVersion ||
      !Buffer.isBuffer(input.jpeg) ||
      input.jpeg.length < 3 ||
      input.jpeg.length > 1_048_576 ||
      input.jpeg[0] !== 0xff ||
      input.jpeg[1] !== 0xd8 ||
      input.jpeg[2] !== 0xff
    )
      return unavailable;
    const { siteId, purpose, modelVersion, signal } = input;
    const jpeg = Buffer.from(input.jpeg);
    try {
      const lookup = await this.candidates.readForSafety(siteId, modelVersion, signal, purpose);
      if (signal.aborted || lookup.status !== 'AVAILABLE' || !lookup.candidates.length)
        return unavailable;
      const candidates = lookup.candidates.map((candidate) => ({ ...candidate }));
      const result = await this.verifier.verify({
        verificationId: randomUUID(),
        jpeg,
        signal: signal,
        templates: candidates.map(({ profileReferenceHash, encryptedTemplate }) => ({
          profileReferenceHash,
          encryptedTemplate,
        })),
      });
      if (
        signal.aborted ||
        result.status !== 'MATCHED' ||
        result.modelVersion !== modelVersion ||
        typeof result.candidateProfileReference !== 'string' ||
        result.candidateProfileReference.length > 128 ||
        !['LOW', 'MEDIUM', 'HIGH'].includes(result.scoreBand ?? '')
      )
        return unavailable;
      const hash = createHash('sha256').update(result.candidateProfileReference).digest('hex');
      const matches = candidates.filter((candidate) => candidate.profileReferenceHash === hash);
      if (matches.length !== 1) return unavailable;
      return {
        state: 'CANDIDATE_REFERENCE',
        profileReferenceHash: hash,
        profileRevision: matches[0]!.profileRevision,
        modelVersion: modelVersion,
        scoreBand: result.scoreBand!,
      };
    } catch {
      return unavailable;
    }
  }
}
