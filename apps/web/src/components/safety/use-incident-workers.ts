import { useQueries, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import type { SafetyAlertDetailResponse } from '@smartsite/api-client';
import { loadAllPages } from '../workforce/load-all-pages';
import type { WorkflowProps } from './safety-workflow';

export function useIncidentWorkers(
  p: WorkflowProps,
  contractorId: string,
  alerts: SafetyAlertDetailResponse[],
  initial: string[],
  frameWorkerId?: string,
) {
  const [offset, setOffset] = useState(0);
  const [selection, setSelection] = useState<string[]>();
  const base = ['safety-workflow', p.apiUrl, p.scope, p.siteId];
  const contexts = useQueries({
    queries: alerts.map((a) => ({
      queryKey: [...base, 'alert-context', a.id, a.revision],
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        p.client.getAlertWorkContext(p.token, p.siteId, a.id, { signal }),
      retry: false,
    })),
  });
  const verified = new Map(
    contexts.flatMap((q) =>
      q.data?.identity === 'VERIFIED' ? q.data.workers.map((w) => [w.id, w] as const) : [],
    ),
  );
  const candidates = new Set(
    alerts.flatMap((a, i) =>
      a.candidateWorkerId && contexts[i]?.data?.identity === 'UNKNOWN' ? [a.candidateWorkerId] : [],
    ),
  );
  // Search beyond the first page only when there are candidates to resolve.
  const frameCandidate = alerts.length && !verified.size ? frameWorkerId : undefined;
  const matchCandidates = candidates.size > 0 || !!frameCandidate;
  const workers = useQuery({
    queryKey: [...base, 'contractor-workers', contractorId, matchCandidates ? 'all' : offset],
    queryFn: ({ signal }) => {
      const page = (options: { offset: number; limit: number }) =>
        p.client.listIncidentWorkers(p.token, p.siteId, contractorId, options, { signal });
      return matchCandidates ? loadAllPages(page, signal) : page({ offset, limit: 20 });
    },
    enabled: !!contractorId && contexts.every((q) => q.isSuccess),
    retry: false,
  });
  const items = workers.data?.items ?? [];
  const suggested = new Set<string>();
  for (const candidate of candidates) {
    const matches = items.filter((w) => w.externalId === candidate || w.id === candidate);
    if (matches.length === 1 && !verified.has(matches[0]!.id)) suggested.add(matches[0]!.id);
  }
  if (frameCandidate) {
    // The frame refers to a single subject. Conflicting identities require manual selection.
    if (
      items.some((w) => w.id === frameCandidate) &&
      (!candidates.size || (suggested.size === 1 && suggested.has(frameCandidate)))
    )
      suggested.add(frameCandidate);
    else suggested.clear();
  }
  const available = items.filter((w) => !verified.has(w.id));
  const ordered = matchCandidates
    ? available.sort((a, b) => Number(suggested.has(b.id)) - Number(suggested.has(a.id)))
    : available;
  const chosen =
    selection?.filter(
      (id) => !verified.has(id) && (!matchCandidates || items.some((w) => w.id === id)),
    ) ?? (alerts.length ? [...suggested] : initial);
  const wrongContractor =
    !!contractorId && [...verified.values()].some((w) => w.contractorId !== contractorId);
  const error = contexts.find((q) => q.error)?.error ?? workers.error;
  return {
    verified,
    suggested,
    chosen,
    wrongContractor,
    error,
    loading: contexts.some((q) => q.isPending) || workers.isPending,
    retry: () => {
      for (const q of contexts) if (q.error) void q.refetch();
      if (workers.error) void workers.refetch();
    },
    items: matchCandidates ? ordered.slice(offset, offset + 20) : ordered,
    total: matchCandidates ? ordered.length : (workers.data?.total ?? 0),
    offset,
    setOffset,
    reset: () => {
      setOffset(0);
      setSelection(alerts.length ? undefined : []);
    },
    toggle: (id: string, checked: boolean) =>
      setSelection(checked ? [...chosen, id] : chosen.filter((v) => v !== id)),
  };
}
