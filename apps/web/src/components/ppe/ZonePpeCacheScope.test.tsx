// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, renderHook, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import type { SmartSiteManagementClient, ZoneResponse } from '@smartsite/api-client';
import { useZonePpeSetupPanel } from './useZonePpeSetupPanel';

it.each(['create', 'rename', 'foreign', 'wrong-id'])(
  'refreshes only the originating zone lists on late %s',
  async (action) => {
    const cache = new QueryClient();
    const apiUrl = 'http://localhost',
      sessionScope = 'session',
      siteId = '11111111-1111-4111-8111-111111111111';
    const keys = [
      ['ppe-monitoring', apiUrl, sessionScope, 2, siteId, 'zones', 'pages', 6],
      [
        'camera-setup',
        apiUrl,
        sessionScope,
        'user',
        2,
        [],
        'ppe-policy',
        siteId,
        'cam',
        'zones',
        siteId,
        'cam',
      ],
      ['access-control', apiUrl, sessionScope, siteId, 'zones'],
      ['access-control', apiUrl, sessionScope, siteId, 'access-setup'],
      ['zone-admin', apiUrl, 'user', siteId, 'zones', sessionScope],
    ];
    const other = [
      ['access-control', apiUrl, sessionScope, 'other', 'access-setup'],
      ['access-control', apiUrl, 'other', siteId, 'access-setup'],
      ['ppe-monitoring', apiUrl, 'another', 1, siteId, 'zones'],
      [
        'camera-setup',
        apiUrl,
        sessionScope,
        'user',
        1,
        [],
        'ppe-policy',
        'other',
        'cam',
        'zones',
        'other',
        'cam',
      ],
      ['access-control', apiUrl, sessionScope, siteId, 'zone', 'grants'],
      ['zone-admin', apiUrl, 'user', siteId, 'zones', 'another'],
      ['ppe-monitoring', apiUrl, sessionScope, 1, siteId, 'cameras'],
    ];
    for (const key of [...keys, ...other]) cache.setQueryData(key, []);
    let resolve!: (value: ZoneResponse) => void;
    const write = vi.fn(
      () =>
        new Promise<ZoneResponse>((done) => {
          resolve = done;
        }),
    );
    const client = {
      listZones: async () => ({ items: [], total: 0 }),
      createZone: write,
      renameZone: write,
    } as unknown as SmartSiteManagementClient;
    const zone = { id: 'zone', name: 'Original', siteId, code: 'ABC' } as ZoneResponse;
    const hook = renderHook(
      () =>
        useZonePpeSetupPanel({
          client,
          apiUrl,
          sessionScope,
          siteId,
          token: 'test',
          credentialId: 1,
          internalNonce: 1,
          siteName: 'Sample',
          canManageZones: true,
          canManageRegions: true,
          onClose: vi.fn(),
        }),
      {
        wrapper: ({ children }) => (
          <QueryClientProvider client={cache}>{children}</QueryClientProvider>
        ),
      },
    );
    const { result } = hook;
    if (action === 'rename' || action === 'wrong-id') {
      act(() => result.current.handleStartRename(zone));
      act(() => result.current.handleEditingZoneNameChange('Changed'));
      act(() => result.current.handleSaveRename(zone));
    } else {
      act(() => {
        result.current.handleZoneCodeChange('ABC');
        result.current.handleZoneNameChange('Changed');
      });
      const form = render(<form aria-label="New zone" onSubmit={result.current.handleSubmit} />);
      fireEvent.submit(form.getByRole('form'));
      form.unmount();
    }
    await waitFor(() => expect(write).toHaveBeenCalledOnce());
    hook.unmount();
    resolve({
      ...zone,
      siteId: action === 'foreign' ? 'other' : siteId,
      id: action === 'wrong-id' ? 'other' : zone.id,
    });
    await waitFor(() => expect(cache.isMutating()).toBe(0));
    for (const key of keys)
      expect(cache.getQueryState(key)?.isInvalidated).toBe(
        action === 'create' || action === 'rename',
      );
    for (const key of other) expect(cache.getQueryState(key)?.isInvalidated).toBe(false);
    cache.clear();
  },
);
