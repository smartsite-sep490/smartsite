// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FrameInboxSubjectRow } from './FrameInboxSubjectRow';
import type { FrameCase } from './FrameInboxMedia';
import { SafetyInboxContext } from './components/safety-episodes/safety-inbox-context';
import i18n from './i18n';

const api = { getTrackedEpisode: vi.fn(), reviewSafetyEpisode: vi.fn() };
const ppe = {
  alertId: '00000000-0000-4000-8000-000000000001',
  alertType: 'PPE_VIOLATION',
  candidateSubtype: 'PPE_HARD_HAT_MISSING',
  status: 'PENDING_REVIEW',
  alertRevision: 0,
  incidentId: null,
};
const zoneFinding = {
  ...ppe,
  alertId: '00000000-0000-4000-8000-000000000002',
  alertType: 'RESTRICTED_ZONE_INTRUSION',
  candidateSubtype: 'ZONE_ENTRY_PROHIBITED',
};
const zone = {
  requestId: '00000000-0000-4000-8000-000000000003',
  zoneId: '00000000-0000-4000-8000-000000000004',
  zoneName: 'Khu kiểm tra PPE M01',
  status: 'ALLOWED' as const,
  reasonCode: 'POLICY_NONE',
  provenance: 'TRUSTED_SERVICE',
};
const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

function mount(zones: FrameCase['zoneEntries'], findings = [ppe], inlineReview = true) {
  api.getTrackedEpisode.mockResolvedValue({ findings, contentRevision: 1 });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <SafetyInboxContext.Provider
          value={{
            scope: 'test',
            mode: 'frames',
            status: 'ALL',
            detailOnly: false,
            findingHref: () => '/incidents',
            closeDetail: () => undefined,
            selectedAlertIds: [],
            toggleAlert: () => undefined,
          }}
        >
          <ul>
            <FrameInboxSubjectRow
              client={api as never}
              token="synthetic"
              scope="test"
              siteId="site"
              frameCameraId="camera"
              frameKey={'tracked:' + 'a'.repeat(64) + ':frame'}
              entry={{
                recipientId: 'recipient',
                episodeId: 'episode',
                findingCount: findings.filter((f) => f.alertType === 'PPE_VIOLATION').length,
                hasZoneFinding: findings.some((f) => f.alertType === 'RESTRICTED_ZONE_INTRUSION'),
                unread: true,
                contentRevision: 1,
                source: null,
                zoneEntries: zones,
              }}
              inlineReview={inlineReview}
              personNumber={1}
              personPhotoOpen={false}
              onTogglePersonPhoto={() => undefined}
            />
          </ul>
        </SafetyInboxContext.Provider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(async () => {
  vi.resetAllMocks();
  await i18n.changeLanguage('vi');
});
afterEach(() => {
  cleanup();
  client.clear();
});

it('keeps a missing helmet separate from named unrestricted area access', async () => {
  mount([zone]);
  const ppeSection = await screen.findByRole('region', { name: 'Bảo hộ PPE' });
  const areaSection = screen.getByRole('region', { name: 'Quyền vào khu vực' });
  expect(within(ppeSection).getByText(/thiếu mũ/i)).toBeTruthy();
  expect(within(ppeSection).queryByText('Được phép')).toBeNull();
  expect(within(areaSection).getByText(zone.zoneName)).toBeTruthy();
  expect(within(areaSection).getByText('Được phép')).toBeTruthy();
  expect(within(areaSection).getByText('Khu vực không áp dụng hạn chế ra/vào.')).toBeTruthy();
  expect(screen.getByRole('button', { name: 'Đã xử lý tại chỗ' })).toBeTruthy();
});

it('distinguishes granted access from unrestricted access', async () => {
  mount([{ ...zone, reasonCode: 'AUTHORIZED' }]);
  expect(
    await screen.findByText('Công nhân có quyền vào khu vực tại thời điểm ghi nhận.'),
  ).toBeTruthy();
  expect(screen.queryByText('Khu vực không áp dụng hạn chế ra/vào.')).toBeNull();
});

it('keeps Zone-only alerts reviewable with a named area and prohibited reason', async () => {
  mount([{ ...zone, status: 'DENIED', reasonCode: 'POLICY_PROHIBITED' }], [zoneFinding]);
  const areaSection = await screen.findByRole('region', { name: 'Quyền vào khu vực' });
  expect(within(areaSection).getByText(zone.zoneName)).toBeTruthy();
  expect(within(areaSection).getByText('Khu vực cấm tất cả mọi người.')).toBeTruthy();
  expect(await within(areaSection).findByText('Cảnh báo hiện diện trong vùng cấm')).toBeTruthy();
  expect(screen.queryByRole('region', { name: 'Bảo hộ PPE' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Đã xử lý tại chỗ' })).toBeTruthy();
});

it('retains one review action for mixed PPE and Zone findings', async () => {
  mount([{ ...zone, status: 'DENIED', reasonCode: 'POLICY_PROHIBITED' }], [ppe, zoneFinding]);
  expect(await screen.findByRole('region', { name: 'Bảo hộ PPE' })).toBeTruthy();
  expect(screen.getByRole('region', { name: 'Quyền vào khu vực' })).toBeTruthy();
  expect(screen.getAllByRole('button', { name: 'Đã xử lý tại chỗ' })).toHaveLength(1);
});

it('shows pending and unavailable reasons without implying entry permission', async () => {
  mount([
    { ...zone, status: 'PENDING', reasonCode: null, provenance: null },
    { ...zone, requestId: 'other', status: 'UNAVAILABLE', reasonCode: 'IDENTITY_UNAVAILABLE' },
  ]);
  expect(await screen.findByText('Đang kiểm tra quyền — chưa từ chối')).toBeTruthy();
  expect(screen.getByText('Người lạ vào khu vực, chưa xác minh được danh tính')).toBeTruthy();
  expect(screen.queryByText('Được phép')).toBeNull();
});

it('renders older responses without area names and keeps later-frame context', async () => {
  const legacy = { ...zone, zoneName: undefined };
  mount([{ ...legacy, laterFrame: true }], [ppe], false);
  expect(await screen.findByText('Chưa có tên khu vực')).toBeTruthy();
  expect(screen.getByText('Khung sau')).toBeTruthy();
  expect(screen.queryByText(zone.zoneId)).toBeNull();
});

it('keeps Zone findings in area access when a finding detail is open', async () => {
  mount(
    [{ ...zone, status: 'DENIED', reasonCode: 'POLICY_PROHIBITED' }],
    [ppe, zoneFinding],
    false,
  );
  const ppeSection = await screen.findByRole('region', { name: 'Bảo hộ PPE' });
  const areaSection = screen.getByRole('region', { name: 'Quyền vào khu vực' });
  expect(within(ppeSection).queryByText('Cảnh báo hiện diện trong vùng cấm')).toBeNull();
  expect(await within(areaSection).findByText('Cảnh báo hiện diện trong vùng cấm')).toBeTruthy();
  expect(within(ppeSection).getByText(/thiếu mũ/i)).toBeTruthy();
  expect(screen.getAllByRole('link', { name: /Duyệt phát hiện:/ })).toHaveLength(2);
});
