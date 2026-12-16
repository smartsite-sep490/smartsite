import type { AlignedLiveOverlayPayload } from '../src/components/cameras/liveOverlayAlignment';

import React from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import '../src/i18n';
import { RawCameraMediaCanvas as Canvas } from '../src/components/cameras/RawCameraMediaCanvas';
const original = document.createElement('canvas');
original.width = 640;
original.height = 360;
const ctx = original.getContext('2d')!;
ctx.fillStyle = '#181818';
ctx.fillRect(0, 0, 640, 360);
const img = new Image();
img.src = original.toDataURL('image/jpeg');
await img.decode();
const root = createRoot(document.getElementById('root')!);
document.body.style.margin = '0';
function paint(seq: number, dy: number, lag: number, rawOnly = false) {
  // Final cycle models a 300 ms detector interval with raw video in between.
  const timestamp = 1760000000000 + seq * 80 + (seq === 15 ? 190 : seq === 16 ? 140 : 0);
  const capturedAt = new Date(timestamp).toISOString();
  const frame = {
    cameraExternalId: 'test',
    sessionId: '11111111-1111-4111-8111-111111111111',
    width: 640,
    height: 360,
    capturedAt,
    sequenceNumber: String(seq),
  };
  const overlay: AlignedLiveOverlayPayload = {
    ...frame,
    mode: 'ppe',
    sequenceNumber: String(lag ? seq - 1 : seq),
    capturedAt: new Date(Date.parse(capturedAt) - lag).toISOString(),
    timeDeltaMs: lag,
    syncPrecision: lag ? 'APPROXIMATE' : 'EXACT',
    overlayStage: 'TRACKED_ANALYSIS',
    zoneAnchor: 'BOTTOM_CENTER',
    zonePolygons: [],
    zoneDetections: [],
    detections: [
      {
        trackId: 7,
        eventId: 'REALTIME-ppe-TRACK-7',
        timecode: 'LIVE',
        confidence: 0.95,
        active: true,
        label: 'MISSING HARD HAT',
        cameraExternalId: 'test',
        boundingBox: {
          x1: (100 + seq * 8) / 640,
          x2: (260 + seq * 8) / 640,
          y1: (90 + dy) / 360,
          y2: (270 + dy) / 360,
        },
        ppeStatus: { HARD_HAT: 'MISSING', SAFETY_VEST: 'PRESENT' },
        confirmedMissingItems: ['HARD_HAT'],
        alertState: 'CONFIRMED',
      },
    ],
  };
  flushSync(() =>
    root.render(
      React.createElement(Canvas, {
        image: img,
        frame,
        alignedOverlay: rawOnly ? null : overlay,
        observationMode: 'ppe',
      }),
    ),
  );
  const cv = document.querySelector<HTMLCanvasElement>('#root canvas')!;
  cv.style.width = '100%';
  cv.style.height = 'auto';
  const c = cv.getContext('2d')!;
  const line = (x: number, y: number, w: number, h: number) => {
    const d = c.getImageData(x, y, w, h).data;
    for (let i = 0; i < d.length; i += 4)
      if (d[i]! > 90 || d[i + 1]! > 90 || d[i + 2]! > 90) return i / 4;
    return -1;
  };
  return [line(0, 180, 640, 1), line(160 + seq * 8, 84, 1, 16), document.body.scrollWidth];
}

// Simulate steady horizontal motion with small orthogonal detector noise.
const samples = Array.from({ length: 11 }, (_, i) => paint(i + 1, i === 0 ? 0 : i % 2 ? 2 : -2, 0));
samples.push(paint(12, 0, 250), paint(13, 0, 251), paint(14, 0, 0));
samples.push(paint(15, 0, 0, true), paint(16, 2, 0));
document.body.dataset.samples = JSON.stringify(samples);
