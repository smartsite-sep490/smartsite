// @vitest-environment jsdom
import { useSyncExternalStore } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Link, Route, Routes } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { CameraSourceSetupPanel } from './CameraSourceSetupPanel';
import i18n from '../../i18n';
import { BrowserCameraCaptureProvider } from './BrowserCameraCaptureProvider';
import {
  ApiError,
  BrowserCameraContinuousStreamError,
  BrowserCameraUplinkError,
  type BrowserCameraContinuousStreamSession,
  SmartSiteManagementClient,
} from '@smartsite/api-client';
import { AuthContext } from '../../features/auth/auth-session';
import { SiteAccessSetupView } from '../access/permissions/SiteAccessSetupView';
import { WebSession } from '../../features/auth/web-session';

const originalMediaDevices = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');

afterEach(() => {
  cleanup();
  localStorage.clear();
  sessionStorage.clear();
  vi.restoreAllMocks();
  if (originalMediaDevices) Object.defineProperty(navigator, 'mediaDevices', originalMediaDevices);
  else Reflect.deleteProperty(navigator, 'mediaDevices');
});

async function startCapture() {
  await i18n.changeLanguage('en');
  const track = {
    stop: vi.fn(),
    getSettings: () => ({ deviceId: 'usb' }),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  };
  const stream = { getTracks: () => [track], getVideoTracks: () => [track] };
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  const getUserMedia = vi.fn().mockResolvedValue(stream);
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      getUserMedia,
      enumerateDevices: vi
        .fn()
        .mockResolvedValue([{ kind: 'videoinput', deviceId: 'usb', label: 'USB camera' }]),
    },
  });
  const client = {
    status: vi.fn().mockImplementation(async (_api, _token, siteId, cameraId) => ({
      schemaVersion: '1.0.0',
      supported: true,
      siteId,
      cameraId,
      state: 'IDLE',
    })),
    start: vi.fn().mockResolvedValue({
      leaseExpiresAt: new Date(Date.now() + 15_000).toISOString(),
      leaseId: 'lease',
      recommendedIntervalMs: 667,
      maxWidth: 640,
      maxHeight: 480,
      maxFrameBytes: 100000,
    }),
    uploadFrame: vi.fn().mockImplementation(async (_api, _token, _site, _camera, frame) => ({
      sequence: frame.sequence,
      acceptedAt: new Date().toISOString(),
    })),
    stop: vi.fn().mockResolvedValue({}),
  };
  const sourceClient = { hosts: vi.fn().mockResolvedValue([]), probe: vi.fn() };
  const encoder = vi.fn().mockImplementation(async (video: HTMLVideoElement) => {
    expect(video.isConnected).toBe(true);
    expect(video.srcObject).toBe(stream);
    return { width: 640, height: 480, jpegBytes: new Uint8Array([255, 216, 255]) };
  });
  const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const onRevoked = vi.fn(),
    onPanelUnauthorized = vi.fn();
  function Shell({
    authorizedSiteIds = ['site', 'other-site'],
    token = 'token',
  }: {
    authorizedSiteIds?: string[];
    token?: string;
  }) {
    return (
      <QueryClientProvider client={query}>
        <MemoryRouter initialEntries={['/setup']}>
          <BrowserCameraCaptureProvider
            apiUrl="https://api.test"
            token={token}
            authorizedSiteIds={authorizedSiteIds}
            onRevoked={onRevoked}
          >
            <nav>
              <Link to="/regions">Regions</Link>
              <Link to="/ppe">PPE</Link>
              <Link to="/zones">Zone</Link>
              <Link to="/zone-permissions">Permissions</Link>
              <Link to="/setup">Setup</Link>
              <Link to="/other">Other camera</Link>
            </nav>
            <Routes>
              <Route
                path="/setup"
                element={
                  <CameraSourceSetupPanel
                    apiUrl="https://api.test"
                    token={token}
                    siteId="site"
                    camera={{ id: 'camera', name: 'Gate', status: 'ACTIVE' }}
                    setupKey={['setup']}
                    canWrite
                    onUnauthorized={onPanelUnauthorized}
                    client={sourceClient}
                    browserUplinkClient={client}
                    browserUplinkFrameEncoder={encoder}
                  />
                }
              />
              <Route
                path="/other"
                element={
                  <CameraSourceSetupPanel
                    apiUrl="https://api.test"
                    token={token}
                    siteId="other-site"
                    camera={{ id: 'other-camera', name: 'Other gate', status: 'ACTIVE' }}
                    setupKey={['other']}
                    canWrite
                    onUnauthorized={onPanelUnauthorized}
                    client={sourceClient}
                    browserUplinkClient={client}
                    browserUplinkFrameEncoder={encoder}
                  />
                }
              />
              <Route
                path="/zone-permissions"
                element={
                  <SiteAccessSetupView
                    apiUrl="https://api.test"
                    sessionScope="session"
                    siteId="site"
                    token={token}
                    siteRoles={['SITE_MANAGER']}
                    initialWorkerId="worker-a"
                    initialZoneId="zone-a"
                  />
                }
              />
              <Route path="/site-setup" element={<p>Site setup destination</p>} />
              <Route path="*" element={<p>Monitoring</p>} />
            </Routes>
          </BrowserCameraCaptureProvider>
        </MemoryRouter>
      </QueryClientProvider>
    );
  }
  const view = render(<Shell />);
  fireEvent.click(await screen.findByRole('radio', { name: /this browser camera/i }));
  await waitFor(() =>
    expect((screen.getByTestId('browser-uplink-start-btn') as HTMLButtonElement).disabled).toBe(
      false,
    ),
  );
  fireEvent.click(screen.getByTestId('browser-uplink-start-btn'));
  await waitFor(() => expect(client.uploadFrame).toHaveBeenCalledTimes(1));
  return { view, Shell, client, track, stream, getUserMedia, onRevoked, onPanelUnauthorized };
}

it('keeps one browser stream while opening the expired contractor’s Site from Zone permissions', async () => {
  vi.spyOn(SmartSiteManagementClient.prototype, 'accessSetup').mockResolvedValue({
    canReviewAssignments: false,
    canGrantWorkerZones: false,
    canGrantContractorZones: true,
    zones: [{ id: 'zone-a', name: 'Assembly' }],
    workers: [{ id: 'worker-a', name: 'Lan', contractorId: 'builder', faceRegistered: true }],
    participations: [
      {
        id: 'participation',
        name: 'Build',
        contractorId: 'builder',
        validFrom: '2020-01-01T00:00:00Z',
        validUntil: '2021-01-01T00:00:00Z',
      },
    ],
    assignments: [],
    contractorPermissions: [],
    workerPermissions: [],
  });
  const { client, track, stream, getUserMedia } = await startCapture();
  fireEvent.click(screen.getByRole('link', { name: 'Permissions' }));
  const open = await screen.findByRole('link', { name: 'Open Site setup' });
  expect(open.getAttribute('href')).toBe('/site-setup?siteId=site');
  fireEvent.click(open);
  await screen.findByText('Site setup destination');
  const before = client.uploadFrame.mock.calls.length;
  await waitFor(() => expect(client.uploadFrame.mock.calls.length).toBeGreaterThan(before));
  fireEvent.click(screen.getByRole('link', { name: 'Setup' }));
  fireEvent.click(await screen.findByRole('radio', { name: /this browser camera/i }));
  await waitFor(() =>
    expect(
      (screen.getByLabelText('Local browser feed for Gate') as HTMLVideoElement).srcObject,
    ).toBe(stream),
  );
  expect(track.stop).not.toHaveBeenCalled();
  expect(getUserMedia).toHaveBeenCalledTimes(1);
  expect(client.start).toHaveBeenCalledTimes(1);
});

it('continues uploading after source-stage and PPE/Zone navigation, restores preview, and stops on authenticated shell teardown', async () => {
  const { view, client, track, stream } = await startCapture();
  for (const destination of ['Regions', 'PPE', 'Zone']) {
    const before = client.uploadFrame.mock.calls.length;
    fireEvent.click(screen.getByRole('link', { name: destination }));
    expect(screen.queryByTestId('camera-source-browser-uplink')).toBeNull();
    expect(track.stop).not.toHaveBeenCalled();
    await waitFor(() => expect(client.uploadFrame.mock.calls.length).toBeGreaterThan(before));
    expect(screen.getByTestId('browser-capture-ongoing')).toBeTruthy();
  }
  fireEvent.click(screen.getByRole('link', { name: 'Setup' }));
  fireEvent.click(await screen.findByRole('radio', { name: /this browser camera/i }));
  await waitFor(() =>
    expect(
      (screen.getByLabelText('Local browser feed for Gate') as HTMLVideoElement).srcObject,
    ).toBe(stream),
  );
  await act(async () => view.unmount());
  expect(track.stop).toHaveBeenCalledTimes(1);
  expect(client.stop).toHaveBeenCalledTimes(1);
});

it.each([
  'missing-site',
  'cross-site',
  'stop',
  'pagehide',
  'token-cleared',
  'upload-denied',
] as const)('ends an off-route capture on %s', async (reason) => {
  const { view, Shell, client, track, onRevoked, onPanelUnauthorized } = await startCapture();
  fireEvent.click(screen.getByRole('link', { name: 'PPE' }));
  if (reason === 'missing-site') view.rerender(<Shell authorizedSiteIds={[]} />);
  if (reason === 'cross-site') view.rerender(<Shell authorizedSiteIds={['other-site']} />);
  if (reason === 'token-cleared') view.rerender(<Shell token="" />);
  if (reason === 'stop')
    fireEvent.click(screen.getByRole('button', { name: 'Stop browser camera' }));
  if (reason === 'pagehide') act(() => window.dispatchEvent(new Event('pagehide')));
  if (reason === 'upload-denied')
    client.uploadFrame.mockRejectedValue(new BrowserCameraUplinkError(403, 'HTTP_ERROR'));
  await waitFor(() => expect(track.stop).toHaveBeenCalledTimes(1));
  expect(screen.queryByTestId('browser-capture-ongoing')).toBeNull();
  const lastUploadCount = client.uploadFrame.mock.calls.length;
  if (reason === 'upload-denied') {
    expect(onRevoked).toHaveBeenCalledTimes(1);
    expect(onPanelUnauthorized).not.toHaveBeenCalled();
  } else expect(client.stop).toHaveBeenCalledTimes(1);
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 750));
  });
  expect(client.uploadFrame).toHaveBeenCalledTimes(lastUploadCount);
});

it('requires explicit stop before a different Site/camera can claim the webcam', async () => {
  const { client, track, getUserMedia } = await startCapture();
  fireEvent.click(screen.getByRole('link', { name: 'Other camera' }));
  fireEvent.click(await screen.findByRole('radio', { name: /this browser camera/i }));
  expect((screen.getByTestId('browser-uplink-start-btn') as HTMLButtonElement).disabled).toBe(true);
  expect(track.stop).not.toHaveBeenCalled();
  expect(getUserMedia).toHaveBeenCalledTimes(1);
  expect(client.start).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'Stop browser camera' }));
  await waitFor(() =>
    expect((screen.getByTestId('browser-uplink-start-btn') as HTMLButtonElement).disabled).toBe(
      false,
    ),
  );
  fireEvent.click(screen.getByTestId('browser-uplink-start-btn'));
  await waitFor(() => expect(client.start).toHaveBeenCalledTimes(2));
  expect(client.start.mock.calls[1]?.slice(2, 4)).toEqual(['other-site', 'other-camera']);
});

it('claims a different Site/camera deterministically even when Start is clicked in the commit microtask before passive effects flush', async () => {
  const { client, track, getUserMedia } = await startCapture();
  fireEvent.click(screen.getByRole('link', { name: 'Other camera' }));
  fireEvent.click(await screen.findByRole('radio', { name: /this browser camera/i }));
  const startBtn = screen.getByTestId('browser-uplink-start-btn') as HTMLButtonElement;
  expect(startBtn.disabled).toBe(true);
  expect(track.stop).not.toHaveBeenCalled();
  expect(getUserMedia).toHaveBeenCalledTimes(1);
  expect(client.start).toHaveBeenCalledTimes(1);

  let clickedInMutationMicrotask = false;
  const observer = new MutationObserver(() => {
    if (!clickedInMutationMicrotask && !startBtn.disabled) {
      clickedInMutationMicrotask = true;
      observer.disconnect();
      fireEvent.click(startBtn);
    }
  });
  observer.observe(startBtn, { attributes: true, attributeFilter: ['disabled'] });
  try {
    fireEvent.click(screen.getByRole('button', { name: 'Stop browser camera' }));
    await waitFor(() => expect(clickedInMutationMicrotask).toBe(true));
    await waitFor(() => expect(client.start).toHaveBeenCalledTimes(2));
    expect(client.start.mock.calls[1]?.slice(2, 4)).toEqual(['other-site', 'other-camera']);
    await waitFor(() =>
      expect(
        client.uploadFrame.mock.calls.some(
          (call) => call[2] === 'other-site' && call[3] === 'other-camera',
        ),
      ).toBe(true),
    );
  } finally {
    observer.disconnect();
  }
});

it('claims the initial browser camera target deterministically even when Start is clicked in the commit microtask before passive effects flush', async () => {
  await i18n.changeLanguage('en');
  const track = {
    stop: vi.fn(),
    getSettings: () => ({ deviceId: 'usb' }),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  };
  const stream = { getTracks: () => [track], getVideoTracks: () => [track] };
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      getUserMedia: vi.fn().mockResolvedValue(stream),
      enumerateDevices: vi
        .fn()
        .mockResolvedValue([{ kind: 'videoinput', deviceId: 'usb', label: 'USB camera' }]),
    },
  });
  let resolveStatus!: (value: unknown) => void;
  const client = {
    status: vi.fn().mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveStatus = resolve;
        }),
    ),
    start: vi.fn().mockResolvedValue({
      leaseExpiresAt: new Date(Date.now() + 15_000).toISOString(),
      leaseId: 'lease-initial',
      recommendedIntervalMs: 667,
      maxWidth: 640,
      maxHeight: 480,
      maxFrameBytes: 100000,
    }),
    uploadFrame: vi.fn().mockImplementation(async (_api, _token, _site, _camera, frame) => ({
      sequence: frame.sequence,
      acceptedAt: new Date().toISOString(),
    })),
    stop: vi.fn().mockResolvedValue({}),
  };
  const encoder = vi.fn().mockResolvedValue({
    width: 640,
    height: 480,
    jpegBytes: new Uint8Array([255, 216, 255]),
  });
  const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={query}>
      <BrowserCameraCaptureProvider
        apiUrl="https://api.test"
        token="token"
        authorizedSiteIds={['site']}
        onRevoked={vi.fn()}
      >
        <CameraSourceSetupPanel
          apiUrl="https://api.test"
          token="token"
          siteId="site"
          camera={{ id: 'camera', name: 'Gate', status: 'ACTIVE' }}
          setupKey={['initial-target-race']}
          canWrite
          onUnauthorized={vi.fn()}
          client={{ hosts: vi.fn().mockResolvedValue([]), probe: vi.fn() }}
          browserUplinkClient={client}
          browserUplinkFrameEncoder={encoder}
        />
      </BrowserCameraCaptureProvider>
    </QueryClientProvider>,
  );

  fireEvent.click(await screen.findByRole('radio', { name: /this browser camera/i }));
  expect(screen.getByTestId('camera-source-browser-checking')).toBeTruthy();

  let clickedInMutationMicrotask = false;
  const observer = new MutationObserver(() => {
    const startBtn = screen.queryByTestId('browser-uplink-start-btn') as HTMLButtonElement | null;
    if (!clickedInMutationMicrotask && startBtn && !startBtn.disabled) {
      clickedInMutationMicrotask = true;
      observer.disconnect();
      fireEvent.click(startBtn);
    }
  });
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['disabled'],
  });
  try {
    await act(async () => {
      resolveStatus({
        schemaVersion: '1.0.0',
        supported: true,
        siteId: 'site',
        cameraId: 'camera',
        state: 'IDLE',
      });
    });
    await waitFor(() => expect(clickedInMutationMicrotask).toBe(true));
    await waitFor(() => expect(client.start).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(client.uploadFrame).toHaveBeenCalledTimes(1));
  } finally {
    observer.disconnect();
  }
});

it.each(['pending', 'active', 'restart'])(
  'stops the previous webcam lease with its owner after scope and token switch (%s)',
  async (mode) => {
    await i18n.changeLanguage('en');
    const trackA = {
      stop: vi.fn(),
      getSettings: () => ({ deviceId: 'usb' }),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    };
    const trackB = { ...trackA, stop: vi.fn() };
    const streamB = { getTracks: () => [trackB], getVideoTracks: () => [trackB] };
    const streamA = { getTracks: () => [trackA], getVideoTracks: () => [trackA] };
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: vi.fn().mockResolvedValueOnce(streamA).mockResolvedValueOnce(streamB),
        enumerateDevices: vi
          .fn()
          .mockResolvedValue([{ kind: 'videoinput', deviceId: 'usb', label: 'USB camera' }]),
      },
    });

    let resolvePendingStart!: (value: {
      leaseExpiresAt: string;
      leaseId: string;
      recommendedIntervalMs: number;
      maxWidth: number;
      maxHeight: number;
      maxFrameBytes: number;
    }) => void;
    const client = {
      status: vi.fn().mockImplementation(async (_api, _token, siteId, cameraId) => ({
        schemaVersion: '1.0.0',
        supported: true,
        siteId,
        cameraId,
        state: 'IDLE',
      })),
      start: vi.fn().mockImplementation(
        () =>
          new Promise((resolve) => {
            resolvePendingStart = resolve;
          }),
      ),
      uploadFrame: vi.fn().mockResolvedValue({}),
      stop: vi.fn().mockResolvedValue({}),
    };
    const sourceClient = { hosts: vi.fn().mockResolvedValue([]), probe: vi.fn() };
    const encoder = vi.fn().mockResolvedValue({
      width: 640,
      height: 480,
      jpegBytes: new Uint8Array([255, 216, 255]),
    });
    const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    function Shell({
      token,
      authorizedSiteIds,
    }: {
      token: string;
      authorizedSiteIds: readonly string[];
    }) {
      return (
        <QueryClientProvider client={query}>
          <MemoryRouter initialEntries={['/setup']}>
            <BrowserCameraCaptureProvider
              apiUrl="https://api.test"
              token={token}
              authorizedSiteIds={authorizedSiteIds}
              onRevoked={vi.fn()}
            >
              <nav>
                <Link to="/setup">Setup</Link>
                <Link to="/other">Other camera</Link>
              </nav>
              <Routes>
                <Route
                  path="/setup"
                  element={
                    <CameraSourceSetupPanel
                      apiUrl="https://api.test"
                      token={token}
                      siteId="site"
                      camera={{ id: 'camera', name: 'Gate', status: 'ACTIVE' }}
                      setupKey={['gap5-setup']}
                      canWrite
                      onUnauthorized={vi.fn()}
                      client={sourceClient}
                      browserUplinkClient={client}
                      browserUplinkFrameEncoder={encoder}
                    />
                  }
                />
                <Route
                  path="/other"
                  element={
                    <CameraSourceSetupPanel
                      apiUrl="https://api.test"
                      token={token}
                      siteId="other-site"
                      camera={{ id: 'other-camera', name: 'Other gate', status: 'ACTIVE' }}
                      setupKey={['gap5-other']}
                      canWrite
                      onUnauthorized={vi.fn()}
                      client={sourceClient}
                      browserUplinkClient={client}
                      browserUplinkFrameEncoder={encoder}
                    />
                  }
                />
              </Routes>
            </BrowserCameraCaptureProvider>
          </MemoryRouter>
        </QueryClientProvider>
      );
    }

    const view = render(<Shell token="tok-A" authorizedSiteIds={['site']} />);
    fireEvent.click(await screen.findByRole('radio', { name: /this browser camera/i }));
    await waitFor(() =>
      expect((screen.getByTestId('browser-uplink-start-btn') as HTMLButtonElement).disabled).toBe(
        false,
      ),
    );
    fireEvent.click(screen.getByTestId('browser-uplink-start-btn'));
    await waitFor(() => expect(client.start).toHaveBeenCalledTimes(1));
    expect(client.start.mock.calls[0]?.slice(0, 4)).toEqual([
      'https://api.test',
      'tok-A',
      'site',
      'camera',
    ]);

    const resolveA = resolvePendingStart;
    const completeA = () =>
      act(async () => {
        resolveA({
          leaseExpiresAt: new Date(Date.now() + 15_000).toISOString(),
          leaseId: 'lease-A',
          recommendedIntervalMs: 667,
          maxWidth: 640,
          maxHeight: 480,
          maxFrameBytes: 100000,
        });
      });
    if (mode === 'active') {
      await completeA();
      await waitFor(() => expect(client.uploadFrame).toHaveBeenCalled());
    }
    view.rerender(<Shell token="tok-B" authorizedSiteIds={['other-site']} />);
    fireEvent.click(screen.getByRole('link', { name: 'Other camera' }));
    fireEvent.click(await screen.findByRole('radio', { name: /this browser camera/i }));
    await waitFor(() =>
      expect((screen.getByTestId('browser-uplink-start-btn') as HTMLButtonElement).disabled).toBe(
        false,
      ),
    );
    if (mode !== 'active') expect(client.stop).not.toHaveBeenCalled();

    if (mode === 'restart') {
      fireEvent.click(screen.getByTestId('browser-uplink-start-btn'));
      await waitFor(() => expect(client.start).toHaveBeenCalledTimes(2));
      expect(client.start.mock.calls[1]?.[1]).toBe('tok-B');
    }
    if (mode !== 'active') await completeA();
    await waitFor(() => expect(client.stop).toHaveBeenCalledTimes(1));
    expect(client.stop).toHaveBeenCalledWith(
      'https://api.test',
      'tok-A',
      'site',
      'camera',
      { leaseId: 'lease-A', reason: mode === 'active' ? 'AUTH_REVOKED' : 'SOURCE_SWITCHED' },
      { keepalive: mode !== 'active' },
    );
    expect(client.stop.mock.calls[0]?.[1]).toBe('tok-A');
    expect(client.stop.mock.calls[0]?.slice(2, 4)).toEqual(['site', 'camera']);
    expect(trackA.stop).toHaveBeenCalledTimes(1);
    expect(trackB.stop).not.toHaveBeenCalled();
    if (mode !== 'active') expect(client.uploadFrame).not.toHaveBeenCalled();
  },
);

it('polls browser-uplink/status every 2s only when uploading with >=1 frame, stays non-overlapping & independent of uploadFrame when status is slow, and aborts on stop/logout/unmount', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: false });
  try {
    await i18n.changeLanguage('en');
    const track = {
      stop: vi.fn(),
      getSettings: () => ({ deviceId: 'usb' }),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    };
    const stream = { getTracks: () => [track], getVideoTracks: () => [track] };
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: vi.fn().mockResolvedValue(stream),
        enumerateDevices: vi
          .fn()
          .mockResolvedValue([{ kind: 'videoinput', deviceId: 'usb', label: 'USB camera' }]),
      },
    });

    const pendingStatusResolvers: Array<(value: unknown) => void> = [];
    const statusSignals: AbortSignal[] = [];
    let statusMode: 'panel-init' | 'slow-poll' = 'panel-init';
    let resolveFirstUpload!: (value: unknown) => void;
    let firstUploadPending = true;
    const client = {
      status: vi.fn().mockImplementation(async (_api, _token, siteId, cameraId, signal) => {
        statusSignals.push(signal);
        if (statusMode === 'panel-init') {
          return {
            schemaVersion: '1.0.0',
            supported: true,
            siteId,
            cameraId,
            state: 'IDLE',
          };
        }
        return new Promise((resolve, reject) => {
          signal?.addEventListener('abort', () =>
            reject(new DOMException('Aborted', 'AbortError')),
          );
          pendingStatusResolvers.push(resolve);
        });
      }),
      start: vi.fn().mockResolvedValue({
        leaseExpiresAt: new Date(Date.now() + 15_000).toISOString(),
        leaseId: 'lease-poll',
        recommendedIntervalMs: 667,
        maxWidth: 640,
        maxHeight: 480,
        maxFrameBytes: 100000,
      }),
      uploadFrame: vi.fn().mockImplementation(async (_api, _token, _site, _camera, frame) => {
        if (firstUploadPending) {
          firstUploadPending = false;
          return new Promise((resolve) => {
            resolveFirstUpload = resolve;
          });
        }
        return {
          sequence: frame.sequence,
          acceptedAt: new Date().toISOString(),
        };
      }),
      stop: vi.fn().mockResolvedValue({}),
    };
    const encoder = vi.fn().mockResolvedValue({
      width: 640,
      height: 480,
      jpegBytes: new Uint8Array([255, 216, 255]),
    });
    const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    const view = render(
      <QueryClientProvider client={query}>
        <MemoryRouter initialEntries={['/setup']}>
          <BrowserCameraCaptureProvider
            apiUrl="https://api.test"
            token="token-1"
            authorizedSiteIds={['site']}
            onRevoked={vi.fn()}
          >
            <CameraSourceSetupPanel
              apiUrl="https://api.test"
              token="token-1"
              siteId="site"
              camera={{ id: 'camera', name: 'Gate', status: 'ACTIVE' }}
              setupKey={['poll-test']}
              canWrite
              onUnauthorized={vi.fn()}
              client={{ hosts: vi.fn().mockResolvedValue([]), probe: vi.fn() }}
              browserUplinkClient={client}
              browserUplinkFrameEncoder={encoder}
            />
          </BrowserCameraCaptureProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await act(async () => {
      await vi.advanceTimersByTimeAsync(20);
    });
    // Only the initial panel capability status check occurred while idle; advancing 6s MUST NOT poll
    const idleStatusCalls = client.status.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6000);
    });
    expect(client.status).toHaveBeenCalledTimes(idleStatusCalls);

    // Switch status mock into slow cold-start mode (~8s) before starting upload
    statusMode = 'slow-poll';
    fireEvent.click(screen.getByRole('radio', { name: /this browser camera/i }));
    fireEvent.click(screen.getByTestId('browser-uplink-start-btn'));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    // While first upload is still in flight (framesUploaded === 0), status MUST NOT poll yet
    expect(client.uploadFrame).toHaveBeenCalledTimes(1);
    expect(client.status).toHaveBeenCalledTimes(idleStatusCalls);

    // Complete first upload (framesUploaded becomes 1) -> status poll #1 starts immediately
    await act(async () => {
      resolveFirstUpload({ sequence: 1, acceptedAt: new Date().toISOString() });
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(client.status).toHaveBeenCalledTimes(idleStatusCalls + 1);
    expect(pendingStatusResolvers).toHaveLength(1);

    // While slow status #1 stays unresolved for 5s, uploadFrame MUST keep uploading unhindered
    // and NO overlapping status #2 may fire!
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(client.uploadFrame.mock.calls.length).toBeGreaterThanOrEqual(5);
    expect(client.status).toHaveBeenCalledTimes(idleStatusCalls + 1);

    // Resolve slow status #1 -> next status poll #2 fires 2s later
    await act(async () => {
      pendingStatusResolvers.shift()?.({
        schemaVersion: '1.0.0',
        supported: true,
        siteId: 'site',
        cameraId: 'camera',
        state: 'ACTIVE',
      });
      await vi.advanceTimersByTimeAsync(1900);
    });
    expect(client.status).toHaveBeenCalledTimes(idleStatusCalls + 1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(200);
    });
    expect(client.status).toHaveBeenCalledTimes(idleStatusCalls + 2);
    const inFlightSignal = statusSignals[statusSignals.length - 1];
    expect(inFlightSignal?.aborted).toBe(false);

    // Stopping capture MUST abort the in-flight slow status request immediately and stop further polling
    fireEvent.click(screen.getByRole('button', { name: 'Stop browser camera' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(inFlightSignal?.aborted).toBe(true);
    const countAfterStop = client.status.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(6000);
    });
    expect(client.status).toHaveBeenCalledTimes(countAfterStop);
    view.unmount();
  } finally {
    vi.useRealTimers();
  }
});

it('rotates accessToken via latest ref without stopping or restarting the lease, and refreshes once via shared WebSession on 401 before revoking only if refresh fails', async () => {
  await i18n.changeLanguage('en');
  const track = {
    stop: vi.fn(),
    getSettings: () => ({ deviceId: 'usb' }),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  };
  const stream = { getTracks: () => [track], getVideoTracks: () => [track] };
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      getUserMedia: vi.fn().mockResolvedValue(stream),
      enumerateDevices: vi
        .fn()
        .mockResolvedValue([{ kind: 'videoinput', deviceId: 'usb', label: 'USB camera' }]),
    },
  });

  const userPayload = {
    id: 'user-1',
    username: 'manager',
    displayName: 'Site Manager',
    email: 'manager@test.local',
    isActive: true,
    mustChangePassword: false,
    roleAssignments: [{ id: 'ra-1', role: 'SITE_MANAGER' as const, siteId: 'site' }],
  };
  const makeLoginPayload = (accessToken: string) => ({
    accessToken,
    tokenType: 'Bearer' as const,
    accessTokenExpiresAt: '2027-01-05T00:00:00.000Z',
    refreshTokenExpiresAt: '2027-01-05T00:00:00.000Z',
    user: userPayload,
  });
  const refreshMock = vi
    .fn()
    .mockResolvedValueOnce(makeLoginPayload('token-rotated-2'))
    .mockRejectedValueOnce(new ApiError('http', 'Refresh expired', 401));
  const fakeMgmtClient = {
    refresh: refreshMock,
  } as unknown as SmartSiteManagementClient;
  const webSession = new WebSession('https://api.test', fakeMgmtClient);
  webSession.accept(makeLoginPayload('token-initial-1'));

  let uploadCalls = 0;
  let forceSecond401 = false;
  const client = {
    status: vi.fn().mockImplementation(async (_api, _tok, siteId, cameraId) => ({
      schemaVersion: '1.0.0',
      supported: true,
      siteId,
      cameraId,
      state: 'ACTIVE',
    })),
    start: vi.fn().mockResolvedValue({
      leaseExpiresAt: new Date(Date.now() + 15_000).toISOString(),
      leaseId: 'lease-jwt',
      recommendedIntervalMs: 120,
      maxWidth: 640,
      maxHeight: 480,
      maxFrameBytes: 100000,
    }),
    uploadFrame: vi.fn().mockImplementation(async (_api, tok, _site, _camera, frame) => {
      uploadCalls += 1;
      // Frame 2 hits 15-min JWT expiry with old token-initial-1
      if (uploadCalls === 2 && tok === 'token-initial-1') {
        throw new BrowserCameraUplinkError(401, 'UNAUTHORIZED');
      }
      if (forceSecond401) {
        throw new BrowserCameraUplinkError(401, 'UNAUTHORIZED');
      }
      return {
        sequence: frame.sequence,
        acceptedAt: new Date().toISOString(),
      };
    }),
    stop: vi.fn().mockResolvedValue({}),
  };
  const encoder = vi.fn().mockResolvedValue({
    width: 640,
    height: 480,
    jpegBytes: new Uint8Array([255, 216, 255]),
  });
  const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const onRevoked = vi.fn(() => {
    const snap = webSession.getSnapshot();
    if (snap.token) webSession.adapter(snap.epoch).onUnauthorized(snap.token);
  });

  function SessionShell({ token }: { token: string }) {
    const snap = webSession.getSnapshot();
    return (
      <QueryClientProvider client={query}>
        <AuthContext.Provider
          value={{
            manager: webSession,
            epoch: snap.epoch,
            accessToken: token,
            setAccessToken: (next) => webSession.setAccessToken(next),
            isSessionExpired: snap.expired,
            triggerSessionExpired: onRevoked,
            dismissSessionExpired: () => webSession.dismissExpired(),
          }}
        >
          <BrowserCameraCaptureProvider
            apiUrl="https://api.test"
            token={token}
            authorizedSiteIds={['site']}
            onRevoked={onRevoked}
          >
            <CameraSourceSetupPanel
              apiUrl="https://api.test"
              token={token}
              siteId="site"
              camera={{ id: 'camera', name: 'Gate', status: 'ACTIVE' }}
              setupKey={['jwt-refresh-test']}
              canWrite
              onUnauthorized={vi.fn()}
              client={{ hosts: vi.fn().mockResolvedValue([]), probe: vi.fn() }}
              browserUplinkClient={client}
              browserUplinkFrameEncoder={encoder}
            />
          </BrowserCameraCaptureProvider>
        </AuthContext.Provider>
      </QueryClientProvider>
    );
  }

  const view = render(<SessionShell token="token-initial-1" />);
  fireEvent.click(await screen.findByRole('radio', { name: /this browser camera/i }));
  await waitFor(() =>
    expect((screen.getByTestId('browser-uplink-start-btn') as HTMLButtonElement).disabled).toBe(
      false,
    ),
  );
  fireEvent.click(screen.getByTestId('browser-uplink-start-btn'));

  // Wait for frame #2 to hit 401 -> refresh via WebSession ONCE -> retry succeeds with token-rotated-2!
  await waitFor(
    () =>
      expect(client.uploadFrame.mock.calls.some((call) => call[1] === 'token-rotated-2')).toBe(
        true,
      ),
    { timeout: 3000 },
  );
  expect(refreshMock).toHaveBeenCalledTimes(1);
  expect(onRevoked).not.toHaveBeenCalled();
  expect(track.stop).not.toHaveBeenCalled();
  expect(client.start).toHaveBeenCalledTimes(1);
  expect(client.stop).not.toHaveBeenCalled();
  expect(webSession.getSnapshot().expired).toBe(false);

  // External token rotation prop update during capture ALSO uses new token without stopping/restarting lease
  webSession.accept(makeLoginPayload('token-rotated-3'));
  view.rerender(<SessionShell token="token-rotated-3" />);
  await waitFor(
    () =>
      expect(client.uploadFrame.mock.calls.some((call) => call[1] === 'token-rotated-3')).toBe(
        true,
      ),
    { timeout: 3000 },
  );
  expect(track.stop).not.toHaveBeenCalled();
  expect(client.start).toHaveBeenCalledTimes(1);
  expect(client.stop).not.toHaveBeenCalled();

  // When a later 401 fails refresh (401 from POST /auth/refresh), capture tears down and logs out via onRevoked
  forceSecond401 = true;
  await waitFor(() => expect(onRevoked).toHaveBeenCalledTimes(1), { timeout: 3000 });
  expect(refreshMock).toHaveBeenCalledTimes(2);
  expect(track.stop).toHaveBeenCalledTimes(1);
  expect(webSession.getSnapshot().expired).toBe(true);
});

it('revokes immediately on 403 without attempting token refresh', async () => {
  await i18n.changeLanguage('en');
  const track = {
    stop: vi.fn(),
    getSettings: () => ({ deviceId: 'usb' }),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  };
  const stream = { getTracks: () => [track], getVideoTracks: () => [track] };
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      getUserMedia: vi.fn().mockResolvedValue(stream),
      enumerateDevices: vi
        .fn()
        .mockResolvedValue([{ kind: 'videoinput', deviceId: 'usb', label: 'USB camera' }]),
    },
  });

  const refreshAccessToken = vi.fn().mockResolvedValue('should-never-be-called');
  const onRevoked = vi.fn();
  const client = {
    status: vi.fn().mockResolvedValue({
      schemaVersion: '1.0.0',
      supported: true,
      siteId: 'site',
      cameraId: 'camera',
      state: 'IDLE',
    }),
    start: vi.fn().mockResolvedValue({
      leaseExpiresAt: new Date(Date.now() + 15_000).toISOString(),
      leaseId: 'lease-403',
      recommendedIntervalMs: 120,
      maxWidth: 640,
      maxHeight: 480,
      maxFrameBytes: 100000,
    }),
    uploadFrame: vi.fn().mockRejectedValue(new BrowserCameraUplinkError(403, 'FORBIDDEN')),
    stop: vi.fn().mockResolvedValue({}),
  };
  const encoder = vi.fn().mockResolvedValue({
    width: 640,
    height: 480,
    jpegBytes: new Uint8Array([255, 216, 255]),
  });
  const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });

  render(
    <QueryClientProvider client={query}>
      <BrowserCameraCaptureProvider
        apiUrl="https://api.test"
        token="token-1"
        authorizedSiteIds={['site']}
        onRevoked={onRevoked}
        refreshAccessToken={refreshAccessToken}
      >
        <CameraSourceSetupPanel
          apiUrl="https://api.test"
          token="token-1"
          siteId="site"
          camera={{ id: 'camera', name: 'Gate', status: 'ACTIVE' }}
          setupKey={['forbidden-no-refresh']}
          canWrite
          onUnauthorized={vi.fn()}
          client={{ hosts: vi.fn().mockResolvedValue([]), probe: vi.fn() }}
          browserUplinkClient={client}
          browserUplinkFrameEncoder={encoder}
        />
      </BrowserCameraCaptureProvider>
    </QueryClientProvider>,
  );

  fireEvent.click(await screen.findByRole('radio', { name: /this browser camera/i }));
  await waitFor(() =>
    expect((screen.getByTestId('browser-uplink-start-btn') as HTMLButtonElement).disabled).toBe(
      false,
    ),
  );
  fireEvent.click(screen.getByTestId('browser-uplink-start-btn'));

  await waitFor(() => expect(onRevoked).toHaveBeenCalledTimes(1));
  expect(refreshAccessToken).not.toHaveBeenCalled();
  expect(track.stop).toHaveBeenCalledTimes(1);
});

it('P1-1: never calls onRevoked or expires Account B when a stale status/upload refresh rejects after account switch, Stop, or ApiError(cancelled)', async () => {
  await i18n.changeLanguage('en');
  const makeMedia = () => {
    const track = {
      stop: vi.fn(),
      getSettings: () => ({ deviceId: 'usb' }),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    };
    const stream = { getTracks: () => [track], getVideoTracks: () => [track] };
    return { track, stream };
  };
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  let media = makeMedia();
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      getUserMedia: vi.fn().mockImplementation(async () => media.stream),
      enumerateDevices: vi
        .fn()
        .mockResolvedValue([{ kind: 'videoinput', deviceId: 'usb', label: 'USB camera' }]),
    },
  });
  const encoder = vi.fn().mockResolvedValue({
    width: 640,
    height: 480,
    jpegBytes: new Uint8Array([255, 216, 255]),
  });

  // Repro A: Account A status poll awaits refresh -> user switches to Account B -> stale adapter(epochA) rejects ApiError('cancelled') -> Account B MUST stay logged in
  const userA = {
    id: 'user-a',
    username: 'manager-a',
    displayName: 'Manager A',
    email: 'a@test.local',
    isActive: true,
    mustChangePassword: false,
    roleAssignments: [{ id: 'ra-a', role: 'SITE_MANAGER' as const, siteId: 'site' }],
  };
  const userB = {
    ...userA,
    id: 'user-b',
    username: 'manager-b',
    displayName: 'Manager B',
  };
  const makeLogin = (accessToken: string, user: typeof userA) => ({
    accessToken,
    tokenType: 'Bearer' as const,
    accessTokenExpiresAt: '2027-01-05T00:00:00.000Z',
    refreshTokenExpiresAt: '2027-01-05T00:00:00.000Z',
    user,
  });
  let rejectStaleRefreshA!: (err: unknown) => void;
  const webSession = new WebSession('https://api.test', {
    refresh: vi.fn().mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          rejectStaleRefreshA = reject;
        }),
    ),
  } as unknown as SmartSiteManagementClient);
  webSession.accept(makeLogin('tok-A', userA));

  let statusCallA = 0;
  const clientA = {
    status: vi.fn().mockImplementation(async (_api, _tok, siteId, cameraId) => {
      statusCallA += 1;
      if (statusCallA === 1) {
        return { schemaVersion: '1.0.0', supported: true, siteId, cameraId, state: 'IDLE' };
      }
      throw new BrowserCameraUplinkError(401, 'UNAUTHORIZED');
    }),
    start: vi.fn().mockResolvedValue({
      leaseExpiresAt: new Date(Date.now() + 15_000).toISOString(),
      leaseId: 'lease-a',
      recommendedIntervalMs: 5000,
      maxWidth: 640,
      maxHeight: 480,
      maxFrameBytes: 100000,
    }),
    uploadFrame: vi.fn().mockResolvedValue({ sequence: 1, acceptedAt: new Date().toISOString() }),
    stop: vi.fn().mockResolvedValue({}),
  };
  const triggerSessionExpired = vi.fn(() => {
    const live = webSession.getSnapshot().token;
    if (live) webSession.adapter().onUnauthorized(live);
  });
  const queryA = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const renderAccountA = (mounted: boolean) => {
    const snap = webSession.getSnapshot();
    return (
      <QueryClientProvider client={queryA}>
        <AuthContext.Provider
          value={{
            manager: webSession,
            epoch: snap.epoch,
            accessToken: snap.token,
            setAccessToken: (t) => webSession.setAccessToken(t),
            isSessionExpired: snap.expired,
            triggerSessionExpired,
            dismissSessionExpired: () => webSession.dismissExpired(),
          }}
        >
          {mounted && (
            <BrowserCameraCaptureProvider
              key={`${userA.id}:${snap.epoch}`}
              apiUrl="https://api.test"
              token={snap.token ?? ''}
              authorizedSiteIds={['site']}
              onRevoked={triggerSessionExpired}
            >
              <CameraSourceSetupPanel
                apiUrl="https://api.test"
                token={snap.token ?? ''}
                siteId="site"
                camera={{ id: 'camera', name: 'Gate', status: 'ACTIVE' }}
                setupKey={['repro-a']}
                canWrite
                onUnauthorized={vi.fn()}
                client={{ hosts: vi.fn().mockResolvedValue([]), probe: vi.fn() }}
                browserUplinkClient={clientA}
                browserUplinkFrameEncoder={encoder}
              />
            </BrowserCameraCaptureProvider>
          )}
        </AuthContext.Provider>
      </QueryClientProvider>
    );
  };

  const viewA = render(renderAccountA(true));
  fireEvent.click(await screen.findByRole('radio', { name: /this browser camera/i }));
  await waitFor(() =>
    expect((screen.getByTestId('browser-uplink-start-btn') as HTMLButtonElement).disabled).toBe(
      false,
    ),
  );
  fireEvent.click(screen.getByTestId('browser-uplink-start-btn'));
  await waitFor(() => expect(statusCallA).toBeGreaterThanOrEqual(2));

  // Switch to Account B while Account A's status poll refresh is in-flight
  webSession.signOutLocally();
  webSession.accept(makeLogin('tok-B', userB));
  viewA.rerender(renderAccountA(false));
  rejectStaleRefreshA(new ApiError('cancelled', 'Session changed.'));
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(triggerSessionExpired).not.toHaveBeenCalled();
  expect(webSession.getSnapshot().token).toBe('tok-B');
  expect(webSession.getSnapshot().expired).toBe(false);
  viewA.unmount();

  // Repro B: Normal Stop while status poll refresh is in-flight -> refresh rejects 401 -> MUST NOT call onRevoked
  media = makeMedia();
  let statusCallB = 0;
  let rejectStopRaceRefresh!: (err: unknown) => void;
  const stopRaceRefresh = vi.fn().mockImplementation(
    () =>
      new Promise<string>((_resolve, reject) => {
        rejectStopRaceRefresh = reject;
      }),
  );
  const onRevokedB = vi.fn();
  const clientB = {
    status: vi.fn().mockImplementation(async (_api, _tok, siteId, cameraId) => {
      statusCallB += 1;
      if (statusCallB === 1) {
        return { schemaVersion: '1.0.0', supported: true, siteId, cameraId, state: 'IDLE' };
      }
      throw new BrowserCameraUplinkError(401, 'UNAUTHORIZED');
    }),
    start: vi.fn().mockResolvedValue({
      leaseExpiresAt: new Date(Date.now() + 15_000).toISOString(),
      leaseId: 'lease-b',
      recommendedIntervalMs: 5000,
      maxWidth: 640,
      maxHeight: 480,
      maxFrameBytes: 100000,
    }),
    uploadFrame: vi.fn().mockResolvedValue({ sequence: 1, acceptedAt: new Date().toISOString() }),
    stop: vi.fn().mockResolvedValue({}),
  };
  const queryB = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const viewB = render(
    <QueryClientProvider client={queryB}>
      <BrowserCameraCaptureProvider
        apiUrl="https://api.test"
        token="tok-B1"
        authorizedSiteIds={['site']}
        onRevoked={onRevokedB}
        refreshAccessToken={stopRaceRefresh}
      >
        <CameraSourceSetupPanel
          apiUrl="https://api.test"
          token="tok-B1"
          siteId="site"
          camera={{ id: 'camera', name: 'Gate', status: 'ACTIVE' }}
          setupKey={['repro-b']}
          canWrite
          onUnauthorized={vi.fn()}
          client={{ hosts: vi.fn().mockResolvedValue([]), probe: vi.fn() }}
          browserUplinkClient={clientB}
          browserUplinkFrameEncoder={encoder}
        />
      </BrowserCameraCaptureProvider>
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole('radio', { name: /this browser camera/i }));
  await waitFor(() =>
    expect((screen.getByTestId('browser-uplink-start-btn') as HTMLButtonElement).disabled).toBe(
      false,
    ),
  );
  fireEvent.click(screen.getByTestId('browser-uplink-start-btn'));
  await waitFor(() => expect(stopRaceRefresh).toHaveBeenCalledTimes(1));

  fireEvent.click(screen.getByRole('button', { name: 'Stop browser camera' }));
  await waitFor(() => expect(clientB.stop).toHaveBeenCalledTimes(1));
  rejectStopRaceRefresh(new ApiError('http', 'Expired', 401));
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(onRevokedB).not.toHaveBeenCalled();
  viewB.unmount();

  // Repro C: uploadFrame refresh rejects ApiError('cancelled') -> stops quietly without calling onRevoked
  media = makeMedia();
  const onRevokedC = vi.fn();
  const cancelledRefresh = vi.fn().mockRejectedValue(new ApiError('cancelled', 'Session changed.'));
  const clientC = {
    status: vi.fn().mockResolvedValue({
      schemaVersion: '1.0.0',
      supported: true,
      siteId: 'site',
      cameraId: 'camera',
      state: 'IDLE',
    }),
    start: vi.fn().mockResolvedValue({
      leaseExpiresAt: new Date(Date.now() + 15_000).toISOString(),
      leaseId: 'lease-c',
      recommendedIntervalMs: 5000,
      maxWidth: 640,
      maxHeight: 480,
      maxFrameBytes: 100000,
    }),
    uploadFrame: vi.fn().mockRejectedValue(new BrowserCameraUplinkError(401, 'UNAUTHORIZED')),
    stop: vi.fn().mockResolvedValue({}),
  };
  const queryC = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const viewC = render(
    <QueryClientProvider client={queryC}>
      <BrowserCameraCaptureProvider
        apiUrl="https://api.test"
        token="tok-C1"
        authorizedSiteIds={['site']}
        onRevoked={onRevokedC}
        refreshAccessToken={cancelledRefresh}
      >
        <CameraSourceSetupPanel
          apiUrl="https://api.test"
          token="tok-C1"
          siteId="site"
          camera={{ id: 'camera', name: 'Gate', status: 'ACTIVE' }}
          setupKey={['repro-c']}
          canWrite
          onUnauthorized={vi.fn()}
          client={{ hosts: vi.fn().mockResolvedValue([]), probe: vi.fn() }}
          browserUplinkClient={clientC}
          browserUplinkFrameEncoder={encoder}
        />
      </BrowserCameraCaptureProvider>
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole('radio', { name: /this browser camera/i }));
  await waitFor(() =>
    expect((screen.getByTestId('browser-uplink-start-btn') as HTMLButtonElement).disabled).toBe(
      false,
    ),
  );
  fireEvent.click(screen.getByTestId('browser-uplink-start-btn'));
  await waitFor(() => expect(media.track.stop).toHaveBeenCalledTimes(1));
  expect(cancelledRefresh).toHaveBeenCalledTimes(1);
  expect(onRevokedC).not.toHaveBeenCalled();
  viewC.unmount();
});

it('P1-2: stale late-resolving refresh never overwrites a newer token (tok-B) or restores token after logout', async () => {
  await i18n.changeLanguage('en');
  const track = {
    stop: vi.fn(),
    getSettings: () => ({ deviceId: 'usb' }),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  };
  const stream = { getTracks: () => [track], getVideoTracks: () => [track] };
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      getUserMedia: vi.fn().mockResolvedValue(stream),
      enumerateDevices: vi
        .fn()
        .mockResolvedValue([{ kind: 'videoinput', deviceId: 'usb', label: 'USB camera' }]),
    },
  });

  let resolveLateRefresh!: (token: string) => void;
  const refreshAccessToken = vi.fn().mockImplementation(
    () =>
      new Promise<string>((resolve) => {
        resolveLateRefresh = resolve;
      }),
  );
  let uploadCount = 0;
  const client = {
    status: vi.fn().mockResolvedValue({
      schemaVersion: '1.0.0',
      supported: true,
      siteId: 'site',
      cameraId: 'camera',
      state: 'ACTIVE',
    }),
    start: vi.fn().mockResolvedValue({
      leaseExpiresAt: new Date(Date.now() + 15_000).toISOString(),
      leaseId: 'lease-p12',
      recommendedIntervalMs: 80,
      maxWidth: 640,
      maxHeight: 480,
      maxFrameBytes: 100000,
    }),
    uploadFrame: vi.fn().mockImplementation(async (_api, tok, _site, _cam, frame) => {
      uploadCount += 1;
      if (uploadCount === 1 && tok === 'tok-A') {
        throw new BrowserCameraUplinkError(401, 'UNAUTHORIZED');
      }
      return { sequence: frame.sequence, acceptedAt: new Date().toISOString() };
    }),
    stop: vi.fn().mockResolvedValue({}),
  };
  const encoder = vi.fn().mockResolvedValue({
    width: 640,
    height: 480,
    jpegBytes: new Uint8Array([255, 216, 255]),
  });
  const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const renderWithToken = (token: string) => (
    <QueryClientProvider client={query}>
      <BrowserCameraCaptureProvider
        apiUrl="https://api.test"
        token={token}
        authorizedSiteIds={['site']}
        onRevoked={vi.fn()}
        refreshAccessToken={refreshAccessToken}
      >
        <CameraSourceSetupPanel
          apiUrl="https://api.test"
          token={token}
          siteId="site"
          camera={{ id: 'camera', name: 'Gate', status: 'ACTIVE' }}
          setupKey={['p1-2-race']}
          canWrite
          onUnauthorized={vi.fn()}
          client={{ hosts: vi.fn().mockResolvedValue([]), probe: vi.fn() }}
          browserUplinkClient={client}
          browserUplinkFrameEncoder={encoder}
        />
      </BrowserCameraCaptureProvider>
    </QueryClientProvider>
  );

  const view = render(renderWithToken('tok-A'));
  fireEvent.click(await screen.findByRole('radio', { name: /this browser camera/i }));
  await waitFor(() =>
    expect((screen.getByTestId('browser-uplink-start-btn') as HTMLButtonElement).disabled).toBe(
      false,
    ),
  );
  fireEvent.click(screen.getByTestId('browser-uplink-start-btn'));
  await waitFor(() => expect(refreshAccessToken).toHaveBeenCalledWith('tok-A'));

  // Newer token tok-B arrives before stale refresh('tok-A') resolves with 'tok-A2'
  view.rerender(renderWithToken('tok-B'));
  resolveLateRefresh('tok-A2');

  await waitFor(() =>
    expect(client.uploadFrame.mock.calls.some((call) => call[1] === 'tok-B')).toBe(true),
  );
  // Stale tok-A2 MUST NEVER overwrite tok-B on uploadFrame or status!
  expect(client.uploadFrame.mock.calls.some((call) => call[1] === 'tok-A2')).toBe(false);
  expect(client.status.mock.calls.some((call) => call[1] === 'tok-A2')).toBe(false);
  view.unmount();

  // Logout (token -> "") while refresh('tok-L1') is in-flight -> late resolve 'tok-L2' MUST NOT restore token or upload
  let resolveLogoutRefresh!: (token: string) => void;
  const logoutRefresh = vi.fn().mockImplementation(
    () =>
      new Promise<string>((resolve) => {
        resolveLogoutRefresh = resolve;
      }),
  );
  const clientLogout = {
    status: vi.fn().mockResolvedValue({
      schemaVersion: '1.0.0',
      supported: true,
      siteId: 'site',
      cameraId: 'camera',
      state: 'IDLE',
    }),
    start: vi.fn().mockResolvedValue({
      leaseExpiresAt: new Date(Date.now() + 15_000).toISOString(),
      leaseId: 'lease-logout',
      recommendedIntervalMs: 80,
      maxWidth: 640,
      maxHeight: 480,
      maxFrameBytes: 100000,
    }),
    uploadFrame: vi.fn().mockRejectedValueOnce(new BrowserCameraUplinkError(401, 'UNAUTHORIZED')),
    stop: vi.fn().mockResolvedValue({}),
  };
  const queryLogout = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const renderLogout = (token: string) => (
    <QueryClientProvider client={queryLogout}>
      <BrowserCameraCaptureProvider
        apiUrl="https://api.test"
        token={token}
        authorizedSiteIds={['site']}
        onRevoked={vi.fn()}
        refreshAccessToken={logoutRefresh}
      >
        <CameraSourceSetupPanel
          apiUrl="https://api.test"
          token={token}
          siteId="site"
          camera={{ id: 'camera', name: 'Gate', status: 'ACTIVE' }}
          setupKey={['p1-2-logout']}
          canWrite
          onUnauthorized={vi.fn()}
          client={{ hosts: vi.fn().mockResolvedValue([]), probe: vi.fn() }}
          browserUplinkClient={clientLogout}
          browserUplinkFrameEncoder={encoder}
        />
      </BrowserCameraCaptureProvider>
    </QueryClientProvider>
  );
  const viewLogout = render(renderLogout('tok-L1'));
  fireEvent.click(await screen.findByRole('radio', { name: /this browser camera/i }));
  await waitFor(() =>
    expect((screen.getByTestId('browser-uplink-start-btn') as HTMLButtonElement).disabled).toBe(
      false,
    ),
  );
  fireEvent.click(screen.getByTestId('browser-uplink-start-btn'));
  await waitFor(() => expect(logoutRefresh).toHaveBeenCalledWith('tok-L1'));

  viewLogout.rerender(renderLogout(''));
  await waitFor(() => expect(clientLogout.stop).toHaveBeenCalledTimes(1));
  resolveLogoutRefresh('tok-L2');
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 120));
  });
  expect(clientLogout.uploadFrame.mock.calls.some((call) => call[1] === 'tok-L2')).toBe(false);
  expect(clientLogout.stop.mock.calls.some((call) => call[1] === 'tok-L2')).toBe(false);
  viewLogout.unmount();
});

it('P2-1 & P2-2: normal stop refreshes once on 401 before retrying POST /stop, and WSS mid-stream UNAUTHORIZED uses opening attemptToken without redundant refresh', async () => {
  await i18n.changeLanguage('en');
  const track = {
    stop: vi.fn(),
    getSettings: () => ({ deviceId: 'usb' }),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  };
  const stream = { getTracks: () => [track], getVideoTracks: () => [track] };
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      getUserMedia: vi.fn().mockResolvedValue(stream),
      enumerateDevices: vi
        .fn()
        .mockResolvedValue([{ kind: 'videoinput', deviceId: 'usb', label: 'USB camera' }]),
    },
  });

  const remoteCloseHandlers: Array<(err: BrowserCameraContinuousStreamError) => void> = [];
  const openedWsTokens: string[] = [];
  const wsCloseSpies: Array<ReturnType<typeof vi.fn>> = [];
  const makeFakeWsSession = (): BrowserCameraContinuousStreamSession => {
    const closeSpy = vi.fn();
    wsCloseSpies.push(closeSpy);
    return {
      ready: {
        type: 'ready',
        v: 1,
        leaseId: 'lease-p2',
        targetIntervalMs: 500,
        maxInFlight: 1,
        maxFrameBytes: 100000,
      },
      closed: false,
      closeError: null,
      sendFrame: vi.fn().mockResolvedValue({
        type: 'ack',
        v: 1,
        sequence: 1,
        receivedAt: new Date().toISOString(),
        recommendedIntervalMs: 500,
      }),
      close: closeSpy,
    };
  };

  const refreshAccessToken = vi.fn().mockResolvedValue('tok-stop-refreshed');
  let stopAttempts = 0;
  const client = {
    status: vi.fn().mockResolvedValue({
      schemaVersion: '1.0.0',
      supported: true,
      siteId: 'site',
      cameraId: 'camera',
      state: 'ACTIVE',
    }),
    start: vi.fn().mockResolvedValue({
      leaseExpiresAt: new Date(Date.now() + 15_000).toISOString(),
      leaseId: 'lease-p2',
      recommendedIntervalMs: 500,
      maxWidth: 640,
      maxHeight: 480,
      maxFrameBytes: 100000,
    }),
    uploadFrame: vi.fn().mockImplementation(async (_api, _tok, _site, _cam, frame) => ({
      sequence: frame.sequence,
      acceptedAt: new Date().toISOString(),
    })),
    openContinuousStream: vi
      .fn()
      .mockImplementation(async (_api, tok, _site, _cam, _lease, _sig, onClose) => {
        openedWsTokens.push(tok);
        if (onClose) remoteCloseHandlers.push(onClose);
        return makeFakeWsSession();
      }),
    stop: vi.fn().mockImplementation(async (_api, tok) => {
      stopAttempts += 1;
      if (stopAttempts === 1 && tok === 'tok-2') {
        throw new BrowserCameraUplinkError(401, 'UNAUTHORIZED');
      }
      return { state: 'STOPPED' };
    }),
  };
  const encoder = vi.fn().mockResolvedValue({
    width: 640,
    height: 480,
    jpegBytes: new Uint8Array([255, 216, 255]),
  });
  const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const onRevoked = vi.fn();
  const renderP2 = (token: string) => (
    <QueryClientProvider client={query}>
      <BrowserCameraCaptureProvider
        apiUrl="https://api.test"
        token={token}
        authorizedSiteIds={['site']}
        onRevoked={onRevoked}
        refreshAccessToken={refreshAccessToken}
      >
        <CameraSourceSetupPanel
          apiUrl="https://api.test"
          token={token}
          siteId="site"
          camera={{ id: 'camera', name: 'Gate', status: 'ACTIVE' }}
          setupKey={['p2-hardening']}
          canWrite
          onUnauthorized={vi.fn()}
          client={{ hosts: vi.fn().mockResolvedValue([]), probe: vi.fn() }}
          browserUplinkClient={client}
          browserUplinkFrameEncoder={encoder}
        />
      </BrowserCameraCaptureProvider>
    </QueryClientProvider>
  );

  const view = render(renderP2('tok-1'));
  fireEvent.click(await screen.findByRole('radio', { name: /this browser camera/i }));
  await waitFor(() =>
    expect((screen.getByTestId('browser-uplink-start-btn') as HTMLButtonElement).disabled).toBe(
      false,
    ),
  );
  fireEvent.click(screen.getByTestId('browser-uplink-start-btn'));
  await waitFor(() => expect(client.openContinuousStream).toHaveBeenCalledTimes(1));
  expect(openedWsTokens).toEqual(['tok-1']);

  // Rotate token tok-1 -> tok-2: proactively closes old WS and reconnects on the same lease with tok-2
  view.rerender(renderP2('tok-2'));
  await waitFor(() => expect(client.openContinuousStream).toHaveBeenCalledTimes(2));
  expect(openedWsTokens).toEqual(['tok-1', 'tok-2']);
  expect(wsCloseSpies[0]).toHaveBeenCalledTimes(1);
  expect(client.start).toHaveBeenCalledTimes(1);

  // Stale UNAUTHORIZED or REVOKED from old tok-1 WS must NOT trigger refreshAccessToken or revoke active tok-2 WS
  act(() => {
    remoteCloseHandlers[0]?.(new BrowserCameraContinuousStreamError('UNAUTHORIZED', 'JWT expired'));
    remoteCloseHandlers[0]?.(new BrowserCameraContinuousStreamError('REVOKED', 'old JWT expired'));
  });
  expect(refreshAccessToken).not.toHaveBeenCalled();
  expect(onRevoked).not.toHaveBeenCalled();
  expect(wsCloseSpies[1]).not.toHaveBeenCalled();

  // Normal Stop hits 401 with tok-2 -> refreshes ONCE and retries POST /stop with tok-stop-refreshed
  fireEvent.click(screen.getByRole('button', { name: 'Stop browser camera' }));
  await waitFor(() => expect(client.stop).toHaveBeenCalledTimes(2));
  expect(refreshAccessToken).toHaveBeenCalledTimes(1);
  expect(refreshAccessToken).toHaveBeenCalledWith('tok-2');
  expect(client.stop.mock.calls[1]?.[1]).toBe('tok-stop-refreshed');
  view.unmount();
});

async function setupProactiveProviderHarness(opts: {
  initialToken: string;
  initialExpiresAtIso?: string;
  refreshMock?: ReturnType<typeof vi.fn>;
  reauthSpy?: NonNullable<BrowserCameraContinuousStreamSession['reauth']>;
  useWebSession?: boolean;
  setupKey: string;
}) {
  await i18n.changeLanguage('en');
  let track = {
    stop: vi.fn(),
    getSettings: () => ({ deviceId: 'usb' }),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  };
  let stream = { getTracks: () => [track], getVideoTracks: () => [track] };
  const resetMedia = () => {
    track = {
      stop: vi.fn(),
      getSettings: () => ({ deviceId: 'usb' }),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    };
    stream = { getTracks: () => [track], getVideoTracks: () => [track] };
    return track;
  };
  vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
  vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      getUserMedia: vi.fn().mockImplementation(async () => stream),
      enumerateDevices: vi
        .fn()
        .mockResolvedValue([{ kind: 'videoinput', deviceId: 'usb', label: 'USB camera' }]),
    },
  });

  const user = {
    id: 'user-proactive',
    username: 'manager',
    displayName: 'Site Manager',
    email: 'manager@test.local',
    isActive: true,
    mustChangePassword: false,
    roleAssignments: [{ id: 'ra-1', role: 'SITE_MANAGER' as const, siteId: 'site' }],
  };
  const makeLogin = (accessToken: string, expiresAtIso: string) => ({
    accessToken,
    tokenType: 'Bearer' as const,
    accessTokenExpiresAt: expiresAtIso,
    refreshTokenExpiresAt: '2026-12-30T00:00:00.000Z',
    user,
  });

  const refreshMock = opts.refreshMock ?? vi.fn();
  const webSession =
    opts.useWebSession !== false
      ? new WebSession('https://api.test', {
          refresh: refreshMock,
        } as unknown as SmartSiteManagementClient)
      : undefined;
  if (webSession && opts.initialExpiresAtIso) {
    webSession.accept(makeLogin(opts.initialToken, opts.initialExpiresAtIso));
  }

  // These tests advance hours to check login renewal, not camera throughput.
  const captureIntervalMs = 5_000;
  const wsCloseSpy = vi.fn();
  let wsClosed = false;
  const wsSession: BrowserCameraContinuousStreamSession = {
    ready: {
      type: 'ready',
      v: 1,
      leaseId: 'lease-proactive',
      targetIntervalMs: captureIntervalMs,
      maxInFlight: 1,
      maxFrameBytes: 100_000,
      supportsReauth: true,
    },
    get closed() {
      return wsClosed;
    },
    closeError: null,
    sendFrame: vi.fn(async (frame) => ({
      type: 'ack' as const,
      v: 1 as const,
      sequence: frame.sequence,
      receivedAt: new Date(Date.now()).toISOString(),
      recommendedIntervalMs: captureIntervalMs,
    })),
    ...(opts.reauthSpy ? { reauth: opts.reauthSpy } : {}),
    close: vi.fn(() => {
      wsClosed = true;
      wsCloseSpy();
    }),
  };
  const client = {
    status: vi.fn().mockResolvedValue({
      schemaVersion: '1.0.0',
      supported: true,
      siteId: 'site',
      cameraId: 'camera',
      state: 'ACTIVE',
    }),
    start: vi.fn().mockResolvedValue({
      leaseExpiresAt: new Date(Date.now() + 15_000).toISOString(),
      leaseId: 'lease-proactive',
      recommendedIntervalMs: captureIntervalMs,
      maxWidth: 640,
      maxHeight: 480,
      maxFrameBytes: 100_000,
    }),
    uploadFrame: vi.fn().mockImplementation(async (_api, _tok, _site, _cam, frame) => ({
      sequence: frame.sequence,
      acceptedAt: new Date(Date.now()).toISOString(),
    })),
    openContinuousStream: opts.reauthSpy ? vi.fn().mockResolvedValue(wsSession) : undefined,
    stop: vi.fn().mockResolvedValue({ state: 'STOPPED' }),
  };
  const encoder = vi.fn().mockResolvedValue({
    width: 640,
    height: 480,
    jpegBytes: new Uint8Array([255, 216, 255]),
  });
  const onRevoked = vi.fn();
  const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const staticSnap = {
    token: opts.initialToken,
    response: null,
    epoch: 0,
    expired: false,
    logoutUnconfirmed: false,
    passwordChanged: false,
  };
  const noopSubscribe = () => () => {};
  const getStaticSnap = () => staticSnap;

  function Shell({ authorizedSiteIds = ['site'] }: { authorizedSiteIds?: string[] }) {
    const snap = useSyncExternalStore(
      webSession ? webSession.subscribe : noopSubscribe,
      webSession ? webSession.getSnapshot : getStaticSnap,
    );
    return (
      <QueryClientProvider client={query}>
        <AuthContext.Provider
          value={{
            manager: webSession,
            epoch: snap.epoch,
            accessToken: snap.token,
            setAccessToken: (t) => webSession?.setAccessToken(t),
            isSessionExpired: snap.expired,
            triggerSessionExpired: onRevoked,
            dismissSessionExpired: () => webSession?.dismissExpired(),
          }}
        >
          <BrowserCameraCaptureProvider
            apiUrl="https://api.test"
            token={snap.token ?? ''}
            authorizedSiteIds={authorizedSiteIds}
            onRevoked={onRevoked}
            {...(!webSession
              ? { refreshAccessToken: refreshMock as (tok: string) => Promise<string> }
              : {})}
          >
            <CameraSourceSetupPanel
              apiUrl="https://api.test"
              token={snap.token ?? ''}
              siteId="site"
              camera={{ id: 'camera', name: 'Gate', status: 'ACTIVE' }}
              setupKey={[opts.setupKey]}
              canWrite
              onUnauthorized={vi.fn()}
              client={{ hosts: vi.fn().mockResolvedValue([]), probe: vi.fn() }}
              browserUplinkClient={client}
              browserUplinkFrameEncoder={encoder}
            />
          </BrowserCameraCaptureProvider>
        </AuthContext.Provider>
      </QueryClientProvider>
    );
  }

  const view = render(<Shell />);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(20);
  });
  return {
    view,
    Shell,
    webSession,
    makeLogin,
    client,
    wsCloseSpy,
    onRevoked,
    getTrack: () => track,
    resetMedia: () => {
      wsClosed = false;
      return resetMedia();
    },
    startUploading: async () => {
      const radio = screen.queryByRole('radio', { name: /this browser camera/i });
      if (radio) fireEvent.click(radio);
      fireEvent.click(screen.getByTestId('browser-uplink-start-btn'));
      await act(async () => {
        await vi.advanceTimersByTimeAsync(50);
      });
    },
  };
}

it('schedules proactive refresh 60s before server accessTokenExpiresAt ONLY while capture is uploading, renews capable WSS in-band, and cancels timers on stop/scope-loss/epoch-change/unmount', async () => {
  vi.useFakeTimers({ now: Date.parse('2026-12-07T12:00:00.000Z'), shouldAdvanceTime: false });
  try {
    const refreshMock = vi.fn();
    const reauthSpy = vi
      .fn<NonNullable<BrowserCameraContinuousStreamSession['reauth']>>()
      .mockResolvedValue(undefined);
    const h = await setupProactiveProviderHarness({
      initialToken: 'tok-1',
      initialExpiresAtIso: '2026-12-07T12:15:00.000Z',
      refreshMock,
      reauthSpy,
      setupKey: 'proactive-main',
    });
    refreshMock
      .mockResolvedValueOnce(h.makeLogin('tok-2', '2026-12-07T12:29:00.000Z'))
      .mockResolvedValueOnce(h.makeLogin('tok-3', '2026-12-07T12:44:00.000Z'));

    // Idle state: advancing 16m MUST NOT trigger any background refresh
    await act(async () => {
      await vi.advanceTimersByTimeAsync(16 * 60_000);
    });
    expect(refreshMock).not.toHaveBeenCalled();

    // Start active upload on fresh 15m TTL
    vi.setSystemTime(Date.parse('2026-12-07T12:00:00.000Z'));
    act(() => {
      h.webSession!.accept(h.makeLogin('tok-1', '2026-12-07T12:15:00.000Z'));
    });
    await h.startUploading();
    expect(h.client.openContinuousStream).toHaveBeenCalledTimes(1);

    // T-61s: not yet; cross T-60s (12:14:00Z): fires once -> tok-2 -> in-band reauth on same socket & lease
    await act(async () => {
      await vi.advanceTimersByTimeAsync(13 * 60_000 + 58_000);
    });
    expect(refreshMock).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2_000);
    });
    expect(h.webSession!.getSnapshot().token).toBe('tok-2');
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(refreshMock).toHaveBeenCalledTimes(1);
    expect(reauthSpy).toHaveBeenCalledTimes(1);
    expect(reauthSpy.mock.calls[0]?.[0]).toBe('tok-2');
    expect(h.wsCloseSpy).not.toHaveBeenCalled();
    expect(h.client.openContinuousStream).toHaveBeenCalledTimes(1);
    expect(h.client.uploadFrame).not.toHaveBeenCalled();

    // Second cycle (expiresAt 12:29:00Z -> fires at 12:28:00Z)
    await act(async () => {
      await vi.advanceTimersByTimeAsync(14 * 60_000);
    });
    expect(refreshMock).toHaveBeenCalledTimes(2);
    expect(reauthSpy).toHaveBeenCalledTimes(2);
    expect(reauthSpy.mock.calls[1]?.[0]).toBe('tok-3');

    // Cancel #1: Stop button cancels timer
    fireEvent.click(screen.getByRole('button', { name: 'Stop browser camera' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15 * 60_000);
    });
    expect(refreshMock).toHaveBeenCalledTimes(2);

    // Cancel #2: Site scope revocation cancels timer
    h.resetMedia();
    vi.setSystemTime(Date.parse('2026-12-07T12:45:00.000Z'));
    act(() => {
      h.webSession!.accept(h.makeLogin('tok-scope', '2026-12-07T13:00:00.000Z'));
    });
    await h.startUploading();
    h.view.rerender(<h.Shell authorizedSiteIds={[]} />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15 * 60_000);
    });
    expect(refreshMock).toHaveBeenCalledTimes(2);

    // Cancel #3: Account/epoch switch cancels timer
    h.view.rerender(<h.Shell authorizedSiteIds={['site']} />);
    h.resetMedia();
    vi.setSystemTime(Date.parse('2026-12-07T13:00:00.000Z'));
    act(() => {
      h.webSession!.accept(h.makeLogin('tok-acct', '2026-12-07T13:15:00.000Z'));
    });
    await h.startUploading();
    act(() => {
      h.webSession!.signOutLocally();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15 * 60_000);
    });
    expect(refreshMock).toHaveBeenCalledTimes(2);

    // Cancel #4: Unmount cancels timer
    h.resetMedia();
    vi.setSystemTime(Date.parse('2026-12-07T13:15:00.000Z'));
    act(() => {
      h.webSession!.accept(h.makeLogin('tok-unmount', '2026-12-07T13:30:00.000Z'));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20);
    });
    await h.startUploading();
    h.view.unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15 * 60_000);
    });
    expect(refreshMock).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

it.each(['recover', 401, 403, 'bounded', 'no-expiry'] as const)(
  'keeps proactive refresh bounded and fail-closed for %s',
  async (scenario) => {
    vi.useFakeTimers({ now: Date.parse('2026-12-07T14:00:00.000Z'), shouldAdvanceTime: false });
    try {
      // (a) Transient 503 + network retries at +5s, +10s recover before expiry without revoking
      if (scenario === 'recover') {
        const refreshMock = vi.fn();
        const reauthSpy = vi
          .fn<NonNullable<BrowserCameraContinuousStreamSession['reauth']>>()
          .mockResolvedValue(undefined);
        const h = await setupProactiveProviderHarness({
          initialToken: 'tok-1',
          initialExpiresAtIso: '2026-12-07T14:15:00.000Z',
          refreshMock,
          reauthSpy,
          setupKey: 'retry-recover',
        });
        refreshMock
          .mockRejectedValueOnce(new ApiError('http', 'Unavailable', 503))
          .mockRejectedValueOnce(new ApiError('network', 'Offline'))
          .mockResolvedValueOnce(h.makeLogin('tok-recovered', '2026-12-07T14:30:00.000Z'));
        await h.startUploading();

        await act(async () => {
          await vi.advanceTimersByTimeAsync(14 * 60_000);
        });
        expect(refreshMock).toHaveBeenCalledTimes(1);
        expect(h.onRevoked).not.toHaveBeenCalled();

        await act(async () => {
          await vi.advanceTimersByTimeAsync(5_000);
        });
        expect(refreshMock).toHaveBeenCalledTimes(2);
        expect(h.onRevoked).not.toHaveBeenCalled();

        await act(async () => {
          await vi.advanceTimersByTimeAsync(10_000);
        });
        expect(h.webSession!.getSnapshot().token).toBe('tok-recovered');
        await act(async () => {
          await Promise.resolve();
          await Promise.resolve();
          await vi.advanceTimersByTimeAsync(50);
        });
        expect(refreshMock).toHaveBeenCalledTimes(3);
        expect(reauthSpy).toHaveBeenCalledWith('tok-recovered', expect.any(AbortSignal));
        expect(h.onRevoked).not.toHaveBeenCalled();
        expect(h.getTrack().stop).not.toHaveBeenCalled();
        h.view.unmount();
      }

      // (b) Terminal 401/403 from proactive refresh fails closed via onRevoked
      if (scenario === 401 || scenario === 403) {
        const status = scenario;
        vi.setSystemTime(Date.parse('2026-12-07T15:00:00.000Z'));
        const refreshMock = vi.fn().mockRejectedValue(new ApiError('http', 'Revoked', status));
        const h = await setupProactiveProviderHarness({
          initialToken: 'tok-term',
          initialExpiresAtIso: '2026-12-07T15:15:00.000Z',
          refreshMock,
          setupKey: `term-${status}`,
        });
        await h.startUploading();
        await act(async () => {
          await vi.advanceTimersByTimeAsync(14 * 60_000);
        });
        expect(refreshMock).toHaveBeenCalledTimes(1);
        expect(h.onRevoked).toHaveBeenCalledTimes(1);
        expect(h.getTrack().stop).toHaveBeenCalledTimes(1);
        h.view.unmount();
      }

      // (c) Persistent 503 retries are bounded (1 + 3 retries = 4 total) without premature revoke
      if (scenario === 'bounded') {
        vi.setSystemTime(Date.parse('2026-12-07T16:00:00.000Z'));
        const refreshMock = vi.fn().mockRejectedValue(new ApiError('http', 'Persistent 503', 503));
        const h = await setupProactiveProviderHarness({
          initialToken: 'tok-bound',
          initialExpiresAtIso: '2026-12-07T16:15:00.000Z',
          refreshMock,
          setupKey: 'bounded-503',
        });
        await h.startUploading();
        await act(async () => {
          await vi.advanceTimersByTimeAsync(20 * 60_000);
        });
        expect(refreshMock).toHaveBeenCalledTimes(4);
        expect(h.onRevoked).not.toHaveBeenCalled();
        h.view.unmount();
      }

      // (d) Missing accessTokenExpiresAt runs 0 proactive timers (reactive recovery retained)
      if (scenario === 'no-expiry') {
        vi.setSystemTime(Date.parse('2026-12-07T17:00:00.000Z'));
        const propRefresh = vi.fn().mockResolvedValue('tok-unused');
        const h = await setupProactiveProviderHarness({
          initialToken: 'tok-raw',
          useWebSession: false,
          refreshMock: propRefresh,
          setupKey: 'no-expiry',
        });
        await h.startUploading();
        await act(async () => {
          await vi.advanceTimersByTimeAsync(20 * 60_000);
        });
        expect(propRefresh).not.toHaveBeenCalled();
        h.view.unmount();
      }
    } finally {
      vi.useRealTimers();
    }
  },
);

it('preserves the webcam tab caveat on the persistent capture bar and distinguishes stalled server acknowledgements from active upload (EN/VI)', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: false });
  try {
    await i18n.changeLanguage('en');
    const track = {
      stop: vi.fn(),
      getSettings: () => ({ deviceId: 'usb' }),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    };
    const stream = { getTracks: () => [track], getVideoTracks: () => [track] };
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue();
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockImplementation(() => {});
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: {
        getUserMedia: vi.fn().mockResolvedValue(stream),
        enumerateDevices: vi
          .fn()
          .mockResolvedValue([{ kind: 'videoinput', deviceId: 'usb', label: 'USB camera' }]),
      },
    });
    let allowUploads = true;
    const client = {
      status: vi.fn().mockImplementation(async (_api, _token, siteId, cameraId) => ({
        schemaVersion: '1.0.0',
        supported: true,
        siteId,
        cameraId,
        state: 'IDLE',
      })),
      start: vi.fn().mockResolvedValue({
        leaseExpiresAt: new Date(Date.now() + 60_000).toISOString(),
        leaseId: 'lease-stall',
        recommendedIntervalMs: 500,
        maxWidth: 640,
        maxHeight: 480,
        maxFrameBytes: 100000,
      }),
      uploadFrame: vi.fn().mockImplementation(async (_api, _token, _site, _camera, frame) => {
        if (!allowUploads) {
          throw new BrowserCameraUplinkError(503, 'HTTP_ERROR', 'Upstream stalled');
        }
        return {
          sequence: frame.sequence,
          acceptedAt: new Date().toISOString(),
        };
      }),
      stop: vi.fn().mockResolvedValue({}),
    };
    const encoder = vi.fn().mockResolvedValue({
      width: 640,
      height: 480,
      jpegBytes: new Uint8Array([255, 216, 255]),
    });
    const query = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    const view = render(
      <QueryClientProvider client={query}>
        <MemoryRouter initialEntries={['/setup']}>
          <BrowserCameraCaptureProvider
            apiUrl="https://api.test"
            token="token"
            authorizedSiteIds={['site']}
            onRevoked={vi.fn()}
          >
            <Link to="/ppe">PPE</Link>
            <Routes>
              <Route
                path="/setup"
                element={
                  <CameraSourceSetupPanel
                    apiUrl="https://api.test"
                    token="token"
                    siteId="site"
                    camera={{ id: 'camera', name: 'Gate Cam', status: 'ACTIVE' }}
                    setupKey={['stall-banner-test']}
                    canWrite
                    onUnauthorized={vi.fn()}
                    client={{ hosts: vi.fn().mockResolvedValue([]), probe: vi.fn() }}
                    browserUplinkClient={client}
                    browserUplinkFrameEncoder={encoder}
                  />
                }
              />
              <Route path="/ppe" element={<p>Monitoring</p>} />
            </Routes>
          </BrowserCameraCaptureProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await act(async () => {
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(50);
    });
    fireEvent.click(screen.getByRole('radio', { name: /this browser camera/i }));
    await act(async () => {
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(50);
    });
    fireEvent.click(screen.getByTestId('browser-uplink-start-btn'));
    await act(async () => {
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(600);
    });

    // Leave setup tab -> persistent bar preserves webcam tab caveat & source-vs-AI separation
    fireEvent.click(screen.getByRole('link', { name: 'PPE' }));
    const bar = screen.getByTestId('browser-capture-ongoing');
    expect(bar.getAttribute('role')).toBe('status');
    expect(bar.getAttribute('data-capture-state')).toBe('uploading');
    // A live region should announce state changes, not each frame counter update.
    expect(bar.querySelector('[aria-hidden="true"][data-upload-count]')?.textContent).toMatch(
      /\d+/,
    );
    expect(bar.textContent).toContain('Gate Cam');
    expect(bar.textContent).toMatch(/Keep this tab open/i);
    expect(bar.textContent).toMatch(/AI.*separately|separate/i);
    expect(screen.getByRole('button', { name: 'Stop browser camera' }).className).toContain(
      'min-h-11',
    );

    await act(async () => {
      await i18n.changeLanguage('vi');
    });
    expect(bar.textContent).toMatch(/Giữ tab này mở/i);
    expect(bar.textContent).not.toMatch(/\bworker\b|\bBackend\b|\bv2\b/i);
    await act(async () => {
      await i18n.changeLanguage('en');
    });

    // Stall server acknowledgements > 10s -> bar switches to amber alert state while keeping webcam tab caveat
    allowUploads = false;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(11_000);
    });
    expect(bar.getAttribute('data-capture-state')).toBe('stalled');
    expect(bar.querySelector('[data-upload-count]')).toBeNull();
    expect(bar.getAttribute('role')).toBe('alert');
    expect(bar.className).toContain('bg-amber-50');
    expect(bar.textContent).toMatch(/fallback paused|AI/i);
    expect(bar.textContent).toMatch(/keep this tab open/i);

    await act(async () => {
      await i18n.changeLanguage('vi');
    });
    expect(bar.textContent).toMatch(/Giữ tab này mở/i);
    expect(bar.textContent).toMatch(/AI/i);
    expect(bar.textContent).not.toMatch(/\bworker\b|\bBackend\b|\bv2\b/i);

    view.unmount();
  } finally {
    vi.useRealTimers();
  }
});
