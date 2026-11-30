// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SmartSiteManagementClient, type WorkerComplianceResponse } from '@smartsite/api-client';
import { WorkerIdentityForm } from '../components/WorkerIdentityForm';
import { translate as tr } from '../../../i18n';

afterEach(cleanup);
it('keeps submit available and focuses the missing identity field with an inline error', () => {
  const client = new SmartSiteManagementClient('http://local');
  const save = vi.spyOn(client, 'updateMyWorkerIdentity');
  const profile = {
    workerId: 'worker',
    identityImages: [],
    identityVersion: 0,
  } as unknown as WorkerComplianceResponse;
  render(
    <QueryClientProvider client={new QueryClient()}>
      <WorkerIdentityForm client={client} token="token" siteId="site" profile={profile} editable />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: tr('workerIntake.editIdentity') }));
  const submit = screen.getByRole('button', { name: tr('workerIntake.saveIdentity') });
  expect(submit).toHaveProperty('disabled', false);
  fireEvent.click(submit);
  const nationalId = screen.getByLabelText(tr('documents.nationalId'));
  expect(nationalId.getAttribute('aria-invalid')).toBe('true');
  expect(nationalId.closest('.workflow-field')?.textContent).toContain('*');
  expect(document.activeElement).toBe(nationalId);
  expect(save).not.toHaveBeenCalled();
});

it('reuses both saved identity images when updating valid personal information', async () => {
  const client = new SmartSiteManagementClient('http://local');
  const profile = {
    workerId: 'worker',
    identityVersion: 2,
    nationalId: '012345678901',
    phoneNumber: '0912345678',
    gender: 'MALE',
    address: 'Synthetic address',
    identityImages: [
      { id: 'front', side: 'FRONT', originalName: 'front.png' },
      { id: 'back', side: 'BACK', originalName: 'back.png' },
    ],
  } as unknown as WorkerComplianceResponse;
  const save = vi.spyOn(client, 'updateMyWorkerIdentity').mockResolvedValue({ version: 3 });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <WorkerIdentityForm client={client} token="token" siteId="site" profile={profile} editable />
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: tr('workerIntake.editIdentity') }));
  fireEvent.click(screen.getByRole('button', { name: tr('workerIntake.saveIdentity') }));
  await waitFor(() =>
    expect(save).toHaveBeenCalledWith(
      'token',
      'site',
      expect.objectContaining({ expectedVersion: 2, nationalId: '012345678901' }),
      {},
    ),
  );
});
