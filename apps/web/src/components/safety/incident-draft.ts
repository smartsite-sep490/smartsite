import type { SafetyAlertDetailResponse } from '@smartsite/api-client';
import { translate as tr } from '../../i18n';

export function incidentDraft(alerts: SafetyAlertDetailResponse[]) {
  const aliases = new Map([
    ['NO_HARDHAT', 'PPE_HARD_HAT_MISSING'],
    ['NO_VEST', 'PPE_SAFETY_VEST_MISSING'],
  ]);
  const findings = new Set<string>();
  for (const { candidateSubtype, alertType } of alerts) {
    const subtype = aliases.get(candidateSubtype) ?? candidateSubtype;
    const fallback = tr('labels.' + alertType);
    const finding = /^(PPE_[A-Z_]+_MISSING|ZONE_ENTRY_[A-Z_]+)$/.test(subtype)
      ? tr('incidentCreate.' + subtype, { defaultValue: fallback })
      : fallback;
    findings.add(finding);
  }
  const labels = [...findings];
  const title = labels.join(', ');
  return {
    title: title.length > 200 ? tr('incidentCreate.multiple') : title,
    description: labels.length
      ? tr('incidentCreate.description', {
          findings: labels.map((label) => label[0]?.toLowerCase() + label.slice(1)).join(', '),
        })
      : '',
  };
}
