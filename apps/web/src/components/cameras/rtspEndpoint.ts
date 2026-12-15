/** Match the current AI boundary, which requires a literal IP target. */
export function isValidRtspEndpoint(raw: string): boolean {
  if (!raw || /[\s\p{Cc}]/u.test(raw)) return false;
  try {
    const url = new URL(raw);
    const ipv4 =
      /^(\d{1,3}\.){3}\d{1,3}$/.test(url.hostname) &&
      url.hostname.split('.').every((part) => Number(part) <= 255);
    const ipv6 = url.hostname.startsWith('[') && url.hostname.endsWith(']');
    return (
      ['rtsp:', 'rtsps:'].includes(url.protocol) &&
      (ipv4 || ipv6) &&
      !url.username &&
      !url.password &&
      !url.hash &&
      url.pathname.length > 0 &&
      (!url.port || (Number(url.port) >= 1 && Number(url.port) <= 65535))
    );
  } catch {
    return false;
  }
}
