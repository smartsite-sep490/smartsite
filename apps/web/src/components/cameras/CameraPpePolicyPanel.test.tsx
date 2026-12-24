// @vitest-environment jsdom
import { useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@smartsite/api-client';
import { parseRegionPpePolicy } from '@smartsite/contracts/camera-ppe-policy';
import i18n from '../../i18n';
import { CameraPpePolicyPanel, PolicyFields, type CameraPpeContext } from './CameraPpePolicyPanel';
import type { PpePolicyDraft } from './camera-ppe-policy-model';

afterEach(async () => {
  cleanup();
  await i18n.changeLanguage('en');
});

function resolveDescribedByText(element: HTMLElement): string {
  const raw = element.getAttribute('aria-describedby') ?? '';
  const ids = raw
    .split(/\s+/)
    .map((token) => token.trim())
    .filter(Boolean);
  for (const id of ids) {
    const node = document.getElementById(id);
    expect(node, `Expected aria-describedby target #${id} to exist in DOM`).not.toBeNull();
  }
  return ids.map((id) => document.getElementById(id)?.textContent ?? '').join(' ');
}

it('retains PPE edits on 409 and requires review before writing against a newer revision', async () => {
  await i18n.changeLanguage('en');
  const cameraId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  let revision = 4;
  const read = vi.fn(async () => ({
    cameraId,
    regionId: null,
    configurationVersion: revision,
    savedRevision: revision,
    policy: { mode: 'EXPLICIT' as const, requiredPpe: ['HARD_HAT' as const] },
  }));
  const update = vi
    .fn()
    .mockImplementationOnce(async () => {
      revision = 5;
      throw new ApiError('http', 'Conflict', 409);
    })
    .mockResolvedValue({
      cameraId,
      configurationVersion: 6,
      viewRevision: 1,
      bundleSha256: 'a'.repeat(64),
      replayed: false,
    });
  const client: CameraPpeContext['client'] = {
    readSavedPpePolicy: read,
    listRegions: vi.fn().mockResolvedValue({ items: [], total: 0 }),
    initializePpePolicy: vi.fn(),
    updateCameraPpePolicy: update,
    updateRegionPpePolicy: vi.fn(),
    activateRegionWithPpePolicy: vi.fn(),
  };
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <CameraPpePolicyPanel
        cameraId={cameraId}
        canWrite
        expandSignal={1}
        context={{
          client,
          token: 'test',
          siteId: 'site-test',
          setupKey: ['conflict'],
          onUnauthorized: vi.fn(),
        }}
      />
    </QueryClientProvider>,
  );
  const vest = await screen.findByRole<HTMLInputElement>('checkbox', { name: 'Safety vest' });
  fireEvent.click(vest);
  const save = screen.getByRole<HTMLButtonElement>('button', { name: 'Save PPE policy' });
  fireEvent.click(save);
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(save.disabled).toBe(true));
  expect(vest.checked).toBe(true);
  fireEvent.click(save);
  expect(update).toHaveBeenCalledTimes(1);
  fireEvent.click(await screen.findByRole('button', { name: 'Keep draft against version 5' }));
  expect(update).toHaveBeenCalledTimes(1);
  fireEvent.click(save);
  await waitFor(() => expect(update).toHaveBeenCalledTimes(2));
  expect(update.mock.calls[1]![3]).toMatchObject({
    expectedConfigurationVersion: 5,
    policy: { requiredPpe: ['HARD_HAT', 'SAFETY_VEST'] },
  });
  expect(update.mock.calls[1]![3].commandId).not.toBe(update.mock.calls[0]![3].commandId);
});

it('requires accessible version review and restores focus for retained region drafts after a concurrent initial PPE 409 (EN/VI)', async () => {
  await i18n.changeLanguage('en');
  const cameraId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa9';
  const regionId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb9';
  const zoneId = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc9';
  let revision = 3;
  let initializedRemotely = false;

  const read = vi.fn<CameraPpeContext['client']['readSavedPpePolicy']>(
    async (_token, _site, camId, regId) => {
      if (!initializedRemotely) {
        return {
          cameraId: camId,
          regionId: regId ?? null,
          configurationVersion: revision,
          savedRevision: null,
          policy: null,
        };
      }
      return {
        cameraId: camId,
        regionId: regId ?? null,
        configurationVersion: revision,
        savedRevision: revision,
        policy: regId
          ? { mode: 'INHERIT' as const }
          : {
              mode: 'EXPLICIT' as const,
              requiredPpe: ['HARD_HAT' as const, 'SAFETY_VEST' as const],
            },
      };
    },
  );

  const initialize = vi.fn().mockImplementationOnce(async () => {
    initializedRemotely = true;
    revision = 4;
    throw new ApiError('http', 'Initialized concurrently', 409);
  });
  const updateCamera = vi.fn().mockImplementationOnce(async (_tok, _site, _cam, command) => {
    revision = 5;
    return {
      cameraId,
      commandId: command.commandId,
      configurationVersion: 5,
      viewRevision: 1,
      bundleSha256: 'a'.repeat(64),
      replayed: false,
    };
  });
  const updateRegion = vi.fn().mockImplementationOnce(async (_tok, _site, _cam, _reg, command) => {
    revision = 6;
    return {
      cameraId,
      commandId: command.commandId,
      configurationVersion: 6,
      viewRevision: 1,
      bundleSha256: 'b'.repeat(64),
      replayed: false,
    };
  });

  const client: CameraPpeContext['client'] = {
    readSavedPpePolicy: read,
    listRegions: vi.fn().mockResolvedValue({
      items: [
        {
          id: regionId,
          cameraId,
          zoneId,
          polygon: {
            coordinates: [
              [0.1, 0.1],
              [0.4, 0.1],
              [0.4, 0.4],
            ],
          },
          coordinateSpace: 'NORMALIZED_0_1',
          version: 1,
          isActive: true,
          createdAt: '2026-12-01T00:00:00.000Z',
        },
      ],
      total: 1,
    }),
    listZones: vi.fn().mockResolvedValue({
      items: [
        {
          id: zoneId,
          siteId: 'site-test',
          code: 'Z-01',
          name: 'Sidewalk Entry',
          type: 'STANDARD',
          restrictionPolicy: 'NONE',
          requiredPpe: [],
          configurationLocked: false,
          createdAt: '2026-12-01T00:00:00.000Z',
        },
      ],
      total: 1,
    }),
    initializePpePolicy: initialize,
    updateCameraPpePolicy: updateCamera,
    updateRegionPpePolicy: updateRegion,
    activateRegionWithPpePolicy: vi.fn(),
  };

  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <CameraPpePolicyPanel
        cameraId={cameraId}
        canWrite
        expandSignal={1}
        context={{
          client,
          token: 'test',
          siteId: 'site-test',
          setupKey: ['initial-region-409-review'],
          onUnauthorized: vi.fn(),
        }}
      />
    </QueryClientProvider>,
  );

  // Author both camera default and active region draft at initial revision v3
  const modeSelects = (await screen.findAllByLabelText('Policy mode')) as HTMLSelectElement[];
  expect(modeSelects).toHaveLength(2);
  fireEvent.change(modeSelects[0]!, { target: { value: 'EXPLICIT' } });
  fireEvent.click(await screen.findByRole('checkbox', { name: 'Hard hat' }));
  fireEvent.change(modeSelects[1]!, { target: { value: 'DISABLED' } });
  fireEvent.change(await screen.findByLabelText('Reason'), {
    target: { value: 'Public sidewalk buffer' },
  });

  fireEvent.click(screen.getByRole('button', { name: 'Initialize PPE policies' }));

  // Camera default enters version-change review (v3 -> v4) with Save described by the review alert
  const cameraReviewBtn = await screen.findByRole('button', {
    name: 'Keep draft against version 4',
  });
  const saveAfterConflict = screen.getByRole<HTMLButtonElement>('button', {
    name: 'Save PPE policy',
  });
  expect(saveAfterConflict.disabled).toBe(true);
  expect(resolveDescribedByText(saveAfterConflict)).toContain('version 3 to 4');

  // Accepting review moves focus to the now-enabled Save button instead of dropping to body
  cameraReviewBtn.focus();
  fireEvent.click(cameraReviewBtn);
  await waitFor(() => expect(saveAfterConflict.disabled).toBe(false));
  expect(document.activeElement).toBe(saveAfterConflict);

  // Save camera default (v4 -> v5) while keeping the region draft intact
  fireEvent.click(saveAfterConflict);
  await waitFor(() => expect(updateCamera).toHaveBeenCalledTimes(1));

  // Switch to the retained region draft: it must ALSO require review against the newer revision (v3 -> v5)
  const scopeSelect = (await screen.findByLabelText('Policy scope')) as HTMLSelectElement;
  fireEvent.change(scopeSelect, { target: { value: regionId } });
  expect((screen.getByLabelText('Policy mode') as HTMLSelectElement).value).toBe('DISABLED');
  expect((screen.getByLabelText('Reason') as HTMLInputElement).value).toBe(
    'Public sidewalk buffer',
  );

  const regionReviewBtn = await screen.findByRole('button', {
    name: 'Keep draft against version 5',
  });
  expect(regionReviewBtn).toBeTruthy();
  const regionSaveBtn = screen.getByRole<HTMLButtonElement>('button', {
    name: 'Save PPE policy',
  });
  expect(regionSaveBtn.disabled).toBe(true);
  expect(resolveDescribedByText(regionSaveBtn)).toContain('version 3 to 5');

  // Clicking disabled Save does not overwrite the concurrent server policy
  fireEvent.click(regionSaveBtn);
  expect(updateRegion).not.toHaveBeenCalled();

  // Vietnamese parity on the region review alert and accessible description
  await i18n.changeLanguage('vi');
  await waitFor(() => {
    const viSaveBtn = screen.getByRole<HTMLButtonElement>('button', { name: 'Lưu chính sách PPE' });
    expect(viSaveBtn.disabled).toBe(true);
    expect(resolveDescribedByText(viSaveBtn)).toContain('phiên bản 3 sang 5');
    expect(screen.getByRole('button', { name: 'Giữ bản nháp trên phiên bản 5' })).toBeTruthy();
  });

  // Switch back to EN, acknowledge region review -> restores focus to enabled Save without auto-saving
  await i18n.changeLanguage('en');
  const enRegionReviewBtn = await screen.findByRole('button', {
    name: 'Keep draft against version 5',
  });
  enRegionReviewBtn.focus();
  fireEvent.click(enRegionReviewBtn);
  const enabledRegionSaveBtn = screen.getByRole<HTMLButtonElement>('button', {
    name: 'Save PPE policy',
  });
  await waitFor(() => expect(enabledRegionSaveBtn.disabled).toBe(false));
  expect(document.activeElement).toBe(enabledRegionSaveBtn);
  expect(updateRegion).not.toHaveBeenCalled();

  // Explicit Save submits retained region draft against v5
  fireEvent.click(enabledRegionSaveBtn);
  await waitFor(() => expect(updateRegion).toHaveBeenCalledTimes(1));
  expect(updateRegion.mock.calls[0]?.[4]).toMatchObject({
    expectedConfigurationVersion: 5,
    policy: { mode: 'DISABLED', reason: 'Public sidewalk buffer' },
  });
});

it('refreshes a saved camera policy once instead of refetching overlapping scopes sequentially', async () => {
  await i18n.changeLanguage('en');
  const cameraId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const saved = {
    cameraId,
    regionId: null,
    configurationVersion: 4,
    savedRevision: 4,
    policy: { mode: 'EXPLICIT' as const, requiredPpe: ['HARD_HAT' as const] },
  };
  const read = vi.fn().mockResolvedValue(saved);
  const client: CameraPpeContext['client'] = {
    readSavedPpePolicy: read,
    listRegions: vi.fn().mockResolvedValue({ items: [], total: 0 }),
    initializePpePolicy: vi.fn(),
    updateCameraPpePolicy: vi.fn().mockImplementation(async (_token, _site, _camera, command) => {
      read.mockResolvedValue({ ...saved, configurationVersion: 5, savedRevision: 5 });
      return {
        cameraId,
        commandId: command.commandId,
        configurationVersion: 5,
        viewRevision: 1,
        bundleSha256: 'a'.repeat(64),
        replayed: false,
      };
    }),
    updateRegionPpePolicy: vi.fn(),
    activateRegionWithPpePolicy: vi.fn(),
  };
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <CameraPpePolicyPanel
        cameraId={cameraId}
        canWrite
        expandSignal={1}
        context={{
          client,
          token: 'test',
          siteId: 'site-test',
          setupKey: ['refresh-once'],
          onUnauthorized: vi.fn(),
        }}
      />
    </QueryClientProvider>,
  );
  await screen.findByRole('checkbox', { name: 'Hard hat' });
  expect(read).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'Save PPE policy' }));
  await waitFor(() => expect(client.updateCameraPpePolicy).toHaveBeenCalledTimes(1));
  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'Save PPE policy' }).hasAttribute('disabled')).toBe(
      false,
    ),
  );
  expect(read).toHaveBeenCalledTimes(2);
});

it('offers reference setup for a fresh camera without submitting or discarding the PPE draft', async () => {
  await i18n.changeLanguage('en');
  const cameraId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const siteId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const openReference = vi.fn();
  const initialize = vi.fn();
  const client = {
    readSavedPpePolicy: vi.fn().mockResolvedValue({
      cameraId,
      regionId: null,
      configurationVersion: 4,
      savedRevision: null,
      policy: null,
    }),
    listRegions: vi.fn().mockResolvedValue({ items: [], total: 0 }),
    initializePpePolicy: initialize,
    updateCameraPpePolicy: vi.fn(),
    updateRegionPpePolicy: vi.fn(),
    activateRegionWithPpePolicy: vi.fn(),
    getCameraApplicationStatus: vi.fn().mockResolvedValue({
      cameraId,
      siteId,
      desiredRevision: 4,
      reportedRevision: null,
      applicationState: 'UNCONFIRMED',
      observedAt: new Date().toISOString(),
      lastReceiptAt: null,
      viewValidity: 'UNAVAILABLE',
      reasonCode: 'NO_WORKER_GENERATION',
    }),
  };
  const setupKey = ['fresh-reference'];
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <CameraPpePolicyPanel
        cameraId={cameraId}
        canWrite
        expandSignal={1}
        onOpenReference={openReference}
        context={{ client, token: 'test', siteId, setupKey, onUnauthorized: vi.fn() }}
        statusContext={{
          client,
          token: 'test',
          siteId,
          setupKey,
          enabled: true,
          onUnauthorized: vi.fn(),
        }}
      />
    </QueryClientProvider>,
  );
  fireEvent.change(await screen.findByLabelText('Policy mode'), { target: { value: 'EXPLICIT' } });
  fireEvent.click(screen.getByRole('checkbox', { name: 'Hard hat' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Set up reference image' }));
  expect(openReference).toHaveBeenCalledTimes(1);
  expect(initialize).not.toHaveBeenCalled();
  expect((screen.getByRole('checkbox', { name: 'Hard hat' }) as HTMLInputElement).checked).toBe(
    true,
  );
});

it('replays the original initialization when the server committed but the response was lost', async () => {
  await i18n.changeLanguage('en');
  const cameraId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const setupKey = ['setup-test'];
  const cache = new QueryClient();
  const read = vi.fn<CameraPpeContext['client']['readSavedPpePolicy']>().mockResolvedValue({
    cameraId,
    regionId: null,
    configurationVersion: 4,
    savedRevision: null,
    policy: null,
  });
  const initialize = vi
    .fn<CameraPpeContext['client']['initializePpePolicy']>()
    .mockRejectedValueOnce(new ApiError('network', 'Response lost'))
    .mockImplementation(async (_token, _site, _camera, command) => ({
      cameraId,
      commandId: command.commandId,
      configurationVersion: 5,
      viewRevision: 1,
      bundleSha256: 'a'.repeat(64),
      replayed: true,
    }));
  const update = vi.fn<CameraPpeContext['client']['updateCameraPpePolicy']>();
  const client = {
    readSavedPpePolicy: read,
    listRegions: vi.fn().mockResolvedValue({ items: [], total: 0 }),
    initializePpePolicy: initialize,
    updateCameraPpePolicy: update,
    updateRegionPpePolicy: vi.fn(),
    activateRegionWithPpePolicy: vi.fn(),
  };
  render(
    <QueryClientProvider client={cache}>
      <CameraPpePolicyPanel
        context={{ client, token: 'test', siteId: 'site-test', setupKey, onUnauthorized: vi.fn() }}
        cameraId={cameraId}
        canWrite
      />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Camera PPE policy' }));
  fireEvent.change(await screen.findByLabelText('Policy mode'), { target: { value: 'EXPLICIT' } });
  fireEvent.click(screen.getByRole('checkbox', { name: 'Gloves' }));
  fireEvent.click(screen.getByRole('button', { name: 'Initialize PPE policies' }));
  await screen.findByRole('alert');
  read.mockResolvedValue({
    cameraId,
    regionId: null,
    configurationVersion: 5,
    savedRevision: 5,
    policy: { mode: 'EXPLICIT', requiredPpe: ['GLOVES'] },
  });
  await cache.invalidateQueries({ queryKey: setupKey });
  fireEvent.click(await screen.findByRole('button', { name: 'Save PPE policy' }));
  await waitFor(() => expect(initialize).toHaveBeenCalledTimes(2));
  expect(initialize.mock.calls[1]).toEqual(initialize.mock.calls[0]);
  expect(update).not.toHaveBeenCalled();
  await screen.findByText('Saved revision 5. Check worker status separately.');
});

describe('FE-2 human PPE labels, tier-free selection, and field-linked validation', () => {
  it('renders localized human PPE labels without Core/Experimental/Cơ bản/Thử nghiệm badges in visible text or aria-describedby in EN and VI', async () => {
    await i18n.changeLanguage('en');
    const cameraId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
    const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const updateCameraPpePolicy = vi
      .fn<CameraPpeContext['client']['updateCameraPpePolicy']>()
      .mockImplementation(async (_token, _site, _cam, command) => ({
        cameraId,
        commandId: command.commandId,
        configurationVersion: 5,
        viewRevision: 1,
        bundleSha256: 'b'.repeat(64),
        replayed: false,
      }));
    const client: CameraPpeContext['client'] = {
      readSavedPpePolicy: vi.fn().mockResolvedValue({
        cameraId,
        regionId: null,
        configurationVersion: 4,
        savedRevision: 2,
        policy: { mode: 'EXPLICIT', requiredPpe: ['HARD_HAT', 'GLOVES'] },
      }),
      listRegions: vi.fn().mockResolvedValue({ items: [], total: 0 }),
      initializePpePolicy: vi.fn(),
      updateCameraPpePolicy,
      updateRegionPpePolicy: vi.fn(),
      activateRegionWithPpePolicy: vi.fn(),
    };

    render(
      <QueryClientProvider client={cache}>
        <CameraPpePolicyPanel
          context={{
            client,
            token: 'token-1',
            siteId: 'site-1',
            setupKey: ['fe2-readiness'],
            onUnauthorized: vi.fn(),
          }}
          cameraId={cameraId}
          canWrite
          expandSignal={1}
        />
      </QueryClientProvider>,
    );

    const hardHatBox = (await screen.findByRole('checkbox', {
      name: 'Hard hat',
    })) as HTMLInputElement;
    const vestBox = screen.getByRole('checkbox', { name: 'Safety vest' }) as HTMLInputElement;
    const glovesBox = screen.getByRole('checkbox', { name: 'Gloves' }) as HTMLInputElement;
    const bootsBox = screen.getByRole('checkbox', { name: 'Boots' }) as HTMLInputElement;
    const gogglesBox = screen.getByRole('checkbox', { name: 'Goggles' }) as HTMLInputElement;

    // Raw enum identifiers are never rendered in primary UI text
    const ppeGroup = screen.getByRole('group', { name: 'Required PPE items' });
    expect(ppeGroup.textContent).not.toMatch(/HARD_HAT|SAFETY_VEST/);

    // Current saved selection (including experimental Gloves) is preserved
    expect(hardHatBox.checked).toBe(true);
    expect(glovesBox.checked).toBe(true);
    expect(vestBox.checked).toBe(false);
    expect(bootsBox.checked).toBe(false);
    expect(gogglesBox.checked).toBe(false);

    // Zero tier badges (Core / Experimental / Cơ bản / Thử nghiệm) or internal Hold jargon
    expect(screen.queryByText('Core')).toBeNull();
    expect(screen.queryByText('Experimental')).toBeNull();
    expect(ppeGroup.querySelector('[data-readiness-tier]')).toBeNull();
    expect(ppeGroup.textContent).not.toMatch(
      /Core|Experimental|Cơ bản|Thử nghiệm|Hold|readiness claim|accuracy claim/i,
    );

    // One concise configuration-application guidance note without baseline/experimental tier split
    const guidanceNote = screen.getByTestId('ppe-readiness-guidance');
    expect(guidanceNote.textContent).toMatch(/Saved changes apply once the camera confirms/i);
    expect(guidanceNote.textContent).not.toMatch(
      /\bCore\b|\bExperimental\b|\bbaseline\b|Hold|model readiness claim/i,
    );

    // Accessible descriptions bind each checkbox to the concise guidance note with zero tier labels
    for (const checkbox of [hardHatBox, vestBox, glovesBox, bootsBox, gogglesBox]) {
      const described = resolveDescribedByText(checkbox);
      expect(described).toContain(guidanceNote.textContent ?? '');
      expect(described).not.toMatch(/\bCore\b|\bExperimental\b|\bbaseline\b|Cơ bản|Thử nghiệm/i);
    }

    // Vietnamese human labels without Cơ bản / Thử nghiệm badges in visible text or aria-describedby
    await i18n.changeLanguage('vi');
    await waitFor(() => {
      const viHardHat = screen.getByRole('checkbox', { name: 'Mũ bảo hộ' });
      const viVest = screen.getByRole('checkbox', { name: 'Áo phản quang' });
      const viGloves = screen.getByRole('checkbox', { name: 'Găng tay' });
      const viBoots = screen.getByRole('checkbox', { name: 'Giày bảo hộ' });
      const viGoggles = screen.getByRole('checkbox', { name: 'Kính bảo hộ' });
      expect(screen.queryByText('Cơ bản')).toBeNull();
      expect(screen.queryByText('Thử nghiệm')).toBeNull();
      const viGuidance = screen.getByTestId('ppe-readiness-guidance');
      expect(viGuidance.textContent).toMatch(/Bản đã lưu chỉ áp dụng sau khi camera xác nhận/i);
      expect(viGuidance.textContent).not.toMatch(/Cơ bản|Thử nghiệm|Tạm giữ/i);
      for (const checkbox of [viHardHat, viVest, viGloves, viBoots, viGoggles]) {
        const described = resolveDescribedByText(checkbox);
        expect(described).toContain(viGuidance.textContent ?? '');
        expect(described).not.toMatch(/Cơ bản|Thử nghiệm|\bCore\b|\bExperimental\b/i);
      }
    });

    // Switch back to EN, toggle Safety vest by human label, and verify canonical enum payload is preserved
    await i18n.changeLanguage('en');
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Safety vest' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save PPE policy' }));
    await waitFor(() => expect(updateCameraPpePolicy).toHaveBeenCalledTimes(1));
    expect(updateCameraPpePolicy.mock.calls[0]?.[3]?.policy).toEqual({
      mode: 'EXPLICIT',
      requiredPpe: ['GLOVES', 'HARD_HAT', 'SAFETY_VEST'],
    });
  });

  it('links accessible EN/VI inline validation via aria-describedby when EXPLICIT selection is empty', async () => {
    await i18n.changeLanguage('en');
    const cameraId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
    const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const client: CameraPpeContext['client'] = {
      readSavedPpePolicy: vi.fn().mockResolvedValue({
        cameraId,
        regionId: null,
        configurationVersion: 2,
        savedRevision: 1,
        policy: { mode: 'EXPLICIT', requiredPpe: ['HARD_HAT'] },
      }),
      listRegions: vi.fn().mockResolvedValue({ items: [], total: 0 }),
      initializePpePolicy: vi.fn(),
      updateCameraPpePolicy: vi.fn(),
      updateRegionPpePolicy: vi.fn(),
      activateRegionWithPpePolicy: vi.fn(),
    };

    render(
      <QueryClientProvider client={cache}>
        <CameraPpePolicyPanel
          context={{
            client,
            token: 'token-1',
            siteId: 'site-1',
            setupKey: ['fe2-empty-explicit'],
            onUnauthorized: vi.fn(),
          }}
          cameraId={cameraId}
          canWrite
          expandSignal={1}
        />
      </QueryClientProvider>,
    );

    const hardHatBox = await screen.findByRole('checkbox', { name: 'Hard hat' });
    const saveButton = screen.getByRole('button', { name: 'Save PPE policy' }) as HTMLButtonElement;
    expect(saveButton.disabled).toBe(false);
    expect(screen.queryByTestId('ppe-policy-explicit-validation')).toBeNull();
    expect(hardHatBox.getAttribute('aria-invalid')).toBeNull();

    // Unchecking the last PPE item locks Save and links inline EN explanation via aria-describedby
    fireEvent.click(hardHatBox);
    expect(saveButton.disabled).toBe(true);
    const validationMsg = screen.getByTestId('ppe-policy-explicit-validation');
    expect(validationMsg.textContent).toMatch(/Select at least one PPE item/i);
    expect(hardHatBox.getAttribute('aria-invalid')).toBe('true');
    expect(resolveDescribedByText(hardHatBox)).toContain(validationMsg.textContent ?? '');

    const ppeGroup = screen.getByRole('group', { name: 'Required PPE items' });
    expect(resolveDescribedByText(ppeGroup)).toContain(validationMsg.textContent ?? '');

    // Vietnamese translation for empty EXPLICIT selection
    await i18n.changeLanguage('vi');
    await waitFor(() => {
      const viHardHatBox = screen.getByRole('checkbox', { name: 'Mũ bảo hộ' });
      const viValidation = screen.getByTestId('ppe-policy-explicit-validation');
      expect(viValidation.textContent).toMatch(/Chọn ít nhất một hạng mục PPE/i);
      expect(resolveDescribedByText(viHardHatBox)).toContain(viValidation.textContent ?? '');
    });

    // Re-selecting an item clears validation, removes aria-invalid, leaves zero dangling IDs, and unlocks Save
    await i18n.changeLanguage('en');
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Safety vest' }));
    expect(screen.queryByTestId('ppe-policy-explicit-validation')).toBeNull();
    const updatedHardHatBox = screen.getByRole('checkbox', { name: 'Hard hat' });
    expect(updatedHardHatBox.getAttribute('aria-invalid')).toBeNull();
    resolveDescribedByText(updatedHardHatBox);
    expect(
      (screen.getByRole('button', { name: 'Save PPE policy' }) as HTMLButtonElement).disabled,
    ).toBe(false);
  });

  it('links accessible EN/VI inline validation via aria-describedby when DISABLED reason is blank or whitespace-only', async () => {
    await i18n.changeLanguage('en');
    const cameraId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3';
    const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const updateCameraPpePolicy = vi
      .fn<CameraPpeContext['client']['updateCameraPpePolicy']>()
      .mockImplementation(async (_token, _site, _cam, command) => ({
        cameraId,
        commandId: command.commandId,
        configurationVersion: 4,
        viewRevision: 1,
        bundleSha256: 'c'.repeat(64),
        replayed: false,
      }));
    const client: CameraPpeContext['client'] = {
      readSavedPpePolicy: vi.fn().mockResolvedValue({
        cameraId,
        regionId: null,
        configurationVersion: 3,
        savedRevision: 1,
        policy: { mode: 'EXPLICIT', requiredPpe: ['HARD_HAT'] },
      }),
      listRegions: vi.fn().mockResolvedValue({ items: [], total: 0 }),
      initializePpePolicy: vi.fn(),
      updateCameraPpePolicy,
      updateRegionPpePolicy: vi.fn(),
      activateRegionWithPpePolicy: vi.fn(),
    };

    render(
      <QueryClientProvider client={cache}>
        <CameraPpePolicyPanel
          context={{
            client,
            token: 'token-1',
            siteId: 'site-1',
            setupKey: ['fe2-blank-disabled'],
            onUnauthorized: vi.fn(),
          }}
          cameraId={cameraId}
          canWrite
          expandSignal={1}
        />
      </QueryClientProvider>,
    );

    const modeSelect = await screen.findByLabelText('Policy mode');
    fireEvent.change(modeSelect, { target: { value: 'DISABLED' } });

    const reasonInput = screen.getByLabelText('Reason') as HTMLInputElement;
    const saveButton = screen.getByRole('button', { name: 'Save PPE policy' }) as HTMLButtonElement;
    expect(saveButton.disabled).toBe(true);
    expect(reasonInput.getAttribute('aria-invalid')).toBe('true');

    const emptyReasonMsg = screen.getByTestId('ppe-policy-disabled-validation');
    expect(emptyReasonMsg.textContent).toMatch(/Enter a reason for turning off PPE checks/i);
    expect(resolveDescribedByText(reasonInput)).toContain(emptyReasonMsg.textContent ?? '');

    // Whitespace-only input still keeps Save locked and retains inline explanation
    fireEvent.change(reasonInput, { target: { value: '   ' } });
    expect(saveButton.disabled).toBe(true);
    expect(reasonInput.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByTestId('ppe-policy-disabled-validation')).toBeTruthy();

    // Vietnamese translation for blank DISABLED reason
    await i18n.changeLanguage('vi');
    await waitFor(() => {
      const viReasonInput = screen.getByLabelText('Lý do');
      const viReasonMsg = screen.getByTestId('ppe-policy-disabled-validation');
      expect(viReasonMsg.textContent).toMatch(/Nhập lý do tắt kiểm tra PPE/i);
      expect(resolveDescribedByText(viReasonInput)).toContain(viReasonMsg.textContent ?? '');
    });

    // Valid reason clears validation and submits exact trimmed v2 payload without extra keys
    await i18n.changeLanguage('en');
    const enReasonInput = await screen.findByLabelText('Reason');
    fireEvent.change(enReasonInput, { target: { value: '  Scheduled crane maintenance  ' } });
    expect(screen.queryByTestId('ppe-policy-disabled-validation')).toBeNull();
    expect(enReasonInput.getAttribute('aria-invalid')).toBeNull();
    expect(enReasonInput.getAttribute('aria-describedby')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Save PPE policy' }));
    await waitFor(() => expect(updateCameraPpePolicy).toHaveBeenCalledTimes(1));
    expect(updateCameraPpePolicy.mock.calls[0]?.[3]?.policy).toEqual({
      mode: 'DISABLED',
      reason: 'Scheduled crane maintenance',
    });
  });

  it('preserves standalone PolicyFields contract compatibility and read-only behavior for ZonePpeCameraRegionDrawer callers', async () => {
    await i18n.changeLanguage('en');
    const states: PpePolicyDraft[] = [];
    function Harness() {
      const [draft, setDraft] = useState<PpePolicyDraft>({ mode: '' });
      return (
        <PolicyFields
          value={draft}
          onChange={(next) => {
            states.push(next);
            setDraft(next);
          }}
          allowInherit
          label="Region PPE policy"
        />
      );
    }

    render(<Harness />);
    const modeSelect = screen.getByLabelText('Policy mode');

    fireEvent.change(modeSelect, { target: { value: 'EXPLICIT' } });
    expect(screen.getByTestId('ppe-policy-explicit-validation')).toBeTruthy();
    expect(screen.queryByText('Core')).toBeNull();
    expect(screen.queryByText('Experimental')).toBeNull();

    fireEvent.click(screen.getByRole('checkbox', { name: 'Boots' }));
    expect(screen.queryByTestId('ppe-policy-explicit-validation')).toBeNull();
    expect(parseRegionPpePolicy(states.at(-1))).toEqual({
      mode: 'EXPLICIT',
      requiredPpe: ['BOOTS'],
    });

    fireEvent.change(modeSelect, { target: { value: 'INHERIT' } });
    expect(parseRegionPpePolicy(states.at(-1))).toEqual({ mode: 'INHERIT' });

    fireEvent.change(modeSelect, { target: { value: 'DISABLED' } });
    expect(screen.getByTestId('ppe-policy-disabled-validation')).toBeTruthy();

    // Control characters in reason keep Save locked with field-linked explanation
    fireEvent.change(screen.getByLabelText('Reason'), {
      target: { value: 'Walkway\u0007buffer' },
    });
    expect(parseRegionPpePolicy(states.at(-1))).toBeNull();
    expect(screen.getByTestId('ppe-policy-disabled-validation').textContent).toMatch(
      /without control characters/i,
    );

    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Walkway buffer' } });
    expect(screen.queryByTestId('ppe-policy-disabled-validation')).toBeNull();
    expect(parseRegionPpePolicy(states.at(-1))).toEqual({
      mode: 'DISABLED',
      reason: 'Walkway buffer',
    });

    // Read-only mode preserves concise readiness guidance while suppressing edit validation prompts
    cleanup();
    render(
      <PolicyFields
        value={{ mode: 'EXPLICIT', requiredPpe: [] }}
        onChange={vi.fn()}
        allowInherit={false}
        label="Read-only camera policy"
        readOnly
      />,
    );
    expect(screen.getByTestId('ppe-readiness-guidance')).toBeTruthy();
    expect(screen.queryByTestId('ppe-policy-explicit-validation')).toBeNull();
  });
});

describe('CameraPpePolicyPanel save error focus and keyboard accessibility', () => {
  const FOCUS_SITE_ID = '11111111-1111-4111-8111-111111111111';
  const FOCUS_CAMERA_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const FOCUS_REGION_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  const FOCUS_ZONE_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

  function renderSaveErrorPanel(options: {
    setupKey: readonly unknown[];
    client?: Partial<CameraPpeContext['client']>;
    viewValidity?: 'UNAVAILABLE' | 'NEEDS_REVALIDATION';
    onOpenReference?: (trigger: HTMLButtonElement) => void;
  }) {
    const baseSaved = {
      cameraId: FOCUS_CAMERA_ID,
      regionId: null,
      configurationVersion: 4,
      savedRevision: 4,
      policy: { mode: 'EXPLICIT' as const, requiredPpe: ['HARD_HAT' as const] },
    };
    const client: CameraPpeContext['client'] = {
      readSavedPpePolicy: vi.fn().mockResolvedValue(baseSaved),
      listRegions: vi.fn().mockResolvedValue({ items: [], total: 0 }),
      initializePpePolicy: vi.fn(),
      updateCameraPpePolicy: vi.fn(),
      updateRegionPpePolicy: vi.fn(),
      activateRegionWithPpePolicy: vi.fn(),
      ...options.client,
    };
    const statusContext = options.viewValidity
      ? {
          enabled: true,
          client: {
            getCameraApplicationStatus: vi.fn().mockResolvedValue({
              cameraId: FOCUS_CAMERA_ID,
              siteId: FOCUS_SITE_ID,
              desiredRevision: 4,
              reportedRevision: null,
              applicationState: 'UNCONFIRMED' as const,
              observedAt: new Date().toISOString(),
              lastReceiptAt: null,
              viewValidity: options.viewValidity,
              reasonCode: 'NO_WORKER_GENERATION',
            }),
          },
          token: 'test',
          siteId: FOCUS_SITE_ID,
          setupKey: options.setupKey,
          onUnauthorized: vi.fn(),
        }
      : undefined;

    return render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <CameraPpePolicyPanel
          cameraId={FOCUS_CAMERA_ID}
          canWrite
          expandSignal={1}
          onOpenReference={options.onOpenReference}
          statusContext={statusContext}
          context={{
            client,
            token: 'test',
            siteId: FOCUS_SITE_ID,
            setupKey: options.setupKey,
            onUnauthorized: vi.fn(),
          }}
        />
      </QueryClientProvider>,
    );
  }

  it('moves focus to the save error alert on timeout/503 failures, re-focuses on consecutive retry failure, and preserves draft and commandId', async () => {
    await i18n.changeLanguage('en');
    const updateCameraPpePolicy = vi
      .fn()
      .mockRejectedValueOnce(new ApiError('timeout', 'Request timed out'))
      .mockRejectedValueOnce(new ApiError('http', 'Service unavailable', 503))
      .mockImplementationOnce(async (_token, _site, _camera, command) => ({
        cameraId: FOCUS_CAMERA_ID,
        commandId: command.commandId,
        configurationVersion: 5,
        viewRevision: 1,
        bundleSha256: 'c'.repeat(64),
        replayed: false,
      }));

    renderSaveErrorPanel({
      setupKey: ['save-error-focus-timeout'],
      client: { updateCameraPpePolicy },
    });

    const vest = await screen.findByRole<HTMLInputElement>('checkbox', { name: 'Safety vest' });
    fireEvent.click(vest);
    expect(vest.checked).toBe(true);

    const saveButton = screen.getByRole<HTMLButtonElement>('button', { name: 'Save PPE policy' });
    saveButton.focus();
    fireEvent.click(saveButton);

    const errorAlert = await screen.findByRole('alert');
    expect(errorAlert.getAttribute('tabindex')).toBe('-1');
    await waitFor(() => expect(document.activeElement).toBe(errorAlert));
    expect(resolveDescribedByText(saveButton)).toContain(errorAlert.textContent ?? '');
    expect(vest.checked).toBe(true);

    // Vietnamese copy stays linked to the Save button without dangling IDs or stealing focus back
    await i18n.changeLanguage('vi');
    await waitFor(() => {
      const viSave = screen.getByRole<HTMLButtonElement>('button', { name: 'Lưu chính sách PPE' });
      const viAlert = screen.getByRole('alert');
      expect(resolveDescribedByText(viSave)).toContain(viAlert.textContent ?? '');
    });

    // Consecutive retry failure moves focus back to the save error alert and replays the exact commandId
    await i18n.changeLanguage('en');
    const retrySaveButton = await screen.findByRole<HTMLButtonElement>('button', {
      name: 'Save PPE policy',
    });
    retrySaveButton.focus();
    expect(document.activeElement).toBe(retrySaveButton);
    fireEvent.click(retrySaveButton);

    await waitFor(() => expect(updateCameraPpePolicy).toHaveBeenCalledTimes(2));
    const repeatedErrorAlert = screen.getByRole('alert');
    await waitFor(() => expect(document.activeElement).toBe(repeatedErrorAlert));
    expect(updateCameraPpePolicy.mock.calls[1]?.[3]).toEqual(
      updateCameraPpePolicy.mock.calls[0]?.[3],
    );

    // Succeeding on the next retry clears the error alert without dangling aria-describedby targets
    retrySaveButton.focus();
    fireEvent.click(retrySaveButton);
    await waitFor(() => expect(updateCameraPpePolicy).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(resolveDescribedByText(retrySaveButton)).toBeTruthy();
  });

  it('moves focus to the version-review alert after a 409 save conflict without stealing focus when manually switching scopes', async () => {
    await i18n.changeLanguage('en');
    let revision = 4;

    renderSaveErrorPanel({
      setupKey: ['save-error-focus-409'],
      client: {
        readSavedPpePolicy: vi.fn(async (_token, _site, _cam, regId: string | null) => ({
          cameraId: FOCUS_CAMERA_ID,
          regionId: regId,
          configurationVersion: revision,
          savedRevision: revision,
          policy: regId
            ? { mode: 'INHERIT' as const }
            : { mode: 'EXPLICIT' as const, requiredPpe: ['HARD_HAT' as const] },
        })),
        listRegions: vi.fn().mockResolvedValue({
          items: [
            {
              id: FOCUS_REGION_ID,
              cameraId: FOCUS_CAMERA_ID,
              zoneId: FOCUS_ZONE_ID,
              polygon: {
                coordinates: [
                  [0.1, 0.1],
                  [0.4, 0.1],
                  [0.4, 0.4],
                ],
              },
              coordinateSpace: 'NORMALIZED_0_1',
              version: 1,
              isActive: true,
              createdAt: '2026-12-01T00:00:00.000Z',
            },
          ],
          total: 1,
        }),
        listZones: vi.fn().mockResolvedValue({
          items: [
            {
              id: FOCUS_ZONE_ID,
              siteId: FOCUS_SITE_ID,
              code: 'Z-01',
              name: 'Crane Bay',
              type: 'HAZARDOUS',
              restrictionPolicy: 'NONE',
              requiredPpe: [],
              configurationLocked: false,
              createdAt: '2026-12-01T00:00:00.000Z',
            },
          ],
          total: 1,
        }),
        updateCameraPpePolicy: vi.fn().mockImplementationOnce(async () => {
          revision = 5;
          throw new ApiError('http', 'Conflict', 409);
        }),
      },
    });

    // Park a v4 region draft first so we can verify manual scope switching does not steal focus later
    const scopeSelect = (await screen.findByLabelText('Policy scope')) as HTMLSelectElement;
    fireEvent.change(scopeSelect, { target: { value: FOCUS_REGION_ID } });
    const regionMode = (await screen.findByLabelText('Policy mode')) as HTMLSelectElement;
    fireEvent.change(regionMode, { target: { value: 'DISABLED' } });
    fireEvent.change(await screen.findByLabelText('Reason'), {
      target: { value: 'Temporary lift exclusion' },
    });

    // Return to camera default, edit, and trigger a 409 save conflict
    fireEvent.change(scopeSelect, { target: { value: '' } });
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Safety vest' }));
    const saveButton = screen.getByRole<HTMLButtonElement>('button', { name: 'Save PPE policy' });
    saveButton.focus();
    fireEvent.click(saveButton);

    const keepBtn = await screen.findByRole('button', { name: 'Keep draft against version 5' });
    const reviewAlert = keepBtn.closest('[role="alert"]') as HTMLElement | null;
    expect(reviewAlert).not.toBeNull();
    expect(reviewAlert!.getAttribute('tabindex')).toBe('-1');
    await waitFor(() => expect(document.activeElement).toBe(reviewAlert));
    expect(resolveDescribedByText(saveButton)).toContain('version 4 to 5');

    // Accepting version review returns focus to Save without auto-saving
    keepBtn.focus();
    fireEvent.click(keepBtn);
    await waitFor(() => expect(saveButton.disabled).toBe(false));
    expect(document.activeElement).toBe(saveButton);

    // Manually switching to the parked v4 region draft shows review alert WITHOUT stealing focus from the selector
    scopeSelect.focus();
    fireEvent.change(scopeSelect, { target: { value: FOCUS_REGION_ID } });
    await screen.findByRole('button', { name: 'Keep draft against version 5' });
    expect(document.activeElement).toBe(scopeSelect);
  });

  it.each([503, 403])(
    'retrying policy load after %i returns focus to the recovered editor',
    async (status) => {
      const readSavedPpePolicy = vi
        .fn()
        .mockRejectedValueOnce(new ApiError('http', 'Failed', status))
        .mockResolvedValue({
          cameraId: FOCUS_CAMERA_ID,
          regionId: null,
          configurationVersion: 4,
          savedRevision: 4,
          policy: { mode: 'EXPLICIT', requiredPpe: ['HARD_HAT'] },
        });
      renderSaveErrorPanel({ setupKey: ['load-retry', status], client: { readSavedPpePolicy } });
      const retry = await screen.findByRole('button', { name: 'Retry' });
      retry.focus();
      fireEvent.click(retry);
      const editor = await screen.findByRole('heading', { name: 'Edit policy scope' });
      expect(readSavedPpePolicy).toHaveBeenCalledTimes(2);
      await waitFor(() => expect(document.activeElement === editor).toBe(true));
    },
  );

  it('moves focus to the latched denial alert on 403 save failure and focuses 409 reference-required error controls', async () => {
    await i18n.changeLanguage('en');

    // Case 1: 403 hard denial during save unmounts editor and focuses the denial alert
    renderSaveErrorPanel({
      setupKey: ['save-error-focus-403'],
      client: {
        updateCameraPpePolicy: vi
          .fn()
          .mockRejectedValueOnce(new ApiError('http', 'Forbidden', 403)),
      },
    });

    fireEvent.click(await screen.findByRole('checkbox', { name: 'Safety vest' }));
    const save403 = screen.getByRole<HTMLButtonElement>('button', { name: 'Save PPE policy' });
    save403.focus();
    fireEvent.click(save403);

    const denialAlert = await screen.findByRole('alert');
    expect(denialAlert.textContent).toMatch(/do not have permission/i);
    expect(denialAlert.getAttribute('tabindex')).toBe('-1');
    await waitFor(() => expect(document.activeElement).toBe(denialAlert));
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();

    // Case 2: 409 with UNAVAILABLE reference frame focuses the save-error alert containing reference recovery buttons
    cleanup();
    const onOpenReference = vi.fn();
    renderSaveErrorPanel({
      setupKey: ['save-error-focus-409-ref'],
      viewValidity: 'UNAVAILABLE',
      onOpenReference,
      client: {
        updateCameraPpePolicy: vi.fn().mockRejectedValueOnce(new ApiError('http', 'Conflict', 409)),
      },
    });

    fireEvent.click(await screen.findByRole('checkbox', { name: 'Safety vest' }));
    const save409Ref = screen.getByRole<HTMLButtonElement>('button', { name: 'Save PPE policy' });
    save409Ref.focus();
    fireEvent.click(save409Ref);

    const reload409Btn = await screen.findByTestId('camera-ppe-409-reload-policy');
    const refErrorAlert = reload409Btn.closest('[role="alert"]') as HTMLElement | null;
    expect(refErrorAlert).not.toBeNull();
    expect(refErrorAlert!.getAttribute('tabindex')).toBe('-1');
    await waitFor(() => expect(document.activeElement).toBe(refErrorAlert));
    const openRefBtn = await screen.findByTestId('camera-ppe-409-open-reference');
    fireEvent.click(openRefBtn);
    expect(onOpenReference).toHaveBeenCalledWith(openRefBtn);

    reload409Btn.focus();
    fireEvent.click(reload409Btn);
    await waitFor(() => expect(screen.queryByTestId('camera-ppe-409-reload-policy')).toBeNull());
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Edit policy scope' }));
    expect(screen.getByTestId('camera-ppe-unsaved-draft')).toBeTruthy();
  });

  it('offers an immediate in-alert Retry save button on transient PPE save errors (preserving draft and commandId without double-submits) while withholding it on 400 validation errors (EN/VI)', async () => {
    await i18n.changeLanguage('en');
    const deferredRetry: {
      resolve: ((value: unknown) => void) | null;
    } = { resolve: null };
    const updateCameraPpePolicy = vi
      .fn()
      .mockRejectedValueOnce(new ApiError('http', 'Service unavailable', 503))
      .mockImplementationOnce(
        async (_token, _site, _camera, command) =>
          new Promise((resolve) => {
            deferredRetry.resolve = () =>
              resolve({
                cameraId: FOCUS_CAMERA_ID,
                commandId: command.commandId,
                configurationVersion: 5,
                viewRevision: 1,
                bundleSha256: 'd'.repeat(64),
                replayed: false,
              });
          }),
      );

    renderSaveErrorPanel({
      setupKey: ['save-error-inline-retry-transient'],
      client: { updateCameraPpePolicy },
    });

    const vest = await screen.findByRole<HTMLInputElement>('checkbox', { name: 'Safety vest' });
    fireEvent.click(vest);
    fireEvent.click(screen.getByRole('button', { name: 'Save PPE policy' }));

    const errorAlert = await screen.findByTestId('camera-ppe-save-error');
    expect(errorAlert.textContent).toMatch(/unsaved changes are kept/i);
    const retryBtn = within(errorAlert).getByTestId(
      'camera-ppe-save-error-retry',
    ) as HTMLButtonElement;
    expect(retryBtn.textContent).toMatch(/Retry save/i);
    expect(vest.checked).toBe(true);

    // Vietnamese copy parity
    await i18n.changeLanguage('vi');
    await waitFor(() => {
      const viAlert = screen.getByTestId('camera-ppe-save-error');
      expect(viAlert.textContent).toMatch(/thay đổi chưa lưu vẫn được giữ nguyên/i);
      expect(within(viAlert).getByTestId('camera-ppe-save-error-retry').textContent).toMatch(
        /Thử lưu lại/i,
      );
    });

    // Rapid double-click on in-alert Retry save sends only one idempotent replay with the same commandId
    await i18n.changeLanguage('en');
    const inAlertRetry = await screen.findByTestId('camera-ppe-save-error-retry');
    fireEvent.click(inAlertRetry);
    fireEvent.click(inAlertRetry);
    await waitFor(() => expect(updateCameraPpePolicy).toHaveBeenCalledTimes(2));
    expect(updateCameraPpePolicy.mock.calls[1]?.[3]).toEqual(
      updateCameraPpePolicy.mock.calls[0]?.[3],
    );

    deferredRetry.resolve?.(undefined);
    await waitFor(() => expect(screen.queryByTestId('camera-ppe-save-error')).toBeNull());

    // 400 validation error keeps draft for user correction and must NOT show a blind Retry save button
    cleanup();
    renderSaveErrorPanel({
      setupKey: ['save-error-inline-retry-400'],
      client: {
        updateCameraPpePolicy: vi
          .fn()
          .mockRejectedValueOnce(new ApiError('http', 'Bad Request', 400)),
      },
    });
    const vest400 = await screen.findByRole<HTMLInputElement>('checkbox', { name: 'Safety vest' });
    fireEvent.click(vest400);
    fireEvent.click(screen.getByRole('button', { name: 'Save PPE policy' }));
    await screen.findByTestId('camera-ppe-save-error');
    expect(screen.queryByTestId('camera-ppe-save-error-retry')).toBeNull();
    expect(vest400.checked).toBe(true);
  });

  it('isolates PPE policy cache and error/confirm-close state across Site/camera switches and surfaces 403 permission denial on selected region policy (EN/VI)', async () => {
    await i18n.changeLanguage('en');
    const SITE_B_ID = '22222222-2222-4222-8222-222222222222';
    const INACTIVE_REGION_ID = FOCUS_REGION_ID;
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: 60_000 } },
    });
    const onDraftStateChange = vi.fn();

    const readSavedPpePolicy = vi
      .fn()
      .mockImplementation(
        async (_token: string, siteId: string, _camId: string, regId: string | null) => {
          if (siteId === SITE_B_ID && regId === INACTIVE_REGION_ID) {
            throw new ApiError('http', 'Forbidden', 403);
          }
          if (siteId === SITE_B_ID) {
            return {
              cameraId: FOCUS_CAMERA_ID,
              regionId: null,
              configurationVersion: 9,
              savedRevision: 9,
              policy: { mode: 'EXPLICIT' as const, requiredPpe: ['SAFETY_VEST' as const] },
            };
          }
          return {
            cameraId: FOCUS_CAMERA_ID,
            regionId: regId,
            configurationVersion: 4,
            savedRevision: 4,
            policy: regId
              ? { mode: 'INHERIT' as const }
              : { mode: 'EXPLICIT' as const, requiredPpe: ['HARD_HAT' as const] },
          };
        },
      );
    const listRegions = vi.fn().mockResolvedValue({
      items: [
        {
          id: INACTIVE_REGION_ID,
          cameraId: FOCUS_CAMERA_ID,
          zoneId: FOCUS_ZONE_ID,
          polygon: {
            coordinates: [
              [0.1, 0.1],
              [0.4, 0.1],
              [0.4, 0.4],
            ],
          },
          coordinateSpace: 'NORMALIZED_0_1' as const,
          version: 1,
          isActive: false,
          createdAt: '2026-12-01T00:00:00.000Z',
        },
      ],
      total: 1,
    });
    const activateRegionWithPpePolicy = vi
      .fn()
      .mockRejectedValueOnce(new ApiError('http', 'Service unavailable', 503));

    const client: CameraPpeContext['client'] = {
      readSavedPpePolicy,
      listRegions,
      initializePpePolicy: vi.fn(),
      updateCameraPpePolicy: vi.fn(),
      updateRegionPpePolicy: vi.fn(),
      activateRegionWithPpePolicy,
    };

    const makeContext = (siteId: string): CameraPpeContext => ({
      client,
      token: 'test-token',
      siteId,
      setupKey: ['site-scope-isolation'],
      onUnauthorized: vi.fn(),
    });

    const { rerender } = render(
      <QueryClientProvider client={queryClient}>
        <CameraPpePolicyPanel
          cameraId={FOCUS_CAMERA_ID}
          canWrite
          defaultOpen
          onDraftStateChange={onDraftStateChange}
          context={makeContext(FOCUS_SITE_ID)}
        />
      </QueryClientProvider>,
    );

    // 1) Site A: trigger clean-scope region activation 503 error, then dirty form + open discard prompt
    const scopeSelect = (await screen.findByLabelText('Policy scope')) as HTMLSelectElement;
    fireEvent.change(scopeSelect, { target: { value: INACTIVE_REGION_ID } });
    fireEvent.click(
      await screen.findByRole('button', { name: 'Activate region with this policy' }),
    );
    await screen.findByTestId('camera-ppe-save-error-retry');

    fireEvent.change(scopeSelect, { target: { value: '' } });
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Safety vest' }));
    fireEvent.click(screen.getByRole('button', { name: /Camera PPE policy/i }));
    expect(screen.getByRole('button', { name: 'Discard changes' })).toBeTruthy();

    // 2) Switch to Site B (even without changing external React key):
    //    must fetch Site B's own policy (not reuse Site A cache), clear discard prompt & prior errors
    rerender(
      <QueryClientProvider client={queryClient}>
        <CameraPpePolicyPanel
          cameraId={FOCUS_CAMERA_ID}
          canWrite
          defaultOpen
          onDraftStateChange={onDraftStateChange}
          context={makeContext(SITE_B_ID)}
        />
      </QueryClientProvider>,
    );

    await waitFor(() =>
      expect(readSavedPpePolicy).toHaveBeenCalledWith(
        'test-token',
        SITE_B_ID,
        FOCUS_CAMERA_ID,
        null,
        expect.any(Object),
      ),
    );
    expect(screen.queryByRole('button', { name: 'Discard changes' })).toBeNull();
    expect(screen.queryByTestId('camera-ppe-save-error')).toBeNull();

    // 3) On Site B, selecting a region whose policy read returns 403 must surface the permission denial alert (EN/VI)
    const siteBScopeSelect = (await screen.findByLabelText('Policy scope')) as HTMLSelectElement;
    fireEvent.change(siteBScopeSelect, { target: { value: INACTIVE_REGION_ID } });
    const denialAlert = await screen.findByTestId('camera-ppe-denial-error');
    expect(denialAlert.textContent).toMatch(/do not have permission/i);

    await i18n.changeLanguage('vi');
    await waitFor(() => {
      expect(screen.getByTestId('camera-ppe-denial-error').textContent).toMatch(/không có quyền/i);
    });
    await i18n.changeLanguage('en');
  });

  it('stacks SavedVsAppliedBanner above capability note on narrow screens and keeps camera-ppe-save-bar in normal flow (non-sticky) when dirty', async () => {
    await i18n.changeLanguage('en');
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const client: CameraPpeContext['client'] = {
      readSavedPpePolicy: vi.fn().mockResolvedValue({
        cameraId: FOCUS_CAMERA_ID,
        regionId: null,
        configurationVersion: 5,
        savedRevision: 5,
        policy: { mode: 'EXPLICIT' as const, requiredPpe: ['HARD_HAT' as const] },
      }),
      listRegions: vi.fn().mockResolvedValue({ items: [], total: 0 }),
      initializePpePolicy: vi.fn(),
      updateCameraPpePolicy: vi.fn(),
      updateRegionPpePolicy: vi.fn(),
      activateRegionWithPpePolicy: vi.fn(),
    };

    render(
      <QueryClientProvider client={queryClient}>
        <CameraPpePolicyPanel
          cameraId={FOCUS_CAMERA_ID}
          canWrite
          defaultOpen
          embeddedInTab
          context={{
            client,
            token: 'test-token',
            siteId: FOCUS_SITE_ID,
            setupKey: ['mobile-layout-non-sticky'],
            onUnauthorized: vi.fn(),
          }}
        />
      </QueryClientProvider>,
    );

    const syncStatus = await screen.findByTestId('camera-ppe-sync-status');
    const syncWrapper = syncStatus.parentElement as HTMLElement;
    const headerRow = syncWrapper.parentElement as HTMLElement;
    expect(headerRow.className).toContain('flex-col');
    expect(headerRow.className).toContain('sm:flex-row');
    expect(syncWrapper.className).toContain('w-full');
    expect(syncWrapper.className).toContain('sm:min-w-[16rem]');

    const overview = screen.getByTestId('camera-ppe-saved-overview');
    expect(overview.tagName).toBe('DETAILS');
    const summary = overview.querySelector('summary')!;
    expect(summary.textContent).toMatch(/Saved effective PPE/i);
    expect(overview.hasAttribute('open')).toBe(false);
    fireEvent.click(summary);
    expect(overview.hasAttribute('open')).toBe(true);
    fireEvent.click(summary);
    expect(overview.hasAttribute('open')).toBe(false);

    // Make draft dirty -> save bar must stay in normal flow (never sticky bottom-0 covering checkboxes)
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Safety vest' }));
    const saveBar = screen.getByTestId('camera-ppe-save-bar');
    expect(saveBar.className).not.toContain('sticky');
    expect(saveBar.className).not.toContain('bottom-0');
  });

  it('clears latched attempt on definitive 400 validation failure so subsequent version changes surface review alert, and locks fetch Retry button while reloading (EN/VI)', async () => {
    await i18n.changeLanguage('en');
    let revision = 4;
    let shouldFailFetch = false;
    const deferredFetchRetry: { resolve: (() => void) | null } = { resolve: null };

    const readSavedPpePolicy = vi.fn().mockImplementation(async () => {
      if (shouldFailFetch) {
        shouldFailFetch = false;
        throw new ApiError('http', 'Policy read unavailable', 503);
      }
      if (deferredFetchRetry.resolve === null && revision === 5) {
        return new Promise((resolve) => {
          deferredFetchRetry.resolve = () =>
            resolve({
              cameraId: FOCUS_CAMERA_ID,
              regionId: null,
              configurationVersion: revision,
              savedRevision: revision,
              policy: { mode: 'EXPLICIT' as const, requiredPpe: ['HARD_HAT' as const] },
            });
        });
      }
      return {
        cameraId: FOCUS_CAMERA_ID,
        regionId: null,
        configurationVersion: revision,
        savedRevision: revision,
        policy: { mode: 'EXPLICIT' as const, requiredPpe: ['HARD_HAT' as const] },
      };
    });

    const updateCameraPpePolicy = vi
      .fn()
      // 1st attempt: transient 503 -> latches attempt (v4, cmd-1)
      .mockRejectedValueOnce(new ApiError('http', 'Service unavailable', 503))
      // 2nd attempt (retry): definitive 400 validation rejection -> MUST clear attempt!
      .mockRejectedValueOnce(new ApiError('http', 'Invalid PPE payload', 400))
      // 3rd attempt (after v5 review): succeeds with fresh commandId & expectedConfigurationVersion 5
      .mockImplementationOnce(async (_tok, _site, _cam, cmd) => ({
        cameraId: FOCUS_CAMERA_ID,
        commandId: cmd.commandId,
        configurationVersion: 6,
        viewRevision: 1,
        bundleSha256: 'f'.repeat(64),
        replayed: false,
      }));

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const setupKey = ['ppe-retry-400-and-fetch-lock'];

    render(
      <QueryClientProvider client={queryClient}>
        <CameraPpePolicyPanel
          cameraId={FOCUS_CAMERA_ID}
          canWrite
          defaultOpen
          embeddedInTab
          context={{
            client: {
              readSavedPpePolicy,
              listRegions: vi.fn().mockResolvedValue({ items: [], total: 0 }),
              initializePpePolicy: vi.fn(),
              updateCameraPpePolicy,
              updateRegionPpePolicy: vi.fn(),
              activateRegionWithPpePolicy: vi.fn(),
            },
            token: 'test-token',
            siteId: FOCUS_SITE_ID,
            setupKey,
            onUnauthorized: vi.fn(),
          }}
        />
      </QueryClientProvider>,
    );

    const vest = await screen.findByRole<HTMLInputElement>('checkbox', { name: 'Safety vest' });
    fireEvent.click(vest);
    const saveBtn = screen.getByRole<HTMLButtonElement>('button', { name: 'Save PPE policy' });

    // 1) Initial save fails 503 -> Retry save replays exact commandId -> backend returns definitive 400
    fireEvent.click(saveBtn);
    const retrySaveBtn = await screen.findByTestId('camera-ppe-save-error-retry');
    fireEvent.click(retrySaveBtn);
    await waitFor(() => expect(updateCameraPpePolicy).toHaveBeenCalledTimes(2));
    expect(updateCameraPpePolicy.mock.calls[1]?.[3]).toEqual(
      updateCameraPpePolicy.mock.calls[0]?.[3],
    );
    await waitFor(() => expect(screen.queryByTestId('camera-ppe-save-error-retry')).toBeNull());

    // 2) Background policy refetch fails 503, then user clicks Retry -> button disables with Retrying... (EN/VI) while pending
    shouldFailFetch = true;
    await queryClient.invalidateQueries({ queryKey: setupKey });
    const fetchRetryBtn = (await screen.findByRole('button', {
      name: 'Retry',
    })) as HTMLButtonElement;
    expect(fetchRetryBtn.closest('[role="alert"]')?.textContent).toMatch(
      /unsaved PPE changes are still kept/i,
    );

    revision = 5;
    fireEvent.click(fetchRetryBtn);
    await waitFor(() => {
      expect(fetchRetryBtn.disabled).toBe(true);
      expect(fetchRetryBtn.getAttribute('aria-busy')).toBe('true');
      expect(fetchRetryBtn.textContent).toMatch(/Retrying/i);
    });
    await i18n.changeLanguage('vi');
    await waitFor(() => expect(fetchRetryBtn.textContent).toMatch(/Đang thử lại/i));
    await i18n.changeLanguage('en');

    // Resolve retry with v5 -> because 400 cleared the stale v4 attempt, version review alert MUST appear!
    deferredFetchRetry.resolve?.();
    const keepV5Btn = await screen.findByRole('button', { name: 'Keep draft against version 5' });
    expect(screen.getByTestId('camera-ppe-review-alert')).toBeTruthy();

    // After accepting review on v5, saving sends a NEW commandId with expectedConfigurationVersion: 5
    fireEvent.click(keepV5Btn);
    const saveAfterReviewBtn = await screen.findByRole<HTMLButtonElement>('button', {
      name: 'Save PPE policy',
    });
    await waitFor(() => expect(saveAfterReviewBtn.disabled).toBe(false));
    fireEvent.click(saveAfterReviewBtn);
    await waitFor(() => expect(updateCameraPpePolicy).toHaveBeenCalledTimes(3));
    expect(updateCameraPpePolicy.mock.calls[2]?.[3]).toMatchObject({
      expectedConfigurationVersion: 5,
    });
    expect(updateCameraPpePolicy.mock.calls[2]?.[3].commandId).not.toBe(
      updateCameraPpePolicy.mock.calls[0]?.[3].commandId,
    );
  });

  it('recovers cleanly to Camera default when retrying after a 404 deleted region (F1, EN/VI)', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const setupKey = ['camera-ppe-f1-deleted-region'];
    const DELETED_REGION_ID = 'dddddddd-dddd-4ddd-8ddd-ddddddddddd9';
    let regionExists = true;
    const listRegions = vi.fn().mockImplementation(async () => ({
      items: regionExists
        ? [
            {
              id: DELETED_REGION_ID,
              cameraId: FOCUS_CAMERA_ID,
              zoneId: 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1',
              polygon: {
                coordinates: [
                  [0.1, 0.1],
                  [0.4, 0.1],
                  [0.4, 0.4],
                ],
              },
              coordinateSpace: 'NORMALIZED_0_1' as const,
              version: 1,
              isActive: true,
              createdAt: '2026-11-01T00:00:00.000Z',
            },
          ]
        : [],
      total: regionExists ? 1 : 0,
    }));
    const readSavedPpePolicy = vi
      .fn()
      .mockImplementation(
        async (_tok: string, _site: string, _cam: string, regionId: string | null) => {
          if (regionId === DELETED_REGION_ID && !regionExists) {
            throw new ApiError('http', 'Region not found', 404);
          }
          return {
            cameraId: FOCUS_CAMERA_ID,
            regionId,
            configurationVersion: 5,
            savedRevision: 5,
            policy: regionId
              ? { mode: 'INHERIT' as const }
              : { mode: 'EXPLICIT' as const, requiredPpe: ['HARD_HAT' as const] },
          };
        },
      );
    const updateRegionPpePolicy = vi.fn().mockImplementation(async () => {
      regionExists = false;
      throw new ApiError('http', 'Region not found', 404);
    });

    render(
      <QueryClientProvider client={queryClient}>
        <CameraPpePolicyPanel
          cameraId={FOCUS_CAMERA_ID}
          canWrite
          defaultOpen
          context={{
            client: {
              listRegions,
              readSavedPpePolicy,
              initializePpePolicy: vi.fn(),
              updateCameraPpePolicy: vi.fn(),
              updateRegionPpePolicy,
              activateRegionWithPpePolicy: vi.fn(),
            },
            token: 'test-token',
            siteId: FOCUS_SITE_ID,
            setupKey,
            onUnauthorized: vi.fn(),
          }}
        />
      </QueryClientProvider>,
    );

    const scopeSelect = (await screen.findByLabelText('Policy scope')) as HTMLSelectElement;
    fireEvent.change(scopeSelect, { target: { value: DELETED_REGION_ID } });
    fireEvent.change(await screen.findByLabelText('Policy mode'), {
      target: { value: 'EXPLICIT' },
    });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Safety vest' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save PPE policy' }));

    const denial = await screen.findByTestId('camera-ppe-denial-error');
    fireEvent.click(within(denial).getByRole('button', { name: 'Retry' }));

    // Must settle back to Camera default with an accessible fallback notice and never deadlock on loading
    const notice = await screen.findByTestId('camera-ppe-deleted-region-notice');
    expect(notice.textContent).toMatch(/removed from this camera/i);
    expect(screen.getByTestId('camera-ppe-saved-overview')).toBeTruthy();
    expect(screen.queryByTestId('camera-ppe-denial-error')).toBeNull();
    expect((screen.getByLabelText('Policy scope') as HTMLSelectElement).value).toBe('');

    await i18n.changeLanguage('vi');
    expect(screen.getByTestId('camera-ppe-deleted-region-notice').textContent).toMatch(
      /không còn trên camera này/i,
    );
    await i18n.changeLanguage('en');
  });

  it('distinguishes camera config applied vs unconfigured PPE policy and omits redundant empty overview card when embedded in tab (EN/VI)', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const nowIso = new Date().toISOString();

    render(
      <QueryClientProvider client={queryClient}>
        <CameraPpePolicyPanel
          cameraId={FOCUS_CAMERA_ID}
          canWrite
          defaultOpen
          embeddedInTab
          camera={{
            id: FOCUS_CAMERA_ID,
            siteId: FOCUS_SITE_ID,
            code: 'CAM-03',
            name: 'Fresh Yard Camera',
            externalId: 'cam-fresh-03',
            status: 'ACTIVE',
            type: 'ZONE',
            gateId: null,
            configurationVersion: 2,
            createdAt: '2026-11-01T00:00:00.000Z',
          }}
          statusContext={{
            setupKey: ['camera-ppe-applied-missing-policy'],
            token: 'test-token',
            siteId: FOCUS_SITE_ID,
            enabled: true,
            onUnauthorized: vi.fn(),
            client: {
              getCameraApplicationStatus: vi.fn().mockResolvedValue({
                siteId: FOCUS_SITE_ID,
                cameraId: FOCUS_CAMERA_ID,
                desiredRevision: 2,
                reportedRevision: 2,
                applicationState: 'LOADED',
                viewValidity: 'UNCONFIRMED',
                reasonCode: null,
                lastReceiptAt: nowIso,
                observedAt: nowIso,
              }),
            },
          }}
          context={{
            client: {
              listRegions: vi.fn().mockResolvedValue({ items: [], total: 0 }),
              readSavedPpePolicy: vi.fn().mockResolvedValue({
                cameraId: FOCUS_CAMERA_ID,
                regionId: null,
                configurationVersion: 2,
                savedRevision: null,
                policy: null,
              }),
              initializePpePolicy: vi.fn(),
              updateCameraPpePolicy: vi.fn(),
              updateRegionPpePolicy: vi.fn(),
              activateRegionWithPpePolicy: vi.fn(),
            },
            token: 'test-token',
            siteId: FOCUS_SITE_ID,
            setupKey: ['camera-ppe-applied-missing-policy'],
            onUnauthorized: vi.fn(),
          }}
        />
      </QueryClientProvider>,
    );

    const syncBanner = await screen.findByTestId('camera-ppe-sync-status');
    expect(syncBanner.getAttribute('data-ppe-policy-state')).toBe('missing');
    expect(syncBanner.textContent).toMatch(/PPE policy not configured yet/i);
    expect(syncBanner.textContent).not.toMatch(/Applied by worker/i);

    // Embedded in tab with 0 regions and uninitialized policy omits redundant empty overview card
    expect(screen.queryByTestId('camera-ppe-saved-overview')).toBeNull();
    expect(screen.getByTestId('camera-ppe-editor-pane')).toBeTruthy();

    await i18n.changeLanguage('vi');
    expect(screen.getByTestId('camera-ppe-sync-status').textContent).toMatch(
      /Chưa cấu hình chính sách PPE/i,
    );
    await i18n.changeLanguage('en');
  });

  it('applies sticky-header scroll margins on CameraPpePolicyPanel and CameraDiscardBanner so expand scroll and focus stay clear of the h-16 top bar', async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const context = {
      client: {
        listRegions: vi.fn().mockResolvedValue({ items: [], total: 0 }),
        readSavedPpePolicy: vi.fn().mockResolvedValue({
          cameraId: FOCUS_CAMERA_ID,
          regionId: null,
          configurationVersion: 2,
          savedRevision: 2,
          policy: { mode: 'EXPLICIT' as const, requiredPpe: ['HARD_HAT' as const] },
        }),
        initializePpePolicy: vi.fn(),
        updateCameraPpePolicy: vi.fn(),
        updateRegionPpePolicy: vi.fn(),
        activateRegionWithPpePolicy: vi.fn(),
      },
      token: 'test-token',
      siteId: FOCUS_SITE_ID,
      setupKey: ['camera-ppe-scroll-margin'],
      onUnauthorized: vi.fn(),
    };

    const scroll = vi.fn();
    const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView');
    Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', {
      configurable: true,
      value: scroll,
    });
    try {
      const { rerender } = render(
        <QueryClientProvider client={queryClient}>
          <CameraPpePolicyPanel
            cameraId={FOCUS_CAMERA_ID}
            canWrite
            defaultOpen
            embeddedInTab
            expandSignal={1}
            context={context}
          />
        </QueryClientProvider>,
      );

      const embeddedPanel = await screen.findByTestId('camera-ppe-policy-panel');
      expect(scroll).toHaveBeenCalledWith(expect.objectContaining({ block: 'start' }));
      expect(embeddedPanel.className).toContain('scroll-mt-20');
      expect(embeddedPanel.querySelector('button[aria-expanded="true"]')).toBe(
        document.activeElement,
      );

      // Make draft dirty and trigger CameraDiscardBanner
      const vestCheckbox = await within(embeddedPanel).findByRole('checkbox', {
        name: 'Safety vest',
      });
      fireEvent.click(vestCheckbox);
      fireEvent.click(within(embeddedPanel).getByRole('button', { name: /Camera PPE policy/i }));

      const keepBtn = await within(embeddedPanel).findByRole('button', { name: 'Keep editing' });
      const discardBtn = within(embeddedPanel).getByRole('button', { name: 'Discard changes' });
      const bannerContainer = keepBtn.closest('div')?.parentElement;
      expect(bannerContainer?.className).toContain('scroll-mt-20');
      expect(keepBtn.className).toContain('scroll-mt-28');
      expect(discardBtn.className).toContain('scroll-mt-28');

      // Standalone (non-embedded) panel also preserves scroll-mt-20
      rerender(
        <QueryClientProvider client={queryClient}>
          <CameraPpePolicyPanel
            cameraId={FOCUS_CAMERA_ID}
            canWrite
            defaultOpen
            embeddedInTab={false}
            context={context}
          />
        </QueryClientProvider>,
      );
      expect(screen.getByTestId('camera-ppe-policy-panel').className).toContain('scroll-mt-20');
    } finally {
      if (original) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', original);
      else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
    }
  });

  it('withholds stale Retry save while PPE policy refresh has failed (503) and restores idempotent Retry save once reload succeeds', async () => {
    await i18n.changeLanguage('en');
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const savedCameraPolicy = {
      cameraId: FOCUS_CAMERA_ID,
      regionId: null,
      configurationVersion: 4,
      savedRevision: 4,
      policy: { mode: 'EXPLICIT' as const, requiredPpe: ['HARD_HAT' as const] },
    };

    let policyReadMode: 'ok' | '503' | 'deferred' = 'ok';
    let regionsReadMode: 'ok' | '503' = 'ok';
    const deferredPolicyRead: { resolve: (() => void) | null } = { resolve: null };

    const finishRead = () => {
      const complete = deferredPolicyRead.resolve;
      if (!complete) throw new Error('No pending policy refresh');
      deferredPolicyRead.resolve = null;
      complete();
    };
    const readSavedPpePolicy = vi.fn(async () => {
      if (policyReadMode === '503') {
        throw new ApiError('http', 'Policy read unavailable', 503);
      }
      if (policyReadMode === 'deferred') {
        return await new Promise<typeof savedCameraPolicy>((resolve) => {
          deferredPolicyRead.resolve = () => resolve(savedCameraPolicy);
        });
      }
      return savedCameraPolicy;
    });
    const listRegions = vi.fn(async () => {
      if (regionsReadMode === '503') {
        throw new ApiError('http', 'Regions read unavailable', 503);
      }
      return { items: [], total: 0 };
    });
    const updateCameraPpePolicy = vi
      .fn()
      .mockRejectedValueOnce(new ApiError('http', 'Save temporarily unavailable', 503))
      .mockImplementationOnce(async (_token, _site, _camera, command) => ({
        cameraId: FOCUS_CAMERA_ID,
        commandId: command.commandId,
        configurationVersion: 5,
        viewRevision: 1,
        bundleSha256: 'e'.repeat(64),
        replayed: false,
      }));

    const setupKey = ['save-error-withhold-retry-on-refresh-failure'];
    const panel = (token: string) => (
      <QueryClientProvider client={queryClient}>
        <CameraPpePolicyPanel
          cameraId={FOCUS_CAMERA_ID}
          canWrite
          defaultOpen
          context={{
            client: {
              readSavedPpePolicy,
              listRegions,
              initializePpePolicy: vi.fn(),
              updateCameraPpePolicy,
              updateRegionPpePolicy: vi.fn(),
              activateRegionWithPpePolicy: vi.fn(),
            },
            token,
            siteId: FOCUS_SITE_ID,
            setupKey,
            onUnauthorized: vi.fn(),
          }}
        />
      </QueryClientProvider>
    );

    const view = render(panel('test-token'));
    // 1) Edit PPE policy and hit a transient 503 save failure -> in-alert Retry save is available
    const vest = await screen.findByRole<HTMLInputElement>('checkbox', { name: 'Safety vest' });
    fireEvent.click(vest);
    expect(vest.checked).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Save PPE policy' }));
    await screen.findByTestId('camera-ppe-save-error-retry');

    view.rerender(panel('renewed-token'));
    // Cached data may be stale while the new read is in flight.
    policyReadMode = 'deferred';
    const refresh = queryClient.invalidateQueries({ queryKey: setupKey });
    await waitFor(() => expect(deferredPolicyRead.resolve).not.toBeNull());
    await waitFor(() => expect(screen.queryByTestId('camera-ppe-save-error-retry')).toBeNull());
    policyReadMode = 'ok';
    finishRead();
    await refresh;

    await screen.findByTestId('camera-ppe-save-error-retry');

    // 2) Policy refresh fails with 503 -> load error preserves draft and MUST withhold stale Retry save
    policyReadMode = '503';
    await queryClient.invalidateQueries({ queryKey: setupKey });
    await screen.findByText(/Your unsaved PPE changes are still kept/i);
    expect(screen.queryByTestId('camera-ppe-save-error-retry')).toBeNull();
    expect(screen.getByTestId('camera-ppe-save-error')).toBeTruthy();

    // While reloading policies (in flight), Retry save must stay withheld
    policyReadMode = 'deferred';
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(deferredPolicyRead.resolve).not.toBeNull());
    expect(screen.queryByTestId('camera-ppe-save-error-retry')).toBeNull();

    // 3) Policy reload succeeds -> editor, preserved draft, and Retry save return
    policyReadMode = 'ok';
    finishRead();
    const restoredRetrySave = await screen.findByTestId('camera-ppe-save-error-retry');
    expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Safety vest' }).checked).toBe(
      true,
    );

    // 4) Regions refresh failing with 503 must also withhold stale Retry save until recovered
    regionsReadMode = '503';
    await queryClient.invalidateQueries({ queryKey: setupKey });
    await screen.findByText(/Your unsaved PPE changes are still kept/i);
    expect(screen.queryByTestId('camera-ppe-save-error-retry')).toBeNull();

    regionsReadMode = 'ok';
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    const finalRetrySave = await screen.findByTestId('camera-ppe-save-error-retry');
    expect(finalRetrySave).toBeTruthy();

    // 5) Retrying save after reload replays the exact original idempotent commandId and succeeds
    fireEvent.click(finalRetrySave);
    await waitFor(() => expect(updateCameraPpePolicy).toHaveBeenCalledTimes(2));
    expect(updateCameraPpePolicy.mock.calls[1]?.[0]).toBe('renewed-token');
    expect(updateCameraPpePolicy.mock.calls[1]?.[3]).toEqual(
      updateCameraPpePolicy.mock.calls[0]?.[3],
    );
    await waitFor(() => expect(screen.queryByTestId('camera-ppe-save-error')).toBeNull());
    expect(restoredRetrySave).toBeTruthy();
  });
});
