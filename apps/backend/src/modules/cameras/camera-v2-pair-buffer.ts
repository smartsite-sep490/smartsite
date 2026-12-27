import {
  isAlignedMediaAndOverlayIdentity,
  type CameraMediaFrame,
  type CameraOverlayV2Frame,
} from '@smartsite/contracts/camera-preview';

export type CameraV2Emission =
  | readonly [CameraMediaFrame]
  | readonly [CameraOverlayV2Frame]
  | readonly [CameraMediaFrame, CameraOverlayV2Frame];
type Stage = CameraOverlayV2Frame['overlayStage'];
// Up to three 15 fps frames may arrive during one viewer authorization round trip.
const MAX_BURST_FRAMES = 3;
const FRAME_INTERVAL_MS = 1000 / 15;
const MAX_BURST_AGE_MS = 250;
const MAX_RECOVERABLE_BURST = 5;
const MAX_TAIL_RESCUE_FRAMES = 8;
const MAX_LEADING_AGE_MS = 375;
type Identity = Pick<CameraMediaFrame, 'capturedAt' | 'width' | 'height'>;
// Inputs have passed the canonical RFC3339 validator; retain its microsecond precision.
const captureMicros = (timestamp: string): bigint => {
  const fraction = /\.(\d{1,6})(?:Z|[+-]\d{2}:\d{2})$/.exec(timestamp)?.[1] ?? '';
  return BigInt(Date.parse(timestamp)) * 1000n + BigInt(fraction.slice(3).padEnd(3, '0'));
};
const FRAME_TTL_MS = 2000;
const MAX_DRAIN_AGE_MS = 1000;
const MAX_DRAIN_FRAMES = 12;
const MAX_OUT_OF_BAND_SEND_MS = 150;
const fresh = (frame: Identity, now: number) => {
  const age = now - Date.parse(frame.capturedAt);
  return Number.isFinite(age) && age >= -1000 && age < FRAME_TTL_MS;
};
const invalid = (): never => {
  throw new Error('Invalid camera v2 stream identity');
};
// Match the Web canvas thumbnail alignment, including its one-pixel resize rounding bound.
export const dimensionsAligned = (raw: Identity, overlay: Identity): boolean => {
  if (overlay.width <= 640 && overlay.height <= 640)
    return raw.width === overlay.width && raw.height === overlay.height;
  if (overlay.width >= overlay.height)
    return raw.width === 640 && Math.abs(raw.height - (640 * overlay.height) / overlay.width) <= 1;
  return raw.height === 640 && Math.abs(raw.width - (640 * overlay.width) / overlay.height) <= 1;
};

/** Receives canonically validated packets; keeps JPEGs bounded and stage ordering independent. */
export class CameraV2PairBuffer {
  private session = '';
  private rawSequence = -1n;
  private rawCaptured: bigint | undefined;
  private deliveredSequence = -1n;
  private readonly retired = new Set<string>();
  private drainAgeMs: number | undefined;
  private deliveredAgeMs: number | undefined;
  private drainSlipped = false;
  private previewSlipped = false;
  private batchEnd = -1n;
  private sentLeadingFrame = false;
  private rescuedTail = false;
  private readonly raw = new Map<bigint, CameraMediaFrame>();
  private readonly seen = new Map<bigint, Identity>();
  private readonly delivered = new Set<bigint>();
  private readonly latest = new Map<Stage, CameraOverlayV2Frame>();
  private readonly frontiers = new Map<Stage, { sequence: bigint; captured: bigint }>();
  private bytes = 0;

  constructor(private readonly cameraExternalId: string) {}
  get retainedFrameCount() {
    return this.raw.size;
  }
  hasFreshFrame(now: number): boolean {
    this.prune(now);
    return this.raw.size > 0;
  }
  hasReadyEmission(now: number): boolean {
    this.prune(now);
    if (this.raw.size > 0) return true;
    for (const [stage, metadata] of this.latest) {
      if (!fresh(metadata, now)) continue;
      const seq = BigInt(metadata.sequenceNumber);
      if (
        stage === 'PRELIMINARY_OBJECT_PREVIEW' &&
        seq <= (this.frontiers.get('TRACKED_ANALYSIS')?.sequence ?? -1n)
      )
        continue;
      if (
        seq <= this.deliveredSequence &&
        (stage === 'TRACKED_ANALYSIS' || this.delivered.has(seq))
      )
        return true;
    }
    return false;
  }
  get retainedBytes() {
    return this.bytes;
  }

  offer(packet: CameraMediaFrame | CameraOverlayV2Frame, now: number): void {
    if (packet.cameraExternalId !== this.cameraExternalId) invalid();
    const expiredOverlay =
      packet.type === 'overlay-metadata' && now - Date.parse(packet.capturedAt) >= FRAME_TTL_MS;
    if (!expiredOverlay && !fresh(packet, now)) invalid();
    const sequence = BigInt(packet.sequenceNumber);
    const captured = captureMicros(packet.capturedAt);
    const session = packet.sessionId.toLowerCase();
    if (packet.type === 'media-frame') {
      if (this.retired.has(session)) invalid();
      if (session !== this.session) {
        if (this.session) {
          if (this.retired.size >= 1024) invalid();
          this.retired.add(this.session);
        }
        this.clear();
        this.session = session;
      }
      if (
        sequence <= this.rawSequence ||
        (this.rawCaptured !== undefined && captured < this.rawCaptured)
      )
        invalid();
      this.rawSequence = sequence;
      this.rawCaptured = captured;
      const frame = structuredClone(packet);
      this.raw.set(sequence, frame);
      this.bytes += Buffer.byteLength(frame.imageDataUrl);
      this.seen.set(sequence, {
        capturedAt: frame.capturedAt,
        width: frame.width,
        height: frame.height,
      });
      while (this.seen.size > 128) this.seen.delete(this.seen.keys().next().value!);
      this.prune(now);
      return;
    }
    if (session !== this.session || sequence > this.rawSequence) invalid();
    const identity = this.seen.get(sequence);
    if (
      !identity ||
      !isAlignedMediaAndOverlayIdentity(
        {
          ...identity,
          cameraExternalId: this.cameraExternalId,
          sessionId: this.session,
          sequenceNumber: packet.sequenceNumber,
        },
        packet,
      ) ||
      !dimensionsAligned(identity, packet)
    )
      invalid();
    const previous = this.frontiers.get(packet.overlayStage);
    if (previous && (sequence <= previous.sequence || captured < previous.captured)) invalid();
    this.frontiers.set(packet.overlayStage, { sequence, captured });
    // Late inference is not a broken video stream. Validate identity and advance
    // the replay frontier above, but never publish expired detections.
    if (expiredOverlay) return;
    this.latest.set(packet.overlayStage, structuredClone(packet));
  }

  take(now: number): CameraV2Emission | undefined {
    this.prune(now);
    // A preview is not a complete detector result. Do not let it advance
    // past JPEGs a later person packet may still reference. Drain only a
    // bounded, contiguous batch that is not growing while we send it.
    const head = this.raw.get(this.deliveredSequence + 1n);
    const tail = this.raw.get(this.rawSequence);
    // Once a viewer has established a cadence, an upstream stall can release
    // several frames at once. Keep order while capture age is decreasing,
    // even when a new frame arrives during the drain. On sustained pressure
    // go back to live selection until the viewer has caught up.
    const established =
      this.delivered.has(this.deliveredSequence - 1n) &&
      this.delivered.has(this.deliveredSequence - 2n);
    // Three consecutive frames and a lone timely successor prove recovery
    // even on links whose normal latency exceeds the short burst budget.
    if (
      established &&
      this.raw.size === 1 &&
      head &&
      now - Date.parse(head.capturedAt) < MAX_LEADING_AGE_MS
    ) {
      this.rescuedTail = false;
    }
    const trackedFrontier = this.frontiers.get('TRACKED_ANALYSIS');
    const recentTracked =
      trackedFrontier !== undefined &&
      now - Number(trackedFrontier.captured / 1000n) < FRAME_TTL_MS;
    const contiguous = this.rawSequence - this.deliveredSequence === BigInt(this.raw.size);
    const tailAgeChange =
      tail && this.deliveredAgeMs !== undefined
        ? now - Date.parse(tail.capturedAt) - this.deliveredAgeMs
        : Infinity;
    const tailImproving = tailAgeChange < 0;
    // After a startup preview jump an exact tracked pair can establish cadence
    // with just two delivered JPEGs. Allow equal age once, never a growing delay.
    const startupPair =
      recentTracked && this.delivered.size === 2 && this.delivered.has(trackedFrontier.sequence);
    const trackedRecovery =
      recentTracked &&
      !this.sentLeadingFrame &&
      this.raw.size <= MAX_RECOVERABLE_BURST &&
      ((this.delivered.size >= 3 && tailImproving) || (startupPair && tailAgeChange <= 0));
    // A capture pause can produce two JPEGs less than one 15 fps interval
    // apart. The newest age may briefly increase even though the queue has
    // drained to two. Spend the existing single slip on the first JPEG only.
    const previous = this.seen.get(this.deliveredSequence);
    const pairGapMs = head && tail ? Date.parse(tail.capturedAt) - Date.parse(head.capturedAt) : 0;
    const compressedPair =
      this.raw.size === 2 &&
      head &&
      previous &&
      tailAgeChange < FRAME_INTERVAL_MS &&
      now - Date.parse(head.capturedAt) < MAX_DRAIN_AGE_MS / 2 &&
      Date.parse(head.capturedAt) - Date.parse(previous.capturedAt) > FRAME_INTERVAL_MS &&
      pairGapMs > 0 &&
      pairGapMs < FRAME_INTERVAL_MS;
    const establishedTrackedSlip =
      established &&
      recentTracked &&
      !this.sentLeadingFrame &&
      this.raw.size <= MAX_TAIL_RESCUE_FRAMES &&
      (tailImproving || compressedPair);
    if (this.raw.size <= 1) {
      this.drainAgeMs = undefined;
      this.drainSlipped = false;
      this.previewSlipped = false;
    }
    if (
      head &&
      this.raw.size >= 2 &&
      (this.drainAgeMs !== undefined || established || trackedRecovery) &&
      contiguous &&
      !this.latest.has('TRACKED_ANALYSIS')
    ) {
      const ageMs = now - Date.parse(head.capturedAt);
      // Budget at most one out-of-band preview send per drain for an already-delivered,
      // non-superseded preview on a healthy tracked stream.
      const preview = this.latest.get('PRELIMINARY_OBJECT_PREVIEW');
      const previewSeq = preview ? BigInt(preview.sequenceNumber) : -1n;
      if (
        preview &&
        established &&
        recentTracked &&
        trackedFrontier.sequence < previewSeq &&
        previewSeq <= this.deliveredSequence &&
        this.deliveredSequence - previewSeq <= 1n &&
        !this.sentLeadingFrame &&
        now - Date.parse(preview.capturedAt) < MAX_DRAIN_AGE_MS &&
        this.delivered.has(previewSeq) &&
        fresh(preview, now) &&
        !this.drainSlipped &&
        !this.previewSlipped &&
        this.drainAgeMs !== undefined &&
        this.drainAgeMs !== -Infinity &&
        ageMs >= this.drainAgeMs &&
        ageMs < this.drainAgeMs + MAX_OUT_OF_BAND_SEND_MS &&
        ageMs + MAX_OUT_OF_BAND_SEND_MS < MAX_DRAIN_AGE_MS &&
        this.raw.size <= MAX_RECOVERABLE_BURST &&
        tailImproving
      ) {
        this.latest.delete('PRELIMINARY_OBJECT_PREVIEW');
        this.previewSlipped = true;
        this.drainAgeMs = Math.min(MAX_DRAIN_AGE_MS, this.drainAgeMs + MAX_OUT_OF_BAND_SEND_MS);
        return [preview];
      }
      if (this.raw.size <= MAX_DRAIN_FRAMES && ageMs < (this.drainAgeMs ?? MAX_DRAIN_AGE_MS)) {
        this.drainAgeMs = ageMs;
        if (this.latest.get('PRELIMINARY_OBJECT_PREVIEW')?.sequenceNumber !== head.sequenceNumber) {
          this.markDelivered(this.deliveredSequence + 1n, head.capturedAt, now);
          return [head];
        }
      } else if (
        (trackedRecovery || establishedTrackedSlip) &&
        !this.drainSlipped &&
        this.drainAgeMs !== undefined &&
        this.drainAgeMs !== -Infinity &&
        ageMs < MAX_DRAIN_AGE_MS
      ) {
        this.drainSlipped = true;
        this.drainAgeMs = ageMs;
        if (this.latest.get('PRELIMINARY_OBJECT_PREVIEW')?.sequenceNumber !== head.sequenceNumber) {
          this.markDelivered(this.deliveredSequence + 1n, head.capturedAt, now);
          return [head];
        }
      } else {
        this.drainAgeMs = -Infinity;
      }
    }
    if (this.batchEnd <= this.deliveredSequence || this.latest.has('TRACKED_ANALYSIS'))
      this.batchEnd = -1n;
    if (
      head &&
      this.deliveredSequence >= 0n &&
      this.raw.size >= 2 &&
      this.raw.size <= MAX_RECOVERABLE_BURST &&
      !this.latest.has('TRACKED_ANALYSIS') &&
      this.rawSequence - this.deliveredSequence === BigInt(this.raw.size) &&
      (this.batchEnd === this.rawSequence ||
        (this.batchEnd === -1n &&
          !this.sentLeadingFrame &&
          tail &&
          (this.latest.has('PRELIMINARY_OBJECT_PREVIEW') ||
            now - Date.parse(tail.capturedAt) <= MAX_BURST_AGE_MS))) &&
      now - Date.parse(head.capturedAt) <= MAX_LEADING_AGE_MS &&
      this.latest.get('PRELIMINARY_OBJECT_PREVIEW')?.sequenceNumber !== head.sequenceNumber
    ) {
      this.sentLeadingFrame =
        now - Date.parse(head.capturedAt) > MAX_BURST_AGE_MS || this.raw.size > MAX_BURST_FRAMES;
      this.batchEnd = this.rawSequence;
      this.markDelivered(BigInt(head.sequenceNumber), head.capturedAt, now);
      return [head];
    }
    // When a stalled viewer starts catching up, a newer preview can skip
    // the JPEG for an analysis still in flight. Preserve a two-frame lead
    // once per overload episode, without draining the whole backlog.
    if (
      (!this.latest.has('PRELIMINARY_OBJECT_PREVIEW') ||
        this.latest.get('PRELIMINARY_OBJECT_PREVIEW')?.sequenceNumber === tail?.sequenceNumber) &&
      recentTracked &&
      now - Number(trackedFrontier.captured / 1000n) >= MAX_DRAIN_AGE_MS &&
      !this.latest.has('TRACKED_ANALYSIS') &&
      this.delivered.size >= 3 &&
      tail &&
      contiguous &&
      tailImproving &&
      this.raw.size >= MAX_BURST_FRAMES &&
      this.raw.size <= MAX_TAIL_RESCUE_FRAMES &&
      !this.rescuedTail &&
      now - Date.parse(tail.capturedAt) >= MAX_LEADING_AGE_MS
    ) {
      const lead = this.raw.get(this.rawSequence - 2n);
      // Adjacent sequence numbers need not be adjacent in capture time.
      // Prefer the latest JPEG after an actual source interruption.
      const span = lead ? captureMicros(tail.capturedAt) - captureMicros(lead.capturedAt) : 0n;
      if (
        lead &&
        span > 0n &&
        span <= BigInt(MAX_LEADING_AGE_MS * 1000) &&
        now - Date.parse(lead.capturedAt) < MAX_DRAIN_AGE_MS - MAX_OUT_OF_BAND_SEND_MS
      ) {
        this.rescuedTail = true;
        // Compare future progress against the tail, not the older rescued JPEG.
        this.drainAgeMs = -Infinity;
        this.markDelivered(this.rawSequence - 2n, lead.capturedAt, now);
        this.deliveredAgeMs = now - Date.parse(tail.capturedAt);
        return [lead];
      }
    }
    for (const stage of ['TRACKED_ANALYSIS', 'PRELIMINARY_OBJECT_PREVIEW'] as const) {
      const metadata = this.latest.get(stage);
      if (!metadata) continue;
      this.latest.delete(stage);
      const seq = BigInt(metadata.sequenceNumber);
      if (!fresh(metadata, now)) continue;
      if (
        stage === 'PRELIMINARY_OBJECT_PREVIEW' &&
        seq <= (this.frontiers.get('TRACKED_ANALYSIS')?.sequence ?? -1n)
      )
        continue;
      // Preserve the last JPEG of a recovered burst ahead of an old preview.
      // For newer previews, only lead while tracked evidence is recent and
      // no recovery slip was spent. A slowing startup must jump back to live.
      if (stage === 'PRELIMINARY_OBJECT_PREVIEW' && recentTracked && head && contiguous) {
        const finishTail =
          this.raw.size === 1 && seq < this.deliveredSequence && this.delivered.has(seq);
        const protectNext =
          !this.drainSlipped &&
          (!startupPair || tailAgeChange <= 0) &&
          now - Number(trackedFrontier.captured / 1000n) < MAX_DRAIN_AGE_MS - MAX_BURST_AGE_MS &&
          this.raw.size <= MAX_TAIL_RESCUE_FRAMES &&
          seq > this.deliveredSequence + 1n &&
          this.raw.has(seq) &&
          now - Date.parse(head.capturedAt) < MAX_DRAIN_AGE_MS / 2;
        if (finishTail || protectNext) {
          this.latest.set(stage, metadata);
          this.markDelivered(this.deliveredSequence + 1n, head.capturedAt, now);
          return [head];
        }
      }
      const frame = this.raw.get(seq);
      if (frame && seq > this.deliveredSequence) {
        // A tracked pair can skip a JPEG. Keep the established viewer's
        // cadence across that jump only while the backlog is getting younger.
        if (
          stage === 'TRACKED_ANALYSIS' &&
          (this.drainAgeMs !== undefined || established) &&
          this.drainAgeMs !== -Infinity &&
          this.raw.size <= MAX_DRAIN_FRAMES
        )
          this.drainAgeMs = Math.min(
            this.drainAgeMs ?? MAX_DRAIN_AGE_MS,
            now - Date.parse(frame.capturedAt),
          );
        const wasAborted = this.drainAgeMs === -Infinity;
        this.markDelivered(seq, frame.capturedAt, now);
        // Once a mid-buffer jump clears an aborted backlog down to a short
        // contiguous tail, allow the remaining fresh frames to drain in order.
        if (wasAborted && this.raw.size <= MAX_RECOVERABLE_BURST) {
          this.drainAgeMs = undefined;
          this.drainSlipped = false;
          this.previewSlipped = false;
        }
        return [frame, metadata];
      }
      if (
        seq <= this.deliveredSequence &&
        (stage === 'TRACKED_ANALYSIS' || this.delivered.has(seq))
      ) {
        // An out-of-band tracked result costs a send cycle without advancing
        // the JPEG cursor. Allow one bounded scheduling slip, never past 1s.
        if (
          stage === 'TRACKED_ANALYSIS' &&
          this.drainAgeMs !== undefined &&
          this.drainAgeMs !== -Infinity
        )
          this.drainAgeMs = Math.min(MAX_DRAIN_AGE_MS, this.drainAgeMs + MAX_OUT_OF_BAND_SEND_MS);
        return [metadata];
      }
      // Establish a delivered raw frontier before forwarding a summary whose JPEG was evicted.
      if (stage === 'TRACKED_ANALYSIS') this.latest.set(stage, metadata);
    }
    // Keep short bursts in order so a late analysis can still match a delivered JPEG.
    // Under sustained backpressure jump to live instead of draining a growing queue.
    const oldest = this.raw.values().next().value;
    if (!oldest) return undefined;
    const age = now - Date.parse(oldest.capturedAt);
    const shortBurst = this.raw.size <= MAX_BURST_FRAMES && age <= MAX_BURST_AGE_MS;
    // Rescue one contiguous leading frame after a brief stall. A late tracker result
    // can then use its exact JPEG. Never drain an extended backlog at viewer speed.
    const rescueLeading =
      !this.sentLeadingFrame &&
      this.batchEnd === -1n &&
      this.deliveredSequence >= 0n &&
      // A short contiguous batch can also miss the age budget during authorization.
      !shortBurst &&
      this.raw.size >= 3 &&
      this.raw.size <= MAX_RECOVERABLE_BURST &&
      age <= MAX_LEADING_AGE_MS &&
      BigInt(oldest.sequenceNumber) === this.deliveredSequence + 1n;
    // After rescuing the head, keep just one recent runner-up for late tracking.
    // Skip the middle of the burst and resume newest-first under sustained load.
    // At 15 fps a half-second stall can queue eight frames. Rescue only one fresh JPEG.
    // Spend at most one extra send until normal delivery resumes.
    if (shortBurst) this.rescuedTail = false;
    const recoverTail =
      !this.rescuedTail &&
      !this.sentLeadingFrame &&
      this.batchEnd === -1n &&
      this.deliveredSequence >= 0n &&
      this.raw.size > MAX_RECOVERABLE_BURST &&
      this.raw.size <= MAX_TAIL_RESCUE_FRAMES &&
      this.rawSequence - this.deliveredSequence === BigInt(this.raw.size);
    const penultimate =
      recoverTail || (this.sentLeadingFrame && this.raw.size <= MAX_RECOVERABLE_BURST)
        ? this.raw.get(this.rawSequence - 1n)
        : undefined;
    this.sentLeadingFrame = rescueLeading;
    const frame =
      shortBurst || rescueLeading
        ? oldest
        : penultimate && now - Date.parse(penultimate.capturedAt) <= MAX_BURST_AGE_MS
          ? penultimate
          : this.raw.get(this.rawSequence);
    if (!frame) return undefined;
    if (this.raw.size > MAX_RECOVERABLE_BURST) this.rescuedTail = true;
    this.markDelivered(BigInt(frame.sequenceNumber), frame.capturedAt, now);
    return [frame];
  }

  clear(): void {
    this.drainAgeMs = undefined;
    this.deliveredAgeMs = undefined;
    this.drainSlipped = false;
    this.previewSlipped = false;
    this.sentLeadingFrame = false;
    this.rescuedTail = false;
    this.batchEnd = -1n;
    this.raw.clear();
    this.seen.clear();
    this.delivered.clear();
    this.latest.clear();
    this.frontiers.clear();
    this.rawSequence = this.deliveredSequence = -1n;
    this.rawCaptured = undefined;
    this.bytes = 0;
  }

  private markDelivered(sequence: bigint, capturedAt: string, now: number): void {
    this.deliveredSequence = sequence;
    this.deliveredAgeMs = now - Date.parse(capturedAt);
    this.delivered.add(sequence);
    while (this.delivered.size > 64) this.delivered.delete(this.delivered.values().next().value!);
    for (const [seq, frame] of this.raw) {
      if (seq <= sequence) this.remove(seq, frame);
    }
    if (this.raw.size <= 1) {
      this.drainAgeMs = undefined;
      this.drainSlipped = false;
      this.previewSlipped = false;
    }
  }
  private remove(sequence: bigint, frame: CameraMediaFrame): void {
    this.raw.delete(sequence);
    this.bytes -= Buffer.byteLength(frame.imageDataUrl);
  }
  private prune(now: number): void {
    for (const [seq, frame] of this.raw) {
      if (!fresh(frame, now) || this.raw.size > 16 || this.bytes > 2 * 1024 * 1024)
        this.remove(seq, frame);
    }
  }
}
