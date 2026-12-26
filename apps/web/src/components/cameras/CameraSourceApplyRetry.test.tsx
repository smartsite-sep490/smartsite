// @vitest-environment jsdom
import React from 'react';
import * as resumeModule from './useCameraSourceResumeController';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SourceSetupError,
  type BrowserCameraUplinkClient,
  type CameraSourceClient,
  type SourceHost,
  type SourceTestResult,
} from '@smartsite/api-client';
import i18n, { LANGUAGE_STORAGE_KEY } from '../../i18n';
import { CameraSourceSetupPanel } from './CameraSourceSetupPanel';
import {
  useCameraSourceResumeController,
  type CameraSourceResumeController,
} from './useCameraSourceResumeController';

const unsupportedBrowserClient: BrowserCameraUplinkClient = {
  status: async (_apiUrl, _token, siteId, cameraId) => ({
    schemaVersion: '1.0.0',
    supported: false,
    unsupportedReason: 'FEATURE_DISABLED',
    siteId,
    cameraId,
    state: 'IDLE',
    activeLeaseId: null,
    ownedByCurrentUser: false,
    lastSequence: null,
    lastFrameCapturedAt: null,
    leaseExpiresAt: null,
    width: null,
    height: null,
  }),
  start: vi.fn(),
  uploadFrame: vi.fn(),
  stop: vi.fn(),
};

function makeHost(overrides?: {
  id?: string;
  available?: boolean;
  sourceRevision?: number;
  applySupported?: boolean;
  configurationResumeSupported?: boolean;
}): SourceHost {
  if (overrides?.available === false) {
    return {
      id: overrides.id ?? 'edge-a',
      label: 'Site A Processing PC',
      available: false,
      reason: 'AGENT_UNAVAILABLE',
    };
  }
  return {
    id: overrides?.id ?? 'edge-a',
    label: 'Site A Processing PC',
    available: true,
    capabilities: {
      sourceKinds: ['WEBCAM', 'RTSP'],
      webcams: [
        { id: 'usb0', label: 'USB Camera 0' },
        { id: 'usb1', label: 'USB Camera 1' },
      ],
      videos: [],
      browserCameraSupported: false,
      applySupported: overrides?.applySupported ?? true,
      configurationResumeSupported: overrides?.configurationResumeSupported,
      sourceRevision: overrides?.sourceRevision ?? 4,
    },
  };
}

function makeLiveReceipt(receiptId = 'rcpt-live-4', expiresInMs = 60_000): SourceTestResult {
  return {
    state: 'TESTED',
    receiptId,
    expiresAt: new Date(Date.now() + expiresInMs).toISOString(),
    sourceKind: 'LIVE',
    frame: {
      width: 640,
      height: 360,
      capturedAt: new Date().toISOString(),
      imageDataUrl: 'data:image/jpeg;base64,/9j/2Q==',
    },
  };
}

function renderPanel(options: {
  client: CameraSourceClient;
  cameraId?: string;
  siteId?: string;
  status?: 'ACTIVE' | 'INACTIVE';
  canWrite?: boolean;
  onUnauthorized?: () => void;
  cache?: QueryClient;
  setupKey?: readonly unknown[];
}) {
  const cache = options.cache ?? new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const build = (override?: Partial<typeof options>) => {
    const merged = { ...options, ...override };
    return (
      <QueryClientProvider client={cache}>
        <CameraSourceSetupPanel
          apiUrl="http://localhost"
          token="private-token"
          siteId={merged.siteId ?? 'site-a'}
          camera={{
            id: merged.cameraId ?? 'cam-a',
            siteId: merged.siteId ?? 'site-a',
            name: 'Gate camera',
            configurationVersion: 12,
            status: merged.status ?? 'ACTIVE',
          }}
          setupKey={merged.setupKey ?? ['apply-retry-scope']}
          canWrite={merged.canWrite ?? true}
          onUnauthorized={merged.onUnauthorized ?? vi.fn()}
          client={merged.client}
          browserUplinkClient={unsupportedBrowserClient}
        />
      </QueryClientProvider>
    );
  };
  const view = render(build());
  return {
    ...view,
    cache,
    rerenderWith: (override: Partial<typeof options>) => view.rerender(build(override)),
  };
}

async function testAndConfirmUsbSource(
  user: ReturnType<typeof userEvent.setup>,
  deviceId = 'usb0',
) {
  const select = await screen.findByLabelText(/Device|Thiết bị/);
  await user.selectOptions(select, deviceId);
  await user.click(screen.getByRole('button', { name: /Test connection|Kiểm tra kết nối/ }));
  await user.click(
    await screen.findByRole('button', { name: /Save and activate source|Lưu và kích hoạt nguồn/ }),
  );
  await user.click(
    screen.getByRole('button', { name: /Confirm source replacement|Xác nhận đổi nguồn/ }),
  );
}

describe('CameraSourceSetupPanel activation failure safe retry', () => {
  beforeEach(async () => {
    window.localStorage.setItem(LANGUAGE_STORAGE_KEY, 'en');
    await i18n.changeLanguage('en');
  });

  afterEach(async () => {
    cleanup();
    vi.useRealTimers();
    await i18n.changeLanguage('en');
  });

  it('safely retries a transient 503 activation failure with exact target and identical commandId without duplicate in-flight writes (EN/VI)', async () => {
    const user = userEvent.setup();
    let resolveRetry!: (value: {
      state: 'RUNNING';
      commandId: string;
      sourceKind: 'LIVE';
      sourceRevision: number;
      currentGenerationId: string;
    }) => void;
    const apply = vi
      .fn<NonNullable<CameraSourceClient['apply']>>()
      .mockRejectedValueOnce(new SourceSetupError(503))
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveRetry = resolve;
          }),
      );
    const probe = vi.fn<CameraSourceClient['probe']>().mockResolvedValue(makeLiveReceipt());
    const hosts = vi.fn<CameraSourceClient['hosts']>().mockResolvedValue([makeHost()]);

    renderPanel({ client: { hosts, probe, apply } });
    await testAndConfirmUsbSource(user);

    await screen.findByText(/Activation was not confirmed/i);
    expect(apply).toHaveBeenCalledTimes(1);

    const retryBtn = screen.getByTestId('camera-source-apply-retry-btn') as HTMLButtonElement;
    expect(retryBtn.disabled).toBe(false);
    expect(retryBtn.textContent).toMatch(/Retry source activation/i);

    await i18n.changeLanguage('vi');
    expect(screen.getByTestId('camera-source-apply-retry-btn').textContent).toMatch(
      /Thử kích hoạt lại nguồn/i,
    );
    await i18n.changeLanguage('en');

    // Rapid double click before state settles must NOT fire duplicate writes
    fireEvent.click(retryBtn);
    fireEvent.click(retryBtn);
    await waitFor(() => expect(apply).toHaveBeenCalledTimes(2));

    expect(apply.mock.calls[1]?.slice(0, 5)).toEqual(apply.mock.calls[0]?.slice(0, 5));
    expect(apply.mock.calls[1]?.[4]).toBe('edge-a');
    expect(apply.mock.calls[1]?.[5]).toEqual(apply.mock.calls[0]?.[5]);
    expect(apply.mock.calls[1]?.[5]).toMatchObject({
      receiptId: 'rcpt-live-4',
      expectedRevision: 4,
    });
    expect(typeof apply.mock.calls[0]?.[5].commandId).toBe('string');

    // Settle retry cleanly -> connected stage appears, error and retry button clear
    await act(async () => {
      resolveRetry({
        state: 'RUNNING',
        commandId: apply.mock.calls[0]![5].commandId,
        sourceKind: 'LIVE',
        sourceRevision: 5,
        currentGenerationId: 'gen-retry-ok',
      });
    });

    await screen.findByTestId('camera-source-connected-stage');
    expect(screen.queryByTestId('camera-source-apply-retry-btn')).toBeNull();
    expect(screen.queryByText(/Activation was not confirmed/i)).toBeNull();
    expect(apply).toHaveBeenCalledTimes(2);
  });

  it('safely retries a transient network error with the exact original commandId', async () => {
    const user = userEvent.setup();
    const apply = vi
      .fn<NonNullable<CameraSourceClient['apply']>>()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockImplementationOnce(async (_api, _tok, _site, _cam, _host, command) => ({
        state: 'RUNNING',
        commandId: command.commandId,
        sourceKind: 'LIVE',
        sourceRevision: command.expectedRevision + 1,
        currentGenerationId: 'gen-net-ok',
      }));
    const probe = vi.fn<CameraSourceClient['probe']>().mockResolvedValue(makeLiveReceipt());
    const hosts = vi.fn<CameraSourceClient['hosts']>().mockResolvedValue([makeHost()]);

    renderPanel({ client: { hosts, probe, apply } });
    await testAndConfirmUsbSource(user);

    await screen.findByText(/Activation was not confirmed/i);
    await user.click(screen.getByTestId('camera-source-apply-retry-btn'));

    await screen.findByTestId('camera-source-connected-stage');
    expect(apply).toHaveBeenCalledTimes(2);
    expect(apply.mock.calls[1]?.[5]).toEqual(apply.mock.calls[0]?.[5]);
  });

  it.each([409, 400, 404] as const)(
    'does NOT allow retrying the same command after non-retryable %i conflict/rejection and requires re-testing with a fresh commandId',
    async (status) => {
      const user = userEvent.setup();
      const apply = vi
        .fn<NonNullable<CameraSourceClient['apply']>>()
        .mockRejectedValueOnce(
          new SourceSetupError(
            status,
            status === 409
              ? {
                  success: false,
                  statusCode: 409,
                  code: 'CONFLICT',
                  message: 'Camera source operation in progress',
                  requestId: 'req-apply-409',
                  timestamp: '2026-12-26T10:00:00.000Z',
                  path: '/api/v1/sites/site-a/cameras/cam-a/source-hosts/edge-a/apply',
                }
              : undefined,
          ),
        )
        .mockImplementationOnce(async (_api, _tok, _site, _cam, _host, command) => ({
          state: 'RUNNING',
          commandId: command.commandId,
          sourceKind: 'LIVE',
          sourceRevision: command.expectedRevision + 1,
          currentGenerationId: 'gen-after-retest',
        }));
      const probe = vi
        .fn<CameraSourceClient['probe']>()
        .mockResolvedValueOnce(makeLiveReceipt('rcpt-old'))
        .mockResolvedValueOnce(makeLiveReceipt('rcpt-fresh'));
      const hosts = vi
        .fn<CameraSourceClient['hosts']>()
        .mockResolvedValueOnce([makeHost({ sourceRevision: 4 })])
        .mockResolvedValue([makeHost({ sourceRevision: 5 })]);

      renderPanel({ client: { hosts, probe, apply } });
      await testAndConfirmUsbSource(user);

      await waitFor(() => expect(apply).toHaveBeenCalledTimes(1));
      expect(await screen.findByRole('alert')).toBeTruthy();
      expect(screen.queryByTestId('camera-source-apply-retry-btn')).toBeNull();
      const saveBtn = screen.queryByRole('button', {
        name: /Save and activate source|Lưu và kích hoạt nguồn/,
      }) as HTMLButtonElement | null;
      if (saveBtn) expect(saveBtn.disabled).toBe(true);

      // Re-testing clears the rejected command and allows a fresh activation with a NEW commandId
      await waitFor(() =>
        expect(hosts.mock.calls.length).toBeGreaterThanOrEqual(status === 409 ? 2 : 1),
      );
      await user.click(screen.getByRole('button', { name: /Test connection|Kiểm tra kết nối/ }));
      await user.click(
        await screen.findByRole('button', {
          name: /Save and activate source|Lưu và kích hoạt nguồn/,
        }),
      );
      await user.click(
        screen.getByRole('button', { name: /Confirm source replacement|Xác nhận đổi nguồn/ }),
      );
      await screen.findByTestId('camera-source-connected-stage');
      expect(apply).toHaveBeenCalledTimes(2);
      expect(apply.mock.calls[1]?.[5].receiptId).toBe('rcpt-fresh');
      expect(apply.mock.calls[1]?.[5].commandId).not.toBe(apply.mock.calls[0]?.[5].commandId);
    },
  );

  it('blocks stale-scope retries on host revision drift, camera switch, draft change, inactive status, and receipt expiry', async () => {
    const user = userEvent.setup();
    let currentHost = makeHost({ sourceRevision: 4 });
    const hosts = vi
      .fn<CameraSourceClient['hosts']>()
      .mockImplementation(async () => [currentHost]);
    const probe = vi
      .fn<CameraSourceClient['probe']>()
      .mockResolvedValueOnce(makeLiveReceipt('rcpt-expiring', 60_000))
      .mockResolvedValueOnce(makeLiveReceipt('rcpt-second', 60_000));
    const apply = vi
      .fn<NonNullable<CameraSourceClient['apply']>>()
      .mockRejectedValueOnce(new SourceSetupError(503))
      .mockRejectedValueOnce(new SourceSetupError(503));

    const view = renderPanel({ client: { hosts, probe, apply } });
    await testAndConfirmUsbSource(user);
    await screen.findByTestId('camera-source-apply-retry-btn');

    // 1) Background host refresh observes sourceRevision drifted (4 -> 5): stale retry MUST be blocked
    currentHost = makeHost({ sourceRevision: 5 });
    await act(async () => {
      await view.cache.refetchQueries({
        queryKey: ['apply-retry-scope', 'camera-source-hosts', 'site-a', 'cam-a'],
      });
    });
    await waitFor(() => expect(screen.queryByTestId('camera-source-apply-retry-btn')).toBeNull());
    expect(apply).toHaveBeenCalledTimes(1);

    // 2) Restore matching revision? No — changing draft (usb0 -> usb1) clears error & pending command cleanly
    await user.selectOptions(screen.getByLabelText(/Device|Thiết bị/), 'usb1');
    expect(screen.queryByText(/Activation was not confirmed/i)).toBeNull();
    expect(screen.queryByTestId('camera-source-apply-retry-btn')).toBeNull();

    // Re-test usb1 at rev 5, hit 503, then make camera INACTIVE -> retry disappears immediately
    await user.click(screen.getByRole('button', { name: /Test connection/ }));
    await user.click(await screen.findByRole('button', { name: /Save and activate source/ }));
    await user.click(screen.getByRole('button', { name: /Confirm source replacement/ }));
    await screen.findByTestId('camera-source-apply-retry-btn');
    expect(apply.mock.calls[1]?.[5].commandId).not.toBe(apply.mock.calls[0]?.[5].commandId);

    view.rerenderWith({ status: 'INACTIVE' });
    expect(screen.queryByTestId('camera-source-apply-retry-btn')).toBeNull();

    // 3) Re-activate and switch camera scope -> cam-b starts clean with no retry button
    view.rerenderWith({ status: 'ACTIVE', cameraId: 'cam-b' });
    await screen.findByLabelText(/Device|Thiết bị/);
    expect(screen.queryByTestId('camera-source-apply-retry-btn')).toBeNull();
    expect(screen.queryByText(/Activation was not confirmed/i)).toBeNull();
    expect(apply).toHaveBeenCalledTimes(2);
  });

  it('aborts an in-flight apply on camera switch and blocks retry once a receipt expires', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    const signals: AbortSignal[] = [];
    const apply = vi
      .fn<NonNullable<CameraSourceClient['apply']>>()
      .mockRejectedValueOnce(new SourceSetupError(503))
      .mockImplementationOnce(
        (_api, _tok, _site, _cam, _host, _cmd, signal) =>
          new Promise(() => {
            signals.push(signal);
          }),
      );
    const probe = vi
      .fn<CameraSourceClient['probe']>()
      .mockResolvedValueOnce(makeLiveReceipt('rcpt-short', 2_000))
      .mockResolvedValueOnce(makeLiveReceipt('rcpt-in-flight', 60_000));
    const hosts = vi.fn<CameraSourceClient['hosts']>().mockResolvedValue([makeHost()]);

    const view = renderPanel({ client: { hosts, probe, apply } });
    await testAndConfirmUsbSource(user);
    const retryBtn = (await screen.findByTestId(
      'camera-source-apply-retry-btn',
    )) as HTMLButtonElement;
    expect(retryBtn.disabled).toBe(false);

    // Advance clock past receipt expiry -> retry MUST be disabled and ignore clicks
    await act(async () => {
      vi.advanceTimersByTime(3_000);
    });
    await waitFor(() =>
      expect(
        (screen.getByTestId('camera-source-apply-retry-btn') as HTMLButtonElement).disabled,
      ).toBe(true),
    );
    fireEvent.click(screen.getByTestId('camera-source-apply-retry-btn'));
    expect(apply).toHaveBeenCalledTimes(1);

    // Re-test with fresh receipt, start apply, then switch camera mid-flight -> AbortSignal aborted
    await user.click(screen.getByRole('button', { name: /Test connection/ }));
    await user.click(await screen.findByRole('button', { name: /Save and activate source/ }));
    await user.click(screen.getByRole('button', { name: /Confirm source replacement/ }));
    await waitFor(() => expect(apply).toHaveBeenCalledTimes(2));
    expect(signals[0]?.aborted).toBe(false);

    view.rerenderWith({ cameraId: 'cam-switched' });
    expect(signals[0]?.aborted).toBe(true);
  });

  it.each([401, 403] as const)(
    'permanently revokes on %i access error during activation retry and never allows further retry',
    async (status) => {
      const user = userEvent.setup();
      const onUnauthorized = vi.fn();
      const apply = vi
        .fn<NonNullable<CameraSourceClient['apply']>>()
        .mockRejectedValueOnce(new SourceSetupError(503))
        .mockRejectedValueOnce(new SourceSetupError(status));
      const probe = vi.fn<CameraSourceClient['probe']>().mockResolvedValue(makeLiveReceipt());
      const hosts = vi.fn<CameraSourceClient['hosts']>().mockResolvedValue([makeHost()]);

      renderPanel({ client: { hosts, probe, apply }, onUnauthorized });
      await testAndConfirmUsbSource(user);
      const retryBtn = await screen.findByTestId('camera-source-apply-retry-btn');

      await user.click(retryBtn);
      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toMatch(/session no longer permits camera setup/i);
      expect(onUnauthorized).toHaveBeenCalledTimes(1);
      expect(screen.queryByTestId('camera-source-apply-retry-btn')).toBeNull();
      expect(screen.queryByRole('button', { name: /Save and activate/i })).toBeNull();
      expect(screen.queryByRole('button', { name: /Test connection/i })).toBeNull();
      expect(apply).toHaveBeenCalledTimes(2);
    },
  );

  describe('audit597 regression: late unmount settlements & resuming vs pendingApply isolation', () => {
    function SharedControllerHarness(props: {
      client: CameraSourceClient;
      cameraId: string;
      siteId?: string;
      onUnauthorized: () => void;
      onSourceAppliedSpy?: () => void;
      markRevokedSpy?: () => void;
      refreshHostsSpy?: () => void;
      setupKey?: readonly unknown[];
    }) {
      const siteId = props.siteId ?? 'site-a';
      const setupKey = props.setupKey ?? ['shared-controller-scope'];
      const camera = {
        id: props.cameraId,
        siteId,
        name: `Camera ${props.cameraId}`,
        configurationVersion: 12,
        status: 'ACTIVE' as const,
      };
      const base = useCameraSourceResumeController({
        apiUrl: 'http://localhost',
        token: 'private-token',
        siteId,
        camera,
        setupKey,
        canWrite: true,
        enabled: true,
        onUnauthorized: props.onUnauthorized,
        client: props.client,
      });
      const wrapped: CameraSourceResumeController = {
        ...base,
        onSourceApplied: () => {
          props.onSourceAppliedSpy?.();
          base.onSourceApplied();
        },
        markRevoked: () => {
          props.markRevokedSpy?.();
          base.markRevoked();
        },
        refreshHosts: async () => {
          props.refreshHostsSpy?.();
          return base.refreshHosts();
        },
      };
      return (
        <div>
          <button
            type="button"
            data-testid="external-resume-btn"
            disabled={
              base.revoked ||
              base.sourceBusy ||
              base.refreshingCaps ||
              base.hosts.isError ||
              base.resuming.isPending ||
              base.resuming.isSuccess
            }
            onClick={base.triggerResume}
          >
            External Resume
          </button>
          <span data-testid="external-resume-state">
            {base.resuming.isSuccess
              ? 'success'
              : base.resuming.isPending
                ? 'pending'
                : base.resuming.isError
                  ? 'error'
                  : 'idle'}
          </span>
          <CameraSourceSetupPanel
            apiUrl="http://localhost"
            token="private-token"
            siteId={siteId}
            camera={camera}
            setupKey={setupKey}
            canWrite
            embedded
            resumeController={wrapped}
            onUnauthorized={props.onUnauthorized}
            client={props.client}
            browserUplinkClient={unsupportedBrowserClient}
          />
        </div>
      );
    }

    it('ignores late apply success after unmount/camera switch so it does not abort/reset external controller resume or trigger duplicate resume', async () => {
      const user = userEvent.setup();
      let resolveOldApply!: (value: {
        state: 'RUNNING';
        commandId: string;
        sourceKind: 'LIVE';
        sourceRevision: number;
        currentGenerationId: string;
      }) => void;
      let oldApplySignal: AbortSignal | undefined;
      let resolveNewResume!: (value: {
        state: 'STARTED';
        commandId: string;
        sourceRevision: number;
        configurationVersion: number;
        currentGenerationId: string;
        viewRevision: number;
        bundleSha256: string;
      }) => void;
      let newResumeSignal: AbortSignal | undefined;

      const hosts = vi
        .fn<CameraSourceClient['hosts']>()
        .mockResolvedValue([makeHost({ sourceRevision: 4, configurationResumeSupported: true })]);
      const probe = vi.fn<CameraSourceClient['probe']>().mockResolvedValue(makeLiveReceipt());
      const apply = vi
        .fn<NonNullable<CameraSourceClient['apply']>>()
        .mockImplementationOnce((_api, _tok, _site, _cam, _host, _cmd, signal) => {
          oldApplySignal = signal;
          return new Promise((resolve) => {
            resolveOldApply = resolve;
          });
        });
      const resume = vi
        .fn<NonNullable<CameraSourceClient['resume']>>()
        .mockImplementationOnce((_api, _tok, _site, _cam, _host, _cmd, signal) => {
          newResumeSignal = signal;
          return new Promise((resolve) => {
            resolveNewResume = resolve;
          });
        });

      const onUnauthorized = vi.fn();
      const onSourceAppliedSpy = vi.fn();
      const markRevokedSpy = vi.fn();
      const refreshHostsSpy = vi.fn();
      const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const client: CameraSourceClient = { hosts, probe, apply, resume };

      const view = render(
        <QueryClientProvider client={cache}>
          <SharedControllerHarness
            client={client}
            cameraId="cam-a"
            onUnauthorized={onUnauthorized}
            onSourceAppliedSpy={onSourceAppliedSpy}
            markRevokedSpy={markRevokedSpy}
            refreshHostsSpy={refreshHostsSpy}
          />
        </QueryClientProvider>,
      );

      await testAndConfirmUsbSource(user);
      await waitFor(() => expect(apply).toHaveBeenCalledTimes(1));
      expect(oldApplySignal?.aborted).toBe(false);

      // Switch to cam-b while cam-a apply is still in flight
      view.rerender(
        <QueryClientProvider client={cache}>
          <SharedControllerHarness
            client={client}
            cameraId="cam-b"
            onUnauthorized={onUnauthorized}
            onSourceAppliedSpy={onSourceAppliedSpy}
            markRevokedSpy={markRevokedSpy}
            refreshHostsSpy={refreshHostsSpy}
          />
        </QueryClientProvider>,
      );
      expect(oldApplySignal?.aborted).toBe(true);
      await screen.findByLabelText(/Device|Thiết bị/);

      // Start resume on cam-b
      await user.click(screen.getByTestId('external-resume-btn'));
      await waitFor(() => expect(resume).toHaveBeenCalledTimes(1));
      expect(newResumeSignal?.aborted).toBe(false);
      expect(screen.getByTestId('external-resume-state').textContent).toBe('pending');
      const hostsCountBeforeLateResolve = hosts.mock.calls.length;

      // Now late-resolve cam-a's aborted apply -> MUST do NOTHING on cam-b
      await act(async () => {
        resolveOldApply({
          state: 'RUNNING',
          commandId: apply.mock.calls[0]![5].commandId,
          sourceKind: 'LIVE',
          sourceRevision: 5,
          currentGenerationId: 'gen-stale-cam-a',
        });
      });

      expect(onSourceAppliedSpy).not.toHaveBeenCalled();
      expect(refreshHostsSpy).not.toHaveBeenCalled();
      expect(markRevokedSpy).not.toHaveBeenCalled();
      expect(onUnauthorized).not.toHaveBeenCalled();
      expect(newResumeSignal?.aborted).toBe(false);
      expect(screen.getByTestId('external-resume-state').textContent).toBe('pending');
      expect((screen.getByTestId('external-resume-btn') as HTMLButtonElement).disabled).toBe(true);
      expect(screen.queryByTestId('camera-source-connected-stage')).toBeNull();
      expect(hosts.mock.calls.length).toBe(hostsCountBeforeLateResolve);

      // Complete cam-b resume cleanly -> stays in success, button stays disabled (no duplicate resume)
      await act(async () => {
        resolveNewResume({
          state: 'STARTED',
          commandId: resume.mock.calls[0]![5].commandId,
          sourceRevision: 4,
          configurationVersion: 12,
          currentGenerationId: 'gen-cam-b-resumed',
          viewRevision: 1,
          bundleSha256: 'a'.repeat(64),
        });
      });
      await waitFor(() =>
        expect(screen.getByTestId('external-resume-state').textContent).toBe('success'),
      );
      expect((screen.getByTestId('external-resume-btn') as HTMLButtonElement).disabled).toBe(true);
      fireEvent.click(screen.getByTestId('external-resume-btn'));
      expect(resume).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['401', () => new SourceSetupError(401)],
      ['403', () => new SourceSetupError(403)],
      ['409', () => new SourceSetupError(409)],
      ['AbortError', () => new DOMException('Aborted', 'AbortError')],
    ] as const)(
      'ignores late apply %s rejection after unmount/camera switch without revoking, refreshing, or alerting the new camera',
      async (_label, makeError) => {
        const user = userEvent.setup();
        let rejectOldApply!: (reason: unknown) => void;
        let oldApplySignal: AbortSignal | undefined;

        const hosts = vi
          .fn<CameraSourceClient['hosts']>()
          .mockResolvedValue([makeHost({ sourceRevision: 4, configurationResumeSupported: true })]);
        const probe = vi.fn<CameraSourceClient['probe']>().mockResolvedValue(makeLiveReceipt());
        const apply = vi
          .fn<NonNullable<CameraSourceClient['apply']>>()
          .mockImplementationOnce((_api, _tok, _site, _cam, _host, _cmd, signal) => {
            oldApplySignal = signal;
            return new Promise((_resolve, reject) => {
              rejectOldApply = reject;
            });
          });
        const onUnauthorized = vi.fn();
        const onSourceAppliedSpy = vi.fn();
        const markRevokedSpy = vi.fn();
        const refreshHostsSpy = vi.fn();
        const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        const client: CameraSourceClient = { hosts, probe, apply, resume: vi.fn() };

        const view = render(
          <QueryClientProvider client={cache}>
            <SharedControllerHarness
              client={client}
              cameraId="cam-a"
              onUnauthorized={onUnauthorized}
              onSourceAppliedSpy={onSourceAppliedSpy}
              markRevokedSpy={markRevokedSpy}
              refreshHostsSpy={refreshHostsSpy}
            />
          </QueryClientProvider>,
        );

        await testAndConfirmUsbSource(user);
        await waitFor(() => expect(apply).toHaveBeenCalledTimes(1));

        // Switch to cam-b while cam-a apply is in flight
        view.rerender(
          <QueryClientProvider client={cache}>
            <SharedControllerHarness
              client={client}
              cameraId="cam-b"
              onUnauthorized={onUnauthorized}
              onSourceAppliedSpy={onSourceAppliedSpy}
              markRevokedSpy={markRevokedSpy}
              refreshHostsSpy={refreshHostsSpy}
            />
          </QueryClientProvider>,
        );
        expect(oldApplySignal?.aborted).toBe(true);
        await screen.findByLabelText(/Device|Thiết bị/);

        // Late-reject cam-a's aborted apply -> MUST do NOTHING on cam-b
        await act(async () => {
          rejectOldApply(makeError());
        });

        expect(onUnauthorized).not.toHaveBeenCalled();
        expect(markRevokedSpy).not.toHaveBeenCalled();
        expect(refreshHostsSpy).not.toHaveBeenCalled();
        expect(onSourceAppliedSpy).not.toHaveBeenCalled();
        expect(screen.queryByRole('alert')).toBeNull();
        expect(screen.queryByTestId('camera-source-apply-retry-btn')).toBeNull();
        expect(screen.getByLabelText(/Device|Thiết bị/)).toBeTruthy();
      },
    );

    it('ignores late AbortError from in-flight apply after hostAccessDenied without triggering transient retry or duplicate onUnauthorized', async () => {
      const user = userEvent.setup();
      let rejectInFlightApply!: (reason: unknown) => void;
      let applySignal: AbortSignal | undefined;

      const hosts = vi
        .fn<CameraSourceClient['hosts']>()
        .mockResolvedValueOnce([makeHost({ sourceRevision: 4 })])
        .mockRejectedValueOnce(new SourceSetupError(403));
      const probe = vi.fn<CameraSourceClient['probe']>().mockResolvedValue(makeLiveReceipt());
      const apply = vi
        .fn<NonNullable<CameraSourceClient['apply']>>()
        .mockImplementationOnce((_api, _tok, _site, _cam, _host, _cmd, signal) => {
          applySignal = signal;
          return new Promise((_resolve, reject) => {
            rejectInFlightApply = reject;
          });
        });
      const onUnauthorized = vi.fn();
      const view = renderPanel({ client: { hosts, probe, apply }, onUnauthorized });

      await testAndConfirmUsbSource(user);
      await waitFor(() => expect(apply).toHaveBeenCalledTimes(1));

      // Background host refetch gets 403 -> hostAccessDenied aborts apply and revokes once
      await act(async () => {
        await view.cache.refetchQueries({
          queryKey: ['apply-retry-scope', 'camera-source-hosts', 'site-a', 'cam-a'],
        });
      });
      await waitFor(() => expect(applySignal?.aborted).toBe(true));
      expect(onUnauthorized).toHaveBeenCalledTimes(1);

      // Late rejection of aborted apply must NOT double-call onUnauthorized or resurrect retry state
      await act(async () => {
        rejectInFlightApply(new SourceSetupError(401));
      });
      expect(onUnauthorized).toHaveBeenCalledTimes(1);
      expect(screen.queryByTestId('camera-source-apply-retry-btn')).toBeNull();
    });

    it('clears pendingApply and blocks competing apply retry once resume starts or succeeds even if host revision does not change, with no duplicate resume', async () => {
      const user = userEvent.setup();
      let resolveResume!: (value: {
        state: 'STARTED';
        commandId: string;
        sourceRevision: number;
        configurationVersion: number;
        currentGenerationId: string;
        viewRevision: number;
        bundleSha256: string;
      }) => void;
      // Host keeps returning the EXACT same sourceRevision (4) even after resume!
      const hosts = vi
        .fn<CameraSourceClient['hosts']>()
        .mockResolvedValue([makeHost({ sourceRevision: 4, configurationResumeSupported: true })]);
      const probe = vi.fn<CameraSourceClient['probe']>().mockResolvedValue(makeLiveReceipt());
      const apply = vi
        .fn<NonNullable<CameraSourceClient['apply']>>()
        .mockRejectedValueOnce(new SourceSetupError(503));
      const resume = vi.fn<NonNullable<CameraSourceClient['resume']>>().mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveResume = resolve;
          }),
      );

      renderPanel({ client: { hosts, probe, apply, resume } });
      await testAndConfirmUsbSource(user);
      await screen.findByTestId('camera-source-apply-retry-btn');
      expect(apply).toHaveBeenCalledTimes(1);

      // Start resuming saved configuration -> retry button disappears immediately & resume cannot double-fire
      const resumeBtn = screen.getByRole('button', {
        name: /Apply saved configuration|Áp dụng cấu hình đã lưu/,
      }) as HTMLButtonElement;
      fireEvent.click(resumeBtn);
      fireEvent.click(resumeBtn);
      await waitFor(() => expect(resume).toHaveBeenCalledTimes(1));
      expect(screen.queryByTestId('camera-source-apply-retry-btn')).toBeNull();
      expect(resumeBtn.disabled).toBe(true);

      // Complete resume while sourceRevision stays 4 -> retry button MUST stay gone and Save MUST stay disabled
      await act(async () => {
        resolveResume({
          state: 'STARTED',
          commandId: resume.mock.calls[0]![5].commandId,
          sourceRevision: 4,
          configurationVersion: 12,
          currentGenerationId: 'gen-resumed-rev4',
          viewRevision: 2,
          bundleSha256: 'b'.repeat(64),
        });
      });

      await screen.findByText(/Check configuration status/i);
      expect(screen.queryByTestId('camera-source-apply-retry-btn')).toBeNull();
      const saveBtn = screen.queryByRole('button', {
        name: /Save and activate source|Lưu và kích hoạt nguồn/,
      }) as HTMLButtonElement | null;
      if (saveBtn) expect(saveBtn.disabled).toBe(true);
      expect(resumeBtn.disabled).toBe(true);
      fireEvent.click(resumeBtn);
      expect(resume).toHaveBeenCalledTimes(1);
      expect(apply).toHaveBeenCalledTimes(1);
    });

    it('keeps pendingApply cleared if a resume started after 503 fails, preventing stale apply retry from resurfacing', async () => {
      const user = userEvent.setup();
      const hosts = vi
        .fn<CameraSourceClient['hosts']>()
        .mockResolvedValue([makeHost({ sourceRevision: 4, configurationResumeSupported: true })]);
      const probe = vi.fn<CameraSourceClient['probe']>().mockResolvedValue(makeLiveReceipt());
      const apply = vi
        .fn<NonNullable<CameraSourceClient['apply']>>()
        .mockRejectedValueOnce(new SourceSetupError(503));
      const resume = vi
        .fn<NonNullable<CameraSourceClient['resume']>>()
        .mockRejectedValueOnce(new SourceSetupError(503));

      renderPanel({ client: { hosts, probe, apply, resume } });
      await testAndConfirmUsbSource(user);
      await screen.findByTestId('camera-source-apply-retry-btn');

      await user.click(
        screen.getByRole('button', {
          name: /Apply saved configuration|Áp dụng cấu hình đã lưu/,
        }),
      );
      await screen.findByRole('button', { name: /Retry the same request/i });

      // Old pendingApply retry button must NOT come back once resume took over
      expect(screen.queryByTestId('camera-source-apply-retry-btn')).toBeNull();
      expect(apply).toHaveBeenCalledTimes(1);
    });

    it('keeps the same retry actionable when the shared controller declines resume', async () => {
      const user = userEvent.setup();
      const hosts = vi
        .fn<CameraSourceClient['hosts']>()
        .mockResolvedValue([makeHost({ sourceRevision: 4, configurationResumeSupported: true })]);
      const probe = vi.fn<CameraSourceClient['probe']>().mockResolvedValue(makeLiveReceipt());
      const apply = vi
        .fn<NonNullable<CameraSourceClient['apply']>>()
        .mockRejectedValue(new SourceSetupError(503));
      const resume = vi.fn<NonNullable<CameraSourceClient['resume']>>();
      const real = resumeModule.useCameraSourceResumeController;
      const spy = vi
        .spyOn(resumeModule, 'useCameraSourceResumeController')
        .mockImplementation((args) => ({ ...real(args), triggerResume: () => false }));
      try {
        renderPanel({ client: { hosts, probe, apply, resume } });
        await testAndConfirmUsbSource(user);
        await screen.findByTestId('camera-source-apply-retry-btn');
        await user.click(
          screen.getByRole('button', { name: /Apply saved configuration|Áp dụng cấu hình đã lưu/ }),
        );
        expect(resume).not.toHaveBeenCalled();
        await user.click(screen.getByTestId('camera-source-apply-retry-btn'));
        await waitFor(() => expect(apply).toHaveBeenCalledTimes(2));
        expect(apply.mock.calls[1]?.[5]).toEqual(apply.mock.calls[0]?.[5]);
      } finally {
        spy.mockRestore();
      }
    });

    it('clears pendingApply when an external controller resumes after 503 while host revision remains unchanged', async () => {
      const user = userEvent.setup();
      let resolveExternalResume!: (value: {
        state: 'STARTED';
        commandId: string;
        sourceRevision: number;
        configurationVersion: number;
        currentGenerationId: string;
        viewRevision: number;
        bundleSha256: string;
      }) => void;
      const hosts = vi
        .fn<CameraSourceClient['hosts']>()
        .mockResolvedValue([makeHost({ sourceRevision: 4, configurationResumeSupported: true })]);
      const probe = vi.fn<CameraSourceClient['probe']>().mockResolvedValue(makeLiveReceipt());
      const apply = vi
        .fn<NonNullable<CameraSourceClient['apply']>>()
        .mockRejectedValueOnce(new SourceSetupError(503));
      const resume = vi.fn<NonNullable<CameraSourceClient['resume']>>().mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveExternalResume = resolve;
          }),
      );
      const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });

      render(
        <QueryClientProvider client={cache}>
          <SharedControllerHarness
            client={{ hosts, probe, apply, resume }}
            cameraId="cam-a"
            onUnauthorized={vi.fn()}
          />
        </QueryClientProvider>,
      );

      await testAndConfirmUsbSource(user);
      await screen.findByTestId('camera-source-apply-retry-btn');

      // External docked bar triggers resume -> retry disappears immediately
      await user.click(screen.getByTestId('external-resume-btn'));
      await waitFor(() => expect(resume).toHaveBeenCalledTimes(1));
      expect(screen.queryByTestId('camera-source-apply-retry-btn')).toBeNull();

      // External resume completes with unchanged host sourceRevision=4 -> retry stays gone
      await act(async () => {
        resolveExternalResume({
          state: 'STARTED',
          commandId: resume.mock.calls[0]![5].commandId,
          sourceRevision: 4,
          configurationVersion: 12,
          currentGenerationId: 'gen-ext-resumed',
          viewRevision: 3,
          bundleSha256: 'c'.repeat(64),
        });
      });

      await waitFor(() =>
        expect(screen.getByTestId('external-resume-state').textContent).toBe('success'),
      );
      expect(screen.queryByTestId('camera-source-apply-retry-btn')).toBeNull();
      expect((screen.getByTestId('external-resume-btn') as HTMLButtonElement).disabled).toBe(true);
      expect(apply).toHaveBeenCalledTimes(1);
      expect(resume).toHaveBeenCalledTimes(1);
    });
  });
});
