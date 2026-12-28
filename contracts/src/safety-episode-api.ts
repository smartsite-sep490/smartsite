import {
  parseTrackedEpisodeMediaSource,
  type TrackedEpisodeMediaSource,
} from './tracked-episode-frames.js';
import type { Page, SafetyAlertStatus, SafetyAlertType } from './management-api.js';
import {
  parseObservationIdentityWorkerPage,
  type ObservationIdentityWorkerResponse,
  type ObservationIdentityDecisionResponse,
} from './observation-identity-management.js';
import type { EventLocalEpisodeSubject } from './safety-episode-subject.js';
import type { CorrectiveActionStatus, IncidentStatus } from './safety-workflow-api.js';
import {
  parseTrackedFaceSuggestion,
  type TrackedFaceSuggestion,
} from './tracked-episode-frames.js';

/** Shared episode transport; source integration and operational rollout are separate gates. */
export interface SafetyEpisodeSummary {
  id: string;
  siteId: string;
  cameraId: string;
  subject: EventLocalEpisodeSubject;
  configurationBundleId: string | null;
  firstObservedAt: string;
  lastObservedAt: string;
  contentRevision: number;
  collectionState: 'COLLECTING' | 'SEALED';
  findingCount: number;
}

export interface SafetyEpisodeEvidenceRef {
  eventId: string;
  personObservationIndex: number;
  evidenceIndex: number;
  sha256: string;
  available: boolean;
}

export interface SafetyEpisodeFinding {
  alertId: string;
  alertType: SafetyAlertType;
  candidateSubtype: string;
  status: SafetyAlertStatus;
  alertRevision: number;
  zoneId: string | null;
  incidentId?: string | null;
  evidenceRefs: SafetyEpisodeEvidenceRef[];
}

export const MAX_SAFETY_EPISODE_REVIEW_DECISIONS = 256;

export interface SafetyEpisodeReviewCommand {
  reason: string;
  decisions: {
    alertId: string;
    commandId: string;
    expectedRevision: number;
    targetStatus: 'CONFIRMED' | 'DISMISSED' | 'CLOSED';
  }[];
}

export interface SafetyEpisodeReviewResponse {
  findings: (Pick<SafetyEpisodeFinding, 'alertId' | 'status' | 'alertRevision'> & {
    incidentId: string | null;
  })[];
}

export interface SafetyEpisode extends SafetyEpisodeSummary {
  /** Exact-observation human decision, including CLEAR; technical candidates are not identity. */
  identityDecision: ObservationIdentityDecisionResponse | null;
  findings: SafetyEpisodeFinding[];
  workflowLinks: {
    incidentId: string;
    status: IncidentStatus;
    actions: { actionId: string; status: CorrectiveActionStatus }[];
  }[];
}

export interface SafetyEpisodeListOptions {
  offset?: number;
  limit?: number;
  cameraId?: string;
  zoneId?: string;
}
export type SafetyEpisodePage = Page<SafetyEpisodeSummary>;

export const safetyInboxAlertStatuses = [
  'PENDING_REVIEW',
  'NEEDS_MORE_EVIDENCE',
  'CONFIRMED',
  'DISMISSED',
  'CLOSED',
] as const satisfies readonly SafetyAlertStatus[];

export interface SafetyEpisodeInboxOptions {
  offset?: number;
  limit?: number;
  siteId?: string;
  recipientId?: string;
  readStatus?: 'ALL' | 'UNREAD';
  alertStatus?: SafetyAlertStatus;
}

export interface SafetyEpisodeInboxItem {
  id: string;
  episode: SafetyEpisodeInboxSummary;
  seenRevision: number;
  unread: boolean;
  firstDeliveredAt: string;
  updatedAt: string;
}
export type SafetyEpisodeInboxSummary = Omit<SafetyEpisodeSummary, 'subject'> & {
  subject: EventLocalEpisodeSubject | { kind: 'TRACKED'; segmentId: string; scopeSha256: string };
};
export interface SafetyEpisodeInboxPage extends Page<SafetyEpisodeInboxItem> {
  unreadCount: number;
}
export interface SafetyEpisodeReadCommand {
  seenRevision: number;
}
export interface SafetyEpisodeReadResponse {
  id: string;
  contentRevision: number;
  seenRevision: number;
  unread: boolean;
}

/** Exact original observation only; a manual identity decision never grants Zone access. */
export interface SafetyFrameConfirmedIdentity {
  source: TrackedEpisodeMediaSource;
  worker: ObservationIdentityWorkerResponse;
  verificationMethod: 'MANUAL';
}

export function parseSafetyFrameConfirmedIdentity(
  input: unknown,
  siteId: string,
  source: TrackedEpisodeMediaSource | null,
): SafetyFrameConfirmedIdentity | null {
  try {
    if (!input || typeof input !== 'object' || Array.isArray(input) || !source) return null;
    const value = input as Record<string, unknown>;
    if (
      Object.keys(value).sort().join(',') !== 'source,verificationMethod,worker' ||
      value.verificationMethod !== 'MANUAL'
    )
      return null;
    const original = parseTrackedEpisodeMediaSource(value.source);
    const worker = parseObservationIdentityWorkerPage({ items: [value.worker], total: 1 }, siteId)
      ?.items[0];
    if (
      !original ||
      !worker?.isActive ||
      original.alertId !== source.alertId ||
      original.eventId !== source.eventId ||
      original.personObservationIndex !== source.personObservationIndex ||
      original.evidenceIndex !== source.evidenceIndex
    )
      return null;
    return { source: original, worker, verificationMethod: 'MANUAL' };
  } catch {
    return null;
  }
}

/** Frame presentation groups cases; acknowledgement remains per recipient revision. */
// Optional during rolling upgrades. Only reviewable PPE from this exact episode.
export const FRAME_PPE_SUBTYPES = [
  'PPE_HARD_HAT_MISSING',
  'PPE_SAFETY_VEST_MISSING',
  'PPE_GLOVES_MISSING',
  'PPE_BOOTS_MISSING',
  'PPE_GOGGLES_MISSING',
  'PPE_MASK_MISSING',
] as const;

export interface SafetyFrameInboxPage {
  total: number;
  unreadCount: number;
  items: Array<{
    siteId: string;
    cameraId: string;
    frameKey: string;
    siteName: string;
    cameraName: string;
    capturedAt: string;
    unread: boolean;
    /** Number of alerts matching the current review filters in the mixed queue. */
    matchedAlertCount?: number;
    /** PPE findings only; Zone assessments are presented separately in cases[].zoneEntries. */
    findingCount: number;
    cases: Array<{
      recipientId: string;
      episodeId: string;
      /** PPE findings only, unlike the all-finding count in an episode detail. */
      findingCount: number;
      ppeCandidateSubtypes?: (typeof FRAME_PPE_SUBTYPES)[number][];
      hasZoneFinding?: boolean;
      unread: boolean;
      contentRevision: number;
      /** Already computed automatically; reading the inbox never starts Face inference. */
      faceSuggestions?: Extract<TrackedFaceSuggestion, { state: 'SUGGESTED' }>[];
      /** Current manual resolution bound to this case's original source, never a nearby track. */
      confirmedIdentity?: SafetyFrameConfirmedIdentity;
      /** Optional provenance for a HIGH MF05 suggestion, never a decision or Zone authority. */
      ppeFaceSource?: { eventId: string; personObservationIndex: number; sha256: string };
      source: (TrackedEpisodeMediaSource & { sha256: string }) | null;
      frameEvidence?: { alertId: string; eventId: string; evidenceIndex: number };
      zoneEntries: Array<{
        requestId: string;
        zoneId: string;
        /** Current display name, resolved within the same Site; older servers may omit it. */
        zoneName?: string | null;
        status: 'PENDING' | 'ALLOWED' | 'DENIED' | 'UNAVAILABLE';
        reasonCode: string | null;
        provenance: string | null;
        laterFrame?: boolean;
      }>;
    }>;
  }>;
}
export type SafetyFrameInboxOptions = Omit<SafetyEpisodeInboxOptions, 'recipientId'> & {
  frameKey?: string;
  cameraId?: string;
  alertType?: SafetyAlertType;
};

export interface SafetyUngroupedAlert {
  alertId: string;
  siteId: string;
  siteName: string;
  status: SafetyAlertStatus;
  alertType: SafetyAlertType;
  candidateSubtype: string;
  lastDetectedAt: string;
}

export interface SafetyAlertInboxPage extends Omit<SafetyFrameInboxPage, 'items'> {
  items: Array<SafetyFrameInboxPage['items'][number] | SafetyUngroupedAlert>;
}

export function parseSafetyAlertInboxPage(value: unknown): SafetyAlertInboxPage | null {
  if (!value || typeof value !== 'object' || !('items' in value) || !Array.isArray(value.items))
    return null;
  const page = value as SafetyAlertInboxPage;
  const frames = [];
  const alertIds = new Set<string>();
  for (const item of page.items) {
    if (!item || typeof item !== 'object') return null;
    if ('frameKey' in item) {
      if ('alertId' in item) return null;
      frames.push(item);
    } else {
      const isId = (id: unknown) =>
        typeof id === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id);
      if (
        !isId(item.alertId) ||
        !isId(item.siteId) ||
        alertIds.has(item.alertId) ||
        typeof item.siteName !== 'string' ||
        !item.siteName.trim() ||
        !safetyInboxAlertStatuses.includes(item.status) ||
        !['PPE_VIOLATION', 'RESTRICTED_ZONE_INTRUSION'].includes(item.alertType) ||
        typeof item.candidateSubtype !== 'string' ||
        !item.candidateSubtype.trim() ||
        typeof item.lastDetectedAt !== 'string' ||
        !Number.isFinite(Date.parse(item.lastDetectedAt))
      )
        return null;
      alertIds.add(item.alertId);
    }
  }
  return page.items.length <= page.total && parseSafetyFrameInboxPage({ ...page, items: frames })
    ? page
    : null;
}

export function parseSafetyFrameInboxPage(value: unknown): SafetyFrameInboxPage | null {
  const object = (v: unknown): v is Record<string, unknown> =>
    !!v && typeof v === 'object' && !Array.isArray(v);
  const integer = (v: unknown, min = 0): v is number =>
    typeof v === 'number' && Number.isSafeInteger(v) && v >= min;
  const id = (v: unknown): v is string =>
    typeof v === 'string' && /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(v);
  const text = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;
  try {
    if (
      !object(value) ||
      !integer(value.total) ||
      !integer(value.unreadCount) ||
      value.unreadCount > value.total ||
      !Array.isArray(value.items) ||
      value.items.length > value.total
    )
      return null;
    const frameKeys = new Set<string>();
    for (const frame of value.items) {
      if (
        !object(frame) ||
        !id(frame.siteId) ||
        !id(frame.cameraId) ||
        !text(frame.frameKey) ||
        !text(frame.siteName) ||
        !text(frame.cameraName) ||
        !text(frame.capturedAt) ||
        !Number.isFinite(Date.parse(frame.capturedAt)) ||
        typeof frame.unread !== 'boolean' ||
        (frame.matchedAlertCount !== undefined && !integer(frame.matchedAlertCount, 1)) ||
        !integer(frame.findingCount) ||
        !Array.isArray(frame.cases) ||
        !frame.cases.length
      )
        return null;
      const key = JSON.stringify([frame.siteId, frame.cameraId, frame.frameKey]);
      if (frameKeys.has(key)) return null;
      frameKeys.add(key);
      const recipients = new Set<string>(),
        episodes = new Set<string>();
      let findings = 0,
        unread = false;
      for (const entry of frame.cases) {
        if (
          !object(entry) ||
          !id(entry.recipientId) ||
          !id(entry.episodeId) ||
          recipients.has(entry.recipientId) ||
          episodes.has(entry.episodeId) ||
          !integer(entry.findingCount) ||
          (entry.hasZoneFinding !== undefined && typeof entry.hasZoneFinding !== 'boolean') ||
          !integer(entry.contentRevision, 1) ||
          typeof entry.unread !== 'boolean' ||
          !Array.isArray(entry.zoneEntries)
        )
          return null;
        const codes = entry.ppeCandidateSubtypes;
        if (
          codes !== undefined &&
          (!Array.isArray(codes) ||
            codes.length > FRAME_PPE_SUBTYPES.length ||
            codes.length > entry.findingCount ||
            new Set(codes).size !== codes.length ||
            !codes.every((code) => FRAME_PPE_SUBTYPES.includes(code)))
        )
          return null;
        recipients.add(entry.recipientId);
        if (entry.faceSuggestions !== undefined) {
          if (!Array.isArray(entry.faceSuggestions) || entry.faceSuggestions.length > 2)
            return null;
          const purposes = new Set<string>();
          const workers = new Set<string>();
          for (const value of entry.faceSuggestions) {
            const suggestion = parseTrackedFaceSuggestion(value, frame.siteId);
            if (
              !suggestion ||
              suggestion.state !== 'SUGGESTED' ||
              suggestion.worker.siteId !== frame.siteId ||
              purposes.has(suggestion.purpose)
            )
              return null;
            purposes.add(suggestion.purpose);
            workers.add(suggestion.worker.id);
          }
          if (workers.size > 1) return null;
        }
        if (
          entry.confirmedIdentity !== undefined &&
          (!parseSafetyFrameConfirmedIdentity(
            entry.confirmedIdentity,
            frame.siteId,
            entry.source as TrackedEpisodeMediaSource | null,
          ) ||
            entry.faceSuggestions?.length)
        )
          return null;
        episodes.add(entry.episodeId);
        findings += entry.findingCount;
        unread ||= entry.unread;
        if (entry.source !== null) {
          if (!object(entry.source)) return null;
          const { sha256, ...source } = entry.source;
          if (
            typeof sha256 !== 'string' ||
            !/^[a-f0-9]{64}$/.test(sha256) ||
            !parseTrackedEpisodeMediaSource(source)
          )
            return null;
        }
        if (
          entry.frameEvidence !== undefined &&
          (!object(entry.frameEvidence) ||
            !id(entry.frameEvidence.alertId) ||
            !id(entry.frameEvidence.eventId) ||
            !integer(entry.frameEvidence.evidenceIndex) ||
            entry.frameEvidence.evidenceIndex >= 256)
        )
          return null;
        if (entry.ppeFaceSource !== undefined) {
          const link = entry.ppeFaceSource;
          if (
            !object(link) ||
            Object.keys(link).sort().join(',') !== 'eventId,personObservationIndex,sha256' ||
            !object(entry.source) ||
            entry.findingCount < 1 ||
            link.eventId !== entry.source.eventId ||
            link.personObservationIndex !== entry.source.personObservationIndex ||
            link.sha256 !== entry.source.sha256 ||
            entry.confirmedIdentity !== undefined ||
            !Array.isArray(entry.faceSuggestions) ||
            !entry.faceSuggestions.some(
              (s) => s.purpose === 'SAFETY_MF05' && s.scoreBand === 'HIGH',
            )
          )
            return null;
        }
        const requests = new Set<string>();
        for (const zone of entry.zoneEntries) {
          if (
            !object(zone) ||
            !id(zone.requestId) ||
            !id(zone.zoneId) ||
            (zone.zoneName !== undefined && zone.zoneName !== null && !text(zone.zoneName)) ||
            requests.has(zone.requestId) ||
            (zone.laterFrame !== undefined && typeof zone.laterFrame !== 'boolean') ||
            !['PENDING', 'ALLOWED', 'DENIED', 'UNAVAILABLE'].includes(String(zone.status)) ||
            (zone.reasonCode !== null && !text(zone.reasonCode)) ||
            (zone.provenance !== null &&
              !['UNAVAILABLE', 'SYNTHETIC_TEST', 'TRUSTED_SERVICE'].includes(
                String(zone.provenance),
              )) ||
            (zone.status === 'PENDING' && (zone.reasonCode !== null || zone.provenance !== null))
          )
            return null;
          requests.add(zone.requestId);
        }
      }
      if (
        !Number.isSafeInteger(findings) ||
        findings !== frame.findingCount ||
        unread !== frame.unread
      )
        return null;
    }
    if (value.items.filter((frame) => frame.unread).length > value.unreadCount) return null;
    return value as unknown as SafetyFrameInboxPage;
  } catch {
    return null;
  }
}

/** Backend still checks current revision and recipient ownership in its transaction. */
export function parseSafetyEpisodeReadCommand(value: unknown): SafetyEpisodeReadCommand | null {
  try {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    if (![Object.prototype, null].includes(Object.getPrototypeOf(value))) return null;
    const keys = Reflect.ownKeys(value);
    if (keys.length !== 1 || keys[0] !== 'seenRevision') return null;
    const field = Object.getOwnPropertyDescriptor(value, 'seenRevision');
    if (!field || !field.enumerable || !('value' in field)) return null;
    const revision: unknown = field.value;
    if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 1)
      return null;
    return { seenRevision: revision };
  } catch {
    return null;
  }
}
