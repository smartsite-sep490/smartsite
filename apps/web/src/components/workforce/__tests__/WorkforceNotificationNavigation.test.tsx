// @vitest-environment jsdom
import React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  SmartSiteManagementClient,
  type AccountResponse,
  type ShiftSwapRequestResponse,
} from '@smartsite/api-client';
import { WorkforceView } from '../components/WorkforceView';
import { toast } from '../../ui/toast-manager';

let user: Pick<AccountResponse, 'id' | 'roleAssignments' | 'mustChangePassword'>;
vi.mock('../../../features/auth/auth-session', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../features/auth/auth-session')>()),
  useAuth: () => ({ accessToken: 'synthetic-token' }),
  useCurrentUser: () => ({ data: user, isLoading: false, isError: false }),
}));
const request: ShiftSwapRequestResponse = {
  id: 'older-request',
  siteId: 'site-2',
  requesterWorkerId: 'worker-a',
  coworkerWorkerId: 'worker-b',
  requesterWorkerScheduleId: 'schedule-a',
  coworkerWorkerScheduleId: 'schedule-b',
  requesterShiftId: 'morning',
  coworkerShiftId: 'evening',
  expectedScheduleVersionId: 'version-1',
  status: 'APPLIED',
  requestedByUserId: 'user-a',
  reason: 'Synthetic request outside first page',
  coworkerConfirmedAt: '2030-01-01T00:00:00Z',
  reviewedByUserId: 'rep-1',
  reviewedAt: '2030-01-01T01:00:00Z',
  reviewReason: null,
  appliedAt: '2030-01-01T01:00:00Z',
  createdAt: '2029-12-01T00:00:00Z',
};
let client: QueryClient;
function mount(
  tab: 'schedule' | 'review',
  view: string,
  targetRequest = request,
  workDate?: string,
) {
  for (const method of [
    'listShifts',
    'listCoworkers',
    'listWorkerSchedules',
    'listShiftChangeRequests',
    'listShiftSwapRequests',
  ] as const) {
    vi.spyOn(SmartSiteManagementClient.prototype, method).mockResolvedValue({
      items: [],
      total: 0,
    });
  }
  vi.spyOn(SmartSiteManagementClient.prototype, 'listWorkers').mockResolvedValue({
    items: [
      {
        id: 'worker-b',
        userId: 'user-b',
        siteId: 'site-2',
        contractorId: 'contractor-1',
        displayName: 'Synthetic Worker B',
        externalId: 'B',
        isActive: true,
        createdAt: '2020-01-01T00:00:00Z',
      },
    ],
    total: 1,
  });
  vi.spyOn(SmartSiteManagementClient.prototype, 'getShiftSwapRequest').mockResolvedValue(
    targetRequest,
  );
  vi.spyOn(SmartSiteManagementClient.prototype, 'listShiftRequests').mockResolvedValue({
    items: [],
    total: 0,
    pendingCount: 0,
    incomingCount: 0,
    pendingScheduleIds: [],
  });
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter
        initialEntries={[
          workDate
            ? `/workforce?siteId=site-2&tab=schedule&workDate=${workDate}`
            : `/workforce?siteId=site-2&tab=${tab}&view=${view}&requestType=SWAP&requestId=older-request`,
        ]}
      >
        <WorkforceView apiUrl="https://api.example.test" />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
afterEach(() => {
  cleanup();
  client?.clear();
  vi.restoreAllMocks();
});

describe('notification request navigation', () => {
  it('opens the affected date in My Schedule for a direct contractor change without loading a request', async () => {
    user = {
      id: 'user-b',
      mustChangePassword: false,
      roleAssignments: [{ role: 'WORKER', siteId: 'site-2' }],
    };
    mount('schedule', '', request, '2030-01-01');
    await waitFor(() =>
      expect(SmartSiteManagementClient.prototype.listWorkerSchedules).toHaveBeenCalledWith(
        'synthetic-token',
        'site-2',
        expect.objectContaining({ fromDate: '2030-01-01', toDate: '2030-01-01' }),
      ),
    );
    expect(SmartSiteManagementClient.prototype.getShiftSwapRequest).not.toHaveBeenCalled();
  });
  it('shows each worker team and scheduled date in contractor review for a notification outside the first page', async () => {
    user = {
      id: 'rep-1',
      mustChangePassword: false,
      roleAssignments: [{ role: 'CONTRACTOR_REPRESENTATIVE', siteId: 'site-2' }],
    };
    mount('review', 'pending', {
      ...request,
      status: 'PENDING_MANAGER',
      requesterTeamName: 'Painting Team',
      coworkerTeamName: 'Concrete Team',
      requesterWorkDate: '2030-02-12',
      coworkerWorkDate: '2030-02-13',
    });
    await screen.findByRole('button', { name: 'Approve Swap' });
    const requester = screen.getByText('Team: Painting Team').closest('.space-y-1')!;
    const coworker = screen.getByText('Team: Concrete Team').closest('.space-y-1')!;
    expect(requester.textContent).toContain('Worker (worker)');
    expect(requester.textContent).toContain('12/02/2030');
    expect(requester.textContent).toContain('Shift (mornin)');
    expect(coworker.textContent).toContain('Synthetic Worker B');
    expect(coworker.textContent).toContain('13/02/2030');
    expect(coworker.textContent).toContain('Shift (evenin)');
  });

  it('distinguishes an unassigned worker from unavailable team and date data', async () => {
    user = {
      id: 'rep-1',
      mustChangePassword: false,
      roleAssignments: [{ role: 'CONTRACTOR_REPRESENTATIVE', siteId: 'site-2' }],
    };
    mount('review', 'pending', { ...request, status: 'PENDING_MANAGER', requesterTeamName: null });
    await screen.findByRole('button', { name: 'Approve Swap' });
    expect(screen.getByText('Team: Unassigned')).toBeTruthy();
    expect(screen.getByText('Team: Unavailable')).toBeTruthy();
    expect(screen.getAllByText('Date unavailable')).toHaveLength(2);
  });

  it('does not announce approval when the Backend reports a conflicted swap', async () => {
    const notify = vi.spyOn(toast, 'add');
    user = {
      id: 'rep-1',
      mustChangePassword: false,
      roleAssignments: [{ role: 'CONTRACTOR_REPRESENTATIVE', siteId: 'site-2' }],
    };
    vi.spyOn(SmartSiteManagementClient.prototype, 'approveShiftSwapRequest').mockResolvedValue({
      ...request,
      status: 'CONFLICTED',
    });
    mount('review', 'pending', { ...request, status: 'PENDING_MANAGER' });
    fireEvent.click(await screen.findByRole('button', { name: 'Approve Swap' }, { timeout: 5000 }));
    await waitFor(() =>
      expect(notify).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'Shift Swap Could Not Be Applied',
          type: 'error',
        }),
      ),
    );
    expect(notify).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'success' }));
    expect(screen.queryByText('Shift Swap Could Not Be Applied')).toBeNull();
    expect(screen.queryByText('Shift Swap Approved')).toBeNull();
  });

  it('lets a Site Manager observe a pending swap without approval or rejection actions', async () => {
    user = {
      id: 'manager-1',
      mustChangePassword: false,
      roleAssignments: [{ role: 'SITE_MANAGER', siteId: 'site-2' }],
    };
    mount('review', 'pending', { ...request, status: 'PENDING_MANAGER' });
    await screen.findByText(/Synthetic request outside first page/);
    expect(screen.queryByRole('button', { name: 'Approve Swap' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reject' })).toBeNull();
  });

  it('does not use a representative role from another Site to approve the current Site', async () => {
    user = {
      id: 'manager-rep',
      mustChangePassword: false,
      roleAssignments: [
        { role: 'SITE_MANAGER', siteId: 'site-2' },
        { role: 'CONTRACTOR_REPRESENTATIVE', siteId: 'site-1' },
      ],
    };
    mount('review', 'pending', { ...request, status: 'PENDING_MANAGER' });
    await screen.findByText(/Synthetic request outside first page/);
    expect(screen.queryByRole('button', { name: 'Approve Swap' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reject' })).toBeNull();
  });

  it('opens the correct Site and shows an already-applied incoming swap in worker history', async () => {
    user = {
      id: 'user-b',
      mustChangePassword: false,
      roleAssignments: [
        { role: 'WORKER', siteId: 'site-1' },
        { role: 'WORKER', siteId: 'site-2' },
      ],
    };
    mount('schedule', 'coworker');
    expect(await screen.findByText(/Synthetic request outside first page/)).toBeTruthy();
    await waitFor(() => expect(screen.getByText('Shift Swap')).toBeTruthy());
    expect(SmartSiteManagementClient.prototype.getShiftSwapRequest).toHaveBeenCalledWith(
      'synthetic-token',
      'site-2',
      'older-request',
    );
    expect(screen.queryByText('Accept Swap')).toBeNull();
  });

  it('opens contractor history when a pending notification refers to a request already handled', async () => {
    user = {
      id: 'rep-1',
      mustChangePassword: false,
      roleAssignments: [{ role: 'CONTRACTOR_REPRESENTATIVE', siteId: 'site-2' }],
    };
    mount('review', 'pending');
    expect(screen.queryByText('Approve Swap')).toBeNull();
    expect(await screen.findByText('Applied')).toBeTruthy();
  });

  it('denies a notification link to an unassigned Site before requesting its details', async () => {
    user = {
      id: 'user-b',
      mustChangePassword: false,
      roleAssignments: [{ role: 'WORKER', siteId: 'site-1' }],
    };
    mount('schedule', 'coworker');
    expect(await screen.findByText('No access')).toBeTruthy();
    expect(SmartSiteManagementClient.prototype.getShiftSwapRequest).not.toHaveBeenCalled();
  });
});
