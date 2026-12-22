import {
  CAMERA_OVERLAY_METADATA_VERSION,
  MAX_CAMERA_MEDIA_FRAME_BYTES,
  MAX_CAMERA_OVERLAY_METADATA_BYTES,
  parseOptInCameraMediaStreamPayload,
  parseOptInOverlayMetadataVersion,
  parseCameraOverlayV2Payload,
  parseCameraOverlayV2Frame,
  parseCameraViewerJsonPayload,
  type CameraPreviewDetection,
  type CameraMediaFrame,
  type CameraMediaStreamPacket,
  type CameraOverlayMetadataFrame,
  type CameraOverlayMetadataVersion,
  type CameraOverlayV2Frame,
} from '@smartsite/contracts/camera-preview';
import { ApiError } from './errors';

export const MAX_CAMERA_STREAM_LINE_BYTES = MAX_CAMERA_MEDIA_FRAME_BYTES; // 262,144 bytes = 256 KB max NDJSON line
export const MAX_CAMERA_OVERLAY_METADATA_LINE_BYTES = MAX_CAMERA_OVERLAY_METADATA_BYTES; // 32,768 bytes = 32 KiB max overlay line
const MAX_RETAINED_RAW_IDENTITIES = 64;
const RFC3339_TIMESTAMP =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?(Z|[+-](\d{2}):(\d{2}))$/;

class StalePacketError extends ApiError {
  constructor(message: string) {
    super('invalid-response', message);
    this.name = 'StalePacketError';
  }
}

export type CameraVideoStreamTransport = 'http' | 'websocket';

export interface CameraPreviewWebSocketLike {
  readonly readyState: number;
  binaryType: string;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: string, listener: (event: unknown) => void): void;
  removeEventListener(type: string, listener: (event: unknown) => void): void;
}

export type CameraPreviewWebSocketFactory = (url: string) => CameraPreviewWebSocketLike;

export interface CameraVideoStreamOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  expectedCameraExternalId?: string;
  now?: () => number;
  /**
   * Transport selection for live camera streams.
   * Defaults to `'http'` for backward compatibility.
   */
  transport?: CameraVideoStreamTransport;
  /** Optional native WebSocket factory injection for deterministic unit tests. */
  webSocketFactory?: CameraPreviewWebSocketFactory;
  /**
   * Explicit opt-in overlay metadata version (`1` or `2`).
   * Omit (`undefined`) to preserve legacy raw-only `media-frame` behavior.
   */
  overlayMetadataVersion?: CameraOverlayMetadataVersion | 2;
  /** Separate callback for validated pixel-free `overlay-metadata` packets when opted in. */
  onOverlayMetadata?: (frame: CameraOverlayMetadataFrame) => void;
  /** Explicit v2 callback; preliminary objects never enter the legacy tracked callback. */
  onOverlayV2Metadata?: (frame: CameraOverlayV2Frame) => void;
}

export interface CameraMediaStreamValidationState {
  currentSessionId: string | null;
  lastSequenceNumber: bigint;
  expectedCameraExternalId?: string | null;
  lastCapturedAtMicros?: bigint | null;
  lastOverlaySequenceNumber?: bigint;
  lastOverlayCapturedAtMicros?: bigint | null;
  rawFrameCapturedAtBySequence?: Map<bigint, bigint>;
  overlayV2Frontiers?: Map<
    CameraOverlayV2Frame['overlayStage'],
    { sequence: bigint; captured: bigint }
  >;
}

export function createCameraMediaStreamValidationState(): CameraMediaStreamValidationState {
  return {
    currentSessionId: null,
    lastSequenceNumber: -1n,
    expectedCameraExternalId: null,
    lastCapturedAtMicros: null,
    lastOverlaySequenceNumber: -1n,
    lastOverlayCapturedAtMicros: null,
    rawFrameCapturedAtBySequence: new Map(),
  };
}

/** Validates explicit opt-in stream options fail-closed before issuing any HTTP request. */
export function resolveStreamOverlayMetadataVersion(
  options?: Pick<
    CameraVideoStreamOptions,
    'overlayMetadataVersion' | 'onOverlayMetadata' | 'onOverlayV2Metadata'
  >,
): CameraOverlayMetadataVersion | 2 | null {
  if (options?.onOverlayMetadata !== undefined && typeof options.onOverlayMetadata !== 'function') {
    throw new TypeError('onOverlayMetadata must be a function when specified.');
  }
  const version = options?.overlayMetadataVersion;
  if (
    options?.onOverlayV2Metadata !== undefined &&
    typeof options.onOverlayV2Metadata !== 'function'
  )
    throw new TypeError('onOverlayV2Metadata must be a function when specified.');
  if (version === undefined) {
    return null;
  }
  if (typeof version !== 'number') {
    throw new RangeError('overlayMetadataVersion must be 1 or 2 when specified.');
  }
  try {
    if (version === 2) return 2;
    return parseOptInOverlayMetadataVersion(version);
  } catch {
    throw new RangeError('overlayMetadataVersion must be 1 or 2 when specified.');
  }
}

function parseTimestampEpoch(
  capturedAt: string,
  label: string,
): { capturedMs: number; epochMicros: bigint } {
  const capturedMs = Date.parse(capturedAt);
  const match = RFC3339_TIMESTAMP.exec(capturedAt);
  if (!Number.isFinite(capturedMs) || !match) {
    throw new ApiError('invalid-response', `${label} has an invalid capturedAt timestamp.`);
  }
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const utc = Date.UTC(year, month - 1, day, hour, minute, second);
  let offsetMinutes = 0;
  const tz = match[8]!;
  if (tz !== 'Z') {
    const tzHours = Number(match[9]);
    const tzMinutes = Number(match[10]);
    offsetMinutes = (tz.startsWith('-') ? -1 : 1) * (tzHours * 60 + tzMinutes);
  }
  const epochMs = BigInt(utc) - BigInt(offsetMinutes) * 60_000n;
  const micros = BigInt((match[7] ?? '').padEnd(6, '0'));
  return { capturedMs, epochMicros: epochMs * 1000n + micros };
}

function validateCommonScopeAndFreshness(
  packet: Pick<CameraMediaFrame | CameraOverlayMetadataFrame, 'cameraExternalId' | 'capturedAt'>,
  state: CameraMediaStreamValidationState,
  label: string,
  options?: {
    expectedCameraExternalId?: string;
    now?: () => number;
  },
): { capturedMs: number; epochMicros: bigint; cameraExternalId: string } {
  const expectedCamera =
    options?.expectedCameraExternalId ?? state.expectedCameraExternalId ?? null;
  if (expectedCamera !== null && packet.cameraExternalId !== expectedCamera) {
    throw new ApiError(
      'invalid-response',
      `Camera external ID mismatch: expected '${expectedCamera}', got '${packet.cameraExternalId}'.`,
    );
  }

  const { capturedMs, epochMicros } = parseTimestampEpoch(packet.capturedAt, label);
  const currentTime = options?.now ? options.now() : Date.now();
  const ageMs = currentTime - capturedMs;
  if (ageMs >= 2000) {
    throw new StalePacketError(`${label} is stale (${ageMs}ms old >= 2000ms limit).`);
  }
  const futureMs = capturedMs - currentTime;
  if (futureMs > 1000) {
    throw new ApiError(
      'invalid-response',
      `${label} timestamp is too far in the future (${futureMs}ms > 1000ms limit).`,
    );
  }
  return {
    capturedMs,
    epochMicros,
    cameraExternalId: expectedCamera ?? packet.cameraExternalId,
  };
}

/**
 * Validates a parsed CameraMediaFrame according to strict client-side streaming constraints:
 * 1. Matches expected camera external ID if provided (or established on this stream).
 * 2. Monotonic sequence within the same stream session; resets session/overlay baselines when sessionId changes.
 * 3. Freshness: frame age must be < 2000ms (age >= 2000ms is rejected) and future timestamps <= 1000ms.
 */
export function validateCameraMediaFrameEnvelope(
  frame: CameraMediaFrame,
  state: CameraMediaStreamValidationState,
  options?: {
    expectedCameraExternalId?: string;
    now?: () => number;
  },
): CameraMediaFrame {
  const { epochMicros, cameraExternalId } = validateCommonScopeAndFreshness(
    frame,
    state,
    'Camera media frame',
    options,
  );

  const seq = BigInt(frame.sequenceNumber);
  const sameSession =
    state.currentSessionId !== null &&
    frame.sessionId.toLowerCase() === state.currentSessionId.toLowerCase();

  if (sameSession) {
    if (seq <= state.lastSequenceNumber) {
      throw new ApiError(
        'invalid-response',
        `Non-monotonic sequence number in session '${frame.sessionId}': received ${seq} <= previous ${state.lastSequenceNumber}.`,
      );
    }
    state.lastSequenceNumber = seq;
    state.lastCapturedAtMicros = epochMicros;
  } else {
    state.currentSessionId = frame.sessionId;
    state.lastSequenceNumber = seq;
    state.lastCapturedAtMicros = epochMicros;
    state.lastOverlaySequenceNumber = -1n;
    state.lastOverlayCapturedAtMicros = null;
    state.rawFrameCapturedAtBySequence = new Map();
    state.overlayV2Frontiers = new Map();
  }

  state.expectedCameraExternalId = cameraExternalId;
  const history = state.rawFrameCapturedAtBySequence ?? new Map<bigint, bigint>();
  state.rawFrameCapturedAtBySequence = history;
  history.set(seq, epochMicros);
  while (history.size > MAX_RETAINED_RAW_IDENTITIES) {
    const oldestKey = history.keys().next().value;
    if (oldestKey === undefined) break;
    history.delete(oldestKey);
  }

  return frame;
}

/**
 * Validates an opt-in pixel-free CameraOverlayMetadataFrame against the active raw stream scope:
 * 1. Enforces identical cameraExternalId and active sessionId (never precedes raw or cross-session).
 * 2. Rejects overlay sequences ahead of latest raw frame, duplicate, or regressing in-session.
 * 3. Rejects stale/future timestamps, timestamps ahead of raw, or mismatched capturedAt for retained raw sequence.
 */
export function validateCameraOverlayMetadataEnvelope<
  T extends CameraOverlayMetadataFrame | CameraOverlayV2Frame,
>(
  metadata: T,
  state: CameraMediaStreamValidationState,
  options?: {
    expectedCameraExternalId?: string;
    now?: () => number;
  },
): T {
  const { epochMicros, cameraExternalId } = validateCommonScopeAndFreshness(
    metadata,
    state,
    'Overlay metadata frame',
    options,
  );

  if (state.currentSessionId === null || state.lastSequenceNumber < 0n) {
    throw new ApiError(
      'invalid-response',
      'Overlay metadata arrived before an active raw stream session.',
    );
  }
  if (metadata.sessionId.toLowerCase() !== state.currentSessionId.toLowerCase()) {
    throw new ApiError(
      'invalid-response',
      `Overlay metadata session mismatch: expected '${state.currentSessionId}', got '${metadata.sessionId}'.`,
    );
  }

  const seq = BigInt(metadata.sequenceNumber);
  if (seq > state.lastSequenceNumber) {
    throw new ApiError(
      'invalid-response',
      `Overlay metadata sequence ${seq} is ahead of raw video stream (${state.lastSequenceNumber}).`,
    );
  }
  const stage = metadata.overlayVersion === 2 ? metadata.overlayStage : undefined;
  const previousStage = stage ? state.overlayV2Frontiers?.get(stage) : undefined;
  if (
    stage === 'PRELIMINARY_OBJECT_PREVIEW' &&
    seq <= (state.overlayV2Frontiers?.get('TRACKED_ANALYSIS')?.sequence ?? -1n)
  ) {
    throw new ApiError(
      'invalid-response',
      'Preliminary metadata cannot downgrade tracked analysis.',
    );
  }
  const lastOverlaySeq = stage
    ? (previousStage?.sequence ?? -1n)
    : (state.lastOverlaySequenceNumber ?? -1n);
  if (seq <= lastOverlaySeq) {
    throw new ApiError(
      'invalid-response',
      `Stale or duplicate overlay metadata sequence in session '${metadata.sessionId}': received ${seq} <= previous ${lastOverlaySeq}.`,
    );
  }

  if (state.lastCapturedAtMicros != null && epochMicros > state.lastCapturedAtMicros) {
    throw new ApiError(
      'invalid-response',
      'Overlay metadata capturedAt is ahead of raw video stream.',
    );
  }
  const previousCaptured = stage ? previousStage?.captured : state.lastOverlayCapturedAtMicros;
  if (previousCaptured != null && epochMicros < previousCaptured) {
    throw new ApiError(
      'invalid-response',
      'Overlay metadata capturedAt regressed behind previous overlay frame.',
    );
  }

  const history = state.rawFrameCapturedAtBySequence;
  if (history) {
    const exactRawMicros = history.get(seq);
    if (exactRawMicros !== undefined && epochMicros !== exactRawMicros) {
      throw new ApiError(
        'invalid-response',
        'Overlay metadata capturedAt does not match raw frame sequence identity.',
      );
    }
    for (const [rawSeq, rawMicros] of history) {
      if (seq > rawSeq && epochMicros < rawMicros) {
        throw new ApiError(
          'invalid-response',
          'Overlay metadata capturedAt regressed relative to an earlier raw frame.',
        );
      }
      if (seq < rawSeq && epochMicros > rawMicros) {
        throw new ApiError(
          'invalid-response',
          'Overlay metadata capturedAt is ahead of a later raw frame.',
        );
      }
    }
  }

  state.expectedCameraExternalId = cameraExternalId;
  if (stage) {
    state.overlayV2Frontiers ??= new Map();
    state.overlayV2Frontiers.set(stage, { sequence: seq, captured: epochMicros });
  } else {
    state.lastOverlaySequenceNumber = seq;
    state.lastOverlayCapturedAtMicros = epochMicros;
  }
  return metadata;
}

type LiveFace = NonNullable<CameraPreviewDetection['liveFace']>;

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function readLiveFace(value: unknown): LiveFace {
  if (
    !record(value) ||
    Object.keys(value).length !== 2 ||
    typeof value.displayName !== 'string' ||
    !value.displayName.trim() ||
    value.displayName.length > 120 ||
    /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u.test(value.displayName) ||
    typeof value.expiresAt !== 'string' ||
    !Number.isFinite(Date.parse(value.expiresAt)) ||
    new Date(value.expiresAt).toISOString() !== value.expiresAt
  )
    throw new Error('Invalid viewer identity metadata.');
  return { displayName: value.displayName, expiresAt: value.expiresAt };
}

// Only the authenticated backend viewer can decorate tracked positions. Validate the
// original bytes first, then apply the unchanged AI packet validator to everything else.
function parseViewerOverlay(bytes: Uint8Array, now: number): CameraOverlayV2Frame {
  const packet = parseCameraViewerJsonPayload(bytes);
  if (!record(packet) || packet.overlayStage !== 'TRACKED_ANALYSIS')
    return parseCameraOverlayV2Frame(packet);
  const entries: { key: 'detections' | 'zoneDetections'; index: number; face: LiveFace }[] = [];
  for (const key of ['detections', 'zoneDetections'] as const) {
    const people: unknown = packet[key];
    if (!Array.isArray(people)) continue;
    people.forEach((person: unknown, index: number) => {
      if (!record(person) || !Object.hasOwn(person, 'liveFace')) return;
      entries.push({ key, index, face: readLiveFace(person.liveFace) });
      delete person.liveFace;
    });
  }
  const validated = parseCameraOverlayV2Frame(packet);
  if (validated.overlayStage !== 'TRACKED_ANALYSIS') return validated;
  const names = new Map<number, string>();
  for (const { key, index, face } of entries) {
    const person = validated[key][index]!;
    const prior = names.get(person.trackId);
    if (prior !== undefined && prior !== face.displayName)
      throw new Error('Inconsistent viewer identity metadata.');
    names.set(person.trackId, face.displayName);
    const ttl = Date.parse(face.expiresAt) - now;
    if (ttl > 0 && ttl <= 3000) person.liveFace = face;
  }
  return validated;
}

function isAsciiHorizontalWhitespace(bytes: Uint8Array): boolean {
  for (let i = 0; i < bytes.byteLength; i++) {
    const b = bytes[i];
    if (b !== 0x20 && b !== 0x09) return false;
  }
  return true;
}

/**
 * Streams and parses an NDJSON response from an incoming ReadableStream of Uint8Array chunks.
 * Handles split multi-byte UTF-8 sequences and lines split across chunk boundaries.
 * Enforces line byte ceilings, canonical contract validation, and opt-in pixel-free overlay gating.
 * Structurally valid, expected-camera expired packets (age >= 2000ms) are discarded without invoking
 * callbacks or advancing stream state; scope, schema, malformed, future, and fresh ordering failures
 * remain fatal.
 * Cancels the reader and cleans up event listeners in finally.
 * Drops incomplete trailing JSON on graceful stream termination (does not publish partial unterminated JSON).
 */
export async function processCameraMediaNdjsonStream(
  bodyStream: ReadableStream<Uint8Array>,
  onFrame: (frame: CameraMediaFrame) => void,
  options?: CameraVideoStreamOptions & { liveFaceRequested?: boolean },
): Promise<void> {
  const optedInVersion = resolveStreamOverlayMetadataVersion(options);
  const parseOptions =
    optedInVersion === CAMERA_OVERLAY_METADATA_VERSION
      ? { overlayVersion: optedInVersion }
      : undefined;

  const reader = bodyStream.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  const validationState = createCameraMediaStreamValidationState();
  const retiredV2Sessions = new Set<string>();

  let lineChunks: Uint8Array[] = [];
  let currentLineBytes = 0;

  const onAbort = () => {
    reader.cancel().catch(() => {});
  };
  options?.signal?.addEventListener('abort', onAbort);

  const flushLine = () => {
    if (options?.signal?.aborted) {
      throw new ApiError('cancelled', 'Stream reading was cancelled.');
    }
    if (currentLineBytes === 0) {
      lineChunks = [];
      return;
    }
    if (currentLineBytes > MAX_CAMERA_STREAM_LINE_BYTES) {
      throw new ApiError(
        'invalid-response',
        `NDJSON line exceeded maximum byte limit of ${MAX_CAMERA_STREAM_LINE_BYTES} bytes (${currentLineBytes} bytes received).`,
      );
    }

    const merged = new Uint8Array(currentLineBytes);
    let offset = 0;
    for (const chunk of lineChunks) {
      merged.set(chunk, offset);
      offset += chunk.byteLength;
    }
    lineChunks = [];
    currentLineBytes = 0;

    // Preserve any leading UTF-8 BOM (0xEF 0xBB 0xBF) so the canonical parser rejects it.
    const lineBytes =
      merged.byteLength > 0 && merged[merged.byteLength - 1] === 0x0d
        ? merged.subarray(0, merged.byteLength - 1)
        : merged;

    if (isAsciiHorizontalWhitespace(lineBytes)) return;

    const packetNow = options?.now ? options.now() : Date.now();
    let packet: CameraMediaStreamPacket | CameraOverlayV2Frame;
    try {
      if (optedInVersion === 2) {
        const shape: unknown = JSON.parse(decoder.decode(lineBytes));
        packet =
          shape !== null &&
          typeof shape === 'object' &&
          'type' in shape &&
          shape.type === 'media-frame'
            ? parseOptInCameraMediaStreamPayload(lineBytes)
            : options?.transport === 'websocket' && options.liveFaceRequested === true
              ? parseViewerOverlay(lineBytes, packetNow)
              : parseCameraOverlayV2Payload(lineBytes);
      } else packet = parseOptInCameraMediaStreamPayload(lineBytes, parseOptions);
    } catch (err) {
      let decoded: string;
      try {
        decoded = decoder.decode(lineBytes);
      } catch {
        throw new ApiError('invalid-response', 'NDJSON stream contained malformed UTF-8 bytes.');
      }
      if (!decoded.startsWith('\uFEFF')) {
        try {
          JSON.parse(decoded);
        } catch {
          throw new ApiError('invalid-response', 'NDJSON stream line is not valid JSON.');
        }
      }
      throw new ApiError(
        'invalid-response',
        err instanceof Error ? err.message : 'Invalid CameraMediaStreamPacket payload.',
      );
    }

    const fixedNow = () => packetNow;

    if (packet.type === 'overlay-metadata') {
      let validatedOverlay: CameraOverlayMetadataFrame | CameraOverlayV2Frame;
      try {
        validatedOverlay = validateCameraOverlayMetadataEnvelope(packet, validationState, {
          expectedCameraExternalId: options?.expectedCameraExternalId,
          now: fixedNow,
        });
      } catch (err) {
        if (err instanceof StalePacketError) return;
        throw err;
      }
      if (!options?.signal?.aborted) {
        if (validatedOverlay.overlayVersion === 2) options?.onOverlayV2Metadata?.(validatedOverlay);
        else options?.onOverlayMetadata?.(validatedOverlay);
      }
      return;
    }

    let sessionToRetire: string | null = null;
    if (optedInVersion === 2) {
      let preflight: { epochMicros: bigint };
      try {
        preflight = validateCommonScopeAndFreshness(packet, validationState, 'Camera media frame', {
          expectedCameraExternalId: options?.expectedCameraExternalId,
          now: fixedNow,
        });
      } catch (err) {
        if (err instanceof StalePacketError) return;
        throw err;
      }
      const incomingSession = packet.sessionId.toLowerCase();
      const currentSession = validationState.currentSessionId?.toLowerCase();
      if (retiredV2Sessions.has(incomingSession)) {
        throw new ApiError('invalid-response', 'Retired camera stream session cannot resume.');
      }
      if (currentSession && incomingSession !== currentSession) {
        if (retiredV2Sessions.size >= 1024)
          throw new ApiError('invalid-response', 'Camera stream session limit exceeded.');
        sessionToRetire = currentSession;
      } else if (
        currentSession &&
        validationState.lastCapturedAtMicros != null &&
        preflight.epochMicros < validationState.lastCapturedAtMicros
      ) {
        throw new ApiError('invalid-response', 'Camera media capture time regressed.');
      }
    }
    let validatedFrame: CameraMediaFrame;
    try {
      validatedFrame = validateCameraMediaFrameEnvelope(packet, validationState, {
        expectedCameraExternalId: options?.expectedCameraExternalId,
        now: fixedNow,
      });
    } catch (err) {
      if (err instanceof StalePacketError) return;
      throw err;
    }
    if (sessionToRetire !== null) {
      retiredV2Sessions.add(sessionToRetire);
    }
    if (!options?.signal?.aborted) {
      onFrame(validatedFrame);
    }
  };

  try {
    if (options?.signal?.aborted) {
      throw new ApiError('cancelled', 'Stream reading was cancelled.');
    }

    while (true) {
      if (options?.signal?.aborted) {
        throw new ApiError('cancelled', 'Stream reading was cancelled.');
      }
      const { done, value } = await reader.read();
      if (done) {
        // Do not publish partial unterminated final JSON if stream ends without trailing \n
        lineChunks = [];
        currentLineBytes = 0;
        break;
      }

      if (!value || value.byteLength === 0) continue;

      let chunkStart = 0;
      for (let i = 0; i < value.byteLength; i++) {
        if (options?.signal?.aborted) {
          throw new ApiError('cancelled', 'Stream reading was cancelled.');
        }
        // 0x0A is LF ('\n')
        if (value[i] === 0x0a) {
          const slice = value.subarray(chunkStart, i);
          if (slice.byteLength > 0) {
            currentLineBytes += slice.byteLength;
            lineChunks.push(slice);
          }
          flushLine();
          chunkStart = i + 1;
        }
      }

      if (chunkStart < value.byteLength) {
        const remaining = value.subarray(chunkStart);
        currentLineBytes += remaining.byteLength;
        if (currentLineBytes > MAX_CAMERA_STREAM_LINE_BYTES) {
          throw new ApiError(
            'invalid-response',
            `NDJSON line exceeded maximum byte limit of ${MAX_CAMERA_STREAM_LINE_BYTES} bytes.`,
          );
        }
        lineChunks.push(remaining);
      }
    }
  } catch (error) {
    if (
      options?.signal?.aborted ||
      (error instanceof DOMException && error.name === 'AbortError')
    ) {
      throw new ApiError('cancelled', 'Stream reading was cancelled.');
    }
    if (error instanceof ApiError) throw error;
    throw new ApiError(
      'network',
      error instanceof Error ? error.message : 'Error reading media stream.',
    );
  } finally {
    options?.signal?.removeEventListener('abort', onAbort);
    try {
      await reader.cancel();
    } catch {
      // no-op
    }
    try {
      reader.releaseLock?.();
    } catch {
      // no-op
    }
  }
}
