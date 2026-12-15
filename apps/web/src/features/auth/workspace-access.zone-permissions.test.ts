import { describe, expect, it } from 'vitest';
import { workspaceTabs } from './workspace-access';

describe('zone permissions navigation scope', () => {
  it.each(['SITE_MANAGER', 'CONTRACTOR_REPRESENTATIVE', 'SAFETY_OFFICER'] as const)(
    'grants zone-permissions only when %s has an explicit site scope',
    (role) => {
      expect(workspaceTabs([{ role, siteId: 'site-a' }])).toContain('zone-permissions');
      expect(workspaceTabs([{ role, siteId: null }])).not.toContain('zone-permissions');
    },
  );

  it('keeps pure Safety Officer off the attendance /access tab while allowing zone-permissions', () => {
    const tabs = workspaceTabs([{ role: 'SAFETY_OFFICER', siteId: 'site-a' }]);
    expect(tabs).toContain('zone-permissions');
    expect(tabs).not.toContain('access');
  });

  it.each([
    ['ADMIN', null],
    ['WORKER', 'site-a'],
    ['SECURITY_OFFICER', 'site-a'],
  ] as const)('denies zone-permissions to %s (siteId=%s)', (role, siteId) => {
    expect(workspaceTabs([{ role, siteId }])).not.toContain('zone-permissions');
  });

  it('denies zone-permissions when no roles are assigned', () => {
    expect(workspaceTabs([])).toEqual([]);
  });
});
