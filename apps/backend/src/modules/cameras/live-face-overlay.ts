import { dimensionsAligned } from './camera-v2-pair-buffer.js';
import sharp from 'sharp';
import {
  MAX_CAMERA_OVERLAY_METADATA_BYTES,
  type CameraMediaFrame,
  type CameraMediaStreamPacket,
  type CameraOverlayV2Frame,
  type CameraPreviewDetection,
} from '@smartsite/contracts/camera-preview';
import type { LiveFaceMatcher, LiveFaceMatch } from './live-face-matcher.js';

// Keep exact pairs through short bursts of video ahead of inference. Bound retained
// JPEG data per viewer as well as count, even when no analysis ever arrives.
const FACE_LIFETIME_MS = 3000;
const MAX_FRAME_AGE_MS = 2000;
const MAX_FRAME_COUNT = 32;
const MAX_DATA_URL_CHARS = 4 * 1024 * 1024;

type Packet = CameraMediaStreamPacket | CameraOverlayV2Frame;
type Box = CameraPreviewDetection['boundingBox'];
type Track = {
  box: Box;
  sampled: number;
  isolated: boolean;
  evidence?: { match: LiveFaceMatch; expires: number; matchedAt: number; ready: boolean };
};
type Matcher = Pick<LiveFaceMatcher, 'match' | 'recheck'>;
function intersection(a: Box, b: Box) {
  return (
    Math.max(0, Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1)) *
    Math.max(0, Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1))
  );
}
const area = (a: Box) => (a.x2 - a.x1) * (a.y2 - a.y1);
function same(a: Box, b: Box) {
  return a.x1 === b.x1 && a.x2 === b.x2 && a.y1 === b.y1 && a.y2 === b.y2;
}
async function crop(frame: CameraMediaFrame, b: Box) {
  const { width: w, height: h } = frame;
  const left = Math.floor(w * b.x1),
    top = Math.floor(h * b.y1);
  const width = Math.ceil(w * b.x2) - left,
    height = Math.ceil(h * b.y2) - top;
  if (width < 60 || height < 90) return null;
  const image = sharp(
    Buffer.from(frame.imageDataUrl.slice('data:image/jpeg;base64,'.length), 'base64'),
    { limitInputPixels: 12_000_000, failOn: 'warning' },
  );
  const meta = await image.metadata();
  if (
    meta.format !== 'jpeg' ||
    meta.width !== w ||
    meta.height !== h ||
    (meta.orientation ?? 1) !== 1
  )
    return null;
  return image
    .extract({ left, top, width, height })
    .jpeg({ quality: 95, chromaSubsampling: '4:4:4' })
    .toBuffer();
}

// Per authorized socket. No raw frames, identities or track keys shared across viewers.
export class LiveFaceOverlay {
  private readonly frames = new Map<string, CameraMediaFrame>();
  private tracks = new Map<number, Track>();
  private session = '';
  private sequence = -1n;
  private lastAnalysis = '';
  private lastAt = 0;
  private readonly stats = {
    trackedFrames: 0,
    rejectedPairs: 0,
    eligibleFrames: 0,
    capacitySkips: 0,
    matchRequests: 0,
    noCandidate: 0,
    noReference: 0,
    belowLiveBand: 0,
    scopeUnavailable: 0,
    deadline: 0,
    errors: 0,
    namedFrames: 0,
  };

  summary() {
    return { ...this.stats };
  }

  private pending?: { id: number; track: Track; controller: AbortController };

  private nextSample = 0;
  private followUp?: Track;

  private clearTracks() {
    this.tracks.clear();
    this.followUp = undefined;
    this.pending?.controller.abort();
  }

  constructor(
    private readonly matcher: Matcher,
    private readonly siteId: string,
    private readonly signal: AbortSignal,
    private readonly now: () => number = Date.now,
  ) {
    signal.addEventListener(
      'abort',
      () => {
        this.frames.clear();
        this.clearTracks();
        this.lastAnalysis = '';
      },
      { once: true },
    );
  }

  serialize(packet: Packet): string {
    const original = JSON.stringify(packet);
    if (this.signal.aborted) return original;
    if (packet.type === 'media-frame') {
      const key = JSON.stringify([
        packet.cameraExternalId,
        packet.sessionId,
        packet.width,
        packet.height,
      ]);
      if (this.session !== key) {
        this.session = key;
        this.frames.clear();
        this.clearTracks();
        this.lastAnalysis = '';
        this.sequence = -1n;
        this.lastAt = 0;
      }
      const now = this.now();
      const at = Date.parse(packet.capturedAt);
      if (!Number.isFinite(at) || now - at >= MAX_FRAME_AGE_MS || at - now > 1000) return original;
      this.frames.set(packet.sequenceNumber, packet);
      let chars = 0;
      for (const [sequence, frame] of this.frames) {
        if (now - Date.parse(frame.capturedAt) >= MAX_FRAME_AGE_MS) this.frames.delete(sequence);
        else chars += frame.imageDataUrl.length;
      }
      for (const [sequence, frame] of this.frames) {
        if (this.frames.size <= MAX_FRAME_COUNT && chars <= MAX_DATA_URL_CHARS) break;
        this.frames.delete(sequence);
        chars -= frame.imageDataUrl.length;
      }
      return original;
    }
    if (packet.overlayVersion !== 2 || packet.overlayStage !== 'TRACKED_ANALYSIS') return original;
    this.stats.trackedFrames++;
    const frame = this.frames.get(packet.sequenceNumber);
    this.frames.delete(packet.sequenceNumber);
    const now = this.now(),
      at = Date.parse(packet.capturedAt),
      seq = BigInt(packet.sequenceNumber);
    // Repeated delivery of the same tracked packet is not another sighting.
    // Never decorate a replay, renew its lifetime or discard fresh evidence.
    if (
      seq === this.sequence &&
      original === this.lastAnalysis &&
      now - at < MAX_FRAME_AGE_MS &&
      at - now <= 1000
    )
      return original;
    if (
      !frame ||
      packet.sourceKind !== 'LIVE' ||
      packet.cameraExternalId !== frame.cameraExternalId ||
      packet.sessionId !== frame.sessionId ||
      !dimensionsAligned(frame, packet) ||
      packet.capturedAt !== frame.capturedAt ||
      seq <= this.sequence ||
      at <= this.lastAt ||
      now - at >= MAX_FRAME_AGE_MS ||
      at - now > 1000
    ) {
      this.stats.rejectedPairs++;
      this.clearTracks();
      return original;
    }
    // A one-Hz webcam would reset on every frame at the ordinary 900 ms cutoff.
    // Only bridge one consecutive sample of a stable, isolated person.
    const gap = at - this.lastAt;
    const slow = gap > 900;
    if (slow && (gap > 1100 || seq !== this.sequence + 1n)) this.clearTracks();
    this.sequence = seq;
    this.lastAnalysis = original.length <= 32_768 ? original : '';
    this.lastAt = at;
    const boxes = new Map<number, Box>(),
      blocked = new Set<number>();
    const people = [...packet.detections, ...packet.zoneDetections];
    for (const d of people) {
      const other = boxes.get(d.trackId);
      if ((other && !same(other, d.boundingBox)) || d.confidence < 0.5) blocked.add(d.trackId);
      boxes.set(d.trackId, d.boundingBox);
    }
    // A person can be absent from both scoped arrays (outside a Zone, or not tracked yet).
    const rawPeople = packet.modelObjects?.detections.filter((d) => d.className === 'Person') ?? [];
    const isolated = boxes.size === 1 && rawPeople.length <= 1;
    const current = new Map<number, Track>();
    for (const [id, box] of boxes) {
      if (
        blocked.has(id) ||
        people.some((d) => d.trackId !== id && intersection(box, d.boundingBox) > 0)
      )
        continue;
      if (rawPeople.length) {
        const overlaps = rawPeople.filter((d) => intersection(box, d.boundingBox) > 0);
        const raw = overlaps[0]?.boundingBox;
        if (
          !raw ||
          overlaps.length !== 1 ||
          intersection(box, raw) < 0.6 * Math.max(area(box), area(raw))
        )
          continue;
      }
      const prev = this.tracks.get(id);
      const track =
        prev &&
        (!slow || (isolated && prev.isolated)) &&
        intersection(box, prev.box) >= (slow ? 0.85 : 0.6) * Math.max(area(box), area(prev.box))
          ? prev
          : { box, sampled: 0, isolated };
      track.isolated = isolated;
      track.box = box;
      if (track.evidence && track.evidence.expires <= now) delete track.evidence;
      current.set(id, track);
    }
    this.tracks = current;
    if (this.followUp && ![...current.values()].includes(this.followUp)) this.followUp = undefined;
    // A recycled numeric ID cannot inherit the old crop. Cancel obsolete work,
    // keeping the concurrency slot until the matcher actually settles.
    if (this.pending && current.get(this.pending.id) !== this.pending.track) {
      this.pending.controller.abort();
    }
    if (current.size) this.stats.eligibleFrames++;
    if (!this.pending && now >= this.nextSample) {
      const eligible = [...current]
        .filter(
          ([, t]) =>
            area(t.box) > 0 &&
            (t.box.x2 - t.box.x1) * frame.width >= 60 &&
            (t.box.y2 - t.box.y1) * frame.height >= 90,
        )
        .sort((a, b) => a[1].sampled - b[1].sampled);
      // A first HIGH needs a second independent capture before it expires.
      // Permit just one consecutive retry, then return to oldest-first order.
      const followUp = eligible.find(([, t]) =>
        t === this.followUp && t.evidence && !t.evidence.ready,
      );
      const entry = followUp ?? eligible[0];
      if (entry && inFlight >= 4) this.stats.capacitySkips++;
      if (entry && inFlight < 4) {
        const controller = new AbortController();
        this.pending = { id: entry[0], track: entry[1], controller };
        inFlight++;
        this.followUp = followUp ? undefined : entry[1];
        this.nextSample = now + 600;
        entry[1].sampled = now;
        void this.sample(frame, entry[0], entry[1], controller.signal).finally(() => {
          this.pending = undefined;
          inFlight--;
        });
      }
    }
    const decorate = (d: CameraPreviewDetection) => {
      const e = current.get(d.trackId)?.evidence;
      return e?.ready
        ? {
            ...d,
            liveFace: {
              displayName: e.match.displayName,
              expiresAt: new Date(e.expires).toISOString(),
            },
          }
        : d;
    };
    if (![...current.values()].some((t) => t.evidence?.ready)) return original;
    const text = JSON.stringify({
      ...packet,
      detections: packet.detections.map(decorate),
      zoneDetections: packet.zoneDetections.map(decorate),
    });
    if (Buffer.byteLength(text) > MAX_CAMERA_OVERLAY_METADATA_BYTES) return original;
    this.stats.namedFrames++;
    return text;
  }

  private async sample(frame: CameraMediaFrame, id: number, track: Track, active: AbortSignal) {
    const expires = Date.parse(frame.capturedAt) + FACE_LIFETIME_MS;
    const remaining = expires - this.now();
    if (remaining <= 0) return;
    // Only compare against evidence still fresh when this exact pair was sampled.
    // Its label may expire while Face runs. Never extend it on the video.
    const previous = track.evidence;
    const signal = AbortSignal.any([active, AbortSignal.timeout(Math.min(2850, remaining))]);
    try {
      const jpeg = await crop(frame, track.box);
      if (!jpeg || signal.aborted || this.tracks.get(id) !== track) {
        delete track.evidence;
        return;
      }
      this.stats.matchRequests++;
      const match = await this.matcher.match({
        siteId: this.siteId,
        jpeg,
        signal,
        onMiss: (reason) => {
          if (!active.aborted) this.stats[reason]++;
        },
      });
      if (active.aborted) return;
      if (!match) this.stats.noCandidate++;
      const matchedAt = this.now();
      if (
        !match ||
        !match.displayName.trim() ||
        match.displayName.length > 120 ||
        /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(match.displayName) ||
        signal.aborted ||
        this.tracks.get(id) !== track ||
        expires <= this.now()
      ) {
        delete track.evidence;
        return;
      }
      const agree =
        previous &&
        matchedAt - previous.matchedAt < FACE_LIFETIME_MS &&
        previous.match.profileId === match.profileId &&
        previous.match.workerId === match.workerId &&
        previous.match.revision === match.revision &&
        previous.match.displayName === match.displayName;
      if (agree && !(await this.matcher.recheck(this.siteId, previous.match, signal, match))) {
        delete track.evidence;
        return;
      }
      if (
        signal.aborted ||
        this.tracks.get(id) !== track ||
        expires <= this.now() ||
        (agree && this.now() - previous.matchedAt >= FACE_LIFETIME_MS)
      ) {
        delete track.evidence;
        return;
      }
      for (const other of this.tracks.values()) {
        if (other !== track && other.evidence?.match.workerId === match.workerId) {
          delete other.evidence;
          delete track.evidence;
          return;
        }
      }
      track.evidence = { match, expires, matchedAt, ready: !!agree };
    } catch {
      if (!active.aborted) this.stats.errors++;
      delete track.evidence;
    }
  }
}
// Admission only: never queue video frames behind Face I/O.
let inFlight = 0;
