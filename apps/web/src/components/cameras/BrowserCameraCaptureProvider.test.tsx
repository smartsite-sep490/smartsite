// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Link, Route, Routes } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { CameraSourceSetupPanel } from './CameraSourceSetupPanel';
import i18n from '../../i18n';
import { BrowserCameraCaptureProvider } from './BrowserCameraCaptureProvider';
import {
  ApiError,
  BrowserCameraUplinkError,
  type SmartSiteManagementClient,
} from '@smartsite/api-client';
import { AuthContext } from '../../features/auth/auth-session';
import { WebSession } from '../../features/auth/web-session';

const originalMediaDevices = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');

afterEach(() => {
  cleanup();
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
