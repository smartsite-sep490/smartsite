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

const API_URL = 'https://example.test';
const SESSION = 'manager-session';
const SITE_ALPHA = 'site-alpha';
const SITE_BETA = 'site-beta';

const client = new SmartSiteManagementClient(API_URL);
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
    siteId: SITE_ALPHA,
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

const historyKey = (offset: number, siteId = SITE_ALPHA, sessionScope = SESSION) =>
  ['access-control', API_URL, sessionScope, siteId, 'zone-history', offset] as const;
const historyPrefix = (siteId = SITE_ALPHA, sessionScope = SESSION) =>
  ['access-control', API_URL, sessionScope, siteId, 'zone-history'] as const;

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
    apiUrl: API_URL,
    token: 'mock-token',
    siteId: SITE_ALPHA,
    sessionScope: SESSION,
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
  let view = render(renderTree(baseProps));
  return {
    queryClient,
    unmount: () => view.unmount(),
    rerenderWith(nextProps: Partial<Parameters<typeof ZoneDecisionHistory>[0]>) {
      view.rerender(renderTree({ ...baseProps, ...nextProps }));
    },
    remount(nextProps?: Partial<Parameters<typeof ZoneDecisionHistory>[0]>) {
      view.unmount();
      view = render(renderTree({ ...baseProps, ...nextProps }));
    },
  };
}

const tableGroupName = () => i18n.t('zoneDecisionHistory.tableRegion', { ns: SAFETY_NAMESPACE });
const paginationNavName = () =>
  i18n.t('zoneDecisionHistory.paginationLabel', { ns: SAFETY_NAMESPACE });
const historyHeadingName = () => i18n.t('zone_decision_history.zone_entry_decision_history');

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

    const heading = await screen.findByRole('heading', { name: historyHeadingName() });
    expect(heading.className).toContain('scroll-mt-20');
    const section = heading.closest('section');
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
      .mockImplementationOnce(() => new Promise((resolve) => (resolvePage2 = resolve)))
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

    // Keyboard Enter on Next keeps focus on Next while page 2 is in flight (no BODY focus drop)
    nextBtn.focus();
    await user.keyboard('{Enter}');
    expect(listSpy).toHaveBeenLastCalledWith('mock-token', SITE_ALPHA, { offset: 20, limit: 20 });
    expect(document.activeElement).toBe(nextBtn);
    expect(nextBtn.getAttribute('aria-busy')).toBe('true');

    // Duplicate Enter while fetching does not fire another request
    await user.keyboard('{Enter}');
    expect(listSpy).toHaveBeenCalledTimes(2);

    resolvePage2?.(makePage(20, 45));
    await waitFor(() => expect(within(nav).getByText(/21–40 of 45/)).toBeTruthy());
    expect(document.activeElement).toBe(nextBtn);

    // Advance to final page (3 of 3): Next disables without aria-busy, focus hands off to Previous
    await user.keyboard('{Enter}');
    await waitFor(() => expect(within(nav).getByText(/41–45 of 45/)).toBeTruthy());
    expect((nextBtn as HTMLButtonElement).disabled).toBe(true);
    expect(nextBtn.getAttribute('aria-busy')).toBeNull();
    expect(document.activeElement).toBe(prevBtn);

    // Switch to Vietnamese and verify translated summary and controls remain accurate
    await i18n.changeLanguage('vi');
    await waitFor(() => {
      expect(screen.getByRole('navigation', { name: paginationNavName() })).toBeTruthy();
      expect(within(nav).getByText(/41–45 trên 45/)).toBeTruthy();
      expect(within(nav).getByText(/Trang 3 trên 3/)).toBeTruthy();
    });

    // Step back to page 1 via Previous: Previous disables cleanly and hands focus to Next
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
      .mockImplementationOnce(() => new Promise((resolve) => (resolveRetry = resolve)));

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

    const alert = await screen.findByRole('alert');
    expect(
      (within(nav).getByRole('button', { name: i18n.t('common.previous') }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
    expect(
      (within(nav).getByRole('button', { name: i18n.t('common.next') }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);

    // Retry page 2 returns out-of-range empty page (total shrank 25 -> 12): show pageEmpty, not site empty
    await user.click(within(alert).getByRole('button', { name: i18n.t('common.retry') }));
    await screen.findByText(i18n.t('zoneDecisionHistory.pageEmpty', { ns: SAFETY_NAMESPACE }));
    expect(
      screen.queryByText(i18n.t('zone_decision_history.no_entry_decisions_at_this_site')),
    ).toBeNull();
    expect(screen.queryByRole('table')).toBeNull();

    await i18n.changeLanguage('vi');
    await waitFor(() =>
      expect(
        screen.getByText(i18n.t('zoneDecisionHistory.pageEmpty', { ns: SAFETY_NAMESPACE })),
      ).toBeTruthy(),
    );

    // Previous recovers to page 1 (total 12 <= 20): <nav> unmounts, focus lands on scrollRegion
    const viPrevBtn = within(nav).getByRole('button', { name: i18n.t('common.previous') });
    viPrevBtn.focus();
    await user.keyboard('{Enter}');
    await waitFor(() =>
      expect(listSpy).toHaveBeenLastCalledWith('mock-token', SITE_ALPHA, { offset: 0, limit: 20 }),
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
    const listSpy = vi
      .spyOn(client, 'listZoneEntryDecisions')
      .mockResolvedValueOnce(makePage(0, 25))
      .mockRejectedValueOnce(new ApiError('http', 'Forbidden', 403));

    const user = userEvent.setup();
    const { queryClient } = renderHistory();

    expect(within(await screen.findByRole('table')).getByText('WKR-001')).toBeTruthy();
    await queryClient.invalidateQueries({ queryKey: historyPrefix() });

    expect((await screen.findByRole('alert')).textContent).toContain(i18n.t('errors.forbidden'));
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.queryByRole('navigation')).toBeNull();

    await i18n.changeLanguage('vi');
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain(i18n.t('errors.forbidden')),
    );

    let resolveRecovery: ((value: Page<ZoneEntryDecisionResponse>) => void) | undefined;
    listSpy.mockImplementationOnce(() => new Promise((resolve) => (resolveRecovery = resolve)));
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

    await user.keyboard('{Enter}');
    expect(listSpy).toHaveBeenCalledTimes(callsBeforeRetry + 1);

    resolveRecovery?.(makePage(0, 2));
    const scrollRegion = await screen.findByRole('group', { name: tableGroupName() });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(document.activeElement).toBe(scrollRegion);
  });

  it('keeps revoked rows hidden when Retry after 403 fails with 503 or network error and restores rows only after a fresh 200', async () => {
    vi.spyOn(client, 'listZoneEntryDecisions')
      .mockResolvedValueOnce(makePage(0, 25))
      .mockRejectedValueOnce(new ApiError('http', 'Forbidden', 403))
      .mockRejectedValueOnce(new ApiError('http', 'Service Unavailable', 503))
      .mockRejectedValueOnce(new ApiError('network', 'Network offline'))
      .mockResolvedValueOnce(makePage(0, 2));

    const user = userEvent.setup();
    const { queryClient } = renderHistory();

    await screen.findByRole('table');
    await queryClient.invalidateQueries({ queryKey: historyPrefix() });
    const forbiddenAlert = await screen.findByRole('alert');
    expect(forbiddenAlert.textContent).toContain(i18n.t('errors.forbidden'));

    // Retry fails with transient 503 -> stale revoked WKR-001 rows & pagination MUST STAY HIDDEN
    await user.click(within(forbiddenAlert).getByRole('button', { name: i18n.t('common.retry') }));
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain(i18n.t('errors.unavailable')),
    );
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.queryByText('WKR-001')).toBeNull();
    expect(screen.queryByRole('navigation')).toBeNull();

    // Retry fails with statusless network error -> stale revoked rows MUST STILL STAY HIDDEN
    const retryAfter503 = within(screen.getByRole('alert')).getByRole('button', {
      name: i18n.t('common.retry'),
    });
    expect(document.activeElement).toBe(retryAfter503);
    await user.click(retryAfter503);
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain(i18n.t('errors.network')),
    );
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.queryByText('WKR-001')).toBeNull();
    expect(screen.queryByRole('navigation')).toBeNull();

    // Fresh 200 OK restores rows and focuses scroll container
    await user.click(
      within(screen.getByRole('alert')).getByRole('button', { name: i18n.t('common.retry') }),
    );
    const scrollRegion = await screen.findByRole('group', { name: tableGroupName() });
    expect(within(scrollRegion).getByText('WKR-001')).toBeTruthy();
    expect(document.activeElement).toBe(scrollRegion);
  });

  it('fails closed across unmount/remount of the same offset and session after 403 -> manual retry 503 until a fresh 200 succeeds', async () => {
    let rejectRemountFetch: ((error: unknown) => void) | undefined;
    const listSpy = vi
      .spyOn(client, 'listZoneEntryDecisions')
      .mockResolvedValueOnce(makePage(0, 25))
      .mockRejectedValueOnce(new ApiError('http', 'Forbidden', 403))
      .mockRejectedValueOnce(new ApiError('http', 'Service Unavailable', 503))
      .mockImplementationOnce(
        () => new Promise((_resolve, reject) => (rejectRemountFetch = reject)),
      )
      .mockResolvedValueOnce({
        items: [makeDecision(1, { id: 'decision-fresh', workerId: 'WKR-FRESH-1' })],
        total: 1,
      });

    const user = userEvent.setup();
    const { queryClient, remount } = renderHistory(
      { siteId: SITE_ALPHA, sessionScope: SESSION },
      { staleTime: 30_000 },
    );

    expect(within(await screen.findByRole('table')).getByText('WKR-001')).toBeTruthy();
    await queryClient.invalidateQueries({ queryKey: historyPrefix() });
    const forbiddenAlert = await screen.findByRole('alert');
    expect(forbiddenAlert.textContent).toContain(i18n.t('errors.forbidden'));

    // Manual Retry fails with 503 while TanStack Query still retains prior data on the entry
    await user.click(within(forbiddenAlert).getByRole('button', { name: i18n.t('common.retry') }));
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain(i18n.t('errors.unavailable')),
    );
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.queryByText('WKR-001')).toBeNull();

    // Unmount and remount at the exact same offset (0), site, and sessionScope:
    // stale WKR-001 rows MUST NOT leak while remount refetch is in flight or after it fails with 503
    remount({ siteId: SITE_ALPHA, sessionScope: SESSION });
    await waitFor(() => expect(listSpy).toHaveBeenCalledTimes(4));
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.queryByText('WKR-001')).toBeNull();
    expect(screen.queryByRole('navigation')).toBeNull();
    expect(screen.getByRole('alert').textContent).toContain(i18n.t('errors.unavailable'));

    rejectRemountFetch?.(new ApiError('http', 'Service Unavailable', 503));
    const retryAfterRemount = await waitFor(() => {
      const btn = within(screen.getByRole('alert')).getByRole('button', {
        name: i18n.t('common.retry'),
      });
      expect(btn.getAttribute('aria-disabled')).toBeNull();
      return btn;
    });
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.queryByText('WKR-001')).toBeNull();
    expect(screen.queryByRole('navigation')).toBeNull();

    // Only a fresh 200 OK restores the table with fresh data
    await user.click(retryAfterRemount);
    const scrollRegion = await screen.findByRole('group', { name: tableGroupName() });
    expect(within(scrollRegion).getByText('WKR-FRESH-1')).toBeTruthy();
    expect(screen.queryByText('WKR-001')).toBeNull();
    expect(document.activeElement).toBe(scrollRegion);
  });

  it('recovers focus without duplicating requests when Retry is pressed while a refetch is already in flight', async () => {
    let resolveExternalRefetch: ((value: Page<ZoneEntryDecisionResponse>) => void) | undefined;
    const listSpy = vi
      .spyOn(client, 'listZoneEntryDecisions')
      .mockResolvedValueOnce(makePage(0, 25))
      .mockRejectedValueOnce(new ApiError('http', 'Service Unavailable', 503))
      .mockImplementationOnce(() => new Promise((resolve) => (resolveExternalRefetch = resolve)));

    const user = userEvent.setup();
    const { queryClient } = renderHistory();

    await screen.findByRole('table');
    await queryClient.invalidateQueries({ queryKey: historyPrefix() });
    const retryBtn = within(await screen.findByRole('alert')).getByRole('button', {
      name: i18n.t('common.retry'),
    });

    void queryClient.refetchQueries({ queryKey: historyKey(0) });
    await waitFor(() => expect(retryBtn.getAttribute('aria-disabled')).toBe('true'));
    expect(listSpy).toHaveBeenCalledTimes(3);

    retryBtn.focus();
    await user.keyboard('{Enter}');
    expect(listSpy).toHaveBeenCalledTimes(3);

    resolveExternalRefetch?.(makePage(0, 25));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(document.activeElement).toBe(screen.getByRole('group', { name: tableGroupName() }));
  });

  it('allows pagination while a background poll is silently refreshing a healthy populated page', async () => {
    let resolveBackgroundPoll: ((value: Page<ZoneEntryDecisionResponse>) => void) | undefined;
    const listSpy = vi
      .spyOn(client, 'listZoneEntryDecisions')
      .mockResolvedValueOnce(makePage(0, 45))
      .mockImplementationOnce(() => new Promise((resolve) => (resolveBackgroundPoll = resolve)))
      .mockResolvedValueOnce(makePage(20, 45));

    const user = userEvent.setup();
    const { queryClient } = renderHistory();

    const nav = await screen.findByRole('navigation', { name: paginationNavName() });
    void queryClient.refetchQueries({ queryKey: historyKey(0) });
    await waitFor(() => expect(listSpy).toHaveBeenCalledTimes(2));

    const nextBtn = within(nav).getByRole('button', { name: i18n.t('common.next') });
    expect((nextBtn as HTMLButtonElement).disabled).toBe(false);
    expect(nextBtn.getAttribute('aria-disabled')).toBeNull();

    nextBtn.focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(within(nav).getByText(/21–40 of 45/)).toBeTruthy());

    resolveBackgroundPoll?.(makePage(0, 45));
    expect(within(nav).getByText(/21–40 of 45/)).toBeTruthy();
  });

  it('clears stale pending focus on cached page hops (staleTime: 30_000) and never steals focus from outside controls', async () => {
    const listSpy = vi
      .spyOn(client, 'listZoneEntryDecisions')
      .mockImplementation(async (_token, _siteId, options) => makePage(options?.offset ?? 0, 80));

    const user = userEvent.setup();
    const { queryClient } = renderHistory(undefined, {
      staleTime: 30_000,
      withOutsideControl: true,
    });

    const nav = await screen.findByRole('navigation', { name: paginationNavName() });
    const prevBtn = within(nav).getByRole('button', { name: i18n.t('common.previous') });
    const nextBtn = within(nav).getByRole('button', { name: i18n.t('common.next') });

    await user.click(nextBtn);
    await waitFor(() => expect(within(nav).getByText(/Page 2 of 4/)).toBeTruthy());
    await user.click(nextBtn);
    await waitFor(() => expect(within(nav).getByText(/Page 3 of 4/)).toBeTruthy());
    await user.click(prevBtn);
    await waitFor(() => expect(within(nav).getByText(/Page 2 of 4/)).toBeTruthy());
    await user.click(nextBtn);
    await waitFor(() => expect(within(nav).getByText(/Page 3 of 4/)).toBeTruthy());

    const outsideInput = screen.getByLabelText('Outside field');
    await user.click(outsideInput);
    expect(document.activeElement).toBe(outsideInput);

    listSpy.mockResolvedValueOnce(makePage(40, 45));
    await queryClient.refetchQueries({ queryKey: historyKey(40) });
    await waitFor(() => expect((nextBtn as HTMLButtonElement).disabled).toBe(true));
    expect(document.activeElement).toBe(outsideInput);
  });

  it('does not steal focus from outside controls when an in-flight retry finishes after the user tabbed away', async () => {
    let resolveRetry: ((value: Page<ZoneEntryDecisionResponse>) => void) | undefined;
    vi.spyOn(client, 'listZoneEntryDecisions')
      .mockRejectedValueOnce(new Error('Temporary error'))
      .mockImplementationOnce(() => new Promise((resolve) => (resolveRetry = resolve)));

    const user = userEvent.setup();
    renderHistory(undefined, { withOutsideControl: true });

    await user.click(
      within(await screen.findByRole('alert')).getByRole('button', {
        name: i18n.t('common.retry'),
      }),
    );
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
    const { rerenderWith } = renderHistory({ siteId: SITE_ALPHA });

    const nav = await screen.findByRole('navigation', { name: paginationNavName() });
    await user.click(within(nav).getByRole('button', { name: i18n.t('common.next') }));
    await waitFor(() =>
      expect(listSpy).toHaveBeenLastCalledWith('mock-token', SITE_ALPHA, { offset: 20, limit: 20 }),
    );

    rerenderWith({ siteId: SITE_BETA });
    await waitFor(() =>
      expect(listSpy).toHaveBeenLastCalledWith('mock-token', SITE_BETA, { offset: 0, limit: 20 }),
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
        if ((options?.offset ?? 0) === 20) throw new ApiError('http', 'Forbidden', 403);
        const alphaPage1Calls = listSpy.mock.calls.filter(
          (c) => c[1] === SITE_ALPHA && (c[2]?.offset ?? 0) === 0,
        ).length;
        if (siteId === SITE_ALPHA && alphaPage1Calls === 1) return makePage(0, 45);
        return new Promise<Page<ZoneEntryDecisionResponse>>(
          (resolve) => (resolveAlphaReturn = resolve),
        );
      });

    const user = userEvent.setup();
    const { queryClient, remount } = renderHistory({ siteId: SITE_ALPHA }, { staleTime: 30_000 });
    queryClient.setQueryData(historyKey(0, SITE_BETA), {
      items: [makeDecision(1, { siteId: SITE_BETA, workerId: 'BETA-WKR-1' })],
      total: 1,
    });

    expect(within(await screen.findByRole('table')).getByText('WKR-001')).toBeTruthy();
    const nav = screen.getByRole('navigation', { name: paginationNavName() });
    await user.click(within(nav).getByRole('button', { name: i18n.t('common.next') }));
    await screen.findByRole('alert');

    // Sibling site-beta cache MUST remain untouched on site-scoped 403
    expect(queryClient.getQueryData(historyKey(0, SITE_BETA))).toBeTruthy();

    // Remount site-alpha at offset 0 within staleTime: stale WKR-001 must NOT render
    remount({ siteId: SITE_ALPHA });
    expect(screen.queryByText('WKR-001')).toBeNull();
    expect(screen.queryByRole('table')).toBeNull();
    expect(await screen.findByRole('status')).toBeTruthy();
    await waitFor(() =>
      expect(
        listSpy.mock.calls.filter((c) => c[1] === SITE_ALPHA && (c[2]?.offset ?? 0) === 0),
      ).toHaveLength(2),
    );

    resolveAlphaReturn?.({ items: [], total: 0 });
    await screen.findByText(i18n.t('zone_decision_history.no_entry_decisions_at_this_site'));
  });

  it('evicts cached zone-history across sibling pages and sites in the same session on 401 while keeping other sessions and non-history queries isolated', async () => {
    vi.spyOn(client, 'listZoneEntryDecisions')
      .mockResolvedValueOnce(makePage(0, 25))
      .mockRejectedValueOnce(new ApiError('http', 'Unauthorized', 401));

    const { queryClient } = renderHistory({ siteId: SITE_ALPHA }, { staleTime: 30_000 });
    const alphaPage2Key = historyKey(20, SITE_ALPHA);
    const betaHistoryKey = historyKey(0, SITE_BETA);
    const betaSetupKey = ['access-control', API_URL, SESSION, SITE_BETA, 'access-setup'] as const;
    const otherSessionKey = historyKey(0, SITE_ALPHA, 'other-session');
    queryClient.setQueryData(alphaPage2Key, makePage(20, 25));
    queryClient.setQueryData(betaHistoryKey, makePage(0, 2));
    queryClient.setQueryData(betaSetupKey, { marker: 'keep-setup' });
    queryClient.setQueryData(otherSessionKey, makePage(0, 2));

    await screen.findByRole('table');
    await queryClient.refetchQueries({ queryKey: historyKey(0) });
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain(i18n.t('errors.sessionExpired')),
    );

    expect(queryClient.getQueryData(alphaPage2Key)).toBeUndefined();
    expect(queryClient.getQueryData(betaHistoryKey)).toBeUndefined();
    expect(queryClient.getQueryData(otherSessionKey)).toBeTruthy();
    expect(queryClient.getQueryData(betaSetupKey)).toEqual({ marker: 'keep-setup' });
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
      .mockImplementationOnce(() => new Promise((resolve) => (resolvePage2Refetch = resolve)));

    const user = userEvent.setup();
    const { queryClient, remount } = renderHistory(undefined, { staleTime: 30_000 });

    const nav1 = await screen.findByRole('navigation', { name: paginationNavName() });
    await user.click(within(nav1).getByRole('button', { name: i18n.t('common.next') }));
    await waitFor(() => expect(within(nav1).getByText(/21–40 of 45/)).toBeTruthy());
    await queryClient.invalidateQueries({ queryKey: historyKey(20) });
    await screen.findByRole('alert');

    // Subcase A: Next into cached 403 page 2 -> refetch returns 200 OK -> focus lands on scrollRegion
    remount();
    const nextBtn2 = within(
      await screen.findByRole('navigation', { name: paginationNavName() }),
    ).getByRole('button', { name: i18n.t('common.next') });
    nextBtn2.focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(listSpy).toHaveBeenCalledTimes(5));

    resolvePage2Refetch?.(makePage(20, 45));
    const scrollRegion = await screen.findByRole('group', { name: tableGroupName() });
    await waitFor(() => expect(document.activeElement).toBe(scrollRegion));

    // Subcase B: Next into cached 403 page 2 -> refetch returns 401 -> focus lands on heading
    listSpy
      .mockRejectedValueOnce(new ApiError('http', 'Forbidden', 403))
      .mockResolvedValueOnce(makePage(0, 45))
      .mockImplementationOnce(
        () => new Promise((_resolve, reject) => (rejectPage2Refetch = reject)),
      );
    await queryClient.invalidateQueries({ queryKey: historyKey(20) });
    await screen.findByRole('alert');

    remount();
    const nextBtn3 = within(
      await screen.findByRole('navigation', { name: paginationNavName() }),
    ).getByRole('button', { name: i18n.t('common.next') });
    nextBtn3.focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(listSpy).toHaveBeenCalledTimes(8));

    rejectPage2Refetch?.(new ApiError('http', 'Unauthorized', 401));
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain(i18n.t('errors.sessionExpired')),
    );
    expect(document.activeElement).toBe(
      screen.getByRole('heading', { name: historyHeadingName() }),
    );
  });

  it('returns focus to the heading when session expiry removes a focused retry button', async () => {
    vi.spyOn(client, 'listZoneEntryDecisions')
      .mockRejectedValueOnce(new ApiError('http', 'Forbidden', 403))
      .mockRejectedValueOnce(new ApiError('http', 'Unauthorized', 401));
    const { queryClient } = renderHistory();
    const retry = await screen.findByRole('button', { name: i18n.t('common.retry') });
    retry.focus();
    await queryClient.refetchQueries({ queryKey: historyKey(0) });
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain(i18n.t('errors.sessionExpired')),
    );
    expect(document.activeElement).toBe(
      screen.getByRole('heading', { name: historyHeadingName() }),
    );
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
    const { queryClient, remount } = renderHistory(undefined, { withOutsideControl: true });

    const nav = await screen.findByRole('navigation', { name: paginationNavName() });
    await user.click(within(nav).getByRole('button', { name: i18n.t('common.next') }));
    await waitFor(() => expect(within(nav).getByText(/21–40 of 45/)).toBeTruthy());

    // Subcase A: focus in scrollRegion -> background 403 -> focus moves to Retry
    const scrollRegion = screen.getByRole('group', { name: tableGroupName() });
    scrollRegion.focus();
    await queryClient.refetchQueries({ queryKey: historyKey(20) });
    const retryBtn = await waitFor(() =>
      within(screen.getByRole('alert')).getByRole('button', { name: i18n.t('common.retry') }),
    );
    expect(document.activeElement).toBe(retryBtn);

    // Subcase B: focus in Previous -> background 401 -> focus moves to heading
    await user.click(retryBtn);
    const prevBtn = within(
      await screen.findByRole('navigation', { name: paginationNavName() }),
    ).getByRole('button', { name: i18n.t('common.previous') });
    prevBtn.focus();
    await queryClient.refetchQueries({ queryKey: historyKey(20) });
    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain(i18n.t('errors.sessionExpired')),
    );
    expect(document.activeElement).toBe(
      screen.getByRole('heading', { name: historyHeadingName() }),
    );

    // Subcase C: focus on outside input -> background 403 MUST NOT steal outside focus
    listSpy
      .mockResolvedValueOnce(makePage(0, 45))
      .mockResolvedValueOnce(makePage(20, 45))
      .mockRejectedValueOnce(new ApiError('http', 'Forbidden', 403));
    remount({ siteId: SITE_BETA });

    const navBeta = await screen.findByRole('navigation', { name: paginationNavName() });
    await user.click(within(navBeta).getByRole('button', { name: i18n.t('common.next') }));
    await waitFor(() => expect(within(navBeta).getByText(/21–40 of 45/)).toBeTruthy());

    const outsideInput = screen.getByLabelText('Outside field');
    await user.click(outsideInput);
    await queryClient.refetchQueries({ queryKey: historyKey(20, SITE_BETA) });
    await screen.findByRole('alert');
    expect(screen.queryByRole('table')).toBeNull();
    expect(document.activeElement).toBe(outsideInput);
  });
});
