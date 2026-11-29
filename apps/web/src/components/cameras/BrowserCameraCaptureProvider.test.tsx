// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Link, Route, Routes } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { CameraSourceSetupPanel } from './CameraSourceSetupPanel';
import i18n from '../../i18n';
import { BrowserCameraCaptureProvider } from './BrowserCameraCaptureProvider';
import { BrowserCameraUplinkError } from '@smartsite/api-client';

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
  'token-change',
  'upload-denied',
] as const)('ends an off-route capture on %s', async (reason) => {
  const { view, Shell, client, track, onRevoked, onPanelUnauthorized } = await startCapture();
  fireEvent.click(screen.getByRole('link', { name: 'PPE' }));
  if (reason === 'missing-site') view.rerender(<Shell authorizedSiteIds={[]} />);
  if (reason === 'cross-site') view.rerender(<Shell authorizedSiteIds={['other-site']} />);
  if (reason === 'token-change') view.rerender(<Shell token="refreshed-token" />);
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
