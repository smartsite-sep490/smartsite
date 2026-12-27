import { useQuery } from '@tanstack/react-query';
import type { WorkflowProps } from './safety-workflow';
import { date, fieldClass } from './safety-workflow';
import { Field, RequestError } from './SafetyWorkflowUi';
import { FormField } from '../ui/FormField';
import { SmartNativeSelect } from '../ui/SmartNativeSelect';
import { loadAllPages } from '../workforce/load-all-pages';
import { localInput } from './safety-context';
import { translate as tr } from '../../i18n';
import type { useIncidentOccurrence } from './use-incident-occurrence';

export function IncidentOccurrenceFields({
  p,
  source,
}: {
  p: WorkflowProps;
  source: ReturnType<typeof useIncidentOccurrence>;
}) {
  const zones = useQuery({
    queryKey: ['safety-workflow', p.apiUrl, p.scope, p.siteId, 'incident-zone-options'],
    queryFn: ({ signal }) =>
      loadAllPages((options) => p.client.listZones(p.token, p.siteId, options, { signal }), signal),
    retry: false,
  });
  const linked = source.sources.length > 0;
  const zoneIds = new Set(source.alerts.map((a) => a.zoneId));
  const sourceZone = source.alerts[0]?.zoneId;
  const sourceTimes = source.alerts.map((a) => Date.parse(a.lastDetectedAt));
  const validSourceTimes = sourceTimes.length > 0 && sourceTimes.every(Number.isFinite);
  return (
    <>
      {source.alertIds.map((id) => (
        <input key={id} type="hidden" name="alertIds" value={id} />
      ))}
      {source.sourcesUnavailable && (
        <p role="alert" data-testid="incident-sources-changed" className="text-sm text-rose-800">
          {tr('incidentCreate.sourcesChanged')}
        </p>
      )}
      <RequestError
        error={source.error}
        retry={() => {
          void source.clock.refetch();
          source.sources.forEach((q) => void q.refetch());
        }}
      />
      <div className={linked ? 'grid grid-cols-1 gap-2 sm:grid-cols-2' : 'contents'}>
        {source.loading ? (
          <p>{tr('common.loading')}</p>
        ) : linked ? (
          <FormField name="occurredAt" label={tr('incident_view.occurred_at_local_time')}>
            <div>
              {validSourceTimes && source.alerts.length === source.sources.length && (
                <p>{date(new Date(Math.min(...sourceTimes)).toISOString())}</p>
              )}
              <p className="sr-only">{tr('incidentCreate.sourceTime')}</p>
            </div>
          </FormField>
        ) : (
          <Field
            name="occurredAt"
            label={tr('incident_view.occurred_at_local_time')}
            type="datetime-local"
            step="any"
            required
            defaultValue={source.clock.data ? localInput(source.clock.data.now) : undefined}
          />
        )}
        <RequestError error={zones.error} retry={() => void zones.refetch()} />
        <FormField name="zoneId" label={tr('common.zone')}>
          {linked ? (
            <p>
              {zoneIds.size > 1
                ? tr('incidentCreate.multipleZones')
                : (zones.data?.items.find((z) => z.id === sourceZone)?.name ??
                  tr('common.unknown'))}
            </p>
          ) : (
            <SmartNativeSelect
              name="zoneId"
              className={fieldClass}
              disabled={zones.isPending || zones.isError}
            >
              <option value="">{tr('incidentCreate.noZone')}</option>
              {zones.data?.items.map((z) => (
                <option value={z.id} key={z.id}>
                  {z.name}
                </option>
              ))}
            </SmartNativeSelect>
          )}
        </FormField>
      </div>
    </>
  );
}
