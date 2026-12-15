// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';
import { SmartSiteManagementClient, type WorkerResponse } from '@smartsite/api-client';
import i18n from '../../../i18n';
import { WorkerEnrollmentView } from './WorkerEnrollmentView';

const worker: WorkerResponse = {
  id: 'worker-1',
  siteId: 'site-1',
  contractorId: 'contractor-1',
  userId: null,
  externalId: 'W-1',
  displayName: 'Synthetic Worker',
  isActive: true,
  createdAt: '2026-12-09T00:00:00.000Z',
};
const caches: QueryClient[] = [];

afterEach(async () => {
  cleanup();
  for (const cache of caches.splice(0)) cache.clear();
  vi.restoreAllMocks();
  await i18n.changeLanguage('en');
});

async function showProfile(status: 'ACTIVE' | 'REVOKED', language = 'en') {
  await i18n.changeLanguage(language);
  vi.spyOn(SmartSiteManagementClient.prototype, 'getFaceProfile').mockResolvedValue({
    status,
  } as never);
  const cache = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  caches.push(cache);
  render(
    <QueryClientProvider client={cache}>
      <WorkerEnrollmentView
        apiUrl="https://api.example.test"
        token="synthetic-token"
        siteId="site-1"
        sessionScope="rep-1"
        canManageAccounts={false}
        worker={worker}
      />
    </QueryClientProvider>,
  );
}

it.each([
  [
    'en',
    'Delete this revoked face template record? The worker will need to re-enroll to use face recognition.',
    'Face template record deleted.',
  ],
  [
    'vi',
    'Xóa bản ghi mẫu khuôn mặt đã thu hồi này? Công nhân cần đăng ký lại để dùng nhận diện khuôn mặt.',
    'Đã xóa bản ghi mẫu khuôn mặt.',
  ],
])(
  'uses deletion confirmation, endpoint and success message in %s',
  async (language, prompt, success) => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    const erase = vi
      .spyOn(SmartSiteManagementClient.prototype, 'deleteWorkerFaceTemplate')
      .mockResolvedValue({} as never);
    const revoke = vi.spyOn(SmartSiteManagementClient.prototype, 'revokeFaceProfile');
    await showProfile('REVOKED', language);
    await userEvent.click(
      await screen.findByRole('button', { name: i18n.t('common.delete_template_record') }),
    );
    expect(confirm).toHaveBeenCalledWith(prompt);
    await waitFor(() => expect(erase).toHaveBeenCalledWith('synthetic-token', worker.id));
    expect(revoke).not.toHaveBeenCalled();
    expect(await screen.findByText(success)).toBeTruthy();
  },
);

it('preserves revocation confirmation, endpoint and success message', async () => {
  const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
  const revoke = vi
    .spyOn(SmartSiteManagementClient.prototype, 'revokeFaceProfile')
    .mockResolvedValue({} as never);
  const erase = vi.spyOn(SmartSiteManagementClient.prototype, 'deleteWorkerFaceTemplate');
  await showProfile('ACTIVE');
  await userEvent.click(
    await screen.findByRole('button', { name: i18n.t('common.revoke_profile') }),
  );
  expect(confirm).toHaveBeenCalledWith(
    i18n.t(
      'worker_enrollment_view.are_you_sure_you_want_to_revoke_this_biometric_profile_the_worker_will_need_to_re',
    ),
  );
  await waitFor(() => expect(revoke).toHaveBeenCalledWith('synthetic-token', worker.id));
  expect(erase).not.toHaveBeenCalled();
  expect(
    await screen.findByText(
      i18n.t('worker_enrollment_view.face_profile_revoked_its_database_template_has_been_removed'),
    ),
  ).toBeTruthy();
});

it('does not remove anything when deletion is cancelled', async () => {
  vi.spyOn(window, 'confirm').mockReturnValue(false);
  const erase = vi.spyOn(SmartSiteManagementClient.prototype, 'deleteWorkerFaceTemplate');
  const revoke = vi.spyOn(SmartSiteManagementClient.prototype, 'revokeFaceProfile');
  await showProfile('REVOKED');
  await userEvent.click(
    await screen.findByRole('button', { name: i18n.t('common.delete_template_record') }),
  );
  expect(erase).not.toHaveBeenCalled();
  expect(revoke).not.toHaveBeenCalled();
});

it('reports deletion failure without claiming the profile was revoked', async () => {
  vi.spyOn(window, 'confirm').mockReturnValue(true);
  vi.spyOn(SmartSiteManagementClient.prototype, 'deleteWorkerFaceTemplate').mockRejectedValue(null);
  await showProfile('REVOKED');
  await userEvent.click(
    await screen.findByRole('button', { name: i18n.t('common.delete_template_record') }),
  );
  expect(await screen.findByRole('alert')).toHaveProperty(
    'textContent',
    'Could not delete the face template record.',
  );
  expect(screen.queryByText('Face template record deleted.')).toBeNull();
});
