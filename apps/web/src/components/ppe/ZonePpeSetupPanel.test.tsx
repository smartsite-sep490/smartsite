// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, type SmartSiteManagementClient, type ZoneResponse } from '@smartsite/api-client';
import i18n from '../../i18n';
import { ZonePpeSetupPanel } from './ZonePpeSetupPanel';

const SITE_ID = '11111111-1111-4111-8111-111111111111';

function makeZone(overrides: Partial<ZoneResponse> = {}): ZoneResponse {
  return {
    id: '22222222-2222-4222-8222-222222222222',
    siteId: SITE_ID,
    code: 'ZONE-01',
    name: 'Excavation Area',
    type: 'HAZARDOUS',
    restrictionPolicy: 'NONE',
    requiredPpe: ['HARD_HAT', 'SAFETY_VEST'],
    configurationLocked: false,
    createdAt: '2026-03-01T00:00:00.000Z',
    ...overrides,
  };
}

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

  it('focuses Continue to camera once per created zone without stealing focus on input clear or rename cancel', async () => {
    const zone1 = makeZone();
    const zone2 = makeZone({
      id: '33333333-3333-4333-8333-333333333333',
      code: 'ZONE-02',
      name: 'Crane Bay',
    });
    const zones: ZoneResponse[] = [];
    const client = {
      listZones: vi
        .fn()
        .mockImplementation(async () => ({ items: [...zones], total: zones.length })),
      createZone: vi.fn().mockImplementation(async (_token, _siteId, input: { code: string }) => {
        const created = input.code === zone1.code ? zone1 : zone2;
        zones.push(created);
        return created;
      }),
      renameZone: vi.fn(),
    } as unknown as SmartSiteManagementClient;
    const onContinue = vi.fn();

    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <ZonePpeSetupPanel
          apiUrl="http://localhost"
          client={client}
          token="test-token"
          sessionScope="focus-once"
          credentialId={1}
          siteId={SITE_ID}
          siteName="Alpha Site"
          canManageZones
          canManageRegions
          section="zones"
          onContinueToCamera={onContinue}
          onClose={vi.fn()}
        />
      </QueryClientProvider>,
    );

    const codeInput = screen.getByLabelText(/Zone Code/i) as HTMLInputElement;
    const nameInput = screen.getByLabelText(/Zone Name/i) as HTMLInputElement;
    fireEvent.change(codeInput, { target: { value: zone1.code } });
    fireEvent.change(nameInput, { target: { value: zone1.name } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Zone PPE' }));

    const continueBtn = await screen.findByRole('button', { name: 'Continue to camera' });
    await waitFor(() => expect(document.activeElement).toBe(continueBtn));
    expect(continueBtn.closest('[role="status"]')).toBeNull();
    expect(continueBtn.className).toContain('min-h-11');
    expect(continueBtn.parentElement?.className).toContain('flex-wrap');

    // Typing then clearing back to empty remounts Continue to camera, but must not steal focus.
    codeInput.focus();
    fireEvent.change(codeInput, { target: { value: 'Z' } });
    expect(screen.queryByRole('button', { name: 'Continue to camera' })).toBeNull();
    fireEvent.change(codeInput, { target: { value: '' } });
    await screen.findByRole('button', { name: 'Continue to camera' });
    expect(document.activeElement).toBe(codeInput);

    // Cancelling a dirty rename must restore focus to the Rename trigger, not Continue to camera.
    const renameTrigger = await screen.findByRole('button', { name: `Rename ${zone1.code}` });
    fireEvent.click(renameTrigger);
    const renameInput = await screen.findByLabelText(/New zone name/i);
    fireEvent.change(renameInput, { target: { value: 'Edited Name' } });
    expect(screen.queryByRole('button', { name: 'Continue to camera' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel rename' }));
    await screen.findByRole('button', { name: 'Continue to camera' });
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole('button', { name: `Rename ${zone1.code}` }),
      ),
    );

    // Creating a second zone focuses Continue to camera once for the new creation.
    codeInput.focus();
    fireEvent.change(codeInput, { target: { value: zone2.code } });
    fireEvent.change(nameInput, { target: { value: zone2.name } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Zone PPE' }));

    const nextContinueBtn = await screen.findByRole('button', { name: 'Continue to camera' });
    await waitFor(() => expect(document.activeElement).toBe(nextContinueBtn));
    fireEvent.click(nextContinueBtn);
    expect(onContinue).toHaveBeenCalledWith(zone2.id);
  });

  it('does not steal focus if onContinueToCamera becomes available after zone creation', async () => {
    const zone1 = makeZone();
    const client = {
      listZones: vi.fn().mockResolvedValue({ items: [zone1], total: 1 }),
      createZone: vi.fn().mockResolvedValue(zone1),
      renameZone: vi.fn(),
    } as unknown as SmartSiteManagementClient;
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    const { rerender } = render(
      <QueryClientProvider client={queryClient}>
        <ZonePpeSetupPanel
          apiUrl="http://localhost"
          client={client}
          token="test-token"
          sessionScope="delayed-continue"
          credentialId={1}
          siteId={SITE_ID}
          siteName="Alpha Site"
          canManageZones
          canManageRegions
          section="zones"
          onClose={vi.fn()}
        />
      </QueryClientProvider>,
    );

    const codeInput = screen.getByLabelText(/Zone Code/i) as HTMLInputElement;
    const nameInput = screen.getByLabelText(/Zone Name/i) as HTMLInputElement;
    fireEvent.change(codeInput, { target: { value: zone1.code } });
    fireEvent.change(nameInput, { target: { value: zone1.name } });
    fireEvent.click(screen.getByRole('button', { name: 'Save Zone PPE' }));
    await screen.findByText(/created successfully/);
    expect(screen.queryByRole('button', { name: 'Continue to camera' })).toBeNull();

    nameInput.focus();
    expect(document.activeElement).toBe(nameInput);

    rerender(
      <QueryClientProvider client={queryClient}>
        <ZonePpeSetupPanel
          apiUrl="http://localhost"
          client={client}
          token="test-token"
          sessionScope="delayed-continue"
          credentialId={1}
          siteId={SITE_ID}
          siteName="Alpha Site"
          canManageZones
          canManageRegions
          section="zones"
          onContinueToCamera={vi.fn()}
          onClose={vi.fn()}
        />
      </QueryClientProvider>,
    );

    await screen.findByRole('button', { name: 'Continue to camera' });
    expect(document.activeElement).toBe(nameInput);
  });
});
