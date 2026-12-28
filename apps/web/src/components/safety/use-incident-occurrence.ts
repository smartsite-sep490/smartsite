import { useQuery, useQueries } from '@tanstack/react-query';
import type { WorkflowProps } from './safety-workflow';
import { translate as tr } from '../../i18n';
import type { FieldErrors } from './workflow-validation';

async function fetchServerTime(p: WorkflowProps, signal: AbortSignal) {
  const result = await p.client.safetyServerTime(p.token, p.siteId, { signal });
  return { ...result, received: performance.now() };
}

export function useIncidentOccurrence(p: WorkflowProps, alertIds: string[], enabled: boolean) {
  const base = ['safety-workflow', p.apiUrl, p.scope, p.siteId];
  const clock = useQuery({
    queryKey: [...base, 'server-time'],
    queryFn: ({ signal }) => fetchServerTime(p, signal),
    enabled,
    retry: false,
    staleTime: 30000,
  });
  const sources = useQueries({
    queries: alertIds.map((id) => ({
      queryKey: [...base, 'occurrence-source', id],
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        p.client.getSafetyAlert(p.token, p.siteId, id, { signal }),
      enabled,
      retry: false,
    })),
  });
  const now = () =>
    clock.data ? Date.parse(clock.data.now) + performance.now() - clock.data.received : NaN;
  const alerts = sources.flatMap((q, index) =>
    q.data &&
    q.data.id.toLowerCase() === alertIds[index]?.toLowerCase() &&
    q.data.siteId.toLowerCase() === p.siteId.toLowerCase()
      ? [q.data]
      : [],
  );
  const loading = clock.isPending || sources.some((q) => q.isPending || q.isFetching);
  const error = clock.error ?? sources.find((q) => q.error)?.error;
  const sourcesUnavailable = sources.some((query, index) => {
    const alert = query.data;
    return Boolean(
      alert &&
      (alert.id.toLowerCase() !== alertIds[index]?.toLowerCase() ||
        alert.siteId.toLowerCase() !== p.siteId.toLowerCase() ||
        (alert.status !== 'CONFIRMED' &&
          !(
            alert.status === 'PENDING_REVIEW' &&
            Number.isSafeInteger(alert.revision) &&
            alert.revision >= 0
          )) ||
        alert.incidentId),
    );
  });
  const validate = (form: FormData): FieldErrors => {
    if (!enabled) return {};
    if (sourcesUnavailable) return { alertIds: tr('incidentCreate.sourcesChanged') };
    // An empty selection is valid. A disabled worker field means the lookup is not ready.
    if (alertIds.length && form.get('contractorId') && !form.has('workerIds'))
      return { workerIds: tr('incidentCreate.checkWorkers') };
    const values = alertIds.length
      ? alerts.map((a) => Date.parse(a.lastDetectedAt))
      : [Date.parse(String(form.get('occurredAt') ?? ''))];
    if (
      loading ||
      error ||
      !Number.isFinite(now()) ||
      values.some((value) => !Number.isFinite(value)) ||
      values.length !== Math.max(1, alertIds.length)
    )
      return { occurredAt: tr('incidentCreate.timeUnavailable') };
    return values.some((value) => value > now())
      ? { occurredAt: tr('incidentCreate.futureTime') }
      : {};
  };
  return { clock, sources, alertIds, alerts, loading, error, sourcesUnavailable, validate, now };
}
