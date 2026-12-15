import type { SafetyAlertStatus, SafetyAlertType } from './management-api.js';
import type { SafetyFacePurpose } from './management-api.js';
import { PPE_FAMILY_CATALOG, type PpeFamily } from './ppe-items.js';
import {
  parseObservationIdentitySubjectRef,
  parseObservationIdentityDecisionResponse,
  parseObservationIdentityWorkerPage,
  type ObservationIdentityWorkerResponse,
  type ObservationIdentitySubjectRef,
  type ObservationIdentityDecisionResponse,
} from './observation-identity-management.js';

export interface TrackedObservationIdentity {
  episodeId: string;
  siteId: string;
  source: TrackedEpisodeMediaSource;
  subjectRef: ObservationIdentitySubjectRef;
  revision: number;
  latestDecision: ObservationIdentityDecisionResponse | null;
}

/** Current scoped directory metadata; never a new identity or permission decision. */
export interface TrackedObservationIdentityCard extends TrackedObservationIdentity {
  worker: ObservationIdentityWorkerResponse | null;
}

/** Technical suggestion only; never a human identity decision or Zone authorization. */
export type TrackedFaceSuggestion =
  | { state: 'UNAVAILABLE' | 'HUMAN_REVIEWED' }
  | {
      state: 'SUGGESTED';
      purpose: SafetyFacePurpose;
      worker: ObservationIdentityWorkerResponse;
      scoreBand: 'LOW' | 'MEDIUM' | 'HIGH';
      identityEstablished: false;
      authorityEstablished: false;
    };

export function parseTrackedFaceSuggestion(
  input: unknown,
  siteId: string,
): TrackedFaceSuggestion | null {
  try {
    const minimal = objectFields(input, ['state']);
    if (
      minimal &&
      Object.keys(minimal).length === 1 &&
      (minimal.state === 'UNAVAILABLE' || minimal.state === 'HUMAN_REVIEWED')
    )
      return { state: minimal.state };
    const value = objectFields(input, [
      'state',
      'purpose',
      'worker',
      'scoreBand',
      'identityEstablished',
      'authorityEstablished',
    ]);
    if (
      !value ||
      Object.keys(value).length !== 6 ||
      value.state !== 'SUGGESTED' ||
      !['SAFETY_MF05', 'SAFETY_MF06'].includes(value.purpose as string) ||
      !['LOW', 'MEDIUM', 'HIGH'].includes(value.scoreBand as string) ||
      value.identityEstablished !== false ||
      value.authorityEstablished !== false
    )
      return null;
    const worker = parseObservationIdentityWorkerPage({ items: [value.worker], total: 1 }, siteId)
      ?.items[0];
    if (!worker?.isActive) return null;
    return {
      state: 'SUGGESTED',
      purpose: value.purpose as 'SAFETY_MF05' | 'SAFETY_MF06',
      worker,
      scoreBand: value.scoreBand as 'LOW' | 'MEDIUM' | 'HIGH',
      identityEstablished: false,
      authorityEstablished: false,
    };
  } catch {
    return null;
  }
}

export const EPISODE_FINDING_INCIDENTS_ACCEPT_MEDIA_TYPE =
  'application/vnd.smartsite.episode-finding-incidents.v1+json';
/** CORS-safelisted Accept header value (<= 128 bytes, no CORS-unsafe bytes) for rolling opt-in. */
export const EPISODE_FINDING_INCIDENTS_ACCEPT_HEADER = `${EPISODE_FINDING_INCIDENTS_ACCEPT_MEDIA_TYPE}, application/json`;

export interface TrackedEpisodeDetailParseOptions {
  /** Explicit opt-in preserves the strict 7-field response shape consumed by older clients. */
  includeFindingIncidentId?: boolean;
}

export function acceptsEpisodeFindingIncidents(
  acceptHeader: string | string[] | undefined,
): boolean {
  if (acceptHeader === undefined) return false;
  const raw = Array.isArray(acceptHeader) ? acceptHeader.join(',') : acceptHeader;
  if (raw.length > 2048) return false;
  for (const part of raw.split(',')) {
    const segments = part
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean);
    if (segments.length === 0) continue;
    if (segments[0]!.toLowerCase() !== EPISODE_FINDING_INCIDENTS_ACCEPT_MEDIA_TYPE) continue;
    let rejectedByQ = false;
    for (const param of segments.slice(1)) {
      const match = /^q\s*=\s*(.+)$/i.exec(param);
      if (match) {
        const q = Number(match[1]);
        if (!Number.isFinite(q) || q <= 0) {
          rejectedByQ = true;
          break;
        }
      }
    }
    if (!rejectedByQ) return true;
  }
  return false;
}

/** TRACKED metadata only: identity and original media belong to each original observation. */
export interface TrackedEpisodeDetail {
  episodeId: string;
  siteId: string;
  cameraId: string;
  subject: { kind: 'TRACKED'; segmentId: string; scopeSha256: string };
  firstObservedAt: string;
  lastObservedAt: string;
  contentRevision: number;
  collectionState: 'COLLECTING' | 'SEALED';
  findings: {
    alertId: string;
    alertType: SafetyAlertType;
    candidateSubtype: string;
    status: SafetyAlertStatus;
    alertRevision: number;
    zoneId: string | null;
    incidentId?: string | null;
    /** Original contributor mappings, not unique people, frames or notifications. */
    observationCount: number;
  }[];
}

/** Additive transport contract. The internal tracked reader is not registered by this module. */
export interface TrackedEpisodeObservationOptions {
  /** Explicit opt-in preserves the response shape consumed by older strict clients. */
  includeObservedPpe?: true;
  offset?: number;
  limit?: number;
  /** Keep the first page's exact upper fence for subsequent pages; never convert to Number. */
  throughSequence?: string;
  alertId?: string;
}
export interface TrackedEpisodeOriginalObservation {
  /** Technical evidence only; presence does not prove fit, compliance or anchorage. */
  observedPpe?: { ppeItem: PpeFamily; status: 'PRESENT' | 'MISSING' }[];
  alertId: string;
  eventId: string;
  personObservationIndex: number;
  payloadHash: string;
  sourceSequence: string;
  capturedAt: string;
  observationIndexes: number[];
  /** Descriptors only. Availability requires an authenticated media read and SHA verification. */
  frames: { evidenceIndex: number; sha256: string }[];
}
export interface TrackedEpisodeObservationPage {
  episodeId: string;
  contentRevision: number;
  throughSequence: string;
  offset: number;
  limit: number;
  total: number;
  hasMore: boolean;
  items: TrackedEpisodeOriginalObservation[];
}
export type TrackedEpisodeMediaRepresentation = 'FRAME' | 'SUBJECT';
export interface TrackedEpisodeMediaQuery {
  personObservationIndex: number;
  evidenceIndex: number;
  representation: TrackedEpisodeMediaRepresentation;
}
export interface TrackedEpisodeMediaSource {
  alertId: string;
  eventId: string;
  personObservationIndex: number;
  evidenceIndex: number;
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function fields(input: unknown, allowed: readonly string[]): Record<string, string> | null {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(input))
  )
    return null;
  const result: Record<string, string> = {};
  for (const key of Reflect.ownKeys(input)) {
    if (typeof key !== 'string' || !allowed.includes(key)) return null;
    const descriptor = Object.getOwnPropertyDescriptor(input, key);
    if (!descriptor?.enumerable || !('value' in descriptor) || typeof descriptor.value !== 'string')
      return null;
    result[key] = descriptor.value;
  }
  return result;
}
function integer(value: string, max: number): number | null {
  if (!/^(0|[1-9][0-9]*)$/.test(value)) return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number <= max ? number : null;
}
/** Exact HTTP query parsing only. Site, episode, finding and actor are authorized by Backend. */
export function parseTrackedEpisodeObservationQuery(
  input: unknown,
): TrackedEpisodeObservationOptions | null {
  try {
    const value = fields(input, [
      'offset',
      'limit',
      'throughSequence',
      'alertId',
      'includeObservedPpe',
    ]);
    if (!value) return null;
    const result: TrackedEpisodeObservationOptions = {};
    if (value.includeObservedPpe !== undefined) {
      if (value.includeObservedPpe !== 'true') return null;
      result.includeObservedPpe = true;
    }
    if (value.offset !== undefined) {
      const n = integer(value.offset, Number.MAX_SAFE_INTEGER);
      if (n === null) return null;
      result.offset = n;
    }
    if (value.limit !== undefined) {
      const n = integer(value.limit, 20);
      if (n === null || n < 1) return null;
      result.limit = n;
    }
    if (value.throughSequence !== undefined) {
      if (
        !/^(0|[1-9][0-9]{0,19})$/.test(value.throughSequence) ||
        BigInt(value.throughSequence) > 18446744073709551615n
      )
        return null;
      result.throughSequence = value.throughSequence;
    }
    if (value.alertId !== undefined) {
      if (!UUID.test(value.alertId)) return null;
      result.alertId = value.alertId.toLowerCase();
    }
    return result;
  } catch {
    return null;
  }
}
/** SUBJECT means a mechanical original PERSON crop, never Face/Worker identity. */
export function parseTrackedEpisodeMediaQuery(input: unknown): TrackedEpisodeMediaQuery | null {
  try {
    const value = fields(input, ['personObservationIndex', 'evidenceIndex', 'representation']);
    if (!value) return null;
    if (value.personObservationIndex === undefined || value.evidenceIndex === undefined)
      return null;
    const personObservationIndex = integer(value.personObservationIndex, 255),
      evidenceIndex = integer(value.evidenceIndex, 255);
    const representation = value.representation ?? 'FRAME';
    if (
      personObservationIndex === null ||
      evidenceIndex === null ||
      !['FRAME', 'SUBJECT'].includes(representation)
    )
      return null;
    return {
      personObservationIndex,
      evidenceIndex,
      representation: representation as TrackedEpisodeMediaRepresentation,
    };
  } catch {
    return null;
  }
}

function objectFields(
  input: unknown,
  keys: readonly string[],
  optional: readonly string[] = [],
): Record<string, unknown> | null {
  if (
    !input ||
    typeof input !== 'object' ||
    Array.isArray(input) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(input))
  )
    return null;
  const own = Reflect.ownKeys(input);
  if (own.length < keys.length || own.length > keys.length + optional.length) return null;
  const result: Record<string, unknown> = {};
  for (const key of own) {
    if (typeof key !== 'string' || (!keys.includes(key) && !optional.includes(key))) return null;
    const field = Object.getOwnPropertyDescriptor(input, key);
    if (!field?.enumerable || !('value' in field)) return null;
    result[key] = field.value;
  }
  return keys.every((key) => Object.hasOwn(result, key)) ? result : null;
}
function arrayValues(input: unknown, max: number): unknown[] | null {
  if (
    !Array.isArray(input) ||
    input.length > max ||
    Object.getPrototypeOf(input) !== Array.prototype ||
    Reflect.ownKeys(input).length !== input.length + 1
  )
    return null;
  const values = [];
  for (let i = 0; i < input.length; i++) {
    const d = Object.getOwnPropertyDescriptor(input, String(i));
    if (!d?.enumerable || !('value' in d)) return null;
    values.push(d.value);
  }
  return values;
}
const uint64 = (v: unknown): v is string =>
  typeof v === 'string' && /^(0|[1-9][0-9]{0,19})$/.test(v) && BigInt(v) <= 18446744073709551615n;
const safe = (v: unknown, max = Number.MAX_SAFE_INTEGER): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 && v <= max;
const id = (v: unknown): v is string =>
  typeof v === 'string' && UUID.test(v) && v === v.toLowerCase();
const hash = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const time = (v: unknown): v is string =>
  typeof v === 'string' &&
  /^\d{4}-\d\d-\d\d[Tt](?:[01]\d|2[0-3]):[0-5]\d:(?:[0-5]\d|60)(?:\.\d+)?(?:[Zz]|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(
    v,
  ) &&
  Number.isFinite(Date.parse(v.replace(/:60(?=\.|[Zz]|[+-])/, ':59')));

export function parseTrackedEpisodeMediaSource(input: unknown): TrackedEpisodeMediaSource | null {
  try {
    const s = objectFields(input, [
      'alertId',
      'eventId',
      'personObservationIndex',
      'evidenceIndex',
    ]);
    if (
      !s ||
      !id(s.alertId) ||
      !id(s.eventId) ||
      !safe(s.personObservationIndex, 255) ||
      !safe(s.evidenceIndex, 255)
    )
      return null;
    return {
      alertId: s.alertId,
      eventId: s.eventId,
      personObservationIndex: s.personObservationIndex,
      evidenceIndex: s.evidenceIndex,
    };
  } catch {
    return null;
  }
}
function identityRefKey(ref: ObservationIdentitySubjectRef): string {
  const b = ref.personBoundingBox;
  return JSON.stringify([
    ref.eventId,
    ref.personObservationIndex,
    ref.payloadHash,
    ref.cameraId,
    ref.cameraExternalId,
    ref.streamSessionId,
    ref.capturedAt,
    ref.trackId,
    b.x1,
    b.y1,
    b.x2,
    b.y2,
    b.coordinateSpace,
  ]);
}
export function parseTrackedObservationIdentity(
  input: unknown,
  siteId: string,
  episodeId: string,
  source: TrackedEpisodeMediaSource,
  expectedPayloadHash: string,
): TrackedObservationIdentity | null {
  try {
    const expected = parseTrackedEpisodeMediaSource(source);
    const p = objectFields(input, [
      'episodeId',
      'siteId',
      'source',
      'subjectRef',
      'revision',
      'latestDecision',
    ]);
    if (
      !p ||
      !id(siteId) ||
      !id(episodeId) ||
      !expected ||
      !hash(expectedPayloadHash) ||
      p.siteId !== siteId ||
      p.episodeId !== episodeId ||
      !safe(p.revision, 2147483647)
    )
      return null;
    const s = parseTrackedEpisodeMediaSource(p.source),
      ref = parseObservationIdentitySubjectRef(p.subjectRef);
    if (
      !s ||
      !ref ||
      JSON.stringify(s) !== JSON.stringify(expected) ||
      ref.eventId !== s.eventId ||
      ref.personObservationIndex !== s.personObservationIndex ||
      ref.payloadHash !== expectedPayloadHash
    )
      return null;
    let latestDecision: ObservationIdentityDecisionResponse | null = null;
    if (p.latestDecision !== null) {
      const d = parseObservationIdentityDecisionResponse(p.latestDecision);
      if (!d || d.revision !== p.revision || identityRefKey(d.subjectRef) !== identityRefKey(ref))
        return null;
      latestDecision = d;
    } else if (p.revision !== 0) return null;
    return { episodeId, siteId, source: s, subjectRef: ref, revision: p.revision, latestDecision };
  } catch {
    return null;
  }
}

export function parseTrackedObservationIdentityCard(
  input: unknown,
  siteId: string,
  episodeId: string,
  source: TrackedEpisodeMediaSource,
  expectedPayloadHash: string,
): TrackedObservationIdentityCard | null {
  try {
    const p = objectFields(input, [
      'episodeId',
      'siteId',
      'source',
      'subjectRef',
      'revision',
      'latestDecision',
      'worker',
    ]);
    if (!p || !Object.hasOwn(p, 'worker')) return null;
    const { worker: rawWorker, ...original } = p;
    const identity = parseTrackedObservationIdentity(
      original,
      siteId,
      episodeId,
      source,
      expectedPayloadHash,
    );
    if (!identity) return null;
    if (rawWorker === null) return { ...identity, worker: null };
    const workers = parseObservationIdentityWorkerPage({ items: [rawWorker], total: 1 }, siteId);
    const worker = workers?.items[0];
    if (
      !worker ||
      identity.latestDecision?.action !== 'RESOLVE' ||
      worker.id !== identity.latestDecision.workerId
    )
      return null;
    return { ...identity, worker };
  } catch {
    return null;
  }
}

export function parseTrackedEpisodeDetail(
  input: unknown,
  siteId: string,
  episodeId: string,
  options?: TrackedEpisodeDetailParseOptions,
): TrackedEpisodeDetail | null {
  try {
    if (
      options !== undefined &&
      options.includeFindingIncidentId !== undefined &&
      typeof options.includeFindingIncidentId !== 'boolean'
    ) {
      return null;
    }
    const allowIncidentId = options?.includeFindingIncidentId === true;
    const p = objectFields(input, [
      'episodeId',
      'siteId',
      'cameraId',
      'subject',
      'firstObservedAt',
      'lastObservedAt',
      'contentRevision',
      'collectionState',
      'findings',
    ]);
    if (
      !id(siteId) ||
      !id(episodeId) ||
      !p ||
      p.siteId !== siteId ||
      p.episodeId !== episodeId ||
      !id(p.cameraId) ||
      !time(p.firstObservedAt) ||
      !time(p.lastObservedAt) ||
      Date.parse(p.firstObservedAt) > Date.parse(p.lastObservedAt) ||
      !safe(p.contentRevision, 2147483647) ||
      p.contentRevision < 1 ||
      !['COLLECTING', 'SEALED'].includes(p.collectionState as string)
    )
      return null;
    const s = objectFields(p.subject, ['kind', 'segmentId', 'scopeSha256']);
    if (!s || s.kind !== 'TRACKED' || !id(s.segmentId) || !hash(s.scopeSha256)) return null;
    const rows = arrayValues(p.findings, 256);
    if (!rows?.length) return null;
    const findings: TrackedEpisodeDetail['findings'] = [],
      seen = new Set<string>();
    for (const row of rows) {
      const f = objectFields(
        row,
        [
          'alertId',
          'alertType',
          'candidateSubtype',
          'status',
          'alertRevision',
          'zoneId',
          'observationCount',
        ],
        allowIncidentId ? ['incidentId'] : [],
      );
      if (
        !f ||
        !id(f.alertId) ||
        seen.has(f.alertId) ||
        !['PPE_VIOLATION', 'RESTRICTED_ZONE_INTRUSION'].includes(f.alertType as string) ||
        typeof f.candidateSubtype !== 'string' ||
        !/^[A-Z][A-Z0-9_]{0,63}$/.test(f.candidateSubtype) ||
        !['PENDING_REVIEW', 'NEEDS_MORE_EVIDENCE', 'CONFIRMED', 'DISMISSED', 'CLOSED'].includes(
          f.status as string,
        ) ||
        !safe(f.alertRevision, 2147483647) ||
        (f.zoneId !== null && !id(f.zoneId)) ||
        (Object.hasOwn(f, 'incidentId') && f.incidentId !== null && !id(f.incidentId)) ||
        !safe(f.observationCount, 2147483647) ||
        f.observationCount < 1
      )
        return null;
      seen.add(f.alertId);
      findings.push({
        alertId: f.alertId,
        alertType: f.alertType as SafetyAlertType,
        candidateSubtype: f.candidateSubtype,
        status: f.status as SafetyAlertStatus,
        alertRevision: f.alertRevision,
        zoneId: f.zoneId as string | null,
        ...(Object.hasOwn(f, 'incidentId') ? { incidentId: f.incidentId as string | null } : {}),
        observationCount: f.observationCount,
      });
    }
    return {
      episodeId,
      siteId,
      cameraId: p.cameraId,
      subject: { kind: 'TRACKED', segmentId: s.segmentId, scopeSha256: s.scopeSha256 },
      firstObservedAt: p.firstObservedAt,
      lastObservedAt: p.lastObservedAt,
      contentRevision: p.contentRevision,
      collectionState: p.collectionState as 'COLLECTING' | 'SEALED',
      findings,
    };
  } catch {
    return null;
  }
}

/** Runtime response validation against the exact requested episode, page and optional finding.
 * Shape/hash descriptors are not a claim that bytes are available or a Worker is identified.
 */
export function parseTrackedEpisodeObservationPage(
  input: unknown,
  episodeId: string,
  options: TrackedEpisodeObservationOptions = {},
): TrackedEpisodeObservationPage | null {
  try {
    if (!id(episodeId)) return null;
    const p = objectFields(input, [
      'episodeId',
      'contentRevision',
      'throughSequence',
      'offset',
      'limit',
      'total',
      'hasMore',
      'items',
    ]);
    if (
      !p ||
      p.episodeId !== episodeId ||
      !safe(p.contentRevision, 2147483647) ||
      p.contentRevision < 1 ||
      !uint64(p.throughSequence) ||
      !safe(p.offset) ||
      !safe(p.limit, 20) ||
      p.limit < 1 ||
      !safe(p.total) ||
      typeof p.hasMore !== 'boolean' ||
      p.offset !== (options.offset ?? 0) ||
      p.limit !== (options.limit ?? 20) ||
      (options.throughSequence !== undefined && p.throughSequence !== options.throughSequence)
    )
      return null;
    const rawItems = arrayValues(p.items, p.limit);
    if (!rawItems) return null;
    const expected = Math.min(p.limit, Math.max(0, p.total - p.offset));
    if (rawItems.length !== expected || p.hasMore !== p.offset + rawItems.length < p.total)
      return null;
    const items: TrackedEpisodeOriginalObservation[] = [],
      seen = new Set<string>();
    const eventHeaders = new Map<string, string>();
    let previous: bigint | null = null;
    for (const raw of rawItems) {
      const item = objectFields(
        raw,
        [
          'alertId',
          'eventId',
          'personObservationIndex',
          'payloadHash',
          'sourceSequence',
          'capturedAt',
          'observationIndexes',
          'frames',
        ],
        options.includeObservedPpe === true ? ['observedPpe'] : [],
      );
      if (
        !item ||
        !id(item.alertId) ||
        !id(item.eventId) ||
        !safe(item.personObservationIndex, 255) ||
        !hash(item.payloadHash) ||
        !uint64(item.sourceSequence) ||
        BigInt(item.sourceSequence) > BigInt(p.throughSequence) ||
        !time(item.capturedAt) ||
        (options.alertId !== undefined && item.alertId !== options.alertId.toLowerCase())
      )
        return null;
      const current = BigInt(item.sourceSequence);
      let observedPpe: TrackedEpisodeOriginalObservation['observedPpe'];
      if (Object.hasOwn(item, 'observedPpe')) {
        const values = arrayValues(item.observedPpe, 16);
        if (!values) return null;
        observedPpe = [];
        const seenPpe = new Set<string>();
        for (const value of values) {
          const evidence = objectFields(value, ['ppeItem', 'status']);
          const family = PPE_FAMILY_CATALOG.find((entry) => entry.item === evidence?.ppeItem);
          if (
            !evidence ||
            !family ||
            !['PRESENT', 'MISSING'].includes(evidence.status as string) ||
            (family.observationSemantics === 'PRESENT_ONLY' && evidence.status !== 'PRESENT')
          )
            return null;
          const key = `${family.item}:${evidence.status}`;
          if (seenPpe.has(key)) return null;
          seenPpe.add(key);
          observedPpe.push({
            ppeItem: family.item,
            status: evidence.status as 'PRESENT' | 'MISSING',
          });
        }
      }
      if (previous !== null && current > previous) return null;
      previous = current;
      const key = `${item.alertId}:${item.eventId}:${item.personObservationIndex}`;
      if (seen.has(key)) return null;
      seen.add(key);
      const indexes = arrayValues(item.observationIndexes, 256),
        rawFrames = arrayValues(item.frames, 256);
      if (
        !indexes?.length ||
        !rawFrames ||
        indexes.some((i) => !safe(i, 255) || i === item.personObservationIndex) ||
        new Set(indexes).size !== indexes.length
      )
        return null;
      const frames: { evidenceIndex: number; sha256: string }[] = [];
      const frameIndexes = new Set<number>();
      for (const rawFrame of rawFrames) {
        const frame = objectFields(rawFrame, ['evidenceIndex', 'sha256']);
        if (
          !frame ||
          !safe(frame.evidenceIndex, 255) ||
          !hash(frame.sha256) ||
          frameIndexes.has(frame.evidenceIndex)
        )
          return null;
        frameIndexes.add(frame.evidenceIndex);
        frames.push({ evidenceIndex: frame.evidenceIndex, sha256: frame.sha256 });
      }
      const header = JSON.stringify([
        item.payloadHash,
        item.sourceSequence,
        item.capturedAt,
        frames,
      ]);
      if (eventHeaders.has(item.eventId) && eventHeaders.get(item.eventId) !== header) return null;
      eventHeaders.set(item.eventId, header);
      items.push({
        alertId: item.alertId,
        eventId: item.eventId,
        personObservationIndex: item.personObservationIndex,
        payloadHash: item.payloadHash,
        sourceSequence: item.sourceSequence,
        capturedAt: item.capturedAt,
        observationIndexes: indexes as number[],
        frames,
        ...(observedPpe === undefined ? {} : { observedPpe }),
      });
    }
    return {
      episodeId,
      contentRevision: p.contentRevision,
      throughSequence: p.throughSequence,
      offset: p.offset,
      limit: p.limit,
      total: p.total,
      hasMore: p.hasMore,
      items,
    };
  } catch {
    return null;
  }
}
