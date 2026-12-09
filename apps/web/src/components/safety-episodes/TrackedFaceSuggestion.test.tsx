// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@smartsite/api-client';
import type {
  TrackedEpisodeDetail,
  TrackedEpisodeObservationPage,
  TrackedFaceSuggestion,
} from '@smartsite/contracts/tracked-episode-frames';
import i18n from '../../i18n';
import { FrameInboxCards, type FrameInboxItem } from '../../FrameInboxCards';
import { TrackedEpisodeEvidenceWorkspace } from './TrackedEpisodeEvidenceWorkspace';
import { TrackedFaceSuggestionBadge } from './TrackedFaceSuggestionBadge';

const SITE_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_SITE_ID = '22222222-2222-4222-8222-222222222222';
const CAMERA_ID = '33333333-3333-4333-8333-333333333333';
const EPISODE_1 = '44444444-4444-4444-8444-444444444441';
const EPISODE_2 = '44444444-4444-4444-8444-444444444442';
const ALERT_1 = '55555555-5555-4555-8555-555555555551';
const ALERT_2 = '55555555-5555-4555-8555-555555555552';
const EVENT_1 = '66666666-6666-4666-8666-666666666661';
const EVENT_2 = '66666666-6666-4666-8666-666666666662';
const WORKER_ID = '77777777-7777-4777-8777-777777777777';
const SHA_A = 'a'.repeat(64);
const SHA_B = 'b'.repeat(64);

const SUGGESTED_MF05: TrackedFaceSuggestion = {
  state: 'SUGGESTED',
  purpose: 'SAFETY_MF05',
  worker: {
    id: WORKER_ID,
    siteId: SITE_ID,
    externalId: 'W-042',
    displayName: 'Nguyen Van Minh',
    isActive: true,
  },
  scoreBand: 'HIGH',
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

function makeTrackedFrameItem(
  frameKey: string,
  episodeId: string,
  alertId: string,
  eventId: string,
  withSource = true,
): FrameInboxItem {
  return {
    siteId: SITE_ID,
    cameraId: CAMERA_ID,
    frameKey,
    siteName: 'Riverside Site',
    cameraName: 'Gate Cam 01',
    capturedAt: '2026-12-09T10:00:00.000Z',
    unread: true,
    findingCount: 1,
    cases: [
      {
        recipientId: `rec-${episodeId}`,
        episodeId,
        findingCount: 1,
        unread: true,
        contentRevision: 1,
        source: withSource
          ? {
              alertId,
              eventId,
              personObservationIndex: 0,
              evidenceIndex: 0,
              sha256: SHA_A,
            }
          : null,
        zoneEntries: [],
      },
    ],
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

describe('TrackedFaceSuggestionBadge — isolated contract states & fail-closed guards', () => {
  it('renders SUGGESTED worker displayName and externalId in EN/VI with unverified disclaimer and never upgrades to human confirmed', async () => {
    const cache = createCache();
    const getTrackedFaceSuggestion = vi.fn().mockResolvedValue(SUGGESTED_MF05);
    const client = { getTrackedFaceSuggestion };

    render(
      <QueryClientProvider client={cache}>
        <TrackedFaceSuggestionBadge
          client={client}
          token="synthetic-token"
          scopeKey="scope-1"
          apiUrl="https://api.example.test"
          siteId={SITE_ID}
          episodeId={EPISODE_1}
          source={{
            alertId: ALERT_1,
            eventId: EVENT_1,
            personObservationIndex: 0,
            evidenceIndex: 0,
          }}
          variant="card"
        />
      </QueryClientProvider>,
    );

    const card = await screen.findByTestId('tracked-face-suggestion');
    expect(card.textContent).toContain('Suggested identity');
    expect(screen.getByTestId('tracked-face-suggestion-worker-name').textContent).toBe(
      'Nguyen Van Minh',
    );
    expect(screen.getByTestId('tracked-face-suggestion-worker-code').textContent).toContain(
      'W-042',
    );
    expect(screen.getByTestId('tracked-face-suggestion-disclaimer').textContent).toMatch(
      /human review|unverified/i,
    );
    expect(card.getAttribute('data-suggestion-purpose')).toBe('SAFETY_MF05');
    expect(card.getAttribute('data-suggestion-score-band')).toBe('HIGH');

    await act(async () => {
      await i18n.changeLanguage('vi');
    });
    expect(screen.getByTestId('tracked-face-suggestion').textContent).toContain('Gợi ý danh tính');
    expect(screen.getByTestId('tracked-face-suggestion-disclaimer').textContent).toMatch(
      /chưa xác minh|nhân sự kiểm tra lại/i,
    );
    expect(getTrackedFaceSuggestion).toHaveBeenCalledTimes(1);
    expect(getTrackedFaceSuggestion).toHaveBeenCalledWith(
      'synthetic-token',
      SITE_ID,
      EPISODE_1,
      {
        alertId: ALERT_1,
        eventId: EVENT_1,
        personObservationIndex: 0,
        evidenceIndex: 0,
      },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    cache.clear();
  });

  it('suppresses AI suggestion on HUMAN_REVIEWED and renders a distinct manual-review notice', async () => {
    const cache = createCache();
    const client = {
      getTrackedFaceSuggestion: vi
        .fn()
        .mockResolvedValue({ state: 'HUMAN_REVIEWED' } satisfies TrackedFaceSuggestion),
    };

    render(
      <QueryClientProvider client={cache}>
        <TrackedFaceSuggestionBadge
          client={client}
          token="synthetic-token"
          scopeKey="scope-1"
          apiUrl="https://api.example.test"
          siteId={SITE_ID}
          episodeId={EPISODE_1}
          source={{
            alertId: ALERT_1,
            eventId: EVENT_1,
            personObservationIndex: 0,
            evidenceIndex: 0,
          }}
          variant="card"
        />
      </QueryClientProvider>,
    );

    const reviewed = await screen.findByTestId('tracked-face-suggestion-human-reviewed');
    expect(reviewed.textContent).toMatch(/manual identity/i);
    expect(screen.queryByTestId('tracked-face-suggestion')).toBeNull();

    await act(async () => {
      await i18n.changeLanguage('vi');
    });
    expect(screen.getByTestId('tracked-face-suggestion-human-reviewed').textContent).toMatch(
      /định danh thủ công/i,
    );
    cache.clear();
  });

  it('fails closed without retrying on UNAVAILABLE, API errors, or malformed/mismatched payloads', async () => {
    const cases: Array<{ label: string; mock: () => Promise<unknown> }> = [
      { label: 'UNAVAILABLE', mock: async () => ({ state: 'UNAVAILABLE' }) },
      {
        label: '503 error',
        mock: async () => Promise.reject(new ApiError('http', 'Unavailable', 503)),
      },
      {
        label: 'cross-site worker mismatch',
        mock: async () => ({
          ...SUGGESTED_MF05,
          worker: { ...SUGGESTED_MF05.worker, siteId: OTHER_SITE_ID },
        }),
      },
      {
        label: 'inactive worker',
        mock: async () => ({
          ...SUGGESTED_MF05,
          worker: { ...SUGGESTED_MF05.worker, isActive: false },
        }),
      },
      {
        label: 'forged identityEstablished=true',
        mock: async () => ({
          ...SUGGESTED_MF05,
          identityEstablished: true,
        }),
      },
    ];

    for (const testCase of cases) {
      const cache = createCache();
      const getTrackedFaceSuggestion = vi.fn(testCase.mock);
      render(
        <QueryClientProvider client={cache}>
          <TrackedFaceSuggestionBadge
            client={{ getTrackedFaceSuggestion: getTrackedFaceSuggestion as never }}
            token="synthetic-token"
            scopeKey={`scope-${testCase.label}`}
            apiUrl="https://api.example.test"
            siteId={SITE_ID}
            episodeId={EPISODE_1}
            source={{
              alertId: ALERT_1,
              eventId: EVENT_1,
              personObservationIndex: 0,
              evidenceIndex: 0,
            }}
            variant="inline"
          />
        </QueryClientProvider>,
      );

      await waitFor(() => expect(getTrackedFaceSuggestion).toHaveBeenCalledTimes(1));
      await new Promise((r) => setTimeout(r, 30));
      // retry: false -> never called a second time
      expect(getTrackedFaceSuggestion, testCase.label).toHaveBeenCalledTimes(1);
      expect(screen.queryByTestId('tracked-face-suggestion'), testCase.label).toBeNull();
      expect(
        screen.queryByTestId('tracked-face-suggestion-human-reviewed'),
        testCase.label,
      ).toBeNull();
      expect(screen.queryByRole('alert'), testCase.label).toBeNull();
      cache.clear();
      cleanup();
    }
  });
});

describe('FrameInboxCards & FrameInboxSubjectRow — lazy on-open fetch + 60s staleTime + Tuan UI preserved', () => {
  it('never calls getTrackedFaceSuggestion for collapsed frames or non-tracked/missing-source frames, fetches once when expanded, and reuses 60s cache', async () => {
    const cache = createCache();
    const getTrackedFaceSuggestion = vi.fn().mockResolvedValue(SUGGESTED_MF05);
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
      makeTrackedFrameItem('tracked:frame-1', EPISODE_1, ALERT_1, EVENT_1, true),
      makeTrackedFrameItem('tracked:frame-2', EPISODE_2, ALERT_2, EVENT_2, true),
      makeTrackedFrameItem('event:frame-3', EPISODE_2, ALERT_2, EVENT_2, true),
      makeTrackedFrameItem('tracked:frame-4-no-source', EPISODE_2, ALERT_2, EVENT_2, false),
    ];

    render(
      <MemoryRouter>
        <QueryClientProvider client={cache}>
          <FrameInboxCards
            client={client as never}
            token="synthetic-token"
            scope="scope-inbox-1"
            items={items}
            onRefetch={async () => undefined}
          />
        </QueryClientProvider>
      </MemoryRouter>,
    );

    // Collapsed list: ZERO calls to face suggestion across all 4 frames!
    expect(getTrackedFaceSuggestion).not.toHaveBeenCalled();

    // Open non-tracked event frame (index 2) -> still 0 calls
    const toggles = screen.getAllByTestId('frame-triage-columns');
    fireEvent.click(toggles[2]!);
    await screen.findByTestId('frame-subject-row-1');
    expect(getTrackedFaceSuggestion).not.toHaveBeenCalled();

    // Open tracked frame without source (index 3) -> still 0 calls
    fireEvent.click(toggles[3]!);
    await screen.findByTestId('frame-subject-row-1');
    expect(getTrackedFaceSuggestion).not.toHaveBeenCalled();

    // Open tracked frame 1 (index 0) -> fetches ONCE for frame 1 only (not frame 2!)
    fireEvent.click(toggles[0]!);
    const row1 = await screen.findByTestId('frame-subject-row-1');
    const suggestion = await within(row1).findByTestId('tracked-face-suggestion');
    expect(getTrackedFaceSuggestion).toHaveBeenCalledTimes(1);
    expect(getTrackedFaceSuggestion).toHaveBeenCalledWith(
      'synthetic-token',
      SITE_ID,
      EPISODE_1,
      {
        alertId: ALERT_1,
        eventId: EVENT_1,
        personObservationIndex: 0,
        evidenceIndex: 0,
      },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    // Tuan's unconfirmed identity badge stays completely intact and separate!
    expect(within(row1).getByTestId('frame-subject-identity-1').textContent).toBe(
      'Identity: Unconfirmed',
    );
    expect(suggestion.textContent).toContain('Suggested identity');
    expect(suggestion.textContent).toContain('Nguyen Van Minh');
    expect(suggestion.textContent).toContain('W-042');
    // Zero sub-12px Tailwind arbitrary font sizes in expanded workspace
    expect(screen.getByTestId('frame-expanded-workspace').innerHTML).not.toMatch(
      /text-\[(?:9|10|11)px\]/,
    );

    // Collapse and re-expand within 60s -> staleTime cache hit, still called only 1 time!
    fireEvent.click(toggles[0]!);
    expect(screen.queryByTestId('frame-expanded-workspace')).toBeNull();
    fireEvent.click(toggles[0]!);
    await screen.findByTestId('tracked-face-suggestion');
    expect(getTrackedFaceSuggestion).toHaveBeenCalledTimes(1);

    cache.clear();
  });
});

describe('TrackedEpisodeEvidenceWorkspace — auto-fetch on open case, separated from human identity', () => {
  it('auto-fetches face suggestion when opening a tracked case with a valid source and keeps manual identity record separate', async () => {
    const cache = createCache();
    const getTrackedFaceSuggestion = vi.fn().mockResolvedValue(SUGGESTED_MF05);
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
          />
        </QueryClientProvider>
      </MemoryRouter>,
    );

    const card = await screen.findByTestId('tracked-face-suggestion');
    expect(card.textContent).toContain('Suggested identity');
    expect(within(card).getByTestId('tracked-face-suggestion-worker-name').textContent).toBe(
      'Nguyen Van Minh',
    );
    expect(within(card).getByTestId('tracked-face-suggestion-worker-code').textContent).toContain(
      'W-042',
    );
    expect(getTrackedFaceSuggestion).toHaveBeenCalledTimes(1);
    expect(getTrackedFaceSuggestion).toHaveBeenCalledWith(
      'synthetic-token',
      SITE_ID,
      EPISODE_1,
      {
        alertId: ALERT_1,
        eventId: EVENT_1,
        personObservationIndex: 0,
        evidenceIndex: 0,
      },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    // Manual observation identity record is NOT automatically read or conflated
    expect(getTrackedObservationIdentity).not.toHaveBeenCalled();

    cache.clear();
  });

  it('does not call getTrackedFaceSuggestion when observations have no valid frame source', async () => {
    const cache = createCache();
    const getTrackedFaceSuggestion = vi.fn().mockResolvedValue(SUGGESTED_MF05);
    const client = {
      getTrackedEpisode: vi.fn().mockResolvedValue(makeTrackedDetail(EPISODE_1)),
      listTrackedEpisodeObservations: vi.fn().mockResolvedValue(makeObservationPage(false)),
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
    await new Promise((r) => setTimeout(r, 40));
    expect(getTrackedFaceSuggestion).not.toHaveBeenCalled();
    expect(screen.queryByTestId('tracked-face-suggestion')).toBeNull();
    cache.clear();
  });
});
