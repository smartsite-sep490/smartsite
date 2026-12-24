// @vitest-environment jsdom
import React from 'react';
import { render, screen, cleanup } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { App } from './app';
vi.mock('./components/dashboard/DashboardView', () => ({
  DashboardView: () => <h1>Administrative dashboard</h1>,
}));
import type { RoleAssignmentResponse } from '@smartsite/contracts/management';

const accountState = vi.hoisted(() => ({
  signedIn: true,
  mustChangePassword: false,
  roleAssignments: [] as RoleAssignmentResponse[],
}));

vi.mock('@smartsite/api-client', async () => {
  const actual =
    await vi.importActual<typeof import('@smartsite/api-client')>('@smartsite/api-client');
  return {
    ...actual,
    getBackendHealth: vi.fn().mockResolvedValue({ status: 'ok', service: 'smartsite-backend' }),
  };
});

vi.mock('./features/auth/auth-session', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./features/auth/auth-session')>()),
  useAuth: () => ({
    accessToken: accountState.signedIn ? 'test-token' : null,
    isSessionExpired: false,
    dismissSessionExpired: vi.fn(),
  }),
  useRestoreSession: () => ({ isLoading: false }),
  useLogout: () => ({ mutate: vi.fn() }),
  useCurrentUser: () => ({
    data: {
      roleAssignments: accountState.roleAssignments,
      mustChangePassword: accountState.mustChangePassword,
    },
  }),
  SessionExpiredModal: () => null,
}));

vi.mock('./features/auth/LoginScreen', () => ({
  LoginScreen: () => <h1>Login</h1>,
}));

vi.mock('./features/auth/ChangePasswordScreen', () => ({
  ChangePasswordScreen: () => <h1>Change your temporary password</h1>,
}));

vi.mock('./components/access/AccessControlView', () => ({
  AccessControlView: ({ section }: { section?: string }) => (
    <h1>{section === 'zone-permissions' ? 'Zone Permissions section' : 'Security site access'}</h1>
  ),
}));

vi.mock('./components/landing/LandingPage', () => ({
  LandingPage: ({ onEnterApp }: { onEnterApp: (tab?: string) => void }) => (
    <div>
      <h1>Landing Page</h1>
      <button onClick={() => onEnterApp('zones')}>Enter Zones</button>
      <button onClick={() => onEnterApp('incidents')}>Enter Incidents Direct</button>
    </div>
  ),
}));

vi.mock('./components/ppe/PpeMonitorWorkspace', () => ({
  PpeMonitorWorkspace: () => <h2>PPE Monitoring</h2>,
}));

vi.mock('./components/cameras/CameraSetupRoute', () => ({
  CameraSetupRoute: () => <h2>Camera setup workspace</h2>,
}));

vi.mock('./components/zones/RestrictedZoneView', () => ({
  RestrictedZoneView: ({
    onNavigate,
    linkedSiteId,
    linkedCameraId,
  }: {
    onNavigate?: (tab: string, context: unknown) => void;
    linkedSiteId?: string;
    linkedCameraId?: string;
  }) => (
    <div>
      <h2>Restricted Zones</h2>
      <output>{[linkedSiteId, linkedCameraId].filter(Boolean).join('/')}</output>
      <button onClick={() => onNavigate?.('incidents', { alertType: 'RESTRICTED_ZONE_INTRUSION' })}>
        Navigate with Zone context
      </button>
    </div>
  ),
}));

vi.mock('./components/alerts/SafetyAlertsView', () => ({
  SafetyAlertsView: ({
    initialType,
    initialSiteId,
    initialAlertId,
  }: {
    initialType?: string;
    initialSiteId?: string;
    initialAlertId?: string;
  }) => {
    const type = initialType ?? 'ALL';
    const site = initialSiteId ?? '';
    const alert = initialAlertId ?? '';
    return (
      <div>
        <h2>Safety Alerts Queue</h2>
        <span data-testid="initial-type">{type}</span>
        <span data-testid="initial-site">{site}</span>
        <span data-testid="initial-alert">{alert}</span>
      </div>
    );
  },
}));

vi.mock('./components/layout/AppLayout', () => ({
  AppLayout: ({
    children,
    onSelectTab,
  }: {
    children: React.ReactNode;
    currentTab?: string;
    onSelectTab: (tab: string) => void;
  }) => (
    <div>
      <nav>
        <button onClick={() => onSelectTab('incidents')}>Sidebar Incidents</button>
        <button onClick={() => onSelectTab('ppe')}>Sidebar PPE</button>
      </nav>
      <main>{children}</main>
    </div>
  ),
}));

describe('App Navigation and Context Lifecycle', () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    accountState.signedIn = true;
    accountState.mustChangePassword = false;
    accountState.roleAssignments = [{ role: 'ADMIN', siteId: null }];
    queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false, gcTime: 0 },
      },
    });
  });

  it.each([
    ['SITE_MANAGER', 'site-alpha', '/zones', '/zones?siteId=site-alpha&cameraId=cam-2'],
    ['SAFETY_OFFICER', 'site-alpha', '/ppe', '/ppe?siteId=site-alpha&cameraId=cam-2'],
    ['SITE_MANAGER', 'site-beta', '/zones', '/dashboard'],
    ['SECURITY_OFFICER', 'site-alpha', '/ppe', '/access'],
    ['SITE_MANAGER', 'site-alpha', '/incidents', '/dashboard'],
  ] as const)(
    'resumes only a scoped monitor after login for %s at %s entering %s',
    async (role, siteId, path, expected) => {
      accountState.signedIn = false;
      accountState.roleAssignments = [{ role, siteId }];
      function LocationDisplay() {
        const { pathname, search } = useLocation();
        return <output data-testid="current-route">{pathname + search}</output>;
      }
      const view = () => (
        <MemoryRouter
          initialEntries={[
            path + '?siteId=site-alpha&cameraId=cam-2&action=edit&next=//example.com',
          ]}
        >
          <QueryClientProvider client={queryClient}>
            <App />
            <LocationDisplay />
          </QueryClientProvider>
        </MemoryRouter>
      );
      const { rerender } = render(view());
      expect(await screen.findByRole('heading', { name: 'Login' })).toBeTruthy();
      accountState.signedIn = true;
      rerender(view());
      expect(screen.getByTestId('current-route').textContent).toBe(expected);
    },
  );

  it.each(['/access', '/site-setup', '/schedule-setup', '/dashboard'])(
    'opens protected route %s without a forced password-change screen',
    async (path) => {
      accountState.mustChangePassword = true;
      render(
        <MemoryRouter initialEntries={[path]}>
          <QueryClientProvider client={queryClient}>
            <App />
          </QueryClientProvider>
        </MemoryRouter>,
      );
      expect(screen.queryByRole('heading', { name: 'Change your temporary password' })).toBeNull();
      expect(screen.getByRole('button', { name: 'Sidebar Incidents' })).not.toBeNull();
    },
  );

  afterEach(() => {
    cleanup();
    queryClient.clear();
    vi.restoreAllMocks();
  });

  it('opens a PPE notification URL at its exact Site and alert after reload', () => {
    accountState.roleAssignments = [{ role: 'SAFETY_OFFICER', siteId: 'site-ppe' }];
    render(
      <MemoryRouter initialEntries={['/incidents?siteId=site-ppe&alertId=alert-ppe&tab=alerts']}>
        <QueryClientProvider client={queryClient}>
          <App />
        </QueryClientProvider>
      </MemoryRouter>,
    );
    expect(screen.getByTestId('initial-site').textContent).toBe('site-ppe');
    expect(screen.getByTestId('initial-alert').textContent).toBe('alert-ppe');
  });

  it('opens another PPE notification on the same route instead of retaining the first alert', async () => {
    accountState.roleAssignments = [{ role: 'SAFETY_OFFICER', siteId: 'site-ppe' }];
    function NextNotification() {
      const navigate = useNavigate();
      return (
        <button
          onClick={() => navigate('/incidents?siteId=site-ppe&alertId=alert-second&tab=alerts')}
        >
          Next notification
        </button>
      );
    }
    render(
      <MemoryRouter initialEntries={['/incidents?siteId=site-ppe&alertId=alert-first&tab=alerts']}>
        <QueryClientProvider client={queryClient}>
          <App />
          <NextNotification />
        </QueryClientProvider>
      </MemoryRouter>,
    );
    expect(screen.getByTestId('initial-alert').textContent).toBe('alert-first');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Next notification' }));
    expect(screen.getByTestId('initial-alert').textContent).toBe('alert-second');
  });

  it.each([
    'SAFETY_OFFICER',
    'SITE_MANAGER',
    'CONTRACTOR_REPRESENTATIVE',
    'SECURITY_OFFICER',
    'WORKER',
    'ADMIN',
  ] as const)('allows a signed-in %s to choose the password form', (role) => {
    accountState.roleAssignments = [{ role, siteId: role === 'ADMIN' ? null : 'site-alpha' }];
    render(
      <MemoryRouter initialEntries={['/account/password']}>
        <QueryClientProvider client={queryClient}>
          <App />
        </QueryClientProvider>
      </MemoryRouter>,
    );
    expect(screen.getByRole('heading', { name: 'Change your temporary password' })).toBeTruthy();
  });

  it.each(['/login', '/dashboard'])(
    'opens main Safety operations for a Safety-only account entering %s',
    (path) => {
      accountState.roleAssignments = [{ role: 'SAFETY_OFFICER', siteId: 'site-alpha' }];
      render(
        <MemoryRouter initialEntries={[path]}>
          <QueryClientProvider client={queryClient}>
            <App />
          </QueryClientProvider>
        </MemoryRouter>,
      );
      expect(screen.getByRole('heading', { name: 'Safety Alerts Queue' })).toBeTruthy();
    },
  );

  it.each([
    '/login',
    '/dashboard',
    '/accounts',
    '/workforce',
    '/site-setup',
    '/camera-setup',
    '/schedule-setup',
    '/incidents',
    '/ppe',
    '/zones',
    '/live-monitoring',
    '/iot',
    '/progress',
  ])('keeps a Security-only account in its gate workspace when opening %s', async (path) => {
    accountState.roleAssignments = [{ role: 'SECURITY_OFFICER', siteId: 'site-alpha' }];
    render(
      <MemoryRouter initialEntries={[path]}>
        <QueryClientProvider client={queryClient}>
          <App />
        </QueryClientProvider>
      </MemoryRouter>,
    );
    expect(await screen.findByRole('heading', { name: 'Security site access' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'PPE Monitoring' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Safety Alerts Queue' })).toBeNull();
  });

  it('keeps Security access without granting Safety to a Security/Admin account', async () => {
    accountState.roleAssignments = [
      { role: 'SECURITY_OFFICER', siteId: 'site-alpha' },
      { role: 'ADMIN', siteId: null },
    ];
    render(
      <MemoryRouter initialEntries={['/ppe']}>
        <QueryClientProvider client={queryClient}>
          <App />
        </QueryClientProvider>
      </MemoryRouter>,
    );
    expect(await screen.findByRole('heading', { name: 'Administrative dashboard' })).toBeTruthy();
  });

  it.each(['ADMIN', 'SITE_MANAGER'] as const)('opens Camera Setup as %s', async (role) => {
    accountState.roleAssignments = [{ role, siteId: role === 'ADMIN' ? null : 'site-alpha' }];
    render(
      <MemoryRouter initialEntries={['/camera-setup']}>
        <QueryClientProvider client={queryClient}>
          <App />
        </QueryClientProvider>
      </MemoryRouter>,
    );
    expect(
      await screen.findByRole('heading', {
        name: role === 'ADMIN' ? 'Administrative dashboard' : 'Camera setup workspace',
      }),
    ).toBeTruthy();
  });

  it('redirects a Safety-only account away from Camera Setup', () => {
    accountState.roleAssignments = [{ role: 'SAFETY_OFFICER', siteId: 'site-alpha' }];
    render(
      <MemoryRouter initialEntries={['/camera-setup']}>
        <QueryClientProvider client={queryClient}>
          <App />
        </QueryClientProvider>
      </MemoryRouter>,
    );
    expect(screen.queryByRole('heading', { name: 'Camera setup workspace' })).toBeNull();
    expect(screen.getByRole('heading', { name: 'Safety Alerts Queue' })).toBeTruthy();
  });

  it('forwards the linked Site and camera to Restricted Zones', async () => {
    accountState.roleAssignments = [{ role: 'SAFETY_OFFICER', siteId: 'site-alpha' }];
    render(
      <MemoryRouter initialEntries={['/zones?siteId=site-alpha&cameraId=cam-2']}>
        <QueryClientProvider client={queryClient}>
          <App />
        </QueryClientProvider>
      </MemoryRouter>,
    );
    expect(await screen.findByText('site-alpha/cam-2')).toBeTruthy();
  });

  it('sets initialType when navigated with context, and clears it when navigating via sidebar without context', async () => {
    accountState.roleAssignments = [{ role: 'SAFETY_OFFICER', siteId: 'site-alpha' }];
    const user = userEvent.setup();

    render(
      <MemoryRouter>
        <QueryClientProvider client={queryClient}>
          <App />
        </QueryClientProvider>
      </MemoryRouter>,
    );

    // 1. Enter app at Zones tab
    await user.click(screen.getByRole('button', { name: 'Enter Zones' }));
    expect(screen.getByRole('heading', { name: 'Restricted Zones' })).not.toBeNull();

    // 2. Navigate to incidents with Zone context
    await user.click(screen.getByRole('button', { name: 'Navigate with Zone context' }));
    expect(screen.getByRole('heading', { name: 'Safety Alerts Queue' })).not.toBeNull();
    expect(screen.getByTestId('initial-type').textContent).toBe('RESTRICTED_ZONE_INTRUSION');

    // 3. Switch back to PPE via sidebar
    await user.click(screen.getByRole('button', { name: 'Sidebar PPE' }));
    expect(await screen.findByRole('heading', { name: 'PPE Monitoring' })).not.toBeNull();

    // 4. Click sidebar incidents directly (no context) -> context MUST be cleared, defaulting to ALL
    await user.click(screen.getByRole('button', { name: 'Sidebar Incidents' }));
    expect(screen.getByRole('heading', { name: 'Safety Alerts Queue' })).not.toBeNull();
    expect(screen.getByTestId('initial-type').textContent).toBe('ALL');
  });

  it('clears PPE filter to ALL immediately when clicking Sidebar Incidents from filtered incidents view', async () => {
    accountState.roleAssignments = [{ role: 'SAFETY_OFFICER', siteId: 'site-alpha' }];
    const user = userEvent.setup();

    render(
      <MemoryRouter>
        <QueryClientProvider client={queryClient}>
          <App />
        </QueryClientProvider>
      </MemoryRouter>,
    );

    // 1. Enter app at Zones tab
    await user.click(screen.getByRole('button', { name: 'Enter Zones' }));

    // 2. Navigate from Zones to incidents with Zone context
    await user.click(screen.getByRole('button', { name: 'Navigate with Zone context' }));
    expect(screen.getByRole('heading', { name: 'Safety Alerts Queue' })).not.toBeNull();
    expect(screen.getByTestId('initial-type').textContent).toBe('RESTRICTED_ZONE_INTRUSION');

    // 3. Click sidebar incidents immediately (while already on incidents, without going back to PPE)
    await user.click(screen.getByRole('button', { name: 'Sidebar Incidents' }));
    expect(screen.getByRole('heading', { name: 'Safety Alerts Queue' })).not.toBeNull();
    expect(screen.getByTestId('initial-type').textContent).toBe('ALL');
  });

  it.each(['SITE_MANAGER', 'CONTRACTOR_REPRESENTATIVE', 'SAFETY_OFFICER'] as const)(
    'opens /zone-permissions for authorized role %s',
    async (role) => {
      accountState.roleAssignments = [{ role, siteId: 'site-alpha' }];
      render(
        <MemoryRouter initialEntries={['/zone-permissions?siteId=site-alpha']}>
          <QueryClientProvider client={queryClient}>
            <App />
          </QueryClientProvider>
        </MemoryRouter>,
      );
      expect(await screen.findByRole('heading', { name: 'Zone Permissions section' })).toBeTruthy();
    },
  );

  it('redirects Safety Officer deep-linking /access?tab=zone-permissions to /zone-permissions while blocking /access?tab=attendance', async () => {
    accountState.roleAssignments = [{ role: 'SAFETY_OFFICER', siteId: 'site-alpha' }];
    function LocationProbe() {
      const location = useLocation();
      return <output data-testid="route-loc">{location.pathname + location.search}</output>;
    }
    const { unmount } = render(
      <MemoryRouter
        initialEntries={['/access?tab=zone-permissions&siteId=site-alpha&workerId=w-1']}
      >
        <QueryClientProvider client={queryClient}>
          <App />
          <LocationProbe />
        </QueryClientProvider>
      </MemoryRouter>,
    );
    expect(await screen.findByRole('heading', { name: 'Zone Permissions section' })).toBeTruthy();
    expect(screen.getByTestId('route-loc').textContent).toBe(
      '/zone-permissions?siteId=site-alpha&workerId=w-1',
    );
    unmount();

    render(
      <MemoryRouter initialEntries={['/access?tab=attendance&siteId=site-alpha']}>
        <QueryClientProvider client={queryClient}>
          <App />
        </QueryClientProvider>
      </MemoryRouter>,
    );
    expect(screen.queryByRole('heading', { name: 'Zone Permissions section' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Security site access' })).toBeNull();
    expect(screen.getByRole('heading', { name: 'Safety Alerts Queue' })).toBeTruthy();
  });

  it('redirects Site Manager deep-linking /access?tab=zone-permissions to /zone-permissions preserving query params', async () => {
    accountState.roleAssignments = [{ role: 'SITE_MANAGER', siteId: 'site-alpha' }];
    function LocationProbe() {
      const location = useLocation();
      return <output data-testid="route-loc-sm">{location.pathname + location.search}</output>;
    }
    render(
      <MemoryRouter initialEntries={['/access?tab=zone-permissions&siteId=site-alpha']}>
        <QueryClientProvider client={queryClient}>
          <App />
          <LocationProbe />
        </QueryClientProvider>
      </MemoryRouter>,
    );
    expect(await screen.findByRole('heading', { name: 'Zone Permissions section' })).toBeTruthy();
    expect(screen.getByTestId('route-loc-sm').textContent).toBe(
      '/zone-permissions?siteId=site-alpha',
    );
  });

  it.each([
    ['ADMIN', null],
    ['SECURITY_OFFICER', 'site-alpha'],
    ['WORKER', 'site-alpha'],
  ] as const)('blocks /zone-permissions for unauthorized role %s', async (role, siteId) => {
    accountState.roleAssignments = [{ role, siteId }];
    render(
      <MemoryRouter initialEntries={['/zone-permissions?siteId=site-alpha']}>
        <QueryClientProvider client={queryClient}>
          <App />
        </QueryClientProvider>
      </MemoryRouter>,
    );
    expect(screen.queryByRole('heading', { name: 'Zone Permissions section' })).toBeNull();
  });
});
