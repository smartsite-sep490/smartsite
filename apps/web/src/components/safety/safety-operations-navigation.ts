export type SafetyOperationsView = 'Overview' | 'Alerts' | 'Incidents' | 'Checklists' | 'Documents';
export type SafetyInboxMode = 'frames' | 'legacy' | 'episodes' | 'identification' | 'operations';

export const safetyOperationTabs = [
  { view: 'Alerts', tab: 'alerts', label: 'labels.ALERTS' },
  { view: 'Incidents', tab: 'incidents', label: 'labels.INCIDENTS' },
  { view: 'Checklists', tab: 'checklists', label: 'labels.CHECKLISTS' },
] as const;

const hasNonEmptyParam = (params: URLSearchParams, key: string): boolean =>
  Boolean(params.get(key)?.trim());

export function resolveSafetyIncidentsMode(
  params: URLSearchParams,
  options: {
    hasOfficerInboxAccess: boolean;
    identificationEnabled: boolean;
  },
): SafetyInboxMode {
  const tab = params.get('tab');
  if (options.identificationEnabled && tab === 'identification') {
    return 'identification';
  }
  if (tab === 'episodes') {
    return 'episodes';
  }
  if (tab === 'ppe-frames') {
    return 'frames';
  }
  if (
    tab === 'incidents' ||
    tab === 'checklists' ||
    hasNonEmptyParam(params, 'incidentId') ||
    hasNonEmptyParam(params, 'alertIds') ||
    hasNonEmptyParam(params, 'checklistId')
  ) {
    return 'operations';
  }
  // Keep the scoped Overview drill-down available. Old alert URLs open the same queue.
  if (options.hasOfficerInboxAccess && params.get('inboxView') === 'context') {
    return 'legacy';
  }
  if (options.hasOfficerInboxAccess) {
    return 'frames';
  }
  return 'operations';
}

export function safetyViewFromSearch(
  params: URLSearchParams,
  fallback: SafetyOperationsView = 'Alerts',
): SafetyOperationsView {
  if (hasNonEmptyParam(params, 'incidentId') || hasNonEmptyParam(params, 'alertIds')) {
    return 'Incidents';
  }
  if (hasNonEmptyParam(params, 'checklistId')) return 'Checklists';
  if (hasNonEmptyParam(params, 'alertId')) return 'Alerts';
  return safetyOperationTabs.find((item) => item.tab === params.get('tab'))?.view ?? fallback;
}

export function safetyViewHref(view: SafetyOperationsView, current: URLSearchParams): string {
  const params = new URLSearchParams();
  const site = current.get('siteId');
  if (site) params.set('siteId', site);
  if (view === 'Overview' || view === 'Documents') {
    return (
      (view === 'Overview' ? '/dashboard' : '/worker-documents') + (params.size ? '?' + params : '')
    );
  }
  params.set('tab', safetyOperationTabs.find((item) => item.view === view)?.tab ?? 'alerts');
  return '/incidents?' + params;
}

export function legacySafetyHref(current: URLSearchParams): string | null {
  const tab = current.get('tab');
  if (tab !== 'documents' && tab !== 'overview') return null;
  const params = new URLSearchParams(current);
  params.delete('tab');
  return (
    (tab === 'documents' ? '/worker-documents' : '/dashboard') + (params.size ? '?' + params : '')
  );
}
