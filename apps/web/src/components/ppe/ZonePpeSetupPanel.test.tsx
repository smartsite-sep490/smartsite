// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, type SmartSiteManagementClient } from '@smartsite/api-client';
import i18n from '../../i18n';
import { ZonePpeSetupPanel } from './ZonePpeSetupPanel';

const SITE_ID = '11111111-1111-4111-8111-111111111111';

describe('ZonePpeSetupPanel 401/403 denial regressions (F2a / F2b)', () => {
  it.each([
    [true, false, true],
    [false, false, false],
    [true, true, false],
  ])(
    'guards first zone creation with manage=%s, unavailable=%s',
    async (canManageZones, catalogUnavailable, visible) => {
      await i18n.changeLanguage('vi');
      const client = {
        listZones: vi.fn().mockResolvedValue({ items: [], total: 0 }),
      } as unknown as SmartSiteManagementClient;
      const open = vi.fn();
      render(
        <QueryClientProvider client={new QueryClient()}>
          <ZonePpeSetupPanel
            apiUrl="http://localhost"
            client={client}
            token="test-token"
            sessionScope="empty"
            credentialId={1}
            siteId={SITE_ID}
            siteName="Alpha"
            canManageZones={canManageZones}
            canManageRegions
            section="regions"
            catalogUnavailable={catalogUnavailable}
            onOpenZones={open}
            onClose={vi.fn()}
          />
        </QueryClientProvider>,
      );
      await screen.findByText(/Công trường chưa có khu vực/);
      const button = screen.queryByRole('button', { name: 'Tạo khu vực đầu tiên' });
      expect(Boolean(button)).toBe(visible);
      if (button) {
        fireEvent.click(button);
        expect(open).toHaveBeenCalledOnce();
      }
    },
  );

  beforeEach(async () => {
    await i18n.changeLanguage('en');
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('calls onUnauthorized when listZones returns 401 (F2a)', async () => {
    const client = {
      listZones: vi.fn().mockRejectedValueOnce(new ApiError('http', 'Unauthorized', 401)),
      createZone: vi.fn(),
      updateZone: vi.fn(),
    } as unknown as SmartSiteManagementClient;
    const onUnauthorized = vi.fn();

    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <ZonePpeSetupPanel
          apiUrl="http://localhost"
          client={client}
          token="test-token"
          sessionScope="scope-f2a"
          credentialId={1}
          siteId={SITE_ID}
          siteName="Alpha Site"
          canManageZones
          canManageRegions={false}
          section="zones"
          onUnauthorized={onUnauthorized}
          onClose={vi.fn()}
        />
      </QueryClientProvider>,
    );

    await screen.findByRole('alert');
    await waitFor(() => expect(onUnauthorized).toHaveBeenCalledTimes(1));
  });

  it('disables create-zone controls and blocks createZone when listZones returns 403 (F2b)', async () => {
    const createZone = vi.fn();
    const client = {
      listZones: vi.fn().mockRejectedValueOnce(new ApiError('http', 'Forbidden', 403)),
      createZone,
      updateZone: vi.fn(),
    } as unknown as SmartSiteManagementClient;

    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <ZonePpeSetupPanel
          apiUrl="http://localhost"
          client={client}
          token="test-token"
          sessionScope="scope-f2b"
          credentialId={1}
          siteId={SITE_ID}
          siteName="Alpha Site"
          canManageZones
          canManageRegions={false}
          section="zones"
          onUnauthorized={vi.fn()}
          onClose={vi.fn()}
        />
      </QueryClientProvider>,
    );

    await screen.findByRole('alert');
    const codeInput = screen.getByLabelText(/Zone Code/i) as HTMLInputElement;
    const nameInput = screen.getByLabelText(/Zone Name/i) as HTMLInputElement;
    const submitBtn = document.querySelector('button[type="submit"]') as HTMLButtonElement;

    expect(codeInput.disabled).toBe(true);
    expect(nameInput.disabled).toBe(true);
    expect(submitBtn.disabled).toBe(true);

    fireEvent.submit(submitBtn.closest('form') as HTMLFormElement);
    expect(createZone).not.toHaveBeenCalled();
  });
});
