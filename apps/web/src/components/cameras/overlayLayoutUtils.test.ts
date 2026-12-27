import { labelOffsets } from './canvasOverlayPainter';
import { describe, expect, it } from 'vitest';
import {
  computeOverlayLabels,
  doRectanglesIntersect,
  formatPpeCompactLabel,
  resolveDetectionVisualStyle,
  type OverlayDetection,
} from './overlayLayoutUtils';

function createMockDetection(overrides?: Partial<OverlayDetection>): OverlayDetection {
  return {
    trackId: 1,
    confidence: 0.92,
    active: false,
    alertState: 'COMPLIANT',
    label: 'MF04 PPE COMPLIANT',
    timecode: 'LIVE',
    eventId: 'EVENT-1',
    confirmedMissingItems: [],
    ppeStatus: {
      HARD_HAT: 'PRESENT',
      SAFETY_VEST: 'PRESENT',
    },
    boundingBox: {
      x1: 0.2,
      y1: 0.2,
      x2: 0.4,
      y2: 0.6,
    },
    ...overrides,
  };
}

describe('overlayLayoutUtils - Label formatting and neutral semantics', () => {
  it('preserves track and signals an abbreviated long name in a narrow tile', () => {
    const [item] = computeOverlayLabels([createMockDetection()], 'ppe', {
      compactTrack: true,
      canvasWidth: 210,
      canvasHeight: 150,
      measureTextWidth: (text) => text.length * 6,
      liveSuggestions: new Map([[1, 'Gợi ý: Nguyễn Hoàng Minh Anh Thảo Ngọc']]),
    });
    expect(item!.badge!.text).toMatch(/^#1 · Gợi ý: Ng.*….*Ngọc$/);
    expect(item!.badge!.rect.width).toBeLessThanOrEqual(202);
  });
  it('fits suggested names with PPE and keeps track labels readable in a crowd', () => {
    const first = createMockDetection();
    const second = createMockDetection({ trackId: 2 });
    const face = 'Gợi ý: Người thử';
    const options = {
      canvasWidth: 640,
      canvasHeight: 360,
      measureTextWidth: (text: string) => text.length * 6,
      liveSuggestions: new Map([
        [1, face],
        [2, face.repeat(10)],
      ]),
    };
    const [a, b] = computeOverlayLabels([first, second], 'ppe', options);
    expect(a!.badge!.text).toBe('#1 · Mũ & Áo: Có · Gợi ý: Người thử');
    expect(b!.badge!.text).toBe('#2 · Mũ & Áo: Có');
    expect(doRectanglesIntersect(a!.badge!.rect, b!.badge!.rect)).toBe(false);
    const [plain] = computeOverlayLabels(
      [{ ...first, liveFace: { displayName: 'Never render on snapshots' } }],
      'ppe',
      { ...options, liveSuggestions: undefined },
    );
    expect(plain!.badge!.text).toBe('Track #1 · Mũ & Áo: Có');
  });

  it('formats compact neutral label without emojis or false full-safe claims', () => {
    // Both present in frame -> "Mũ & Áo: Có"
    const compliant = createMockDetection({
      alertState: 'COMPLIANT',
      ppeStatus: { HARD_HAT: 'PRESENT', SAFETY_VEST: 'PRESENT' },
    });
    const labelCompliant = formatPpeCompactLabel(compliant);
    expect(labelCompliant.full).toContain('Track #1');
    expect(labelCompliant.full).toContain('Mũ & Áo: Có');
    expect(labelCompliant.full).not.toMatch(/safe|an toàn|complian/i);
    expect(labelCompliant.full).not.toMatch(/[\u{1F300}-\u{1F9FF}]/u); // No emojis
    expect(labelCompliant.short).toBe('#1');

    const enCompliant = formatPpeCompactLabel(compliant, 'en');
    expect(enCompliant.full).toBe('Track #1 · Hard hat & Vest: Present');
    expect(enCompliant.accessibleSummary).toBe(
      'Track #1: Current frame technical evidence records Hard hat and Vest present.',
    );
    const enMissing = formatPpeCompactLabel(
      createMockDetection({
        trackId: 12,
        alertState: 'CONFIRMED',
        confirmedMissingItems: ['SAFETY_VEST'],
        ppeStatus: { HARD_HAT: 'PRESENT', SAFETY_VEST: 'MISSING' },
      }),
      'en',
    );
    expect(enMissing.full).toBe('Track #12 · Missing Vest');
    expect(enMissing.accessibleSummary).toBe(
      'Track #12: Current frame technical evidence: Missing Vest.',
    );
  });

  it('proves alertState COMPLIANT alone is NOT proof both PPE are currently PRESENT', () => {
    // alertState says COMPLIANT, but frame evidence is UNKNOWN
    const deceptiveCompliant = createMockDetection({
      alertState: 'COMPLIANT',
      ppeStatus: { HARD_HAT: 'UNKNOWN', SAFETY_VEST: 'UNKNOWN' },
    });
    const label = formatPpeCompactLabel(deceptiveCompliant);
    expect(label.full).toBe('Track #1 · Chưa rõ');
    expect(label.full).not.toContain('Mũ & Áo: Có');
  });

  it('separates historical confirmed missing items from current UNKNOWN status (never fresh Thiếu)', () => {
    // Confirmed history exists from earlier incident, but current frame is UNKNOWN
    const historicalIncident = createMockDetection({
      trackId: 9,
      confirmedMissingItems: ['HARD_HAT'],
      ppeStatus: { HARD_HAT: 'UNKNOWN', SAFETY_VEST: 'UNKNOWN' },
    });
    const label = formatPpeCompactLabel(historicalIncident);
    // MUST NOT label as fresh "Thiếu"
    expect(label.full).not.toMatch(/Thiếu Mũ/i);
    expect(label.full).toContain('Chưa rõ');
    expect(label.full).toContain('Có cảnh báo kỹ thuật đã xác nhận');
    expect(label.accessibleSummary).not.toMatch(/vi phạm/i);
    expect(label.accessibleSummary).toMatch(/cảnh báo kỹ thuật/i);
  });

  it('regression: active=true is temporal metadata, NOT proof of current missing evidence', () => {
    // active=true but current ppeStatus is UNKNOWN
    const activeUnknown = createMockDetection({
      active: true,
      ppeStatus: { HARD_HAT: 'UNKNOWN', SAFETY_VEST: 'UNKNOWN' },
      confirmedMissingItems: [],
    });
    const labelUnknown = formatPpeCompactLabel(activeUnknown);
    expect(labelUnknown.full).toBe('Track #1 · Chưa rõ');
    expect(labelUnknown.full).not.toContain('Thiếu');

    // active=true and current ppeStatus is both PRESENT
    const activePresent = createMockDetection({
      active: true,
      ppeStatus: { HARD_HAT: 'PRESENT', SAFETY_VEST: 'PRESENT' },
      confirmedMissingItems: [],
    });
    const labelPresent = formatPpeCompactLabel(activePresent);
    expect(labelPresent.full).toBe('Track #1 · Mũ & Áo: Có');
  });

  it('regression: mixed hat historical + vest pending does NOT claim Thiếu Mũ & Áo', () => {
    // Hat is historical confirmed, but current frame is UNKNOWN; Vest is current MISSING but pending
    const mixedDet = createMockDetection({
      trackId: 15,
      confirmedMissingItems: ['HARD_HAT'],
      ppeStatus: { HARD_HAT: 'UNKNOWN', SAFETY_VEST: 'MISSING' },
    });
    const label = formatPpeCompactLabel(mixedDet);

    // MUST NOT claim "Thiếu Mũ & Áo"
    expect(label.full).not.toMatch(/Thiếu Mũ & Áo/i);
    // Vest is pending
    expect(label.full).toContain('Chờ xác nhận (Áo)');
    // Hat is historical note
    expect(label.full).toContain('Cảnh báo cũ: Mũ');
    // Uses technical language, avoids "vi phạm"
    expect(label.accessibleSummary).not.toMatch(/vi phạm/i);
    expect(label.accessibleSummary).toMatch(/bằng chứng kỹ thuật/i);
  });

  it('regression: alertState CONFIRMED does NOT promote a different item pending evidence', () => {
    // AlertState is CONFIRMED (from hat historically), but current vest is MISSING without confirmed status
    const unpromotedDet = createMockDetection({
      trackId: 22,
      alertState: 'CONFIRMED',
      confirmedMissingItems: ['HARD_HAT'],
      ppeStatus: { HARD_HAT: 'PRESENT', SAFETY_VEST: 'MISSING' },
    });
    const label = formatPpeCompactLabel(unpromotedDet);

    // Vest must remain pending, NOT promoted to confirmed missing
    expect(label.full).toContain('Chờ xác nhận (Áo)');
    expect(label.full).toContain('Cảnh báo cũ: Mũ');
    expect(label.full).not.toMatch(/Thiếu Áo/i);
  });

  it('formats confirmed missing items accurately only when current evidence intersects confirmedMissingItems', () => {
    const freshMissing = createMockDetection({
      trackId: 12,
      alertState: 'CONFIRMED',
      confirmedMissingItems: ['HARD_HAT'],
      ppeStatus: { HARD_HAT: 'MISSING', SAFETY_VEST: 'PRESENT' },
    });
    const label = formatPpeCompactLabel(freshMissing);
    expect(label.full).toBe('Track #12 · Thiếu Mũ');
    expect(label.short).toBe('#12');
  });

  it('differentiates UNKNOWN from missing or safe', () => {
    const unknownDet = createMockDetection({
      trackId: 3,
      alertState: 'UNKNOWN',
      ppeStatus: { HARD_HAT: 'UNKNOWN', SAFETY_VEST: 'UNKNOWN' },
    });
    const label = formatPpeCompactLabel(unknownDet);
    expect(label.full).toBe('Track #3 · Chưa rõ');
    expect(label.short).toBe('#3');
  });

  it('differentiates PENDING_CONFIRMATION from confirmed missing', () => {
    const pendingDet = createMockDetection({
      trackId: 4,
      alertState: 'PENDING_CONFIRMATION',
      confirmedMissingItems: [],
      ppeStatus: { HARD_HAT: 'MISSING', SAFETY_VEST: 'PRESENT' },
    });
    const label = formatPpeCompactLabel(pendingDet);
    expect(label.full).toBe('Track #4 · Chờ xác nhận (Mũ)');
  });

  it('uses neutral stone palette and does not claim worker identity', () => {
    const compliant = createMockDetection();
    const styleCompliant = resolveDetectionVisualStyle(compliant, 'ppe');
    // Neutral stone border, dark neutral badge, not bright green
    expect(styleCompliant.boxStroke).toBe('#78716C');
    expect(styleCompliant.badgeBg).toBe('#1C1917');

    const confirmedMissing = createMockDetection({
      alertState: 'CONFIRMED',
      confirmedMissingItems: ['HARD_HAT'],
      ppeStatus: { HARD_HAT: 'MISSING', SAFETY_VEST: 'PRESENT' },
    });
    const styleMissing = resolveDetectionVisualStyle(confirmedMissing, 'ppe');
    expect(styleMissing.boxStroke).toBe('#EA580C');
  });

  it('formats compact neutral label with expanded PPE items when supplied', () => {
    // When GLOVES is supplied and PRESENT along with Mũ and Áo
    const withGloves = createMockDetection({
      ppeStatus: {
        HARD_HAT: 'PRESENT',
        SAFETY_VEST: 'PRESENT',
        GLOVES: 'PRESENT',
      },
    });
    const label = formatPpeCompactLabel(withGloves);
    expect(label.full).toBe('Track #1 · Mũ & Áo & Găng: Có');

    // When BOOTS is supplied and MISSING (confirmed)
    const bootsMissing = createMockDetection({
      trackId: 5,
      confirmedMissingItems: ['BOOTS'],
      ppeStatus: {
        HARD_HAT: 'PRESENT',
        SAFETY_VEST: 'PRESENT',
        BOOTS: 'MISSING',
      },
    });
    const bootsLabel = formatPpeCompactLabel(bootsMissing);
    expect(bootsLabel.full).toBe('Track #5 · Thiếu Ủng');

    // When GLOVES is MISSING (pending) and BOOTS is MISSING (confirmed)
    const mixedExpanded = createMockDetection({
      trackId: 6,
      confirmedMissingItems: ['BOOTS'],
      ppeStatus: {
        HARD_HAT: 'PRESENT',
        SAFETY_VEST: 'PRESENT',
        GLOVES: 'MISSING',
        BOOTS: 'MISSING',
      },
    });
    const mixedLabel = formatPpeCompactLabel(mixedExpanded);
    expect(mixedLabel.full).toBe('Track #6 · Thiếu Ủng · Chờ Găng');

    // When an optional item is absent, it must NOT appear in the label
    const absentOptional = createMockDetection({
      ppeStatus: {
        HARD_HAT: 'PRESENT',
        SAFETY_VEST: 'PRESENT',
      },
    });
    const absentLabel = formatPpeCompactLabel(absentOptional);
    expect(absentLabel.full).toBe('Track #1 · Mũ & Áo: Có');
    expect(absentLabel.full).not.toMatch(/Găng|Ủng|Kính/);
  });

  it('applies neutral style to UNKNOWN expanded PPE without latching warning colors', () => {
    const unknownExpanded = createMockDetection({
      trackId: 7,
      ppeStatus: {
        HARD_HAT: 'PRESENT',
        SAFETY_VEST: 'PRESENT',
        GLOVES: 'UNKNOWN',
        BOOTS: 'UNKNOWN',
      },
    });
    const style = resolveDetectionVisualStyle(unknownExpanded, 'ppe');
    expect(style.boxStroke).toBe('#78716C');
    expect(style.badgeBg).toBe('#1C1917');
  });

  it('applies amber warning to pending expanded PPE missing items', () => {
    const pendingExpanded = createMockDetection({
      trackId: 8,
      confirmedMissingItems: [],
      ppeStatus: {
        HARD_HAT: 'PRESENT',
        SAFETY_VEST: 'PRESENT',
        GLOVES: 'MISSING',
      },
    });
    const style = resolveDetectionVisualStyle(pendingExpanded, 'ppe');
    expect(style.boxStroke).toBe('#D97706'); // Muted Amber
  });

  it('separates historical confirmed missing extended items from current UNKNOWN status (never fresh Thiếu)', () => {
    // Gloves has confirmed missing history, but current frame evidence is UNKNOWN
    const historicalGloves = createMockDetection({
      trackId: 19,
      confirmedMissingItems: ['GLOVES'],
      ppeStatus: {
        HARD_HAT: 'PRESENT',
        SAFETY_VEST: 'PRESENT',
        GLOVES: 'UNKNOWN',
      },
    });
    const label = formatPpeCompactLabel(historicalGloves);
    // MUST NOT label as fresh "Thiếu Găng"
    expect(label.full).not.toMatch(/Thiếu Găng/i);
    expect(label.full).toContain('Mũ & Áo: Có');
    expect(label.full).toContain('Có cảnh báo kỹ thuật đã xác nhận');
    expect(label.accessibleSummary).not.toMatch(/vi phạm/i);
    expect(label.accessibleSummary).toMatch(/cảnh báo kỹ thuật/i);
  });

  it('maps GOGGLES to Kính in compact label and accessibleSummary', () => {
    const gogglesDet = createMockDetection({
      trackId: 11,
      confirmedMissingItems: ['GOGGLES'],
      ppeStatus: { HARD_HAT: 'PRESENT', SAFETY_VEST: 'PRESENT', GOGGLES: 'MISSING' },
    });
    const label = formatPpeCompactLabel(gogglesDet);
    expect(label.full).toBe('Track #11 · Thiếu Kính');
    expect(label.accessibleSummary).toBe(
      'Track #11: Bằng chứng kỹ thuật khung hình hiện tại: Thiếu Kính.',
    );
  });
});

describe('overlayLayoutUtils - Deterministic Placement & Collision Avoidance', () => {
  const dummyMeasure = (text: string): number => text.length * 8;

  it.each(['ppe', 'zone'] as const)(
    'keeps the %s label below the last remaining person when an obstruction exits',
    (mode) => {
      const person = createMockDetection();
      const obstruction = createMockDetection({
        trackId: 2,
        boundingBox: { x1: 0.12, x2: 0.5, y1: 0, y2: 0.2 },
      });
      const options = { canvasWidth: 640, canvasHeight: 400, measureTextWidth: dummyMeasure };
      const [first] = computeOverlayLabels([person, obstruction], mode, options);
      const prior = first!.badge!.rect;
      expect(prior.top).toBeGreaterThan(first!.boxPx.bottom);
      const [remaining] = computeOverlayLabels([person], mode, {
        ...options,
        previousOffsets: new Map([
          [
            1,
            {
              x: prior.left - first!.boxPx.left,
              y: prior.top - first!.boxPx.top,
              width: prior.width,
            },
          ],
        ]),
      });
      expect(remaining!.badge!.rect.top).toBe(prior.top);
      expect(remaining!.badge!.isShort).toBe(false);
    },
  );

  it('keeps the previous clear vertical gap when the tracked PPE warning changes', () => {
    const person = createMockDetection({
      alertState: 'CONFIRMED',
      confirmedMissingItems: ['HARD_HAT'],
      ppeStatus: { HARD_HAT: 'MISSING', SAFETY_VEST: 'PRESENT' },
    });
    const neighbour = createMockDetection({
      trackId: 2,
      boundingBox: { x1: 0.65, x2: 0.85, y1: 0.2, y2: 0.6 },
    });
    const [placed] = computeOverlayLabels([person, neighbour], 'ppe', {
      canvasWidth: 640,
      canvasHeight: 400,
      measureTextWidth: dummyMeasure,
      previousOffsets: new Map([[1, { x: 0, y: -33, width: 28 }]]),
    });
    expect(placed!.badge!.text).toContain('Thiếu Mũ');
    expect(placed!.badge!.rect.top).toBe(placed!.boxPx.top - 33);
  });

  it.each([8, 28])('retains a clear bottom corner after %i px vertical growth', (growth) => {
    const subject = createMockDetection();
    const neighbour = createMockDetection({
      trackId: 2,
      boundingBox: { x1: 0.65, x2: 0.85, y1: 0.2, y2: 0.6 },
    });
    // The previous bottom-right corner stays closer than either top corner.
    const [target] = computeOverlayLabels([subject, neighbour], 'ppe', {
      canvasWidth: 640,
      canvasHeight: 400,
      measureTextWidth: dummyMeasure,
      compactTrack: true,
      previousOffsets: new Map([[1, { x: 92, y: 164 - growth, width: 28 }]]),
    });
    expect(target?.badge?.slot).toBe('bottom-right-outside');
  });

  it('keeps a side label attached without sliding when the bottom of a track changes', () => {
    const [target] = computeOverlayLabels(
      [
        createMockDetection(),
        createMockDetection({ trackId: 2, boundingBox: { x1: 0.7, x2: 0.9, y1: 0.2, y2: 0.6 } }),
      ],
      'ppe',
      {
        canvasWidth: 640,
        canvasHeight: 400,
        measureTextWidth: dummyMeasure,
        compactTrack: true,
        previousOffsets: new Map([[1, { x: -32, y: 61, width: 28 }]]),
      },
    );
    expect(target?.badge?.rect).toMatchObject({ left: 96, top: 141 });
  });

  it('keeps an isolated label below its person while a distant group needs a fresh layout', () => {
    const boxes = [
      [20, 60, 70, 160],
      [238, 42, 310, 148],
      [273, 63, 323, 209],
      [273, 35, 334, 189],
      [267, 48, 315, 162],
    ] as const;
    const placed = computeOverlayLabels(
      boxes.map(([left, top, right, bottom], i) =>
        createMockDetection({
          trackId: i + 1,
          boundingBox: { x1: left / 400, y1: top / 240, x2: right / 400, y2: bottom / 240 },
        }),
      ),
      'ppe',
      {
        canvasWidth: 400,
        canvasHeight: 240,
        measureTextWidth: () => 16,
        compactTrack: true,
        previousOffsets: new Map(
          boxes.map(
            ([, top, , bottom], i) => [i + 1, { x: 0, y: bottom - top + 4, width: 28 }] as const,
          ),
        ),
      },
    );
    expect(placed.every((item) => item.badge)).toBe(true);
    expect(placed[0]!.badge?.rect.top).toBe(164);
  });
  it('avoids a vertical flip when a neighbour slightly crowds a side badge', () => {
    const [target] = computeOverlayLabels(
      [
        createMockDetection({
          trackId: 1,
          boundingBox: { x1: 133 / 768, y1: 167 / 576, x2: 165 / 768, y2: 236 / 576 },
        }),
        createMockDetection({
          trackId: 2,
          boundingBox: { x1: 114 / 768, y1: 141 / 576, x2: 135 / 768, y2: 210 / 576 },
        }),
      ],
      'ppe',
      {
        canvasWidth: 768,
        canvasHeight: 576,
        compactTrack: true,
        measureTextWidth: () => 25,
        previousOffsets: new Map([[1, { x: -55, y: 0, width: 37 }]]),
      },
    );
    expect(target?.badge?.rect).toMatchObject({ left: 69, top: 167 });
  });

  it('slides a full side badge just above a neighbour instead of flipping across the person', () => {
    const [target] = computeOverlayLabels(
      [
        createMockDetection({ boundingBox: { x1: 0.3, x2: 0.4, y1: 0.25, y2: 0.625 } }),
        createMockDetection({
          trackId: 2,
          boundingBox: { x1: 0.48, x2: 0.56, y1: 0.45, y2: 0.65 },
        }),
      ],
      'ppe',
      {
        canvasWidth: 600,
        canvasHeight: 400,
        measureTextWidth: (text) => (text.length > 3 ? 84 : 16),
        previousOffsets: new Map([[1, { x: 64, y: 70, width: 96 }]]),
      },
    );
    expect(target?.badge?.rect.left).toBe(244);
    expect(target?.badge?.rect.top).toBe(160);
    expect(target?.badge?.rect.width).toBe(96);
    expect(target!.badge!.rect.top + target!.badge!.rect.height).toBeLessThan(180);
  });
  it('keeps a wide badge on the closest free edge when the tracked box narrows', () => {
    const [target] = computeOverlayLabels(
      [
        createMockDetection(),
        createMockDetection({
          trackId: 2,
          boundingBox: { x1: 0.75, x2: 0.85, y1: 0.12, y2: 0.44 },
        }),
      ],
      'ppe',
      {
        canvasWidth: 640,
        canvasHeight: 400,
        measureTextWidth: (text) => (text.length > 3 ? 84 : 16),
        previousOffsets: new Map([[1, { x: 200, y: 164, width: 96 }]]),
      },
    );
    expect(target?.badge?.rect.top).toBe(244);
  });
  it('uses the clear gap above the same person without shortening or flipping the PPE label', () => {
    const people = (
      [
        [1, 155, 112, 185, 235],
        [2, 40, 100, 166, 215],
        [3, 174, 100, 310, 215],
      ] as const
    ).map(([trackId, left, top, right, bottom]) =>
      createMockDetection({
        trackId,
        boundingBox: { x1: left / 360, x2: right / 360, y1: top / 320, y2: bottom / 320 },
      }),
    );
    const [first] = computeOverlayLabels(people, 'ppe', {
      canvasWidth: 360,
      canvasHeight: 320,
      measureTextWidth: (text) => (text.length > 3 ? 84 : 16),
      previousOffsets: new Map([[1, { x: -33, y: -33, width: 96 }]]),
    });
    expect(first?.badge?.isShort).toBe(false);
    expect(first?.badge?.rect).toMatchObject({ left: 122, top: 79, width: 96 });
    expect(first?.badge?.leader?.x).toBe(170);
  });
  it('keeps compact labels above a distant person when both shoulders are blocked', () => {
    const people = (
      [
        [1, 155, 112, 185, 137],
        [2, 40, 100, 166, 125],
        [3, 174, 100, 310, 125],
      ] as const
    ).map(([trackId, left, top, right, bottom]) =>
      createMockDetection({
        trackId,
        boundingBox: { x1: left / 360, x2: right / 360, y1: top / 320, y2: bottom / 320 },
      }),
    );
    const [first] = computeOverlayLabels(people, 'ppe', {
      compactTrack: true,
      canvasWidth: 360,
      canvasHeight: 320,
      measureTextWidth: (text) => (text.length > 3 ? 84 : 16),
      previousOffsets: new Map([[1, { x: 1, y: -33, width: 28 }]]),
    });
    expect(first?.badge?.isShort).toBe(false);
    expect(first?.badge?.rect).toMatchObject({ left: 156, top: 79, width: 28 });
    expect(first?.badge?.leader?.x).toBe(170);
  });
  it.each([28, 96])(
    'stays beside the person when unclear text would flip (prior width %i)',
    (width) => {
      const people = [
        createMockDetection({
          active: true,
          alertState: 'UNKNOWN',
          ppeStatus: { HARD_HAT: 'UNKNOWN', SAFETY_VEST: 'UNKNOWN' },
          boundingBox: { x1: 0.35, x2: 0.55, y1: 0.4, y2: 0.7 },
        }),
        createMockDetection({ trackId: 2, boundingBox: { x1: 0.64, x2: 0.9, y1: 0.1, y2: 0.99 } }),
        createMockDetection({
          trackId: 3,
          boundingBox: { x1: 0.45, x2: 0.58, y1: 0.05, y2: 0.39 },
        }),
        createMockDetection({
          trackId: 4,
          boundingBox: { x1: 0.45, x2: 0.58, y1: 0.71, y2: 0.99 },
        }),
      ];
      const opts = {
        canvasWidth: 400,
        canvasHeight: 400,
        measureTextWidth: (text: string) => (text.length > 3 ? 84 : 16),
        previousOffsets: new Map([[1, { x: 84, y: 30, width }]]),
      };
      const badge = () => computeOverlayLabels(people, 'ppe', opts)[0]?.badge;
      expect(badge()?.rect).toMatchObject({ left: expect.closeTo(224), top: 190, width: 28 });
      people[0]!.ppeStatus.HARD_HAT = 'MISSING';
      expect(badge()?.isShort).toBe(false);
    },
  );
  it('keeps a clear side ID when unknown text would move up to the head', () => {
    const people = [
      createMockDetection({
        active: true,
        alertState: 'UNKNOWN',
        ppeStatus: { HARD_HAT: 'UNKNOWN', SAFETY_VEST: 'UNKNOWN' },
        boundingBox: { x1: 0.35, x2: 0.5, y1: 0.4, y2: 0.7 },
      }),
      createMockDetection({ trackId: 2, boundingBox: { x1: 0.59, x2: 0.9, y1: 0.4, y2: 0.99 } }),
    ];
    const opts = {
      canvasWidth: 400,
      canvasHeight: 400,
      measureTextWidth: (text: string) => (text.length > 3 ? 84 : 16),
      previousOffsets: new Map([[1, { x: 64, y: 60, width: 28 }]]),
    };
    const badge = () => computeOverlayLabels(people, 'ppe', opts)[0]?.badge;
    expect(badge()?.rect).toMatchObject({ left: 204, top: 220, width: 28 });
    people[0]!.ppeStatus.HARD_HAT = 'MISSING';
    expect(badge()?.isShort).toBe(false);
  });

  it('routes a short ID through the only clear shoulder without touching a neighbour', () => {
    const people = [
      createMockDetection({ boundingBox: { x1: 0.3, x2: 0.55, y1: 0.5, y2: 0.95 } }),
      createMockDetection({ trackId: 2, boundingBox: { x1: 0.05, x2: 0.3, y1: 0.42, y2: 0.99 } }),
      createMockDetection({ trackId: 3, boundingBox: { x1: 0.3175, x2: 0.9, y1: 0.42, y2: 0.99 } }),
    ];
    const [target] = computeOverlayLabels(people, 'ppe', {
      canvasWidth: 400,
      canvasHeight: 400,
      measureTextWidth: dummyMeasure,
      compactTrack: true,
    });
    expect(target?.badge?.leader?.x).toBeCloseTo(124);
  });

  it('routes a short ID through the narrow interior gap without touching a neighbour', () => {
    const people = [
      createMockDetection({ boundingBox: { x1: 0.3, x2: 0.55, y1: 0.5, y2: 0.95 } }),
      createMockDetection({ trackId: 2, boundingBox: { x1: 0.05, x2: 0.395, y1: 0.42, y2: 0.99 } }),
      createMockDetection({ trackId: 3, boundingBox: { x1: 0.41, x2: 0.9, y1: 0.42, y2: 0.99 } }),
    ];
    const [target] = computeOverlayLabels(people, 'ppe', {
      canvasWidth: 400,
      canvasHeight: 400,
      measureTextWidth: dummyMeasure,
      compactTrack: true,
    });
    expect(target?.badge?.leader?.x).toBeGreaterThanOrEqual(160);
    expect(target?.badge?.leader?.x).toBeLessThanOrEqual(162);
  });

  it.each([28, 96])(
    'keeps an unclear ID near the previous %i px label but expands new PPE warnings',
    (width) => {
      const people = [
        createMockDetection({
          active: true,
          alertState: 'UNKNOWN',
          ppeStatus: { HARD_HAT: 'UNKNOWN', SAFETY_VEST: 'UNKNOWN' },
          boundingBox: { x1: 0.45, x2: 0.55, y1: 0.4, y2: 0.7 },
        }),
        createMockDetection({ trackId: 2, boundingBox: { x1: 0.1, x2: 0.44, y1: 0.1, y2: 0.67 } }),
        createMockDetection({ trackId: 3, boundingBox: { x1: 0.56, x2: 0.9, y1: 0.1, y2: 0.67 } }),
      ];
      const opts = {
        canvasWidth: 400,
        canvasHeight: 400,
        measureTextWidth: (text: string) => (text.length > 3 ? 84 : 16),
        previousOffsets: new Map([[1, { x: 6, y: -22, width }]]),
      };
      const badge = () => computeOverlayLabels(people, 'ppe', opts)[0]?.badge;
      expect(badge()?.rect).toMatchObject({ left: 186, top: 138, width: 28 });
      people[0]!.ppeStatus.HARD_HAT = 'MISSING';
      expect(badge()?.isShort).toBe(false);
      expect(badge()?.text).toContain('Chờ xác nhận');
    },
  );
  it.each([
    { x: -33, y: -33, width: 96 },
    { x: 1, y: -66, width: 28 },
  ])('uses a clear nearby leader instead of displacing a $width px badge', (prior) => {
    const people = (
      [
        [1, 155, 112, 185, 235],
        [2, 40, 98, 152, 302],
        [3, 188, 98, 310, 302],
      ] as const
    ).map(([trackId, left, top, right, bottom]) =>
      createMockDetection({
        ...(trackId === 1 && prior.width === 28
          ? {
              alertState: 'CONFIRMED' as const,
              confirmedMissingItems: ['HARD_HAT' as const],
              ppeStatus: { HARD_HAT: 'MISSING' as const, SAFETY_VEST: 'PRESENT' as const },
            }
          : {}),
        trackId,
        boundingBox: { x1: left / 360, x2: right / 360, y1: top / 320, y2: bottom / 320 },
      }),
    );
    const [first] = computeOverlayLabels(people, 'ppe', {
      canvasWidth: 360,
      canvasHeight: 320,
      measureTextWidth: (text) => (text.length > 3 ? 84 : 16),
      previousOffsets: new Map([[1, prior]]),
    });
    expect(first?.badge?.isShort).toBe(false);
    if (prior.width === 28) expect(first?.badge?.text).toContain('Thiếu Mũ');
    expect(first?.badge?.rect).toMatchObject({ top: prior.width === 96 ? 73.5 : 46, width: 96 });
    expect(Math.abs(first!.badge!.rect.left - 155 - prior.x)).toBeLessThan(6);
    if (prior.width === 96) expect(first?.badge?.rect.left).toBe(122);
    expect(first?.badge?.leader?.x).toBeCloseTo(prior.width === 96 ? 170 : 176);
  });
  it('does not shift a compact ID merely to expand unknown text by a few pixels', () => {
    const [target] = computeOverlayLabels(
      [
        createMockDetection({
          alertState: 'UNKNOWN',
          ppeStatus: { HARD_HAT: 'UNKNOWN', SAFETY_VEST: 'UNKNOWN' },
        }),
        createMockDetection({
          trackId: 2,
          boundingBox: { x1: 0.7, x2: 0.85, y1: 0.1, y2: 0.6 },
        }),
      ],
      'ppe',
      {
        canvasWidth: 640,
        canvasHeight: 400,
        measureTextWidth: (text) => (text.length > 3 ? 84 : 16),
        previousOffsets: new Map([[1, { x: 10, y: -22, width: 28 }]]),
      },
    );
    expect(target?.badge?.rect).toMatchObject({ left: 138, top: 58, width: 28 });
  });
  it('preserves the anchor of a shrinking PPE label on a clear horizontal edge', () => {
    for (const y of [-22, 164]) {
      const [target] = computeOverlayLabels(
        [
          createMockDetection(),
          createMockDetection({
            trackId: 2,
            boundingBox: { x1: 0.7, x2: 0.85, y1: 0.1, y2: 0.6 },
          }),
        ],
        'ppe',
        {
          canvasWidth: 640,
          canvasHeight: 400,
          measureTextWidth: (text) => (text.length > 3 ? 84 : 16),
          previousOffsets: new Map([[1, { x: 42, y, width: 120 }]]),
        },
      );
      expect(target?.badge?.rect).toMatchObject({ left: 170, top: 80 + y, width: 96 });
      expect(target?.badge?.isShort).toBe(false);
    }
  });

  it.each([-22, 164])('keeps the same attachment as a warning grows at offset %i', (y) => {
    const person = createMockDetection({
      alertState: 'CONFIRMED',
      ppeStatus: { HARD_HAT: 'MISSING', SAFETY_VEST: 'UNKNOWN' },
      confirmedMissingItems: ['HARD_HAT'],
    });
    const [target] = computeOverlayLabels(
      [
        person,
        createMockDetection({ trackId: 2, boundingBox: { x1: 0.7, x2: 0.8, y1: 0.2, y2: 0.6 } }),
      ],
      'ppe',
      {
        canvasWidth: 640,
        canvasHeight: 400,
        measureTextWidth: (text) => (text.length > 3 ? 84 : 16),
        previousOffsets: new Map([[1, { x: 62, y, width: 28 }]]),
      },
    );
    expect(target?.badge?.rect).toMatchObject({ left: 190, top: 80 + y, width: 96 });
    expect(target?.badge?.text).toContain('Thiếu');
  });

  it('retains a compact uncertain ID when moving neighbours briefly free up space', () => {
    const person = createMockDetection({
      alertState: 'UNKNOWN',
      ppeStatus: { HARD_HAT: 'UNKNOWN', SAFETY_VEST: 'UNKNOWN' },
    });
    const neighbour = createMockDetection({
      trackId: 2,
      boundingBox: { x1: 0.7, x2: 0.85, y1: 0.1, y2: 0.6 },
    });
    const options = {
      canvasWidth: 640,
      canvasHeight: 400,
      measureTextWidth: (text: string) => (text.length > 3 ? 84 : 16),
      previousOffsets: new Map([[1, { x: 0, y: -22, width: 28 }]]),
    };
    const [uncertain] = computeOverlayLabels([person, neighbour], 'ppe', options);
    expect(uncertain?.badge?.text).toBe('#1');
    expect(uncertain?.accessibleSummary).toContain('Track #1');
    expect(computeOverlayLabels([person], 'ppe', options)[0]?.badge?.text).toContain('Chưa rõ');
    const warning = createMockDetection({
      alertState: 'CONFIRMED',
      ppeStatus: { HARD_HAT: 'MISSING', SAFETY_VEST: 'UNKNOWN' },
      confirmedMissingItems: ['HARD_HAT'],
    });
    const [, confirmed] = computeOverlayLabels([neighbour, warning], 'ppe', options);
    expect(confirmed?.badge?.text).toBe('#1 · Thiếu Mũ');
    expect(confirmed?.badge?.rect.left).toBe(128);
    expect(confirmed?.accessibleSummary).toContain('Track #1');
  });

  it('uses the space saved by dropping the Track prefix to show the missing item in a crowd', () => {
    const warning = createMockDetection({
      boundingBox: { x1: 0.1, x2: 0.45, y1: 0.2, y2: 0.4 },
      alertState: 'CONFIRMED',
      ppeStatus: { HARD_HAT: 'MISSING', SAFETY_VEST: 'UNKNOWN' },
      confirmedMissingItems: ['HARD_HAT'],
    });
    const [item] = computeOverlayLabels(
      [
        warning,
        createMockDetection({
          trackId: 2,
          boundingBox: { x1: 0.6, x2: 0.9, y1: 0.6, y2: 0.9 },
        }),
      ],
      'ppe',
      { canvasWidth: 132, canvasHeight: 400, measureTextWidth: (s) => s.length * 8 },
    );
    expect(item?.badge?.text).toBe('#1 · Thiếu Mũ');
    expect(item?.badge?.isShort).toBe(false);
    expect(item?.accessibleSummary).toContain('Thiếu Mũ');
  });

  it('does not flip a neutral ID below a person when restoring other crowded badges', () => {
    const crowd = [
      [0.5, 0.25],
      [0.1, 0.25],
      [0.2, 0.05],
      [0.1, 0.27],
    ] as const;
    const detections = crowd.map(([x1, y1], index) =>
      createMockDetection({
        trackId: index + 1,
        alertState: 'UNKNOWN',
        ppeStatus: { HARD_HAT: 'UNKNOWN', SAFETY_VEST: 'UNKNOWN' },
        boundingBox: { x1, y1, x2: x1 + 0.4, y2: y1 + 0.4 },
      }),
    );
    for (const input of [detections, [...detections].reverse()]) {
      const overlays = computeOverlayLabels(input, 'ppe', {
        canvasWidth: 200,
        canvasHeight: 200,
        measureTextWidth: (text) => (text.length > 3 ? 80 : 16),
        previousOffsets: new Map([[1, { x: 0, y: -22, width: 28 }]]),
      });
      expect(overlays.every((item) => item.badge)).toBe(true);
      const subject = overlays.find((item) => item.trackId === 1)!;
      expect(subject.badge?.rect.top).toBe(28);
      expect(subject.badge?.text).toBe('#1');
      expect(subject.accessibleSummary).toContain('Chưa đủ bằng chứng');
    }
  });

  it('does not let an existing uncertain badge displace a new confirmed PPE warning', () => {
    const warning = createMockDetection({
      boundingBox: { x1: 110 / 208, x2: 204 / 208, y1: 0.26, y2: 1 },
      alertState: 'CONFIRMED',
      ppeStatus: { HARD_HAT: 'MISSING', SAFETY_VEST: 'PRESENT' },
      confirmedMissingItems: ['HARD_HAT'],
    });
    const neutral = createMockDetection({
      trackId: 2,
      boundingBox: { x1: 4 / 208, x2: 100 / 208, y1: 0.26, y2: 1 },
      alertState: 'UNKNOWN',
      ppeStatus: { HARD_HAT: 'UNKNOWN', SAFETY_VEST: 'UNKNOWN' },
    });
    for (const input of [
      [warning, neutral],
      [neutral, warning],
    ]) {
      const items = computeOverlayLabels(input, 'ppe', {
        canvasWidth: 208,
        canvasHeight: 100,
        paddingX: 4,
        measureTextWidth: (text) => text.length * 8,
        previousOffsets: new Map([[2, { x: 0, y: -22, width: 156 }]]),
      });
      expect(items.find((item) => item.trackId === 1)?.badge?.text).toBe('#1 · Thiếu Mũ');
      expect(items.find((item) => item.trackId === 2)?.badge).toBeTruthy();
    }
  });

  it('does not replace a full warning with a number to squeeze in an extra neutral ID', () => {
    const crowd = [
      [0.15, 0.1],
      [0.05, 0.5],
      [0.55, 0.05],
    ] as const;
    const input = crowd.map(([x1, y1], i) =>
      createMockDetection({
        trackId: i + 1,
        boundingBox: { x1, y1, x2: x1 + 0.4, y2: y1 + 0.4 },
        alertState: i === 0 ? 'CONFIRMED' : 'UNKNOWN',
        confirmedMissingItems: i === 0 ? ['HARD_HAT'] : [],
        ppeStatus: { HARD_HAT: i === 0 ? 'MISSING' : 'UNKNOWN', SAFETY_VEST: 'UNKNOWN' },
      }),
    );
    const items = computeOverlayLabels(input, 'ppe', {
      canvasWidth: 200,
      canvasHeight: 200,
      measureTextWidth: (text) => (text.length > 3 ? 80 : 16),
      previousOffsets: new Map([[1, { x: 48, y: -22, width: 92 }]]),
    });
    expect(items[0]?.badge?.text).toBe('#1 · Thiếu Mũ');
    expect(items.every((item) => item.accessibleSummary.includes('#' + item.trackId))).toBe(true);
    expect(items).toHaveLength(3);
  });

  it('keeps the bottom edge as a PPE status change widens the full label', () => {
    const [target] = computeOverlayLabels(
      [
        createMockDetection(),
        createMockDetection({
          trackId: 2,
          boundingBox: { x1: 0.7, x2: 0.85, y1: 0.1, y2: 0.6 },
        }),
      ],
      'ppe',
      {
        canvasWidth: 640,
        canvasHeight: 400,
        measureTextWidth: (text) => (text.length > 3 ? 84 : 16),
        previousOffsets: new Map([[1, { x: 0, y: 164, width: 84 }]]),
      },
    );
    expect(target?.badge?.rect).toMatchObject({ left: 128, top: 244, width: 96 });
    expect(target?.badge?.isShort).toBe(false);
  });

  it('fits the previous compact ID into an exact stroke-width gap instead of flipping edges', () => {
    const [target] = computeOverlayLabels(
      [
        createMockDetection(),
        createMockDetection({
          trackId: 2,
          boundingBox: { x1: 0.1, x2: 136 / 640, y1: 0.04, y2: 0.18 },
        }),
        createMockDetection({
          trackId: 3,
          boundingBox: { x1: 168 / 640, x2: 0.5, y1: 0.04, y2: 0.18 },
        }),
      ],
      'ppe',
      {
        canvasWidth: 640,
        canvasHeight: 400,
        measureTextWidth: () => 16,
        compactTrack: true,
        previousOffsets: new Map([[1, { x: 0, y: -22, width: 28 }]]),
      },
    );
    expect(target?.badge?.rect).toMatchObject({ left: 138, top: 58, width: 28 });
  });

  it('uses a narrow shoulder gap when a pending label expands from a short ID', () => {
    const [target] = computeOverlayLabels(
      [
        createMockDetection({
          alertState: 'PENDING_CONFIRMATION',
          ppeStatus: { HARD_HAT: 'MISSING', SAFETY_VEST: 'PRESENT' },
        }),
        createMockDetection({
          trackId: 2,
          boundingBox: { x1: 0.1, x2: 136 / 640, y1: 0.04, y2: 0.18 },
        }),
        createMockDetection({
          trackId: 3,
          boundingBox: { x1: 236.5 / 640, x2: 0.5, y1: 0.04, y2: 0.18 },
        }),
      ],
      'ppe',
      {
        canvasWidth: 640,
        canvasHeight: 400,
        measureTextWidth: (text) => (text.length > 3 ? 84 : 16),
        previousOffsets: new Map([[1, { x: 0, y: -22, width: 28 }]]),
      },
    );
    expect(target?.badge?.text).toContain('Chờ xác nhận');
    expect(target?.badge?.rect).toMatchObject({ left: 138, top: 58, width: 96 });
  });

  it('slides a full-width label along the same edge when a neighbour crowds the previous corner', () => {
    const [target] = computeOverlayLabels(
      [
        createMockDetection(),
        createMockDetection({
          trackId: 2,
          boundingBox: { x1: 0.1, x2: 0.215, y1: 0.08, y2: 0.18 },
        }),
      ],
      'ppe',
      {
        canvasWidth: 640,
        canvasHeight: 400,
        measureTextWidth: (text) => (text.length > 3 ? 84 : 16),
        compactTrack: false,
        previousOffsets: new Map([[1, { x: 0, y: -22, width: 96 }]]),
      },
    );
    expect(target?.badge?.rect).toMatchObject({ left: 146, top: 58 });
  });

  it.each([
    [0.2, 130],
    [0.215, 142],
    [0.238, 156],
  ] as const)('slides along the same edge past a neighbour ending at %f', (x2, left) => {
    const [target] = computeOverlayLabels(
      [
        createMockDetection(),
        createMockDetection({
          trackId: 2,
          boundingBox: { x1: 0.1, x2, y1: 0.08, y2: 0.18 },
        }),
      ],
      'ppe',
      {
        canvasWidth: 640,
        canvasHeight: 400,
        measureTextWidth: dummyMeasure,
        compactTrack: true,
        previousOffsets: new Map([[1, { x: 0, y: -22, width: 28 }]]),
      },
    );
    expect(target?.badge?.rect).toMatchObject({ left, top: 58 });
  });

  it('keeps a visible ID in its slot when a new lower ID can use the opposite corner', () => {
    const a = createMockDetection({
      trackId: 1,
      boundingBox: { x1: 0.21, x2: 0.5, y1: 0.2, y2: 0.7 },
    });
    const b = createMockDetection({
      trackId: 2,
      boundingBox: { x1: 0.2, x2: 0.26, y1: 0.2, y2: 0.5 },
    });
    for (const group of [
      [a, b],
      [b, a],
    ]) {
      const result = computeOverlayLabels(group, 'ppe', {
        canvasWidth: 640,
        canvasHeight: 400,
        measureTextWidth: dummyMeasure,
        compactTrack: true,
        previousOffsets: new Map([[2, { x: 0, y: -22, width: 28 }]]),
      });
      expect(result.find((x) => x.trackId === 2)?.badge?.rect).toMatchObject({
        left: 128,
        top: 58,
      });
      expect(result.every((x) => x.badge)).toBe(true);
    }
  });

  it('keeps the previous clear corner when a neighbour moves away but yields when blocked', () => {
    const target = createMockDetection();
    const neighbour = (y1: number) =>
      createMockDetection({
        trackId: 2,
        boundingBox: { x1: 0.19, x2: 0.41, y1, y2: y1 + 0.11 },
      });
    const opts = {
      canvasWidth: 640,
      canvasHeight: 400,
      measureTextWidth: dummyMeasure,
      compactTrack: true,
    };
    const first = computeOverlayLabels([target, neighbour(0.07)], 'ppe', opts)[0]!;
    const rect = first.badge!.rect;
    const previousOffsets = new Map([
      [1, { x: rect.left - first.boxPx.left, y: rect.top - first.boxPx.top, width: rect.width }],
    ]);
    const next = (y: number) =>
      computeOverlayLabels([target, neighbour(y)], 'ppe', { ...opts, previousOffsets })[0]!.badge!
        .rect;
    expect(next(0.8)).toEqual(rect);
    expect(next(0.605)).not.toEqual(rect);
  });
  it('keeps a stable live track badge as vest status changes while retaining accessible detail', () => {
    const options = {
      canvasWidth: 1000,
      canvasHeight: 800,
      measureTextWidth: dummyMeasure,
      compactTrack: true,
    };
    const det = createMockDetection({ active: true, trackId: 172 });
    const badges = (['MISSING', 'UNKNOWN', 'PRESENT'] as const).map(
      (status) =>
        computeOverlayLabels(
          [{ ...det, ppeStatus: { ...det.ppeStatus, SAFETY_VEST: status } }],
          'ppe',
          options,
        )[0]!,
    );
    expect(badges.map((x) => x.badge?.text)).toEqual(['#172', '#172', '#172']);
    expect(badges[0]!.accessibleSummary).not.toBe(badges[2]!.accessibleSummary);
  });

  it('preserves exact original floating-point box coordinates without rounding distortion', () => {
    const det = createMockDetection({
      boundingBox: { x1: 0.12345, y1: 0.23456, x2: 0.34567, y2: 0.45678 },
    });
    const placed = computeOverlayLabels([det], 'ppe', {
      canvasWidth: 1000,
      canvasHeight: 800,
      measureTextWidth: dummyMeasure,
    });

    expect(placed.length).toBe(1);
    const box = placed[0]!.boxPx;
    // Exactly matches normalized float * dimension
    expect(box.left).toBeCloseTo(123.45, 5);
    expect(box.top).toBeCloseTo(187.648, 5);
    expect(box.right).toBeCloseTo(345.67, 5);
    expect(box.bottom).toBeCloseTo(365.424, 5);
  });

  it('places label at top-left outside when within frame boundaries', () => {
    const det = createMockDetection({
      boundingBox: { x1: 0.3, y1: 0.3, x2: 0.5, y2: 0.7 },
    });
    const placed = computeOverlayLabels([det], 'ppe', {
      canvasWidth: 1000,
      canvasHeight: 1000,
      measureTextWidth: dummyMeasure,
    });

    expect(placed.length).toBe(1);
    const item = placed[0]!;
    expect(item.badge).not.toBeNull();
    expect(item.badge!.slot).toBe('top-left-outside');
    expect(item.badge!.rect.top).toBeLessThan(300); // Placed above y=300
    expect(item.badge!.rect.left).toBe(300);
    expect(item.badge!.isShort).toBe(false);
  });

  it('flips label inside the box when touching top boundary (y1 < 24px)', () => {
    const det = createMockDetection({
      boundingBox: { x1: 0.2, y1: 0.01, x2: 0.4, y2: 0.5 }, // top is at y = 10px
    });
    const placed = computeOverlayLabels([det], 'ppe', {
      canvasWidth: 1000,
      canvasHeight: 1000,
      measureTextWidth: dummyMeasure,
    });

    expect(placed.length).toBe(1);
    const item = placed[0]!;
    expect(item.badge).not.toBeNull();
    expect(item.badge!.slot).toBe('top-left-inside');
    expect(item.badge!.rect.top).toBeGreaterThanOrEqual(10); // Inside box, not clipped above 0
    expect(item.badge!.rect.left).toBeGreaterThanOrEqual(200);
  });

  it('keeps crossing labels clear of all people regardless of detector order', () => {
    const people = (
      [
        [1, 316, 149],
        [2, 340, 187],
        [15, 313, 153],
      ] as const
    ).map(([trackId, x, y]) =>
      createMockDetection({
        trackId,
        boundingBox: { x1: x / 640, y1: y / 480, x2: (x + 25) / 640, y2: (y + 70) / 480 },
      }),
    );
    const layout = (rows: typeof people) =>
      computeOverlayLabels(rows, 'ppe', {
        canvasWidth: 640,
        canvasHeight: 480,
        measureTextWidth: dummyMeasure,
      });
    const result = layout(people);
    const reversed = layout([...people].reverse());
    for (const item of result) {
      expect(item.badge).not.toBeNull();
      expect(result.some((other) => doRectanglesIntersect(item.badge!.rect, other.boxPx))).toBe(
        false,
      );
      expect(item.badge).toEqual(reversed.find((other) => other.trackId === item.trackId)?.badge);
    }
  });

  it('fits both tracks near the right edge with room for the box stroke', () => {
    const result = computeOverlayLabels(
      [
        createMockDetection({
          trackId: 7,
          boundingBox: { x1: 554 / 640, y1: 222 / 480, x2: 588 / 640, y2: 312 / 480 },
        }),
        createMockDetection({
          trackId: 10,
          boundingBox: { x1: 586 / 640, y1: 219 / 480, x2: 617 / 640, y2: 305 / 480 },
        }),
      ],
      'ppe',
      { canvasWidth: 640, canvasHeight: 480, measureTextWidth: dummyMeasure },
    );
    for (const item of result) {
      expect(item.badge).not.toBeNull();
      const r = item.badge!.rect;
      const padded = { left: r.left - 2, top: r.top - 2, width: r.width + 4, height: r.height + 4 };
      expect(result.some((other) => doRectanglesIntersect(padded, other.boxPx))).toBe(false);
    }
  });

  it('keeps the middle track labelled between two overlapping neighbours', () => {
    const result = computeOverlayLabels(
      (
        [
          [1, 328, 152, 350, 219],
          [15, 312, 149, 337, 216],
          [16, 345, 131, 373, 236],
        ] as const
      ).map(([trackId, left, top, right, bottom]) =>
        createMockDetection({
          trackId,
          boundingBox: { x1: left / 640, y1: top / 480, x2: right / 640, y2: bottom / 480 },
        }),
      ),
      'ppe',
      { canvasWidth: 640, canvasHeight: 480, measureTextWidth: dummyMeasure },
    );
    expect(result.filter((item) => item.badge)).toHaveLength(3);
  });

  it('keeps a clipped third track visible beside a pair with both vertical slots blocked', () => {
    const result = computeOverlayLabels(
      (
        [
          [1, 334, 153, 353, 219],
          [3, 315, 149, 333, 217],
          [7, 394, 173, 426, 248],
          [8, 428, 172, 457, 243],
          [9, 525, 200, 553, 291],
          [10, 325, 142, 340, 191],
        ] as const
      ).map(([trackId, left, top, right, bottom]) =>
        createMockDetection({
          trackId,
          boundingBox: { x1: left / 640, y1: top / 480, x2: right / 640, y2: bottom / 480 },
        }),
      ),
      'ppe',
      { canvasWidth: 640, canvasHeight: 480, measureTextWidth: () => 97 },
    );
    expect(result.every((person) => person.badge)).toBe(true);
    for (const person of result) {
      for (const other of result) {
        expect(doRectanglesIntersect(person.badge!.rect, other.boxPx)).toBe(false);
        if (person !== other)
          expect(doRectanglesIntersect(person.badge!.rect, other.badge!.rect)).toBe(false);
      }
    }
  });

  it('uses the free lower side of a tall person when both ends and shoulders are crowded', () => {
    const detections = (
      [
        [1, 140, 64, 170, 265],
        [2, 60, 30, 246, 108],
        [3, 80, 252, 230, 310],
      ] as const
    ).map(([trackId, left, top, right, bottom]) =>
      createMockDetection({
        trackId,
        boundingBox: { x1: left / 320, y1: top / 320, x2: right / 320, y2: bottom / 320 },
      }),
    );
    const placed = computeOverlayLabels(detections, 'ppe', {
      canvasWidth: 320,
      canvasHeight: 320,
      measureTextWidth: dummyMeasure,
    });
    expect(placed[0]!.badge).not.toBeNull();
    for (const person of placed) {
      expect(doRectanglesIntersect(placed[0]!.badge!.rect, person.boxPx)).toBe(false);
    }
  });

  it.each([
    [false, 90],
    [true, 90],
    [true, 150],
  ] as const)(
    'keeps a clear badge on its previous side (below=%s, neighbour top=%i)',
    (below, top) => {
      const result = computeOverlayLabels(
        (
          [
            [1, 68, top, 136, 300],
            [2, 144, top, 213, 300],
            [3, 115, 112, 165, 285],
          ] as const
        ).map(([trackId, left, top, right, bottom]) =>
          createMockDetection({
            trackId,
            boundingBox: {
              x1: left / 320,
              y1: top / 360,
              x2: right / 320,
              y2: bottom / 360,
            },
          }),
        ),
        'ppe',
        {
          canvasWidth: 320,
          canvasHeight: 360,
          measureTextWidth: dummyMeasure,
          compactTrack: true,
          previousOffsets: below ? new Map([[3, { x: 11, y: 199, width: 28 }]]) : undefined,
        },
      );
      expect(result[2]!.badge?.leader?.x).toBe(140);
      expect(result[2]!.badge!.rect.top > 285).toBe(below);
    },
  );

  it.each([
    {
      reason: 'route a new warning through the only clear shoulder gap',
      boxes: [
        [68, 90, 118, 300],
        [123, 90, 213, 300],
        [115, 112, 165, 285],
      ],
      remembered: 1,
      offset: 0,
      text: '#3',
      leaderX: 120.5,
    },
    {
      reason: 'retain a full warning one row above a blocked anchor',
      boxes: [
        [20, 85, 135, 280],
        [210, 75, 260, 295],
        [105, 100, 185, 260],
      ],
      remembered: 3,
      offset: -50,
      text: '#3 · Thiếu Mũ',
      leaderX: 145,
    },
  ] as const)('can $reason', ({ boxes, remembered, offset, text, leaderX }) => {
    const people = boxes.map(([l, t, r, b], i) =>
      createMockDetection({
        trackId: i + 1,
        alertState: 'CONFIRMED',
        confirmedMissingItems: ['HARD_HAT'],
        ppeStatus: { HARD_HAT: 'MISSING', SAFETY_VEST: 'PRESENT' },
        boundingBox: { x1: l / 320, y1: t / 360, x2: r / 320, y2: b / 360 },
      }),
    );
    const layout = computeOverlayLabels(people, 'ppe', {
      canvasWidth: 320,
      canvasHeight: 360,
      measureTextWidth: dummyMeasure,
      previousOffsets: new Map([[remembered, { x: offset, y: -22, width: 116 }]]),
    });
    const badge = layout[2]!.badge;
    expect(badge?.text).toBe(text);
    expect(badge?.leader?.x).toBeCloseTo(leaderX);
    for (const other of layout.slice(0, 2)) {
      expect(doRectanglesIntersect(badge!.rect, other.boxPx)).toBe(false);
      if (other.badge) expect(doRectanglesIntersect(badge!.rect, other.badge.rect)).toBe(false);
    }
  });

  it.each([
    [119, 126],
    [116, 122],
  ])('uses a clear shoulder gap from %i to %i', (start, end) => {
    const result = computeOverlayLabels(
      (
        [
          [1, 68, 90, start, 300],
          [2, end, 90, 213, 300],
          [3, 115, 112, 165, 285],
        ] as const
      ).map(([trackId, left, top, right, bottom]) =>
        createMockDetection({
          trackId,
          boundingBox: {
            x1: left / 320,
            y1: top / 360,
            x2: right / 320,
            y2: bottom / 360,
          },
        }),
      ),
      'ppe',
      { canvasWidth: 320, canvasHeight: 360, measureTextWidth: dummyMeasure, compactTrack: true },
    );
    expect(result[2]!.badge?.leader?.x).toBeGreaterThanOrEqual(start + 2);
    expect(result[2]!.badge?.leader?.x).toBeLessThanOrEqual(end - 2);
  });

  it('routes the label through a clear off-centre shoulder gap', () => {
    const result = computeOverlayLabels(
      (
        [
          [1, 68, 90, 126, 300],
          [2, 134, 90, 213, 300],
          [3, 115, 112, 165, 285],
        ] as const
      ).map(([trackId, left, top, right, bottom]) =>
        createMockDetection({
          trackId,
          boundingBox: {
            x1: left / 320,
            y1: top / 360,
            x2: right / 320,
            y2: bottom / 360,
          },
        }),
      ),
      'ppe',
      { canvasWidth: 320, canvasHeight: 360, measureTextWidth: dummyMeasure, compactTrack: true },
    );
    expect(result[2]!.badge?.leader?.x).toBe(130);
  });

  it('staggers adjacent persons and enforces strict rectangle nonintersection across all placed badges', () => {
    const det1 = createMockDetection({
      trackId: 1,
      boundingBox: { x1: 0.2, y1: 0.2, x2: 0.35, y2: 0.7 },
    });
    const det2 = createMockDetection({
      trackId: 2,
      boundingBox: { x1: 0.25, y1: 0.21, x2: 0.4, y2: 0.65 },
    });

    const placed = computeOverlayLabels([det1, det2], 'ppe', {
      canvasWidth: 1000,
      canvasHeight: 1000,
      measureTextWidth: dummyMeasure,
    });

    expect(placed.length).toBe(2);
    const badges = placed.map((p) => p.badge).filter((b): b is NonNullable<typeof b> => b !== null);
    expect(badges.length).toBe(2);

    // Strict geometric nonintersection verification
    const intersects = doRectanglesIntersect(badges[0]!.rect, badges[1]!.rect);
    expect(intersects).toBe(false);
  });

  it('hides badge (badge: null) when dense crowd has no collision-free slot, keeping box intact', () => {
    // 6 persons clustered tightly in the exact same spot
    const dets = Array.from({ length: 6 }, (_, i) =>
      createMockDetection({
        trackId: i + 1,
        boundingBox: { x1: 0.4 + i * 0.005, y1: 0.4 + i * 0.005, x2: 0.46, y2: 0.48 },
      }),
    );

    const placed = computeOverlayLabels(dets, 'ppe', {
      canvasWidth: 600,
      canvasHeight: 600,
      measureTextWidth: dummyMeasure,
    });

    expect(placed.length).toBe(6);

    // Every detection MUST retain its exact PERSON bounding box
    for (const item of placed) {
      expect(item.boxPx.width).toBeGreaterThan(0);
      expect(item.boxPx.height).toBeGreaterThan(0);
    }

    // Badges that were placed must NEVER intersect
    const placedBadges = placed
      .map((p) => p.badge)
      .filter((b): b is NonNullable<typeof b> => b !== null);

    for (let i = 0; i < placedBadges.length; i++) {
      for (let j = i + 1; j < placedBadges.length; j++) {
        expect(doRectanglesIntersect(placedBadges[i]!.rect, placedBadges[j]!.rect)).toBe(false);
      }
    }

    // Due to extreme clustering, at least one badge must have been safely omitted (badge: null)
    // rather than knowingly overlapping prior labels
    const hasOmittedBadge = placed.some((p) => p.badge === null);
    expect(hasOmittedBadge).toBe(true);
  });

  it('hides badge when narrow frame cannot contain the badge width, keeping box intact', () => {
    const det = createMockDetection({
      trackId: 100,
      boundingBox: { x1: 0.1, y1: 0.2, x2: 0.9, y2: 0.8 },
    });
    // Canvas is only 40px wide, but shortest badge is "#100" (4 chars * 8px + 12px padding = 44px > 40px - 8px margin)
    const placed = computeOverlayLabels([det], 'ppe', {
      canvasWidth: 40,
      canvasHeight: 200,
      measureTextWidth: dummyMeasure,
    });

    expect(placed.length).toBe(1);
    // Box exists and is valid
    expect(placed[0]!.boxPx.width).toBeCloseTo(32);
    // Badge is omitted safely rather than overflowing bounds
    expect(placed[0]!.badge).toBeNull();
  });

  it('falls back to short badge (isShort=true) when full badge overflows frame width', () => {
    const det = createMockDetection({
      trackId: 7,
      boundingBox: { x1: 0.2, y1: 0.3, x2: 0.8, y2: 0.8 },
    });
    const placed = computeOverlayLabels([det], 'ppe', {
      canvasWidth: 80,
      canvasHeight: 200,
      measureTextWidth: dummyMeasure,
    });
    expect(placed[0]!.badge).not.toBeNull();
    expect(placed[0]!.badge!.isShort).toBe(true);
    expect(placed[0]!.badge!.text).toBe('#7');
  });

  it('preserves zone mode labels and behavior without asserting unconditional in-zone membership', () => {
    const activeZoneDet = createMockDetection({
      trackId: 5,
      active: true,
      label: 'MF05 IN RESTRICTED ZONE',
    });
    const placedActive = computeOverlayLabels([activeZoneDet], 'zone', {
      canvasWidth: 1000,
      canvasHeight: 1000,
      measureTextWidth: dummyMeasure,
    });

    expect(placedActive.length).toBe(1);
    expect(placedActive[0]!.badge).not.toBeNull();
    expect(placedActive[0]!.badge!.text).toBe('MF05 IN RESTRICTED ZONE · #5');
    expect(placedActive[0]!.accessibleSummary).toBe(
      'Track #5: MF05 IN RESTRICTED ZONE. [Nhãn: MF05 IN RESTRICTED ZONE · #5]',
    );
  });

  it('regression: inactive zone track remains monitoring/outside with no unconditional in-zone phrase', () => {
    const inactiveZoneDet = createMockDetection({
      trackId: 8,
      active: false,
      label: 'MF05 ZONE MONITORING',
    });
    const placedInactive = computeOverlayLabels([inactiveZoneDet], 'zone', {
      canvasWidth: 1000,
      canvasHeight: 1000,
      measureTextWidth: dummyMeasure,
    });

    expect(placedInactive.length).toBe(1);
    expect(placedInactive[0]!.badge).not.toBeNull();
    expect(placedInactive[0]!.badge!.text).toBe('MF05 ZONE MONITORING · #8');
    // Must preserve provided label only; MUST NOT append unconditional "trong khu vực hạn chế"
    expect(placedInactive[0]!.accessibleSummary).not.toMatch(/trong khu vực hạn chế/i);
    expect(placedInactive[0]!.accessibleSummary).toBe(
      'Track #8: MF05 ZONE MONITORING. [Nhãn: MF05 ZONE MONITORING · #8]',
    );
  });
  it.each(['vi', 'en'] as const)(
    'keeps a pending item visible in a narrow crowd (%s)',
    (locale) => {
      const [pending] = computeOverlayLabels(
        [
          createMockDetection({
            active: true,
            alertState: 'PENDING_CONFIRMATION',
            ppeStatus: { HARD_HAT: 'MISSING', SAFETY_VEST: 'PRESENT' },
            boundingBox: { x1: 0.1, x2: 0.4, y1: 0.2, y2: 0.4 },
          }),
          createMockDetection({
            trackId: 2,
            boundingBox: { x1: 0.65, x2: 0.9, y1: 0.55, y2: 0.68 },
          }),
          createMockDetection({
            trackId: 3,
            boundingBox: { x1: 0.1, x2: 0.35, y1: 0.75, y2: 0.9 },
          }),
        ],
        'ppe',
        { canvasWidth: 172, canvasHeight: 400, measureTextWidth: (s) => s.length * 7, locale },
      );
      expect(pending?.badge?.text).toContain(locale === 'en' ? 'Pending (Hard hat)' : 'Chờ (Mũ)');
      expect(pending?.badge?.isShort).toBe(false);
      expect(pending?.accessibleSummary).toContain(
        locale === 'en' ? 'Pending confirmation' : 'Chờ xác nhận',
      );
    },
  );

  it('keeps the present-only ID at the nearby slot when a longer description would jump', () => {
    const [person] = computeOverlayLabels(
      [
        createMockDetection({
          active: true,
          boundingBox: { x1: 0.45, x2: 0.55, y1: 0.4, y2: 0.7 },
        }),
        createMockDetection({ trackId: 2, boundingBox: { x1: 0.1, x2: 0.44, y1: 0.1, y2: 0.67 } }),
        createMockDetection({ trackId: 3, boundingBox: { x1: 0.56, x2: 0.9, y1: 0.1, y2: 0.67 } }),
      ],
      'ppe',
      {
        canvasWidth: 400,
        canvasHeight: 400,
        measureTextWidth: (s) => (s.length > 3 ? 84 : 16),
        previousOffsets: new Map([[1, { x: 6, y: -22, width: 28 }]]),
      },
    );
    expect(person?.badge?.rect).toMatchObject({ left: 186, top: 138 });
    expect(person?.accessibleSummary).toContain('Mũ và Áo');
  });
  it('keeps a pending label on its top edge past a shoulder just beyond one and a half rows', () => {
    const [target] = computeOverlayLabels(
      [
        createMockDetection({
          alertState: 'PENDING_CONFIRMATION',
          confirmedMissingItems: [],
          ppeStatus: { HARD_HAT: 'MISSING', SAFETY_VEST: 'PRESENT' },
        }),
        createMockDetection({ trackId: 2, boundingBox: { x1: 0.1, x2: 0.25, y1: 0.08, y2: 0.18 } }),
      ],
      'ppe',
      {
        canvasWidth: 640,
        canvasHeight: 400,
        measureTextWidth: (text) => (text.length > 3 ? 84 : 16),
        previousOffsets: new Map([[1, { x: 0, y: -22, width: 96 }]]),
      },
    );
    expect(target?.badge?.rect).toMatchObject({ left: 164, top: 58 });
    expect(target?.badge?.text).toContain('Chờ');
  });
  it('keeps an expanding pending label beside its owner when the same side is clear', () => {
    const [target] = computeOverlayLabels(
      [
        createMockDetection({
          alertState: 'PENDING_CONFIRMATION',
          ppeStatus: { HARD_HAT: 'MISSING', SAFETY_VEST: 'PRESENT' },
        }),
        createMockDetection({ trackId: 2, boundingBox: { x1: 0.7, x2: 0.9, y1: 0.08, y2: 0.5 } }),
      ],
      'ppe',
      {
        canvasWidth: 640,
        canvasHeight: 400,
        measureTextWidth: (text) => (text.length > 3 ? 84 : 16),
        previousOffsets: new Map([[1, { x: 132, y: 54, width: 28 }]]),
      },
    );
    expect(target?.badge?.rect).toMatchObject({ left: 260, top: 134 });
    expect(target?.badge?.text).toContain('Chờ');
  });
  it('uses the nearest clear shoulder gap for a displaced full warning', () => {
    const [owner, neighbour] = computeOverlayLabels(
      [
        createMockDetection({
          alertState: 'CONFIRMED',
          confirmedMissingItems: ['HARD_HAT'],
          ppeStatus: { HARD_HAT: 'MISSING', SAFETY_VEST: 'PRESENT' },
          boundingBox: { x1: 128 / 640, x2: 240 / 640, y1: 0.2, y2: 0.7 },
        }),
        createMockDetection({
          trackId: 2,
          boundingBox: { x1: 0.05, x2: 172 / 640, y1: 70 / 400, y2: 0.19 },
        }),
        createMockDetection({
          trackId: 3,
          boundingBox: { x1: 0.05, x2: 130 / 640, y1: 0.02, y2: 68 / 400 },
        }),
      ],
      'ppe',
      {
        canvasWidth: 640,
        canvasHeight: 400,
        measureTextWidth: (text) => (text.length > 3 ? 84 : 16),
        previousOffsets: new Map([[1, { x: 0, y: -22, width: 96 }]]),
      },
    );
    expect(owner?.badge?.rect).toMatchObject({ left: 132, top: 49 });
    expect(owner?.badge?.isShort).toBe(false);
    expect(neighbour?.badge).toBeTruthy();
  });
});

it('keeps an expanded pending warning over the same shoulder when its old position is clear', () => {
  const [owner] = computeOverlayLabels(
    [
      createMockDetection({
        alertState: 'PENDING_CONFIRMATION',
        ppeStatus: { HARD_HAT: 'MISSING', SAFETY_VEST: 'MISSING' },
        boundingBox: { x1: 0.3, x2: 0.4, y1: 0.075, y2: 0.475 },
      }),
      createMockDetection({ trackId: 2, boundingBox: { x1: 0.05, x2: 0.31, y1: 0.02, y2: 0.07 } }),
    ],
    'ppe',
    {
      canvasWidth: 640,
      canvasHeight: 400,
      measureTextWidth: (s) => s.length * 7,
      locale: 'vi',
      previousOffsets: new Map([[1, { x: 10, y: -22, width: 89 }]]),
    },
  );
  expect(owner?.badge?.rect).toMatchObject({ left: 202, top: 8 });
  expect(owner?.badge?.text).toContain('Mũ');
  expect(owner?.badge?.text).toContain('Áo');
});

it('keeps a new badge visible when a prior track takes its only slot', () => {
  const people = [
    [4, 26, 30, 56],
    [26, 26, 60, 56],
    [0, 58, 160, 78],
  ] as const;
  const result = computeOverlayLabels(
    people.map(([left, top, right, bottom], index) =>
      createMockDetection({
        trackId: index + 1,
        boundingBox: { x1: left / 160, y1: top / 80, x2: right / 160, y2: bottom / 80 },
      }),
    ),
    'ppe',
    {
      canvasWidth: 160,
      canvasHeight: 80,
      locale: 'vi',
      compactTrack: true,
      measureTextWidth: (text) => text.length * 6.5,
      previousOffsets: new Map([[2, { x: 0, y: -22, width: 25 }]]),
    },
  );
  expect(result.filter((item) => item.badge)).toHaveLength(3);
  for (const [i, item] of result.entries()) {
    for (const other of result.slice(i + 1)) {
      expect(doRectanglesIntersect(item.badge!.rect, other.badge!.rect)).toBe(false);
    }
  }
});

it('slides a narrow neighbour along its edge to keep all three warnings attached', () => {
  const boxes = [
    { x1: 0.18, x2: 0.28, y1: 0.375, y2: 0.625 },
    { x1: 0.16, x2: 0.24, y1: 0.55, y2: 0.875 },
    { x1: 0.42, x2: 0.56, y1: 0.425, y2: 0.725 },
  ];
  const offsets = [-22, 56, 52];
  const placed = computeOverlayLabels(
    boxes.map((boundingBox, i) =>
      createMockDetection({
        trackId: i + 1,
        boundingBox,
        alertState: 'CONFIRMED',
        confirmedMissingItems: ['HARD_HAT'],
        ppeStatus: { HARD_HAT: 'MISSING', SAFETY_VEST: 'PRESENT' },
      }),
    ),
    'ppe',
    {
      canvasWidth: 200,
      canvasHeight: 160,
      measureTextWidth: (text) => (text.length > 3 ? 48 : 10),
      previousOffsets: new Map(offsets.map((y, i) => [i + 1, { x: 0, y, width: 60 }])),
    },
  );
  expect(placed).toHaveLength(3);
  for (const [i, item] of placed.entries()) {
    expect(item.badge?.isShort).toBe(false);
    const rect = item.badge!.rect;
    expect(
      Math.hypot(rect.left - item.boxPx.left, rect.top - item.boxPx.top - offsets[i]!),
    ).toBeLessThan(3);
    expect(
      placed.some((other) => other !== item && doRectanglesIntersect(rect, other.badge!.rect)),
    ).toBe(false);
  }
});

it('keeps three existing labels in place when a newcomer fits at the canvas edge', () => {
  const boxes = [
    [97, 67, 145, 120],
    [59, 24, 95, 77],
    [33, 34, 58, 89],
    [133, 80, 176, 137],
  ] as const;
  const detections = boxes.map(([left, top, right, bottom], index) =>
    createMockDetection({
      trackId: ((index + 1) % 4) + 1,
      alertState: index === 0 ? 'COMPLIANT' : 'UNKNOWN',
      ppeStatus:
        index === 0
          ? { HARD_HAT: 'PRESENT', SAFETY_VEST: 'PRESENT' }
          : { HARD_HAT: 'UNKNOWN', SAFETY_VEST: 'UNKNOWN' },
      boundingBox: { x1: left / 200, y1: top / 160, x2: right / 200, y2: bottom / 160 },
    }),
  );
  const opts = {
    canvasWidth: 200,
    canvasHeight: 160,
    measureTextWidth: (text: string) => (text.length > 3 ? 64 : 16),
  };
  const prior = computeOverlayLabels(detections.slice(0, 3), 'ppe', opts);
  const previousOffsets = new Map(
    prior.map(({ trackId, badge, boxPx }) => [
      trackId!,
      {
        x: badge!.rect.left - boxPx.left,
        y: badge!.rect.top - boxPx.top,
        width: badge!.rect.width,
      },
    ]),
  );
  const current = computeOverlayLabels(detections, 'ppe', { ...opts, previousOffsets });
  for (const [i, item] of current.entries()) {
    const rect = item.badge!.rect;
    expect(rect.top + rect.height).toBeLessThanOrEqual(160);
    expect(
      current.some((other) => other !== item && doRectanglesIntersect(rect, other.badge!.rect)),
    ).toBe(false);
    if (i < 3) expect(rect).toEqual(prior[i]!.badge!.rect);
  }
});

it.each([120, 172])(
  'retains the lower edge when a pending warning grows between shoulders at %i',
  (y) => {
    const boxes = [
      [194, 150, 254, 270],
      [100, 146, 206, 310],
      [150, 90, 256, 144],
      [310, y, 412, 310],
    ] as const;
    const result = computeOverlayLabels(
      boxes.map(([x1, y1, x2, y2], i) =>
        createMockDetection({
          trackId: i + 1,
          alertState: i ? 'UNKNOWN' : 'PENDING_CONFIRMATION',
          ppeStatus: {
            HARD_HAT: i ? 'UNKNOWN' : 'MISSING',
            SAFETY_VEST: i ? 'UNKNOWN' : 'PRESENT',
          },
          boundingBox: { x1: x1 / 640, x2: x2 / 640, y1: y1 / 400, y2: y2 / 400 },
        }),
      ),
      'ppe',
      {
        canvasWidth: 640,
        canvasHeight: 400,
        locale: 'vi',
        measureTextWidth: (s) => (s.length > 3 ? 84 : 16),
        previousOffsets: new Map([[1, { x: 32, y: 124, width: 28 }]]),
      },
    );
    const badge = result[0]!.badge!;
    expect(badge.isShort).toBe(false);
    expect(badge.rect.top).toBe(274);
    expect(Math.abs(badge.rect.left - 226)).toBeLessThanOrEqual(16);
    expect(badge.rect.left + badge.rect.width).toBeLessThanOrEqual(308);
  },
);

it("keeps a newcomer's ID against the canvas margin without moving a neighbour to a leader", () => {
  const boxes = [
    [44, 45, 78, 92],
    [65, 77, 91, 127],
    [21, 65, 45, 124],
    [23, 67, 72, 109],
  ] as const;
  const items = boxes.map(([l, t, r, b], i) =>
    createMockDetection({
      trackId: ((i + 1) % 4) + 1,
      alertState: i === 0 ? 'COMPLIANT' : i === 1 ? 'CONFIRMED' : 'UNKNOWN',
      confirmedMissingItems: i === 1 ? ['HARD_HAT'] : [],
      ppeStatus:
        i > 1
          ? { HARD_HAT: 'UNKNOWN', SAFETY_VEST: 'UNKNOWN' }
          : { HARD_HAT: i === 1 ? 'MISSING' : 'PRESENT', SAFETY_VEST: 'PRESENT' },
      boundingBox: { x1: l / 200, y1: t / 160, x2: r / 200, y2: b / 160 },
    }),
  );
  const options = {
    canvasWidth: 200,
    canvasHeight: 160,
    locale: 'vi' as const,
    measureTextWidth: (s: string) => (s.length > 3 ? 64 : 16),
  };
  const first = computeOverlayLabels(items.slice(0, 3), 'ppe', options);
  const previousOffsets = new Map(
    first.map(({ trackId, boxPx, badge }) => [
      trackId!,
      {
        x: badge!.rect.left - boxPx.left,
        y: badge!.rect.top - boxPx.top,
        width: badge!.rect.width,
      },
    ]),
  );
  const next = computeOverlayLabels(items, 'ppe', { ...options, previousOffsets });
  expect(next.slice(0, 3).map((item) => item.badge?.rect)).toEqual(
    first.map((item) => item.badge?.rect),
  );
  expect(next[3]!.badge?.rect.left).toBe(4);
  expect(next[3]!.badge?.leader).toBeFalsy();
});

it('keeps a side warning beside a person when occlusion shortens the box by one row', () => {
  const items = [
    createMockDetection({
      trackId: 1,
      alertState: 'CONFIRMED',
      ppeStatus: { HARD_HAT: 'MISSING', SAFETY_VEST: 'PRESENT' },
      confirmedMissingItems: ['HARD_HAT'],
      boundingBox: { x1: 0.2, y1: 0.2, x2: 0.4, y2: 0.6 },
    }),
    createMockDetection({ trackId: 2, boundingBox: { x1: 0.8, y1: 0.2, x2: 0.9, y2: 0.6 } }),
  ];
  const options = {
    canvasWidth: 500,
    canvasHeight: 300,
    locale: 'vi' as const,
    measureTextWidth: () => 64,
  };
  const width = computeOverlayLabels(items, 'ppe', options)[0]!.badge!.rect.width;
  const previousOffsets = new Map([[1, { x: 132, y: 136, width, slot: 'right-outside' as const }]]);
  const badge = computeOverlayLabels(items, 'ppe', { ...options, previousOffsets })[0]!.badge!;
  expect(badge.slot).toBe('right-outside');
  expect(badge.rect.top + badge.rect.height).toBe(180);
});

it('keeps the last person’s warning anchored as the crowd clears and the Track prefix returns', () => {
  const person = createMockDetection({
    trackId: 63,
    alertState: 'CONFIRMED',
    confirmedMissingItems: ['SAFETY_VEST'],
    ppeStatus: { HARD_HAT: 'PRESENT', SAFETY_VEST: 'MISSING' },
    boundingBox: { x1: 342 / 640, y1: 305 / 360, x2: 376 / 640, y2: 359 / 360 },
  });
  const [result] = computeOverlayLabels([person], 'ppe', {
    canvasWidth: 640,
    canvasHeight: 360,
    locale: 'vi',
    measureTextWidth: () => 107,
    previousOffsets: new Map([[63, { x: -48, y: -22, width: 84, slot: 'top-left-outside' }]]),
  });
  const rect = result!.badge!.rect;
  expect(rect.left + rect.width / 2).toBeCloseTo(342 - 48 + 84 / 2);
  expect(result!.badge!.isShort).toBe(false);
});

it.each(['COMPLIANT', 'PENDING_CONFIRMATION'] as const)(
  'keeps settled labels fixed when a %s newcomer fits flush against the canvas margin',
  (alertState) => {
    const veterans = (
      [
        [2, 44, 45, 78, 92, 'COMPLIANT'],
        [3, 65, 77, 91, 127, 'CONFIRMED'],
        [4, 21, 65, 45, 124, 'UNKNOWN'],
      ] as const
    ).map(([trackId, l, t, r, b, state]) =>
      createMockDetection({
        trackId,
        alertState: state,
        confirmedMissingItems: state === 'CONFIRMED' ? ['HARD_HAT'] : [],
        ppeStatus:
          state === 'UNKNOWN'
            ? { HARD_HAT: 'UNKNOWN', SAFETY_VEST: 'UNKNOWN' }
            : { HARD_HAT: state === 'CONFIRMED' ? 'MISSING' : 'PRESENT', SAFETY_VEST: 'PRESENT' },
        boundingBox: { x1: l / 200, y1: t / 160, x2: r / 200, y2: b / 160 },
      }),
    );
    const options = {
      canvasWidth: 200,
      canvasHeight: 160,
      locale: 'vi' as const,
      measureTextWidth: (s: string) => (s.length > 3 ? 64 : 16),
    };
    const first = computeOverlayLabels(veterans, 'ppe', options);
    const previousOffsets = new Map(
      first.map(({ trackId, boxPx, badge }) => [
        trackId!,
        {
          x: badge!.rect.left - boxPx.left,
          y: badge!.rect.top - boxPx.top,
          width: badge!.rect.width,
          slot: badge!.slot,
        },
      ]),
    );
    for (const trackId of [1, 5]) {
      const newcomer = createMockDetection({
        trackId,
        alertState,
        ppeStatus: {
          HARD_HAT: alertState === 'PENDING_CONFIRMATION' ? 'MISSING' : 'PRESENT',
          SAFETY_VEST: 'PRESENT',
        },
        boundingBox: { x1: 23 / 200, y1: 67 / 160, x2: 72 / 200, y2: 109 / 160 },
      });
      const next = computeOverlayLabels([...veterans, newcomer], 'ppe', {
        ...options,
        previousOffsets,
      });
      expect(next.slice(0, 3).map((item) => item.badge?.rect)).toEqual(
        first.map((item) => item.badge?.rect),
      );
      expect(next[1]!.badge?.isShort).toBe(false);
      expect(next[3]!.badge).not.toBeNull();
      expect(next[3]!.badge!.rect.left).toBe(4);
      expect(next[3]!.badge!.leader).toBeFalsy();
      for (const [i, item] of next.entries()) {
        const r = item.badge!.rect;
        const padded = {
          left: r.left - 2,
          top: r.top - 2,
          width: r.width + 4,
          height: r.height + 4,
        };
        expect(next.some((other) => doRectanglesIntersect(padded, other.boxPx))).toBe(false);
        for (const other of next.slice(i + 1)) {
          expect(doRectanglesIntersect(padded, other.badge!.rect)).toBe(false);
        }
      }
    }
  },
);
it.each([90, 172])(
  'retains the upper edge when a pending warning grows between shoulders at %i',
  (y) => {
    const boxes = [
      [194, 150, 254, 270],
      [104, 90, 206, 280],
      [150, 276, 256, 330],
      [310, y, 412, 280],
      [150, 50, 350, 124],
    ] as const;
    const result = computeOverlayLabels(
      boxes.map(([x1, y1, x2, y2], i) =>
        createMockDetection({
          trackId: i + 1,
          alertState: i ? 'UNKNOWN' : 'PENDING_CONFIRMATION',
          ppeStatus: {
            HARD_HAT: i ? 'UNKNOWN' : 'MISSING',
            SAFETY_VEST: i ? 'UNKNOWN' : 'PRESENT',
          },
          boundingBox: { x1: x1 / 640, x2: x2 / 640, y1: y1 / 400, y2: y2 / 400 },
        }),
      ),
      'ppe',
      {
        canvasWidth: 640,
        canvasHeight: 400,
        locale: 'vi',
        measureTextWidth: (s) => (s.length > 3 ? 84 : 16),
        previousOffsets: new Map([[1, { x: 32, y: -22, width: 28, slot: 'top-right-outside' }]]),
      },
    );
    const badge = result[0]!.badge!;
    expect(badge.isShort).toBe(false);
    expect(badge.rect.top).toBe(128);
    expect(Math.abs(badge.rect.left - 226)).toBeLessThanOrEqual(16);
    expect(badge.rect.left).toBeGreaterThanOrEqual(208);
    if (y === 90) expect(badge.rect.left + badge.rect.width).toBeLessThanOrEqual(308);
    expect(badge.leader).toBeFalsy();
    for (const [i, item] of result.entries()) {
      const r = item.badge!.rect;
      const padded = { left: r.left - 2, top: r.top - 2, width: r.width + 4, height: r.height + 4 };
      expect(result.some((other) => doRectanglesIntersect(padded, other.boxPx))).toBe(false);
      for (const other of result.slice(i + 1)) {
        expect(doRectanglesIntersect(padded, other.badge!.rect)).toBe(false);
      }
    }
  },
);
it.each([
  [undefined, false],
  [145, true],
  [240, true],
  [320, false],
  [380, false],
] as const)('keeps the PPE warning on its clear leader with name width %s', (nameWidth, fits) => {
  const boxes = [
    [155, 112, 185, 235],
    [40, 98, 152, 242],
    [188, 98, 310, 242],
    [40, 266, 310, 310],
  ] as const;
  const first = computeOverlayLabels(
    boxes.map(([l, t, r, b], i) =>
      createMockDetection({
        trackId: i + 1,
        alertState: i ? 'UNKNOWN' : 'CONFIRMED',
        confirmedMissingItems: i ? [] : ['HARD_HAT'],
        ppeStatus: { HARD_HAT: i ? 'UNKNOWN' : 'MISSING', SAFETY_VEST: 'PRESENT' },
        boundingBox: { x1: l / 360, x2: r / 360, y1: t / 320, y2: b / 320 },
      }),
    ),
    'ppe',
    {
      canvasWidth: 360,
      liveSuggestions: nameWidth ? new Map([[1, 'Gợi ý: An']]) : undefined,
      canvasHeight: 320,
      measureTextWidth: (text) => (nameWidth && text.includes('Gợi ý') ? nameWidth : text.length > 3 ? 84 : 16),
      previousOffsets: new Map([[1, { x: -33, y: 127, width: 96, slot: 'bottom-left-outside' }]]),
    },
  );
  const [item] = first;
  expect(item?.badge?.text).toContain('Thiếu Mũ');
  expect(item?.badge?.text.includes('Gợi ý: An')).toBe(fits);
  // The next frame uses the warning anchor even after the name expires.
  const previousOffsets = labelOffsets('ppe', first);
  expect(previousOffsets.get(1)?.width).toBe(96);
  for (const visible of [true, false]) {
    const next = computeOverlayLabels(first.map((entry) => entry.detection), 'ppe', {
      canvasWidth: 360,
      canvasHeight: 320,
      previousOffsets,
      liveSuggestions: visible && nameWidth ? new Map([[1, 'Gợi ý: An']]) : undefined,
      measureTextWidth: (text) =>
        nameWidth && text.includes('Gợi ý') ? nameWidth : text.length > 3 ? 84 : 16,
    });
    expect(next[0]?.badge?.text).toContain('Thiếu Mũ');
    expect(next[0]?.badge?.text.includes('Gợi ý: An')).toBe(visible && fits);
    expect(labelOffsets('ppe', next).get(1)).toEqual(previousOffsets.get(1));
  }
  expect(item?.badge?.isShort).toBe(false);
  expect(item?.badge?.rect.top).toBeGreaterThanOrEqual(244);
  expect(item?.badge?.rect.top).toBeLessThanOrEqual(246);
  expect(item?.badge?.leader).toBeTruthy();
});
it.each([109, 115.6])('keeps space for a neighbour at prior offset %s', (priorY) => {
  const W = 640;
  const H = 360;
  const specs = [
    {
      id: 1,
      st: 'CONFIRMED',
      miss: ['HARD_HAT'],
      hat: 'MISSING',
      vest: 'PRESENT',
      box: [495, 133, 540, 240],
    },
    {
      id: 2,
      st: 'CONFIRMED',
      miss: ['HARD_HAT'],
      hat: 'MISSING',
      vest: 'PRESENT',
      box: [544, 141, 575, 223],
    },
    { id: 3, st: 'UNKNOWN', miss: [], hat: 'UNKNOWN', vest: 'UNKNOWN', box: [597, 136, 623, 216] },
    {
      id: 4,
      st: 'CONFIRMED',
      miss: ['SAFETY_VEST'],
      hat: 'PRESENT',
      vest: 'MISSING',
      box: [568, 134, 609, 239],
    },
    { id: 5, st: 'UNKNOWN', miss: [], hat: 'UNKNOWN', vest: 'UNKNOWN', box: [520, 129, 546, 228] },
    {
      id: 6,
      st: 'COMPLIANT',
      miss: [],
      hat: 'PRESENT',
      vest: 'PRESENT',
      box: [561, 182, 587, 243],
    },
  ] as const;

  const dets = specs.map(({ id, st, miss, hat, vest, box: [l, t, r, b] }) =>
    createMockDetection({
      trackId: id,
      alertState: st,
      confirmedMissingItems: [...miss],
      ppeStatus: { HARD_HAT: hat, SAFETY_VEST: vest },
      boundingBox: { x1: l / W, y1: t / H, x2: r / W, y2: b / H },
    }),
  );

  const previousOffsets = new Map([
    [1, { x: 6, y: 138, width: 81, slot: 'bottom-left-outside' as const }],
    [2, { x: 16, y: -31, width: 31, slot: 'top-left-outside' as const }],
    [3, { x: 0, y: -22, width: 31, slot: 'top-left-outside' as const }],
    [4, { x: -12, y: priorY, width: 81, slot: 'bottom-left-outside' as const }],
    [5, { x: -27, y: -22, width: 31, slot: 'top-left-outside' as const }],
  ]);

  const placed = computeOverlayLabels(dets, 'ppe', {
    canvasWidth: W,
    canvasHeight: H,
    paddingX: 3,
    margin: 4,
    locale: 'vi',
    measureTextWidth: (s) => (s.length > 5 ? 75 : 25),
    previousOffsets,
  });

  // The wider warning must leave room for the new track below it.
  expect(placed.every((item) => item.badge !== null)).toBe(true);
  for (const [i, item] of placed.entries()) {
    const r = item.badge!.rect;
    for (const other of placed) {
      expect(doRectanglesIntersect(r, other.boxPx)).toBe(false);
    }
    for (const other of placed.slice(i + 1)) {
      expect(doRectanglesIntersect(r, other.badge!.rect)).toBe(false);
    }
  }
});

it('keeps a clear quarter-row stem when a warning clears beside a taller neighbour', () => {
  const boxes = [
    [120, 100, 160, 200],
    [134, 42, 190, 93],
    [84, 120, 143, 229],
  ] as const;
  const detections = boxes.map(([l, t, r, b], i) =>
    createMockDetection({
      trackId: i + 1,
      alertState: i ? 'CONFIRMED' : 'COMPLIANT',
      confirmedMissingItems: i ? ['HARD_HAT'] : [],
      ppeStatus: { HARD_HAT: i ? 'MISSING' : 'PRESENT', SAFETY_VEST: 'PRESENT' },
      boundingBox: { x1: l / 320, y1: t / 300, x2: r / 320, y2: b / 300 },
    }),
  );
  const placed = computeOverlayLabels(detections, 'ppe', {
    canvasWidth: 320,
    canvasHeight: 300,
    margin: 4,
    paddingX: 3,
    locale: 'vi',
    measureTextWidth: (s) => (s.length <= 3 ? 25 : 75),
    previousOffsets: new Map([
      [1, { x: 0, y: 109.5, width: 81, slot: 'bottom-left-outside' as const }],
    ]),
  });
  const badge = placed[0]!.badge!;
  expect(badge.rect.top).toBeCloseTo(209.5);
  expect(badge.leader?.x).toBeGreaterThan(143);
  expect(badge.isShort).toBe(false);
});

it('preserves visible warnings when the largest jump cannot be fixed by moving its owner first', () => {
  const scene = (positions: [number, number][]) =>
    positions.map(([x, y], i) =>
      createMockDetection({
        trackId: i + 1,
        boundingBox: { x1: x / 32, x2: (x + 5) / 32, y1: y / 18, y2: (y + 6) / 18 },
        alertState: i === 0 ? 'CONFIRMED' : 'COMPLIANT',
        ppeStatus: { HARD_HAT: i === 0 ? 'MISSING' : 'PRESENT', SAFETY_VEST: 'PRESENT' },
        confirmedMissingItems: i === 0 ? ['HARD_HAT'] : [],
      }),
    );
  const options = {
    canvasWidth: 320,
    canvasHeight: 180,
    measureTextWidth: (text: string) => text.length * 6,
  };
  const previous = computeOverlayLabels(
    scene([
      [3, 6],
      [11, 3],
      [20, 5],
    ]),
    'ppe',
    options,
  );
  const previousOffsets = new Map(
    previous.map(({ trackId, badge, boxPx }) => [
      trackId!,
      {
        x: badge!.rect.left - boxPx.left,
        y: badge!.rect.top - boxPx.top,
        width: badge!.rect.width,
        slot: badge!.slot,
      },
    ]),
  );
  const current = computeOverlayLabels(
    scene([
      [4, 6],
      [11, 2],
      [19, 6],
    ]),
    'ppe',
    { ...options, previousOffsets },
  );
  expect(current[0]!.badge!.text).toContain('Thiếu Mũ');
  for (const { trackId, badge, boxPx } of current) {
    const old = previousOffsets.get(trackId!)!;
    expect(
      Math.hypot(badge!.rect.left - boxPx.left - old.x, badge!.rect.top - boxPx.top - old.y),
    ).toBeLessThan(4);
  }
});

it('keeps a narrow confirmed track linked in a crowded thumbnail when two rows are blocked', () => {
  const people = [
    [23, 8],
    [22, 7],
    [4, 9],
    [1, 12],
    [15, 2],
  ] as const;
  const labels = computeOverlayLabels(
    people.map(([x, y], i) =>
      createMockDetection({
        trackId: i + 1,
        boundingBox: { x1: x / 32, x2: (x + 2) / 32, y1: y / 18, y2: (y + 4) / 18 },
        alertState: i < 4 ? 'CONFIRMED' : 'COMPLIANT',
        ppeStatus: { HARD_HAT: i < 4 ? 'MISSING' : 'PRESENT', SAFETY_VEST: 'PRESENT' },
        confirmedMissingItems: i < 4 ? ['HARD_HAT'] : [],
      }),
    ),
    'ppe',
    { canvasWidth: 160, canvasHeight: 180, measureTextWidth: (text) => text.length * 6 },
  );
  const target = labels[3]!;
  expect(target.badge?.text).toBe('#4');
  expect(target.badge?.leader?.bottom).toBe(target.boxPx.top);
  for (const other of labels) {
    expect(doRectanglesIntersect(target.badge!.rect, other.boxPx)).toBe(false);
    if (other !== target)
      expect(doRectanglesIntersect(target.badge!.rect, other.badge!.rect)).toBe(false);
  }
});

it('keeps full warnings anchored when two badges cross rows and another ID cannot fit', () => {
  const scene = (points: [number, number][]) =>
    points.map(([x, y], i) =>
      createMockDetection({
        trackId: i + 1,
        boundingBox: { x1: x / 32, x2: (x + 4) / 32, y1: y / 18, y2: (y + 4) / 18 },
        alertState: i < 4 ? 'CONFIRMED' : 'COMPLIANT',
        ppeStatus: { HARD_HAT: i < 4 ? 'MISSING' : 'PRESENT', SAFETY_VEST: 'PRESENT' },
        confirmedMissingItems: i < 4 ? ['HARD_HAT'] : [],
      }),
    );
  const options = {
    canvasWidth: 320,
    canvasHeight: 180,
    measureTextWidth: (text: string) => text.length * 6,
  };
  const previous = computeOverlayLabels(
    scene([
      [12, 11],
      [6, 11],
      [14, 7],
      [2, 12],
      [9, 11],
      [5, 11],
    ]),
    'ppe',
    options,
  );
  const previousOffsets = new Map(
    previous.flatMap(({ trackId, badge, boxPx }) =>
      badge
        ? [
            [
              trackId!,
              {
                x: badge.rect.left - boxPx.left,
                y: badge.rect.top - boxPx.top,
                width: badge.rect.width,
                slot: badge.slot,
              },
            ] as const,
          ]
        : [],
    ),
  );
  const labels = computeOverlayLabels(
    scene([
      [12, 12],
      [5, 10],
      [14, 7],
      [1, 11],
      [10, 11],
      [5, 11],
    ]),
    'ppe',
    { ...options, previousOffsets },
  );
  for (const item of labels.slice(0, 4)) expect(item.badge?.isShort).toBe(false);
  const { badge, boxPx } = labels[0]!;
  const old = previousOffsets.get(1)!;
  expect(
    Math.hypot(badge!.rect.left - boxPx.left - old.x, badge!.rect.top - boxPx.top - old.y),
  ).toBeLessThan(18);
});

it.each([[22,false],[26,false],[22,true],[26,true]] as const)(
  'keeps the warning and fitting Face suggestion with a %i px crowd ID, compact %s',
  (idWidth, compactTrack) => {
    const boxes = [
      [0.46, 0.3, 0.51, 0.65],
      [0.28, 0.26, 0.453, 0.67],
      [0.516, 0.26, 0.69, 0.67],
      [0.28, 0.74, 0.69, 0.9],
    ] as const;
    const people = boxes.map(([x1, y1, x2, y2], i) =>
      createMockDetection({
        trackId: 921 + i,
        active: true,
        boundingBox: { x1, y1, x2, y2 },
        alertState: i ? 'UNKNOWN' : 'CONFIRMED',
        confirmedMissingItems: i ? [] : ['HARD_HAT'],
        ppeStatus: { HARD_HAT: i ? 'UNKNOWN' : 'MISSING', SAFETY_VEST: i ? 'UNKNOWN' : 'PRESENT' },
      }),
    );
    let warningWidth = 88;
    const options = {
      compactTrack,
      canvasWidth: 640,
      canvasHeight: 360,
      measureTextWidth: (text: string) =>
        text.includes('QA Demo') ? 186 : text.length > 4 ? warningWidth : idWidth,
    };
    let previousOffsets = labelOffsets(
      'ppe',
      computeOverlayLabels(people.filter((_, i) => i === 0 || i === 3), 'ppe', options),
    );
    for (const visible of [true, true, false]) {
      if (!visible) warningWidth += 2;
      const placed = computeOverlayLabels(people, 'ppe', {
        ...options,
        previousOffsets,
        liveSuggestions: visible ? new Map([[921, 'Gợi ý: QA Demo']]) : undefined,
      });
      const badge = placed[0]?.badge;
      if (!badge) throw new Error('Expected the target PPE badge');
      expect(badge.text).toContain(compactTrack ? '#921' : 'Mũ');
      expect(badge.text.includes('QA Demo')).toBe(visible);
      if (visible) expect(badge.isShort).toBe(false);
      if (!compactTrack || visible) expect(badge.leader).toBeDefined();
      for (const other of placed.slice(1)) {
        expect(other.badge).toBeDefined();
        expect(doRectanglesIntersect(badge.rect, other.boxPx)).toBe(false);
        if (other.badge) expect(doRectanglesIntersect(badge.rect, other.badge.rect)).toBe(false);
      }
      previousOffsets = labelOffsets('ppe', placed);
    }
  },
);
