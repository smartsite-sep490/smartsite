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
  const alerts = sources.flatMap((q) => (q.data ? [q.data] : []));
  const loading = clock.isPending || sources.some((q) => q.isPending);
  const error = clock.error ?? sources.find((q) => q.error)?.error;
  const validate = (form: FormData): FieldErrors => {
    if (!enabled) return {};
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
  return { clock, sources, alerts, loading, error, validate, now };
}
