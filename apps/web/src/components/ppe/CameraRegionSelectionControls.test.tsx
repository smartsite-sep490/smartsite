// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CameraResponse, ZoneResponse } from '@smartsite/contracts/management';
import i18n, { LANGUAGE_STORAGE_KEY } from '../../i18n';
import {
  CameraRegionSelectionControls,
  type CameraRegionSelectionControlsProps,
} from './CameraRegionSelectionControls';

if (typeof globalThis.ResizeObserver !== 'function') {
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
}

const SITE_ID = '11111111-1111-4111-8111-111111111111';
const CAM_1_ID = '22222222-2222-4222-8222-222222222201';
const CAM_2_ID = '22222222-2222-4222-8222-222222222202';

function makeZone(
  overrides: Partial<ZoneResponse> & { id: string; code: string; name: string },
): ZoneResponse {
  return {
    siteId: SITE_ID,
    type: 'STANDARD',
    restrictionPolicy: 'NONE',
    requiredPpe: ['HARD_HAT'],
    configurationLocked: false,
    createdAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  };
}

function makeCamera(
  overrides: Partial<CameraResponse> & { id: string; code: string; name: string },
): CameraResponse {
  return {
    type: 'ZONE',
    gateId: null,
    siteId: SITE_ID,
    externalId: `ext-${overrides.code}`,
    status: 'ACTIVE',
    configurationVersion: 1,
    createdAt: '2026-12-01T00:00:00.000Z',
    ...overrides,
  };
}

function renderControls(overrides: Partial<CameraRegionSelectionControlsProps> = {}) {
  const defaultZones = [
    makeZone({
      id: '5f8a3b12-9012-4a67-8cde-123456789001',
      code: 'ZONE-5F8A3B12-9012-4A67-8CDE-123456789001',
      name: 'North Apron',
    }),
  ];
  const defaultCameras = [
    makeCamera({ id: CAM_1_ID, code: 'CAM-01', name: 'North Gate Camera' }),
    makeCamera({ id: CAM_2_ID, code: 'CAM-02', name: 'South Yard Camera' }),
  ];
  const props: CameraRegionSelectionControlsProps = {
    zones: defaultZones,
    selectedZoneId: defaultZones[0]!.id,
    onZoneChange: vi.fn(),
    selectedCameraId: CAM_1_ID,
    onCameraChange: vi.fn(),
    allFetchedCameras: defaultCameras,
    visibleActiveCameras: defaultCameras,
    cameraServerTotal: defaultCameras.length,
    isCamerasInitialLoading: false,
    cameraError: null,
    isCameraBaseError: false,
    isTransientNextCameraError: false,
    isFetchingCameras: false,
    hasNextCameraPage: false,
    onRetryInitialCameras: vi.fn(),
    onFetchNextCameras: vi.fn(),
    ...overrides,
  };
  return {
    ...render(<CameraRegionSelectionControls {...props} />),
    props,
  };
}

describe('CameraRegionSelectionControls usability, human-first Zone labels, touch targets, and keyboard navigation', () => {
  beforeEach(async () => {
    window.localStorage.setItem(LANGUAGE_STORAGE_KEY, 'en');
    await i18n.changeLanguage('en');
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('avoids exposing generated technical IDs as default Zone labels while keeping duplicate Zone names distinguishable (EN/VI)', async () => {
    const genCodeA = 'ZONE-5F8A3B12-9012-4A67-8CDE-123456789001';
    const genCodeB = 'ZONE-9D1C4E77-1111-4222-8333-ABCDEF012345';
    const genCodeC = 'ZONE-77777777-8888-4999-8AAA-BBBBBBBBBBBB';
    const genCodeD = 'ZONE-88888888-9999-4AAA-8BBB-CCCCCCCCCCCC';

    const zones = [
      // 1) Unique human name with generated UUID code -> shows human name only
      makeZone({ id: 'z-unique', code: genCodeA, name: 'North Crane' }),
      // 2) Zone whose name itself is a generated technical UUID -> falls back to readable Zone #N, never raw UUID
      makeZone({ id: 'z-raw-uuid', code: genCodeB, name: genCodeB }),
      // 3) Duplicate human names (including extra whitespace) with generated UUID codes -> distinguished without exposing UUIDs
      makeZone({ id: 'z-dup-gen-1', code: genCodeC, name: 'Loading Bay' }),
      makeZone({ id: 'z-dup-gen-2', code: genCodeD, name: 'Loading   Bay' }),
      // 4) Duplicate human names with short human-authored codes -> distinguished by human codes
      makeZone({ id: 'z-dup-human-1', code: 'GATE-A', name: 'East Gate' }),
      makeZone({ id: 'z-dup-human-2', code: 'GATE-B', name: 'East Gate' }),
    ];

    renderControls({ zones, selectedZoneId: 'z-unique' });

    const zoneSelect = screen.getByLabelText('Select Zone') as HTMLSelectElement;
    const optionTexts = Array.from(zoneSelect.options).map((opt) => opt.textContent ?? '');
    expect(optionTexts).toEqual([
      'North Crane',
      'Zone #2',
      'Loading Bay (#1)',
      'Loading Bay (#2)',
      'East Gate (GATE-A)',
      'East Gate (GATE-B)',
    ]);
    for (const label of optionTexts) {
      expect(label).not.toMatch(/5F8A3B12|9D1C4E77|77777777|88888888/i);
    }

    // Technical IDs stay tucked inside collapsed details for inspection on demand
    const techDetails = screen.getByTestId('region-zone-selection-tech') as HTMLDetailsElement;
    expect(techDetails.open).toBe(false);
    expect(techDetails.textContent).toContain(genCodeA);

    // Vietnamese fallback label parity
    await i18n.changeLanguage('vi');
    const viTexts = Array.from(
      (screen.getByLabelText('Chọn Khu vực') as HTMLSelectElement).options,
    ).map((opt) => opt.textContent ?? '');
    expect(viTexts[1]).toBe('Khu vực #2');
    expect(viTexts[2]).toBe('Loading Bay (#1)');
    expect(viTexts[3]).toBe('Loading Bay (#2)');
  });

  it('provides 44px mobile touch targets on selectors, technical-details disclosure, and camera pagination/retry buttons', () => {
    const { container } = renderControls({
      hasNextCameraPage: true,
      cameraServerTotal: 5,
    });

    const zoneTrigger = container.querySelector('[data-select-for="select-zone-link"]');
    const cameraTrigger = container.querySelector('[data-select-for="select-camera-link"]');
    expect(zoneTrigger?.className).toContain('min-h-11');
    expect(zoneTrigger?.className).toContain('h-auto');
    expect(cameraTrigger?.className).toContain('min-h-11');
    expect(cameraTrigger?.className).toContain('h-auto');

    const techSummary = screen.getByTestId('region-zone-selection-tech').querySelector('summary');
    expect(techSummary?.className).toContain('min-h-11');
    expect(techSummary?.className).toContain('focus-visible:outline');

    const loadMoreBtn = screen.getByRole('button', { name: 'Load more cameras' });
    expect(loadMoreBtn.className).toContain('min-h-11');

    cleanup();
    renderControls({
      visibleActiveCameras: [],
      allFetchedCameras: [],
      selectedCameraId: '',
      cameraError: { status: 503 },
      isCameraBaseError: true,
    });
    const retryBtn = screen.getByRole('button', { name: 'Retry loading cameras' });
    expect(retryBtn.className).toContain('min-h-11');
  });

  it('preserves keyboard navigation across Zone selector, technical details, Camera selector, and Load more button', async () => {
    const user = userEvent.setup();
    const onZoneChange = vi.fn();
    const onCameraChange = vi.fn();
    const onFetchNextCameras = vi.fn();
    const zones = [
      makeZone({ id: 'z-1', code: 'Z-01', name: 'Zone Alpha' }),
      makeZone({ id: 'z-2', code: 'Z-02', name: 'Zone Beta' }),
    ];

    renderControls({
      zones,
      selectedZoneId: 'z-1',
      onZoneChange,
      onCameraChange,
      hasNextCameraPage: true,
      cameraServerTotal: 4,
      onFetchNextCameras,
    });

    const zoneSelect = screen.getByLabelText('Select Zone');
    const techSummary = screen
      .getByTestId('region-zone-selection-tech')
      .querySelector('summary') as HTMLElement;
    const cameraSelect = screen.getByLabelText('Select Camera');
    const loadMoreBtn = screen.getByRole('button', { name: 'Load more cameras' });

    // Tab order moves predictably through controls
    await user.tab();
    expect(document.activeElement).toBe(zoneSelect);

    // Pure keyboard selection on SmartNativeSelect: ArrowDown opens, ArrowDown moves to Zone Beta, Enter selects & returns focus
    await user.keyboard('{ArrowDown}');
    expect(await screen.findByRole('option', { name: 'Zone Beta' })).toBeTruthy();
    await user.keyboard('{ArrowDown}{Enter}');
    expect(onZoneChange).toHaveBeenCalledWith('z-2');
    expect(document.activeElement).toBe(zoneSelect);

    // Tab advances to Technical IDs summary and then to Camera selector
    await user.tab();
    expect(document.activeElement).toBe(techSummary);
    await user.click(techSummary);
    expect((screen.getByTestId('region-zone-selection-tech') as HTMLDetailsElement).open).toBe(
      true,
    );

    await user.tab();
    expect(document.activeElement).toBe(cameraSelect);

    // Keyboard Escape closes an open Camera listbox without mutating selection and restores focus
    await user.keyboard('{ArrowDown}');
    expect(await screen.findByRole('option', { name: 'South Yard Camera (CAM-02)' })).toBeTruthy();
    await user.keyboard('{Escape}');
    expect(onCameraChange).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(cameraSelect);

    // Tab advances to Load more cameras button and Enter triggers pagination
    await user.tab();
    expect(document.activeElement).toBe(loadMoreBtn);
    await user.keyboard('{Enter}');
    expect(onFetchNextCameras).toHaveBeenCalledTimes(1);
  });

  it('keeps the same labels on duplicate cameras and Zones after a refresh changes their order', () => {
    const data = ['a', 'b'].map((id) => ({ id, code: 'ZONE-' + id.repeat(32), name: 'Gate' }));
    const labels = (rows: typeof data) => {
      const cameras = rows.map((row) => makeCamera(row));
      const view = renderControls({
        zones: rows.map((row) => makeZone(row)),
        selectedZoneId: 'a',
        visibleActiveCameras: cameras,
        allFetchedCameras: cameras,
        selectedCameraId: 'a',
      });
      const text = Array.from(
        view.container.querySelectorAll('option[value="a"]'),
        (option) => option.textContent,
      );
      view.unmount();
      return text;
    };
    const initial = labels(data);
    expect(initial).toHaveLength(2);
    expect(labels([...data].reverse())).toEqual(initial);
  });

  it('shows a clear placeholder option when no Zones are available without crashing', async () => {
    renderControls({ zones: [], selectedZoneId: '' });
    const zoneSelect = screen.getByLabelText('Select Zone') as HTMLSelectElement;
    expect(zoneSelect.disabled).toBe(true);
    expect(Array.from(zoneSelect.options).map((opt) => opt.textContent)).toEqual([
      'No Zones available',
    ]);

    await i18n.changeLanguage('vi');
    expect(
      Array.from((screen.getByLabelText('Chọn Khu vực') as HTMLSelectElement).options).map(
        (opt) => opt.textContent,
      ),
    ).toEqual(['Chưa có khu vực']);
  });
});
