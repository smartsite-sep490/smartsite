// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@smartsite/api-client';
import type { CameraApplicationStatus } from '@smartsite/contracts/camera-application-status';
import type { CameraResponse } from '@smartsite/contracts/management';
import i18n, { LANGUAGE_STORAGE_KEY } from '../../i18n';
import {
  CameraApplicationStatusSummary,
  type CameraApplicationStatusContext,
} from './CameraApplicationStatusSummary';

const SITE_ID = '11111111-1111-4111-8111-111111111111';
const CAMERA: CameraResponse = {
  type: 'ZONE',
  gateId: null,
  id: '00000000-0000-4000-8000-000000000101',
  siteId: SITE_ID,
  externalId: 'avr-laptop-demo',
  code: 'CAM-101',
  name: 'North Crane',
  status: 'ACTIVE',
  configurationVersion: 6,
  createdAt: '2026-11-01T00:00:00.000Z',
};

function renderSummary(
  status: CameraApplicationStatus | Error,
  options: {
    compact?: boolean;
    camera?: CameraResponse;
    onUnauthorized?: () => void;
    onReviewRegions?: (trigger: HTMLButtonElement) => void;
    onReviewSource?: (trigger: HTMLButtonElement) => void;
    onReviewPpe?: (trigger: HTMLButtonElement) => void;
  } = {},
) {
  const camera = options.camera ?? CAMERA;
  const getCameraApplicationStatus =
    status instanceof Error ? vi.fn().mockRejectedValue(status) : vi.fn().mockResolvedValue(status);
  const context: CameraApplicationStatusContext = {
    setupKey: ['camera-app-status-test'],
    token: 'token-valid',
    siteId: SITE_ID,
    client: { getCameraApplicationStatus },
    enabled: true,
    onUnauthorized: options.onUnauthorized ?? vi.fn(),
  };
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <CameraApplicationStatusSummary
        camera={camera}
        context={context}
        compact={options.compact ?? false}
        onReviewRegions={options.onReviewRegions}
        onReviewSource={options.onReviewSource}
        onReviewPpe={options.onReviewPpe}
      />
    </QueryClientProvider>,
  );
  return { getCameraApplicationStatus };
}

describe('CameraApplicationStatusSummary plain-language status & technical details', () => {
  beforeEach(async () => {
    window.localStorage.setItem(LANGUAGE_STORAGE_KEY, 'en');
    await i18n.changeLanguage('en');
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('offers a direct region review when the reference must be checked, without applying', async () => {
    const onReviewRegions = vi.fn();
    renderSummary(
      {
        siteId: SITE_ID,
        cameraId: CAMERA.id,
        desiredRevision: 6,
        reportedRevision: null,
        applicationState: 'UNCONFIRMED',
        viewValidity: 'NEEDS_REVALIDATION',
        reasonCode: 'VIEW_UNAVAILABLE',
        lastReceiptAt: null,
        observedAt: new Date().toISOString(),
      },
      { compact: true, onReviewRegions },
    );
    const review = await screen.findByRole('button', { name: 'Review camera view' });
    expect(onReviewRegions).not.toHaveBeenCalled();
    fireEvent.click(review);
    expect(onReviewRegions).toHaveBeenCalledWith(review);
  });

  it('shows plain EN/VI copy for PENDING and moves desired/reported versions, raw reason code, and timestamps inside collapsed Technical details while keeping actionable guidance outside', async () => {
    const nowIso = new Date().toISOString();
    renderSummary(
      {
        siteId: SITE_ID,
        cameraId: CAMERA.id,
        desiredRevision: 6,
        reportedRevision: 5,
        applicationState: 'PENDING',
        viewValidity: 'UNCONFIRMED',
        reasonCode: 'DESIRED_CONFIGURATION_PENDING',
        lastReceiptAt: nowIso,
        observedAt: nowIso,
      },
      { compact: true },
    );

    const statusBox = await screen.findByTestId('camera-application-status');
    await waitFor(() => {
      expect(statusBox.getAttribute('data-application-state')).toBe('PENDING');
    });

    const primary = within(statusBox).getByTestId('camera-application-primary-status');
    expect(primary.textContent).toBe('Saved · Waiting for AI application');
    expect(primary.textContent).not.toMatch(/Worker|v5|v6|DESIRED_CONFIGURATION_PENDING/);

    const compactHint = within(statusBox).getByTestId('camera-view-validity-warning');
    expect(compactHint.textContent).toContain(
      'Keep the camera fixed; review the region after changing its angle.',
    );
    expect(compactHint.className).toContain('text-slate-600');
    expect(compactHint.className).not.toContain('text-amber-900');

    const guidance = within(statusBox).getByTestId('camera-application-reason-guidance');
    expect(guidance.textContent).toContain('AI is still using an earlier saved configuration.');
    expect(guidance.textContent).not.toContain('DESIRED_CONFIGURATION_PENDING');

    const details = within(statusBox).getByTestId(
      'camera-application-technical-details',
    ) as HTMLDetailsElement;
    expect(details.open).toBe(false);
    expect(details.contains(guidance)).toBe(false);
    expect(within(details).getByText('Technical details')).toBeTruthy();
    expect(within(details).getByText('Saved version: v6 · AI reported: v5')).toBeTruthy();
    expect(within(details).getByText('Reason code: DESIRED_CONFIGURATION_PENDING')).toBeTruthy();
    expect(within(details).getByText(/Observed:/)).toBeTruthy();
    expect(
      within(details).getByText(
        'Configuration receipt does not prove live video or model accuracy.',
      ),
    ).toBeTruthy();

    await i18n.changeLanguage('vi');
    await waitFor(() => {
      expect(primary.textContent).toBe('Đã lưu · Đang chờ áp dụng');
    });
    expect(compactHint.textContent).toContain(
      'Giữ camera cố định; kiểm tra lại vùng sau khi đổi góc.',
    );
    expect(within(details).getByText('Chi tiết kỹ thuật')).toBeTruthy();
    expect(
      within(details).getByText('Phiên bản đã lưu: v6 · Máy xử lý camera báo cáo: v5'),
    ).toBeTruthy();
    expect(within(details).getByText('Mã lý do: DESIRED_CONFIGURATION_PENDING')).toBeTruthy();
  });

  it.each(['PENDING', 'NO_APPLICATION_RECEIPT', 'NO_WORKER_GENERATION'] as const)(
    'automatically picks up the current receipt after %s without flickering or reapplying',
    async (reason) => {
      vi.useFakeTimers();
      try {
        const now = new Date().toISOString();
        const pending = reason === 'PENDING';
        const { getCameraApplicationStatus } = renderSummary({
          siteId: SITE_ID,
          cameraId: CAMERA.id,
          desiredRevision: 6,
          reportedRevision: pending ? 5 : null,
          applicationState: pending ? 'PENDING' : 'UNCONFIRMED',
          viewValidity: 'UNCONFIRMED',
          reasonCode: pending ? 'DESIRED_CONFIGURATION_PENDING' : reason,
          lastReceiptAt: pending ? now : null,
          observedAt: now,
        });
        const advance = async (ms: number) => {
          await act(async () => {
            await vi.advanceTimersByTimeAsync(ms);
          });
        };
        const state = () =>
          screen.getByTestId('camera-application-status').getAttribute('data-application-state');
        await advance(10);
        let finish!: () => void;
        getCameraApplicationStatus.mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              finish = () =>
                resolve({
                  siteId: SITE_ID,
                  cameraId: CAMERA.id,
                  desiredRevision: 6,
                  reportedRevision: 6,
                  applicationState: 'LOADED',
                  viewValidity: 'UNCONFIRMED',
                  reasonCode: null,
                  lastReceiptAt: now,
                  observedAt: now,
                });
            }),
        );
        await advance(3100);
        expect(getCameraApplicationStatus).toHaveBeenCalledTimes(2);
        expect(state()).toBe(pending ? 'PENDING' : 'UNCONFIRMED');
        finish();
        await advance(10);
        expect(state()).toBe('LOADED');
        await advance(20000);
        expect(getCameraApplicationStatus).toHaveBeenCalledTimes(2);
      } finally {
        vi.useRealTimers();
      }
    },
  );
  it('backs off a missing worker and stops refreshing after access is denied', async () => {
    vi.useFakeTimers();
    try {
      const { getCameraApplicationStatus } = renderSummary({
        siteId: SITE_ID,
        cameraId: CAMERA.id,
        desiredRevision: 6,
        reportedRevision: null,
        applicationState: 'UNCONFIRMED',
        viewValidity: 'UNCONFIRMED',
        reasonCode: 'NO_WORKER_GENERATION',
        lastReceiptAt: null,
        observedAt: new Date().toISOString(),
      });
      const advance = async (ms: number) => {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(ms);
        });
      };
      await advance(46100);
      expect(getCameraApplicationStatus).toHaveBeenCalledTimes(5);
      getCameraApplicationStatus.mockRejectedValue({ status: 403 });
      await advance(30000);
      expect(getCameraApplicationStatus).toHaveBeenCalledTimes(6);
      await advance(90000);
      expect(getCameraApplicationStatus).toHaveBeenCalledTimes(6);
    } finally {
      vi.useRealTimers();
    }
  });
  it('renews a visible receipt and expires it when the next response stalls', async () => {
    vi.useFakeTimers();
    try {
      const now = new Date().toISOString();
      const { getCameraApplicationStatus } = renderSummary({
        siteId: SITE_ID,
        cameraId: CAMERA.id,
        desiredRevision: 6,
        reportedRevision: 6,
        applicationState: 'LOADED',
        viewValidity: 'UNCONFIRMED',
        reasonCode: null,
        lastReceiptAt: now,
        observedAt: now,
      });
      const advance = async (ms: number) => {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(ms);
        });
      };
      await advance(10);
      const state = () =>
        screen.getByTestId('camera-application-status').getAttribute('data-application-state');
      expect(state()).toBe('LOADED');
      await advance(30_000);
      expect(getCameraApplicationStatus).toHaveBeenCalledTimes(2);
      getCameraApplicationStatus.mockImplementation(() => new Promise(() => {}));
      await advance(31_000);
      expect(getCameraApplicationStatus).toHaveBeenCalledTimes(3);
      expect(state()).toBe('LOADED');
      await advance(30_000);
      expect(state()).toBe('STALE');
    } finally {
      vi.useRealTimers();
    }
  });
  it('uses honest plain copy for LOADED and renders UNCONFIRMED view validity as a neutral slate reminder in EN and VI', async () => {
    const nowIso = new Date().toISOString();
    renderSummary({
      siteId: SITE_ID,
      cameraId: CAMERA.id,
      desiredRevision: 6,
      reportedRevision: 6,
      applicationState: 'LOADED',
      viewValidity: 'UNCONFIRMED',
      reasonCode: null,
      lastReceiptAt: nowIso,
      observedAt: nowIso,
    });

    const statusBox = await screen.findByTestId('camera-application-status');
    await waitFor(() => {
      expect(statusBox.getAttribute('data-application-state')).toBe('LOADED');
    });
    expect(statusBox.getAttribute('data-view-validity')).toBe('UNCONFIRMED');

    const primary = within(statusBox).getByTestId('camera-application-primary-status');
    expect(primary.textContent).toBe('AI has received the configuration');
    expect(primary.textContent).not.toMatch(/Ready|Live|Monitoring|Accurate|Worker|v6/i);
    expect(screen.queryByTestId('camera-application-reason-guidance')).toBeNull();

    const angleHint = within(statusBox).getByTestId('camera-view-validity-warning');
    expect(angleHint.textContent).toContain(
      'Keep the camera fixed; review the region after changing its angle.',
    );
    expect(angleHint.textContent).not.toMatch(/Verified|Confirmed|Live|Ready/i);
    expect(angleHint.className).toContain('text-slate-600');
    expect(angleHint.className).not.toContain('text-amber-900');
    const hintDot = angleHint.querySelector('span[aria-hidden="true"]');
    expect(hintDot?.className).toContain('bg-slate-400');
    expect(hintDot?.className).not.toContain('bg-amber-600');

    const details = within(statusBox).getByTestId(
      'camera-application-technical-details',
    ) as HTMLDetailsElement;
    expect(details.open).toBe(false);
    expect(within(details).getByText('Saved version: v6 · AI reported: v6')).toBeTruthy();

    await i18n.changeLanguage('vi');
    await waitFor(() => {
      expect(primary.textContent).toBe('Đã nhận cấu hình');
    });
    expect(primary.textContent).not.toMatch(/Sẵn sàng|Đang giám sát|Worker|v6/i);
    expect(angleHint.textContent).toContain(
      'Giữ camera cố định; kiểm tra lại vùng sau khi đổi góc.',
    );
    expect(angleHint.textContent).not.toMatch(/Đã xác nhận|Đang giám sát|Sẵn sàng/i);
  });

  it('preserves STALE and REJECTED state distinctions and unavailable/refresh error handling', async () => {
    const nowIso = new Date().toISOString();
    renderSummary({
      siteId: SITE_ID,
      cameraId: CAMERA.id,
      desiredRevision: 6,
      reportedRevision: 6,
      applicationState: 'REJECTED',
      viewValidity: 'UNCONFIRMED',
      reasonCode: 'CONFIGURATION_NOT_ISSUED',
      lastReceiptAt: nowIso,
      observedAt: nowIso,
    });

    const rejectedBox = await screen.findByTestId('camera-application-status');
    await waitFor(() => {
      expect(rejectedBox.getAttribute('data-application-state')).toBe('REJECTED');
    });
    expect(within(rejectedBox).getByTestId('camera-application-primary-status').textContent).toBe(
      'Saved · AI could not apply configuration',
    );
    expect(
      within(rejectedBox).getByTestId('camera-application-reason-guidance').textContent,
    ).not.toContain('CONFIGURATION_NOT_ISSUED');
    expect(
      within(within(rejectedBox).getByTestId('camera-application-technical-details')).getByText(
        'Reason code: CONFIGURATION_NOT_ISSUED',
      ),
    ).toBeTruthy();

    cleanup();

    const oldIso = new Date(Date.now() - 120_000).toISOString();
    renderSummary({
      siteId: SITE_ID,
      cameraId: CAMERA.id,
      desiredRevision: 6,
      reportedRevision: 6,
      applicationState: 'STALE',
      viewValidity: 'NEEDS_REVALIDATION',
      reasonCode: 'APPLICATION_RECEIPT_STALE',
      lastReceiptAt: oldIso,
      observedAt: nowIso,
    });
    const staleBox = await screen.findByTestId('camera-application-status');
    await waitFor(() => {
      expect(staleBox.getAttribute('data-application-state')).toBe('STALE');
    });
    expect(within(staleBox).getByTestId('camera-application-primary-status').textContent).toBe(
      'Saved · Unable to confirm',
    );
    const revalidationWarning = within(staleBox).getByTestId('camera-view-validity-warning');
    expect(revalidationWarning.textContent).toContain('Needs camera angle review');
    expect(revalidationWarning.className).toContain('text-amber-900');
    expect(revalidationWarning.className).not.toContain('text-slate-600');
    expect(revalidationWarning.querySelector('span[aria-hidden="true"]')?.className).toContain(
      'bg-amber-600',
    );
    await i18n.changeLanguage('vi');
    await waitFor(() => {
      expect(revalidationWarning.textContent).toContain('Cần kiểm tra lại góc camera');
    });
    await i18n.changeLanguage('en');
    await waitFor(() => {
      expect(revalidationWarning.textContent).toContain('Needs camera angle review');
    });
    expect(
      within(staleBox).getByTestId('camera-application-reason-guidance').textContent,
    ).toContain('over 60 seconds old');
    expect(
      within(staleBox).getByTestId('camera-application-reason-guidance').textContent,
    ).not.toContain('APPLICATION_RECEIPT_STALE');
    expect(
      within(within(staleBox).getByTestId('camera-application-technical-details')).getByText(
        'Reason code: APPLICATION_RECEIPT_STALE',
      ),
    ).toBeTruthy();

    cleanup();

    renderSummary({
      siteId: SITE_ID,
      cameraId: CAMERA.id,
      desiredRevision: 6,
      reportedRevision: null,
      applicationState: 'UNCONFIRMED',
      viewValidity: 'UNAVAILABLE',
      reasonCode: 'VIEW_UNAVAILABLE',
      lastReceiptAt: null,
      observedAt: nowIso,
    });
    const unavailableViewBox = await screen.findByTestId('camera-application-status');
    await waitFor(() => {
      expect(unavailableViewBox.getAttribute('data-view-validity')).toBe('UNAVAILABLE');
    });
    const unavailableWarning = within(unavailableViewBox).getByTestId(
      'camera-view-validity-warning',
    );
    expect(unavailableWarning.textContent).toContain('Camera angle reference unavailable');
    expect(unavailableWarning.className).toContain('text-amber-900');
    expect(unavailableWarning.className).not.toContain('text-slate-600');
    expect(unavailableWarning.querySelector('span[aria-hidden="true"]')?.className).toContain(
      'bg-amber-600',
    );
    await i18n.changeLanguage('vi');
    await waitFor(() => {
      expect(unavailableWarning.textContent).toContain('Chưa có ảnh góc nhìn camera');
    });
    await i18n.changeLanguage('en');

    cleanup();

    const onUnauthorized = vi.fn();
    const { getCameraApplicationStatus } = renderSummary(
      new ApiError('http', 'Server error', 503),
      {
        onUnauthorized,
      },
    );
    const unavailableBox = await screen.findByTestId('camera-application-status');
    await waitFor(() => {
      expect(unavailableBox.textContent).toContain(
        'Could not confirm whether AI has received the configuration.',
      );
    });
    expect(unavailableBox.getAttribute('data-application-state')).toBe('UNAVAILABLE');
    expect(unavailableBox.textContent).toContain('Saved · Unable to confirm');
    expect(
      within(within(unavailableBox).getByTestId('camera-application-technical-details')).getByText(
        'Saved version: v6',
      ),
    ).toBeTruthy();
    fireEvent.click(within(unavailableBox).getByRole('button', { name: 'Refresh status' }));
    await waitFor(() => {
      expect(getCameraApplicationStatus).toHaveBeenCalledTimes(2);
    });
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it('does not drop region recovery when source review is absent or both source and view need recovery, and routes setup/stale-context actions in EN and VI', async () => {
    const nowIso = new Date().toISOString();
    const onReviewRegions = vi.fn();
    const onReviewSource = vi.fn();
    const onReviewPpe = vi.fn();

    // 1) NO_WORKER_GENERATION + NEEDS_REVALIDATION while already on Source tab (onReviewSource omitted)
    renderSummary(
      {
        siteId: SITE_ID,
        cameraId: CAMERA.id,
        desiredRevision: 6,
        reportedRevision: null,
        applicationState: 'UNCONFIRMED',
        viewValidity: 'NEEDS_REVALIDATION',
        reasonCode: 'NO_WORKER_GENERATION',
        lastReceiptAt: null,
        observedAt: nowIso,
      },
      { compact: true, onReviewRegions },
    );

    const statusBox = await screen.findByTestId('camera-application-status');
    const guidance = await within(statusBox).findByTestId('camera-application-reason-guidance');
    const details = within(statusBox).getByTestId('camera-application-technical-details');
    expect(details.contains(guidance)).toBe(false);
    const reviewRegionsBtn = within(statusBox).getByRole('button', { name: 'Review camera view' });
    fireEvent.click(reviewRegionsBtn);
    expect(onReviewRegions).toHaveBeenCalledWith(reviewRegionsBtn);

    cleanup();
    onReviewRegions.mockReset();

    // 2) Both source and region handlers available -> offers both in an accessible group in EN and VI
    renderSummary(
      {
        siteId: SITE_ID,
        cameraId: CAMERA.id,
        desiredRevision: 6,
        reportedRevision: null,
        applicationState: 'UNCONFIRMED',
        viewValidity: 'NEEDS_REVALIDATION',
        reasonCode: 'NO_WORKER_GENERATION',
        lastReceiptAt: null,
        observedAt: nowIso,
      },
      { compact: true, onReviewRegions, onReviewSource },
    );

    const bothGroup = await screen.findByRole('group', { name: 'Next actions' });
    const sourceBtn = within(bothGroup).getByRole('button', { name: 'Check camera connection' });
    const regionsBtn = within(bothGroup).getByRole('button', { name: 'Review camera view' });
    fireEvent.click(sourceBtn);
    fireEvent.click(regionsBtn);
    expect(onReviewSource).toHaveBeenCalledWith(sourceBtn);
    expect(onReviewRegions).toHaveBeenCalledWith(regionsBtn);

    await i18n.changeLanguage('vi');
    await waitFor(() => {
      expect(screen.getByRole('group', { name: 'Thao tác tiếp theo' })).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Kiểm tra kết nối camera' })).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Kiểm tra góc nhìn và vùng' })).toBeTruthy();
    });
    await i18n.changeLanguage('en');

    cleanup();
    onReviewRegions.mockReset();
    onReviewPpe.mockReset();

    // 3) CONFIGURATION_NOT_ISSUED offers direct Open observation regions + Review PPE policy actions
    renderSummary(
      {
        siteId: SITE_ID,
        cameraId: CAMERA.id,
        desiredRevision: 6,
        reportedRevision: null,
        applicationState: 'PENDING',
        viewValidity: 'UNCONFIRMED',
        reasonCode: 'CONFIGURATION_NOT_ISSUED',
        lastReceiptAt: null,
        observedAt: nowIso,
      },
      { compact: true, onReviewRegions, onReviewPpe },
    );

    const setupGroup = await screen.findByRole('group', { name: 'Next actions' });
    const openRegionsBtn = within(setupGroup).getByRole('button', {
      name: 'Open observation regions',
    });
    const reviewPpeBtn = within(setupGroup).getByRole('button', { name: 'Review PPE policy' });
    fireEvent.click(openRegionsBtn);
    fireEvent.click(reviewPpeBtn);
    expect(onReviewRegions).toHaveBeenCalledWith(openRegionsBtn);
    expect(onReviewPpe).toHaveBeenCalledWith(reviewPpeBtn);

    await i18n.changeLanguage('vi');
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Mở vùng quan sát' })).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Kiểm tra chính sách PPE' })).toBeTruthy();
    });
    await i18n.changeLanguage('en');

    cleanup();
    onReviewRegions.mockReset();

    // 4) RECEIPT_CONTEXT_STALE routes to region view review, while INACTIVE camera never offers region/PPE buttons
    renderSummary(
      {
        siteId: SITE_ID,
        cameraId: CAMERA.id,
        desiredRevision: 6,
        reportedRevision: null,
        applicationState: 'UNCONFIRMED',
        viewValidity: 'UNCONFIRMED',
        reasonCode: 'RECEIPT_CONTEXT_STALE',
        lastReceiptAt: null,
        observedAt: nowIso,
      },
      { compact: true, onReviewRegions },
    );
    const staleContextBtn = await screen.findByRole('button', { name: 'Review camera view' });
    fireEvent.click(staleContextBtn);
    expect(onReviewRegions).toHaveBeenCalledWith(staleContextBtn);

    cleanup();
    onReviewRegions.mockReset();

    renderSummary(
      {
        siteId: SITE_ID,
        cameraId: CAMERA.id,
        desiredRevision: 6,
        reportedRevision: null,
        applicationState: 'UNCONFIRMED',
        viewValidity: 'UNAVAILABLE',
        reasonCode: 'CAMERA_INACTIVE',
        lastReceiptAt: null,
        observedAt: nowIso,
      },
      {
        compact: true,
        camera: { ...CAMERA, status: 'INACTIVE' },
        onReviewRegions,
        onReviewSource,
        onReviewPpe,
      },
    );
    const inactiveBox = await screen.findByTestId('camera-application-status');
    await waitFor(() => {
      expect(inactiveBox.getAttribute('data-application-state')).toBe('UNCONFIRMED');
    });
    expect(screen.queryByTestId('camera-application-next-actions')).toBeNull();
  });

  it('gives actionable temporary-unavailable recovery before Zone/PPE, separates video from applied AI, and avoids re-register advice in EN and VI', async () => {
    const nowIso = new Date().toISOString();
    const onReviewSource = vi.fn();
    const onReviewRegions = vi.fn();

    renderSummary(
      {
        siteId: SITE_ID,
        cameraId: CAMERA.id,
        desiredRevision: 6,
        reportedRevision: null,
        applicationState: 'UNCONFIRMED',
        viewValidity: 'UNAVAILABLE',
        reasonCode: 'VIEW_UNAVAILABLE',
        lastReceiptAt: null,
        observedAt: nowIso,
      },
      { compact: true, onReviewSource, onReviewRegions },
    );

    const statusBox = await screen.findByTestId('camera-application-status');
    const guidance = await within(statusBox).findByTestId('camera-application-reason-guidance');
    expect(guidance.textContent).toMatch(/temporarily unavailable/i);
    expect(guidance.textContent).toMatch(/keep this saved camera/i);
    expect(guidance.textContent).toMatch(/separate from applied AI/i);
    expect(guidance.textContent).not.toMatch(/re-register|register a new|register a separate/i);

    const actions = within(statusBox).getByRole('group', { name: 'Next actions' });
    const checkSourceBtn = within(actions).getByRole('button', { name: 'Check camera connection' });
    const reviewViewBtn = within(actions).getByRole('button', { name: 'Review camera view' });
    fireEvent.click(checkSourceBtn);
    expect(onReviewSource).toHaveBeenCalledWith(checkSourceBtn);
    fireEvent.click(reviewViewBtn);
    expect(onReviewRegions).toHaveBeenCalledWith(reviewViewBtn);

    await i18n.changeLanguage('vi');
    await waitFor(() => {
      const viText = screen.getByTestId('camera-application-reason-guidance').textContent ?? '';
      expect(viText).toMatch(/tạm thời không khả dụng/i);
      expect(viText).toMatch(/Giữ nguyên hồ sơ camera/i);
      expect(viText).toMatch(/xem video trước khi thiết lập AI/i);
      expect(viText).not.toMatch(
        /đăng ký lại|tạo camera mới để thay|\bworker\b|\bBackend\b|\bv2\b/i,
      );
    });
    expect(screen.getByRole('button', { name: 'Kiểm tra kết nối camera' })).toBeTruthy();

    await i18n.changeLanguage('en');
    cleanup();

    renderSummary(
      {
        siteId: SITE_ID,
        cameraId: CAMERA.id,
        desiredRevision: 6,
        reportedRevision: null,
        applicationState: 'UNCONFIRMED',
        viewValidity: 'UNCONFIRMED',
        reasonCode: 'NO_WORKER_GENERATION',
        lastReceiptAt: null,
        observedAt: nowIso,
      },
      { compact: true, onReviewSource },
    );
    const sourceGuidance = await screen.findByTestId('camera-application-reason-guidance');
    expect(sourceGuidance.textContent).toMatch(/temporarily unavailable/i);
    expect(sourceGuidance.textContent).toMatch(/separate from applied AI/i);
    expect(sourceGuidance.textContent).toMatch(/keep this saved camera/i);
    expect(sourceGuidance.textContent).not.toMatch(/re-register|register a new/i);

    await i18n.changeLanguage('vi');
    await waitFor(() => {
      const viSourceText =
        screen.getByTestId('camera-application-reason-guidance').textContent ?? '';
      expect(viSourceText).toMatch(/tạm thời không khả dụng/i);
      expect(viSourceText).toMatch(/xem video trước khi thiết lập AI/i);
      expect(viSourceText).not.toMatch(/đăng ký lại|\bworker\b|\bBackend\b|\bv2\b/i);
    });
  });

  it('uses amber warning styling for STALE AI confirmation receipts rather than hard REJECTED error rose styling', async () => {
    const nowIso = new Date().toISOString();
    const oldIso = new Date(Date.now() - 120_000).toISOString();
    renderSummary({
      siteId: SITE_ID,
      cameraId: CAMERA.id,
      desiredRevision: 6,
      reportedRevision: 6,
      applicationState: 'STALE',
      viewValidity: 'UNCONFIRMED',
      reasonCode: 'APPLICATION_RECEIPT_STALE',
      lastReceiptAt: oldIso,
      observedAt: nowIso,
    });

    const staleBox = await screen.findByTestId('camera-application-status');
    await waitFor(() => {
      expect(staleBox.getAttribute('data-application-state')).toBe('STALE');
    });
    const primary = within(staleBox).getByTestId('camera-application-primary-status');
    const guidance = within(staleBox).getByTestId('camera-application-reason-guidance');
    expect(primary.className).toContain('text-amber-900');
    expect(primary.className).not.toContain('text-rose-800');
    expect(guidance.className).toContain('border-amber-200');
    expect(guidance.className).not.toContain('border-rose-200');
    expect(guidance.textContent).toMatch(/does not mean the camera is offline/i);
  });
});
