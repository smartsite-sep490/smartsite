// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FrameInboxSubjectRow } from './FrameInboxSubjectRow';
import type { FrameCase } from './FrameInboxMedia';
import type { CachedSafetyFaceSuggestion } from './components/safety-episodes/tracked-face-suggestion-catalog';
import i18n from './i18n';

const SITE_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_SITE_ID = '22222222-2222-4222-8222-222222222222';
const CAMERA_ID = '33333333-3333-4333-8333-333333333333';
const EPISODE_ID = '44444444-4444-4444-8444-444444444441';
const ALERT_ID = '55555555-5555-4555-8555-555555555551';
const EVENT_ID = '66666666-6666-4666-8666-666666666661';
const OTHER_EVENT_ID = '66666666-6666-4666-8666-666666666662';
const WORKER_1_ID = '77777777-7777-4777-8777-777777777771';
const WORKER_2_ID = '77777777-7777-4777-8777-777777777772';
const SHA_A = 'a'.repeat(64);
const SHA_B = 'b'.repeat(64);
const TRACKED_FRAME_KEY = `tracked:${SHA_A}:frame`;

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

const SUGGESTED_OTHER_WORKER_MF06: CachedSafetyFaceSuggestion = {
  state: 'SUGGESTED',
  purpose: 'SAFETY_MF06',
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

const BASE_SOURCE = {
  alertId: ALERT_ID,
  eventId: EVENT_ID,
  personObservationIndex: 0,
  evidenceIndex: 0,
  sha256: SHA_A,
};

const MATCHING_PPE_FACE_SOURCE = {
  eventId: EVENT_ID,
  personObservationIndex: 0,
  sha256: SHA_A,
};

const ALLOWED_AUTHORIZED_ZONE: FrameCase['zoneEntries'][number] = {
  requestId: '00000000-0000-4000-8000-000000000010',
  zoneId: '00000000-0000-4000-8000-000000000020',
  zoneName: 'Restricted Scaffold Deck',
  status: 'ALLOWED',
  reasonCode: 'AUTHORIZED',
  provenance: 'TRUSTED_SERVICE',
};

const ALLOWED_POLICY_NONE_ZONE: FrameCase['zoneEntries'][number] = {
  ...ALLOWED_AUTHORIZED_ZONE,
  requestId: '00000000-0000-4000-8000-000000000011',
  zoneName: 'Open Yard Entry',
  reasonCode: 'POLICY_NONE',
};

function makeCase(overrides: Partial<FrameCase> = {}): FrameCase {
  return {
    recipientId: 'rec-1',
    episodeId: EPISODE_ID,
    findingCount: 1,
    unread: true,
    contentRevision: 1,
    source: BASE_SOURCE,
    zoneEntries: [],
    ...overrides,
  };
}

function renderRow(entry: FrameCase, options?: { frameKey?: string; siteId?: string }) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const api = {
    getTrackedEpisode: vi.fn().mockResolvedValue({ findings: [], contentRevision: 1 }),
    getSafetyEpisode: vi.fn().mockResolvedValue({ findings: [], contentRevision: 1 }),
    getTrackedFaceSuggestion: vi.fn(),
  };

  const view = render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <ul>
          <FrameInboxSubjectRow
            client={api as never}
            token="synthetic-token"
            scope="identity-panel-test"
            siteId={options?.siteId ?? SITE_ID}
            frameCameraId={CAMERA_ID}
            frameKey={options?.frameKey ?? TRACKED_FRAME_KEY}
            entry={entry}
            personNumber={1}
            personPhotoOpen={false}
            onTogglePersonPhoto={() => undefined}
          />
        </ul>
      </MemoryRouter>
    </QueryClientProvider>,
  );

  return { ...view, api, queryClient };
}

describe('FrameInboxSubjectRow — identity state clarity, Zone separation, and scope guards', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('en');
  });

  afterEach(async () => {
    cleanup();
    vi.restoreAllMocks();
    await i18n.changeLanguage('en');
  });

  it('avoids simultaneous Identity: Unconfirmed with a same-subject valid PPE suggestion and shows explicit awaiting Safety confirmation (EN & VI)', async () => {
    const { api, queryClient } = renderRow(
      makeCase({
        faceSuggestions: [SUGGESTED_MF05, SUGGESTED_MF06_SAME_WORKER],
        ppeFaceSource: MATCHING_PPE_FACE_SOURCE,
      }),
    );

    const row = screen.getByTestId('frame-subject-row-1');
    const badge = within(row).getByTestId('tracked-face-suggestion');
    const identity = within(row).getByTestId('frame-subject-identity-1');

    expect(badge.textContent).toContain('Suggested identity');
    expect(badge.textContent).toContain('Nguyen Van Minh');
    expect(badge.textContent).toContain('W-042');
    expect(badge.textContent).not.toContain('Unverified');
    expect(badge.getAttribute('data-suggestion-purposes')).toBe('SAFETY_MF05,SAFETY_MF06');

    expect(identity.textContent).toBe('Awaiting Safety confirmation');
    expect(row.textContent).not.toContain('Identity: Unconfirmed');
    expect(api.getTrackedFaceSuggestion).not.toHaveBeenCalled();

    await act(async () => {
      await i18n.changeLanguage('vi');
    });

    expect(badge.textContent).toContain('Gợi ý danh tính');
    expect(badge.textContent).not.toContain('Chưa xác minh');
    expect(identity.textContent).toBe('Chờ Cán bộ an toàn xác nhận');
    expect(row.textContent).not.toContain('Danh tính: Chưa xác nhận');
    queryClient.clear();
  });

  it.each([
    { label: 'AUTHORIZED', zones: [ALLOWED_AUTHORIZED_ZONE] },
    { label: 'POLICY_NONE', zones: [ALLOWED_POLICY_NONE_ZONE] },
    {
      label: 'mixed ALLOWED and DENIED zones',
      zones: [
        ALLOWED_AUTHORIZED_ZONE,
        {
          ...ALLOWED_AUTHORIZED_ZONE,
          requestId: '00000000-0000-4000-8000-000000000012',
          zoneName: 'Crane Swing Zone',
          status: 'DENIED' as const,
          reasonCode: 'UNAUTHORIZED',
        },
      ],
    },
  ])(
    'uses neutral separate wording when Zone is ALLOWED ($label) without a verified name and never infers a name from Zone authorization (EN & VI)',
    async ({ zones }) => {
      // Attach a zone-only MF06 suggestion with matching ppeFaceSource to prove authorization/MF06 never leaks a name
      const { queryClient } = renderRow(
        makeCase({
          zoneEntries: zones,
          faceSuggestions: [SUGGESTED_MF06_SAME_WORKER],
          ppeFaceSource: MATCHING_PPE_FACE_SOURCE,
        }),
      );

      const row = screen.getByTestId('frame-subject-row-1');
      const identity = within(row).getByTestId('frame-subject-identity-1');

      expect(within(row).queryByTestId('tracked-face-suggestion')).toBeNull();
      expect(row.textContent).not.toContain('Nguyen Van Minh');
      expect(row.textContent).not.toContain('W-042');
      expect(row.textContent).not.toContain('Identity: Unconfirmed');
      expect(identity.textContent).toBe(
        'Zone access and identity are reviewed separately. Name not verified.',
      );

      await act(async () => {
        await i18n.changeLanguage('vi');
      });

      expect(row.textContent).not.toContain('Danh tính: Chưa xác nhận');
      expect(row.textContent).not.toContain('Nguyen Van Minh');
      expect(identity.textContent).toBe(
        'Quyền vào vùng và danh tính được xét riêng. Chưa xác minh tên.',
      );
      queryClient.clear();
    },
  );

  it.each([
    {
      label: 'cross-site worker',
      entry: makeCase({
        faceSuggestions: [
          { ...SUGGESTED_MF05, worker: { ...SUGGESTED_MF05.worker, siteId: OTHER_SITE_ID } },
        ],
        ppeFaceSource: MATCHING_PPE_FACE_SOURCE,
      }),
    },
    {
      label: 'inactive worker',
      entry: makeCase({
        faceSuggestions: [
          { ...SUGGESTED_MF05, worker: { ...SUGGESTED_MF05.worker, isActive: false } },
        ],
        ppeFaceSource: MATCHING_PPE_FACE_SOURCE,
      }),
    },
    {
      label: 'forged identityEstablished=true',
      entry: makeCase({
        faceSuggestions: [{ ...SUGGESTED_MF05, identityEstablished: true } as never],
        ppeFaceSource: MATCHING_PPE_FACE_SOURCE,
      }),
    },
    {
      label: 'forged authorityEstablished=true',
      entry: makeCase({
        faceSuggestions: [{ ...SUGGESTED_MF05, authorityEstablished: true } as never],
        ppeFaceSource: MATCHING_PPE_FACE_SOURCE,
      }),
    },
    {
      label: 'conflicting worker IDs in faceSuggestions',
      entry: makeCase({
        faceSuggestions: [SUGGESTED_MF05, SUGGESTED_OTHER_WORKER_MF06],
        ppeFaceSource: MATCHING_PPE_FACE_SOURCE,
      }),
    },
    {
      label: 'mismatched eventId on ppeFaceSource',
      entry: makeCase({
        faceSuggestions: [SUGGESTED_MF05],
        ppeFaceSource: { ...MATCHING_PPE_FACE_SOURCE, eventId: OTHER_EVENT_ID },
      }),
    },
    {
      label: 'mismatched personObservationIndex on ppeFaceSource',
      entry: makeCase({
        faceSuggestions: [SUGGESTED_MF05],
        ppeFaceSource: { ...MATCHING_PPE_FACE_SOURCE, personObservationIndex: 2 },
      }),
    },
    {
      label: 'mismatched sha256 on ppeFaceSource',
      entry: makeCase({
        faceSuggestions: [SUGGESTED_MF05],
        ppeFaceSource: { ...MATCHING_PPE_FACE_SOURCE, sha256: SHA_B },
      }),
    },
    {
      label: 'missing ppeFaceSource',
      entry: makeCase({
        faceSuggestions: [SUGGESTED_MF05],
      }),
    },
    {
      label: 'MEDIUM scoreBand MF05 suggestion',
      entry: makeCase({
        faceSuggestions: [{ ...SUGGESTED_MF05, scoreBand: 'MEDIUM' }],
        ppeFaceSource: MATCHING_PPE_FACE_SOURCE,
      }),
    },
    {
      label: 'non-tracked frameKey',
      frameKey: `event:${EVENT_ID}`,
      entry: makeCase({
        faceSuggestions: [SUGGESTED_MF05],
        ppeFaceSource: MATCHING_PPE_FACE_SOURCE,
      }),
    },
    {
      label: 'mismatched confirmedIdentity source with faceSuggestions present',
      entry: makeCase({
        confirmedIdentity: {
          source: {
            alertId: ALERT_ID,
            eventId: OTHER_EVENT_ID,
            personObservationIndex: 0,
            evidenceIndex: 0,
          },
          worker: SUGGESTED_MF05.worker,
          verificationMethod: 'MANUAL',
        },
        faceSuggestions: [SUGGESTED_MF05],
        ppeFaceSource: MATCHING_PPE_FACE_SOURCE,
      }),
    },
  ])(
    'fails closed to Identity: Unconfirmed on $label and never renders suggestion or awaiting-confirmation text',
    ({ entry, frameKey }) => {
      const { queryClient } = renderRow(entry, { frameKey });
      const row = screen.getByTestId('frame-subject-row-1');
      expect(within(row).queryByTestId('tracked-face-suggestion')).toBeNull();
      expect(within(row).getByTestId('frame-subject-identity-1').textContent).toBe(
        'Identity: Unconfirmed',
      );
      expect(row.textContent).not.toContain('Nguyen Van Minh');
      expect(row.textContent).not.toContain('Awaiting Safety confirmation');
      queryClient.clear();
    },
  );

  it('heads the detail with the exact verified name and PPE in both locales', async () => {
    const { queryClient } = renderRow(
      makeCase({
        ppeCandidateSubtypes: ['PPE_HARD_HAT_MISSING'],
        confirmedIdentity: {
          source: {
            alertId: ALERT_ID,
            eventId: EVENT_ID,
            personObservationIndex: 0,
            evidenceIndex: 0,
          },
          worker: SUGGESTED_MF05.worker,
          verificationMethod: 'MANUAL',
        },
      }),
    );
    const row = screen.getByTestId('frame-subject-row-1');
    const title = within(row).getByRole('heading', { level: 3 });
    expect(title.textContent).toMatch(/^Nguyen Van Minh.*hard hat/i);
    await act(async () => {
      await i18n.changeLanguage('vi');
    });
    expect(title.textContent).toMatch(/^Nguyen Van Minh.*thiếu mũ bảo hộ/i);
    expect(row.textContent).toContain('Đã xác minh thủ công');
    queryClient.clear();
  });

  it('keeps exact-source confirmed identity authoritative even when Zone is ALLOWED or stale faceSuggestions are present (EN & VI)', async () => {
    const { queryClient } = renderRow(
      makeCase({
        zoneEntries: [ALLOWED_AUTHORIZED_ZONE],
        faceSuggestions: [SUGGESTED_MF05],
        ppeFaceSource: MATCHING_PPE_FACE_SOURCE,
        confirmedIdentity: {
          source: {
            alertId: ALERT_ID,
            eventId: EVENT_ID,
            personObservationIndex: 0,
            evidenceIndex: 0,
          },
          worker: SUGGESTED_MF05.worker,
          verificationMethod: 'MANUAL',
        },
      }),
    );

    const row = screen.getByTestId('frame-subject-row-1');
    const identity = within(row).getByTestId('frame-subject-identity-1');
    expect(within(row).queryByTestId('tracked-face-suggestion')).toBeNull();
    expect(identity.textContent).toContain('Manually verified: Nguyen Van Minh (W-042)');
    expect(row.textContent).not.toContain('Awaiting Safety confirmation');
    expect(row.textContent).not.toContain('Name not verified');

    await act(async () => {
      await i18n.changeLanguage('vi');
    });
    expect(identity.textContent).toContain('Đã xác minh thủ công: Nguyen Van Minh (W-042)');
    queryClient.clear();
  });

  it('keeps Identity: Unconfirmed when Zone checks are DENIED, PENDING, or UNAVAILABLE without verified identity', () => {
    const { queryClient } = renderRow(
      makeCase({
        zoneEntries: [
          {
            ...ALLOWED_AUTHORIZED_ZONE,
            requestId: 'r-denied',
            status: 'DENIED',
            reasonCode: 'UNAUTHORIZED',
          },
          {
            ...ALLOWED_AUTHORIZED_ZONE,
            requestId: 'r-pending',
            status: 'PENDING',
            reasonCode: null,
            provenance: null,
          },
          {
            ...ALLOWED_AUTHORIZED_ZONE,
            requestId: 'r-unavail',
            status: 'UNAVAILABLE',
            reasonCode: 'IDENTITY_UNAVAILABLE',
            provenance: 'UNAVAILABLE',
          },
        ],
      }),
    );

    const row = screen.getByTestId('frame-subject-row-1');
    expect(within(row).getByTestId('frame-subject-identity-1').textContent).toBe(
      'Identity: Unconfirmed',
    );
    queryClient.clear();
  });
});
