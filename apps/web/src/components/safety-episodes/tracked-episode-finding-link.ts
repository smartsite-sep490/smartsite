const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_MULTI_ALERT_IDS = 100;

export interface EligibleFindingLike {
  alertId: string;
  status: string;
  incidentId?: string | null;
}

export function buildFindingReviewHref(siteId: string, alertId: string): string | null {
  const normalizedSiteId = siteId.trim();
  const normalizedAlertId = alertId.trim();
  if (!normalizedSiteId || !normalizedAlertId) {
    return null;
  }
  const search = new URLSearchParams({
    siteId: normalizedSiteId,
    alertId: normalizedAlertId,
  }).toString();
  return `/incidents?${search}`;
}

export function buildLinkedIncidentHref(siteId: string, incidentId: string): string | null {
  const normalizedSiteId = siteId.trim();
  const normalizedIncidentId = incidentId.trim();
  if (!normalizedSiteId || !normalizedIncidentId) {
    return null;
  }
  const search = new URLSearchParams({
    siteId: normalizedSiteId,
    incidentId: normalizedIncidentId,
  }).toString();
  return `/incidents?${search}`;
}

export function eligibleConfirmedAlertIds(findings: readonly EligibleFindingLike[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const finding of findings) {
    if (finding.status !== 'CONFIRMED') continue;
    // Fail closed when incidentId is omitted (older Backend rollout window) or non-null (already linked).
    if (finding.incidentId !== null) {
      continue;
    }
    const normalized = finding.alertId.trim();
    if (!normalized) continue;
    const dedupeKey = normalized.toLowerCase();
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    result.push(normalized);
    if (result.length >= MAX_MULTI_ALERT_IDS) break;
  }
  return result;
}

export function buildMultiAlertIncidentHref(
  siteId: string,
  alertIds: readonly string[],
): string | null {
  const normalizedSiteId = siteId.trim();
  if (!normalizedSiteId) {
    return null;
  }
  const seen = new Set<string>();
  const uniqueIds: string[] = [];
  for (const id of alertIds) {
    const normalized = id.trim();
    if (!normalized) continue;
    const dedupeKey = normalized.toLowerCase();
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    uniqueIds.push(normalized);
    if (uniqueIds.length >= MAX_MULTI_ALERT_IDS) break;
  }
  if (uniqueIds.length === 0) {
    return null;
  }
  const search = new URLSearchParams({
    tab: 'incidents',
    siteId: normalizedSiteId,
    alertIds: uniqueIds.join(','),
  }).toString();
  return `/incidents?${search}`;
}

export function parseInitialAlertIdsParam(raw: string | null | undefined): string[] {
  if (!raw) {
    return [];
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (const part of raw.split(',')) {
    const normalized = part.trim().toLowerCase();
    if (!UUID_PATTERN.test(normalized) || seen.has(normalized)) {
      continue;
    }
    seen.add(normalized);
    result.push(normalized);
    if (result.length >= MAX_MULTI_ALERT_IDS) break;
  }
  return result;
}
