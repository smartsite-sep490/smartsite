interface MobileApiConfiguration {
  configuredUrl?: string;
  development: boolean;
  hostUri?: string | null;
}

export function resolveMobileApiUrl({
  configuredUrl,
  development,
  hostUri,
}: MobileApiConfiguration): string {
  const configured = configuredUrl?.trim() ?? '';
  if (configured && configured !== 'auto') return configured;
  if (!development || !hostUri) return '';

  try {
    const { hostname } = new URL(`http://${hostUri}`);
    const [first, second = -1] = hostname.split('.').map(Number);
    const privateIpv4 =
      /^\d+\.\d+\.\d+\.\d+$/.test(hostname) &&
      (first === 10 ||
        first === 127 ||
        (first === 172 && second >= 16 && second <= 31) ||
        (first === 192 && second === 168));
    // An Expo tunnel only forwards Metro; it cannot expose the local Backend.
    if (hostname !== 'localhost' && !privateIpv4) return '';
    return `http://${hostname}:3000`;
  } catch {
    return '';
  }
}
