import { Injectable } from '@nestjs/common';
import { validateTrackedMaskPpeEvent, type PpeItem } from '@smartsite/contracts';
import type {
  CameraPolicyConfigurationBundleV21,
  CameraPolicyPpeItemV21,
} from '@smartsite/contracts/camera-policy-configuration-bundle-v21';
import { resolveIssuedPpeLocation } from '../../cameras/camera-ppe-location.js';
import type { ResolvedObservationContext } from '../../zones/observation-context-resolver.service.js';
import { ZoneAuthorizationService } from '../../zones/zone-authorization.service.js';
import type { ZoneAuthorizationResult } from '../../zones/zone-authorization.interface.js';

export interface AlertCandidate {
  alertType: 'PPE_VIOLATION' | 'RESTRICTED_ZONE_INTRUSION';
  candidateSubtype:
    | 'PPE_HARD_HAT_MISSING'
    | 'PPE_SAFETY_VEST_MISSING'
    | 'PPE_GLOVES_MISSING'
    | 'PPE_BOOTS_MISSING'
    | 'PPE_GOGGLES_MISSING'
    | 'PPE_MASK_MISSING'
    | 'ZONE_ENTRY_PROHIBITED'
    | 'ZONE_ENTRY_AUTHORIZATION_UNAVAILABLE'
    | 'ZONE_ENTRY_UNAUTHORIZED';
  cameraId: string;
  streamSessionId: string;
  zoneId?: string;
  trackId: number;
  groupingKey: string;
  candidateWorkerId?: string;
  identitySimilarityScore?: number;
  identityQualityScore?: number;
  details: Record<string, unknown>;
}

export interface PersonObservation {
  type: 'PERSON';
  trackId: number;
  confidence?: number;
  boundingBox?: Record<string, unknown>;
}

interface PpeObservationFields<Item extends string> {
  type: 'PPE';
  trackId: number;
  ppeItem: Item;
  status: 'PRESENT' | 'MISSING';
  confidence?: number;
  boundingBox?: Record<string, unknown>;
}

export type PpeObservation<Item extends string = PpeItem> = PpeObservationFields<Item> &
  (
    | { scope?: never; regionId: string; geometryVersion: number }
    | { scope: 'CAMERA'; regionId?: never; geometryVersion?: never }
  );

export interface ZoneEntryObservation {
  type: 'ZONE_ENTRY';
  trackId: number;
  regionId: string;
  geometryVersion: number;
  confidence?: number;
}

export interface IdentityCandidateObservation {
  type: 'IDENTITY_CANDIDATE';
  trackId: number;
  status: 'CANDIDATE' | 'UNKNOWN' | 'UNAVAILABLE';
  candidateWorkerId?: string;
  similarityScore?: number;
  qualityScore?: number;
}

export type Observation<Item extends string = PpeItem> =
  PersonObservation | PpeObservation<Item> | ZoneEntryObservation | IdentityCandidateObservation;

const PPE_MISSING_SUBTYPES = {
  HARD_HAT: 'PPE_HARD_HAT_MISSING',
  SAFETY_VEST: 'PPE_SAFETY_VEST_MISSING',
  GLOVES: 'PPE_GLOVES_MISSING',
  BOOTS: 'PPE_BOOTS_MISSING',
  GOGGLES: 'PPE_GOGGLES_MISSING',
} as const satisfies Record<PpeItem, AlertCandidate['candidateSubtype']>;
const PPE_V18_MISSING_SUBTYPES = { ...PPE_MISSING_SUBTYPES, MASK: 'PPE_MASK_MISSING' } as const;

export interface EvaluationEvent {
  streamSessionId: string;
  cameraExternalId?: string;
  observations: Observation[];
}

export type ContextLookup =
  | ResolvedObservationContext
  | readonly ResolvedObservationContext[]
  | Map<string, ResolvedObservationContext>
  | ((regionId: string, geometryVersion: number) => ResolvedObservationContext | undefined);

export interface ZoneAuthorizationLookupInput {
  trackId: number;
  regionId: string;
  geometryVersion: number;
  context: ResolvedObservationContext;
  candidateWorkerId?: string;
}

export type ZoneAuthorizationLookup = (
  input: ZoneAuthorizationLookupInput,
) => ZoneAuthorizationResult;

type IdentityEvidence = Pick<
  IdentityCandidateObservation,
  'candidateWorkerId' | 'similarityScore' | 'qualityScore'
>;

/** Summarize one event only; conflicting claims never select a Worker by input order. */
export function summarizeIdentityEvidenceByTrack(
  observations: readonly Observation<CameraPolicyPpeItemV21>[],
): Map<number, IdentityEvidence> {
  const groups = new Map<number, IdentityCandidateObservation[]>();
  for (const observation of observations) {
    if (observation.type !== 'IDENTITY_CANDIDATE') continue;
    const group = groups.get(observation.trackId) ?? [];
    group.push(observation);
    groups.set(observation.trackId, group);
  }
  const summaries = new Map<number, IdentityEvidence>();
  for (const [trackId, group] of groups) {
    const first = group[0]!;
    if (
      !group.every(
        (item) =>
          item.status === first.status && item.candidateWorkerId === first.candidateWorkerId,
      )
    )
      continue;
    const candidate = first.status === 'CANDIDATE' && first.candidateWorkerId !== undefined;
    summaries.set(trackId, {
      candidateWorkerId: candidate ? first.candidateWorkerId : undefined,
      similarityScore:
        candidate && group.every((item) => item.similarityScore === first.similarityScore)
          ? first.similarityScore
          : undefined,
      qualityScore: group.every((item) => item.qualityScore === first.qualityScore)
        ? first.qualityScore
        : undefined,
    });
  }
  return summaries;
}

function getContext(
  lookup: ContextLookup,
  regionId: string,
  geometryVersion: number,
): ResolvedObservationContext | undefined {
  let ctx: ResolvedObservationContext | undefined | null;

  if (typeof lookup === 'function') {
    ctx = lookup(regionId, geometryVersion);
  } else if (lookup instanceof Map) {
    ctx = lookup.get(`${regionId}:${geometryVersion}`);
  } else if (Array.isArray(lookup)) {
    ctx = lookup.find(
      (item) => item.regionId === regionId && item.geometryVersion === geometryVersion,
    );
  } else if (lookup && typeof lookup === 'object' && 'regionId' in lookup) {
    ctx = lookup;
  }

  // Strict boundary: validate that the resolved context matches the observation's exact regionId and geometryVersion
  if (ctx && ctx.regionId === regionId && ctx.geometryVersion === geometryVersion) {
    return ctx;
  }

  return undefined;
}

export function buildGroupingKey(
  candidateSubtype: string,
  cameraId: string,
  streamSessionId: string,
  zoneId: string | undefined,
  trackId: number,
): string {
  return `${candidateSubtype}:${cameraId}:${streamSessionId}:${zoneId ?? 'none'}:${trackId}`;
}

function buildPpeCandidate(
  observation: PpeObservation<CameraPolicyPpeItemV21>,
  candidateSubtype: AlertCandidate['candidateSubtype'],
  cameraId: string,
  streamSessionId: string,
  zoneId: string | undefined,
  identity: IdentityEvidence | undefined,
): AlertCandidate {
  return {
    alertType: 'PPE_VIOLATION',
    candidateSubtype,
    cameraId,
    streamSessionId,
    zoneId,
    trackId: observation.trackId,
    groupingKey: buildGroupingKey(
      candidateSubtype,
      cameraId,
      streamSessionId,
      zoneId,
      observation.trackId,
    ),
    candidateWorkerId: identity?.candidateWorkerId,
    identitySimilarityScore: identity?.similarityScore,
    identityQualityScore: identity?.qualityScore,
    details: {
      ppeItem: observation.ppeItem,
      regionId: observation.regionId,
      geometryVersion: observation.geometryVersion,
      confidence: observation.confidence,
      boundingBox: observation.boundingBox,
    },
  };
}

@Injectable()
export class AlertCandidateEvaluator {
  constructor(
    private readonly zoneAuthService: ZoneAuthorizationService = new ZoneAuthorizationService(),
  ) {}

  /** Evaluates only tracked v1.8 PPE against its authenticated, retained v2.1 issuance. */
  evaluateTrackedPpeV18(
    raw: unknown,
    bundle: CameraPolicyConfigurationBundleV21,
  ): Array<AlertCandidate & { observationIndexes: number[] }> {
    if (!validateTrackedMaskPpeEvent(raw).isValid || bundle.schemaVersion !== '2.1.0')
      throw new Error('Invalid tracked v1.8 PPE input');
    const event = raw as {
      cameraExternalId: string;
      streamSessionId: string;
      observations: Observation<CameraPolicyPpeItemV21>[];
      continuity: { coverage: { status: string } };
    };
    if (event.cameraExternalId !== bundle.cameraExternalId)
      throw new Error('Mismatched tracked v1.8 PPE camera');
    if (event.continuity.coverage.status !== 'COMPLETE') return [];

    const locations = new Map(
      event.observations
        .filter((observation) => observation.type === 'PERSON')
        .map((person) => [person.trackId, resolveIssuedPpeLocation(bundle, person.boundingBox)]),
    );
    const identities = summarizeIdentityEvidenceByTrack(event.observations);
    const candidates = new Map<string, AlertCandidate & { observationIndexes: number[] }>();
    for (const [index, observation] of event.observations.entries()) {
      if (observation.type !== 'PPE' || observation.status !== 'MISSING') continue;
      const location = locations.get(observation.trackId);
      if (!location) continue;

      let zoneId: string | undefined;
      if (observation.scope === 'CAMERA') {
        if (
          location.policy.scope !== 'CAMERA' ||
          !location.policy.requiredPpe.includes(observation.ppeItem)
        )
          continue;
      } else {
        const regionIndex = location.regions.findIndex(
          (region) =>
            region.regionId === observation.regionId.toLowerCase() &&
            region.geometryVersion === observation.geometryVersion,
        );
        const binding = location.policy.contributions.find(
          (entry) => entry.bindingIndex === regionIndex,
        );
        if (regionIndex < 0 || !binding?.requiredPpe.includes(observation.ppeItem)) continue;
        zoneId = location.regions[regionIndex]!.zoneId;
      }

      if (!Object.hasOwn(PPE_V18_MISSING_SUBTYPES, observation.ppeItem)) continue;
      const candidate = buildPpeCandidate(
        observation,
        PPE_V18_MISSING_SUBTYPES[observation.ppeItem],
        bundle.cameraId,
        event.streamSessionId,
        zoneId,
        identities.get(observation.trackId),
      );
      const current = candidates.get(candidate.groupingKey);
      if (current) current.observationIndexes.push(index);
      else candidates.set(candidate.groupingKey, { ...candidate, observationIndexes: [index] });
    }
    return [...candidates.values()];
  }

  evaluate(
    event: EvaluationEvent,
    contextLookup: ContextLookup,
    authorizationLookup?: ZoneAuthorizationLookup,
    cameraPpe?: { cameraId: string; requiredPpe: readonly PpeItem[] },
  ): AlertCandidate[] {
    // 1. Preserve ambiguity; these per-event summaries are never trusted identity.
    const identityEvidenceByTrack = summarizeIdentityEvidenceByTrack(event.observations);

    const uncollapsedCandidates: AlertCandidate[] = [];

    // 2. Evaluate observations
    for (const obs of event.observations) {
      if (obs.type === 'PERSON' || obs.type === 'IDENTITY_CANDIDATE') {
        continue;
      }

      if (obs.type === 'PPE') {
        if (obs.status === 'PRESENT') {
          continue;
        }

        const regionContext =
          obs.scope === 'CAMERA'
            ? undefined
            : getContext(contextLookup, obs.regionId, obs.geometryVersion);
        const cameraId = obs.scope === 'CAMERA' ? cameraPpe?.cameraId : regionContext?.cameraId;
        const zoneId = regionContext?.zoneId;
        const requiredPpe =
          obs.scope === 'CAMERA' ? cameraPpe?.requiredPpe : regionContext?.zone.requiredPpe;
        if (!cameraId || !requiredPpe?.includes(obs.ppeItem)) continue;
        const candidateSubtype = Object.hasOwn(PPE_MISSING_SUBTYPES, obs.ppeItem)
          ? PPE_MISSING_SUBTYPES[obs.ppeItem]
          : undefined;
        if (!candidateSubtype) continue;

        uncollapsedCandidates.push(
          buildPpeCandidate(
            obs,
            candidateSubtype,
            cameraId,
            event.streamSessionId,
            zoneId,
            identityEvidenceByTrack.get(obs.trackId),
          ),
        );
      } else if (obs.type === 'ZONE_ENTRY') {
        const context = getContext(contextLookup, obs.regionId, obs.geometryVersion);
        if (!context) {
          continue;
        }

        const identity = identityEvidenceByTrack.get(obs.trackId);
        const decision = authorizationLookup
          ? authorizationLookup({
              trackId: obs.trackId,
              regionId: obs.regionId,
              geometryVersion: obs.geometryVersion,
              context,
              candidateWorkerId: identity?.candidateWorkerId,
            })
          : this.zoneAuthService.authorizeZoneEntry(context.zone);
        if (decision.status === 'ALLOWED') {
          continue;
        }

        const candidateSubtype =
          decision.candidateSubtype ??
          (decision.status === 'DENIED'
            ? 'ZONE_ENTRY_PROHIBITED'
            : 'ZONE_ENTRY_AUTHORIZATION_UNAVAILABLE');

        const groupingKey = buildGroupingKey(
          candidateSubtype,
          context.cameraId,
          event.streamSessionId,
          context.zoneId,
          obs.trackId,
        );

        uncollapsedCandidates.push({
          alertType: 'RESTRICTED_ZONE_INTRUSION',
          candidateSubtype,
          cameraId: context.cameraId,
          streamSessionId: event.streamSessionId,
          zoneId: context.zoneId,
          trackId: obs.trackId,
          groupingKey,
          candidateWorkerId: identity?.candidateWorkerId,
          identitySimilarityScore: identity?.similarityScore,
          identityQualityScore: identity?.qualityScore,
          details: {
            reason: decision.reason,
            reasonCode: decision.reasonCode,
            regionId: obs.regionId,
            geometryVersion: obs.geometryVersion,
            confidence: obs.confidence,
          },
        });
      }
    }

    // 3. Deduplicate candidates by groupingKey within the event
    const deduplicatedByKey = new Map<string, AlertCandidate>();
    for (const candidate of uncollapsedCandidates) {
      if (!deduplicatedByKey.has(candidate.groupingKey)) {
        deduplicatedByKey.set(candidate.groupingKey, candidate);
      } else {
        const existing = deduplicatedByKey.get(candidate.groupingKey)!;
        if (!existing.candidateWorkerId && candidate.candidateWorkerId) {
          existing.candidateWorkerId = candidate.candidateWorkerId;
          existing.identitySimilarityScore = candidate.identitySimilarityScore;
          existing.identityQualityScore = candidate.identityQualityScore;
        }
      }
    }

    return Array.from(deduplicatedByKey.values());
  }
}
