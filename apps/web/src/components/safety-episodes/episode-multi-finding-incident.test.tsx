// @vitest-environment jsdom
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SmartSiteManagementClient, SafetyAlertResponse } from '@smartsite/api-client';
import type { SafetyEpisode } from '@smartsite/contracts/safety-episodes';
import type { TrackedEpisodeDetail } from '@smartsite/contracts/tracked-episode-frames';
import {
  buildFindingReviewHref,
  buildLinkedIncidentHref,
  buildMultiAlertIncidentHref,
  eligibleConfirmedAlertIds,
  parseInitialAlertIdsParam,
} from './tracked-episode-finding-link';
import {
  TrackedEpisodeEvidenceWorkspace,
  type TrackedEpisodeEvidenceClient,
} from './TrackedEpisodeEvidenceWorkspace';
import { EpisodeLocalDetailSection } from './EpisodeLocalDetailSection';
import { ConfirmedAlerts } from '../safety/SafetyWorkflowUi';
import { IncidentView } from '../safety/IncidentView';
import { SafetyAlertsView } from '../alerts/SafetyAlertsView';
import type { WorkflowProps } from '../safety/safety-workflow';

const SITE_ID = '11111111-1111-4111-8111-111111111111';
const EPISODE_ID = '22222222-2222-4222-8222-222222222222';
const CAMERA_ID = '33333333-3333-4333-8333-333333333333';
const SEGMENT_ID = '44444444-4444-4444-8444-444444444444';
const ALERT_1 = 'aaaa1111-1111-4111-8111-111111111111';
const ALERT_2 = 'bbbb2222-2222-4222-8222-222222222222';
const ALERT_3 = 'cccc3333-3333-4333-8333-333333333333';
const ALERT_LINKED = 'dddd4444-4444-4444-8444-444444444444';
const INCIDENT_ID = 'eeee5555-5555-4555-8555-555555555555';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function createQueryClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
}

describe('episode -> multi-finding incident link helpers', () => {
  it('filters eligible confirmed unlinked findings, sanitizes alertIds CSV, and preserves legacy review links', () => {
    expect(buildFindingReviewHref(SITE_ID, ALERT_1)).toBe(
      `/incidents?siteId=${SITE_ID}&alertId=${ALERT_1}`,
    );
    expect(buildLinkedIncidentHref(SITE_ID, INCIDENT_ID)).toBe(
      `/incidents?siteId=${SITE_ID}&incidentId=${INCIDENT_ID}`,
    );

    const eligible = eligibleConfirmedAlertIds([
      { alertId: ALERT_1, status: 'CONFIRMED', incidentId: null },
      { alertId: ALERT_2, status: 'CONFIRMED', incidentId: null },
      { alertId: ALERT_3, status: 'PENDING_REVIEW', incidentId: null },
      // Omitted incidentId (older Backend rolling window) fails closed and is excluded from CTA pre-selection.
      { alertId: 'ffff6666-6666-4666-8666-666666666666', status: 'CONFIRMED' },
      { alertId: ALERT_LINKED, status: 'CONFIRMED', incidentId: INCIDENT_ID },
    ]);
    expect(eligible).toEqual([ALERT_1, ALERT_2]);

    const href = buildMultiAlertIncidentHref(SITE_ID, eligible);
    expect(href).toBe(
      `/incidents?tab=incidents&siteId=${SITE_ID}&alertIds=${encodeURIComponent(`${ALERT_1},${ALERT_2}`)}`,
    );
    expect(buildMultiAlertIncidentHref(SITE_ID, [])).toBeNull();

    expect(
      parseInitialAlertIdsParam(`${ALERT_1.toUpperCase()},not-a-uuid,${ALERT_2},${ALERT_1},`),
    ).toEqual([ALERT_1, ALERT_2]);
    expect(parseInitialAlertIdsParam(null)).toEqual([]);
  });
});

describe('Episode screens multi-finding Incident CTA (AC1, AC2, AC4)', () => {
  function makeTrackedClient(detail: TrackedEpisodeDetail): TrackedEpisodeEvidenceClient {
    return {
      getTrackedEpisode: vi.fn().mockResolvedValue(detail),
      listTrackedEpisodeObservations: vi.fn().mockResolvedValue({
        episodeId: EPISODE_ID,
        contentRevision: 2,
        throughSequence: '10',
        offset: 0,
        limit: 20,
        total: 0,
        hasMore: false,
        items: [],
      }),
      readTrackedEpisodeMedia: vi.fn(),
      getTrackedObservationIdentity: vi.fn().mockResolvedValue({
        episodeId: EPISODE_ID,
        siteId: SITE_ID,
        source: {
          alertId: ALERT_1,
          eventId: '55555555-5555-4555-8555-555555555555',
          personObservationIndex: 0,
          evidenceIndex: 0,
        },
        subjectRef: {
          kind: 'TRACKED_OBSERVATION',
          eventId: '55555555-5555-4555-8555-555555555555',
          personObservationIndex: 0,
        },
        revision: 0,
        latestDecision: null,
        worker: null,
      }),
    };
  }

  it('AC1: hides multi-finding incident CTA when no finding is confirmed and unlinked', async () => {
    const detail: TrackedEpisodeDetail = {
      episodeId: EPISODE_ID,
      siteId: SITE_ID,
      cameraId: CAMERA_ID,
      subject: { kind: 'TRACKED', segmentId: SEGMENT_ID, scopeSha256: 'a'.repeat(64) },
      firstObservedAt: '2026-12-04T00:00:00.000Z',
      lastObservedAt: '2026-12-04T00:00:05.000Z',
      contentRevision: 1,
      collectionState: 'COLLECTING',
      findings: [
        {
          alertId: ALERT_1,
          alertType: 'PPE_VIOLATION',
          candidateSubtype: 'NO_HARDHAT',
          status: 'PENDING_REVIEW',
          alertRevision: 1,
          zoneId: null,
          incidentId: null,
          observationCount: 1,
        },
      ],
    };
    render(
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter>
          <TrackedEpisodeEvidenceWorkspace
            apiUrl="https://api.example.test"
            client={makeTrackedClient(detail)}
            token="tok"
            sessionScope="scope"
            siteId={SITE_ID}
            episodeId={EPISODE_ID}
            canReviewFindings
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await screen.findByTestId('tracked-workspace-finding-reviews');
    expect(screen.queryByTestId('tracked-workspace-create-incident-cta')).toBeNull();
  });

  it('AC2 & AC4: shows multi-finding CTA only for confirmed unlinked findings and renders linked incident link', async () => {
    const detail: TrackedEpisodeDetail = {
      episodeId: EPISODE_ID,
      siteId: SITE_ID,
      cameraId: CAMERA_ID,
      subject: { kind: 'TRACKED', segmentId: SEGMENT_ID, scopeSha256: 'a'.repeat(64) },
      firstObservedAt: '2026-12-04T00:00:00.000Z',
      lastObservedAt: '2026-12-04T00:00:05.000Z',
      contentRevision: 2,
      collectionState: 'SEALED',
      findings: [
        {
          alertId: ALERT_1,
          alertType: 'PPE_VIOLATION',
          candidateSubtype: 'NO_HARDHAT',
          status: 'CONFIRMED',
          alertRevision: 2,
          zoneId: null,
          incidentId: null,
          observationCount: 2,
        },
        {
          alertId: ALERT_2,
          alertType: 'PPE_VIOLATION',
          candidateSubtype: 'NO_VEST',
          status: 'CONFIRMED',
          alertRevision: 2,
          zoneId: null,
          incidentId: null,
          observationCount: 2,
        },
        {
          alertId: ALERT_LINKED,
          alertType: 'PPE_VIOLATION',
          candidateSubtype: 'NO_GLOVES',
          status: 'CONFIRMED',
          alertRevision: 3,
          zoneId: null,
          incidentId: INCIDENT_ID,
          observationCount: 1,
        },
      ],
    };
    render(
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter>
          <TrackedEpisodeEvidenceWorkspace
            apiUrl="https://api.example.test"
            client={makeTrackedClient(detail)}
            token="tok"
            sessionScope="scope"
            siteId={SITE_ID}
            episodeId={EPISODE_ID}
            canReviewFindings
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const cta = await screen.findByTestId('tracked-workspace-create-incident-cta');
    expect(cta.getAttribute('href')).toBe(
      `/incidents?tab=incidents&siteId=${SITE_ID}&alertIds=${encodeURIComponent(`${ALERT_1},${ALERT_2}`)}`,
    );
    expect(cta.textContent).toContain('(2)');
    const linked = screen.getByTestId(`tracked-workspace-linked-incident-${ALERT_LINKED}`);
    expect(linked.getAttribute('href')).toBe(
      `/incidents?siteId=${SITE_ID}&incidentId=${INCIDENT_ID}`,
    );
  });

  it('EVENT_LOCAL EpisodeLocalDetailSection shows CTA for confirmed unlinked findings and hides when none', () => {
    const episode: SafetyEpisode = {
      id: EPISODE_ID,
      siteId: SITE_ID,
      cameraId: CAMERA_ID,
      subject: {
        kind: 'EVENT_LOCAL',
        eventId: '55555555-5555-4555-8555-555555555555',
        personObservationIndex: 0,
      },
      configurationBundleId: null,
      firstObservedAt: '2026-12-04T00:00:00.000Z',
      lastObservedAt: '2026-12-04T00:00:05.000Z',
      contentRevision: 1,
      collectionState: 'SEALED',
      findingCount: 2,
      identityDecision: null,
      workflowLinks: [],
      findings: [
        {
          alertId: ALERT_1,
          alertType: 'PPE_VIOLATION',
          candidateSubtype: 'NO_HARDHAT',
          status: 'CONFIRMED',
          alertRevision: 2,
          zoneId: null,
          incidentId: null,
          evidenceRefs: [],
        },
        {
          alertId: ALERT_2,
          alertType: 'PPE_VIOLATION',
          candidateSubtype: 'NO_VEST',
          status: 'CONFIRMED',
          alertRevision: 2,
          zoneId: null,
          incidentId: null,
          evidenceRefs: [],
        },
      ],
    };
    const fakeClient = {} as SmartSiteManagementClient;
    render(
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter>
          <EpisodeLocalDetailSection
            apiUrl="https://api.example.test"
            client={fakeClient}
            token="tok"
            scope="scope"
            episode={episode}
            originRecipientId=""
            renderRevisionAction={() => null}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const cta = screen.getByTestId('episode-local-create-incident-cta');
    expect(cta.getAttribute('href')).toBe(
      `/incidents?tab=incidents&siteId=${SITE_ID}&alertIds=${encodeURIComponent(`${ALERT_1},${ALERT_2}`)}`,
    );
  });
});

describe('ConfirmedAlerts multi-select prefill, stale exclusion, and descriptive labels (AC2-AC5)', () => {
  it('prefills initialAlertIds, drops already-linked alerts, allows toggling another alert, and shows subtype in chip', async () => {
    const items: SafetyAlertResponse[] = [
      {
        id: ALERT_1,
        siteId: SITE_ID,
        zoneId: null,
        candidateWorkerId: null,
        alertType: 'PPE_VIOLATION',
        candidateSubtype: 'NO_HARDHAT',
        status: 'CONFIRMED',
        revision: 2,
        detectionCount: 1,
        firstDetectedAt: '2026-12-04T00:00:00.000Z',
        lastDetectedAt: '2026-12-04T00:00:01.000Z',
        createdAt: '2026-12-04T00:00:00.000Z',
        updatedAt: '2026-12-04T00:00:01.000Z',
        incidentId: null,
      },
      {
        id: ALERT_2,
        siteId: SITE_ID,
        zoneId: '77777777-7777-4777-8777-777777777777',
        candidateWorkerId: null,
        alertType: 'PPE_VIOLATION',
        candidateSubtype: 'NO_VEST',
        status: 'CONFIRMED',
        revision: 2,
        detectionCount: 1,
        firstDetectedAt: '2026-12-04T00:00:02.000Z',
        lastDetectedAt: '2026-12-04T00:00:03.000Z',
        createdAt: '2026-12-04T00:00:02.000Z',
        updatedAt: '2026-12-04T00:00:03.000Z',
        incidentId: null,
      },
      {
        id: ALERT_3,
        siteId: SITE_ID,
        zoneId: null,
        candidateWorkerId: null,
        alertType: 'PPE_VIOLATION',
        candidateSubtype: 'NO_GLOVES',
        status: 'CONFIRMED',
        revision: 2,
        detectionCount: 1,
        firstDetectedAt: '2026-12-04T00:00:04.000Z',
        lastDetectedAt: '2026-12-04T00:00:05.000Z',
        createdAt: '2026-12-04T00:00:04.000Z',
        updatedAt: '2026-12-04T00:00:05.000Z',
        incidentId: null,
      },
      {
        id: ALERT_LINKED,
        siteId: SITE_ID,
        zoneId: null,
        candidateWorkerId: null,
        alertType: 'PPE_VIOLATION',
        candidateSubtype: 'NO_BOOTS',
        status: 'CONFIRMED',
        revision: 3,
        detectionCount: 1,
        firstDetectedAt: '2026-12-04T00:00:06.000Z',
        lastDetectedAt: '2026-12-04T00:00:07.000Z',
        createdAt: '2026-12-04T00:00:06.000Z',
        updatedAt: '2026-12-04T00:00:07.000Z',
        incidentId: INCIDENT_ID,
      },
    ];
    const onSelectionChange = vi.fn();
    const p: WorkflowProps = {
      apiUrl: 'https://api.example.test',
      scope: 'scope',
      siteId: SITE_ID,
      token: 'tok',
      user: {
        id: 'u1',
        username: 'officer',
        displayName: 'Officer',
        isActive: true,
        mustChangePassword: false,
        roleAssignments: [],
      },
      client: {
        listSafetyAlerts: vi.fn().mockResolvedValue({
          items,
          total: items.length,
          offset: 0,
          limit: 20,
        }),
      } as unknown as SmartSiteManagementClient,
    };

    const { container } = render(
      <QueryClientProvider client={createQueryClient()}>
        <ConfirmedAlerts
          p={p}
          initialAlertIds={[ALERT_1, ALERT_2, ALERT_LINKED]}
          onSelectionChange={onSelectionChange}
        />
      </QueryClientProvider>,
    );

    await waitFor(() => {
      const hidden = Array.from(
        container.querySelectorAll<HTMLInputElement>('input[type="hidden"][name="alertIds"]'),
      ).map((el) => el.value);
      expect(hidden).toEqual([ALERT_1, ALERT_2]);
    });

    // User can also select ALERT_3 (3rd unlinked checkbox) to combine multiple episodes/findings.
    const checkboxes = screen.getAllByRole<HTMLInputElement>('checkbox');
    expect(checkboxes).toHaveLength(3);
    expect(checkboxes[0]?.checked).toBe(true);
    expect(checkboxes[1]?.checked).toBe(true);
    expect(checkboxes[2]?.checked).toBe(false);
    // Chips display subtype + date, and checkbox rows display alertType + zone status
    const removeButtons = screen.getAllByRole('button');
    expect(removeButtons.some((btn) => /hardhat/i.test(btn.textContent ?? ''))).toBe(true);
    expect(removeButtons.some((btn) => /vest/i.test(btn.textContent ?? ''))).toBe(true);
    fireEvent.click(checkboxes[2]!);
    expect(onSelectionChange).toHaveBeenLastCalledWith([ALERT_1, ALERT_2, ALERT_3]);
  });

  it('AC2 & AC5: IncidentView opens Create dialog pre-selected for initialAlertIds and preserves legacy initialAlertId', async () => {
    const items: SafetyAlertResponse[] = [
      {
        id: ALERT_1,
        siteId: SITE_ID,
        zoneId: null,
        candidateWorkerId: null,
        alertType: 'PPE_VIOLATION',
        candidateSubtype: 'NO_HARDHAT',
        status: 'CONFIRMED',
        revision: 2,
        detectionCount: 1,
        firstDetectedAt: '2026-12-04T00:00:00.000Z',
        lastDetectedAt: '2026-12-04T00:00:01.000Z',
        createdAt: '2026-12-04T00:00:00.000Z',
        updatedAt: '2026-12-04T00:00:01.000Z',
        incidentId: null,
      },
      {
        id: ALERT_2,
        siteId: SITE_ID,
        zoneId: null,
        candidateWorkerId: null,
        alertType: 'PPE_VIOLATION',
        candidateSubtype: 'NO_VEST',
        status: 'CONFIRMED',
        revision: 2,
        detectionCount: 1,
        firstDetectedAt: '2026-12-04T00:00:02.000Z',
        lastDetectedAt: '2026-12-04T00:00:03.000Z',
        createdAt: '2026-12-04T00:00:02.000Z',
        updatedAt: '2026-12-04T00:00:03.000Z',
        incidentId: null,
      },
    ];
    const client = {
      listIncidents: vi.fn().mockResolvedValue({ items: [], total: 0, offset: 0, limit: 20 }),
      listSafetyAlerts: vi
        .fn()
        .mockResolvedValue({ items, total: items.length, offset: 0, limit: 20 }),
      listContractors: vi.fn().mockResolvedValue({ items: [], total: 0, offset: 0, limit: 20 }),
      listSiteUsers: vi.fn().mockResolvedValue({ items: [], total: 0, offset: 0, limit: 20 }),
      listZones: vi.fn().mockResolvedValue({ items: [], total: 0, offset: 0, limit: 20 }),
    } as unknown as SmartSiteManagementClient;
    const user: WorkflowProps['user'] = {
      id: 'u1',
      username: 'officer',
      displayName: 'Officer',
      isActive: true,
      mustChangePassword: false,
      roleAssignments: [{ role: 'SAFETY_OFFICER', siteId: SITE_ID }],
    };

    const { container, unmount } = render(
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter>
          <IncidentView
            apiUrl="https://api.example.test"
            scope="scope-multi"
            siteId={SITE_ID}
            token="tok"
            user={user as WorkflowProps['user']}
            client={client}
            initialAlertIds={[ALERT_1, ALERT_2]}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      const hidden = Array.from(
        container.querySelectorAll<HTMLInputElement>('input[type="hidden"][name="alertIds"]'),
      ).map((el) => el.value);
      expect(hidden).toEqual([ALERT_1, ALERT_2]);
    });
    unmount();

    // Legacy single initialAlertId still opens Create dialog pre-selected with 1 alert
    const legacy = render(
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter>
          <IncidentView
            apiUrl="https://api.example.test"
            scope="scope-single"
            siteId={SITE_ID}
            token="tok"
            user={user as WorkflowProps['user']}
            client={client}
            initialAlertId={ALERT_1}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    await waitFor(() => {
      const hidden = Array.from(
        legacy.container.querySelectorAll<HTMLInputElement>(
          'input[type="hidden"][name="alertIds"]',
        ),
      ).map((el) => el.value);
      expect(hidden).toEqual([ALERT_1]);
    });
  });

  it('AC2: SafetyAlertsView routes initialAlertIds into Incidents tab with pre-selected alerts', async () => {
    const user: WorkflowProps['user'] = {
      id: 'u1',
      username: 'officer',
      displayName: 'Officer',
      isActive: true,
      mustChangePassword: false,
      roleAssignments: [{ role: 'SAFETY_OFFICER', siteId: SITE_ID }],
    };
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/sites?')) {
        return new Response(
          JSON.stringify({
            items: [
              {
                id: SITE_ID,
                name: 'Test Site',
                code: 'TS',
                status: 'ACTIVE',
                createdAt: '2026-01-01T00:00:00.000Z',
                updatedAt: '2026-01-01T00:00:00.000Z',
              },
            ],
            total: 1,
            offset: 0,
            limit: 100,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/safety-alerts?')) {
        return new Response(
          JSON.stringify({
            items: [
              {
                id: ALERT_1,
                siteId: SITE_ID,
                zoneId: null,
                cameraId: CAMERA_ID,
                alertType: 'PPE_VIOLATION',
                candidateSubtype: 'NO_HARDHAT',
                status: 'CONFIRMED',
                revision: 2,
                firstDetectedAt: '2026-12-04T00:00:00.000Z',
                lastDetectedAt: '2026-12-04T00:00:01.000Z',
                observationCount: 1,
                incidentId: null,
              },
              {
                id: ALERT_2,
                siteId: SITE_ID,
                zoneId: null,
                cameraId: CAMERA_ID,
                alertType: 'PPE_VIOLATION',
                candidateSubtype: 'NO_VEST',
                status: 'CONFIRMED',
                revision: 2,
                firstDetectedAt: '2026-12-04T00:00:02.000Z',
                lastDetectedAt: '2026-12-04T00:00:03.000Z',
                observationCount: 1,
                incidentId: null,
              },
            ],
            total: 2,
            offset: 0,
            limit: 20,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(JSON.stringify({ items: [], total: 0, offset: 0, limit: 20 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const { container } = render(
      <QueryClientProvider client={createQueryClient()}>
        <MemoryRouter>
          <SafetyAlertsView
            apiUrl="https://api.example.test"
            authenticatedSession={{ accessToken: 'tok', user: user as WorkflowProps['user'] }}
            initialSiteId={SITE_ID}
            initialAlertIds={[ALERT_1, ALERT_2]}
          />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await waitFor(() => {
      const hidden = Array.from(
        container.querySelectorAll<HTMLInputElement>('input[type="hidden"][name="alertIds"]'),
      ).map((el) => el.value);
      expect(hidden).toEqual([ALERT_1, ALERT_2]);
    });
    expect(fetchSpy).toHaveBeenCalled();
  });
});
