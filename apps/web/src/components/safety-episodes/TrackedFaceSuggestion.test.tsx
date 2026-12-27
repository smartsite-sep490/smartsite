// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  TrackedEpisodeDetail,
  TrackedEpisodeObservationPage,
} from '@smartsite/contracts/tracked-episode-frames';
import i18n from '../../i18n';
import { FrameInboxCards, type FrameInboxItem } from '../../FrameInboxCards';
import { PpeInboxBellPreview } from '../../features/notifications/PpeInboxBellPreview';
import { TrackedEpisodeEvidenceWorkspace } from './TrackedEpisodeEvidenceWorkspace';
import {
  TrackedFaceSuggestionBadge,
  FrameCachedFaceSuggestionsSummary,
} from './TrackedFaceSuggestionBadge';
import type { CachedSafetyFaceSuggestion } from './tracked-face-suggestion-catalog';

const SITE_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_SITE_ID = '22222222-2222-4222-8222-222222222222';
const CAMERA_ID = '33333333-3333-4333-8333-333333333333';
const EPISODE_1 = '44444444-4444-4444-8444-444444444441';
const EPISODE_2 = '44444444-4444-4444-8444-444444444442';
const EPISODE_3 = '44444444-4444-4444-8444-444444444443';
const ALERT_1 = '55555555-5555-4555-8555-555555555551';
const ALERT_2 = '55555555-5555-4555-8555-555555555552';
const ALERT_3 = '55555555-5555-4555-8555-555555555553';
const EVENT_1 = '66666666-6666-4666-8666-666666666661';
const EVENT_2 = '66666666-6666-4666-8666-666666666662';
const EVENT_3 = '66666666-6666-4666-8666-666666666663';
const WORKER_1_ID = '77777777-7777-4777-8777-777777777771';
const WORKER_2_ID = '77777777-7777-4777-8777-777777777772';
const WORKER_3_ID = '77777777-7777-4777-8777-777777777773';
const SHA_A = 'a'.repeat(64);
const SHA_B = 'b'.repeat(64);

const SUGGESTED_MF05: CachedSafetyFaceSuggestion = {
  state: 'SUGGESTED',
  purpose: 'SAFETY_MF05',
  worker: {
    id: WORKER_1_ID,
    siteId: SITE_ID,
    externalId: 'W-042',
    displayName: 'Nguyen Van Minh',
    isActive: true,
  },
  scoreBand: 'HIGH',
  identityEstablished: false,
  authorityEstablished: false,
};

const SUGGESTED_MF06_SAME_WORKER: CachedSafetyFaceSuggestion = {
  state: 'SUGGESTED',
  purpose: 'SAFETY_MF06',
  worker: {
    id: WORKER_1_ID,
    siteId: SITE_ID,
    externalId: 'W-042',
    displayName: 'Nguyen Van Minh',
    isActive: true,
  },
  scoreBand: 'MEDIUM',
  identityEstablished: false,
  authorityEstablished: false,
};

const SUGGESTED_WORKER_2: CachedSafetyFaceSuggestion = {
  state: 'SUGGESTED',
  purpose: 'SAFETY_MF05',
  worker: {
    id: WORKER_2_ID,
    siteId: SITE_ID,
    externalId: 'W-088',
    displayName: 'Tran Thi Lan',
    isActive: true,
  },
  scoreBand: 'HIGH',
  identityEstablished: false,
  authorityEstablished: false,
};

const SUGGESTED_WORKER_3: CachedSafetyFaceSuggestion = {
  state: 'SUGGESTED',
  purpose: 'SAFETY_MF06',
  worker: {
    id: WORKER_3_ID,
    siteId: SITE_ID,
    externalId: 'W-099',
    displayName: 'Le Quoc Bao',
    isActive: true,
  },
  scoreBand: 'MEDIUM',
  identityEstablished: false,
  authorityEstablished: false,
};

function createCache() {
  return new QueryClient({
    defaultOptions: {
      queries: { retry: false },
    },
  });
}

function makeTrackedDetail(episodeId = EPISODE_1): TrackedEpisodeDetail {
  return {
    episodeId,
    siteId: SITE_ID,
    cameraId: CAMERA_ID,
    subject: {
      kind: 'TRACKED',
      segmentId: 'seg-1',
      scopeSha256: SHA_A,
    },
    firstObservedAt: '2026-12-09T10:00:00.000Z',
    lastObservedAt: '2026-12-09T10:00:05.000Z',
    contentRevision: 1,
    collectionState: 'SEALED',
    findings: [
      {
        alertId: ALERT_1,
        alertType: 'PPE_VIOLATION',
        candidateSubtype: 'MISSING_HARD_HAT',
        status: 'PENDING_REVIEW',
        alertRevision: 1,
        zoneId: null,
        incidentId: null,
        observationCount: 1,
      },
    ],
  };
}

function makeObservationPage(withFrames = true): TrackedEpisodeObservationPage {
  return {
    episodeId: EPISODE_1,
    contentRevision: 1,
    throughSequence: '10',
    offset: 0,
    limit: 20,
    total: 1,
    hasMore: false,
    items: [
      {
        alertId: ALERT_1,
        eventId: EVENT_1,
        personObservationIndex: 0,
        payloadHash: SHA_B,
        sourceSequence: '10',
        capturedAt: '2026-12-09T10:00:00.000Z',
        observationIndexes: [0],
        frames: withFrames ? [{ evidenceIndex: 0, sha256: SHA_A }] : [],
      },
    ],
  };
}

function makeTrackedFrameItem(frameKey: string, cases: FrameInboxItem['cases']): FrameInboxItem {
  return {
    siteId: SITE_ID,
    cameraId: CAMERA_ID,
    frameKey,
    siteName: 'Riverside Site',
    cameraName: 'Gate Cam 01',
    capturedAt: '2026-12-09T10:00:00.000Z',
    unread: true,
    findingCount: cases.reduce((sum, item) => sum + item.findingCount, 0),
    cases,
  };
}

function makeCaseEntry(
  episodeId: string,
  alertId: string,
  eventId: string,
  faceSuggestions?: CachedSafetyFaceSuggestion[],
): FrameInboxItem['cases'][number] {
  return {
    recipientId: `rec-${episodeId}`,
    episodeId,
    findingCount: 1,
    unread: true,
    contentRevision: 1,
    ...(faceSuggestions !== undefined ? { faceSuggestions } : {}),
    source: {
      alertId,
      eventId,
      personObservationIndex: 0,
      evidenceIndex: 0,
      sha256: SHA_A,
    },
    zoneEntries: [],
  };
}

beforeEach(async () => {
  await i18n.changeLanguage('en');
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:http://api.invalid/frame');
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => undefined);
});

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  await i18n.changeLanguage('en');
});

describe('TrackedFaceSuggestionBadge — pure cached rendering & fail-closed guards', () => {
  it('renders 1 or 2 cached purposes for the same worker once in EN/VI without network calls', async () => {
    render(
      <TrackedFaceSuggestionBadge
        suggestions={[SUGGESTED_MF06_SAME_WORKER, SUGGESTED_MF05]}
        siteId={SITE_ID}
        variant="card"
      />,
    );

    const card = screen.getByTestId('tracked-face-suggestion');
    expect(card.textContent).toContain('Suggested identity');
    expect(screen.getByTestId('tracked-face-suggestion-worker-name').textContent).toBe(
      'Nguyen Van Minh',
    );
    expect(screen.getByTestId('tracked-face-suggestion-worker-code').textContent).toContain(
      'W-042',
    );
    expect(card.textContent?.match(/Nguyen Van Minh/g)).toHaveLength(1);
    expect(screen.getByTestId('tracked-face-suggestion-disclaimer').textContent).toMatch(
      /human review|unverified/i,
    );
    expect(card.getAttribute('data-suggestion-purposes')).toBe('SAFETY_MF06,SAFETY_MF05');
    expect(card.getAttribute('data-suggestion-score-band')).toBe('HIGH');

    await act(async () => {
      await i18n.changeLanguage('vi');
    });
    expect(screen.getByTestId('tracked-face-suggestion').textContent).toContain('Gợi ý danh tính');
    expect(screen.getByTestId('tracked-face-suggestion-disclaimer').textContent).toMatch(
      /chưa xác minh|nhân sự kiểm tra lại/i,
    );
  });

  it('fails closed on empty, cross-site, inactive, conflicting-worker, duplicate-purpose, or forged payloads', () => {
    const invalidCases: Array<{ label: string; suggestions: unknown }> = [
      { label: 'undefined', suggestions: undefined },
      { label: 'empty array', suggestions: [] },
      {
        label: 'cross-site worker mismatch',
        suggestions: [
          {
            ...SUGGESTED_MF05,
            worker: { ...SUGGESTED_MF05.worker, siteId: OTHER_SITE_ID },
          },
        ],
      },
      {
        label: 'inactive worker',
        suggestions: [
          {
            ...SUGGESTED_MF05,
            worker: { ...SUGGESTED_MF05.worker, isActive: false },
          },
        ],
      },
      {
        label: 'forged identityEstablished=true',
        suggestions: [{ ...SUGGESTED_MF05, identityEstablished: true }],
      },
      {
        label: 'forged authorityEstablished=true',
        suggestions: [{ ...SUGGESTED_MF05, authorityEstablished: true }],
      },
      {
        label: 'duplicate purpose in same case',
        suggestions: [SUGGESTED_MF05, SUGGESTED_MF05],
      },
      {
        label: 'conflicting worker ids in same case',
        suggestions: [SUGGESTED_MF05, { ...SUGGESTED_WORKER_2, purpose: 'SAFETY_MF06' }],
      },
      {
        label: 'more than 2 entries',
        suggestions: [SUGGESTED_MF05, SUGGESTED_MF06_SAME_WORKER, SUGGESTED_WORKER_2],
      },
      {
        label: 'non-SUGGESTED entry',
        suggestions: [{ state: 'HUMAN_REVIEWED' }],
      },
    ];

    for (const testCase of invalidCases) {
      render(
        <TrackedFaceSuggestionBadge
          suggestions={testCase.suggestions as never}
          siteId={SITE_ID}
          variant="inline"
        />,
      );
      expect(screen.queryByTestId('tracked-face-suggestion'), testCase.label).toBeNull();
      expect(screen.queryByRole('alert'), testCase.label).toBeNull();
      cleanup();
    }
  });
});

describe('FrameInboxCards & FrameInboxSubjectRow — cached faceSuggestions in collapsed rows and expanded subjects with zero inference on open', () => {
  it.each(['exact', 'missing', 'event', 'person', 'frame', 'medium'] as const)(
    'scopes names in collapsed and expanded PPE rows to %s evidence without re-running Face',
    async (mode) => {
      const cache = createCache();
      const getTrackedFaceSuggestion = vi.fn();
      const client = {
        getTrackedEpisode: vi.fn().mockResolvedValue(makeTrackedDetail(EPISODE_1)),
        readTrackedEpisodeMedia: vi.fn().mockResolvedValue({
          blob: new Blob(['jpeg'], { type: 'image/jpeg' }),
          sha256: SHA_A,
          frameSha256: SHA_A,
          representation: 'FRAME',
        }),
        readSafetyEpisodeInbox: vi.fn(),
        getTrackedFaceSuggestion,
      };

      const items: FrameInboxItem[] = [
        makeTrackedFrameItem('tracked:frame-with-cached', [
          {
            ...makeCaseEntry(EPISODE_1, ALERT_1, EVENT_1, [
              SUGGESTED_MF05,
              SUGGESTED_MF06_SAME_WORKER,
            ]),
            ppeFaceSource: { eventId: EVENT_1, personObservationIndex: 0, sha256: SHA_A },
          },
          {
            ...makeCaseEntry(EPISODE_2, ALERT_2, EVENT_2, [
              { ...SUGGESTED_WORKER_2, scoreBand: mode === 'medium' ? 'MEDIUM' : 'HIGH' },
            ]),
            ...(mode === 'missing'
              ? {}
              : {
                  ppeFaceSource: {
                    eventId: mode === 'event' ? EVENT_1 : EVENT_2,
                    personObservationIndex: mode === 'person' ? 1 : 0,
                    sha256: mode === 'frame' ? 'f'.repeat(64) : SHA_A,
                  },
                }),
          },
          {
            ...makeCaseEntry(EPISODE_3, ALERT_3, EVENT_3, [
              { ...SUGGESTED_WORKER_3, purpose: 'SAFETY_MF05', scoreBand: 'HIGH' },
            ]),
            ppeFaceSource: { eventId: EVENT_3, personObservationIndex: 0, sha256: SHA_A },
          },
        ]),
        makeTrackedFrameItem('tracked:frame-without-cached', [
          {
            ...makeCaseEntry(EPISODE_2, ALERT_2, EVENT_2),
            confirmedIdentity: {
              source: {
                alertId: ALERT_2,
                eventId: mode === 'event' ? EVENT_1 : EVENT_2,
                personObservationIndex: 0,
                evidenceIndex: 0,
              },
              worker: SUGGESTED_MF05.worker,
              verificationMethod: 'MANUAL',
            },
          },
        ]),
      ];

      render(
        <MemoryRouter>
          <QueryClientProvider client={cache}>
            <FrameInboxCards
              client={client as never}
              token="synthetic-token"
              scope="scope-inbox-cached"
              items={items}
              onRefetch={async () => undefined}
            />
          </QueryClientProvider>
        </MemoryRouter>,
      );

      const toggles = screen.getAllByTestId('frame-triage-columns');
      // Collapsed row 1 already shows cached worker names + overflow BEFORE expanding!
      const collapsedSummary = within(toggles[0]!).getByTestId('frame-summary-face-suggestions');
      expect(collapsedSummary.textContent).toContain('Suggested identity');
      expect(collapsedSummary.textContent).toContain('Nguyen Van Minh');
      expect(collapsedSummary.textContent).toContain('W-042');
      expect(collapsedSummary.textContent?.includes('Tran Thi Lan')).toBe(mode === 'exact');
      expect(collapsedSummary.textContent?.includes('W-088')).toBe(mode === 'exact');
      expect(collapsedSummary.textContent?.includes('+1 more')).toBe(mode === 'exact');
      expect(collapsedSummary.textContent).toContain('Unverified');
      // Tuan's subject pill text stays untouched
      expect(within(toggles[0]!).getByTestId('frame-summary-subjects-pill').textContent).toBe(
        '3 people to review',
      );
      // Collapsed row 2 without cached suggestions renders no face-suggestion block
      expect(within(toggles[1]!).queryByTestId('frame-summary-face-suggestions')).toBeNull();
      const verifiedRow = toggles[1]!;
      const valid = mode !== 'event';
      expect(verifiedRow.textContent?.includes('Nguyen Van Minh')).toBe(valid);
      const accessible = verifiedRow.getAttribute('aria-label')!;
      expect(accessible.includes('Manually verified')).toBe(valid);
      expect(accessible.includes('Nguyen Van Minh (W-042)')).toBe(valid);
      expect(accessible).not.toContain('Unverified');
      // Zero sub-12px classes in collapsed row
      expect(toggles[0]!.innerHTML).not.toMatch(/text-\[(?:9|10|11)px\]/);
      expect(getTrackedFaceSuggestion).not.toHaveBeenCalled();

      // Expand frame 1 -> expanded subjects show validated PPE suggestion with explicit awaiting Safety confirmation (no simultaneous Identity: Unconfirmed)
      fireEvent.click(toggles[0]!);
      const row1 = await screen.findByTestId('frame-subject-row-1');
      const row1Badge = within(row1).getByTestId('tracked-face-suggestion');
      expect(within(row1).getByTestId('frame-subject-identity-1').textContent).toBe(
        'Awaiting Safety confirmation',
      );
      expect(row1.textContent).not.toContain('Identity: Unconfirmed');
      expect(row1Badge.textContent).toContain('Nguyen Van Minh');
      expect(row1Badge.textContent).toContain('W-042');
      expect(row1Badge.getAttribute('data-suggestion-purposes')).toBe('SAFETY_MF05,SAFETY_MF06');

      const row2 = screen.getByTestId('frame-subject-row-2');
      expect(row2.textContent?.includes('Tran Thi Lan')).toBe(mode === 'exact');
      expect(within(row2).getByTestId('frame-subject-identity-2').textContent).toBe(
        mode === 'exact' ? 'Awaiting Safety confirmation' : 'Identity: Unconfirmed',
      );
      expect(screen.getByTestId('frame-expanded-workspace').innerHTML).not.toMatch(
        /text-\[(?:9|10|11)px\]/,
      );
      // Expanding NEVER triggers on-open Face inference
      expect(getTrackedFaceSuggestion).not.toHaveBeenCalled();

      // Verify VI copy in both collapsed and expanded surfaces
      await act(async () => {
        await i18n.changeLanguage('vi');
      });
      expect(
        within(toggles[0]!).getByTestId('frame-summary-face-suggestions').textContent,
      ).toContain('Gợi ý danh tính');
      expect(
        within(toggles[0]!).getByTestId('frame-summary-face-suggestions').textContent,
      ).toContain(mode === 'exact' ? '+1 khác' : 'W-099');
      expect(within(row1).getByTestId('tracked-face-suggestion').textContent).not.toContain(
        'Chưa xác minh',
      );
      expect(within(row1).getByTestId('frame-subject-identity-1').textContent).toBe(
        'Chờ Cán bộ an toàn xác nhận',
      );
      expect(row1.textContent).not.toContain('Danh tính: Chưa xác nhận');

      cache.clear();
    },
  );
});

describe('PpeInboxBellPreview — verified names in collapsed notification bell rows', () => {
  it('pairs each name with only its own PPE, keeping anonymous subjects separate', () => {
    const a = makeCaseEntry(EPISODE_1, ALERT_1, EVENT_1, [SUGGESTED_MF05]);
    const c = makeCaseEntry(EPISODE_2, ALERT_2, EVENT_2);
    render(
      <FrameCachedFaceSuggestionsSummary
        cases={[
          {
            ...a,
            ppeFaceSource: { eventId: EVENT_1, personObservationIndex: 0, sha256: SHA_A },
            ppeCandidateSubtypes: ['PPE_HARD_HAT_MISSING'],
          },
          { ...c, ppeCandidateSubtypes: ['PPE_SAFETY_VEST_MISSING'] },
        ]}
        siteId={SITE_ID}
        hideUnverifiedNames
        testId="summary"
      />,
    );
    const first = screen.getByTestId('summary-person-1');
    expect(first.textContent).toContain('Nguyen Van Minh');
    expect(first.textContent).toMatch(/hard hat/i);
    expect(first.textContent).not.toMatch(/vest/i);
    expect(first.textContent).toContain('Unverified');
    const second = screen.getByTestId('summary-person-2');
    expect(second.textContent).toMatch(/vest/i);
    expect(second.textContent).not.toMatch(/Nguyen Van Minh|hard hat/i);
  });

  it('limits bell names to verified cases and keeps unverified previews anonymous in EN/VI', async () => {
    const frameWithSuggestion = makeTrackedFrameItem('tracked:bell-frame-1', [
      makeCaseEntry(EPISODE_1, ALERT_1, EVENT_1, [SUGGESTED_MF05]),
    ]);
    const frameWithoutSuggestion = makeTrackedFrameItem('tracked:bell-frame-2', [
      makeCaseEntry(EPISODE_2, ALERT_2, EVENT_2),
    ]);

    const confirmedEntry = makeCaseEntry(EPISODE_3, ALERT_3, EVENT_3);
    const frameWithConfirmed = makeTrackedFrameItem('tracked:bell-frame-3', [
      {
        ...confirmedEntry,
        confirmedIdentity: {
          source: {
            alertId: ALERT_3,
            eventId: EVENT_3,
            personObservationIndex: 0,
            evidenceIndex: 0,
          },
          worker: SUGGESTED_MF05.worker,
          verificationMethod: 'MANUAL',
        },
      },
    ]);
    const { container } = render(
      <MemoryRouter>
        <PpeInboxBellPreview
          siteIds={[SITE_ID]}
          onNavigate={vi.fn()}
          query={
            {
              isPending: false,
              isError: false,
              isSuccess: true,
              data: {
                total: 3,
                unreadCount: 3,
                items: [frameWithSuggestion, frameWithoutSuggestion, frameWithConfirmed],
              },
            } as never
          }
        />
      </MemoryRouter>,
    );

    const rows = screen.getAllByTestId('notification-bell-ppe-frame');
    expect(rows).toHaveLength(3);
    const bellBadge = within(rows[0]!).getByTestId('bell-frame-face-suggestions');
    expect(rows[0]!.innerHTML).not.toMatch(/Nguyen Van Minh|W-042/);
    expect(bellBadge.textContent).toContain('Unverified');
    expect(within(rows[1]!).queryByTestId('bell-frame-face-suggestions')).toBeNull();
    const confirmedBadge = within(rows[2]!).getByTestId('bell-frame-face-suggestions-confirmed');
    expect(confirmedBadge.textContent).toContain('Manually verified');
    expect(confirmedBadge.textContent).toContain('Nguyen Van Minh');
    expect(within(rows[2]!).queryByTestId('bell-frame-face-suggestions')).toBeNull();
    expect(container.innerHTML).not.toMatch(/text-\[(?:9|10|11)px\]/);

    await act(async () => {
      await i18n.changeLanguage('vi');
    });
    expect(bellBadge.textContent).toContain('Chưa xác minh');
    expect(rows[0]!.innerHTML).not.toMatch(/Nguyen Van Minh|W-042/);
    expect(confirmedBadge.textContent).toContain('Đã xác minh thủ công');
  });
});

describe('TrackedEpisodeEvidenceWorkspace — never starts Face inference on open', () => {
  it('opens a tracked case without calling getTrackedFaceSuggestion and renders optional cached suggestions purely', async () => {
    const cache = createCache();
    const getTrackedFaceSuggestion = vi.fn();
    const getTrackedObservationIdentity = vi.fn();
    const client = {
      getTrackedEpisode: vi.fn().mockResolvedValue(makeTrackedDetail(EPISODE_1)),
      listTrackedEpisodeObservations: vi.fn().mockResolvedValue(makeObservationPage(true)),
      readTrackedEpisodeMedia: vi.fn(),
      getTrackedObservationIdentity,
      getTrackedFaceSuggestion,
    };

    render(
      <MemoryRouter>
        <QueryClientProvider client={cache}>
          <TrackedEpisodeEvidenceWorkspace
            client={client}
            token="synthetic-token"
            sessionScope="scope-case-1"
            apiUrl="https://api.example.test"
            siteId={SITE_ID}
            episodeId={EPISODE_1}
            cachedFaceSuggestions={[SUGGESTED_MF05]}
          />
        </QueryClientProvider>
      </MemoryRouter>,
    );

    await screen.findByTestId('tracked-workspace-capture-range');
    const card = screen.getByTestId('tracked-face-suggestion');
    expect(within(card).getByTestId('tracked-face-suggestion-worker-name').textContent).toBe(
      'Nguyen Van Minh',
    );
    expect(within(card).getByTestId('tracked-face-suggestion-worker-code').textContent).toContain(
      'W-042',
    );
    expect(getTrackedFaceSuggestion).not.toHaveBeenCalled();
    expect(getTrackedObservationIdentity).not.toHaveBeenCalled();

    cache.clear();
  });

  it('renders no face suggestion block and makes zero Face calls when cachedFaceSuggestions is omitted', async () => {
    const cache = createCache();
    const getTrackedFaceSuggestion = vi.fn();
    const client = {
      getTrackedEpisode: vi.fn().mockResolvedValue(makeTrackedDetail(EPISODE_1)),
      listTrackedEpisodeObservations: vi.fn().mockResolvedValue(makeObservationPage(true)),
      readTrackedEpisodeMedia: vi.fn(),
      getTrackedObservationIdentity: vi.fn(),
      getTrackedFaceSuggestion,
    };

    render(
      <MemoryRouter>
        <QueryClientProvider client={cache}>
          <TrackedEpisodeEvidenceWorkspace
            client={client}
            token="synthetic-token"
            sessionScope="scope-case-2"
            apiUrl="https://api.example.test"
            siteId={SITE_ID}
            episodeId={EPISODE_1}
          />
        </QueryClientProvider>
      </MemoryRouter>,
    );

    await screen.findByTestId('tracked-workspace-capture-range');
    await new Promise((r) => setTimeout(r, 30));
    expect(getTrackedFaceSuggestion).not.toHaveBeenCalled();
    expect(screen.queryByTestId('tracked-face-suggestion')).toBeNull();
    cache.clear();
  });
});

describe('confirmed identity in collapsed notifications', () => {
  it('shows the exact-source confirmed name separately from Face suggestions', () => {
    const entry = makeCaseEntry(EPISODE_1, ALERT_1, EVENT_1);
    const cases = [
      {
        ...entry,
        confirmedIdentity: {
          source: {
            alertId: ALERT_1,
            eventId: EVENT_1,
            personObservationIndex: 0,
            evidenceIndex: 0,
          },
          worker: SUGGESTED_MF05.worker,
          verificationMethod: 'MANUAL' as const,
        },
      },
    ];
    render(<FrameCachedFaceSuggestionsSummary cases={cases} siteId={SITE_ID} testId="summary" />);
    expect(screen.getByTestId('summary-confirmed').textContent).toContain('Nguyen Van Minh');
    expect(screen.getByTestId('summary-confirmed').textContent).toContain('Manually verified');
    expect(screen.getByTestId('summary-confirmed').textContent).not.toContain('Unverified');
  });

  it('separates verified workers in the inline notification summary', () => {
    const cases = [SUGGESTED_MF05, SUGGESTED_WORKER_2].map(({ worker }, i) => {
      const alertId = i ? ALERT_2 : ALERT_1;
      const eventId = i ? EVENT_2 : EVENT_1;
      return {
        ...makeCaseEntry(i ? EPISODE_2 : EPISODE_1, alertId, eventId),
        confirmedIdentity: {
          source: { alertId, eventId, personObservationIndex: 0, evidenceIndex: 0 },
          worker,
          verificationMethod: 'MANUAL' as const,
        },
      };
    });
    render(<FrameCachedFaceSuggestionsSummary cases={cases} siteId={SITE_ID} testId="summary" />);
    const badge = screen.getByTestId('summary-confirmed');
    expect(badge.textContent).toContain('Nguyen Van Minh (W-042), Tran Thi Lan (W-088)');
    expect(badge.tagName).toBe('SPAN');
  });

  it('never labels a different source, inactive worker or conflicting suggestion as confirmed', () => {
    const entry = makeCaseEntry(EPISODE_1, ALERT_1, EVENT_1);
    const identity = {
      source: { alertId: ALERT_1, eventId: EVENT_1, personObservationIndex: 0, evidenceIndex: 0 },
      worker: SUGGESTED_MF05.worker,
      verificationMethod: 'MANUAL' as const,
    };
    const { rerender } = render(
      <FrameCachedFaceSuggestionsSummary cases={[entry]} siteId={SITE_ID} testId="summary" />,
    );
    for (const value of [
      {
        ...entry,
        confirmedIdentity: { ...identity, source: { ...identity.source, eventId: EVENT_2 } },
      },
      {
        ...entry,
        confirmedIdentity: { ...identity, worker: { ...identity.worker, isActive: false } },
      },
      {
        ...entry,
        confirmedIdentity: {
          ...identity,
          worker: { ...identity.worker, siteId: '99999999-9999-4999-8999-999999999999' },
        },
      },
      { ...entry, confirmedIdentity: identity, faceSuggestions: [SUGGESTED_MF05] },
    ]) {
      rerender(
        <FrameCachedFaceSuggestionsSummary cases={[value]} siteId={SITE_ID} testId="summary" />,
      );
      expect(screen.queryByTestId('summary-confirmed')).toBeNull();
      expect(screen.queryByTestId('summary')).toBeNull();
    }
  });
});

describe('Safety expanded person identity', () => {
  it.each([true, false])(
    'matches the bell only for the exact observation (matching=%s)',
    async (matching) => {
      const entry = makeCaseEntry(EPISODE_1, ALERT_1, EVENT_1);
      const item = makeTrackedFrameItem('tracked:confirmed-detail', [
        {
          ...entry,
          confirmedIdentity: {
            source: {
              alertId: ALERT_1,
              eventId: EVENT_1,
              personObservationIndex: matching ? 0 : 2,
              evidenceIndex: 0,
            },
            worker: SUGGESTED_MF05.worker,
            verificationMethod: 'MANUAL',
          },
        },
      ]);
      const client = {
        getTrackedEpisode: vi.fn().mockResolvedValue(makeTrackedDetail(EPISODE_1)),
        readTrackedEpisodeMedia: vi.fn().mockResolvedValue({
          blob: new Blob(['jpeg'], { type: 'image/jpeg' }),
          sha256: SHA_A,
          frameSha256: SHA_A,
          representation: 'FRAME',
        }),
        readSafetyEpisodeInbox: vi.fn(),
        getTrackedFaceSuggestion: vi.fn(),
      };
      render(
        <MemoryRouter>
          <QueryClientProvider client={createCache()}>
            <FrameInboxCards
              client={client as never}
              token="synthetic-token"
              scope="detail"
              items={[item]}
              onRefetch={async () => undefined}
            />
          </QueryClientProvider>
        </MemoryRouter>,
      );
      fireEvent.click(screen.getByTestId('frame-triage-columns'));
      const identity = await screen.findByTestId('frame-subject-identity-1');
      if (matching) {
        expect(identity.textContent).toContain('Nguyen Van Minh');
        expect(identity.textContent).toContain('W-042');
        expect(identity.textContent).not.toContain('Unconfirmed');
      } else expect(identity.textContent).toBe('Identity: Unconfirmed');
      expect(client.getTrackedFaceSuggestion).not.toHaveBeenCalled();
    },
  );
});

it.each([
  'exact',
  'legacy',
  'other-person',
  'lower-score',
  'zone-only',
  'other-frame',
  'wrong-site',
] as const)(
  'shows an explicitly unverified automatic PPE name on the Safety bell only for an exact source (%s)',
  async (mode) => {
    const suggestion = {
      ...SUGGESTED_MF05,
      ...(mode === 'lower-score' ? { scoreBand: 'MEDIUM' as const } : {}),
      ...(mode === 'zone-only' ? { purpose: 'SAFETY_MF06' as const } : {}),
      ...(mode === 'wrong-site'
        ? { worker: { ...SUGGESTED_MF05.worker, siteId: OTHER_SITE_ID } }
        : {}),
    };
    const entry = makeCaseEntry(EPISODE_1, ALERT_1, EVENT_1, [suggestion]);
    const source = entry.source!;
    const scoped = {
      ...entry,
      ...(mode === 'legacy'
        ? {}
        : {
            ppeFaceSource: {
              eventId: source.eventId,
              personObservationIndex: mode === 'other-person' ? 3 : source.personObservationIndex,
              sha256: mode === 'other-frame' ? 'f'.repeat(64) : source.sha256,
            },
          }),
    };
    render(
      <FrameCachedFaceSuggestionsSummary
        cases={[scoped]}
        siteId={SITE_ID}
        testId="summary"
        hideUnverifiedNames
      />,
    );
    expect(document.body.textContent?.includes('Nguyen Van Minh')).toBe(mode === 'exact');
    expect(screen.queryByTestId('summary-confirmed')).toBeNull();
    if (mode === 'exact') expect(screen.getByTestId('summary').textContent).toContain('Unverified');
  },
);
