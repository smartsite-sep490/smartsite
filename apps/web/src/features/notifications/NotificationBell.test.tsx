// @vitest-environment jsdom
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  QueryClient,
  QueryClientProvider,
  focusManager,
  onlineManager,
} from '@tanstack/react-query';
import { MemoryRouter, useLocation } from 'react-router-dom';
import {
  SmartSiteManagementClient,
  ApiError,
  type UserNotificationResponse,
} from '@smartsite/api-client';
import { AuthContext } from '../auth/auth-session';
import { NotificationBell } from './NotificationBell';
import { formatNotificationDisplayMessage } from './notification-utils';
import i18n from '../../i18n';

const notification: UserNotificationResponse = {
  id: 'notification-1',
  event: 'SWAP_REQUESTED',
  siteId: 'site-2',
  siteName: 'Synthetic site',
  title: 'Coworker shift swap request',
  message: 'A coworker wants to swap shifts.',
  workDate: '2030-01-01',
  fromShiftName: 'Morning',
  toShiftName: 'Evening',
  createdAt: '2030-01-01T00:00:00Z',
  readAt: null,
  target: {
    siteId: 'site-2',
    requestType: 'SWAP',
    requestId: 'older-request',
    tab: 'schedule',
    view: 'coworker',
  },
};
const page = { items: [notification], total: 1, unreadCount: 1 };
let queryClient: QueryClient;
function Location() {
  const location = useLocation();
  return (
    <output data-testid="location">
      {location.pathname}
      {location.search}
    </output>
  );
}
function mount(
  userId = 'worker-1',
  onExpired = vi.fn(),
  ppeInboxSiteIds?: readonly string[],
  showApprovalToast = false,
) {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(bellTree(userId, onExpired, ppeInboxSiteIds, showApprovalToast));
}

function bellTree(
  userId: string,
  onExpired: () => void,
  ppeInboxSiteIds?: readonly string[],
  showApprovalToast = false,
  accessToken = 'synthetic-token',
) {
  return (
    <QueryClientProvider client={queryClient}>
      <AuthContext.Provider
        value={{
          accessToken,
          setAccessToken: vi.fn(),
          isSessionExpired: false,
          triggerSessionExpired: onExpired,
          dismissSessionExpired: vi.fn(),
        }}
      >
        <MemoryRouter>
          <NotificationBell
            key={userId}
            apiUrl="https://api.example.test"
            userId={userId}
            showApprovalToast={showApprovalToast}
            ppeInboxSiteIds={ppeInboxSiteIds}
          />
          <Location />
        </MemoryRouter>
      </AuthContext.Provider>
    </QueryClientProvider>
  );
}

beforeEach(() => {
  window.sessionStorage.clear();
  focusManager.setFocused(true);
  onlineManager.setOnline(true);
  vi.spyOn(SmartSiteManagementClient.prototype, 'listNotifications').mockResolvedValue(page);
  vi.spyOn(SmartSiteManagementClient.prototype, 'readNotification').mockResolvedValue({
    id: notification.id,
    readAt: '2030-01-01T01:00:00Z',
  });
  vi.spyOn(SmartSiteManagementClient.prototype, 'readAllNotifications').mockResolvedValue({
    updated: 1,
  });
  vi.spyOn(SmartSiteManagementClient.prototype, 'deleteReadNotifications').mockResolvedValue({
    deleted: 1,
  });
  vi.spyOn(SmartSiteManagementClient.prototype, 'deleteNotification').mockResolvedValue({
    id: notification.id,
  });
  if (!globalThis.ResizeObserver)
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
});
afterEach(async () => {
  cleanup();
  queryClient?.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
  focusManager.setFocused(undefined);
  await i18n.changeLanguage('en');
});

describe('durable Web notification bell', () => {
  it('shows an approved swap to the worker once and keeps it in the inbox', async () => {
    const list = vi.mocked(SmartSiteManagementClient.prototype.listNotifications);
    list.mockResolvedValueOnce({ items: [], total: 0, unreadCount: 0 });
    const approved: UserNotificationResponse = {
      ...notification,
      id: 'approved-swap-1',
      event: 'REQUEST_APPLIED',
      title: 'Shift request approved',
      message: 'The contractor approved the swap. The schedule has been updated.',
      target: {
        siteId: 'site-2',
        requestType: 'SWAP',
        requestId: 'older-request',
        tab: 'schedule',
        view: 'requests',
      },
    };
    const mounted = mount('worker-1', vi.fn(), undefined, true);
    await screen.findByRole('button', { name: 'Notifications, 0 unread' });
    list.mockResolvedValue({ items: [approved], total: 1, unreadCount: 1 });
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['notifications'] });
    });
    expect(await screen.findByRole('status', { name: 'Shift Swap Approved' })).toBeTruthy();
    expect(
      screen.getByText('The contractor approved the swap. The schedule has been updated.'),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss notification' }));
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['notifications'] });
    });
    expect(screen.queryByRole('status', { name: 'Shift Swap Approved' })).toBeNull();
    mounted.unmount();
    mount('worker-1', vi.fn(), undefined, true);
    await screen.findByRole('button', { name: 'Notifications, 1 unread' });
    expect(screen.queryByRole('status', { name: 'Shift Swap Approved' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Notifications, 1 unread' }));
    expect(screen.getByText('Shift request approved')).toBeTruthy();
  });

  it('does not show a worker approval toast in a contractor session', async () => {
    vi.mocked(SmartSiteManagementClient.prototype.listNotifications).mockResolvedValue({
      items: [
        {
          ...notification,
          event: 'REQUEST_APPLIED',
          target: {
            siteId: 'site-2',
            requestType: 'SWAP',
            requestId: 'older-request',
            tab: 'schedule',
            view: 'requests',
          },
        },
      ],
      total: 1,
      unreadCount: 1,
    });
    mount('contractor-1');
    await screen.findByRole('button', { name: 'Notifications, 1 unread' });
    expect(screen.queryByRole('status', { name: 'Shift Swap Approved' })).toBeNull();
  });

  it('scopes a single-site preview before pagination and suppresses mixed-site totals', async () => {
    const siteId = '11111111-1111-4111-8111-111111111111';
    const frame = {
      siteId,
      frameKey: 'event:33333333-3333-4333-8333-333333333333',
      cameraId: '44444444-4444-4444-8444-444444444444',
      siteName: 'Site A',
      cameraName: 'Camera A',
      capturedAt: '2030-01-01T00:00:00Z',
      unread: true,
      findingCount: 1,
      cases: [],
    };
    vi.mocked(SmartSiteManagementClient.prototype.listNotifications).mockResolvedValue({
      items: [],
      total: 0,
      unreadCount: 0,
    });
    const preview = vi
      .spyOn(SmartSiteManagementClient.prototype, 'listSafetyFrameInbox')
      .mockResolvedValue({
        total: 12,
        unreadCount: 12,
        items: [
          frame,
          {
            ...frame,
            siteId: '22222222-2222-4222-8222-222222222222',
            cameraName: 'Foreign camera',
          },
        ],
      });
    mount('officer-1', vi.fn(), [siteId, siteId]);
    const bell = await screen.findByRole('button', { name: /notifications/i });
    fireEvent.click(bell);
    await screen.findByTestId('notification-bell-ppe-frame');
    expect(screen.queryByText('Foreign camera')).toBeNull();
    expect(bell.getAttribute('aria-label')).not.toContain('12');
    expect(screen.queryByText('(12)')).toBeNull();
    expect(preview.mock.calls[0]?.[1]).toEqual({ siteId, limit: 3 });
  });

  it.each(['officer-1', 'officer-2'])(
    'ignores late PPE pages after scope changes to %s',
    async (nextUser) => {
      const siteA = '11111111-1111-4111-8111-111111111111';
      const siteB = '22222222-2222-4222-8222-222222222222';
      vi.mocked(SmartSiteManagementClient.prototype.listNotifications).mockResolvedValue({
        items: [],
        total: 0,
        unreadCount: 0,
      });
      type InboxPage = Awaited<ReturnType<SmartSiteManagementClient['listSafetyFrameInbox']>>;
      let deliver!: (page: InboxPage) => void;
      const delayed = new Promise<InboxPage>((resolve) => {
        deliver = resolve;
      });
      const preview = vi
        .spyOn(SmartSiteManagementClient.prototype, 'listSafetyFrameInbox')
        .mockReturnValueOnce(delayed)
        .mockResolvedValue({ items: [], total: 0, unreadCount: 0 });
      const mounted = mount('officer-1', vi.fn(), [siteA]);
      await waitFor(() => expect(preview).toHaveBeenCalledTimes(1));
      const oldSignal = preview.mock.calls[0]?.[2]?.signal;
      mounted.rerender(bellTree(nextUser, vi.fn(), [siteB]));
      await waitFor(() => expect(preview).toHaveBeenCalledTimes(2));
      expect(oldSignal?.aborted).toBe(true);
      expect(preview.mock.calls[1]?.[1]).toEqual({ siteId: siteB, limit: 3 });
      await act(async () => {
        deliver({
          items: [
            {
              siteId: siteA,
              frameKey: 'event:33333333-3333-4333-8333-333333333333',
              cameraId: '44444444-4444-4444-8444-444444444444',
              siteName: 'Previous site',
              cameraName: 'Previous camera',
              capturedAt: '2030-01-01T00:00:00Z',
              unread: true,
              findingCount: 1,
              cases: [],
            },
          ],
          total: 7,
          unreadCount: 7,
        });
        await delayed;
      });
      fireEvent.click(await screen.findByRole('button', { name: 'Notifications, 0 unread' }));
      await screen.findByRole('dialog');
      expect(screen.queryByTestId('notification-bell-ppe-frame')).toBeNull();
      expect(screen.queryByText(/Previous camera/)).toBeNull();
    },
  );

  it('keeps a multi-site officer preview paginated across assigned sites', async () => {
    vi.mocked(SmartSiteManagementClient.prototype.listNotifications).mockResolvedValue({
      items: [],
      total: 0,
      unreadCount: 0,
    });
    const preview = vi
      .spyOn(SmartSiteManagementClient.prototype, 'listSafetyFrameInbox')
      .mockResolvedValue({ total: 0, unreadCount: 0, items: [] });
    mount('officer-1', vi.fn(), [
      '11111111-1111-4111-8111-111111111111',
      '22222222-2222-4222-8222-222222222222',
    ]);
    await screen.findByRole('button', { name: /notifications.*0 unread/i });
    expect(preview.mock.calls[0]?.[1]).toEqual({ limit: 3 });
  });

  it.each(['open', 'focus', 'face-open', 'face-focus', 'face-poll', 'offline', 'face-offline'])(
    'hides withdrawn names on %s',
    async (mode) => {
      const siteId = '11111111-1111-4111-8111-111111111111';
      const source = {
        alertId: '22222222-2222-4222-8222-222222222222',
        eventId: '33333333-3333-4333-8333-333333333333',
        evidenceIndex: 0,
        personObservationIndex: 0,
      };
      const identity = {
        source,
        verificationMethod: 'MANUAL' as const,
        worker: {
          siteId,
          id: '55555555-5555-4555-8555-555555555555',
          displayName: 'Synthetic An',
          externalId: 'W01',
          isActive: true,
        },
      };
      type Page = Awaited<ReturnType<SmartSiteManagementClient['listSafetyFrameInbox']>>;
      const page = (active: boolean): Page => ({
        total: 1,
        unreadCount: 1,
        items: [
          {
            siteId,
            frameKey: 'event:' + source.eventId,
            cameraId: '44444444-4444-4444-8444-444444444444',
            siteName: 'Site A',
            cameraName: 'Camera A',
            capturedAt: '2030-01-01T00:00:00Z',
            unread: true,
            findingCount: 1,
            cases: [
              {
                recipientId: '66666666-6666-4666-8666-666666666666',
                episodeId: '77777777-7777-4777-8777-777777777777',
                findingCount: 1,
                unread: true,
                contentRevision: 1,
                zoneEntries: [],
                source: { ...source, sha256: 'a'.repeat(64) },
                ...(active
                  ? mode.startsWith('face')
                    ? {
                        ppeFaceSource: {
                          eventId: source.eventId,
                          personObservationIndex: source.personObservationIndex,
                          sha256: 'a'.repeat(64),
                        },
                        faceSuggestions: [
                          {
                            state: 'SUGGESTED',
                            purpose: 'SAFETY_MF05',
                            worker: identity.worker,
                            scoreBand: 'HIGH',
                            identityEstablished: false,
                            authorityEstablished: false,
                          },
                        ],
                      }
                    : { confirmedIdentity: identity }
                  : {}),
              },
            ],
          },
        ],
      });
      let release!: (value: Page) => void;
      const delayed = new Promise<Page>((resolve) => {
        release = resolve;
      });
      let withdrawn = false;
      vi.mocked(SmartSiteManagementClient.prototype.listNotifications).mockResolvedValue({
        items: [],
        total: 0,
        unreadCount: 0,
      });
      if (mode === 'face-poll') {
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2030-01-01T00:00:00Z'));
        let matched = false;
        vi.spyOn(SmartSiteManagementClient.prototype, 'listSafetyFrameInbox').mockImplementation(
          async () => page(matched),
        );
        const tick = async (ms: number) =>
          act(async () => {
            await vi.advanceTimersByTimeAsync(ms);
          });
        mount('officer-1', vi.fn(), [siteId]);
        await tick(50);
        fireEvent.click(screen.getByRole('button', { name: /notifications.*1 unread/i }));
        await tick(50);
        expect(screen.getByTestId('notification-bell-ppe-frame')).toBeTruthy();
        expect(screen.queryByText(/Synthetic An/)).toBeNull();
        matched = true;
        await tick(3_050);
        expect(screen.getByText(/Synthetic An/)).toBeTruthy();
        expect(screen.queryByTestId('bell-frame-face-suggestions-confirmed')).toBeNull();
        matched = false;
        await tick(15_050);
        expect(screen.getByTestId('notification-bell-ppe-frame')).toBeTruthy();
        expect(screen.queryByText(/Synthetic An/)).toBeNull();
        return;
      }
      vi.spyOn(SmartSiteManagementClient.prototype, 'listSafetyFrameInbox')
        .mockResolvedValueOnce(page(false))
        .mockImplementation(() => (withdrawn ? delayed : Promise.resolve(page(true))));
      mount('officer-1', vi.fn(), [siteId]);
      const trigger = await screen.findByRole('button', { name: /notifications.*1 unread/i });
      fireEvent.click(trigger);
      await screen.findByText(/Synthetic An/);
      if (mode.endsWith('offline')) {
        act(() => onlineManager.setOnline(false));
        expect(screen.queryByText(/Synthetic An/)).toBeNull();
        expect(await screen.findByText('Offline')).toBeTruthy();
        withdrawn = true;
        await act(async () => onlineManager.setOnline(true));
      } else if (mode.endsWith('focus')) {
        act(() => focusManager.setFocused(false));
        withdrawn = true;
        await act(async () => focusManager.setFocused(true));
      } else {
        fireEvent.click(trigger);
        await waitFor(() => expect(screen.queryByText(/Synthetic An/)).toBeNull());
        withdrawn = true;
        fireEvent.click(trigger);
      }
      expect(screen.queryByText(/Synthetic An/)).toBeNull();
      await act(async () => release(page(false)));
      await screen.findByTestId('notification-bell-ppe-frame');
      expect(screen.queryByText(/Synthetic An/)).toBeNull();
    },
  );

  it('opens one frame containing three people without changing their read state or legacy notices', async () => {
    const siteId = '11111111-1111-4111-8111-111111111111';
    const frameKey = 'event:33333333-3333-4333-8333-333333333333';
    vi.mocked(SmartSiteManagementClient.prototype.listNotifications).mockResolvedValue({
      items: [],
      total: 0,
      unreadCount: 0,
    });
    vi.spyOn(SmartSiteManagementClient.prototype, 'listSafetyFrameInbox').mockResolvedValue({
      total: 1,
      unreadCount: 1,
      items: [
        {
          siteId,
          frameKey,
          cameraId: '44444444-4444-4444-8444-444444444444',
          siteName: 'Site A',
          cameraName: 'Camera A',
          capturedAt: '2030-01-01T00:00:00Z',
          unread: true,
          findingCount: 4,
          cases: [2, 1, 1].map((findingCount, index) => ({
            recipientId: `00000000-0000-4000-8000-00000000000${index}`,
            episodeId: `00000000-0000-4000-8000-10000000000${index}`,
            findingCount,
            unread: true,
            contentRevision: 1,
            source: null,
            zoneEntries: [],
          })),
        },
      ],
    });
    const readEpisode = vi.spyOn(SmartSiteManagementClient.prototype, 'readSafetyEpisodeInbox');
    mount('officer-1', vi.fn(), [siteId]);
    fireEvent.click(await screen.findByRole('button', { name: /notifications.*1 unread/i }));
    const item = await screen.findByTestId('notification-bell-ppe-frame');
    expect(item.textContent).toMatch(/3 people/);
    expect(item.textContent).toMatch(/4 findings/);
    expect(item.textContent?.match(/Camera A/g)).toHaveLength(1);
    expect(screen.queryByText('New')).toBeNull();
    expect(document.querySelector('[role="dialog"]')?.innerHTML).not.toMatch(
      /text-\[(?:9|10|11)px\]/,
    );
    expect(screen.getAllByTestId('notification-bell-ppe-frame')).toHaveLength(1);
    expect(await screen.findByText('No other notifications yet.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Mark other notifications as read' })).toBeNull();
    fireEvent.click(item);
    expect(screen.getByTestId('location').textContent).toBe(
      `/incidents?${new URLSearchParams({
        tab: 'ppe-frames',
        siteId,
        cameraId: '44444444-4444-4444-8444-444444444444',
        frameKey,
      })}`,
    );
    expect(readEpisode).not.toHaveBeenCalled();
    expect(SmartSiteManagementClient.prototype.readNotification).not.toHaveBeenCalled();
  });

  it('strips untrusted cameraId and frameKey values in grouped Bell preview links while preserving same-app relative routes', async () => {
    const siteId = '11111111-1111-4111-8111-111111111111';
    const validFrameKey = 'event:33333333-3333-4333-8333-333333333333';
    vi.mocked(SmartSiteManagementClient.prototype.listNotifications).mockResolvedValue({
      items: [],
      total: 0,
      unreadCount: 0,
    });
    vi.spyOn(SmartSiteManagementClient.prototype, 'listSafetyFrameInbox').mockResolvedValue({
      total: 2,
      unreadCount: 2,
      items: [
        {
          siteId,
          frameKey: validFrameKey,
          cameraId: '//evil.example/hijack',
          siteName: 'Site A',
          cameraName: 'Camera A',
          capturedAt: '2030-01-01T00:00:00Z',
          unread: true,
          findingCount: 1,
          cases: [
            {
              recipientId: '00000000-0000-4000-8000-000000000001',
              episodeId: '00000000-0000-4000-8000-100000000001',
              findingCount: 1,
              unread: true,
              contentRevision: 1,
              source: null,
              zoneEntries: [],
            },
          ],
        },
        {
          siteId,
          frameKey: 'javascript:alert(1)',
          cameraId: '44444444-4444-4444-8444-444444444444',
          siteName: 'Site A',
          cameraName: 'Camera B',
          capturedAt: '2030-01-01T00:01:00Z',
          unread: true,
          findingCount: 1,
          cases: [
            {
              recipientId: '00000000-0000-4000-8000-000000000002',
              episodeId: '00000000-0000-4000-8000-100000000002',
              findingCount: 1,
              unread: true,
              contentRevision: 1,
              source: null,
              zoneEntries: [],
            },
          ],
        },
      ],
    });
    mount('officer-1', vi.fn(), [siteId]);
    fireEvent.click(await screen.findByRole('button', { name: /notifications.*2 unread/i }));
    const items = await screen.findAllByTestId('notification-bell-ppe-frame');
    expect(items).toHaveLength(2);
    expect(items[0]!.getAttribute('href')).toBe(
      `/incidents?${new URLSearchParams({ tab: 'ppe-frames', siteId, frameKey: validFrameKey })}`,
    );
    expect(items[1]!.getAttribute('href')).toBe(
      `/incidents?${new URLSearchParams({
        tab: 'ppe-frames',
        siteId,
        cameraId: '44444444-4444-4444-8444-444444444444',
      })}`,
    );
  });
  it('marks a PPE notice read and opens the persisted alert without reviewing it', async () => {
    await i18n.changeLanguage('en');
    vi.mocked(SmartSiteManagementClient.prototype.listNotifications).mockResolvedValue({
      ...page,
      items: [
        {
          ...notification,
          event: 'PPE_ALERT_CREATED',
          title: 'PPE alert requires review',
          target: { siteId: 'site-ppe', alertId: 'alert-ppe', tab: 'alerts' },
          safetyAlert: {
            cameraId: 'camera-ppe',
            cameraName: 'Camera Alpha',
            zoneId: null,
            zoneName: null,
            candidateSubtype: 'PPE_HARD_HAT_MISSING',
          },
        },
      ],
    });
    const review = vi.spyOn(SmartSiteManagementClient.prototype, 'reviewSafetyAlert');
    mount('safety-ppe');
    fireEvent.click(await screen.findByRole('button', { name: /Notifications, 1/ }));
    fireEvent.click(await screen.findByText('PPE alert requires review'));
    await waitFor(() =>
      expect(screen.getByTestId('location').textContent).toBe(
        '/incidents?siteId=site-ppe&alertId=alert-ppe&tab=alerts',
      ),
    );
    expect(vi.mocked(SmartSiteManagementClient.prototype.readNotification)).toHaveBeenCalledWith(
      'synthetic-token',
      notification.id,
    );
    expect(review).not.toHaveBeenCalled();
  });
  it('keeps the translated notification title in the deletion dialog when language changes', async () => {
    vi.mocked(SmartSiteManagementClient.prototype.listNotifications).mockResolvedValue({
      ...page,
      items: [{ ...notification, event: 'MAX_EXITS_EXCEEDED', title: 'MAX EXITS EXCEEDED' }],
    });
    await i18n.changeLanguage('vi');
    mount();
    fireEvent.click(await screen.findByRole('button', { name: /Thông báo, 1/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Xóa thông báo' }));
    const dialog = screen.getByRole('alertdialog');
    expect(dialog.textContent).toContain('Vượt số lần ra ngoài cho phép');
    expect(dialog.textContent).not.toContain('MAX EXITS EXCEEDED');
    await act(async () => {
      await i18n.changeLanguage('en');
    });
    expect(dialog.textContent).toContain('Exit count limit exceeded');
    expect(SmartSiteManagementClient.prototype.deleteNotification).not.toHaveBeenCalled();
  });
  it('confirms deletion, preserves unread items and reloads the inbox', async () => {
    const read = {
      ...notification,
      id: 'read-notice',
      title: 'Already read notice',
      readAt: '2030-01-01T01:00:00Z',
    };
    const list = vi
      .mocked(SmartSiteManagementClient.prototype.listNotifications)
      .mockResolvedValue({ items: [notification, read], total: 2, unreadCount: 1 });
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Notifications, 1 unread' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Delete read notifications' }));
    expect(screen.getByText(/Unread notifications will be kept/)).toBeTruthy();
    expect(SmartSiteManagementClient.prototype.deleteReadNotifications).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('button', { name: 'Confirm deletion' })).toBeNull();
    expect(SmartSiteManagementClient.prototype.deleteReadNotifications).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Delete read notifications' }));
    list.mockResolvedValue(page);
    fireEvent.click(screen.getByRole('button', { name: 'Confirm deletion' }));
    expect(await screen.findByText('1 read notification deleted.')).toBeTruthy();
    await waitFor(() => expect(screen.queryByText(read.title)).toBeNull());
    expect(screen.getByText(notification.title)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Notifications, 1 unread' })).toBeTruthy();
    expect(SmartSiteManagementClient.prototype.deleteReadNotifications).toHaveBeenCalledWith(
      'synthetic-token',
    );
    expect(screen.getByTestId('location').textContent).toBe('/');
  });

  it('deletes an individual notification with confirmation prompt without navigating', async () => {
    const list = vi.mocked(SmartSiteManagementClient.prototype.listNotifications);
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Notifications, 1 unread' }));
    expect(await screen.findByText(notification.title)).toBeTruthy();
    list.mockResolvedValue({ items: [], total: 0, unreadCount: 0 });
    fireEvent.click(screen.getByRole('button', { name: 'Delete notification' }));
    expect(screen.getByRole('alertdialog', { name: 'Delete notification?' })).toBeTruthy();
    expect(
      screen.getByText(
        `Delete notification “${notification.title}”? This cannot be undone from the app.`,
      ),
    ).toBeTruthy();
    expect(SmartSiteManagementClient.prototype.deleteNotification).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alertdialog', { name: 'Delete notification?' })).toBeNull();
    expect(SmartSiteManagementClient.prototype.deleteNotification).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Delete notification' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm deletion' }));
    await waitFor(() =>
      expect(SmartSiteManagementClient.prototype.deleteNotification).toHaveBeenCalledWith(
        'synthetic-token',
        notification.id,
      ),
    );
    expect(await screen.findByText('Notification deleted.')).toBeTruthy();
    expect(screen.getByTestId('location').textContent).toBe('/');
  });

  it('shows error banner when individual notification deletion fails and recovers on retry', async () => {
    vi.mocked(SmartSiteManagementClient.prototype.deleteNotification).mockRejectedValueOnce(
      new ApiError('network', 'Synthetic delete error'),
    );
    const list = vi.mocked(SmartSiteManagementClient.prototype.listNotifications);
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Notifications, 1 unread' }));
    expect(await screen.findByText(notification.title)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Delete notification' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm deletion' }));
    expect(
      await screen.findByText('Could not delete notification. Please try again.'),
    ).toBeTruthy();
    expect(screen.getByText(notification.title)).toBeTruthy();

    list.mockResolvedValue({ items: [], total: 0, unreadCount: 0 });
    vi.mocked(SmartSiteManagementClient.prototype.deleteNotification).mockResolvedValueOnce({
      id: notification.id,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm deletion' }));
    expect(await screen.findByText('Notification deleted.')).toBeTruthy();
  });

  it('retains read records and offers retry when deletion fails', async () => {
    vi.mocked(SmartSiteManagementClient.prototype.listNotifications).mockResolvedValue({
      items: [{ ...notification, readAt: '2030-01-01T01:00:00Z' }],
      total: 1,
      unreadCount: 0,
    });
    const deletion = vi
      .mocked(SmartSiteManagementClient.prototype.deleteReadNotifications)
      .mockRejectedValue(new ApiError('network', 'Synthetic private detail'));
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Notifications, 0 unread' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Delete read notifications' }));
    fireEvent.click(screen.getByRole('button', { name: 'Confirm deletion' }));
    expect(
      await screen.findByText('Could not delete read notifications. Please try again.'),
    ).toBeTruthy();
    expect(screen.getByText(notification.title)).toBeTruthy();
    expect(screen.queryByText('Synthetic private detail')).toBeNull();
    deletion.mockResolvedValue({ deleted: 1 });
    vi.mocked(SmartSiteManagementClient.prototype.listNotifications).mockResolvedValue({
      items: [],
      total: 0,
      unreadCount: 0,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Confirm deletion' }));
    expect(await screen.findByText('No notifications yet.')).toBeTruthy();
  });

  it('disables deletion when there are no read notifications, but includes read records beyond the loaded page', async () => {
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Notifications, 1 unread' }));
    expect(
      (
        (await screen.findByRole('button', {
          name: 'Delete read notifications',
        })) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    vi.mocked(SmartSiteManagementClient.prototype.listNotifications).mockResolvedValue({
      ...page,
      total: 21,
    });
    await act(async () => {
      await queryClient.invalidateQueries({ queryKey: ['notifications'] });
    });
    await waitFor(() =>
      expect(
        (screen.getByRole('button', { name: 'Delete read notifications' }) as HTMLButtonElement)
          .disabled,
      ).toBe(false),
    );
  });
  it.each(['schedule', 'safety', 'assignment'] as const)(
    'reads and opens the exact scoped %s target',
    async (kind) => {
      const notice: UserNotificationResponse =
        kind === 'safety'
          ? {
              ...notification,
              event: 'SAFETY_HANDOVER',
              target: {
                siteId: 'site-2',
                incidentId: 'case-1',
                actionId: 'action-1',
                tab: 'incidents',
              },
            }
          : kind === 'assignment'
            ? {
                ...notification,
                event: 'SCHEDULE_CHANGED',
                target: { siteId: 'site-2', workDate: '2030-01-01', tab: 'schedule' },
              }
            : notification;
      vi.mocked(SmartSiteManagementClient.prototype.listNotifications).mockResolvedValue({
        ...page,
        items: [notice],
      });
      mount();
      fireEvent.click(await screen.findByRole('button', { name: 'Notifications, 1 unread' }));
      expect(await screen.findByText(notification.title)).toBeTruthy();
      expect(SmartSiteManagementClient.prototype.readNotification).not.toHaveBeenCalled();
      fireEvent.click(screen.getByText(notification.title));
      await waitFor(() =>
        expect(screen.getByTestId('location').textContent).toContain(
          kind === 'safety'
            ? '/incidents?siteId=site-2&incidentId=case-1&actionId=action-1'
            : kind === 'assignment'
              ? '/workforce?siteId=site-2&workDate=2030-01-01&tab=schedule'
              : '/workforce?siteId=site-2&requestType=SWAP&requestId=older-request',
        ),
      );
      expect(screen.getByTestId('location').textContent).toContain('siteId=site-2');
      expect(SmartSiteManagementClient.prototype.readNotification).toHaveBeenCalledWith(
        'synthetic-token',
        notification.id,
      );
    },
  );

  it('filters unread and marks all read through the server', async () => {
    const list = vi.mocked(SmartSiteManagementClient.prototype.listNotifications);
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Notifications, 1 unread' }));
    fireEvent.click(screen.getByRole('button', { name: 'Unread' }));
    await waitFor(() =>
      expect(list).toHaveBeenCalledWith(
        'synthetic-token',
        { readStatus: 'UNREAD', offset: 0, limit: 20 },
        expect.anything(),
      ),
    );
    await waitFor(() =>
      expect(
        (screen.getByRole('button', { name: 'Mark all as read' }) as HTMLButtonElement).disabled,
      ).toBe(false),
    );
    list.mockResolvedValue({ items: [], total: 0, unreadCount: 0 });
    fireEvent.click(screen.getByRole('button', { name: 'Mark all as read' }));
    expect(await screen.findByText('You have no unread notifications.')).toBeTruthy();
    expect(SmartSiteManagementClient.prototype.readAllNotifications).toHaveBeenCalledWith(
      'synthetic-token',
    );
  });

  it('appends older notifications when loading more and closes with Escape', async () => {
    vi.mocked(SmartSiteManagementClient.prototype.listNotifications).mockImplementation(
      async (_token, options) =>
        options?.offset
          ? {
              items: [{ ...notification, id: 'older-notice', title: 'An older notification' }],
              total: 21,
              unreadCount: 2,
            }
          : { ...page, total: 21, unreadCount: 2 },
    );
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Notifications, 2 unread' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Load more' }));
    expect(await screen.findByText('An older notification')).toBeTruthy();
    expect(screen.getByText(notification.title)).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('shows unavailable and retry instead of a fake zero unread count', async () => {
    const list = vi
      .mocked(SmartSiteManagementClient.prototype.listNotifications)
      .mockRejectedValue(new ApiError('network', 'Unavailable'));
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Notifications' }));
    expect(await screen.findByText('Notifications are currently unavailable.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Notifications, 0 unread' })).toBeNull();
    list.mockResolvedValue(page);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText(notification.title)).toBeTruthy();
  });

  it('leaves session expiry to the session transport instead of reacting to a stale 401', async () => {
    vi.mocked(SmartSiteManagementClient.prototype.listNotifications).mockRejectedValue(
      new ApiError('http', 'Unauthorized', 401),
    );
    const expired = vi.fn();
    mount('worker-1', expired);
    fireEvent.click(await screen.findByRole('button', { name: 'Notifications' }));
    expect(await screen.findByText('Notifications are currently unavailable.')).toBeTruthy();
    expect(expired).not.toHaveBeenCalled();
  });

  it('keeps the panel open with an error when marking read fails', async () => {
    vi.mocked(SmartSiteManagementClient.prototype.readNotification).mockRejectedValue(
      new ApiError('network', 'Unavailable'),
    );
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Notifications, 1 unread' }));
    fireEvent.click(await screen.findByText(notification.title));
    expect(await screen.findByText('Could not update this notification. Try again.')).toBeTruthy();
    expect(screen.getByTestId('location').textContent).toBe('/');
  });

  it('polls every 15 seconds only while visible and refetches on focus/reconnect', async () => {
    vi.useFakeTimers();
    const list = vi.mocked(SmartSiteManagementClient.prototype.listNotifications);
    mount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(list).toHaveBeenCalledTimes(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    expect(list).toHaveBeenCalledTimes(2);
    focusManager.setFocused(false);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(list).toHaveBeenCalledTimes(2);
    await act(async () => {
      focusManager.setFocused(true);
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(list).toHaveBeenCalledTimes(3);
    await act(async () => {
      onlineManager.setOnline(false);
      onlineManager.setOnline(true);
      await vi.advanceTimersByTimeAsync(10);
    });
    expect(list).toHaveBeenCalledTimes(4);
  });

  it('drops the old panel and pending navigation when credentials rotate for the same officer', async () => {
    const list = vi.mocked(SmartSiteManagementClient.prototype.listNotifications);
    const read = vi.mocked(SmartSiteManagementClient.prototype.readNotification);
    let finish!: () => void;
    read.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({ id: notification.id, readAt: '2030-01-01T01:00:00Z' });
        }),
    );
    const mounted = mount('officer');
    fireEvent.click(await screen.findByRole('button', { name: /Notifications, 1/ }));
    fireEvent.click(await screen.findByText(notification.title));
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    list.mockResolvedValue({ items: [], total: 0, unreadCount: 0 });
    mounted.rerender(bellTree('officer', vi.fn(), undefined, false, 'new-test-session'));
    expect(screen.queryByRole('dialog')).toBeNull();
    await screen.findByRole('button', { name: 'Notifications, 0 unread' });
    await act(async () => {
      finish();
    });
    expect(screen.getByTestId('location').textContent).toBe('/');
    expect(list).toHaveBeenCalledTimes(2);
    expect(
      JSON.stringify(
        queryClient
          .getQueryCache()
          .getAll()
          .map((q) => q.queryKey),
      ),
    ).not.toContain('new-test-session');
  });

  it('removes the account notification cache when unmounted', async () => {
    const mounted = mount();
    await screen.findByRole('button', { name: 'Notifications, 1 unread' });
    expect(
      queryClient.getQueriesData({
        queryKey: ['notifications', 'https://api.example.test', 'worker-1'],
      }).length,
    ).toBe(1);
    mounted.unmount();
    expect(queryClient.getQueriesData({ queryKey: ['notifications'] }).length).toBe(0);
  });

  it('translates legacy Vietnamese ENTRY_DENIED_NO_SCHEDULE message to English', () => {
    const legacy = {
      event: 'ENTRY_DENIED_NO_SCHEDULE' as const,
      message:
        'Bạn chưa được phân công ca làm cho ngày 2026-10-11 tại công trường này nên không được phép vào. Vui lòng liên hệ đại diện nhà thầu.',
      workDate: '2026-10-11',
    };
    expect(formatNotificationDisplayMessage(legacy)).toBe(
      'You are not scheduled for a shift on 2026-10-11 at this site and entry is not permitted. Please contact your contractor representative.',
    );
  });

  it('renders legacy Vietnamese ENTRY_DENIED_NO_SCHEDULE notification in English in the list', async () => {
    const legacyNotice: UserNotificationResponse = {
      ...notification,
      id: 'legacy-denial-notice',
      event: 'ENTRY_DENIED_NO_SCHEDULE',
      title: 'ENTRY DENIED NO SCHEDULE',
      message:
        'Bạn chưa được phân công ca làm cho ngày 2026-10-11 tại công trường này nên không được phép vào. Vui lòng liên hệ đại diện nhà thầu.',
      workDate: '2026-10-11',
      target: { siteId: 'site-2', workDate: '2026-10-11', tab: 'schedule' },
    };
    vi.mocked(SmartSiteManagementClient.prototype.listNotifications).mockResolvedValue({
      items: [legacyNotice],
      total: 1,
      unreadCount: 1,
    });
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Notifications, 1 unread' }));
    expect(await screen.findByText('Entry denied: no schedule')).toBeTruthy();
    expect(
      screen.getByText(
        'You are not scheduled for a shift on 2026-10-11 at this site and entry is not permitted. Please contact your contractor representative.',
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/Bạn chưa được phân công/)).toBeNull();
  });
});

it('shows processing status independently from the unread badge', async () => {
  vi.mocked(SmartSiteManagementClient.prototype.listNotifications).mockResolvedValue({
    items: [
      {
        ...notification,
        event: 'MISSING_CHECKOUT',
        processingStatus: 'RESOLVED',
        recipientRole: 'WORKER',
        workerName: 'Synthetic An',
      },
    ],
    total: 1,
    unreadCount: 1,
  });
  mount();
  fireEvent.click(await screen.findByRole('button', { name: /notifications.*1 unread/i }));
  expect(await screen.findByText('Resolved')).toBeTruthy();
  expect(screen.getByText(/Your missing attendance/)).toBeTruthy();
});

describe('Safety bell PPE frames transient failure retry and access-denial guards', () => {
  const siteId = '11111111-1111-4111-8111-111111111111';
  const sampleFrame = {
    siteId,
    frameKey: 'tracked:' + 'a'.repeat(64) + ':frame-1',
    cameraId: '44444444-4444-4444-8444-444444444444',
    siteName: 'Site A',
    cameraName: 'Camera A',
    capturedAt: '2030-01-01T00:00:00Z',
    unread: true,
    findingCount: 1,
    cases: [
      {
        recipientId: '66666666-6666-4666-8666-666666666666',
        episodeId: '77777777-7777-4777-8777-777777777777',
        findingCount: 1,
        unread: true,
        contentRevision: 1,
        source: null,
        zoneEntries: [],
      },
    ],
  };

  it('shows bell error indicator and accessible manual Retry on transient failure (EN/VI), prevents duplicate clicks while fetching, and recovers', async () => {
    type InboxPage = Awaited<ReturnType<SmartSiteManagementClient['listSafetyFrameInbox']>>;
    vi.mocked(SmartSiteManagementClient.prototype.listNotifications).mockResolvedValue({
      items: [],
      total: 0,
      unreadCount: 0,
    });
    const preview = vi
      .spyOn(SmartSiteManagementClient.prototype, 'listSafetyFrameInbox')
      .mockRejectedValue(new ApiError('http', 'Synthetic 503 outage', 503));

    mount('officer-1', vi.fn(), [siteId]);

    expect(await screen.findByTestId('notification-bell-unavailable-dot')).toBeTruthy();
    const trigger = screen.getByRole('button', { name: 'Notifications' });
    expect(screen.queryByRole('button', { name: /0 unread/i })).toBeNull();

    fireEvent.click(trigger);

    const errorAlert = await screen.findByTestId('notification-bell-ppe-error');
    expect(errorAlert.getAttribute('role')).toBe('alert');
    expect(errorAlert.textContent).toContain('Could not load notifications.');
    expect(errorAlert.textContent).not.toContain('Synthetic 503 outage');

    const retryButton = screen.getByTestId('notification-bell-ppe-retry') as HTMLButtonElement;
    await waitFor(() => expect(retryButton.disabled).toBe(false));
    expect(screen.getByRole('button', { name: 'Retry' })).toBe(retryButton);

    await act(async () => {
      await i18n.changeLanguage('vi');
    });
    expect(screen.getByTestId('notification-bell-ppe-error').textContent).toContain(
      'Không tải được thông báo.',
    );
    expect(screen.getByRole('button', { name: 'Thử lại' })).toBe(retryButton);

    await act(async () => {
      await i18n.changeLanguage('en');
    });

    let resolveRetry!: (value: InboxPage) => void;
    const retryPromise = new Promise<InboxPage>((resolve) => {
      resolveRetry = resolve;
    });
    const callsBeforeManualRetry = preview.mock.calls.length;
    preview.mockImplementationOnce(() => retryPromise);

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(retryButton.disabled).toBe(true));
    expect(retryButton.getAttribute('aria-busy')).toBe('true');

    fireEvent.click(retryButton);
    expect(preview).toHaveBeenCalledTimes(callsBeforeManualRetry + 1);

    await act(async () => {
      resolveRetry({ total: 1, unreadCount: 1, items: [sampleFrame] });
      await retryPromise;
    });

    expect(await screen.findByTestId('notification-bell-ppe-frame')).toBeTruthy();
    expect(screen.queryByTestId('notification-bell-ppe-error')).toBeNull();
    expect(screen.queryByTestId('notification-bell-unavailable-dot')).toBeNull();
    expect(screen.getByRole('button', { name: 'Notifications, 1 unread' })).toBeTruthy();
  });

  it('retries a transiently failed PPE preview when reopening the Safety bell', async () => {
    vi.mocked(SmartSiteManagementClient.prototype.listNotifications).mockResolvedValue({
      items: [],
      total: 0,
      unreadCount: 0,
    });
    const preview = vi
      .spyOn(SmartSiteManagementClient.prototype, 'listSafetyFrameInbox')
      .mockRejectedValue(new ApiError('network', 'Temporary failure'));

    mount('officer-1', vi.fn(), [siteId]);

    expect(await screen.findByTestId('notification-bell-unavailable-dot')).toBeTruthy();
    const trigger = screen.getByRole('button', { name: 'Notifications' });
    fireEvent.click(trigger);

    await screen.findByTestId('notification-bell-ppe-error');
    const retryButton = screen.getByTestId('notification-bell-ppe-retry') as HTMLButtonElement;
    await waitFor(() => expect(retryButton.disabled).toBe(false));

    fireEvent.click(trigger);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    preview.mockResolvedValue({ total: 1, unreadCount: 1, items: [sampleFrame] });
    fireEvent.click(trigger);

    expect(await screen.findByTestId('notification-bell-ppe-frame')).toBeTruthy();
    expect(screen.queryByTestId('notification-bell-ppe-error')).toBeNull();
    expect(screen.queryByTestId('notification-bell-unavailable-dot')).toBeNull();
  });

  it.each([401, 403, 404] as const)(
    'never shows manual Retry or retries on reopen, focus/reconnect, or polling after HTTP %s',
    async (status) => {
      vi.useFakeTimers();
      vi.mocked(SmartSiteManagementClient.prototype.listNotifications).mockResolvedValue({
        items: [],
        total: 0,
        unreadCount: 0,
      });
      const preview = vi
        .spyOn(SmartSiteManagementClient.prototype, 'listSafetyFrameInbox')
        .mockRejectedValue(new ApiError('http', 'Denied', status));
      const tick = async (ms: number) =>
        act(async () => {
          await vi.advanceTimersByTimeAsync(ms);
        });

      mount('officer-1', vi.fn(), [siteId]);
      await tick(50);

      expect(preview).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('notification-bell-unavailable-dot')).toBeTruthy();
      expect(screen.queryByRole('button', { name: /0 unread/i })).toBeNull();

      const trigger = screen.getByRole('button', { name: 'Notifications' });
      fireEvent.click(trigger);
      await tick(50);

      const errorAlert = screen.getByTestId('notification-bell-ppe-error');
      expect(errorAlert.textContent).toContain('Access denied or inbox unavailable.');
      expect(screen.queryByTestId('notification-bell-ppe-retry')).toBeNull();
      expect(screen.queryByRole('button', { name: /retry/i })).toBeNull();
      expect(preview).toHaveBeenCalledTimes(1);

      await act(async () => {
        await i18n.changeLanguage('vi');
      });
      expect(screen.getByTestId('notification-bell-ppe-error').textContent).toContain(
        'Không có quyền truy cập hoặc hộp thư cảnh báo hiện không khả dụng.',
      );
      expect(screen.queryByRole('button', { name: /thử lại/i })).toBeNull();

      // Close and reopen, toggle focus/online across separate renders, and advance polling timers: zero retries.
      const viTrigger = screen.getByRole('button', { name: 'Thông báo' });
      fireEvent.click(viTrigger);
      await tick(50);
      fireEvent.click(viTrigger);
      await tick(50);
      act(() => focusManager.setFocused(false));
      await tick(50);
      act(() => focusManager.setFocused(true));
      await tick(50);
      act(() => onlineManager.setOnline(false));
      await tick(50);
      act(() => onlineManager.setOnline(true));
      await tick(30_050);

      expect(preview).toHaveBeenCalledTimes(1);
      expect(screen.queryByTestId('notification-bell-ppe-retry')).toBeNull();
    },
  );

  it('hides prior confirmed worker names and blocks reopen retries when access is revoked with 403', async () => {
    vi.useFakeTimers();
    const source = {
      alertId: '22222222-2222-4222-8222-222222222222',
      eventId: '33333333-3333-4333-8333-333333333333',
      evidenceIndex: 0,
      personObservationIndex: 0,
    };
    const confirmedPage = {
      total: 1,
      unreadCount: 1,
      items: [
        {
          ...sampleFrame,
          cases: [
            {
              ...sampleFrame.cases[0]!,
              source: { ...source, sha256: 'a'.repeat(64) },
              confirmedIdentity: {
                source,
                verificationMethod: 'MANUAL' as const,
                worker: {
                  siteId,
                  id: '55555555-5555-4555-8555-555555555555',
                  displayName: 'Synthetic An',
                  externalId: 'W01',
                  isActive: true,
                },
              },
            },
          ],
        },
      ],
    };
    vi.mocked(SmartSiteManagementClient.prototype.listNotifications).mockResolvedValue({
      items: [],
      total: 0,
      unreadCount: 0,
    });
    const preview = vi
      .spyOn(SmartSiteManagementClient.prototype, 'listSafetyFrameInbox')
      .mockResolvedValueOnce(confirmedPage)
      .mockResolvedValueOnce(confirmedPage)
      .mockRejectedValue(new ApiError('http', 'Forbidden', 403));
    const tick = async (ms: number) =>
      act(async () => {
        await vi.advanceTimersByTimeAsync(ms);
      });

    mount('officer-1', vi.fn(), [siteId]);
    await tick(50);

    fireEvent.click(screen.getByRole('button', { name: 'Notifications, 1 unread' }));
    await tick(50);
    expect(screen.getByText(/Synthetic An/)).toBeTruthy();
    expect(preview).toHaveBeenCalledTimes(2);

    await tick(15_050);

    expect(preview).toHaveBeenCalledTimes(3);
    expect(screen.queryByText(/Synthetic An/)).toBeNull();
    expect(screen.queryByTestId('notification-bell-ppe-frame')).toBeNull();
    expect(screen.getByTestId('notification-bell-ppe-error').textContent).toContain(
      'Access denied or inbox unavailable.',
    );
    expect(screen.queryByTestId('notification-bell-ppe-retry')).toBeNull();
    expect(screen.getByTestId('notification-bell-unavailable-dot')).toBeTruthy();

    // Closing and reopening with stale confirmedIdentity in query cache must NOT retry.
    const trigger = screen.getByRole('button', { name: 'Notifications' });
    fireEvent.click(trigger);
    await tick(50);
    fireEvent.click(trigger);
    await tick(30_050);

    expect(preview).toHaveBeenCalledTimes(3);
    expect(screen.queryByText(/Synthetic An/)).toBeNull();
    expect(screen.queryByTestId('notification-bell-ppe-retry')).toBeNull();
  });
});
