// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SourceSetupError,
  type BackendErrorEnvelope,
  type CameraSourceClient,
  type SourceHost,
} from '@smartsite/api-client';
import type { CameraApplicationStatus } from '@smartsite/contracts/camera-application-status';
import i18n, { LANGUAGE_STORAGE_KEY } from '../../i18n';
import { CameraApplySavedBar } from './CameraApplySavedBar';
import { CameraSourceSetupPanel } from './CameraSourceSetupPanel';

const SITE_ID = '11111111-1111-4111-8111-111111111111';
const CAM_ID = '22222222-2222-4222-8222-222222222201';
const CAM_OTHER_ID = '22222222-2222-4222-8222-222222222202';

function makeHost(id = 'edge-1', sourceRevision = 2): SourceHost {
  return {
    id,
    label: `Site Edge ${id}`,
    available: true,
    capabilities: {
      sourceKinds: ['WEBCAM', 'RTSP', 'VIDEO'],
      webcams: [{ id: 'usb0', label: 'USB Camera' }],
      videos: [{ id: 'clip', label: 'Demo clip' }],
      browserCameraSupported: false,
      applySupported: true,
      configurationResumeSupported: true,
      sourceRevision,
    },
  };
}

function makeConflictError(message: string): SourceSetupError {
  const envelope: BackendErrorEnvelope = {
    success: false,
    statusCode: 409,
    code: 'CONFLICT',
    message,
    requestId: 'req-conflict-test',
    timestamp: '2026-12-03T12:30:00.000Z',
    path: `/api/v1/sites/${SITE_ID}/cameras/${CAM_ID}/source-hosts/edge-1/resume`,
  };
  return new (
    SourceSetupError as unknown as new (
      status: number,
      backendError?: BackendErrorEnvelope,
    ) => SourceSetupError
  )(409, envelope);
}

describe('Camera resume known 409 conflict vs uncertain error recovery', () => {
  beforeEach(async () => {
    window.localStorage.setItem(LANGUAGE_STORAGE_KEY, 'en');
    await i18n.changeLanguage('en');
  });

  afterEach(async () => {
    cleanup();
    await i18n.changeLanguage('en');
    vi.restoreAllMocks();
  });

  it('refreshes an offline host without issuing a camera command', async () => {
    const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const hosts = vi
      .fn<CameraSourceClient['hosts']>()
      .mockResolvedValueOnce([{ ...makeHost(), available: false }])
      .mockResolvedValue([makeHost()]);
    const resume = vi.fn<NonNullable<CameraSourceClient['resume']>>();
    render(
      <QueryClientProvider client={cache}>
        <CameraApplySavedBar
          apiUrl="http://localhost"
          token="test-token"
          siteId={SITE_ID}
          camera={{ id: CAM_ID, siteId: SITE_ID, name: 'Test camera', configurationVersion: 5 }}
          setupKey={['offline-host']}
          canWrite
          onUnauthorized={vi.fn()}
          client={{ hosts, probe: vi.fn(), resume }}
        />
      </QueryClientProvider>,
    );
    await userEvent.click(await screen.findByTestId('camera-recheck-ai-host'));
    expect(await screen.findByTestId('camera-sticky-apply-btn')).toBeTruthy();
    expect(resume).not.toHaveBeenCalled();
  });

  it.each(['en', 'vi'])(
    'guides unfinished setup instead of offering a failing Apply action (%s)',
    async (language) => {
      await i18n.changeLanguage(language);
      const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const resume = vi.fn<NonNullable<CameraSourceClient['resume']>>();
      let unfinished = true;
      const now = new Date().toISOString();
      render(
        <QueryClientProvider client={cache}>
          <CameraApplySavedBar
            apiUrl="http://localhost"
            token="test-token"
            siteId={SITE_ID}
            camera={{ id: CAM_ID, siteId: SITE_ID, name: 'Test camera', configurationVersion: 5 }}
            setupKey={['unfinished-setup']}
            canWrite
            onUnauthorized={vi.fn()}
            client={{ hosts: async () => [makeHost()], probe: vi.fn(), resume }}
            statusContext={{
              setupKey: ['unfinished-setup'],
              token: 'test-token',
              siteId: SITE_ID,
              enabled: true,
              onUnauthorized: vi.fn(),
              client: {
                getCameraApplicationStatus: async () =>
                  ({
                    siteId: SITE_ID,
                    cameraId: CAM_ID,
                    desiredRevision: 5,
                    reportedRevision: null,
                    applicationState: 'PENDING',
                    viewValidity: 'UNCONFIRMED',
                    reasonCode: unfinished
                      ? 'CONFIGURATION_NOT_ISSUED'
                      : 'DESIRED_CONFIGURATION_PENDING',
                    lastReceiptAt: null,
                    observedAt: now,
                  }) satisfies CameraApplicationStatus,
              },
            }}
          />
        </QueryClientProvider>,
      );
      const guidance = await screen.findByTestId('camera-setup-incomplete-guidance');
      expect(guidance.textContent).toMatch(
        language === 'vi' ? /Hoàn tất vùng giám sát và PPE/ : /Complete monitoring areas and PPE/,
      );
      expect(guidance.textContent).not.toMatch(/CONFIGURATION_NOT_ISSUED|worker|generation/i);
      expect(screen.queryByTestId('camera-sticky-apply-btn')).toBeNull();
      expect(resume).not.toHaveBeenCalled();
      unfinished = false;
      await cache.invalidateQueries();
      expect(await screen.findByTestId('camera-sticky-apply-btn')).toBeTruthy();
      expect(resume).not.toHaveBeenCalled();
    },
  );

  it('refreshes hosts/queries, clears old commandId, and shows Apply current configuration in CameraSourceSetupPanel on known 409 "Accepted camera configuration or source owner changed" (EN/VI)', async () => {
    const user = userEvent.setup();
    const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const appStatusKey = ['scope-a', SITE_ID, CAM_ID, 'application-status'];
    cache.setQueryData(appStatusKey, { applicationState: 'PENDING' });

    let revision = 2;
    const hosts = vi.fn<CameraSourceClient['hosts']>(async () => [makeHost('edge-1', revision)]);
    const resume = vi
      .fn<NonNullable<CameraSourceClient['resume']>>()
      .mockImplementationOnce(async () => {
        revision = 3;
        throw makeConflictError('Accepted camera configuration or source owner changed');
      })
      .mockResolvedValue({
        state: 'STARTED',
        commandId: 'ignored',
        sourceRevision: 3,
        currentGenerationId: '33333333-3333-4333-8333-333333333303',
        configurationVersion: 13,
        viewRevision: 4,
        bundleSha256: 'a'.repeat(64),
      });

    const client: CameraSourceClient = { hosts, probe: vi.fn(), resume };
    const renderAt = (version: number) => (
      <QueryClientProvider client={cache}>
        <CameraSourceSetupPanel
          apiUrl="http://localhost"
          token="private-token"
          siteId={SITE_ID}
          camera={{ id: CAM_ID, name: 'Gate camera', configurationVersion: version }}
          setupKey={['scope-a']}
          canWrite
          onUnauthorized={vi.fn()}
          client={client}
        />
      </QueryClientProvider>
    );

    const view = render(renderAt(12));
    await user.click(
      await screen.findByRole('button', {
        name: /Apply saved configuration|Áp dụng cấu hình đã lưu/,
      }),
    );

    const alert = await screen.findByTestId('camera-resume-known-conflict');
    expect(alert.getAttribute('data-conflict-kind')).toBe('STALE_CONFIGURATION_OR_OWNER');
    expect(alert.textContent).toMatch(/saved camera configuration or active source owner changed/i);
    expect(screen.queryByText(/result was not confirmed/i)).toBeNull();
    expect(screen.queryByRole('button', { name: /Retry the same request/i })).toBeNull();

    await waitFor(() => expect(hosts).toHaveBeenCalledTimes(2));
    expect(cache.getQueryState(appStatusKey)?.isInvalidated).toBe(true);

    const applyCurrentBtn = await screen.findByRole('button', {
      name: 'Apply current configuration',
    });

    await i18n.changeLanguage('vi');
    await waitFor(() => {
      expect(screen.getByTestId('camera-resume-known-conflict').textContent).toMatch(
        /Cấu hình camera đã lưu hoặc phiên nguồn hiện tại đã thay đổi/i,
      );
      expect(screen.getByRole('button', { name: 'Áp dụng cấu hình hiện tại' })).toBeTruthy();
    });
    await i18n.changeLanguage('en');

    // Camera configurationVersion also refreshes 12 -> 13; known-conflict guidance remains until applied
    view.rerender(renderAt(13));
    expect(screen.getByTestId('camera-resume-known-conflict')).toBeTruthy();

    await waitFor(() => expect((applyCurrentBtn as HTMLButtonElement).disabled).toBe(false));
    await user.click(screen.getByRole('button', { name: 'Apply current configuration' }));

    await waitFor(() => expect(resume).toHaveBeenCalledTimes(2));
    const firstCmd = resume.mock.calls[0]?.[5];
    const secondCmd = resume.mock.calls[1]?.[5];
    expect(firstCmd).toMatchObject({ expectedRevision: 2, expectedConfigurationVersion: 12 });
    expect(secondCmd).toMatchObject({ expectedRevision: 3, expectedConfigurationVersion: 13 });
    expect(secondCmd?.commandId).not.toBe(firstCmd?.commandId);

    await screen.findByText(/Check configuration status and live frames/i);
    expect(screen.queryByTestId('camera-resume-known-conflict')).toBeNull();
  });

  it.each([false, true, 'background'])('host recovery %s', async (retryHost) => {
    const user = userEvent.setup();
    const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const nowIso = new Date().toISOString();
    let revision = 2;
    const hosts = vi.fn<CameraSourceClient['hosts']>(async () => [makeHost('edge-1', revision)]);
    const resume = vi
      .fn<NonNullable<CameraSourceClient['resume']>>()
      .mockImplementationOnce(async () => {
        revision = 4;
        throw makeConflictError('Camera source revision changed');
      })
      .mockResolvedValue({
        state: 'STARTED',
        commandId: 'ignored',
        sourceRevision: 4,
        currentGenerationId: '33333333-3333-4333-8333-333333333304',
        configurationVersion: 5,
        viewRevision: 2,
        bundleSha256: 'b'.repeat(64),
      });

    render(
      <QueryClientProvider client={cache}>
        <CameraApplySavedBar
          apiUrl="http://localhost"
          token="private-token"
          siteId={SITE_ID}
          camera={{ id: CAM_ID, siteId: SITE_ID, name: 'Gate camera', configurationVersion: 5 }}
          setupKey={['sticky-conflict-test']}
          canWrite
          statusContext={{
            setupKey: ['sticky-conflict-test'],
            token: 'private-token',
            siteId: SITE_ID,
            enabled: true,
            onUnauthorized: vi.fn(),
            client: {
              getCameraApplicationStatus: vi.fn().mockResolvedValue({
                siteId: SITE_ID,
                cameraId: CAM_ID,
                desiredRevision: 5,
                reportedRevision: 4,
                applicationState: 'PENDING',
                viewValidity: 'UNCONFIRMED',
                reasonCode: null,
                lastReceiptAt: nowIso,
                observedAt: nowIso,
              } satisfies CameraApplicationStatus),
            },
          }}
          onUnauthorized={vi.fn()}
          client={{ hosts, probe: vi.fn(), resume }}
        />
      </QueryClientProvider>,
    );

    let stickyBtn = await screen.findByTestId('camera-sticky-apply-btn');
    if (retryHost) hosts.mockRejectedValueOnce(new SourceSetupError(503));
    await user.click(stickyBtn);
    if (retryHost) {
      const retry = await screen.findByTestId('camera-recheck-ai-host');
      if (retryHost === 'background')
        await cache.refetchQueries({ queryKey: ['sticky-conflict-test', 'camera-source-hosts'] });
      else await user.click(retry);
      stickyBtn = await screen.findByTestId('camera-sticky-apply-btn');
      expect(resume).toHaveBeenCalledTimes(1);
    }

    const alert = await screen.findByTestId('camera-resume-known-conflict');
    expect(alert.getAttribute('data-conflict-kind')).toBe('STALE_CONFIGURATION_OR_OWNER');
    expect(stickyBtn.textContent).toBe('Apply current configuration');
    expect(screen.queryByText(/result was not confirmed/i)).toBeNull();
    await waitFor(() => expect(hosts).toHaveBeenCalledTimes(retryHost ? 3 : 2));

    await waitFor(() => expect((stickyBtn as HTMLButtonElement).disabled).toBe(false));
    await user.click(stickyBtn);

    await waitFor(() => expect(resume).toHaveBeenCalledTimes(2));
    expect(resume.mock.calls[1]?.[5]?.commandId).not.toBe(resume.mock.calls[0]?.[5]?.commandId);
    expect(resume.mock.calls[1]?.[5]?.expectedRevision).toBe(4);
    await screen.findByText(/A started session alone does not confirm monitoring is ready/i);
  });

  it('distinguishes PPE policy initialization and browser uplink conflicts cleanly without falling back to uncertain retry', async () => {
    for (const scenario of [
      {
        message: 'Camera PPE policy initialization is required',
        expectedKind: 'PPE_POLICY_REQUIRED',
        expectedPattern: /PPE policy must be initialized/i,
      },
      {
        message:
          'Camera has an active browser uplink session; stop it before resuming a physical source',
        expectedKind: 'BROWSER_UPLINK_ACTIVE',
        expectedPattern: /active browser camera stream/i,
      },
    ]) {
      const user = userEvent.setup();
      const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const hosts = vi.fn<CameraSourceClient['hosts']>(async () => [makeHost('edge-1', 2)]);
      const resume = vi
        .fn<NonNullable<CameraSourceClient['resume']>>()
        .mockRejectedValueOnce(makeConflictError(scenario.message));

      render(
        <QueryClientProvider client={cache}>
          <CameraSourceSetupPanel
            apiUrl="http://localhost"
            token="private-token"
            siteId={SITE_ID}
            camera={{ id: CAM_ID, name: 'Gate camera', configurationVersion: 3 }}
            setupKey={['scope-subclasses', scenario.expectedKind]}
            canWrite
            onUnauthorized={vi.fn()}
            client={{ hosts, probe: vi.fn(), resume }}
          />
        </QueryClientProvider>,
      );

      await user.click(await screen.findByRole('button', { name: 'Apply saved configuration' }));
      const alert = await screen.findByTestId('camera-resume-known-conflict');
      expect(alert.getAttribute('data-conflict-kind')).toBe(scenario.expectedKind);
      expect(alert.textContent).toMatch(scenario.expectedPattern);
      expect(screen.getByRole('button', { name: 'Apply current configuration' })).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Retry the same request' })).toBeNull();
      cleanup();
    }
  });

  it('keeps uncertain retry with the IDENTICAL commandId for 503, network TypeError, empty 409, and reconciliation 409s', async () => {
    const scenarios: Array<{ label: string; error: unknown }> = [
      { label: '503 unavailable', error: new SourceSetupError(503) },
      { label: 'network error', error: new TypeError('Failed to fetch') },
      { label: 'empty 409 without envelope', error: new SourceSetupError(409) },
      {
        label: '409 requires reconciliation',
        error: makeConflictError('Configuration resume requires reconciliation'),
      },
      {
        label: '409 lock in progress',
        error: makeConflictError('Camera source operation in progress'),
      },
      {
        label: '409 command changed',
        error: makeConflictError('Configuration resume command changed'),
      },
    ];

    for (const scenario of scenarios) {
      const user = userEvent.setup();
      const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const hosts = vi.fn<CameraSourceClient['hosts']>(async () => [makeHost('edge-1', 2)]);
      const resume = vi
        .fn<NonNullable<CameraSourceClient['resume']>>()
        .mockRejectedValueOnce(scenario.error)
        .mockResolvedValue({
          state: 'STARTED',
          commandId: 'ignored',
          sourceRevision: 2,
          currentGenerationId: '33333333-3333-4333-8333-333333333305',
          configurationVersion: 12,
          viewRevision: 1,
          bundleSha256: 'c'.repeat(64),
        });

      render(
        <QueryClientProvider client={cache}>
          <CameraSourceSetupPanel
            apiUrl="http://localhost"
            token="private-token"
            siteId={SITE_ID}
            camera={{ id: CAM_ID, name: 'Gate camera', configurationVersion: 12 }}
            setupKey={['uncertain-idempotency', scenario.label]}
            canWrite
            onUnauthorized={vi.fn()}
            client={{ hosts, probe: vi.fn(), resume }}
          />
        </QueryClientProvider>,
      );

      await user.click(await screen.findByRole('button', { name: 'Apply saved configuration' }));

      const retryBtn = await screen.findByRole('button', { name: 'Retry the same request' });
      expect(screen.getByText(/result was not confirmed/i)).toBeTruthy();
      expect(screen.queryByTestId('camera-resume-known-conflict')).toBeNull();
      // Uncertain path does not trigger extra hosts refetch on failure
      expect(hosts).toHaveBeenCalledTimes(1);

      await user.click(retryBtn);
      await waitFor(() => expect(resume).toHaveBeenCalledTimes(2));
      expect(resume.mock.calls[1]?.[5]).toEqual(resume.mock.calls[0]?.[5]);
      cleanup();
    }
  });

  it('clears known-conflict state and pending command cleanly on camera switch, host switch, or 401/403 revocation', async () => {
    const user = userEvent.setup();
    const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const onUnauthorized = vi.fn();
    const hostA = makeHost('edge-1', 2);
    const hostB = makeHost('edge-2', 5);
    const hosts = vi.fn<CameraSourceClient['hosts']>(async () => [hostA, hostB]);
    const resume = vi
      .fn<NonNullable<CameraSourceClient['resume']>>()
      .mockRejectedValueOnce(
        makeConflictError('Accepted camera configuration or source owner changed'),
      )
      .mockRejectedValueOnce(new SourceSetupError(403));

    const view = render(
      <QueryClientProvider client={cache}>
        <CameraApplySavedBar
          apiUrl="http://localhost"
          token="private-token"
          siteId={SITE_ID}
          camera={{ id: CAM_ID, siteId: SITE_ID, name: 'Gate camera A', configurationVersion: 3 }}
          setupKey={['scope-cleanup-test']}
          canWrite
          onUnauthorized={onUnauthorized}
          client={{ hosts, probe: vi.fn(), resume }}
        />
      </QueryClientProvider>,
    );

    await user.selectOptions(await screen.findByLabelText('Camera processing computer'), 'edge-1');
    await user.click(screen.getByTestId('camera-sticky-apply-btn'));
    expect(await screen.findByTestId('camera-resume-known-conflict')).toBeTruthy();

    // Host switch clears known-conflict state cleanly
    await user.selectOptions(screen.getByLabelText('Camera processing computer'), 'edge-2');
    await waitFor(() => expect(screen.queryByTestId('camera-resume-known-conflict')).toBeNull());

    // Switching back resets and then triggering 403 revokes cleanly without stale banner
    await user.click(screen.getByTestId('camera-sticky-apply-btn'));
    await waitFor(() => expect(onUnauthorized).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId('camera-resume-known-conflict')).toBeNull();

    // Switching camera yields a clean UI for CAM_OTHER_ID
    view.rerender(
      <QueryClientProvider client={cache}>
        <CameraApplySavedBar
          apiUrl="http://localhost"
          token="private-token"
          siteId={SITE_ID}
          camera={{
            id: CAM_OTHER_ID,
            siteId: SITE_ID,
            name: 'Gate camera B',
            configurationVersion: 1,
          }}
          setupKey={['scope-cleanup-test']}
          canWrite
          onUnauthorized={vi.fn()}
          client={{ hosts, probe: vi.fn(), resume: vi.fn() }}
        />
      </QueryClientProvider>,
    );
    expect(screen.queryByTestId('camera-resume-known-conflict')).toBeNull();
  });

  it('surfaces saved-vs-applied version difference and actionable next-step shortcuts for unfinished setup and known conflicts without mutating camera state (EN/VI)', async () => {
    const user = userEvent.setup();
    const nowIso = new Date().toISOString();
    const onOpenRegions = vi.fn();
    const onOpenPpe = vi.fn();
    const onOpenSource = vi.fn();
    const resume = vi
      .fn<NonNullable<CameraSourceClient['resume']>>()
      .mockRejectedValueOnce(makeConflictError('Camera PPE policy initialization is required'))
      .mockRejectedValueOnce(
        makeConflictError(
          'Camera has an active browser uplink session; stop it before resuming a physical source',
        ),
      );

    // 1) CONFIGURATION_NOT_ISSUED: shows honest not-yet-confirmed badge + direct Regions/PPE buttons
    const unfinishedCache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const firstView = render(
      <QueryClientProvider client={unfinishedCache}>
        <CameraApplySavedBar
          apiUrl="http://localhost"
          token="test-token"
          siteId={SITE_ID}
          camera={{ id: CAM_ID, siteId: SITE_ID, name: 'Test camera', configurationVersion: 7 }}
          setupKey={['unfinished-next-actions']}
          canWrite
          onOpenRegions={onOpenRegions}
          onOpenPpe={onOpenPpe}
          onUnauthorized={vi.fn()}
          client={{ hosts: async () => [makeHost()], probe: vi.fn(), resume }}
          statusContext={{
            setupKey: ['unfinished-next-actions'],
            token: 'test-token',
            siteId: SITE_ID,
            enabled: true,
            onUnauthorized: vi.fn(),
            client: {
              getCameraApplicationStatus: async () =>
                ({
                  siteId: SITE_ID,
                  cameraId: CAM_ID,
                  desiredRevision: 7,
                  reportedRevision: null,
                  applicationState: 'PENDING',
                  viewValidity: 'UNCONFIRMED',
                  reasonCode: 'CONFIGURATION_NOT_ISSUED',
                  lastReceiptAt: null,
                  observedAt: nowIso,
                }) satisfies CameraApplicationStatus,
            },
          }}
        />
      </QueryClientProvider>,
    );

    const notConfirmedBadge = await screen.findByTestId('camera-apply-saved-vs-reported');
    expect(notConfirmedBadge.textContent).toBe('Not yet confirmed by AI');
    const openRegionsBtn = screen.getByTestId('camera-apply-open-regions');
    const openPpeBtn = screen.getByTestId('camera-apply-open-ppe');
    await user.click(openRegionsBtn);
    await user.click(openPpeBtn);
    expect(onOpenRegions).toHaveBeenCalledWith(openRegionsBtn);
    expect(onOpenPpe).toHaveBeenCalledWith(openPpeBtn);
    expect(resume).not.toHaveBeenCalled();

    await i18n.changeLanguage('vi');
    await waitFor(() => {
      expect(screen.getByTestId('camera-apply-saved-vs-reported').textContent).toBe(
        'AI chưa xác nhận',
      );
      expect(screen.getByTestId('camera-apply-open-regions').textContent).toBe('Mở vùng quan sát');
      expect(screen.getByTestId('camera-apply-open-ppe').textContent).toBe('Mở chính sách PPE');
    });
    await i18n.changeLanguage('en');
    firstView.unmount();

    // 2) Saved v7 vs AI reported v5 + PPE_POLICY_REQUIRED and BROWSER_UPLINK_ACTIVE conflict shortcuts
    onOpenPpe.mockReset();
    onOpenSource.mockReset();
    const diffCache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={diffCache}>
        <CameraApplySavedBar
          apiUrl="http://localhost"
          token="test-token"
          siteId={SITE_ID}
          camera={{ id: CAM_ID, siteId: SITE_ID, name: 'Test camera', configurationVersion: 7 }}
          setupKey={['diff-conflict-next-actions']}
          canWrite
          onOpenPpe={onOpenPpe}
          onOpenSource={onOpenSource}
          onUnauthorized={vi.fn()}
          client={{ hosts: async () => [makeHost()], probe: vi.fn(), resume }}
          statusContext={{
            setupKey: ['diff-conflict-next-actions'],
            token: 'test-token',
            siteId: SITE_ID,
            enabled: true,
            onUnauthorized: vi.fn(),
            client: {
              getCameraApplicationStatus: async () =>
                ({
                  siteId: SITE_ID,
                  cameraId: CAM_ID,
                  desiredRevision: 7,
                  reportedRevision: 5,
                  applicationState: 'PENDING',
                  viewValidity: 'UNCONFIRMED',
                  reasonCode: 'DESIRED_CONFIGURATION_PENDING',
                  lastReceiptAt: nowIso,
                  observedAt: nowIso,
                }) satisfies CameraApplicationStatus,
            },
          }}
        />
      </QueryClientProvider>,
    );

    const diffBadge = await screen.findByTestId('camera-apply-saved-vs-reported');
    expect(diffBadge.textContent).toBe('AI last reported v5');
    await i18n.changeLanguage('vi');
    await waitFor(() => {
      expect(screen.getByTestId('camera-apply-saved-vs-reported').textContent).toBe(
        'AI đang báo cáo v5',
      );
    });
    await i18n.changeLanguage('en');

    const applyBtn = await screen.findByTestId('camera-sticky-apply-btn');
    await user.click(applyBtn);
    const conflictPpeBtn = await screen.findByTestId('camera-conflict-open-ppe');
    await user.click(conflictPpeBtn);
    expect(onOpenPpe).toHaveBeenCalledWith(conflictPpeBtn);

    await waitFor(() => expect((applyBtn as HTMLButtonElement).disabled).toBe(false));
    await user.click(applyBtn);
    const conflictSourceBtn = await screen.findByTestId('camera-conflict-open-source');
    await user.click(conflictSourceBtn);
    expect(onOpenSource).toHaveBeenCalledWith(conflictSourceBtn);
  });
});
