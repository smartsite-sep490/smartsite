// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  SmartSiteManagementClient,
  type Page,
  type ZoneEntryDecisionResponse,
} from '@smartsite/api-client';
import i18n from '../../../i18n';
import { SAFETY_NAMESPACE } from '../../../i18n/runtime';
import { ZoneDecisionHistory } from './ZoneDecisionHistory';

const client = new SmartSiteManagementClient('https://example.test');
vi.mock('../../../features/auth/auth-session', () => ({
  useManagementClient: () => client,
}));

function makeDecision(
  index: number,
  overrides: Partial<ZoneEntryDecisionResponse> = {},
): ZoneEntryDecisionResponse {
  return {
    id: `decision-${index}`,
    eventId: `evt-${index}`,
    siteId: 'site-alpha',
    zoneId: 'zone-1',
    workerId: index % 3 === 0 ? null : `WKR-${String(index).padStart(3, '0')}`,
    candidateWorkerId: index % 3 === 0 ? `CAND-${index}` : null,
    trackId: 100 + index,
    status: index % 3 === 0 ? 'UNAVAILABLE' : index % 2 === 0 ? 'DENIED' : 'ALLOWED',
    reasonCode: 'ZONE_ENTRY_IDENTITY_UNAVAILABLE',
    evaluatedAt: '2026-12-10T09:30:00.000Z',
    createdAt: '2026-12-10T09:30:00.000Z',
    ...overrides,
  };
}

function makePage(
  offset: number,
  total: number,
  count = Math.min(20, Math.max(0, total - offset)),
): Page<ZoneEntryDecisionResponse> {
  return {
    items: Array.from({ length: count }, (_, idx) => makeDecision(offset + idx + 1)),
    total,
  };
}

function renderHistory(
  props?: Partial<Parameters<typeof ZoneDecisionHistory>[0]>,
  options?: { staleTime?: number; withOutsideControl?: boolean },
) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        gcTime: options?.staleTime ? 60_000 : 0,
        staleTime: options?.staleTime ?? 0,
      },
    },
  });
  const baseProps = {
    apiUrl: 'https://example.test',
    token: 'mock-token',
    siteId: 'site-alpha',
    sessionScope: 'manager-session',
    ...props,
  };
  const renderTree = (currentProps: typeof baseProps) => (
    <QueryClientProvider client={queryClient}>
      {options?.withOutsideControl && (
        <label>
          Outside field
          <input aria-label="Outside field" />
        </label>
      )}
      <ZoneDecisionHistory {...currentProps} />
    </QueryClientProvider>
  );
  const view = render(renderTree(baseProps));
  return {
    queryClient,
    ...view,
    rerenderWith(nextProps: Partial<Parameters<typeof ZoneDecisionHistory>[0]>) {
      view.rerender(renderTree({ ...baseProps, ...nextProps }));
    },
  };
}

const tableGroupName = () => i18n.t('zoneDecisionHistory.tableRegion', { ns: SAFETY_NAMESPACE });
const paginationNavName = () =>
  i18n.t('zoneDecisionHistory.paginationLabel', { ns: SAFETY_NAMESPACE });

describe('ZoneDecisionHistory keyboard, pagination, overflow, empty, retry and i18n', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('en');
  });

  afterEach(async () => {
    vi.useRealTimers();
    cleanup();
    vi.restoreAllMocks();
    await i18n.changeLanguage('en');
  });

  it('exposes a keyboard-focusable scroll container with distinct accessible names, scroll-mt-20, column scopes and mobile scroll cue', async () => {
    vi.spyOn(client, 'listZoneEntryDecisions').mockResolvedValueOnce(makePage(0, 2));
    renderHistory();

    const heading = await screen.findByRole('heading', {
      name: i18n.t('zone_decision_history.zone_entry_decision_history'),
    });
    expect(heading.className).toContain('scroll-mt-20');
    const section = heading.closest('section');
    expect(section).not.toBeNull();
    expect(section?.className).toContain('min-w-0');
    expect(section?.getAttribute('aria-labelledby')).toBe(heading.id);

    const scrollRegion = await screen.findByRole('group', { name: tableGroupName() });
    const scrollHint = screen.getByText(
      i18n.t('zoneDecisionHistory.scrollHint', { ns: SAFETY_NAMESPACE }),
    );
    expect(scrollHint.className).toContain('sm:hidden');
    expect(scrollRegion.getAttribute('tabindex')).toBe('0');
    expect(scrollRegion.className).toContain('overflow-x-auto');
    expect(scrollRegion.className).toContain('max-w-full');
    expect(scrollRegion.className).toContain('scroll-mt-20');
    expect(scrollRegion.className).toMatch(/focus-visible:outline/);

    const table = within(scrollRegion).getByRole('table');
    expect(table.className).toContain('min-w-[36rem]');
    const headers = within(table).getAllByRole('columnheader');
    expect(headers).toHaveLength(5);
    for (const header of headers) {
      expect(header.getAttribute('scope')).toBe('col');
      expect(header.className).toContain('px-3');
      expect(header.className).toContain('whitespace-nowrap');
    }
    expect(screen.queryByRole('navigation')).toBeNull();
  });

  it('provides accessible localized pagination with keyboard focus continuity across pages in EN and VI', async () => {
    let resolvePage2: ((value: Page<ZoneEntryDecisionResponse>) => void) | undefined;
    const listSpy = vi
      .spyOn(client, 'listZoneEntryDecisions')
      .mockResolvedValueOnce(makePage(0, 45))
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolvePage2 = resolve;
          }),
      )
      .mockResolvedValueOnce(makePage(40, 45))
      .mockResolvedValueOnce(makePage(20, 45))
      .mockResolvedValueOnce(makePage(0, 45));

    const user = userEvent.setup();
    renderHistory();

    const nav = await screen.findByRole('navigation', { name: paginationNavName() });
    expect(within(nav).getByText(/1–20 of 45/)).toBeTruthy();
    expect(within(nav).getByText(/Page 1 of 3/)).toBeTruthy();

    const prevBtn = within(nav).getByRole('button', { name: i18n.t('common.previous') });
    const nextBtn = within(nav).getByRole('button', { name: i18n.t('common.next') });
    expect(prevBtn.getAttribute('type')).toBe('button');
    expect(nextBtn.getAttribute('type')).toBe('button');
    expect(prevBtn.className).toContain('min-h-11');
    expect(nextBtn.className).toContain('min-h-11');
    expect((prevBtn as HTMLButtonElement).disabled).toBe(true);
    expect((nextBtn as HTMLButtonElement).disabled).toBe(false);

    // Keyboard Enter on Next keeps focus on Next while page 2 is in flight (no BODY focus drop)
    nextBtn.focus();
    await user.keyboard('{Enter}');
    expect(listSpy).toHaveBeenLastCalledWith('mock-token', 'site-alpha', { offset: 20, limit: 20 });
    expect(document.activeElement).toBe(nextBtn);
    expect(nextBtn.getAttribute('aria-busy')).toBe('true');

    // Duplicate Enter while fetching does not fire another request
    await user.keyboard('{Enter}');
    expect(listSpy).toHaveBeenCalledTimes(2);

    resolvePage2?.(makePage(20, 45));
    await waitFor(() => expect(within(nav).getByText(/21–40 of 45/)).toBeTruthy());
    expect(within(nav).getByText(/Page 2 of 3/)).toBeTruthy();
    expect(document.activeElement).toBe(nextBtn);

    // Advance to final page (3 of 3): Next becomes disabled, focus hands off cleanly to Previous
    await user.keyboard('{Enter}');
    await waitFor(() => expect(within(nav).getByText(/41–45 of 45/)).toBeTruthy());
    expect(within(nav).getByText(/Page 3 of 3/)).toBeTruthy();
    expect((nextBtn as HTMLButtonElement).disabled).toBe(true);
    expect(nextBtn.getAttribute('aria-busy')).toBeNull();
    expect((prevBtn as HTMLButtonElement).disabled).toBe(false);
    expect(document.activeElement).toBe(prevBtn);

    // Switch to Vietnamese and verify translated summary and controls remain accurate
    await i18n.changeLanguage('vi');
    await waitFor(() => {
      expect(screen.getByRole('navigation', { name: paginationNavName() })).toBeTruthy();
      expect(within(nav).getByText(/41–45 trên 45/)).toBeTruthy();
      expect(within(nav).getByText(/Trang 3 trên 3/)).toBeTruthy();
    });

    // Step back to page 1 via Previous: when Previous disables at page 1, focus moves cleanly to Next
    const viPrevBtn = within(nav).getByRole('button', { name: i18n.t('common.previous') });
    const viNextBtn = within(nav).getByRole('button', { name: i18n.t('common.next') });
    await user.click(viPrevBtn);
    await waitFor(() => expect(within(nav).getByText(/Trang 2 trên 3/)).toBeTruthy());
    await user.click(viPrevBtn);
    expect((viPrevBtn as HTMLButtonElement).disabled).toBe(true);
    expect(viPrevBtn.getAttribute('aria-busy')).toBeNull();
    await waitFor(() => expect(within(nav).getByText(/Trang 1 trên 3/)).toBeTruthy());
    expect(document.activeElement).toBe(viNextBtn);
  });

  it('keeps accessible retry, preserves focus during in-flight initial retry, and restores focus after failure or recovery', async () => {
    let resolveRetry: ((value: Page<ZoneEntryDecisionResponse>) => void) | undefined;
    const listSpy = vi
      .spyOn(client, 'listZoneEntryDecisions')
      .mockRejectedValueOnce(new Error('Service temporarily unavailable'))
      .mockRejectedValueOnce(new Error('Still unavailable'))
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveRetry = resolve;
          }),
      );

    const user = userEvent.setup();
    renderHistory();

    const alert = await screen.findByRole('alert');
    expect(alert.className).toContain('scroll-mt-20');
    const retryBtn = within(alert).getByRole('button', { name: i18n.t('common.retry') });
    expect(retryBtn.getAttribute('type')).toBe('button');
    expect(retryBtn.className).toContain('min-h-11');
    expect(retryBtn.className).toMatch(/focus-visible:outline/);

    // Failed retry restores keyboard focus back to Retry instead of dropping to document.body
    retryBtn.focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(listSpy).toHaveBeenCalledTimes(2));
    const retryBtnAfterFail = await waitFor(() =>
      within(screen.getByRole('alert')).getByRole('button', { name: i18n.t('common.retry') }),
    );
    await waitFor(() => expect(document.activeElement).toBe(retryBtnAfterFail));

    // In-flight initial retry moves focus onto loading status instead of dropping to document.body
    await user.keyboard('{Enter}');
    expect(listSpy).toHaveBeenCalledTimes(3);
    const loadingStatus = await screen.findByRole('status');
    expect(loadingStatus.textContent).toContain(i18n.t('common.loading_entry_decisions'));
    expect(loadingStatus.closest('section')?.getAttribute('aria-busy')).toBe('true');
    await waitFor(() => expect(document.activeElement).toBe(loadingStatus));

    resolveRetry?.(makePage(0, 2));
    const scrollRegion = await screen.findByRole('group', { name: tableGroupName() });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(document.activeElement).toBe(scrollRegion);
  });

  it('recovers cleanly from page 2 error and shrunk total without trapping users or dropping focus when pagination unmounts', async () => {
    const listSpy = vi
      .spyOn(client, 'listZoneEntryDecisions')
      .mockResolvedValueOnce(makePage(0, 25))
      .mockRejectedValueOnce(new Error('Temporary outage on page 2'))
      .mockResolvedValueOnce(makePage(20, 12, 0))
      .mockResolvedValueOnce(makePage(0, 12));

    const user = userEvent.setup();
    renderHistory();

    const nav = await screen.findByRole('navigation', { name: paginationNavName() });
    await user.click(within(nav).getByRole('button', { name: i18n.t('common.next') }));

    // Page 2 fails: Retry AND Previous both remain available
    const alert = await screen.findByRole('alert');
    expect(within(alert).getByRole('button', { name: i18n.t('common.retry') })).toBeTruthy();
    const prevBtn = within(nav).getByRole('button', { name: i18n.t('common.previous') });
    expect((prevBtn as HTMLButtonElement).disabled).toBe(false);
    expect(
      (within(nav).getByRole('button', { name: i18n.t('common.next') }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);

    // Retry page 2 returns an out-of-range empty page (total shrank from 25 -> 12):
    // must indicate this page is empty with Previous rather than claiming the Site has no history
    await user.click(within(alert).getByRole('button', { name: i18n.t('common.retry') }));
    await screen.findByText(i18n.t('zoneDecisionHistory.pageEmpty', { ns: SAFETY_NAMESPACE }));
    expect(
      screen.queryByText(i18n.t('zone_decision_history.no_entry_decisions_at_this_site')),
    ).toBeNull();
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.getByRole('navigation', { name: paginationNavName() })).toBeTruthy();

    // Verify Vietnamese copy on the empty non-first page too
    await i18n.changeLanguage('vi');
    await waitFor(() => {
      expect(
        screen.getByText(i18n.t('zoneDecisionHistory.pageEmpty', { ns: SAFETY_NAMESPACE })),
      ).toBeTruthy();
      expect(
        screen.queryByText(i18n.t('zone_decision_history.no_entry_decisions_at_this_site')),
      ).toBeNull();
    });

    // Previous recovers back to page 1 (offset 0, total 12 <= 20):
    // pagination <nav> unmounts, and focus MUST land on the scroll region instead of document.body
    const viPrevBtn = within(nav).getByRole('button', { name: i18n.t('common.previous') });
    viPrevBtn.focus();
    await user.keyboard('{Enter}');
    await waitFor(() =>
      expect(listSpy).toHaveBeenLastCalledWith('mock-token', 'site-alpha', { offset: 0, limit: 20 }),
    );
    const scrollRegion = await screen.findByRole('group', { name: tableGroupName() });
    expect(screen.queryByRole('navigation')).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(scrollRegion));
  });

  it('never renders a reversed range when server total shrinks below offset + 1 while slice still has items', async () => {
    vi.spyOn(client, 'listZoneEntryDecisions')
      .mockResolvedValueOnce(makePage(0, 45))
      .mockResolvedValueOnce(makePage(20, 12, 5));

    const user = userEvent.setup();
    renderHistory();

    const nav = await screen.findByRole('navigation', { name: paginationNavName() });
    await user.click(within(nav).getByRole('button', { name: i18n.t('common.next') }));

    await waitFor(() => expect(within(nav).queryByText(/21–12/)).toBeNull());
    expect(within(nav).getByText(/^Page 2$/)).toBeTruthy();
  });

  it('hides stale cached decision rows and pagination on 403 refetch, blocks duplicate retry while fetching, and restores focus on recovery', async () => {
    vi.spyOn(client, 'listZoneEntryDecisions')
      .mockResolvedValueOnce(makePage(0, 25))
      .mockRejectedValueOnce(new ApiError('http', 'Forbidden', 403));

    const user = userEvent.setup();
    const { queryClient } = renderHistory();

    // Initial populated page + pagination render from cache
    const initialTable = await screen.findByRole('table');
    expect(within(initialTable).getByText('WKR-001')).toBeTruthy();
    expect(screen.getByRole('navigation', { name: paginationNavName() })).toBeTruthy();

    // Background refetch fails with 403 denial: stale cached rows & pagination MUST NOT remain visible
    await queryClient.invalidateQueries({
      queryKey: [
        'access-control',
        'https://example.test',
        'manager-session',
        'site-alpha',
        'zone-history',
      ],
    });

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(i18n.t('errors.forbidden'));
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.queryByText('WKR-001')).toBeNull();
    expect(screen.queryByRole('navigation')).toBeNull();

    // Localized Vietnamese denial also keeps stale rows hidden
    await i18n.changeLanguage('vi');
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain(i18n.t('errors.forbidden'));
      expect(screen.queryByRole('table')).toBeNull();
      expect(screen.queryByText('WKR-001')).toBeNull();
    });

    // Once access is restored, Retry prevents duplicate in-flight calls, keeps stale rows hidden
    // until fresh 200 arrives, then loads fresh rows and restores focus to the scroll container
    let resolveRecovery: ((value: Page<ZoneEntryDecisionResponse>) => void) | undefined;
    const listSpy = vi.mocked(client.listZoneEntryDecisions);
    listSpy.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveRecovery = resolve;
        }),
    );
    const callsBeforeRetry = listSpy.mock.calls.length;
    const retryBtn = within(screen.getByRole('alert')).getByRole('button', {
      name: i18n.t('common.retry'),
    });
    retryBtn.focus();
    await user.keyboard('{Enter}');
    expect(listSpy).toHaveBeenCalledTimes(callsBeforeRetry + 1);
    await waitFor(() => {
      expect(retryBtn.getAttribute('aria-disabled')).toBe('true');
      expect(retryBtn.getAttribute('aria-busy')).toBe('true');
    });
    expect(screen.queryByRole('table')).toBeNull();

    // Duplicate Enter while retry is in flight must not send another request
    await user.keyboard('{Enter}');
    expect(listSpy).toHaveBeenCalledTimes(callsBeforeRetry + 1);

    resolveRecovery?.(makePage(0, 2));
    const scrollRegion = await screen.findByRole('group', { name: tableGroupName() });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(within(scrollRegion).getByText('WKR-001')).toBeTruthy();
    expect(document.activeElement).toBe(scrollRegion);
  });

  it('recovers focus without duplicating requests when Retry is pressed while a refetch is already in flight', async () => {
    let resolveExternalRefetch: ((value: Page<ZoneEntryDecisionResponse>) => void) | undefined;
    const listSpy = vi
      .spyOn(client, 'listZoneEntryDecisions')
      .mockResolvedValueOnce(makePage(0, 25))
      .mockRejectedValueOnce(new ApiError('http', 'Service Unavailable', 503))
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveExternalRefetch = resolve;
          }),
      );

    const user = userEvent.setup();
    const { queryClient } = renderHistory();

    await screen.findByRole('table');
    await queryClient.invalidateQueries({
      queryKey: [
        'access-control',
        'https://example.test',
        'manager-session',
        'site-alpha',
        'zone-history',
      ],
    });
    const alert = await screen.findByRole('alert');
    const retryBtn = within(alert).getByRole('button', { name: i18n.t('common.retry') });

    // An external refetch starts before the user presses Retry
    void queryClient.refetchQueries({
      queryKey: [
        'access-control',
        'https://example.test',
        'manager-session',
        'site-alpha',
        'zone-history',
        0,
      ],
    });
    await waitFor(() => expect(retryBtn.getAttribute('aria-disabled')).toBe('true'));
    expect(listSpy).toHaveBeenCalledTimes(3);

    // Pressing Retry while already fetching must not duplicate the request, yet still restores focus on resolve
    retryBtn.focus();
    await user.keyboard('{Enter}');
    expect(listSpy).toHaveBeenCalledTimes(3);

    resolveExternalRefetch?.(makePage(0, 25));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    const scrollRegion = screen.getByRole('group', { name: tableGroupName() });
    expect(document.activeElement).toBe(scrollRegion);
  });

  it('allows pagination while a background poll is silently refreshing a healthy populated page', async () => {
    let resolveBackgroundPoll: ((value: Page<ZoneEntryDecisionResponse>) => void) | undefined;
    const listSpy = vi
      .spyOn(client, 'listZoneEntryDecisions')
      .mockResolvedValueOnce(makePage(0, 45))
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveBackgroundPoll = resolve;
          }),
      )
      .mockResolvedValueOnce(makePage(20, 45));

    const user = userEvent.setup();
    const { queryClient } = renderHistory();

    const nav = await screen.findByRole('navigation', { name: paginationNavName() });
    expect(within(nav).getByText(/1–20 of 45/)).toBeTruthy();

    // Start a silent background refresh on page 1 (like refetchInterval: 15_000) without resolving it yet
    void queryClient.refetchQueries({
      queryKey: [
        'access-control',
        'https://example.test',
        'manager-session',
        'site-alpha',
        'zone-history',
        0,
      ],
    });
    await waitFor(() => expect(listSpy).toHaveBeenCalledTimes(2));

    // Pagination must remain interactive while healthy page 1 data silently refreshes in the background
    const nextBtn = within(nav).getByRole('button', { name: i18n.t('common.next') });
    expect((nextBtn as HTMLButtonElement).disabled).toBe(false);
    expect(nextBtn.getAttribute('aria-disabled')).toBeNull();

    nextBtn.focus();
    await user.keyboard('{Enter}');
    await waitFor(() =>
      expect(listSpy).toHaveBeenLastCalledWith('mock-token', 'site-alpha', {
        offset: 20,
        limit: 20,
      }),
    );
    await waitFor(() => expect(within(nav).getByText(/21–40 of 45/)).toBeTruthy());
    expect(within(nav).getByText(/Page 2 of 3/)).toBeTruthy();

    // Resolving the superseded page 1 background poll afterwards does not disturb page 2
    resolveBackgroundPoll?.(makePage(0, 45));
    expect(within(nav).getByText(/21–40 of 45/)).toBeTruthy();
  });

  it('clears stale pending focus on cached page hops (staleTime: 30_000) and never steals focus from outside controls', async () => {
    const listSpy = vi
      .spyOn(client, 'listZoneEntryDecisions')
      .mockImplementation(async (_token, _siteId, options) => {
        const offset = options?.offset ?? 0;
        return makePage(offset, 80);
      });

    const user = userEvent.setup();
    const { queryClient } = renderHistory(undefined, {
      staleTime: 30_000,
      withOutsideControl: true,
    });

    const nav = await screen.findByRole('navigation', { name: paginationNavName() });
    const prevBtn = within(nav).getByRole('button', { name: i18n.t('common.previous') });
    const nextBtn = within(nav).getByRole('button', { name: i18n.t('common.next') });

    // Populate pages 1 -> 2 -> 3 in cache, then step back 3 -> 2 and forward 2 -> 3 from cache
    // (same boolean boundary flags: !isFirstPage && !isNextDisabled && !isPending)
    await user.click(nextBtn);
    await waitFor(() => expect(within(nav).getByText(/Page 2 of 4/)).toBeTruthy());
    await user.click(nextBtn);
    await waitFor(() => expect(within(nav).getByText(/Page 3 of 4/)).toBeTruthy());
    await user.click(prevBtn);
    await waitFor(() => expect(within(nav).getByText(/Page 2 of 4/)).toBeTruthy());
    await user.click(nextBtn);
    await waitFor(() => expect(within(nav).getByText(/Page 3 of 4/)).toBeTruthy());

    // User moves focus outside ZoneDecisionHistory
    const outsideInput = screen.getByLabelText('Outside field');
    await user.click(outsideInput);
    expect(document.activeElement).toBe(outsideInput);

    // Background refetch shrinks total so Next disables on Page 3: must NOT steal outside focus
    listSpy.mockResolvedValueOnce(makePage(40, 45));
    await queryClient.refetchQueries({
      queryKey: [
        'access-control',
        'https://example.test',
        'manager-session',
        'site-alpha',
        'zone-history',
        40,
      ],
    });
    await waitFor(() => expect((nextBtn as HTMLButtonElement).disabled).toBe(true));
    expect(document.activeElement).toBe(outsideInput);
  });

  it('does not steal focus from outside controls when an in-flight retry finishes after the user tabbed away', async () => {
    let resolveRetry: ((value: Page<ZoneEntryDecisionResponse>) => void) | undefined;
    vi.spyOn(client, 'listZoneEntryDecisions')
      .mockRejectedValueOnce(new Error('Temporary error'))
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveRetry = resolve;
          }),
      );

    const user = userEvent.setup();
    renderHistory(undefined, { withOutsideControl: true });

    const retryBtn = within(await screen.findByRole('alert')).getByRole('button', {
      name: i18n.t('common.retry'),
    });
    await user.click(retryBtn);

    // User moves focus outside while retry is still pending
    const outsideInput = screen.getByLabelText('Outside field');
    await user.click(outsideInput);
    expect(document.activeElement).toBe(outsideInput);

    resolveRetry?.(makePage(0, 2));
    await screen.findByRole('table');
    expect(document.activeElement).toBe(outsideInput);
  });

  it('pauses 15s background polling while in error state so role="alert" does not remount repeatedly', async () => {
    vi.useFakeTimers();
    const listSpy = vi
      .spyOn(client, 'listZoneEntryDecisions')
      .mockRejectedValueOnce(new Error('Temporary outage'));

    renderHistory();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(listSpy).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(35_000);
    });
    // Error state must NOT auto-poll every 15s
    expect(listSpy).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('alert')).toBeTruthy();
  });

  it('resets pagination offset to 0 when siteId changes while mounted and renders localized empty state in VI', async () => {
    await i18n.changeLanguage('vi');
    const listSpy = vi
      .spyOn(client, 'listZoneEntryDecisions')
      .mockResolvedValueOnce(makePage(0, 30))
      .mockResolvedValueOnce(makePage(20, 30))
      .mockResolvedValueOnce({ items: [], total: 0 });

    const user = userEvent.setup();
    const { rerenderWith } = renderHistory({ siteId: 'site-alpha' });

    const nav = await screen.findByRole('navigation', { name: paginationNavName() });
    await user.click(within(nav).getByRole('button', { name: i18n.t('common.next') }));
    await waitFor(() =>
      expect(listSpy).toHaveBeenLastCalledWith('mock-token', 'site-alpha', { offset: 20, limit: 20 }),
    );

    rerenderWith({ siteId: 'site-beta' });
    await waitFor(() =>
      expect(listSpy).toHaveBeenLastCalledWith('mock-token', 'site-beta', { offset: 0, limit: 20 }),
    );
    expect(
      await screen.findByText(i18n.t('zone_decision_history.no_entry_decisions_at_this_site')),
    ).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.queryByRole('navigation')).toBeNull();
  });

  it('evicts fresh cached page 1 for the same site/session when page 2 returns 403 (staleTime: 30_000) without touching other sites', async () => {
    let resolveAlphaReturn: ((value: Page<ZoneEntryDecisionResponse>) => void) | undefined;
    const listSpy = vi
      .spyOn(client, 'listZoneEntryDecisions')
      .mockImplementation(async (_token, siteId, options) => {
        const offset = options?.offset ?? 0;
        if (siteId === 'site-beta') {
          return {
            items: [makeDecision(1, { siteId: 'site-beta', workerId: 'BETA-WKR-1' })],
            total: 1,
          };
        }
        if (offset === 20) {
          throw new ApiError('http', 'Forbidden', 403);
        }
        if (listSpy.mock.calls.filter((c) => c[1] === 'site-alpha' && (c[2]?.offset ?? 0) === 0).length === 1) {
          return makePage(0, 45);
        }
        return new Promise<Page<ZoneEntryDecisionResponse>>((resolve) => {
          resolveAlphaReturn = resolve;
        });
      });

    const user = userEvent.setup();
    const { queryClient, unmount } = renderHistory({ siteId: 'site-alpha' }, { staleTime: 30_000 });

    // Pre-populate another site's fresh cache in the same QueryClient to verify strict scoping
    queryClient.setQueryData(
      ['access-control', 'https://example.test', 'manager-session', 'site-beta', 'zone-history', 0],
      { items: [makeDecision(1, { siteId: 'site-beta', workerId: 'BETA-WKR-1' })], total: 1 },
    );

    // Page 1 of site-alpha loads and is cached fresh for 30s
    const page1Table = await screen.findByRole('table');
    expect(within(page1Table).getByText('WKR-001')).toBeTruthy();

    // Advance to page 2 -> 403 Forbidden
    const nav = screen.getByRole('navigation', { name: paginationNavName() });
    await user.click(within(nav).getByRole('button', { name: i18n.t('common.next') }));
    await screen.findByRole('alert');
    expect(screen.queryByRole('table')).toBeNull();

    // Sibling site-beta cache MUST remain untouched
    expect(
      queryClient.getQueryData([
        'access-control',
        'https://example.test',
        'manager-session',
        'site-beta',
        'zone-history',
        0,
      ]),
    ).toBeTruthy();

    // Unmount and remount site-alpha at offset 0 within staleTime (simulating AccessControlView tab switch)
    unmount();
    render(
      <QueryClientProvider client={queryClient}>
        <ZoneDecisionHistory
          apiUrl="https://example.test"
          token="mock-token"
          siteId="site-alpha"
          sessionScope="manager-session"
        />
      </QueryClientProvider>,
    );

    // Stale WKR-001 from page 1 cache MUST NOT flash or render; a fresh server request must be made
    expect(screen.queryByText('WKR-001')).toBeNull();
    expect(screen.queryByRole('table')).toBeNull();
    expect(await screen.findByRole('status')).toBeTruthy();
    await waitFor(() =>
      expect(
        listSpy.mock.calls.filter((c) => c[1] === 'site-alpha' && (c[2]?.offset ?? 0) === 0),
      ).toHaveLength(2),
    );

    resolveAlphaReturn?.({ items: [], total: 0 });
    await screen.findByText(i18n.t('zone_decision_history.no_entry_decisions_at_this_site'));
  });

  it('preserves focus recovery when clicking Next into a cached 403 page that refetches to 200 or 401', async () => {
    let resolvePage2Refetch: ((value: Page<ZoneEntryDecisionResponse>) => void) | undefined;
    let rejectPage2Refetch: ((error: unknown) => void) | undefined;
    const listSpy = vi
      .spyOn(client, 'listZoneEntryDecisions')
      .mockResolvedValueOnce(makePage(0, 45))
      .mockResolvedValueOnce(makePage(20, 45))
      .mockRejectedValueOnce(new ApiError('http', 'Forbidden', 403))
      .mockResolvedValueOnce(makePage(0, 45))
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolvePage2Refetch = resolve;
          }),
      );

    const user = userEvent.setup();
    const { queryClient, unmount } = renderHistory(undefined, { staleTime: 30_000 });

    // Load page 1 -> page 2 -> trigger 403 refetch on page 2 so offset 20 has cached { data, error: 403 }
    const nav1 = await screen.findByRole('navigation', { name: paginationNavName() });
    await user.click(within(nav1).getByRole('button', { name: i18n.t('common.next') }));
    await waitFor(() => expect(within(nav1).getByText(/21–40 of 45/)).toBeTruthy());
    await queryClient.invalidateQueries({
      queryKey: [
        'access-control',
        'https://example.test',
        'manager-session',
        'site-alpha',
        'zone-history',
        20,
      ],
    });
    await screen.findByRole('alert');

    // Remount at page 1 (which fetches fresh 200 OK while offset 20 still holds cached 403 + stale data)
    unmount();
    const view2 = render(
      <QueryClientProvider client={queryClient}>
        <ZoneDecisionHistory
          apiUrl="https://example.test"
          token="mock-token"
          siteId="site-alpha"
          sessionScope="manager-session"
        />
      </QueryClientProvider>,
    );

    const nav2 = await screen.findByRole('navigation', { name: paginationNavName() });
    const nextBtn = within(nav2).getByRole('button', { name: i18n.t('common.next') });
    nextBtn.focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(listSpy).toHaveBeenCalledTimes(5));

    // Subcase A: cached 403 page 2 refetch succeeds with 200 OK -> focus lands on scrollRegion, not BODY
    resolvePage2Refetch?.(makePage(20, 45));
    const scrollRegion = await screen.findByRole('group', { name: tableGroupName() });
    await waitFor(() => expect(document.activeElement).toBe(scrollRegion));

    // Subcase B: set page 2 back to cached 403, remount page 1, click Next, refetch rejects with 401 -> focus lands on heading
    listSpy
      .mockRejectedValueOnce(new ApiError('http', 'Forbidden', 403))
      .mockResolvedValueOnce(makePage(0, 45))
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            rejectPage2Refetch = reject;
          }),
      );
    await queryClient.invalidateQueries({
      queryKey: [
        'access-control',
        'https://example.test',
        'manager-session',
        'site-alpha',
        'zone-history',
        20,
      ],
    });
    await screen.findByRole('alert');

    view2.unmount();
    render(
      <QueryClientProvider client={queryClient}>
        <ZoneDecisionHistory
          apiUrl="https://example.test"
          token="mock-token"
          siteId="site-alpha"
          sessionScope="manager-session"
        />
      </QueryClientProvider>,
    );
    const nav3 = await screen.findByRole('navigation', { name: paginationNavName() });
    const nextBtn3 = within(nav3).getByRole('button', { name: i18n.t('common.next') });
    nextBtn3.focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(listSpy).toHaveBeenCalledTimes(8));

    rejectPage2Refetch?.(new ApiError('http', 'Unauthorized', 401));
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain(i18n.t('errors.sessionExpired')),
    );
    const heading = screen.getByRole('heading', {
      name: i18n.t('zone_decision_history.zone_entry_decision_history'),
    });
    expect(document.activeElement).toBe(heading);
  });

  it('recovers focus on background 403/401 denial when focused inside page 2, without stealing outside focus', async () => {
    const listSpy = vi
      .spyOn(client, 'listZoneEntryDecisions')
      .mockResolvedValueOnce(makePage(0, 45))
      .mockResolvedValueOnce(makePage(20, 45))
      .mockRejectedValueOnce(new ApiError('http', 'Forbidden', 403))
      .mockResolvedValueOnce(makePage(20, 45))
      .mockRejectedValueOnce(new ApiError('http', 'Unauthorized', 401));

    const user = userEvent.setup();
    const { queryClient, unmount } = renderHistory(undefined, { withOutsideControl: true });

    const nav = await screen.findByRole('navigation', { name: paginationNavName() });
    await user.click(within(nav).getByRole('button', { name: i18n.t('common.next') }));
    await waitFor(() => expect(within(nav).getByText(/21–40 of 45/)).toBeTruthy());

    // Subcase A: focus is inside scrollRegion on page 2 -> background 403 unmounts table & nav -> focus moves to Retry
    const scrollRegion = screen.getByRole('group', { name: tableGroupName() });
    scrollRegion.focus();
    expect(document.activeElement).toBe(scrollRegion);

    await queryClient.refetchQueries({
      queryKey: [
        'access-control',
        'https://example.test',
        'manager-session',
        'site-alpha',
        'zone-history',
        20,
      ],
    });
    const retryBtn = await waitFor(() =>
      within(screen.getByRole('alert')).getByRole('button', { name: i18n.t('common.retry') }),
    );
    expect(document.activeElement).toBe(retryBtn);

    // Recover to page 2, focus Previous button -> background 401 hides table, nav & Retry -> focus moves to heading
    await user.click(retryBtn);
    const navRecovered = await screen.findByRole('navigation', { name: paginationNavName() });
    const prevBtn = within(navRecovered).getByRole('button', { name: i18n.t('common.previous') });
    prevBtn.focus();
    expect(document.activeElement).toBe(prevBtn);

    await queryClient.refetchQueries({
      queryKey: [
        'access-control',
        'https://example.test',
        'manager-session',
        'site-alpha',
        'zone-history',
        20,
      ],
    });
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain(i18n.t('errors.sessionExpired')),
    );
    const heading = screen.getByRole('heading', {
      name: i18n.t('zone_decision_history.zone_entry_decision_history'),
    });
    expect(document.activeElement).toBe(heading);

    // Subcase C: focus is on outside input -> background 403 MUST NOT steal focus from outside control
    unmount();
    listSpy
      .mockResolvedValueOnce(makePage(0, 45))
      .mockResolvedValueOnce(makePage(20, 45))
      .mockRejectedValueOnce(new ApiError('http', 'Forbidden', 403));

    const second = renderHistory({ siteId: 'site-beta' }, { withOutsideControl: true });
    const navBeta = await screen.findByRole('navigation', { name: paginationNavName() });
    await user.click(within(navBeta).getByRole('button', { name: i18n.t('common.next') }));
    await waitFor(() => expect(within(navBeta).getByText(/21–40 of 45/)).toBeTruthy());

    const outsideInput = screen.getByLabelText('Outside field');
    await user.click(outsideInput);
    expect(document.activeElement).toBe(outsideInput);

    await second.queryClient.refetchQueries({
      queryKey: [
        'access-control',
        'https://example.test',
        'manager-session',
        'site-beta',
        'zone-history',
        20,
      ],
    });
    await screen.findByRole('alert');
    expect(screen.queryByRole('table')).toBeNull();
    expect(document.activeElement).toBe(outsideInput);
  });
});
