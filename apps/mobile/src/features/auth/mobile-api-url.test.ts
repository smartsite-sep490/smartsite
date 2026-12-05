import { describe, expect, it } from 'vitest';
import { resolveMobileApiUrl } from './mobile-api-url';

describe('mobile API address', () => {
  it('follows the Expo LAN host after changing networks without editing an IP', () => {
    for (const host of ['192.168.1.165', '172.20.10.2', '10.3.66.64']) {
      expect(
        resolveMobileApiUrl({ configuredUrl: 'auto', development: true, hostUri: `${host}:8081` }),
      ).toBe(`http://${host}:3000`);
    }
  });

  it('uses the Expo host by default during local development', () => {
    expect(resolveMobileApiUrl({ development: true, hostUri: 'localhost:8081' })).toBe(
      'http://localhost:3000',
    );
  });

  it.each([true, false])('preserves an explicit backend URL (development=%s)', (development) => {
    expect(
      resolveMobileApiUrl({
        configuredUrl: ' https://api.example.test ',
        development,
        hostUri: '192.168.1.165:8081',
      }),
    ).toBe('https://api.example.test');
    expect(resolveMobileApiUrl({ configuredUrl: 'http://10.0.2.2:3000', development })).toBe(
      'http://10.0.2.2:3000',
    );
  });

  it.each([undefined, 'auto'])(
    'requires an explicit URL in a release build (%s)',
    (configuredUrl) => {
      expect(
        resolveMobileApiUrl({ configuredUrl, development: false, hostUri: '192.168.1.165:8081' }),
      ).toBe('');
    },
  );

  it.each([undefined, '', 'broken host', 'public.example.test:8081', '8.8.8.8:8081'])(
    'does not infer a backend from a missing, malformed or public Expo host (%s)',
    (hostUri) => {
      expect(resolveMobileApiUrl({ configuredUrl: 'auto', development: true, hostUri })).toBe('');
    },
  );
});
