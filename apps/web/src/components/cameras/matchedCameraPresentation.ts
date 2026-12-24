import { mediaWidth, mediaHeight, type CameraMediaImage } from './cameraMediaImage';
import type {
  CameraMediaFrame,
  CameraOverlayMetadataFrame,
} from '@smartsite/contracts/camera-preview';
import { areLiveOverlayDimensionsAligned, parseNonNegativeSequence } from './liveOverlayAlignment';

/** Bounded raw decoded frame ring limits to prevent unbounded browser bitmap memory. */
export const MAX_RETAINED_DECODED_FRAMES = 16;
export const MAX_RETAINED_PIXEL_BYTES = 20 * 1024 * 1024;
export const MAX_MATCHED_PRESENTATION_AGE_MS = 2000;
export const TRACKED_HOLD_MS = 200;
// Preserve original pixels for metadata arriving within the existing presentation lifetime.
export const MAX_RETAINED_FRAME_AGE_MS = MAX_MATCHED_PRESENTATION_AGE_MS;
export const MAX_FUTURE_CAPTURE_SKEW_MS = 1000;

/** Renderer-only shape; v2 is validated separately before adapting its display fields. */
export type CameraPresentationOverlay = CameraOverlayMetadataFrame & {
  overlayStage?: 'PRELIMINARY_OBJECT_PREVIEW' | 'TRACKED_ANALYSIS';
};

export interface MatchedCameraPresentation {
  /** Playback budget only for an exact pair, never an approximate overlay. */
  livePairBudgetMs?: number;
  image: CameraMediaImage;
  frame: CameraMediaFrame;
  overlayMetadata: CameraPresentationOverlay;
}

export interface DecodedRawFrameEntry {
  image: CameraMediaImage;
  frame: CameraMediaFrame;
  sequence: bigint;
  capturedMs: number;
  pixelBytes: number;
}

export interface RetainDecodedRawFrameOptions {
  expectedCameraExternalId: string;
  nowMs: number;
  maxFrames?: number;
  maxAgeMs?: number;
  maxPixelBytes?: number;
}

export interface PruneDecodedRawFramesOptions {
  expectedSessionId?: string;
  nowMs: number;
  maxFrames?: number;
  maxAgeMs?: number;
  maxPixelBytes?: number;
}

export interface ExactMatchSelection {
  presentation: MatchedCameraPresentation;
  sequence: bigint;
  capturedMs: number;
}

/** Estimate decoded RGBA bitmap byte size from frame dimensions. */
export function estimateDecodedPixelBytes(width: number, height: number): number {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    return 0;
  }
  return width * height * 4;
}

function isFreshTimestamp(capturedMs: number, nowMs: number, maxAgeMs: number): boolean {
  if (!Number.isFinite(capturedMs) || !Number.isFinite(nowMs)) {
    return false;
  }
  const ageMs = nowMs - capturedMs;
  const futureMs = capturedMs - nowMs;
  return ageMs <= maxAgeMs && futureMs <= MAX_FUTURE_CAPTURE_SKEW_MS;
}

/** Build a validated raw decoded frame entry if bitmap dimensions and lineage hold. */
export function toDecodedRawFrameEntry(
  candidate: { image: CameraMediaImage; frame: CameraMediaFrame },
  expectedCameraExternalId: string,
): DecodedRawFrameEntry | null {
  const { image, frame } = candidate;
  if (
    !expectedCameraExternalId ||
    frame.cameraExternalId !== expectedCameraExternalId ||
    !frame.sessionId
  ) {
    return null;
  }
  if (
    !Number.isInteger(frame.width) ||
    !Number.isInteger(frame.height) ||
    frame.width < 1 ||
    frame.height < 1 ||
    mediaWidth(image) !== frame.width ||
    mediaHeight(image) !== frame.height
  ) {
    return null;
  }
  const sequence = parseNonNegativeSequence(frame.sequenceNumber);
  const capturedMs = Date.parse(frame.capturedAt);
  if (sequence === null || !Number.isFinite(capturedMs)) {
    return null;
  }
  return {
    image,
    frame,
    sequence,
    capturedMs,
    pixelBytes: estimateDecodedPixelBytes(frame.width, frame.height),
  };
}

function trimToFrameAndByteCaps(
  entries: DecodedRawFrameEntry[],
  maxFrames: number,
  maxPixelBytes: number,
): DecodedRawFrameEntry[] {
  let startIndex = 0;
  if (entries.length > maxFrames) {
    startIndex = entries.length - maxFrames;
  }
  const bounded = startIndex > 0 ? entries.slice(startIndex) : entries;
  let totalBytes = 0;
  for (const entry of bounded) {
    totalBytes += entry.pixelBytes;
  }
  let byteTrimIndex = 0;
  while (byteTrimIndex < bounded.length && totalBytes > maxPixelBytes) {
    totalBytes -= bounded[byteTrimIndex]!.pixelBytes;
    byteTrimIndex += 1;
  }
  return byteTrimIndex > 0 ? bounded.slice(byteTrimIndex) : bounded;
}

/** Purge cross-session, expired, or over-capacity raw decoded frames (oldest first). */
export function pruneDecodedRawFrames(
  entries: readonly DecodedRawFrameEntry[],
  options: PruneDecodedRawFramesOptions,
): DecodedRawFrameEntry[] {
  const maxFrames = options.maxFrames ?? MAX_RETAINED_DECODED_FRAMES;
  const maxAgeMs = options.maxAgeMs ?? MAX_RETAINED_FRAME_AGE_MS;
  const maxPixelBytes = options.maxPixelBytes ?? MAX_RETAINED_PIXEL_BYTES;

  if (maxFrames < 1 || maxAgeMs < 0 || maxPixelBytes < 1 || !Number.isFinite(options.nowMs)) {
    return [];
  }

  const kept: DecodedRawFrameEntry[] = [];
  for (const entry of entries) {
    if (options.expectedSessionId && entry.frame.sessionId !== options.expectedSessionId) {
      continue;
    }
    if (!isFreshTimestamp(entry.capturedMs, options.nowMs, maxAgeMs)) {
      continue;
    }
    kept.push(entry);
  }
  return trimToFrameAndByteCaps(kept, maxFrames, maxPixelBytes);
}

/**
 * Retain one decoded raw frame inside the bounded per-session ring buffer.
 * Clears prior sessions automatically and rejects stale, mismatched, oversized, or non-increasing frames.
 */
export function retainDecodedRawFrame(
  entries: readonly DecodedRawFrameEntry[],
  candidate: { image: CameraMediaImage; frame: CameraMediaFrame },
  options: RetainDecodedRawFrameOptions,
): DecodedRawFrameEntry[] {
  const maxFrames = options.maxFrames ?? MAX_RETAINED_DECODED_FRAMES;
  const maxAgeMs = options.maxAgeMs ?? MAX_RETAINED_FRAME_AGE_MS;
  const maxPixelBytes = options.maxPixelBytes ?? MAX_RETAINED_PIXEL_BYTES;

  const entry = toDecodedRawFrameEntry(candidate, options.expectedCameraExternalId);
  if (!entry) {
    return pruneDecodedRawFrames(entries, {
      nowMs: options.nowMs,
      maxFrames,
      maxAgeMs,
      maxPixelBytes,
    });
  }

  const prunedSameSession = pruneDecodedRawFrames(entries, {
    expectedSessionId: entry.frame.sessionId,
    nowMs: options.nowMs,
    maxFrames,
    maxAgeMs,
    maxPixelBytes,
  });

  if (
    entry.pixelBytes > maxPixelBytes ||
    !isFreshTimestamp(entry.capturedMs, options.nowMs, maxAgeMs)
  ) {
    return prunedSameSession;
  }

  const lastEntry = prunedSameSession[prunedSameSession.length - 1];
  if (lastEntry && entry.sequence <= lastEntry.sequence) {
    return prunedSameSession;
  }

  return trimToFrameAndByteCaps([...prunedSameSession, entry], maxFrames, maxPixelBytes);
}

/**
 * Strictly verify that a decoded raw frame and overlay-metadata packet describe the exact same
 * captured camera frame within capture freshness and aspect-alignment bounds.
 */
export function isExactCameraPresentationMatch(
  entry: Pick<DecodedRawFrameEntry, 'image' | 'frame'>,
  overlay: CameraOverlayMetadataFrame,
  expectedCameraExternalId: string,
  nowMs: number,
): boolean {
  const { image, frame } = entry;
  if (
    !expectedCameraExternalId ||
    overlay.sourceKind !== 'LIVE' ||
    overlay.overlayVersion !== 1 ||
    frame.cameraExternalId !== expectedCameraExternalId ||
    overlay.cameraExternalId !== expectedCameraExternalId
  ) {
    return false;
  }
  if (!frame.sessionId || frame.sessionId !== overlay.sessionId) {
    return false;
  }
  if (frame.sequenceNumber !== overlay.sequenceNumber) {
    return false;
  }
  if (parseNonNegativeSequence(frame.sequenceNumber) === null) {
    return false;
  }
  if (!frame.capturedAt || frame.capturedAt !== overlay.capturedAt) {
    return false;
  }
  const capturedMs = Date.parse(frame.capturedAt);
  if (!Number.isFinite(capturedMs) || !Number.isFinite(nowMs)) {
    return false;
  }
  const ageMs = nowMs - capturedMs;
  const futureMs = capturedMs - nowMs;
  if (ageMs >= MAX_MATCHED_PRESENTATION_AGE_MS || futureMs > MAX_FUTURE_CAPTURE_SKEW_MS) {
    return false;
  }
  if (
    !Number.isInteger(frame.width) ||
    !Number.isInteger(frame.height) ||
    frame.width < 1 ||
    frame.height < 1 ||
    mediaWidth(image) !== frame.width ||
    mediaHeight(image) !== frame.height
  ) {
    return false;
  }
  return areLiveOverlayDimensionsAligned(frame.width, frame.height, overlay.width, overlay.height);
}

/**
 * Find the newest exact matching `{ image, frame, overlayMetadata }` pair across buffered
 * decoded raw frames and overlay metadata packets, strictly enforcing monotonic progression.
 * Never performs approximate timestamp matching or box interpolation.
 */
export function findNewestExactMatchedPresentation(
  rawEntries: readonly DecodedRawFrameEntry[],
  overlays: readonly CameraPresentationOverlay[],
  options: {
    expectedCameraExternalId: string;
    nowMs: number;
    expectedSessionId?: string | null;
    previousMatched?: {
      sessionId: string;
      sequence: bigint;
      matchedAt?: number;
      overlayStage?: CameraPresentationOverlay['overlayStage'];
    } | null;
  },
): ExactMatchSelection | null {
  if (!rawEntries.length || !overlays.length || !options.expectedCameraExternalId) {
    return null;
  }

  let best: ExactMatchSelection | null = null;
  for (let i = overlays.length - 1; i >= 0; i--) {
    const overlay = overlays[i];
    if (!overlay) continue;
    if (options.expectedSessionId && overlay.sessionId !== options.expectedSessionId) {
      continue;
    }
    // Hold the exact tracked image and its boxes together across short preliminary gaps.
    const previous = options.previousMatched;
    if (
      previous?.sessionId === overlay.sessionId &&
      previous.overlayStage === 'TRACKED_ANALYSIS' &&
      previous.matchedAt !== undefined &&
      options.nowMs - previous.matchedAt < TRACKED_HOLD_MS &&
      overlay.overlayStage === 'PRELIMINARY_OBJECT_PREVIEW'
    )
      continue;
    const seq = parseNonNegativeSequence(overlay.sequenceNumber);
    if (seq === null) {
      continue;
    }
    if (
      options.previousMatched &&
      overlay.sessionId === options.previousMatched.sessionId &&
      (seq < options.previousMatched.sequence ||
        (seq === options.previousMatched.sequence &&
          !(
            options.previousMatched.overlayStage === 'PRELIMINARY_OBJECT_PREVIEW' &&
            overlay.overlayStage === 'TRACKED_ANALYSIS'
          )))
    ) {
      continue;
    }
    if (
      best &&
      (seq < best.sequence ||
        (seq === best.sequence &&
          !(
            best.presentation.overlayMetadata.overlayStage === 'PRELIMINARY_OBJECT_PREVIEW' &&
            overlay.overlayStage === 'TRACKED_ANALYSIS'
          )))
    ) {
      continue;
    }

    for (let j = rawEntries.length - 1; j >= 0; j--) {
      const rawEntry = rawEntries[j];
      if (!rawEntry) continue;
      if (rawEntry.frame.sessionId !== overlay.sessionId || rawEntry.sequence !== seq) {
        continue;
      }
      if (
        !isExactCameraPresentationMatch(
          rawEntry,
          overlay,
          options.expectedCameraExternalId,
          options.nowMs,
        )
      ) {
        continue;
      }
      best = {
        presentation: {
          image: rawEntry.image,
          frame: rawEntry.frame,
          overlayMetadata: overlay,
        },
        sequence: seq,
        capturedMs: rawEntry.capturedMs,
      };
      break;
    }
  }

  return best;
}
