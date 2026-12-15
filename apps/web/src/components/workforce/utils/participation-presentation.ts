export function formatParticipationDate(iso: string, locale: string, includeTime = true): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const dateText = date.toLocaleDateString(locale, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return includeTime && (date.getHours() !== 0 || date.getMinutes() !== 0)
    ? `${dateText}, ${date.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', hour12: false })}`
    : dateText;
}

export function getParticipationStatus(validFrom: string, validUntil: string | null) {
  const now = Date.now();
  if (new Date(validFrom).getTime() > now) return 'UPCOMING';
  if (validUntil !== null && new Date(validUntil).getTime() < now) return 'EXPIRED';
  return 'ACTIVE';
}
