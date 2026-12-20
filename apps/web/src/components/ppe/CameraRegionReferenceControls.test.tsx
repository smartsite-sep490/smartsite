// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@smartsite/api-client';
import i18n, { LANGUAGE_STORAGE_KEY } from '../../i18n';
import { CameraRegionReferenceStatusCard } from './CameraRegionReferenceControls';

describe('CameraRegionReferenceControls temporary source unavailability recovery', () => {
  beforeEach(async () => {
    window.localStorage.setItem(LANGUAGE_STORAGE_KEY, 'en');
    await i18n.changeLanguage('en');
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('shows actionable temporary-source recovery with inline retry on 503/timeout, separates video from applied AI, and avoids re-register advice in EN and VI', async () => {
    const onRequestReference = vi.fn();
    const { rerender } = render(
      <CameraRegionReferenceStatusCard
        reference={null}
        isExpired={false}
        isLoading={false}
        error={new ApiError('http', 'Service Unavailable', 503)}
        canRequest={true}
        isDrawingActive={false}
        onRequestReference={onRequestReference}
      />,
    );

    const alert = screen.getByRole('alert');
    expect(alert.textContent).toMatch(/temporarily unavailable/i);
    expect(alert.textContent).toMatch(/keep this saved camera/i);
    expect(alert.textContent).toMatch(/separate from applied AI/i);
    expect(alert.textContent).not.toMatch(/capture observer|re-register|register a new/i);

    const retryBtn = screen.getByTestId('reference-error-retry-btn');
    expect(retryBtn.textContent).toMatch(/Try again/i);
    fireEvent.click(retryBtn);
    expect(onRequestReference).toHaveBeenCalledTimes(1);

    await i18n.changeLanguage('vi');
    const viAlert = screen.getByRole('alert');
    expect(viAlert.textContent).toMatch(/tạm thời không khả dụng/i);
    expect(viAlert.textContent).toMatch(/Giữ nguyên hồ sơ camera/i);
    expect(viAlert.textContent).toMatch(/xem video trước khi thiết lập AI/i);
    expect(viAlert.textContent).not.toMatch(
      /tiến trình thu hình|đăng ký lại|\bworker\b|\bBackend\b|\bv2\b/i,
    );
    expect(screen.getByTestId('reference-error-retry-btn').textContent).toMatch(/Thử lại/i);

    await i18n.changeLanguage('en');

    // Timeout also offers inline retry and keeps saved camera reassurance
    rerender(
      <CameraRegionReferenceStatusCard
        reference={null}
        isExpired={false}
        isLoading={false}
        error={new ApiError('timeout', 'Request timed out', 0)}
        canRequest={true}
        isDrawingActive={false}
        onRequestReference={onRequestReference}
      />,
    );
    expect(screen.getByRole('alert').textContent).toMatch(/keep this saved camera/i);
    expect(screen.getByTestId('reference-error-retry-btn')).toBeTruthy();

    // Non-retryable 403 or canRequest=false never renders a fake retry button
    rerender(
      <CameraRegionReferenceStatusCard
        reference={null}
        isExpired={false}
        isLoading={false}
        error={new ApiError('http', 'Forbidden', 403)}
        canRequest={true}
        isDrawingActive={false}
        onRequestReference={onRequestReference}
      />,
    );
    expect(screen.queryByTestId('reference-error-retry-btn')).toBeNull();

    rerender(
      <CameraRegionReferenceStatusCard
        reference={null}
        isExpired={false}
        isLoading={false}
        error={new ApiError('http', 'Service Unavailable', 503)}
        canRequest={false}
        isDrawingActive={false}
        onRequestReference={onRequestReference}
      />,
    );
    expect(screen.queryByTestId('reference-error-retry-btn')).toBeNull();
  });
});
