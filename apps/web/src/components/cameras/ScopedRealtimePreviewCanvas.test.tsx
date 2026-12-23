// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '../../i18n';
import {
  POSITIVE_PPE_OBJECT_CLASSES,
  NEGATIVE_PPE_OBJECT_CLASSES,
  SUPPLEMENTAL_POSITIVE_MODEL_OBJECT_CLASSES,
  parseScopedRealtimePreview,
  filterTrackedObjectConflicts,
  type ScopedDecodedPreview,
} from './scopedRealtimePreview';
import { ScopedRealtimePreviewCanvas } from './ScopedRealtimePreviewCanvas';

interface MockCanvasContext {
  font: string;
  textBaseline: string;
  strokeStyle: string;
  fillStyle: string;
  lineWidth: number;
  drawImage: ReturnType<typeof vi.fn>;
  beginPath: ReturnType<typeof vi.fn>;
  moveTo: ReturnType<typeof vi.fn>;
  lineTo: ReturnType<typeof vi.fn>;
  closePath: ReturnType<typeof vi.fn>;
  stroke: ReturnType<typeof vi.fn>;
  strokeRect: ReturnType<typeof vi.fn>;
  fillRect: ReturnType<typeof vi.fn>;
  fillText: ReturnType<typeof vi.fn>;
  measureText: ReturnType<typeof vi.fn>;
}

function createMockCanvasContext(): MockCanvasContext {
  return {
    font: '',
    textBaseline: 'alphabetic',
    strokeStyle: '',
    fillStyle: '',
    lineWidth: 1,
    drawImage: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    closePath: vi.fn(),
    stroke: vi.fn(),
    strokeRect: vi.fn(),
    fillRect: vi.fn(),
    fillText: vi.fn(),
    measureText: vi.fn((text: string) => ({ width: text.length * 6 })),
  };
}

function makePreviewFixture(overrides?: {
  sessionId?: string;
  sequenceNumber?: string;
  cameraExternalId?: string;
  width?: number;
  height?: number;
  zoneAnchor?: 'BOTTOM_CENTER' | 'BOX_CENTER';
}): ScopedDecodedPreview {
  const width = overrides?.width ?? 640;
  const height = overrides?.height ?? 480;
  const image = document.createElement('img');
  image.width = width;
  image.height = height;

  const frame = parseScopedRealtimePreview({
    type: 'frame',
    previewVersion: 1,
    sessionId: overrides?.sessionId ?? '11111111-1111-4111-8111-111111111111',
    sequenceNumber: overrides?.sequenceNumber ?? '10',
    cameraExternalId: overrides?.cameraExternalId ?? 'cam-north-01',
    capturedAt: '2026-11-03T10:00:00.000Z',
    width,
    height,
    imageDataUrl: 'data:image/jpeg;base64,AA==',
    ...(overrides?.zoneAnchor !== undefined ? { zoneAnchor: overrides.zoneAnchor } : {}),
    zonePolygons: [
      {
        regionId: 'region-alpha',
        geometryVersion: 2,
        coordinates: [
          [0.1, 0.1],
          [0.5, 0.1],
          [0.5, 0.5],
        ],
      },
    ],
    detections: [
      {
        trackId: 7,
        confidence: 0.94,
        active: true,
        label: 'Person #7',
        regionId: 'region-alpha',
        boundingBox: {
          x1: 0.2,
          y1: 0.2,
          x2: 0.4,
          y2: 0.7,
          coordinateSpace: 'NORMALIZED_0_1',
        },
        ppeStatus: {
          HARD_HAT: 'UNKNOWN',
          SAFETY_VEST: 'UNKNOWN',
          GLOVES: 'UNKNOWN',
        },
        alertState: 'UNKNOWN',
      },
    ],
    zoneDetections: [
      {
        trackId: 9,
        confidence: 0.91,
        active: true,
        label: 'Zone entry observed',
        regionId: 'region-alpha',
        boundingBox: {
          x1: 0.25,
          y1: 0.25,
          x2: 0.45,
          y2: 0.75,
          coordinateSpace: 'NORMALIZED_0_1',
        },
        ppeStatus: {
          HARD_HAT: 'UNKNOWN',
          SAFETY_VEST: 'UNKNOWN',
        },
        alertState: 'UNKNOWN',
      },
    ],
    modelObjects: {
      modelFamily: 'yolo11s',
      experimental: true,
      scope: 'OBJECT_DETECTION_ONLY',
      artifactId: 'yolo11s-ppe-v1',
      artifactSha256: 'a'.repeat(64),
      detections: [
        {
          classId: 1,
          className: POSITIVE_PPE_OBJECT_CLASSES[0], // 'Hardhat'
          confidence: 0.92,
          boundingBox: {
            x1: 0.22,
            y1: 0.21,
            x2: 0.3,
            y2: 0.3,
            coordinateSpace: 'NORMALIZED_0_1',
          },
        },
        {
          classId: 3,
          className: POSITIVE_PPE_OBJECT_CLASSES[1], // 'Safety Vest'
          confidence: 0.85,
          boundingBox: {
            x1: 0.22,
            y1: 0.32,
            x2: 0.36,
            y2: 0.52,
            coordinateSpace: 'NORMALIZED_0_1',
          },
        },
        {
          classId: 2,
          className: NEGATIVE_PPE_OBJECT_CLASSES[0], // 'NO-Hardhat'
          confidence: 0.88,
          boundingBox: {
            x1: 0.6,
            y1: 0.2,
            x2: 0.7,
            y2: 0.32,
            coordinateSpace: 'NORMALIZED_0_1',
          },
        },
        {
          classId: 0,
          className: 'Person',
          confidence: 0.96,
          boundingBox: {
            x1: 0.58,
            y1: 0.18,
            x2: 0.75,
            y2: 0.78,
            coordinateSpace: 'NORMALIZED_0_1',
          },
        },
      ],
    },
  });

  return { frame, image };
}

describe('ScopedRealtimePreviewCanvas software draw-call and accessible DOM boundaries', () => {
  it('keeps only a compact upper mask on a single tracked wearer', () => {
    const { detections } = makePreviewFixture().frame;
    const mask = (y1: number, y2: number) =>
      ({
        classId: 11,
        className: 'Mask',
        confidence: 0.88,
        boundingBox: { x1: 0.26, x2: 0.34, y1, y2, coordinateSpace: 'NORMALIZED_0_1' as const },
      }) as const;
    const mouth = mask(0.28, 0.34);
    const objects = {
      modelFamily: 'yolo11s',
      experimental: true,
      scope: 'OBJECT_DETECTION_ONLY',
      artifactId: 'person-anchored-ppe',
      artifactSha256: 'c'.repeat(64),
      detections: [mouth, mask(0.2, 0.42), mask(0.55, 0.6)],
    } satisfies Parameters<typeof filterTrackedObjectConflicts>[0];
    expect(filterTrackedObjectConflicts(objects, detections).detections).toEqual([mouth]);
    expect(
      filterTrackedObjectConflicts(objects, [...detections, ...detections]).detections,
    ).toEqual([]);
  });
  let mockCtx: MockCanvasContext;

  it('requires one confirmed wearer for glasses in both the image and accessible summary', () => {
    const base = makePreviewFixture();
    const person = base.frame.detections[0]!;
    const wearer = { ...person, ppeStatus: { ...person.ppeStatus, GOGGLES: 'PRESENT' as const } };
    const draw = (detections: typeof base.frame.detections) => (
      <ScopedRealtimePreviewCanvas
        mode="ppe"
        showModelObjects
        modelObjectMode="supplemental-positive"
        filterClasses={SUPPLEMENTAL_POSITIVE_MODEL_OBJECT_CLASSES}
        preview={{
          ...base,
          frame: {
            ...base.frame,
            detections,
            modelObjects: {
              modelFamily: 'yolo11s',
              experimental: true,
              scope: 'OBJECT_DETECTION_ONLY',
              artifactId: 'person-anchored-ppe',
              artifactSha256: 'c'.repeat(64),
              detections: [
                {
                  classId: 9,
                  className: 'Goggles',
                  confidence: 0.81,
                  boundingBox: {
                    x1: 0.26,
                    x2: 0.34,
                    y1: 0.23,
                    y2: 0.28,
                    coordinateSpace: 'NORMALIZED_0_1',
                  },
                },
              ],
            },
          },
        }}
      />
    );
    const { rerender, container } = render(draw([wearer]));
    const painted = () =>
      mockCtx.fillText.mock.calls.some(([label]) => String(label).includes('81%'));
    expect(painted()).toBe(true);
    expect(container.textContent).toContain('81%');
    for (const people of [[], [person], [wearer, { ...person, trackId: 8 }]]) {
      mockCtx.fillText.mockClear();
      rerender(draw(people));
      expect(painted()).toBe(false);
      expect(container.textContent).not.toContain('81%');
    }
  });

  beforeEach(async () => {
    await i18n.changeLanguage('en');
    mockCtx = createMockCanvasContext();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
      () => mockCtx as unknown as CanvasRenderingContext2D,
    );
  });

  afterEach(async () => {
    cleanup();
    await i18n.changeLanguage('en');
    vi.restoreAllMocks();
  });

  it.each(['ppe', 'zone'] as const)(
    'holds the clear edge in %s snapshots without borrowing a previous session or stale frame',
    (mode) => {
      const draw = (time: number, session = false) => {
        const preview = makePreviewFixture({
          height: 360,
          sequenceNumber: String(time),
          ...(session ? { sessionId: '22222222-2222-4222-8222-222222222222' } : {}),
        });
        const key = mode === 'ppe' ? 'detections' : 'zoneDetections';
        const person = preview.frame[key][0]!;
        const left = time === 0 ? 128 : 400;
        const frame = {
          ...preview.frame,
          capturedAt: new Date(Date.parse(preview.frame.capturedAt) + time).toISOString(),
          [key]: [
            { ...person, trackId: 7, boundingBox: { x1: 0.25, x2: 0.5, y1: 0.25, y2: 0.75 } },
            {
              ...person,
              trackId: 8,
              boundingBox: { x1: left / 640, x2: (left + 210) / 640, y1: 0.05, y2: 0.25 },
            },
          ],
        };
        return <ScopedRealtimePreviewCanvas preview={{ ...preview, frame }} mode={mode} />;
      };
      const { rerender } = render(draw(0));
      const labelY = () =>
        mockCtx.fillText.mock.calls.find(([text]) => String(text).includes('#7'))?.[2];
      const first = labelY();
      expect(first).toBeGreaterThan(200);
      mockCtx.fillText.mockClear();
      rerender(draw(300));
      expect(labelY()).toBeCloseTo(first);
      mockCtx.fillText.mockClear();
      rerender(draw(400, true));
      expect(labelY()).toBeLessThan(200);
      rerender(draw(0));
      mockCtx.fillText.mockClear();
      rerender(draw(1000));
      expect(labelY()).toBeLessThan(200);
    },
  );

  it('keeps separate edges for the same track in overlapping zones through reorder and exit', () => {
    const fixture = makePreviewFixture();
    const draw = (ms: number, regions: string[]) => {
      const frame = {
        ...fixture.frame,
        sequenceNumber: String(ms),
        capturedAt: new Date(Date.parse(fixture.frame.capturedAt) + ms).toISOString(),
        zoneDetections: regions.map((regionId) => ({
          ...fixture.frame.zoneDetections[0]!,
          regionId,
          label: 'Zone ' + regionId,
          trackId: 7,
          boundingBox: { x1: 0.25, x2: 0.5, y1: 0.25, y2: 0.75 },
        })),
      };
      return <ScopedRealtimePreviewCanvas mode="zone" preview={{ ...fixture, frame }} />;
    };
    const position = (region: string) =>
      mockCtx.fillText.mock.calls
        .find(([label]) => String(label).includes('Zone ' + region))
        ?.slice(1, 3);
    const { rerender } = render(draw(0, ['A', 'B']));
    const first = position('A'),
      second = position('B');
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    expect(first).not.toEqual(second);
    for (const ms of [0, 100, 200]) {
      mockCtx.fillText.mockClear();
      rerender(draw(ms, ms === 0 ? ['A', 'B'] : ms === 100 ? ['B', 'A'] : ['A']));
      expect(position('A')).toEqual(first);
      expect(position('B')).toEqual(ms === 200 ? undefined : second);
    }
  });

  it('resets canvas dimensions per frame, draws synchronized image and person overlays, and strokes zone polygons only in zone mode', () => {
    const firstPreview = makePreviewFixture();
    const { rerender } = render(<ScopedRealtimePreviewCanvas preview={firstPreview} mode="ppe" />);

    const canvas = screen.getByRole('region') as HTMLCanvasElement;
    expect(canvas.width).toBe(640);
    expect(canvas.height).toBe(480);
    expect(canvas.getAttribute('data-frame-id')).toBe('11111111-1111-4111-8111-111111111111:10');
    expect(mockCtx.drawImage).toHaveBeenCalledWith(firstPreview.image, 0, 0, 640, 480);
    expect(mockCtx.beginPath).not.toHaveBeenCalled();
    expect(screen.queryByText('Observation boundaries · access policy is not shown')).toBeNull();

    // Person bounding box (0.2*640=128, 0.2*480=96, 0.2*640=128, 0.5*480=240)
    const personBox = mockCtx.strokeRect.mock.calls[0]!;
    expect(personBox.slice(0, 3)).toEqual([128, 96, 128]);
    expect(personBox[3]).toBeCloseTo(240, 10);

    // Switch to a second camera frame in zone mode with new dimensions (800x600)
    const secondPreview = makePreviewFixture({
      sessionId: '22222222-2222-4222-8222-222222222222',
      sequenceNumber: '11',
      cameraExternalId: 'cam-south-02',
      width: 800,
      height: 600,
    });

    rerender(<ScopedRealtimePreviewCanvas preview={secondPreview} mode="zone" />);

    expect(canvas.width).toBe(800);
    expect(canvas.height).toBe(600);
    expect(canvas.getAttribute('data-frame-id')).toBe('22222222-2222-4222-8222-222222222222:11');
    expect(mockCtx.drawImage).toHaveBeenLastCalledWith(secondPreview.image, 0, 0, 800, 600);
    expect(mockCtx.beginPath).toHaveBeenCalledTimes(1);
    expect(mockCtx.moveTo).toHaveBeenCalledWith(80, 60);
    expect(mockCtx.lineTo).toHaveBeenCalledWith(400, 60);
    expect(mockCtx.lineTo).toHaveBeenCalledWith(400, 300);
    expect(mockCtx.closePath).toHaveBeenCalledTimes(1);
    expect(mockCtx.stroke).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Observation boundaries · access policy is not shown')).toBeTruthy();
  });

  it('shows the zone anchor for a person before any zone entry is emitted', () => {
    const preview = makePreviewFixture();
    preview.frame.zoneDetections = [];
    render(<ScopedRealtimePreviewCanvas preview={preview} mode="zone" />);
    // Person #7: bottom-center (192, 336), independent of zone-entry detections.
    expect(mockCtx.fillRect).toHaveBeenCalledWith(189, 333, 6, 6);
    expect(screen.getByText(/Bottom-center marker/)).toBeTruthy();
  });

  it('draws box-center anchor and matching EN/VI help copy when zoneAnchor is BOX_CENTER, while BOTTOM_CENTER stays bottom-center', async () => {
    const boxCenterPreview = makePreviewFixture({ zoneAnchor: 'BOX_CENTER' });
    boxCenterPreview.frame.zoneDetections = [];
    const { rerender } = render(
      <ScopedRealtimePreviewCanvas preview={boxCenterPreview} mode="zone" />,
    );
    // Person #7 box: x=[0.2, 0.4], y=[0.2, 0.7] on 640x480 -> box-center (192, 216)
    expect(mockCtx.fillRect).toHaveBeenCalledWith(189, 213, 6, 6);
    expect(mockCtx.fillRect).not.toHaveBeenCalledWith(189, 333, 6, 6);
    expect(screen.getByText(/Box-center marker/)).toBeTruthy();

    await act(async () => {
      await i18n.changeLanguage('vi');
    });
    expect(screen.getByText(/Điểm xanh tâm khung/)).toBeTruthy();

    mockCtx.fillRect.mockClear();
    const bottomCenterPreview = makePreviewFixture({ zoneAnchor: 'BOTTOM_CENTER' });
    bottomCenterPreview.frame.zoneDetections = [];
    rerender(<ScopedRealtimePreviewCanvas preview={bottomCenterPreview} mode="zone" />);
    expect(mockCtx.fillRect).toHaveBeenCalledWith(189, 333, 6, 6);
    expect(mockCtx.fillRect).not.toHaveBeenCalledWith(189, 213, 6, 6);
    expect(screen.getByText(/Điểm xanh giữa đáy khung/)).toBeTruthy();
  });

  it('respects showModelObjects off/on and filterClasses presets without turning raw detector boxes into wearer verdicts', () => {
    const positiveClassPrimary = POSITIVE_PPE_OBJECT_CLASSES[0];
    const positiveClassSecondary = POSITIVE_PPE_OBJECT_CLASSES[1];
    const negativeClassPrimary = NEGATIVE_PPE_OBJECT_CLASSES[0];
    const preview = makePreviewFixture();

    const { rerender } = render(
      <ScopedRealtimePreviewCanvas preview={preview} mode="ppe" showModelObjects={false} />,
    );

    const textsWhenOff = mockCtx.fillText.mock.calls.map((call) => String(call[0]));
    expect(textsWhenOff).toContain('Track #7 · Unclear');
    expect(textsWhenOff.some((t) => t.includes(`${positiveClassPrimary} 92%`))).toBe(false);
    expect(textsWhenOff.some((t) => t.includes(`${negativeClassPrimary} 88%`))).toBe(false);

    mockCtx.fillText.mockClear();
    mockCtx.strokeRect.mockClear();

    rerender(<ScopedRealtimePreviewCanvas preview={preview} mode="ppe" showModelObjects={true} />);

    const textsWhenOn = mockCtx.fillText.mock.calls.map((call) => String(call[0]));
    expect(textsWhenOn).toContain(`${positiveClassPrimary} 92%`);
    expect(textsWhenOn).toContain(`${positiveClassSecondary} 85%`);
    expect(textsWhenOn).toContain(`${negativeClassPrimary} 88%`);
    expect(textsWhenOn).toContain('Person 96%');

    mockCtx.fillText.mockClear();

    // Filter to only positiveClassPrimary: secondary positive PPE class is hidden, while negative & Person still render
    rerender(
      <ScopedRealtimePreviewCanvas
        preview={preview}
        mode="ppe"
        showModelObjects={true}
        filterClasses={[positiveClassPrimary]}
      />,
    );

    const textsWhenFiltered = mockCtx.fillText.mock.calls.map((call) => String(call[0]));
    expect(textsWhenFiltered).toContain(`${positiveClassPrimary} 92%`);
    expect(textsWhenFiltered).not.toContain(`${positiveClassSecondary} 85%`);
    expect(textsWhenFiltered).toContain(`${negativeClassPrimary} 88%`);
    expect(textsWhenFiltered).toContain('Person 96%');
    // Wearer badge remains UNKNOWN ('Track #7 · Unclear') despite raw positive object detection
    expect(textsWhenFiltered).toContain('Track #7 · Unclear');
  });

  it('renders accessible current-frame summaries in EN and VI, preserves UNKNOWN wearer states, gates object summaries on showModelObjects, and exposes frame observation details', async () => {
    const positiveClassPrimary = POSITIVE_PPE_OBJECT_CLASSES[0];
    const preview = makePreviewFixture();

    const { rerender } = render(<ScopedRealtimePreviewCanvas preview={preview} mode="ppe" />);

    const srList = screen.getByRole('list', { name: 'Current frame observations' });
    expect(srList.textContent).toContain(
      'Track #7: Insufficient technical evidence to determine PPE in this frame.',
    );
    // Default showModelObjects=false hides raw object summaries from sr-only (same gate as painter)
    expect(srList.textContent).not.toContain(`Experimental object: ${positiveClassPrimary}`);
    expect(srList.textContent).not.toMatch(/worker/i);

    rerender(<ScopedRealtimePreviewCanvas preview={preview} mode="ppe" showModelObjects={true} />);
    expect(srList.textContent).toContain(`Experimental object: ${positiveClassPrimary} (92%).`);

    const detailsRegion = screen.getByLabelText('Frame observation details');
    expect(detailsRegion.textContent).toContain('Frame (1 observation(s))');
    expect(detailsRegion.textContent).toContain('Track #7');
    expect(detailsRegion.textContent).toContain('(Region: region-alpha)');
    expect(detailsRegion.textContent).toContain('Box px: [128, 96, 128×240]');

    mockCtx.fillText.mockClear();
    await act(async () => {
      await i18n.changeLanguage('vi');
    });
    expect(
      screen.getByRole('list', { name: 'Các quan sát trong khung hình hiện tại' }).textContent,
    ).toContain(
      'Track #7: Chưa đủ bằng chứng kỹ thuật để xác định trang bị bảo hộ trong khung hình này.',
    );
    expect(mockCtx.fillText.mock.calls.map((call) => String(call[0]))).toContain(
      'Track #7 · Chưa rõ',
    );

    await act(async () => {
      await i18n.changeLanguage('en');
    });
    rerender(<ScopedRealtimePreviewCanvas preview={preview} mode="zone" showModelObjects={true} />);
    expect(srList.textContent).toContain('Track #9 · Region: region-alpha: Zone entry observed.');
    expect(srList.textContent).not.toContain(`Experimental object: ${positiveClassPrimary}`);
  });

  it('draws ONLY supplemental positive IDs (5,7,9,11,13,14) with plain VI/EN object labels in supplemental-positive mode, excluding 0..4 and negatives 6,8,10,12', async () => {
    const base = makePreviewFixture();
    const preview: ScopedDecodedPreview = {
      ...base,
      frame: {
        ...base.frame,
        modelObjects: {
          modelFamily: 'yolo11s',
          experimental: true,
          scope: 'OBJECT_DETECTION_ONLY',
          artifactId: 'person-anchored-ppe',
          artifactSha256: 'c'.repeat(64),
          detections: (
            [
              { classId: 0, className: 'Person', confidence: 0.96 },
              { classId: 1, className: 'Hardhat', confidence: 0.92 },
              { classId: 3, className: 'Safety Vest', confidence: 0.91 },
              { classId: 5, className: 'Gloves', confidence: 0.81 },
              { classId: 6, className: 'NO-Gloves', confidence: 0.77 },
              { classId: 11, className: 'Mask', confidence: 0.79 },
              { classId: 12, className: 'NO-Mask', confidence: 0.74 },
              { classId: 13, className: 'fullbody-Harness', confidence: 0.66 },
              { classId: 14, className: 'Lanyard-Hook', confidence: 0.84 },
            ] as const
          ).map((d, idx) => ({
            ...d,
            boundingBox: {
              x1: 0.1 + idx * 0.03,
              y1: d.className === 'Mask' ? 0.23 : 0.1,
              x2: 0.2 + idx * 0.03,
              y2: 0.3,
              coordinateSpace: 'NORMALIZED_0_1' as const,
            },
          })),
        },
      },
    };

    await act(async () => {
      await i18n.changeLanguage('vi');
    });
    const { rerender } = render(
      <ScopedRealtimePreviewCanvas
        preview={preview}
        mode="ppe"
        showModelObjects={true}
        modelObjectMode="supplemental-positive"
        filterClasses={SUPPLEMENTAL_POSITIVE_MODEL_OBJECT_CLASSES}
      />,
    );

    const texts = mockCtx.fillText.mock.calls.map((c) => String(c[0]));
    expect(texts).toContain('Găng tay 81%');
    expect(texts).toContain('Khẩu trang 79%');
    expect(texts).toContain('Dây đai toàn thân 66%');
    expect(texts).toContain('Móc dây an toàn 84%');
    const equipmentTags = mockCtx.fillText.mock.calls.filter(
      ([label]) => label === 'Dây đai toàn thân 66%' || label === 'Móc dây an toàn 84%',
    );
    expect(Math.abs(equipmentTags[0]![2] - equipmentTags[1]![2])).toBeGreaterThanOrEqual(14);
    expect(texts.some((t) => t.includes('Person'))).toBe(false);
    expect(texts.some((t) => t.includes('Hardhat'))).toBe(false);
    expect(texts.some((t) => t.includes('Safety Vest'))).toBe(false);
    expect(texts.some((t) => t.includes('NO-Gloves'))).toBe(false);
    expect(texts.some((t) => t.includes('NO-Mask'))).toBe(false);
    // Tracked wearer badge stays unchanged
    expect(texts).toContain('Track #7 · Chưa rõ');

    // Snapshot sr-only parity: matches filtered supplemental objects only (excludes Person/core/negatives)
    const viSr = screen.getByRole('list', { name: 'Các quan sát trong khung hình hiện tại' });
    expect(viSr.textContent).toContain('Khẩu trang (79%).');
    expect(viSr.textContent).toContain('Móc dây an toàn (84%).');
    expect(viSr.textContent).not.toContain('Person');
    expect(viSr.textContent).not.toContain('Hardhat');
    expect(viSr.textContent).not.toContain('NO-Mask');

    const person = preview.frame.detections[0]!;
    mockCtx.fillText.mockClear();
    rerender(
      <ScopedRealtimePreviewCanvas
        preview={{
          ...preview,
          frame: {
            ...preview.frame,
            detections: [
              {
                ...person,
                ppeStatus: { ...person.ppeStatus, GLOVES: 'MISSING' },
              },
            ],
          },
        }}
        mode="ppe"
        showModelObjects
        modelObjectMode="supplemental-positive"
      />,
    );
    expect(mockCtx.fillText.mock.calls.map(([label]) => label)).not.toContain('Găng tay 81%');
    expect(viSr.textContent).not.toContain('Găng tay (81%)');

    // Explicit modelObjectMode="supplemental-positive" keeps allowlist even with empty filterClasses=[]
    mockCtx.fillText.mockClear();
    rerender(
      <ScopedRealtimePreviewCanvas
        preview={preview}
        mode="ppe"
        showModelObjects={true}
        modelObjectMode="supplemental-positive"
        filterClasses={[]}
      />,
    );
    const emptyFilterTexts = mockCtx.fillText.mock.calls.map((c) => String(c[0]));
    expect(emptyFilterTexts).toContain('Khẩu trang 79%');
    expect(emptyFilterTexts.some((t) => t.includes('Person') || t.includes('NO-Mask'))).toBe(false);

    // Toggle OFF omits modelObjects from both canvas and sr-only
    mockCtx.fillText.mockClear();
    rerender(
      <ScopedRealtimePreviewCanvas
        preview={preview}
        mode="ppe"
        showModelObjects={false}
        modelObjectMode="supplemental-positive"
        filterClasses={SUPPLEMENTAL_POSITIVE_MODEL_OBJECT_CLASSES}
      />,
    );
    expect(mockCtx.fillText.mock.calls.some((c) => String(c[0]).includes('Khẩu trang'))).toBe(
      false,
    );
    expect(
      screen.getByRole('list', { name: 'Các quan sát trong khung hình hiện tại' }).textContent,
    ).not.toContain('Khẩu trang');

    // Zone mode omits modelObjects from both canvas and sr-only even when showModelObjects=true
    mockCtx.fillText.mockClear();
    rerender(
      <ScopedRealtimePreviewCanvas
        preview={preview}
        mode="zone"
        showModelObjects={true}
        modelObjectMode="supplemental-positive"
        filterClasses={SUPPLEMENTAL_POSITIVE_MODEL_OBJECT_CLASSES}
      />,
    );
    expect(mockCtx.fillText.mock.calls.some((c) => String(c[0]).includes('Khẩu trang'))).toBe(
      false,
    );
    expect(
      screen.getByRole('list', { name: 'Các quan sát trong khung hình hiện tại' }).textContent,
    ).not.toContain('Khẩu trang');
  });
});
