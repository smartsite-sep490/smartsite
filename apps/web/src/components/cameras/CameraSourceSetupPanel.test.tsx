// @vitest-environment jsdom
import React from 'react';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import i18n, { LANGUAGE_STORAGE_KEY } from '../../i18n';
import { CameraSourceSetupPanel } from './CameraSourceSetupPanel';
import {
  BrowserCameraUplinkError,
  SourceSetupError,
  type BrowserCameraUplinkClient,
  type CameraSourceClient,
  type SourceHost,
} from '@smartsite/api-client';
import { BrowserCaptureContext } from './useSessionBrowserCameraUplink';

beforeEach(async () => {
  window.localStorage.setItem(LANGUAGE_STORAGE_KEY, 'en');
  await i18n.changeLanguage('en');
});

afterEach(async () => {
  cleanup();
  await i18n.changeLanguage('en');
});
const host = {
  id: 'edge',
  label: 'AI at Site A',
  available: true,
  capabilities: {
    sourceKinds: ['WEBCAM', 'RTSP', 'VIDEO'] as ('WEBCAM' | 'RTSP' | 'VIDEO')[],
    webcams: [{ id: 'usb0', label: 'USB Camera' }],
    videos: [{ id: 'clip', label: 'Demo clip' }],
    browserCameraSupported: false,
    applySupported: false,
  },
};
const defaultUnsupportedBrowserUplinkClient: BrowserCameraUplinkClient = {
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
function setup(
  client: CameraSourceClient,
  browserUplinkClient: BrowserCameraUplinkClient = defaultUnsupportedBrowserUplinkClient,
) {
  const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const atVersion = (version: number) => (
    <QueryClientProvider client={cache}>
      <CameraSourceSetupPanel
        apiUrl="http://localhost"
        token="private-token"
        siteId="site-a"
        camera={{ id: 'cam-a', name: 'Gate camera', configurationVersion: version }}
        setupKey={['scope-a']}
        canWrite
        onUnauthorized={vi.fn()}
        client={client}
        browserUplinkClient={browserUplinkClient}
      />
    </QueryClientProvider>
  );
  const view = render(atVersion(12));
  return {
    ...view,
    cache,
    setCameraVersion: (version: number) => view.rerender(atVersion(version)),
  };
}
describe('source-specific camera setup', () => {
  it('routes a USB camera and a demo video to their own hosts even when source IDs match', async () => {
    const probe = vi.fn<CameraSourceClient['probe']>().mockRejectedValue(new SourceSetupError(409));
    const second = { ...host, id: 'edge-b', label: 'South building' };
    setup({ hosts: async () => [host, second], probe });
    const user = userEvent.setup();

    const devices = await screen.findByLabelText('Device');
    expect(screen.queryByTestId('camera-source-host-choice-required')).toBeNull();
    const usb = within(devices).getByRole('option', { name: /USB Camera.*South building/ });
    await user.selectOptions(devices, usb);
    await user.click(screen.getByRole('button', { name: 'Test connection' }));
    expect(probe.mock.calls[0]?.slice(4, 6)).toEqual([
      'edge-b',
      { kind: 'WEBCAM', deviceId: 'usb0' },
    ]);

    await user.click(screen.getByRole('radio', { name: /Recorded video/i }));
    const videos = await screen.findByLabelText(/^(Video|Video file)$/);
    const clip = within(videos).getByRole('option', { name: /Demo clip.*AI at Site A/ });
    await user.selectOptions(videos, clip);
    await user.click(screen.getByRole('button', { name: 'Test connection' }));
    expect(probe.mock.calls[1]?.slice(4, 6)).toEqual(['edge', { kind: 'VIDEO', assetId: 'clip' }]);
  });

  it('clears a lost USB selection instead of reusing its device ID on the remaining host', async () => {
    const second = { ...host, id: 'edge-b', label: 'South building' };
    const hosts = vi.fn().mockResolvedValueOnce([host, second]).mockResolvedValue([host]);
    const probe = vi.fn();
    const { cache } = setup({ hosts, probe });
    const user = userEvent.setup();
    const devices = await screen.findByLabelText<HTMLSelectElement>('Device');
    await user.selectOptions(
      devices,
      within(devices).getByRole('option', { name: /USB Camera.*South building/ }),
    );
    expect(devices.value).toBe('edge-b:usb0');
    await act(async () => {
      await cache.invalidateQueries();
    });
    await waitFor(() => expect(devices.value).toBe(''));
    expect(
      (screen.getByRole('button', { name: 'Test connection' }) as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(probe).not.toHaveBeenCalled();
  });

  it('tests RTSP without choosing a host and applies the exact returned receipt', async () => {
    const receipt = {
      state: 'TESTED',
      receiptId: 'rtsp-receipt',
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      sourceKind: 'LIVE',
      frame: {
        width: 640,
        height: 480,
        capturedAt: new Date().toISOString(),
        imageDataUrl: 'data:image/jpeg;base64,/9j/2Q==',
      },
    };
    const probeAutomaticRtsp = vi
      .fn()
      .mockResolvedValue({ hostId: 'second', sourceRevision: 9, result: receipt });
    const apply = vi.fn().mockResolvedValue({ state: 'RUNNING' });
    const capable = {
      ...host,
      automaticRtspProbeSupported: true,
      capabilities: { ...host.capabilities, applySupported: true },
    };
    setup({
      hosts: async () => [capable, { ...capable, id: 'second' }],
      probeAutomaticRtsp,
      probe: vi.fn(),
      apply,
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('radio', { name: /IP camera \/ RTSP/i }));
    expect(screen.queryByTestId('camera-source-host-choice-required')).toBeNull();
    await user.type(screen.getByLabelText('RTSP URL'), 'rtsp://192.0.2.50/stream');
    await user.click(screen.getByRole('button', { name: /Test connection/ }));
    await waitFor(() => expect(probeAutomaticRtsp).toHaveBeenCalledTimes(1));
    await user.click(await screen.findByRole('button', { name: 'Save and activate source' }));
    const confirm = screen.getByTestId('camera-source-apply-confirm');
    await user.click(within(confirm).getByRole('button', { name: 'Confirm source replacement' }));
    expect(apply.mock.calls[0]?.[4]).toBe('second');
    expect(apply.mock.calls[0]?.[5]).toMatchObject({
      receiptId: 'rtsp-receipt',
      expectedRevision: 9,
    });
  });

  it.each([
    [400, 'RTSP address was not accepted'],
    [409, 'busy or has no free camera slot'],
    [503, 'camera service is unavailable'],
    [504, 'timed out'],
  ] as const)(
    'explains RTSP probe %i without changing the draft or applying',
    async (status, message) => {
      const probe = vi.fn().mockRejectedValue(new SourceSetupError(status));
      const apply = vi.fn();
      setup({ hosts: async () => [host], probe, apply });
      const user = userEvent.setup();
      await user.click(await screen.findByRole('radio', { name: /IP camera \/ RTSP/i }));
      const url = screen.getByLabelText<HTMLInputElement>('RTSP URL');
      await user.type(url, 'rtsp://192.0.2.50/stream');
      await user.click(screen.getByRole('button', { name: 'Test connection' }));
      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toContain(message);
      expect(alert.textContent).not.toContain('192.0.2.50');
      expect(url.value).toBe('rtsp://192.0.2.50/stream');
      expect(probe).toHaveBeenCalledTimes(1);
      expect(apply).not.toHaveBeenCalled();
    },
  );

  it('preserves explicit RTSP testing when the deployed Backend has no automatic route', async () => {
    const probeAutomaticRtsp = vi.fn();
    const capable = { ...host, capabilities: { ...host.capabilities, applySupported: true } };
    setup({
      hosts: async () => [capable, { ...capable, id: 'second' }],
      probeAutomaticRtsp,
      probe: vi.fn(),
    });
    await userEvent.setup().click(await screen.findByRole('radio', { name: /IP camera \/ RTSP/i }));
    expect(await screen.findByTestId('camera-source-host-choice-required')).toBeTruthy();
    expect(probeAutomaticRtsp).not.toHaveBeenCalled();
  });

  it('manually retries an uncertain result with the exact original command, never a new request', async () => {
    const resume = vi
      .fn()
      .mockRejectedValueOnce(new SourceSetupError(503))
      .mockResolvedValue({
        state: 'STARTED',
        sourceRevision: 2,
        configurationVersion: 12,
        currentGenerationId: 'new-owner',
        viewRevision: 7,
        bundleSha256: 'a'.repeat(64),
      });
    setup({
      hosts: async () => [
        {
          ...host,
          capabilities: {
            ...host.capabilities,
            configurationResumeSupported: true,
            sourceRevision: 2,
          },
        },
      ],
      probe: vi.fn(),
      resume,
    } as CameraSourceClient);
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole('button', {
        name: /Apply saved configuration|Áp dụng cấu hình đã lưu/,
      }),
    );
    const retry = await screen.findByRole('button', {
      name: /Retry the same request|Thử lại cùng yêu cầu/,
    });
    expect(resume).toHaveBeenCalledTimes(1);
    await user.click(retry);
    await screen.findByText(/Check configuration status|Kiểm tra trạng thái cấu hình/);
    expect(resume).toHaveBeenCalledTimes(2);
    expect(resume.mock.calls[1]?.[5]).toEqual(resume.mock.calls[0]?.[5]);
  });
  it('resumes saved configuration without testing or replacing the source', async () => {
    const resume = vi.fn().mockResolvedValue({
      state: 'STARTED',
      commandId: 'resume',
      sourceRevision: 2,
      currentGenerationId: 'new-owner',
      configurationVersion: 12,
      viewRevision: 7,
      bundleSha256: 'a'.repeat(64),
    });
    const probe = vi.fn();
    const view = setup({
      hosts: async () => [
        {
          ...host,
          capabilities: {
            ...host.capabilities,
            configurationResumeSupported: true,
            sourceRevision: 2,
          },
        },
      ],
      probe,
      resume,
    } as CameraSourceClient);
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole('button', {
        name: /Apply saved configuration|Áp dụng cấu hình đã lưu/,
      }),
    );
    await waitFor(() => expect(resume).toHaveBeenCalledTimes(1));
    expect(probe).not.toHaveBeenCalled();
    expect(resume.mock.calls[0]?.[5]).toMatchObject({
      expectedRevision: 2,
      expectedConfigurationVersion: 12,
    });
    expect(
      await screen.findByText(/Check configuration status|Kiểm tra trạng thái cấu hình/),
    ).toBeTruthy();
    view.setCameraVersion(13);
    const applyAgain = screen.getByRole('button', {
      name: /Apply saved configuration|Áp dụng cấu hình đã lưu/,
    });
    await waitFor(() => expect((applyAgain as HTMLButtonElement).disabled).toBe(false));
    await user.click(applyAgain);
    await waitFor(() => expect(resume).toHaveBeenCalledTimes(2));
    expect(resume.mock.calls[1]?.[5]).toMatchObject({ expectedConfigurationVersion: 13 });
  });
  it('applies only a successful live receipt after explicit replacement confirmation and reports running separately from geometry/PPE setup', async () => {
    const user = userEvent.setup();
    const apply = vi.fn().mockResolvedValue({
      state: 'RUNNING',
      commandId: 'command',
      sourceRevision: 1,
      sourceKind: 'LIVE',
      currentGenerationId: 'generation',
    });
    setup({
      hosts: async () => [
        {
          ...host,
          capabilities: { ...host.capabilities, applySupported: true, sourceRevision: 0 },
        },
      ],
      probe: async () => ({
        state: 'TESTED',
        receiptId: 'receipt',
        expiresAt: new Date(Date.now() + 60000).toISOString(),
        sourceKind: 'LIVE',
        frame: {
          width: 640,
          height: 480,
          capturedAt: new Date().toISOString(),
          imageDataUrl: 'data:image/jpeg;base64,/9j/2Q==',
        },
      }),
      apply,
    });
    await user.selectOptions(await screen.findByLabelText(/Device|Thiết bị/), 'usb0');
    expect(screen.queryByRole('button', { name: /Save and activate|Lưu và kích hoạt/ })).toBeNull();
    await user.click(screen.getByRole('button', { name: /Test connection|Kiểm tra kết nối/ }));
    await user.click(
      await screen.findByRole('button', { name: /Save and activate|Lưu và kích hoạt/ }),
    );
    expect(apply).not.toHaveBeenCalled();
    expect(screen.getByTestId('camera-source-apply-confirm')).toBeTruthy();
    await user.click(
      screen.getByRole('button', { name: /Confirm source replacement|Xác nhận đổi nguồn/ }),
    );
    await screen.findByText(/Source is running|Nguồn đang chạy/);
    expect(apply.mock.calls[0]?.[5]).toMatchObject({ receiptId: 'receipt', expectedRevision: 0 });
  });
  it('selects host webcam without RTSP and displays a real test result separately from applying AI', async () => {
    const user = userEvent.setup(),
      probe = vi.fn().mockResolvedValue({
        state: 'TESTED',
        receiptId: 'receipt',
        expiresAt: new Date(Date.now() + 60000).toISOString(),
        sourceKind: 'LIVE',
        frame: {
          width: 640,
          height: 480,
          capturedAt: new Date().toISOString(),
          imageDataUrl: 'data:image/jpeg;base64,/9j/2Q==',
        },
      });
    setup({ hosts: async () => [host], probe });
    await user.selectOptions(await screen.findByLabelText(/Device|Thiết bị/), 'usb0');
    expect(screen.queryByLabelText(/RTSP URL|Địa chỉ RTSP/)).toBeNull();
    await user.click(screen.getByRole('button', { name: /Test connection|Kiểm tra kết nối/ }));
    await screen.findByRole('img');
    expect(probe.mock.calls[0]?.[5]).toEqual({ kind: 'WEBCAM', deviceId: 'usb0' });
    expect(screen.getByText(/no source changes|not.*applied|chưa.*áp dụng/i)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Start AI|Bật AI/ })).toBeNull();
  });
  it('source change cancels an in-flight test and rejects the stale response', async () => {
    let resolve!: (value: unknown) => void;
    const probe = vi.fn<CameraSourceClient['probe']>(
      () =>
        new Promise<never>((r) => {
          resolve = r as (value: unknown) => void;
        }),
    );
    setup({ hosts: async () => [host], probe: probe as CameraSourceClient['probe'] });
    const user = userEvent.setup();
    await user.selectOptions(await screen.findByLabelText(/Device|Thiết bị/), 'usb0');
    await user.click(screen.getByRole('button', { name: /Test connection|Kiểm tra kết nối/ }));
    await user.click(screen.getByRole('radio', { name: /IP camera|Camera IP/ }));
    expect(probe.mock.calls[0]?.[6].aborted).toBe(true);
    resolve({
      state: 'TESTED',
      receiptId: 'stale',
      expiresAt: new Date(Date.now() + 60000).toISOString(),
      frame: { imageDataUrl: 'data:image/jpeg;base64,/9j/2Q==' },
    });
    await waitFor(() => expect(screen.queryByRole('img')).toBeNull());
  });
  it('separates registered camera, tested REPLAY receipt, saved backend vN, and applied worker stages without offering live activation for REPLAY or leaking RTSP passwords', async () => {
    const user = userEvent.setup();
    const probe = vi.fn().mockResolvedValue({
      state: 'TESTED',
      receiptId: 'replay-receipt',
      expiresAt: new Date(Date.now() + 60000).toISOString(),
      sourceKind: 'REPLAY',
      frame: {
        width: 640,
        height: 480,
        capturedAt: new Date().toISOString(),
        imageDataUrl: 'data:image/jpeg;base64,/9j/2Q==',
      },
    });
    setup({
      hosts: async () => [
        {
          ...host,
          capabilities: { ...host.capabilities, applySupported: true, sourceRevision: 1 },
        },
      ],
      probe,
      apply: vi.fn(),
    });
    await screen.findByLabelText(/Device|Thiết bị/);
    const stageSummary = screen.getByTestId('camera-source-stage-summary');
    expect(stageSummary.textContent).toContain('Gate camera (metadata v12)');
    expect(stageSummary.textContent).toContain('Backend v12');
    expect(stageSummary.textContent).toContain('Not tested yet');

    await user.click(screen.getByRole('radio', { name: /IP camera|Camera IP/ }));
    const pwInput = screen.getByLabelText(/Camera password|Mật khẩu camera/) as HTMLInputElement;
    await user.type(pwInput, 'secret-pass-1');
    expect(pwInput.value).toBe('secret-pass-1');

    // Switching to Recorded video clears transient RTSP password cleanly
    await user.click(screen.getByRole('radio', { name: /Recorded video|Video đã ghi/ }));
    await user.selectOptions(screen.getByLabelText(/Video/), 'clip');
    await user.click(screen.getByRole('button', { name: /Test connection|Kiểm tra kết nối/ }));
    await screen.findByRole('img');
    expect(screen.getByText(/RECORDED VIDEO · REPLAY/i)).toBeTruthy();
    expect(screen.getByText(/cannot be activated as a live AI source/i)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Save and activate|Lưu và kích hoạt/ })).toBeNull();
    expect(screen.getByTestId('camera-source-stage-summary').textContent).toContain(
      'REPLAY clip verified',
    );
  });

  describe('host prerequisite progressive disclosure and distinct states', () => {
    it('shows a clear no-host prerequisite gate for empty host lists, keeps RTSP selectable with disabled Test, hides unusable host selector, keeps Refresh hosts, and avoids conflicting disabled-camera test copy (EN/VI)', async () => {
      const user = userEvent.setup();
      const hostsFn = vi
        .fn<CameraSourceClient['hosts']>()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([]);
      const probe = vi.fn<CameraSourceClient['probe']>();

      const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      render(
        <QueryClientProvider client={cache}>
          <CameraSourceSetupPanel
            apiUrl="http://localhost"
            token="private-token"
            siteId="site-empty"
            camera={{
              id: 'cam-inactive',
              name: 'Yard Cam 1',
              configurationVersion: 1,
              status: 'INACTIVE',
            }}
            setupKey={['prereq-empty']}
            canWrite
            onUnauthorized={vi.fn()}
            client={{ hosts: hostsFn, probe }}
          />
        </QueryClientProvider>,
      );

      const gate = await screen.findByTestId('camera-source-host-prerequisite');
      expect(gate.getAttribute('role')).toBe('status');
      expect(gate.getAttribute('data-host-state')).toBe('empty');
      expect(
        within(gate).getByRole('heading', {
          name: /No camera connection is set up for this site/i,
        }),
      ).toBeTruthy();
      expect(gate.textContent).toMatch(/Registering a camera only saves its details/i);
      expect(gate.textContent).toMatch(/Ask your operator/i);

      // Must NOT render unusable host selector or fake onboarding links; RTSP remains selectable with fields visible and Test disabled
      expect(
        screen.queryByRole('combobox', {
          name: /^(AI host|Máy AI|Camera processing computer|Máy xử lý camera)$/,
        }),
      ).toBeNull();
      expect(screen.queryByRole('link')).toBeNull();
      await user.click(screen.getByRole('radio', { name: /IP camera \/ RTSP|Camera IP \/ RTSP/i }));
      expect(screen.getByLabelText(/^(RTSP URL|Địa chỉ RTSP)$/)).toBeTruthy();
      expect(screen.getByLabelText(/^(Camera username|Tài khoản camera)$/)).toBeTruthy();
      expect(screen.getByLabelText(/^(Camera password|Mật khẩu camera)$/)).toBeTruthy();
      const emptyTestBtn = screen.getByRole('button', {
        name: /^(Test connection|Kiểm tra kết nối)$/,
      }) as HTMLButtonElement;
      expect(emptyTestBtn.disabled).toBe(true);
      await user.click(emptyTestBtn);
      expect(probe).not.toHaveBeenCalled();

      // Must NOT show conflicting "you can test a connection now" or "Test only" badge while no host exists
      expect(screen.getByTestId('camera-source-inactive-badge').textContent).not.toMatch(
        /Test only|Chỉ kiểm tra/i,
      );
      expect(screen.getByTestId('camera-source-inactive-notice').textContent).not.toMatch(
        /you can test a connection now/i,
      );

      // Keeps one honest recovery action: Check connection again
      const refreshBtn = within(gate).getByRole('button', { name: /Check connection again/i });
      await user.click(refreshBtn);
      await waitFor(() => expect(hostsFn).toHaveBeenCalledTimes(2));

      // Vietnamese copy parity (prerequisite gate + visible RTSP form with disabled Test action)
      await i18n.changeLanguage('vi');
      await waitFor(() => {
        const viGate = screen.getByTestId('camera-source-host-prerequisite');
        expect(
          within(viGate).getByRole('heading', {
            name: /Công trường này chưa có kết nối xử lý camera/i,
          }),
        ).toBeTruthy();
        expect(viGate.textContent).toMatch(/Đăng ký camera chỉ lưu thông tin/i);
        expect(viGate.textContent).toMatch(/người vận hành/i);
        expect(viGate.textContent).not.toMatch(/nguồn hình vật lý|do vận hành gắn|máy AI/i);
        expect(within(viGate).getByRole('button', { name: /Kiểm tra lại kết nối/i })).toBeTruthy();
        expect(screen.getByLabelText('Địa chỉ RTSP')).toBeTruthy();
        expect(screen.getByLabelText('Tài khoản camera')).toBeTruthy();
        expect(screen.getByLabelText('Mật khẩu camera')).toBeTruthy();
        expect(
          (screen.getByRole('button', { name: 'Kiểm tra kết nối' }) as HTMLButtonElement).disabled,
        ).toBe(true);
      });
    });

    it('renders a distinct loading state without blank host selector or source radio cards while checking hosts', async () => {
      let resolveHosts!: (value: SourceHost[]) => void;
      const hostsFn = vi.fn<CameraSourceClient['hosts']>(
        () =>
          new Promise<SourceHost[]>((resolve) => {
            resolveHosts = resolve;
          }),
      );

      setup({ hosts: hostsFn, probe: vi.fn() });

      const loading = await screen.findByTestId('camera-source-host-loading');
      expect(loading.getAttribute('role')).toBe('status');
      expect(loading.textContent).toMatch(/Checking camera connection/i);
      expect(screen.queryByTestId('camera-source-host-prerequisite')).toBeNull();
      expect(
        screen.queryByRole('combobox', {
          name: /^(AI host|Máy AI|Camera processing computer|Máy xử lý camera)$/,
        }),
      ).toBeNull();
      expect(screen.queryByRole('radio')).toBeNull();

      resolveHosts([host]);
      expect(await screen.findByLabelText(/Device|Thiết bị/)).toBeTruthy();
      expect(screen.queryByTestId('camera-source-host-loading')).toBeNull();
    });

    it('keeps request error with Retry distinct from empty and unavailable, hides unusable controls, reveals source controls once Retry succeeds with an available host, and explains browser camera vs site USB clearly', async () => {
      const user = userEvent.setup();
      const hostsFn = vi
        .fn<CameraSourceClient['hosts']>()
        .mockRejectedValueOnce(new SourceSetupError(503))
        .mockResolvedValueOnce([host]);

      setup({ hosts: hostsFn, probe: vi.fn() });

      const errorGate = await screen.findByTestId('camera-source-host-prerequisite');
      expect(errorGate.getAttribute('role')).toBe('alert');
      expect(errorGate.getAttribute('data-host-state')).toBe('error');
      expect(errorGate.textContent).toMatch(/Could not check camera connection/i);
      expect(
        screen.queryByRole('combobox', {
          name: /^(AI host|Máy AI|Camera processing computer|Máy xử lý camera)$/,
        }),
      ).toBeNull();
      expect(screen.queryByRole('radio')).toBeNull();

      await user.click(within(errorGate).getByRole('button', { name: /Retry/i }));
      expect(await screen.findByLabelText(/Device|Thiết bị/)).toBeTruthy();
      expect(screen.queryByTestId('camera-source-host-prerequisite')).toBeNull();
      expect(screen.getByRole('radio', { name: /USB camera connected at site/i })).toBeTruthy();
      expect(screen.getByRole('radio', { name: /IP camera \/ RTSP/i })).toBeTruthy();
      expect(screen.getByRole('radio', { name: /Recorded video/i })).toBeTruthy();

      // Browser camera option remains explicitly unsupported and explains webcam0 belongs to the connected site machine, not viewing computer
      await user.click(screen.getByRole('radio', { name: /This browser camera/i }));
      const browserStatus = screen.getByRole('status');
      expect(browserStatus.textContent).toMatch(/webcam0/i);
      expect(browserStatus.textContent).toMatch(/connected processing machine/i);
      expect(browserStatus.textContent).toMatch(/not the computer you are viewing/i);

      await i18n.changeLanguage('vi');
      await waitFor(() => {
        expect(screen.getByRole('radio', { name: /Camera USB tại công trường/i })).toBeTruthy();
        expect(screen.getByRole('status').textContent).toMatch(/webcam0/i);
        expect(screen.getByRole('status').textContent).toMatch(/không phải máy bạn đang xem/i);
      });
    });

    it('keeps per-camera unavailable distinct from empty list, keeps RTSP selectable with disabled Test, and preserves sibling unavailable inspection inside connection details when another host is usable', async () => {
      const user = userEvent.setup();
      const unavailableHost: SourceHost = {
        id: 'edge-off',
        label: 'Site A Edge Box',
        available: false,
      };
      const hostsFn = vi
        .fn<CameraSourceClient['hosts']>()
        .mockResolvedValueOnce([unavailableHost])
        .mockResolvedValueOnce([host, unavailableHost]);
      const probe = vi.fn<CameraSourceClient['probe']>();

      setup({ hosts: hostsFn, probe });

      const unavailGate = await screen.findByTestId('camera-source-host-prerequisite');
      expect(unavailGate.getAttribute('role')).toBe('status');
      expect(unavailGate.getAttribute('data-host-state')).toBe('unavailable');
      expect(
        within(unavailGate).getByRole('heading', {
          name: /Cannot connect this camera yet/i,
        }),
      ).toBeTruthy();
      expect(unavailGate.textContent).toMatch(/Site A Edge Box/);
      expect(unavailGate.textContent).not.toMatch(/\boffline\b/i);
      expect(screen.queryByRole('combobox')).toBeNull();
      await user.click(screen.getByRole('radio', { name: /IP camera \/ RTSP|Camera IP \/ RTSP/i }));
      expect(screen.getByLabelText(/^(RTSP URL|Địa chỉ RTSP)$/)).toBeTruthy();
      expect(screen.getByLabelText(/^(Camera username|Tài khoản camera)$/)).toBeTruthy();
      expect(screen.getByLabelText(/^(Camera password|Mật khẩu camera)$/)).toBeTruthy();
      const unavailTestBtn = screen.getByRole('button', {
        name: /^(Test connection|Kiểm tra kết nối)$/,
      }) as HTMLButtonElement;
      expect(unavailTestBtn.disabled).toBe(true);
      await user.click(unavailTestBtn);
      expect(probe).not.toHaveBeenCalled();
      await user.click(
        screen.getByRole('radio', {
          name: /USB camera connected at site|Camera USB tại công trường/i,
        }),
      );

      // Refreshing to a mix of 1 usable + 1 unavailable sibling auto-binds the usable host in primary flow and allows inspecting the unavailable sibling inside Connection details
      await user.click(
        within(unavailGate).getByRole('button', { name: /Check connection again/i }),
      );
      expect(await screen.findByLabelText(/Device|Thiết bị/)).toBeTruthy();
      expect(screen.queryByTestId('camera-source-host-prerequisite')).toBeNull();
      const details = screen.getByTestId('camera-source-connection-details') as HTMLDetailsElement;
      expect(details.open).toBe(false);
      details.open = true;
      const hostSelect = within(details).getByRole('combobox', {
        name: 'Camera processing computer',
      });
      await user.selectOptions(hostSelect, 'edge-off');
      expect(
        screen.getByText(
          /Cannot connect this camera through the selected camera processing computer/i,
        ),
      ).toBeTruthy();
      expect(screen.getByText(/Cannot connect this camera through/i).textContent).not.toMatch(
        /\boffline\b/i,
      );
    });

    it('keeps forbidden (403) distinct from error/empty/offline and invokes onUnauthorized', async () => {
      const onUnauthorized = vi.fn();
      const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      render(
        <QueryClientProvider client={cache}>
          <CameraSourceSetupPanel
            apiUrl="http://localhost"
            token="expired-token"
            siteId="site-a"
            camera={{ id: 'cam-a', name: 'Gate camera', configurationVersion: 1 }}
            setupKey={['prereq-forbidden']}
            canWrite
            onUnauthorized={onUnauthorized}
            client={{
              hosts: vi.fn().mockRejectedValue(new SourceSetupError(403)),
              probe: vi.fn(),
            }}
          />
        </QueryClientProvider>,
      );

      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toMatch(/session no longer permits camera setup/i);
      expect(onUnauthorized).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole('combobox')).toBeNull();
      expect(screen.queryByRole('radio')).toBeNull();
    });

    it('scope replacement aborts in-flight host check and in-flight source probe while ignoring stale responses', async () => {
      const user = userEvent.setup();
      let resolveHostsA!: (value: SourceHost[]) => void;
      let hostsASignal: AbortSignal | undefined;
      let probeASignal: AbortSignal | undefined;
      let resolveProbeA!: (value: unknown) => void;

      const hostsFn = vi.fn<CameraSourceClient['hosts']>((_api, _tok, siteId, _camId, signal) => {
        if (siteId === 'site-pending') {
          hostsASignal = signal;
          return new Promise<SourceHost[]>((resolve) => {
            resolveHostsA = resolve;
          });
        }
        return Promise.resolve([host]);
      });

      const probeFn = vi.fn<CameraSourceClient['probe']>(
        (_api, _tok, _siteId, _camId, _hostId, _draft, signal) => {
          probeASignal = signal;
          return new Promise<never>((resolve) => {
            resolveProbeA = resolve as (value: unknown) => void;
          });
        },
      );

      const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const view = render(
        <QueryClientProvider client={cache}>
          <CameraSourceSetupPanel
            apiUrl="http://localhost"
            token="tok"
            siteId="site-pending"
            camera={{ id: 'cam-1', name: 'Cam 1', configurationVersion: 1 }}
            setupKey={['scope-1']}
            canWrite
            onUnauthorized={vi.fn()}
            client={{ hosts: hostsFn, probe: probeFn }}
          />
        </QueryClientProvider>,
      );

      await screen.findByTestId('camera-source-host-loading');
      expect(hostsASignal?.aborted).toBe(false);

      // Replace scope to site-b -> previous hosts() AbortSignal is aborted
      view.rerender(
        <QueryClientProvider client={cache}>
          <CameraSourceSetupPanel
            apiUrl="http://localhost"
            token="tok"
            siteId="site-b"
            camera={{ id: 'cam-2', name: 'Cam 2', configurationVersion: 1 }}
            setupKey={['scope-2']}
            canWrite
            onUnauthorized={vi.fn()}
            client={{ hosts: hostsFn, probe: probeFn }}
          />
        </QueryClientProvider>,
      );

      await waitFor(() => expect(hostsASignal?.aborted).toBe(true));
      resolveHostsA([]);

      // Start an in-flight probe on site-b, then replace camera scope -> probe AbortSignal aborts and stale image is ignored
      await user.selectOptions(await screen.findByLabelText(/Device|Thiết bị/), 'usb0');
      await user.click(screen.getByRole('button', { name: /Test connection|Kiểm tra kết nối/ }));
      expect(probeASignal?.aborted).toBe(false);

      view.rerender(
        <QueryClientProvider client={cache}>
          <CameraSourceSetupPanel
            apiUrl="http://localhost"
            token="tok"
            siteId="site-b"
            camera={{ id: 'cam-3', name: 'Cam 3', configurationVersion: 1 }}
            setupKey={['scope-3']}
            canWrite
            onUnauthorized={vi.fn()}
            client={{ hosts: hostsFn, probe: probeFn }}
          />
        </QueryClientProvider>,
      );

      expect(probeASignal?.aborted).toBe(true);
      resolveProbeA({
        state: 'TESTED',
        receiptId: 'stale-scope-receipt',
        expiresAt: new Date(Date.now() + 60000).toISOString(),
        sourceKind: 'LIVE',
        frame: {
          width: 640,
          height: 480,
          capturedAt: new Date().toISOString(),
          imageDataUrl: 'data:image/jpeg;base64,/9j/2Q==',
        },
      });
      await waitFor(() => expect(screen.queryByRole('img')).toBeNull());
    });

    it('blocks new apply/resume and hides stale source/footer controls on retained-data hosts.isError after a LIVE probe, while preserving uncertain committed apply reconciliation status', async () => {
      const user = userEvent.setup();
      const applyHost: SourceHost = {
        ...host,
        capabilities: {
          ...host.capabilities,
          applySupported: true,
          configurationResumeSupported: true,
          sourceRevision: 2,
        },
      };
      const hostsFn = vi
        .fn<CameraSourceClient['hosts']>()
        .mockResolvedValueOnce([applyHost])
        .mockRejectedValueOnce(new SourceSetupError(503))
        .mockResolvedValueOnce([applyHost])
        .mockRejectedValueOnce(new SourceSetupError(503));

      const probeFn = vi.fn<CameraSourceClient['probe']>().mockResolvedValue({
        state: 'TESTED',
        receiptId: 'live-receipt-retained',
        expiresAt: new Date(Date.now() + 60000).toISOString(),
        sourceKind: 'LIVE',
        frame: {
          width: 640,
          height: 480,
          capturedAt: new Date().toISOString(),
          imageDataUrl: 'data:image/jpeg;base64,/9j/2Q==',
        },
      });
      const applyFn = vi
        .fn<NonNullable<CameraSourceClient['apply']>>()
        .mockRejectedValueOnce(new SourceSetupError(503));
      const resumeFn = vi.fn<NonNullable<CameraSourceClient['resume']>>();

      const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      render(
        <QueryClientProvider client={cache}>
          <CameraSourceSetupPanel
            apiUrl="http://localhost"
            token="tok"
            siteId="site-a"
            camera={{ id: 'cam-a', name: 'Gate camera', configurationVersion: 12 }}
            setupKey={['retained-error-scope']}
            canWrite
            onUnauthorized={vi.fn()}
            client={{ hosts: hostsFn, probe: probeFn, apply: applyFn, resume: resumeFn }}
          />
        </QueryClientProvider>,
      );

      // 1) Initial load succeeds and user gets a valid LIVE probe receipt
      await user.selectOptions(await screen.findByLabelText(/Device|Thiết bị/), 'usb0');
      await user.click(screen.getByRole('button', { name: /Test connection|Kiểm tra kết nối/ }));
      expect(
        await screen.findByRole('button', { name: /Save and activate|Lưu và kích hoạt/ }),
      ).toBeTruthy();

      // 2) Background hosts refetch rejects while retaining previous hosts.data (NO reset click)
      await cache.refetchQueries({
        queryKey: ['retained-error-scope', 'camera-source-hosts', 'site-a', 'cam-a'],
      });

      const errorGate = await screen.findByTestId('camera-source-host-prerequisite');
      expect(errorGate.getAttribute('role')).toBe('alert');
      expect(errorGate.getAttribute('data-host-state')).toBe('error');
      expect(
        screen.queryByRole('button', { name: /Save and activate|Lưu và kích hoạt/ }),
      ).toBeNull();
      expect(screen.queryByRole('combobox')).toBeNull();
      expect(screen.queryByRole('radio')).toBeNull();
      expect(screen.queryByTestId('camera-source-resume-card')).toBeNull();
      expect(screen.queryByText(/After connecting the source/i)).toBeNull();
      expect(applyFn).not.toHaveBeenCalled();

      // 3) Retry recovers hosts -> re-test LIVE receipt -> explicit confirmation -> apply rejects with uncertain 503
      await user.click(within(errorGate).getByRole('button', { name: /Retry|Thử lại/i }));
      await user.selectOptions(await screen.findByLabelText(/Device|Thiết bị/), 'usb0');
      await user.click(screen.getByRole('button', { name: /Test connection|Kiểm tra kết nối/ }));
      await user.click(
        await screen.findByRole('button', { name: /Save and activate|Lưu và kích hoạt/ }),
      );
      await user.click(
        await screen.findByRole('button', {
          name: /Confirm source replacement|Xác nhận đổi nguồn/,
        }),
      );
      await screen.findByText(/Activation was not confirmed/i);
      expect(applyFn).toHaveBeenCalledTimes(1);

      // 4) Subsequent background hosts refetch fails with retained data -> uncertain apply reconciliation alert MUST stay visible while new apply stays blocked
      await cache.refetchQueries({
        queryKey: ['retained-error-scope', 'camera-source-hosts', 'site-a', 'cam-a'],
      });
      await screen.findByTestId('camera-source-host-prerequisite');
      expect(screen.getByText(/Activation was not confirmed/i)).toBeTruthy();
      expect(
        screen.queryByRole('button', { name: /Save and activate|Lưu và kích hoạt/ }),
      ).toBeNull();
      expect(applyFn).toHaveBeenCalledTimes(1);
    });

    it('auto-binds a single usable host without a primary host selector, shows truthful connection status only when proved, avoids automatic mutations, and uses plain VI/EN copy', async () => {
      const user = userEvent.setup();
      const probe = vi.fn<CameraSourceClient['probe']>().mockResolvedValue({
        state: 'TESTED',
        receiptId: 'live-receipt-1',
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        sourceKind: 'LIVE',
        frame: {
          width: 640,
          height: 360,
          capturedAt: new Date().toISOString(),
          imageDataUrl: 'data:image/jpeg;base64,/9j/2Q==',
        },
      });
      const apply = vi.fn<NonNullable<CameraSourceClient['apply']>>().mockResolvedValue({
        state: 'RUNNING',
        commandId: 'apply-cmd-1',
        sourceKind: 'LIVE',
        sourceRevision: 1,
        currentGenerationId: 'gen-live-1',
      });
      const resume = vi.fn<NonNullable<CameraSourceClient['resume']>>();
      const soleHost: SourceHost = {
        ...host,
        id: 'sole-edge',
        label: 'Site A Processing PC',
        capabilities: {
          ...host.capabilities,
          applySupported: true,
          configurationResumeSupported: true,
          sourceRevision: 0,
        },
      };

      setup({ hosts: async () => [soleHost], probe, apply, resume });

      // Primary form immediately exposes real device choice without any primary host selector
      const deviceSelect = await screen.findByLabelText(/Device|Thiết bị/);
      expect(deviceSelect).toBeTruthy();
      expect(
        screen.queryByRole('combobox', {
          name: /AI host|Máy AI|processing computer|Máy xử lý camera/i,
        }),
      ).toBeNull();
      expect(probe).not.toHaveBeenCalled();
      expect(apply).not.toHaveBeenCalled();
      expect(resume).not.toHaveBeenCalled();

      // Connection details live in a collapsed <details> with bound host label and concise explanation
      const details = screen.getByTestId('camera-source-connection-details') as HTMLDetailsElement;
      expect(details.tagName).toBe('DETAILS');
      expect(details.open).toBe(false);
      expect(within(details).getByTestId('camera-source-bound-host').textContent).toContain(
        'Site A Processing PC',
      );
      expect(details.textContent).toMatch(/camera processing computer/i);
      expect(details.textContent).toMatch(/stay online/i);

      // Status is neutral Source not checked before running a test in this page session (never false-negative Not connected)
      const statusPill = screen.getByTestId('camera-source-connection-status');
      expect(statusPill.textContent).toBe('Source not checked');
      expect(statusPill.getAttribute('data-connection-status')).toBe('not-checked');
      expect(statusPill.textContent).not.toMatch(
        /Not connected|Chưa kết nối|Connected|Đã kết nối/i,
      );

      await user.selectOptions(deviceSelect, 'usb0');
      expect(probe).not.toHaveBeenCalled();
      await user.click(screen.getByRole('button', { name: 'Test connection' }));
      await screen.findByRole('img');
      expect(probe).toHaveBeenCalledTimes(1);
      expect(probe.mock.calls[0]?.[4]).toBe('sole-edge');
      expect(apply).not.toHaveBeenCalled();
      expect(screen.getByTestId('camera-source-connection-status').textContent).toBe(
        'Test preview ready',
      );
      expect(
        screen
          .getByTestId('camera-source-connection-status')
          .getAttribute('data-connection-status'),
      ).toBe('tested');

      // Only after explicit confirmation and activation acknowledgement does status update (still not persistent LIVE proof)
      expect(screen.getByTestId('camera-source-shared-notice').textContent).toMatch(
        /same saved physical source/i,
      );
      await user.click(screen.getByRole('button', { name: 'Save and activate source' }));
      expect(apply).not.toHaveBeenCalled();
      const confirmBox = screen.getByTestId('camera-source-apply-confirm');
      expect(confirmBox.textContent).toMatch(/fresh reference image/i);
      await user.click(within(confirmBox).getByRole('button', { name: 'Cancel' }));
      expect(apply).not.toHaveBeenCalled();
      expect(screen.getByTestId('camera-source-connection-status').textContent).toBe(
        'Test preview ready',
      );

      await user.click(screen.getByRole('button', { name: 'Save and activate source' }));
      await user.click(screen.getByRole('button', { name: 'Confirm source replacement' }));
      await waitFor(() =>
        expect(screen.getByTestId('camera-source-connection-status').textContent).toBe(
          'Activation acknowledged',
        ),
      );
      expect(
        screen
          .getByTestId('camera-source-connection-status')
          .getAttribute('data-connection-status'),
      ).toBe('activation-acknowledged');
      expect(screen.getByText(/does not prove ongoing live monitoring/i)).toBeTruthy();

      // Vietnamese copy parity: heading Kết nối camera, honest page-local activation acknowledgement (not persistent LIVE proof), no máy AI jargon
      await i18n.changeLanguage('vi');
      await waitFor(() => {
        expect(screen.getByRole('heading', { name: 'Kết nối camera' })).toBeTruthy();
        expect(screen.getByTestId('camera-source-connection-status').textContent).toBe(
          'Đã ghi nhận kích hoạt',
        );
        expect(screen.getByRole('button', { name: 'Đổi nguồn hình' })).toBeTruthy();
      });
      await user.click(screen.getByRole('button', { name: 'Đổi nguồn hình' }));
      expect(screen.getByRole('button', { name: 'Kiểm tra kết nối' })).toBeTruthy();
      const panelText = screen.getByTestId('camera-source-setup-panel').textContent ?? '';
      expect(panelText).not.toMatch(/máy AI/i);
      const viDetails = screen.getByTestId('camera-source-connection-details');
      expect(viDetails.textContent).toMatch(/Máy xử lý camera/i);
      expect(viDetails.textContent).toMatch(/duy trì trực tuyến/i);
    });

    it('puts multi-host selection inside collapsed connection details with an accessible actionable choice prompt, binds chosen host, cancels in-flight probe on host switch, and surfaces 409 busy honestly (EN/VI)', async () => {
      const user = userEvent.setup();
      let resolveProbeA!: (value: unknown) => void;
      let probeASignal: AbortSignal | undefined;
      const probe = vi
        .fn<CameraSourceClient['probe']>()
        .mockImplementationOnce((_api, _tok, _site, _cam, _hostId, _draft, signal) => {
          probeASignal = signal;
          return new Promise<never>((resolve) => {
            resolveProbeA = resolve as (value: unknown) => void;
          });
        })
        .mockRejectedValueOnce(new SourceSetupError(409));

      const hostA: SourceHost = {
        ...host,
        id: 'edge-a',
        label: 'North Processing PC',
        capabilities: {
          ...host.capabilities,
          webcams: [{ id: 'usb-a', label: 'North USB Cam' }],
        },
      };
      const hostB: SourceHost = {
        ...host,
        id: 'edge-b',
        label: 'South Processing PC',
        capabilities: {
          ...host.capabilities,
          webcams: [{ id: 'usb-b', label: 'South USB Cam' }],
        },
      };

      setup({ hosts: async () => [hostA, hostB], probe });

      const devices = await screen.findByLabelText('Device');
      expect(screen.queryByTestId('camera-source-host-choice-required')).toBeNull();
      expect(probe).not.toHaveBeenCalled();
      await user.selectOptions(
        devices,
        within(devices).getByRole('option', { name: 'North USB Cam' }),
      );
      await user.click(screen.getByRole('button', { name: 'Test connection' }));
      expect(probeASignal?.aborted).toBe(false);
      expect(probe.mock.calls[0]?.[4]).toBe('edge-a');

      await user.selectOptions(
        devices,
        within(devices).getByRole('option', { name: 'South USB Cam' }),
      );
      expect(probeASignal?.aborted).toBe(true);
      resolveProbeA({
        state: 'TESTED',
        receiptId: 'stale-host-a',
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        sourceKind: 'LIVE',
        frame: {
          width: 640,
          height: 360,
          capturedAt: new Date().toISOString(),
          imageDataUrl: 'data:image/jpeg;base64,/9j/2Q==',
        },
      });
      await waitFor(() => expect(screen.queryByRole('img')).toBeNull());

      // Testing host B with 409 busy surfaces explicit busy alert without taking over another camera's source
      await user.click(screen.getByRole('button', { name: 'Test connection' }));
      const busyAlert = await screen.findByRole('alert');
      expect(busyAlert.textContent).toMatch(/already testing|busy/i);
      expect(probe.mock.calls[1]?.[4]).toBe('edge-b');
    });

    it('distinguishes empty inventory, CAMERA_UNBOUND, AGENT_UNAVAILABLE, mixed, and legacy unavailable states cleanly in EN/VI with technical host details collapsed (no host name in main paragraph) and read-only retry', async () => {
      const user = userEvent.setup();
      const unboundHost: SourceHost = {
        id: 'edge-cam1-only',
        label: 'Site Main PC',
        available: false,
        reason: 'CAMERA_UNBOUND',
      };
      const unreachableHost: SourceHost = {
        id: 'edge-unreachable-2',
        label: 'Backup Processing PC',
        available: false,
        reason: 'AGENT_UNAVAILABLE',
      };
      const legacyHost: SourceHost = {
        id: 'edge-legacy-3',
        label: 'Legacy Site Box',
        available: false,
      };
      const hostsFn = vi
        .fn<CameraSourceClient['hosts']>()
        .mockResolvedValueOnce([unboundHost])
        .mockResolvedValueOnce([unreachableHost])
        .mockResolvedValueOnce([unboundHost, unreachableHost])
        .mockResolvedValueOnce([legacyHost])
        .mockResolvedValueOnce([]);
      const probe = vi.fn<CameraSourceClient['probe']>();
      const apply = vi.fn<NonNullable<CameraSourceClient['apply']>>();
      const resume = vi.fn<NonNullable<CameraSourceClient['resume']>>();

      setup({ hosts: hostsFn, probe, apply, resume });

      // 1) All CAMERA_UNBOUND (EN + VI)
      const unboundGate = await screen.findByTestId('camera-source-host-prerequisite');
      expect(unboundGate.getAttribute('role')).toBe('status');
      expect(unboundGate.getAttribute('data-host-state')).toBe('unbound');
      expect(
        within(unboundGate).getByRole('heading', {
          name: 'Camera is not connected to a video source yet',
        }),
      ).toBeTruthy();
      const unboundMsg = within(unboundGate).getByTestId('camera-source-prerequisite-message');
      expect(unboundMsg.textContent).not.toContain('Site Main PC');
      expect(unboundMsg.textContent).not.toContain('edge-cam1-only');
      expect(unboundMsg.textContent).not.toMatch(/\boffline\b|powered off|operational/i);
      const unboundDetails = within(unboundGate).getByTestId(
        'camera-source-unavailable-details',
      ) as HTMLDetailsElement;
      expect(unboundDetails.tagName).toBe('DETAILS');
      expect(unboundDetails.open).toBe(false);
      expect(unboundDetails.textContent).toContain('Site Main PC');
      expect(unboundDetails.textContent).toContain('edge-cam1-only');
      expect(unboundDetails.textContent).toContain('CAMERA_UNBOUND');
      // Only one read-only refresh action (no fake connect/provision button)
      expect(within(unboundGate).getAllByRole('button')).toHaveLength(1);
      expect(probe).not.toHaveBeenCalled();
      expect(apply).not.toHaveBeenCalled();
      expect(resume).not.toHaveBeenCalled();

      await i18n.changeLanguage('vi');
      await waitFor(() => {
        expect(
          within(unboundGate).getByRole('heading', {
            name: 'Camera chưa được kết nối với nguồn hình',
          }),
        ).toBeTruthy();
      });
      expect(
        within(unboundGate).getByTestId('camera-source-prerequisite-message').textContent,
      ).not.toContain('Site Main PC');
      expect(
        within(unboundGate).getByTestId('camera-source-prerequisite-message').textContent,
      ).not.toMatch(/ngoại tuyến|tắt nguồn|máy AI/i);

      // 2) Refresh -> All AGENT_UNAVAILABLE (VI + EN)
      await user.click(within(unboundGate).getByRole('button', { name: /Kiểm tra lại kết nối/i }));
      await waitFor(() => {
        expect(
          screen.getByTestId('camera-source-host-prerequisite').getAttribute('data-host-state'),
        ).toBe('agent-unavailable');
      });
      const agentGate = screen.getByTestId('camera-source-host-prerequisite');
      expect(
        within(agentGate).getByRole('heading', {
          name: 'Hiện chưa truy cập được dịch vụ xử lý camera',
        }),
      ).toBeTruthy();
      const agentMsgVi = within(agentGate).getByTestId('camera-source-prerequisite-message');
      expect(agentMsgVi.textContent).not.toContain('Backup Processing PC');
      expect(agentMsgVi.textContent).not.toMatch(/ngoại tuyến|tắt nguồn|máy AI/i);
      const agentDetails = within(agentGate).getByTestId(
        'camera-source-unavailable-details',
      ) as HTMLDetailsElement;
      expect(agentDetails.open).toBe(false);
      expect(agentDetails.textContent).toContain('Backup Processing PC');
      expect(agentDetails.textContent).toContain('edge-unreachable-2');
      expect(agentDetails.textContent).toContain('AGENT_UNAVAILABLE');

      await i18n.changeLanguage('en');
      await waitFor(() => {
        expect(
          within(agentGate).getByRole('heading', {
            name: 'Camera processing service is currently unreachable',
          }),
        ).toBeTruthy();
      });
      expect(
        within(agentGate).getByTestId('camera-source-prerequisite-message').textContent,
      ).not.toContain('Backup Processing PC');
      expect(
        within(agentGate).getByTestId('camera-source-prerequisite-message').textContent,
      ).not.toMatch(/\boffline\b|powered off/i);

      // 3) Refresh -> Mixed CAMERA_UNBOUND + AGENT_UNAVAILABLE retains safe generic state with per-host details collapsed
      await user.click(within(agentGate).getByRole('button', { name: /Check connection again/i }));
      await waitFor(() => {
        expect(
          screen.getByTestId('camera-source-host-prerequisite').getAttribute('data-host-state'),
        ).toBe('unavailable');
      });
      const mixedGate = screen.getByTestId('camera-source-host-prerequisite');
      expect(
        within(mixedGate).getByRole('heading', { name: 'Cannot connect this camera yet' }),
      ).toBeTruthy();
      const mixedMsg = within(mixedGate).getByTestId('camera-source-prerequisite-message');
      expect(mixedMsg.textContent).not.toContain('Site Main PC');
      expect(mixedMsg.textContent).not.toContain('Backup Processing PC');
      expect(mixedMsg.textContent).not.toMatch(/\boffline\b/i);
      const mixedDetails = within(mixedGate).getByTestId(
        'camera-source-unavailable-details',
      ) as HTMLDetailsElement;
      expect(mixedDetails.open).toBe(false);
      expect(mixedDetails.textContent).toContain('Site Main PC');
      expect(mixedDetails.textContent).toContain('CAMERA_UNBOUND');
      expect(mixedDetails.textContent).toContain('Backup Processing PC');
      expect(mixedDetails.textContent).toContain('AGENT_UNAVAILABLE');

      // 4) Refresh -> Legacy unavailable (no reason field) stays distinct generic unavailable without claiming offline
      await user.click(within(mixedGate).getByRole('button', { name: /Check connection again/i }));
      await waitFor(() => {
        expect(
          within(screen.getByTestId('camera-source-host-prerequisite')).getByTestId(
            'camera-source-unavailable-details',
          ).textContent,
        ).toContain('Legacy Site Box');
      });
      const legacyGate = screen.getByTestId('camera-source-host-prerequisite');
      expect(legacyGate.getAttribute('data-host-state')).toBe('unavailable');
      expect(
        within(legacyGate).getByTestId('camera-source-prerequisite-message').textContent,
      ).not.toContain('Legacy Site Box');

      // 5) Refresh -> Empty site host inventory shows distinct empty gate (no technical host list)
      await user.click(within(legacyGate).getByRole('button', { name: /Check connection again/i }));
      await waitFor(() => {
        expect(
          screen.getByTestId('camera-source-host-prerequisite').getAttribute('data-host-state'),
        ).toBe('empty');
      });
      const emptyGate = screen.getByTestId('camera-source-host-prerequisite');
      expect(within(emptyGate).queryByTestId('camera-source-unavailable-details')).toBeNull();
      expect(probe).not.toHaveBeenCalled();
      expect(apply).not.toHaveBeenCalled();
      expect(resume).not.toHaveBeenCalled();

      await i18n.changeLanguage('vi');
      await waitFor(() => {
        expect(emptyGate.textContent).toMatch(/chưa có kết nối xử lý camera/i);
      });
      expect(emptyGate.textContent).not.toMatch(/máy AI|ngoại tuyến/i);
    });

    it('preserves available-host auto-binding alongside a CAMERA_UNBOUND sibling and revokes cleanly on 403 denied without leaking host details', async () => {
      const user = userEvent.setup();
      const onUnauthorized = vi.fn();
      const unboundSibling: SourceHost = {
        id: 'edge-unbound-sib',
        label: 'Unbound Sibling PC',
        available: false,
        reason: 'CAMERA_UNBOUND',
      };
      const hostsFn = vi
        .fn<CameraSourceClient['hosts']>()
        .mockResolvedValueOnce([host, unboundSibling])
        .mockRejectedValueOnce(new SourceSetupError(403));

      const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      render(
        <QueryClientProvider client={cache}>
          <CameraSourceSetupPanel
            apiUrl="http://localhost"
            token="tok"
            siteId="site-a"
            camera={{ id: 'cam-a', name: 'Gate camera', configurationVersion: 2 }}
            setupKey={['avail-then-denied']}
            canWrite
            onUnauthorized={onUnauthorized}
            client={{ hosts: hostsFn, probe: vi.fn() }}
          />
        </QueryClientProvider>,
      );

      // Available host auto-binds cleanly without primary host selector even when an unbound sibling exists
      expect(await screen.findByLabelText('Device')).toBeTruthy();
      expect(screen.queryByTestId('camera-source-host-prerequisite')).toBeNull();

      // Inspecting unbound sibling in collapsed Connection details shows CAMERA_UNBOUND reason concisely
      const details = screen.getByTestId('camera-source-connection-details') as HTMLDetailsElement;
      expect(details.open).toBe(false);
      details.open = true;
      const select = within(details).getByRole('combobox', {
        name: 'Camera processing computer',
      });
      await user.selectOptions(select, 'edge-unbound-sib');
      expect(screen.getByRole('status').textContent).toMatch(
        /not connected to a video source yet/i,
      );
      expect(screen.getByRole('status').textContent).not.toMatch(/\boffline\b/i);

      // Refresh hitting 403 denied revokes cleanly, calls onUnauthorized once, and hides all host/source details
      await user.click(within(details).getByRole('button', { name: /Check connection again/i }));
      const alert = await screen.findByRole('alert');
      expect(alert.textContent).toMatch(/session no longer permits camera setup/i);
      expect(onUnauthorized).toHaveBeenCalledTimes(1);
      expect(screen.queryByTestId('camera-source-connection-details')).toBeNull();
      expect(screen.queryByText(/Unbound Sibling PC/i)).toBeNull();
      expect(screen.queryByRole('combobox')).toBeNull();
    });

    it('clears multi-host selection and pending resume command on camera scope replacement and on 401 auth revocation', async () => {
      const user = userEvent.setup();
      const onUnauthorized = vi.fn();
      const resume = vi
        .fn<NonNullable<CameraSourceClient['resume']>>()
        .mockRejectedValueOnce(new SourceSetupError(503))
        .mockRejectedValueOnce(new SourceSetupError(401));
      const twoHosts: SourceHost[] = [
        {
          ...host,
          id: 'edge-1',
          label: 'Host One',
          capabilities: {
            ...host.capabilities,
            configurationResumeSupported: true,
            sourceRevision: 1,
          },
        },
        {
          ...host,
          id: 'edge-2',
          label: 'Host Two',
          capabilities: {
            ...host.capabilities,
            configurationResumeSupported: true,
            sourceRevision: 2,
          },
        },
      ];
      const hostsFn = vi.fn<CameraSourceClient['hosts']>().mockResolvedValue(twoHosts);
      const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const renderForCam = (camId: string) => (
        <QueryClientProvider client={cache}>
          <CameraSourceSetupPanel
            apiUrl="http://localhost"
            token="tok"
            siteId="site-a"
            camera={{ id: camId, name: `Camera ${camId}`, configurationVersion: 4 }}
            setupKey={['multi-scope-clear']}
            canWrite
            onUnauthorized={onUnauthorized}
            client={{ hosts: hostsFn, probe: vi.fn(), resume }}
          />
        </QueryClientProvider>
      );

      const view = render(renderForCam('cam-1'));
      const details1 = await screen.findByTestId('camera-source-connection-details');
      await user.click(details1.querySelector('summary')!);
      await user.selectOptions(
        screen.getByRole('combobox', { name: 'Camera processing computer' }),
        'edge-2',
      );
      await user.click(await screen.findByRole('button', { name: 'Apply saved configuration' }));
      await screen.findByRole('button', { name: 'Retry the same request' });
      expect(resume).toHaveBeenCalledTimes(1);

      // Scope replacement to cam-2 must clear host-2 selection and pending retryable command
      view.rerender(renderForCam('cam-2'));
      const details2 = await screen.findByTestId('camera-source-connection-details');
      expect((details2 as HTMLDetailsElement).open).toBe(false);
      expect(screen.queryByRole('button', { name: 'Retry the same request' })).toBeNull();

      // Selecting edge-1 on cam-2 and hitting 401 revokes & clears pending command without reusing cam-1 commandId
      await user.click(details2.querySelector('summary')!);
      await user.selectOptions(
        screen.getByRole('combobox', { name: 'Camera processing computer' }),
        'edge-1',
      );
      await user.click(await screen.findByRole('button', { name: 'Apply saved configuration' }));
      await waitFor(() => expect(onUnauthorized).toHaveBeenCalledTimes(1));
      expect(resume.mock.calls[1]?.[5].commandId).not.toBe(resume.mock.calls[0]?.[5].commandId);
      expect(screen.queryByRole('button', { name: 'Apply saved configuration' })).toBeNull();
    });

    it('renders neutral Source not checked / Chưa kiểm tra nguồn when opening or remounting an existing camera without applying, never false-negative Not connected / Chưa kết nối', async () => {
      const existingLiveHost: SourceHost = {
        ...host,
        id: 'site-cam1-host',
        label: 'Site CAM1 PC',
        capabilities: {
          ...host.capabilities,
          applySupported: true,
          configurationResumeSupported: true,
          sourceRevision: 3,
        },
      };
      const hostsFn = vi.fn<CameraSourceClient['hosts']>().mockResolvedValue([existingLiveHost]);
      const probe = vi.fn<CameraSourceClient['probe']>();
      const apply = vi.fn<NonNullable<CameraSourceClient['apply']>>();

      const renderExistingCam = (cache: QueryClient) => (
        <QueryClientProvider client={cache}>
          <CameraSourceSetupPanel
            apiUrl="http://localhost"
            token="tok"
            siteId="site-a"
            camera={{
              id: 'cam-1-existing',
              name: 'CAM1',
              configurationVersion: 5,
              status: 'ACTIVE',
            }}
            setupKey={['existing-cam-remount']}
            canWrite
            onUnauthorized={vi.fn()}
            client={{ hosts: hostsFn, probe, apply }}
          />
        </QueryClientProvider>
      );

      // 1) Initial mount of existing CAM1 without running test or apply
      const firstMount = render(
        renderExistingCam(new QueryClient({ defaultOptions: { queries: { retry: false } } })),
      );
      await screen.findByLabelText('Device');
      const pillEn = screen.getByTestId('camera-source-connection-status');
      expect(pillEn.getAttribute('data-connection-status')).toBe('not-checked');
      expect(pillEn.textContent).toBe('Source not checked');
      expect(pillEn.textContent).not.toMatch(/Not connected|Offline|Connected/i);
      expect(probe).not.toHaveBeenCalled();
      expect(apply).not.toHaveBeenCalled();

      // Vietnamese parity on existing camera open
      await i18n.changeLanguage('vi');
      await waitFor(() => {
        expect(screen.getByTestId('camera-source-connection-status').textContent).toBe(
          'Chưa kiểm tra nguồn',
        );
      });
      expect(screen.getByTestId('camera-source-connection-status').textContent).not.toMatch(
        /Chưa kết nối|Ngoại tuyến|Đã kết nối/i,
      );

      // 2) Unmount & remount the same existing camera (simulates navigating back to CAM1)
      firstMount.unmount();
      render(renderExistingCam(new QueryClient({ defaultOptions: { queries: { retry: false } } })));
      await screen.findByLabelText('Thiết bị');
      const remountPillVi = screen.getByTestId('camera-source-connection-status');
      expect(remountPillVi.getAttribute('data-connection-status')).toBe('not-checked');
      expect(remountPillVi.textContent).toBe('Chưa kiểm tra nguồn');
      expect(remountPillVi.textContent).not.toMatch(/Chưa kết nối|Ngoại tuyến|Đã kết nối/i);
      expect(apply).not.toHaveBeenCalled();
    });

    it('groups live vs secondary sources, shows conditional fields per source, enforces redacted RTSP boundary validation with private-LAN reachability note, never calls getUserMedia for browser camera, and hides internal host labels from primary text (EN/VI)', async () => {
      const user = userEvent.setup();
      const getUserMedia = vi.fn();
      const origMediaDevices = navigator.mediaDevices;
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: { getUserMedia },
      });

      try {
        const probe = vi.fn<CameraSourceClient['probe']>();
        const testOnlyEmptyHost: SourceHost = {
          id: 'edge-internal-99',
          label: 'Edge-Internal-Box-99',
          available: true,
          capabilities: {
            sourceKinds: ['WEBCAM', 'RTSP', 'VIDEO'],
            webcams: [],
            videos: [],
            browserCameraSupported: false,
            applySupported: false,
            sourceRevision: 7,
          },
        };

        setup({ hosts: async () => [testOnlyEmptyHost], probe });

        // Primary WEBCAM scope note explains site processing PC vs browser webcam; internal host name does NOT leak into primary notes
        const webcamScope = await screen.findByTestId('camera-source-webcam-scope');
        expect(webcamScope.textContent).toMatch(/registered USB camera at this site/i);
        expect(webcamScope.textContent).toMatch(/not this browser/i);
        expect(screen.getByTestId('camera-source-test-only-note').textContent).not.toContain(
          'Edge-Internal-Box-99',
        );
        expect(screen.getByTestId('camera-source-empty-devices').textContent).not.toContain(
          'Edge-Internal-Box-99',
        );

        // Internal host label, host ID, and source revision stay inside collapsed Connection details
        const details = screen.getByTestId(
          'camera-source-connection-details',
        ) as HTMLDetailsElement;
        expect(details.open).toBe(false);
        expect(details.textContent).toContain('Edge-Internal-Box-99');
        expect(details.textContent).toContain('edge-internal-99');
        expect(details.textContent).toContain('7');

        // Live vs secondary grouping badges are explicit
        expect(screen.getByTestId('camera-source-group-live')).toBeTruthy();
        expect(screen.getByTestId('camera-source-group-secondary')).toBeTruthy();

        // Switch to RTSP -> ONLY RTSP fields render (no Device/Video select), concise private-LAN reachability note shown
        await user.click(screen.getByRole('radio', { name: /IP camera \/ RTSP/i }));
        expect(screen.queryByLabelText(/^Device$/i)).toBeNull();
        expect(screen.queryByLabelText(/^Video$/i)).toBeNull();
        const reachability = screen.getByTestId('camera-source-rtsp-reachability');
        expect(reachability.textContent).toMatch(/private LAN/i);
        expect(reachability.textContent).toMatch(/cloud/i);

        // Embedded credentials in RTSP URL are rejected at boundary without calling probe or leaking secret in DOM
        const endpointInput = screen.getByLabelText('RTSP URL') as HTMLInputElement;
        const pwInput = screen.getByLabelText('Camera password') as HTMLInputElement;
        expect(pwInput.type).toBe('password');
        await user.type(endpointInput, 'rtsp://admin:UltraSecretPass99@192.168.1.50:554/stream1');
        const rtspError = await screen.findByTestId('camera-source-rtsp-error');
        expect(endpointInput.getAttribute('aria-invalid')).toBe('true');
        expect(rtspError.textContent).not.toContain('UltraSecretPass99');
        expect(rtspError.textContent).not.toContain('admin:UltraSecretPass99');
        const testBtn = screen.getByRole('button', {
          name: 'Test connection',
        }) as HTMLButtonElement;
        expect(testBtn.disabled).toBe(true);
        expect(probe).not.toHaveBeenCalled();

        // Non-RTSP scheme also rejected cleanly
        await user.clear(endpointInput);
        await user.type(endpointInput, 'http://192.168.1.50/live');
        expect(screen.getByTestId('camera-source-rtsp-error')).toBeTruthy();
        expect(testBtn.disabled).toBe(true);

        // Valid RTSP URL clears boundary error and enables Test connection
        await user.clear(endpointInput);
        await user.type(endpointInput, 'rtsp://192.168.1.50:554/stream1');
        await user.type(pwInput, 'HiddenPw123');
        expect(screen.queryByTestId('camera-source-rtsp-error')).toBeNull();
        expect(testBtn.disabled).toBe(false);

        // Switch to Recorded video -> secondary testing scope shown, no file upload input, no internal host name leak, RTSP password cleared
        await user.click(screen.getByRole('radio', { name: /Recorded video/i }));
        expect(screen.queryByLabelText('RTSP URL')).toBeNull();
        expect(document.querySelector('input[type="file"]')).toBeNull();
        expect(screen.getByTestId('camera-source-video-scope').textContent).toMatch(
          /Secondary testing option|recorded playback/i,
        );
        expect(screen.getByTestId('camera-source-empty-videos').textContent).not.toContain(
          'Edge-Internal-Box-99',
        );

        // Switch back to RTSP -> password was cleared on source switch
        await user.click(screen.getByRole('radio', { name: /IP camera \/ RTSP/i }));
        expect((screen.getByLabelText('Camera password') as HTMLInputElement).value).toBe('');

        // Switch to Browser camera -> explicit server-disabled notice, ZERO getUserMedia call, ZERO Test/Apply buttons
        await user.click(screen.getByRole('radio', { name: /This browser camera/i }));
        expect(getUserMedia).not.toHaveBeenCalled();
        const browserBox = screen.getByTestId('camera-source-browser-unavailable');
        expect(browserBox.getAttribute('data-browser-unavailable-reason')).toBe('FEATURE_DISABLED');
        expect(browserBox.textContent).toMatch(/disabled on this server/i);
        expect(browserBox.textContent).not.toMatch(/not supported yet/i);
        expect(browserBox.textContent).toMatch(/camera permission/i);
        expect(
          screen.queryByRole('button', { name: /Test connection|Save and activate/i }),
        ).toBeNull();

        // Vietnamese parity across RTSP reachability, browser notice, and recorded demo framing
        await i18n.changeLanguage('vi');
        await waitFor(() => {
          expect(screen.getByTestId('camera-source-browser-unavailable').textContent).toMatch(
            /không xin quyền camera/i,
          );
        });
        await user.click(screen.getByRole('radio', { name: /Camera IP \/ RTSP/i }));
        expect(screen.getByTestId('camera-source-rtsp-reachability').textContent).toMatch(
          /LAN nội bộ/i,
        );
        await user.click(screen.getByRole('radio', { name: /Video đã ghi/i }));
        expect(screen.getByTestId('camera-source-video-scope').textContent).toMatch(
          /Tùy chọn kiểm tra phụ/i,
        );
      } finally {
        Object.defineProperty(navigator, 'mediaDevices', {
          configurable: true,
          value: origMediaDevices,
        });
      }
    });

    it('keeps one primary action per state during live test -> confirm -> connect and surfaces Configure monitoring areas next action when provided', async () => {
      const user = userEvent.setup();
      const onOpenRegions = vi.fn();
      const applyHost: SourceHost = {
        ...host,
        capabilities: { ...host.capabilities, applySupported: true, sourceRevision: 1 },
      };
      const probe = vi.fn<CameraSourceClient['probe']>().mockResolvedValue({
        state: 'TESTED',
        receiptId: 'live-rec-next',
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        sourceKind: 'LIVE',
        frame: {
          width: 640,
          height: 360,
          capturedAt: new Date().toISOString(),
          imageDataUrl: 'data:image/jpeg;base64,/9j/2Q==',
        },
      });
      const apply = vi.fn<NonNullable<CameraSourceClient['apply']>>().mockResolvedValue({
        state: 'RUNNING',
        commandId: 'cmd-next',
        sourceKind: 'LIVE',
        sourceRevision: 2,
        currentGenerationId: 'gen-next',
      });

      const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      render(
        <QueryClientProvider client={cache}>
          <CameraSourceSetupPanel
            embedded
            apiUrl="http://localhost"
            token="tok"
            siteId="site-a"
            camera={{ id: 'cam-a', name: 'Gate camera', configurationVersion: 2, status: 'ACTIVE' }}
            setupKey={['one-primary-cta']}
            canWrite
            onUnauthorized={vi.fn()}
            onOpenRegions={onOpenRegions}
            client={{ hosts: async () => [applyHost], probe, apply }}
          />
        </QueryClientProvider>,
      );

      await user.selectOptions(await screen.findByLabelText('Device'), 'usb0');
      const testBtnBefore = screen.getByRole('button', { name: 'Test connection' });
      expect(testBtnBefore.className).toContain('bg-[#0F172A]');

      await user.click(testBtnBefore);
      const activateBtn = await screen.findByRole('button', { name: 'Save and activate source' });
      // After LIVE test succeeds, Save and activate source is primary while Test connection demotes to secondary
      expect(activateBtn.className).toContain('bg-[#0F172A]');
      expect(screen.getByRole('button', { name: 'Test connection' }).className).not.toContain(
        'bg-[#0F172A]',
      );

      await user.click(activateBtn);
      await user.click(screen.getByRole('button', { name: 'Confirm source replacement' }));
      const nextRegionsBtn = await screen.findByTestId('camera-source-next-regions');
      expect(nextRegionsBtn.textContent).toMatch(/Configure monitoring areas/i);
      await user.click(nextRegionsBtn);
      expect(onOpenRegions).toHaveBeenCalledTimes(1);
    });

    it('keeps RTSP URL, username, password, and disabled Test connection visible on a USB-only host without RTSP capability, blocks probes, and preserves draft until an RTSP-capable host arrives', async () => {
      const user = userEvent.setup();
      const usbOnlyHost: SourceHost = {
        id: 'demo-edge',
        label: 'USB Processing PC',
        available: true,
        capabilities: {
          sourceKinds: ['WEBCAM'],
          webcams: [{ id: 'usb0', label: 'USB Camera' }],
          videos: [],
          browserCameraSupported: false,
          applySupported: true,
          sourceRevision: 1,
        },
      };
      const rtspHost: SourceHost = {
        id: 'demo-rtsp-edge',
        label: 'RTSP Processing PC',
        available: true,
        capabilities: {
          sourceKinds: ['RTSP'],
          webcams: [],
          videos: [],
          browserCameraSupported: false,
          applySupported: true,
          sourceRevision: 0,
        },
      };
      const hostsFn = vi
        .fn<CameraSourceClient['hosts']>()
        .mockResolvedValueOnce([usbOnlyHost])
        .mockResolvedValueOnce([usbOnlyHost, rtspHost]);
      const probe = vi.fn<CameraSourceClient['probe']>().mockResolvedValue({
        state: 'TESTED',
        receiptId: 'rtsp-after-refresh',
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        sourceKind: 'LIVE',
        frame: {
          width: 640,
          height: 360,
          capturedAt: new Date().toISOString(),
          imageDataUrl: 'data:image/jpeg;base64,/9j/2Q==',
        },
      });
      const probeAutomaticRtsp = vi.fn();

      setup({ hosts: hostsFn, probe, probeAutomaticRtsp });
      await screen.findByLabelText(/Device|Thiết bị/);

      await user.click(screen.getByRole('radio', { name: /IP camera \/ RTSP/i }));
      expect(
        screen.getByText(/This source type is not enabled on the selected connection/i),
      ).toBeTruthy();

      const endpointInput = screen.getByLabelText('RTSP URL') as HTMLInputElement;
      const usernameInput = screen.getByLabelText('Camera username') as HTMLInputElement;
      const passwordInput = screen.getByLabelText('Camera password') as HTMLInputElement;
      const testBtn = screen.getByRole('button', { name: 'Test connection' }) as HTMLButtonElement;

      await user.type(endpointInput, 'rtsp://192.168.1.50:554/stream1');
      await user.type(usernameInput, 'tapo_user');
      await user.type(passwordInput, 'TapoSecret123');

      expect(testBtn.disabled).toBe(true);
      await user.click(testBtn);
      expect(probe).not.toHaveBeenCalled();
      expect(probeAutomaticRtsp).not.toHaveBeenCalled();

      // Refresh hosts -> an RTSP-capable host arrives, draft stays intact, Test connection enables without mandatory host choice
      const details = screen.getByTestId('camera-source-connection-details') as HTMLDetailsElement;
      details.open = true;
      await user.click(within(details).getByRole('button', { name: /Check connection again/i }));

      await waitFor(() => expect(testBtn.disabled).toBe(false));
      expect(screen.queryByTestId('camera-source-host-choice-required')).toBeNull();
      expect((screen.getByLabelText('RTSP URL') as HTMLInputElement).value).toBe(
        'rtsp://192.168.1.50:554/stream1',
      );
      expect((screen.getByLabelText('Camera username') as HTMLInputElement).value).toBe(
        'tapo_user',
      );
      expect((screen.getByLabelText('Camera password') as HTMLInputElement).value).toBe(
        'TapoSecret123',
      );

      await user.click(testBtn);
      await waitFor(() => expect(probe).toHaveBeenCalledTimes(1));
      expect(probe.mock.calls[0]?.slice(4, 6)).toEqual([
        'demo-rtsp-edge',
        {
          kind: 'RTSP',
          endpoint: 'rtsp://192.168.1.50:554/stream1',
          username: 'tapo_user',
          password: 'TapoSecret123',
        },
      ]);
    });

    it('keeps RTSP fields and disabled Test connection visible when no physical host is configured or online, blocks probes, preserves draft on refresh, and clears secret on camera change', async () => {
      const user = userEvent.setup();
      const offlineHost: SourceHost = {
        id: 'demo-rtsp-off',
        label: 'Offline RTSP Box',
        available: false,
        reason: 'AGENT_UNAVAILABLE',
      };
      const rtspHost: SourceHost = {
        id: 'demo-rtsp-edge',
        label: 'RTSP Processing PC',
        available: true,
        capabilities: {
          sourceKinds: ['RTSP'],
          webcams: [],
          videos: [],
          browserCameraSupported: false,
          applySupported: true,
          sourceRevision: 0,
        },
      };
      const hostsFn = vi
        .fn<CameraSourceClient['hosts']>()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([offlineHost])
        .mockResolvedValue([rtspHost]);
      const probe = vi.fn<CameraSourceClient['probe']>().mockResolvedValue({
        state: 'TESTED',
        receiptId: 'rtsp-after-online',
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        sourceKind: 'LIVE',
        frame: {
          width: 640,
          height: 360,
          capturedAt: new Date().toISOString(),
          imageDataUrl: 'data:image/jpeg;base64,/9j/2Q==',
        },
      });
      const probeAutomaticRtsp = vi.fn();
      const browserUplinkClient = {
        status: vi.fn().mockImplementation(async (_api, _tok, siteId, cameraId) => ({
          schemaVersion: '1.0.0' as const,
          siteId,
          cameraId,
          supported: true,
          activeLease: null,
          maxFrameBytes: 512_000,
          maxFramesPerSecond: 4,
          leaseTtlSeconds: 15,
        })),
        start: vi.fn(),
        uploadFrame: vi.fn(),
        stop: vi.fn(),
      };

      const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const renderCam = (cameraId: string, name: string) => (
        <QueryClientProvider client={cache}>
          <CameraSourceSetupPanel
            apiUrl="http://localhost"
            token="private-token"
            siteId="site-a"
            camera={{ id: cameraId, name, configurationVersion: 1, status: 'ACTIVE' }}
            setupKey={['rtsp-no-host-scope']}
            canWrite
            onUnauthorized={vi.fn()}
            client={{ hosts: hostsFn, probe, probeAutomaticRtsp }}
            browserUplinkClient={browserUplinkClient}
          />
        </QueryClientProvider>
      );

      const view = render(renderCam('cam-tapo-1', 'CameraTapoDemo'));
      await screen.findByTestId('browser-uplink-start-btn');
      expect(
        within(screen.getByTestId('camera-source-group-live')).getByRole('radio', {
          name: /This browser camera/i,
        }),
      ).toBeTruthy();
      expect(
        within(screen.getByTestId('camera-source-group-secondary')).queryByRole('radio', {
          name: /This browser camera/i,
        }),
      ).toBeNull();
      expect(browserUplinkClient.start).not.toHaveBeenCalled();

      // 1) No host configured (empty) -> RTSP shows prerequisite gate AND all 3 RTSP fields with disabled Test button
      await user.click(screen.getByRole('radio', { name: /IP camera \/ RTSP/i }));
      const emptyGate = await screen.findByTestId('camera-source-host-prerequisite');
      expect(emptyGate.getAttribute('data-host-state')).toBe('empty');

      const endpointInput = screen.getByLabelText('RTSP URL') as HTMLInputElement;
      const usernameInput = screen.getByLabelText('Camera username') as HTMLInputElement;
      const passwordInput = screen.getByLabelText('Camera password') as HTMLInputElement;
      const testBtn = screen.getByRole('button', { name: 'Test connection' }) as HTMLButtonElement;

      await user.type(endpointInput, 'rtsp://192.168.1.50:554/stream1');
      await user.type(usernameInput, 'cam_user');
      await user.type(passwordInput, 'CamSecret99');
      expect(testBtn.disabled).toBe(true);
      await user.click(testBtn);
      expect(probe).not.toHaveBeenCalled();
      expect(probeAutomaticRtsp).not.toHaveBeenCalled();

      // 2) Refresh -> host is offline (AGENT_UNAVAILABLE) -> draft stays intact, Test stays disabled, zero probes
      await user.click(within(emptyGate).getByRole('button', { name: /Check connection again/i }));
      await waitFor(() =>
        expect(
          screen.getByTestId('camera-source-host-prerequisite').getAttribute('data-host-state'),
        ).toBe('agent-unavailable'),
      );
      expect((screen.getByLabelText('RTSP URL') as HTMLInputElement).value).toBe(
        'rtsp://192.168.1.50:554/stream1',
      );
      expect((screen.getByLabelText('Camera username') as HTMLInputElement).value).toBe('cam_user');
      expect((screen.getByLabelText('Camera password') as HTMLInputElement).value).toBe(
        'CamSecret99',
      );
      expect(
        (screen.getByRole('button', { name: 'Test connection' }) as HTMLButtonElement).disabled,
      ).toBe(true);
      expect(probe).not.toHaveBeenCalled();

      // 3) Refresh -> RTSP host becomes available -> draft preserved and Test enables
      await user.click(
        within(screen.getByTestId('camera-source-host-prerequisite')).getByRole('button', {
          name: /Check connection again/i,
        }),
      );
      await waitFor(() =>
        expect(
          (screen.getByRole('button', { name: 'Test connection' }) as HTMLButtonElement).disabled,
        ).toBe(false),
      );
      expect((screen.getByLabelText('Camera password') as HTMLInputElement).value).toBe(
        'CamSecret99',
      );

      // 4) Switching to a different camera clears RTSP draft and secret password cleanly
      view.rerender(renderCam('cam-tapo-2', 'CameraTapoSecond'));
      await waitFor(() =>
        expect((screen.getByLabelText('RTSP URL') as HTMLInputElement).value).toBe(''),
      );
      expect((screen.getByLabelText('Camera username') as HTMLInputElement).value).toBe('');
      expect((screen.getByLabelText('Camera password') as HTMLInputElement).value).toBe('');
    });

    it('keeps RTSP selectable with all 3 fields visible and Test disabled when no hosts exist and browser uplink is unsupported', async () => {
      const user = userEvent.setup();
      const probe = vi.fn<CameraSourceClient['probe']>();
      const probeAutomaticRtsp = vi.fn();
      const unsupportedBrowserUplink = {
        status: vi.fn().mockResolvedValue({
          schemaVersion: '1.0.0' as const,
          siteId: 'site-a',
          cameraId: 'cam-a',
          supported: false,
          activeLease: null,
          maxFrameBytes: 512_000,
          maxFramesPerSecond: 4,
          leaseTtlSeconds: 15,
        }),
        start: vi.fn(),
        uploadFrame: vi.fn(),
        stop: vi.fn(),
      };
      const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      render(
        <QueryClientProvider client={cache}>
          <CameraSourceSetupPanel
            apiUrl="http://localhost"
            token="private-token"
            siteId="site-a"
            camera={{
              id: 'cam-a',
              name: 'CameraTapoDemo',
              configurationVersion: 1,
              status: 'ACTIVE',
            }}
            setupKey={['rtsp-no-host-browser-false']}
            canWrite
            onUnauthorized={vi.fn()}
            client={{ hosts: async () => [], probe, probeAutomaticRtsp }}
            browserUplinkClient={unsupportedBrowserUplink}
          />
        </QueryClientProvider>,
      );

      const emptyGate = await screen.findByTestId('camera-source-host-prerequisite');
      expect(emptyGate.getAttribute('data-host-state')).toBe('empty');

      await user.click(screen.getByRole('radio', { name: /IP camera \/ RTSP/i }));
      const endpointInput = screen.getByLabelText('RTSP URL') as HTMLInputElement;
      const usernameInput = screen.getByLabelText('Camera username') as HTMLInputElement;
      const passwordInput = screen.getByLabelText('Camera password') as HTMLInputElement;
      const testBtn = screen.getByRole('button', { name: 'Test connection' }) as HTMLButtonElement;

      await user.type(endpointInput, 'rtsp://192.168.1.50:554/stream1');
      await user.type(usernameInput, 'tapo_user');
      await user.type(passwordInput, 'TapoSecret456');

      expect(testBtn.disabled).toBe(true);
      await user.click(testBtn);
      expect(probe).not.toHaveBeenCalled();
      expect(probeAutomaticRtsp).not.toHaveBeenCalled();
    });

    it('does not overwrite an active same-camera capture with supported=false on transient 503 status query error, while still propagating 403 and authoritative PHYSICAL_SOURCE_BOUND', async () => {
      const register = vi.fn();
      const status = vi
        .fn<BrowserCameraUplinkClient['status']>()
        .mockRejectedValueOnce(new BrowserCameraUplinkError(503, 'HTTP_ERROR', 'Upstream busy'))
        .mockResolvedValueOnce({
          schemaVersion: '1.0.0',
          supported: false,
          unsupportedReason: 'PHYSICAL_SOURCE_BOUND',
          siteId: 'site-a',
          cameraId: 'cam-active',
          state: 'IDLE',
          activeLeaseId: null,
          ownedByCurrentUser: false,
          lastSequence: null,
          lastFrameCapturedAt: null,
          leaseExpiresAt: null,
          width: null,
          height: null,
        })
        .mockRejectedValueOnce(new BrowserCameraUplinkError(403, 'FORBIDDEN', 'Denied'));
      const activeController = {
        videoRef: { current: null },
        phase: 'uploading' as const,
        issue: null,
        devices: [],
        selectedDeviceId: '',
        selectDeviceId: vi.fn(),
        framesUploaded: 42,
        framesDropped: 0,
        lastAcceptedAt: '2026-12-09T09:50:00.000Z',
        intervalMs: 250,
        start: vi.fn(),
        stop: vi.fn(),
      };
      const browserUplinkClient: BrowserCameraUplinkClient = {
        status,
        start: vi.fn(),
        uploadFrame: vi.fn(),
        stop: vi.fn(),
      };
      const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      render(
        <QueryClientProvider client={cache}>
          <BrowserCaptureContext.Provider
            value={{
              target: {
                apiUrl: 'http://localhost',
                token: 'private-token',
                siteId: 'site-a',
                cameraId: 'cam-active',
                cameraName: 'Camera o ga',
                supported: true,
                canWrite: true,
                cameraInactive: false,
                onRevoked: vi.fn(),
                client: browserUplinkClient,
              },
              controller: activeController,
              register,
              busy: true,
            }}
          >
            <CameraSourceSetupPanel
              apiUrl="http://localhost"
              token="private-token"
              siteId="site-a"
              camera={{
                id: 'cam-active',
                name: 'Camera o ga',
                configurationVersion: 4,
                status: 'ACTIVE',
              }}
              setupKey={['transient-503-active-capture']}
              canWrite
              onUnauthorized={vi.fn()}
              client={{ hosts: async () => [], probe: vi.fn() }}
              browserUplinkClient={browserUplinkClient}
            />
          </BrowserCaptureContext.Provider>
        </QueryClientProvider>,
      );

      // 1) Transient 503 -> shows STATUS_QUERY_ERROR retry UI, MUST NOT call register({ supported: false })!
      await waitFor(() => expect(status).toHaveBeenCalledTimes(1));
      const user = userEvent.setup();
      await user.click(await screen.findByRole('radio', { name: /This browser camera/i }));
      const unavailable = await screen.findByTestId('camera-source-browser-unavailable');
      expect(unavailable.getAttribute('data-browser-unavailable-reason')).toBe(
        'STATUS_QUERY_ERROR',
      );
      expect(register).not.toHaveBeenCalled();

      // 2) Authoritative 200 PHYSICAL_SOURCE_BOUND -> policy IS known, MUST propagate supported=false
      await user.click(screen.getByTestId('camera-source-browser-status-retry'));
      await waitFor(() => expect(status).toHaveBeenCalledTimes(2));
      await waitFor(() =>
        expect(register).toHaveBeenCalledWith(
          expect.objectContaining({ cameraId: 'cam-active', supported: false, canWrite: true }),
        ),
      );

      // 3) Genuine 403 ACCESS_DENIED -> policy IS known, MUST propagate canWrite=false / supported=false
      register.mockClear();
      await cache.invalidateQueries({
        queryKey: [
          'transient-503-active-capture',
          'camera-browser-uplink-status',
          'site-a',
          'cam-active',
        ],
      });
      await waitFor(() => expect(status).toHaveBeenCalledTimes(3));
      await waitFor(() =>
        expect(register).toHaveBeenCalledWith(
          expect.objectContaining({ cameraId: 'cam-active', supported: false, canWrite: false }),
        ),
      );
    });

    it('shows an immediate Watch live video primary action after RTSP connects without requiring Zone or PPE and rejects mismatched or inactive scopes (EN/VI)', async () => {
      const user = userEvent.setup();
      const onOpenRegions = vi.fn();
      const rtspHost: SourceHost = {
        id: 'rtsp-edge',
        label: 'Site RTSP Box',
        available: true,
        capabilities: {
          sourceKinds: ['RTSP'],
          webcams: [],
          videos: [],
          browserCameraSupported: false,
          applySupported: true,
          sourceRevision: 1,
        },
      };
      const probe = vi.fn<CameraSourceClient['probe']>().mockResolvedValue({
        state: 'TESTED',
        receiptId: 'rtsp-watch-receipt',
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        sourceKind: 'LIVE',
        frame: {
          width: 640,
          height: 360,
          capturedAt: new Date().toISOString(),
          imageDataUrl: 'data:image/jpeg;base64,/9j/2Q==',
        },
      });
      const apply = vi.fn<NonNullable<CameraSourceClient['apply']>>().mockResolvedValue({
        state: 'RUNNING',
        commandId: 'cmd-rtsp-watch',
        sourceKind: 'LIVE',
        sourceRevision: 2,
        currentGenerationId: 'gen-rtsp-watch',
      });

      const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const view = render(
        <QueryClientProvider client={cache}>
          <CameraSourceSetupPanel
            embedded
            apiUrl="http://localhost"
            token="tok"
            siteId="site-a"
            camera={{
              id: 'cam-rtsp',
              siteId: 'site-a',
              name: 'Tapo Yard',
              configurationVersion: 1,
              status: 'ACTIVE',
            }}
            setupKey={['rtsp-watch-now']}
            canWrite
            watchLiveHref="/ppe?siteId=site-a&cameraId=cam-rtsp"
            onUnauthorized={vi.fn()}
            onOpenRegions={onOpenRegions}
            client={{ hosts: async () => [rtspHost], probe, apply }}
            browserUplinkClient={defaultUnsupportedBrowserUplinkClient}
          />
        </QueryClientProvider>,
      );

      await user.type(await screen.findByLabelText('RTSP URL'), 'rtsp://192.168.1.50:554/stream1');
      await user.click(screen.getByRole('button', { name: 'Test connection' }));
      await user.click(await screen.findByRole('button', { name: 'Save and activate source' }));
      await user.click(screen.getByRole('button', { name: 'Confirm source replacement' }));

      const watchLink = await screen.findByTestId('camera-source-watch-live');
      expect(watchLink.getAttribute('href')).toBe('/ppe?siteId=site-a&cameraId=cam-rtsp');
      expect(watchLink.textContent).toMatch(/Watch live video/i);
      expect(watchLink.className).toContain('bg-[#0F172A]');
      expect(watchLink.className).toContain('min-h-11');

      // Status copy explains immediate live watching without Zone/PPE and keeps regions secondary
      const runningBanner = watchLink.closest('[role="status"]');
      expect(runningBanner?.textContent).toMatch(/without.*Zone|PPE/i);
      expect(runningBanner?.textContent).not.toMatch(/before monitoring/i);
      const nextRegionsBtn = screen.getByTestId('camera-source-next-regions');
      expect(nextRegionsBtn.className).not.toContain('bg-[#0F172A]');
      await user.click(nextRegionsBtn);
      expect(onOpenRegions).toHaveBeenCalledTimes(1);

      // Vietnamese parity without internal jargon or forced pre-monitoring requirement
      await i18n.changeLanguage('vi');
      expect(screen.getByTestId('camera-source-watch-live').textContent).toMatch(/Xem trực tiếp/i);
      expect(runningBanner?.textContent).toMatch(/chưa cần.*vùng|PPE/i);
      expect(runningBanner?.textContent).not.toMatch(
        /trước khi giám sát|\bworker\b|\bBackend\b|\bv2\b/i,
      );
      await i18n.changeLanguage('en');

      // Fail-closed: wrong siteId, wrong cameraId, external URL, or INACTIVE camera never renders Watch live
      for (const badProps of [
        { watchLiveHref: '/ppe?siteId=site-b&cameraId=cam-rtsp', status: 'ACTIVE' as const },
        { watchLiveHref: '/ppe?siteId=site-a&cameraId=cam-other', status: 'ACTIVE' as const },
        {
          watchLiveHref: 'https://evil.example/ppe?siteId=site-a&cameraId=cam-rtsp',
          status: 'ACTIVE' as const,
        },
        { watchLiveHref: '/ppe?siteId=site-a&cameraId=cam-rtsp', status: 'INACTIVE' as const },
      ]) {
        view.rerender(
          <QueryClientProvider client={cache}>
            <CameraSourceSetupPanel
              embedded
              apiUrl="http://localhost"
              token="tok"
              siteId="site-a"
              camera={{
                id: 'cam-rtsp',
                siteId: 'site-a',
                name: 'Tapo Yard',
                configurationVersion: 1,
                status: badProps.status,
              }}
              setupKey={['rtsp-watch-now']}
              canWrite
              watchLiveHref={badProps.watchLiveHref}
              onUnauthorized={vi.fn()}
              onOpenRegions={onOpenRegions}
              client={{ hosts: async () => [rtspHost], probe, apply }}
              browserUplinkClient={defaultUnsupportedBrowserUplinkClient}
            />
          </QueryClientProvider>,
        );
        expect(screen.queryByTestId('camera-source-watch-live')).toBeNull();
      }
    });

    it('surfaces an immediate Watch live video action for an already-connected RTSP source (PHYSICAL_SOURCE_BOUND) without Zone or PPE and updates scope on camera switch (EN/VI)', async () => {
      const user = userEvent.setup();
      const rtspHost: SourceHost = {
        id: 'rtsp-edge',
        label: 'Site RTSP Box',
        available: true,
        capabilities: {
          sourceKinds: ['RTSP'],
          webcams: [],
          videos: [],
          browserCameraSupported: false,
          applySupported: true,
          sourceRevision: 3,
        },
      };
      const boundBrowserClient: BrowserCameraUplinkClient = {
        status: vi.fn().mockImplementation(async (_api, _tok, siteId, cameraId) => ({
          schemaVersion: '1.0.0' as const,
          supported: false,
          unsupportedReason: 'PHYSICAL_SOURCE_BOUND' as const,
          siteId,
          cameraId,
          state: 'IDLE' as const,
          activeLeaseId: null,
          ownedByCurrentUser: false,
          lastSequence: null,
          lastFrameCapturedAt: null,
          leaseExpiresAt: null,
          width: null,
          height: null,
        })),
        start: vi.fn(),
        uploadFrame: vi.fn(),
        stop: vi.fn(),
      };
      const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const renderCam = (cameraId: string, name: string) => (
        <QueryClientProvider client={cache}>
          <CameraSourceSetupPanel
            embedded
            apiUrl="http://localhost"
            token="tok"
            siteId="site-a"
            camera={{
              id: cameraId,
              siteId: 'site-a',
              name,
              configurationVersion: 1,
              status: 'ACTIVE',
            }}
            setupKey={['rtsp-bound-watch']}
            canWrite
            watchLiveHref={`/ppe?siteId=site-a&cameraId=${cameraId}`}
            onUnauthorized={vi.fn()}
            client={{ hosts: async () => [rtspHost], probe: vi.fn() }}
            browserUplinkClient={boundBrowserClient}
          />
        </QueryClientProvider>
      );

      const view = render(renderCam('cam-rtsp-1', 'Tapo North'));

      const connectedWatch = await screen.findByTestId('camera-source-connected-watch');
      expect(connectedWatch.getAttribute('role')).toBe('status');
      expect(connectedWatch.textContent).toMatch(/without.*Zone|PPE/i);
      const watchLinks = screen.getAllByTestId('camera-source-watch-live');
      expect(watchLinks).toHaveLength(1);
      expect(watchLinks[0]?.getAttribute('href')).toBe('/ppe?siteId=site-a&cameraId=cam-rtsp-1');
      expect(watchLinks[0]?.className).toContain('min-h-11');

      // Vietnamese parity
      await i18n.changeLanguage('vi');
      expect(screen.getByTestId('camera-source-connected-watch').textContent).toMatch(
        /chưa cần.*vùng|PPE/i,
      );
      expect(screen.getByTestId('camera-source-watch-live').textContent).toMatch(/Xem trực tiếp/i);
      await i18n.changeLanguage('en');

      // Switching to browser tab on bound RTSP camera still offers exactly one scoped Watch live link
      await user.click(screen.getByRole('radio', { name: /This browser camera/i }));
      await screen.findByTestId('camera-source-browser-unavailable');
      const browserTabWatchLinks = screen.getAllByTestId('camera-source-watch-live');
      expect(browserTabWatchLinks).toHaveLength(1);
      expect(browserTabWatchLinks[0]?.getAttribute('href')).toBe(
        '/ppe?siteId=site-a&cameraId=cam-rtsp-1',
      );

      // Switching camera updates Watch live link strictly to the new camera without stale cam-rtsp-1
      view.rerender(renderCam('cam-rtsp-2', 'Tapo South'));
      await waitFor(() =>
        expect(screen.getByTestId('camera-source-watch-live').getAttribute('href')).toBe(
          '/ppe?siteId=site-a&cameraId=cam-rtsp-2',
        ),
      );
      expect(document.querySelector('a[href*="cam-rtsp-1"]')).toBeNull();
    });
  });
});
