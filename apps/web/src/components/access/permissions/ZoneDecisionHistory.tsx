import { useManagementClient } from '../../../features/auth/auth-session';
import { userErrorMessage } from '../../../i18n/messages';
import { localizedLabel } from '../../../i18n/labels';
import { uiLocale } from '../../../i18n';
import { translate as tr } from '../../../i18n';
import { useTranslation } from 'react-i18next';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { zoneDecisionLabel } from './accessControlUtils';

export function ZoneDecisionHistory({
  apiUrl,
  token,
  siteId,
  sessionScope,
}: {
  apiUrl: string;
  token: string;
  siteId: string;
  sessionScope: string;
}) {
  useTranslation();

  const client = useManagementClient(apiUrl);
  const [offset, setOffset] = useState(0);
  const decisions = useQuery({
    queryKey: ['access-control', apiUrl, sessionScope, siteId, 'zone-history', offset],
    queryFn: () => client.listZoneEntryDecisions(token, siteId, { offset, limit: 20 }),
    refetchInterval: 15_000,
  });
  return (
    <section className="space-y-3 rounded-2xl border bg-white p-4 sm:p-6">
      <h2 className="font-bold">{tr('zone_decision_history.zone_entry_decision_history')}</h2>
      {decisions.isPending && <p role="status">{tr('common.loading_entry_decisions')}</p>}
      {decisions.error && (
        <p role="alert">
          {userErrorMessage(decisions.error)}{' '}
          <button onClick={() => void decisions.refetch()}>{tr('common.retry')}</button>
        </p>
      )}
      {!decisions.isPending && !decisions.error && !decisions.data?.items.length && (
        <p>{tr('zone_decision_history.no_entry_decisions_at_this_site')}</p>
      )}
      {!!decisions.data?.items.length && (
        <div className="overflow-x-auto -mx-1 px-1">
          <table className="min-w-[36rem] w-full border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 text-xs font-semibold text-slate-700">
                <th className="px-3 py-2 whitespace-nowrap">{tr('common.identity')}</th>
                <th className="px-3 py-2 whitespace-nowrap">{tr('common.decision')}</th>
                <th className="px-3 py-2 whitespace-nowrap">{tr('common.track')}</th>
                <th className="px-3 py-2 whitespace-nowrap">{tr('common.reason')}</th>
                <th className="px-3 py-2 whitespace-nowrap">{tr('common.observed_at')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {decisions.data?.items.map((d) => (
                <tr key={d.id}>
                  <td className="px-3 py-2 align-top whitespace-nowrap">
                    {d.workerId ??
                      (d.candidateWorkerId
                        ? tr('common.candidate_value', { value1: d.candidateWorkerId })
                        : tr('common.unknown'))}
                  </td>
                  <td className="px-3 py-2 align-top whitespace-nowrap">
                    {zoneDecisionLabel(d.status)}
                  </td>
                  <td className="px-3 py-2 align-top whitespace-nowrap">#{d.trackId}</td>
                  <td className="px-3 py-2 align-top">
                    {localizedLabel(d.reasonCode.replaceAll('_', ' '))}
                  </td>
                  <td className="px-3 py-2 align-top whitespace-nowrap">
                    {new Date(d.evaluatedAt).toLocaleString(uiLocale())}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {!!decisions.data && decisions.data.total > 20 && (
        <div className="flex gap-3">
          <button disabled={!offset} onClick={() => setOffset((o) => Math.max(0, o - 20))}>
            {tr('common.previous')}
          </button>
          <button
            disabled={offset + 20 >= decisions.data.total}
            onClick={() => setOffset((o) => o + 20)}
          >
            {tr('common.next')}
          </button>
        </div>
      )}
    </section>
  );
}
