import type { SafetyAlertDetailResponse } from '@smartsite/api-client';
import { translate as tr } from '../../i18n';

const aliases = new Map([
  ['NO_HARDHAT', 'PPE_HARD_HAT_MISSING'],
  ['NO_VEST', 'PPE_SAFETY_VEST_MISSING'],
]);

export function canonicalSubtype(value: string) {
  return aliases.get(value) ?? value;
}

function incidentFindings(alerts: SafetyAlertDetailResponse[]) {
  const findings = new Set<string>();
  for (const { candidateSubtype, alertType } of alerts) {
    const subtype = canonicalSubtype(candidateSubtype);
    const fallback = tr('labels.' + alertType);
    const finding = /^(PPE_[A-Z_]+_MISSING|ZONE_ENTRY_[A-Z_]+)$/.test(subtype)
      ? tr('incidentCreate.' + subtype, { defaultValue: fallback })
      : fallback;
    findings.add(finding);
  }
  return [...findings];
}

export function incidentDraft(alerts: SafetyAlertDetailResponse[]) {
  const labels = incidentFindings(alerts);
  const types = new Set(alerts.map((a) => a.alertType));
  return {
    title: !labels.length
      ? ''
      : types.size > 1
        ? tr('incidentCreate.multiple')
        : types.has('PPE_VIOLATION')
          ? tr('incidentCreate.ppe')
          : tr('incidentCreate.zone'),
    findings: labels,
  };
}
