import { describe, expect, it } from 'vitest';
import { buildCameraSelectionSearch, buildCameraTabTarget } from './camera-navigation';

describe('buildCameraTabTarget', () => {
  it('carries only whitelisted siteId and cameraId across camera workflow routes', () => {
    expect(
      buildCameraTabTarget(
        '/camera-setup',
        '?siteId=site-1&cameraId=cam-setup&action=regions&regionId=reg-9&tab=extra',
        'ppe',
      ),
    ).toBe('/ppe?siteId=site-1&cameraId=cam-setup');

    expect(
      buildCameraTabTarget('/ppe', '?siteId=site-2&cameraId=cam-4&alertId=al-1', 'zones'),
    ).toBe('/zones?siteId=site-2&cameraId=cam-4');

    expect(buildCameraTabTarget('/zones', '?siteId=site-3', 'camera-setup')).toBe(
      '/camera-setup?siteId=site-3',
    );
    expect(
      buildCameraTabTarget(
        '/zone-permissions',
        '?siteId=site-2&zoneId=zone-2&cameraId=cam-2&workerId=w-1',
        'camera-setup',
      ),
    ).toBe('/camera-setup?siteId=site-2&cameraId=cam-2&action=regions&zoneId=zone-2');
    expect(
      buildCameraTabTarget(
        '/zone-permissions',
        '?siteId=site-2&cameraId=cam-2&zoneId=../bad',
        'camera-setup',
      ),
    ).toBe('/camera-setup?siteId=site-2&cameraId=cam-2');
    expect(
      buildCameraTabTarget('/zone-permissions', '?siteId=site-2&zoneId=zone-2', 'camera-setup'),
    ).toBe('/camera-setup?siteId=site-2');
    expect(
      buildCameraTabTarget('/zone-permissions', '?siteId=site-2&cameraId=../evil', 'camera-setup'),
    ).toBe('/camera-setup?siteId=site-2');
    expect(buildCameraTabTarget('/zone-permissions', '?siteId=site-2&cameraId=cam-2', 'ppe')).toBe(
      '/ppe',
    );
  });

  it('drops cameraId if siteId is missing or unsafe and drops all params for non-camera routes', () => {
    expect(buildCameraTabTarget('/camera-setup', '?cameraId=cam-only', 'ppe')).toBe('/ppe');
    expect(buildCameraTabTarget('/camera-setup', '?siteId=../bad&cameraId=cam-1', 'ppe')).toBe(
      '/ppe',
    );
    expect(buildCameraTabTarget('/camera-setup', '?siteId=site-1&cameraId=../evil', 'zones')).toBe(
      '/zones?siteId=site-1',
    );
    expect(buildCameraTabTarget('/ppe', '?siteId=site-1&cameraId=cam-1', 'incidents')).toBe(
      '/incidents',
    );
    expect(buildCameraTabTarget('/incidents', '?siteId=site-1&cameraId=cam-1', 'ppe')).toBe('/ppe');
  });
});

describe('buildCameraSelectionSearch', () => {
  it('keeps a region deep link only for its original camera and site', () => {
    const url = '?siteId=A&cameraId=X&action=regions&regionId=R&tab=extra';
    expect(buildCameraSelectionSearch(url, { siteId: 'A', cameraId: 'X' }).get('regionId')).toBe(
      'R',
    );
    for (const selection of [
      { siteId: 'A', cameraId: 'Y' },
      { siteId: 'B', cameraId: 'X' },
      { siteId: 'A' },
      {},
    ]) {
      const next = buildCameraSelectionSearch(url, selection);
      expect(next.has('regionId')).toBe(false);
      expect(next.get('tab')).toBe('extra');
    }
  });
  it('updates siteId and cameraId while stripping explicitly invalidated params', () => {
    const next = buildCameraSelectionSearch(
      '?siteId=site-1&cameraId=cam-1&action=ppe&regionId=reg-1',
      { siteId: 'site-1', cameraId: 'cam-2' },
      ['action', 'regionId'],
    );
    expect(next.toString()).toBe('siteId=site-1&cameraId=cam-2');
  });

  it('clears cameraId and zoneId when switching site without cameraId', () => {
    const next = buildCameraSelectionSearch(
      '?siteId=site-1&cameraId=cam-1&action=regions&zoneId=zone-1',
      {
        siteId: 'site-2',
      },
    );
    expect(next.toString()).toBe('siteId=site-2&action=regions');
  });
});
