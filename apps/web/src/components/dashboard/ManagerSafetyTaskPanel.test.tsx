// @vitest-environment jsdom
import { StrictMode } from 'react';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, SmartSiteManagementClient, type CameraResponse } from '@smartsite/api-client';
import i18n from '../../i18n';
import { ManagerSafetyTaskPanel } from './ManagerSafetyTaskPanel';

interface MockSessionState {
  accessToken: string | null;
  user: {
    id: string;
    isActive?: boolean;
    mustChangePassword?: boolean;
    roleAssignments: {
      role: 'SITE_MANAGER' | 'SAFETY_OFFICER' | 'WORKER';
      siteId: string | null;
    }[];
  } | null;
}

const sessionState: MockSessionState = {
  accessToken: 'manager-token-1',
  user: {
    id: 'manager-1',
    isActive: true,
    mustChangePassword: false,
    roleAssignments: [
      { role: 'SITE_MANAGER', siteId: 'site-a' },
      { role: 'SITE_MANAGER', siteId: 'site-b' },
    ],
  },
};

vi.mock('../../features/auth/auth-session', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../features/auth/auth-session')>()),
  useAuth: () => ({ accessToken: sessionState.accessToken }),
  useCurrentUser: () => ({ data: sessionState.user }),
}));

function makeCamera(overrides: Partial<CameraResponse> = {}): CameraResponse {
  return {
    type: 'ZONE' as const,
    gateId: null,
    id: 'cam-1',
    siteId: 'site-a',
    externalId: 'rtsp-cam-01',
    code: 'CAM-01',
    name: 'North Gate Camera',
    status: 'ACTIVE',
    configurationVersion: 2,
    createdAt: '2026-11-01T00:00:00Z',
    ...overrides,
  };
}

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function LocationProbe() {
  const location = useLocation();
  return <output data-testid="router-location">{`${location.pathname}${location.search}`}</output>;
}

function renderPanelWithRouter(props: { siteId: string; siteName?: string }) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/dashboard']}>
        <Routes>
          <Route
            path="/dashboard"
            element={
              <ManagerSafetyTaskPanel
                apiUrl="https://api.example.test"
                siteId={props.siteId}
                siteName={props.siteName}
              />
            }
          />
          <Route path="/incidents" element={<LocationProbe />} />
          <Route path="/camera-setup" element={<LocationProbe />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { ...view, queryClient };
}

beforeEach(async () => {
  vi.stubEnv('VITE_SMARTSITE_ENABLE_C02_IDENTIFICATION', 'true');
  await i18n.changeLanguage('en');
  sessionState.accessToken = 'manager-token-1';
  sessionState.user = {
    id: 'manager-1',
    isActive: true,
    mustChangePassword: false,
    roleAssignments: [
      { role: 'SITE_MANAGER', siteId: 'site-a' },
      { role: 'SITE_MANAGER', siteId: 'site-b' },
    ],
  };
});

afterEach(async () => {
  cleanup();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await i18n.changeLanguage('en');
});

describe('ManagerSafetyTaskPanel', () => {
  it('shows scoped camera setup and never loads the removed identification queue', async () => {
    const requests = vi.spyOn(
      SmartSiteManagementClient.prototype,
      'listSafetyIdentificationRequests',
    );
    const cameras = vi.spyOn(SmartSiteManagementClient.prototype, 'listCameras').mockResolvedValue({
      items: [makeCamera()],
      total: 1,
    });
    const { queryClient } = renderPanelWithRouter({ siteId: 'site-a', siteName: 'Site Alpha' });
    await screen.findByText('1 configured camera');
    expect(cameras).toHaveBeenCalledWith(
      'manager-token-1',
      'site-a',
      { offset: 0, limit: 20 },
      expect.anything(),
    );
    expect(requests).not.toHaveBeenCalled();
    expect(screen.queryByRole('link', { name: /identification/i })).toBeNull();
    await userEvent.setup().click(screen.getByRole('link', { name: 'Open Camera & Zone Setup' }));
    expect(screen.getByTestId('router-location').textContent).toBe('/camera-setup?siteId=site-a');
    queryClient.clear();
  });

  it('offers setup for an empty site and fails closed for an unassigned site', async () => {
    const cameras = vi
      .spyOn(SmartSiteManagementClient.prototype, 'listCameras')
      .mockResolvedValue({ items: [], total: 0 });
    const unassigned = renderPanelWithRouter({ siteId: 'foreign' });
    expect(cameras).not.toHaveBeenCalled();
    unassigned.unmount();
    unassigned.queryClient.clear();
    const { queryClient } = renderPanelWithRouter({ siteId: 'site-a' });
    await screen.findByText(/No cameras are registered for this site yet/i);
    expect(screen.getByRole('link', { name: 'Set up site cameras' }).getAttribute('href')).toBe(
      '/camera-setup?siteId=site-a',
    );
    queryClient.clear();
  });

  it('clears the old site request on scope changes and ignores its late response', async () => {
    const stale = createDeferred<{ items: CameraResponse[]; total: number }>();
    let oldSignal: AbortSignal | undefined;
    vi.spyOn(SmartSiteManagementClient.prototype, 'listCameras').mockImplementation(
      (_token, siteId, _page, options) => {
        if (siteId === 'site-a') {
          oldSignal = options?.signal;
          return stale.promise;
        }
        return Promise.resolve({ items: [], total: 0 });
      },
    );
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const tree = (siteId: string) => (
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <ManagerSafetyTaskPanel apiUrl="https://api.example.test" siteId={siteId} />
        </MemoryRouter>
      </QueryClientProvider>
    );
    const view = render(tree('site-a'));
    await waitFor(() => expect(oldSignal).toBeTruthy());
    view.rerender(tree('site-b'));
    await screen.findByText(/No cameras are registered for this site yet/i);
    expect(oldSignal?.aborted).toBe(true);
    await act(async () => {
      stale.resolve({ items: [makeCamera()], total: 9 });
    });
    expect(screen.queryByText('9 configured cameras')).toBeNull();
    expect(screen.getByRole('link', { name: 'Set up site cameras' }).getAttribute('href')).toBe(
      '/camera-setup?siteId=site-b',
    );
    queryClient.clear();
  });

  it('keeps Vietnamese camera errors distinct from an empty site and supports retry', async () => {
    await i18n.changeLanguage('vi');
    vi.spyOn(SmartSiteManagementClient.prototype, 'listCameras')
      .mockRejectedValueOnce(new ApiError('http', 'Unavailable', 502))
      .mockResolvedValueOnce({ items: [], total: 0 });
    const { queryClient } = renderPanelWithRouter({ siteId: 'site-a' });
    const region = await screen.findByRole('region', { name: 'Tác vụ vận hành công trường' });
    await within(region).findByText('Không thể kiểm tra thiết lập camera');
    expect(within(region).queryByText(/Chưa có camera nào được đăng ký/)).toBeNull();
    await userEvent
      .setup()
      .click(within(region).getByRole('button', { name: 'Thử lại kiểm tra camera' }));
    await within(region).findByText(/Chưa có camera nào được đăng ký/);
    queryClient.clear();
  });

  it('retains camera loading through StrictMode replay', async () => {
    vi.spyOn(SmartSiteManagementClient.prototype, 'listCameras').mockResolvedValue({
      items: [makeCamera()],
      total: 1,
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <StrictMode>
        <QueryClientProvider client={queryClient}>
          <ManagerSafetyTaskPanel apiUrl="https://api.example.test" siteId="site-a" />
        </QueryClientProvider>
      </StrictMode>,
    );
    await screen.findByText('1 configured camera');
    queryClient.clear();
  });
});
