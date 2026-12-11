import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { SmartSiteManagementClient, ZoneResponse } from '@smartsite/api-client';
import { translate as tr } from '../../i18n';
import { registerFeatureCatalog } from '../../i18n/feature-catalog-registry';
import { SAFETY_NAMESPACE } from '../../i18n/runtime';
import { userErrorMessage } from '../../i18n/messages';

import { SmartNativeSelect } from '../ui/SmartNativeSelect';

const en = {
  'cameraZonePolicy.title': 'Zone access policy',
  'cameraZonePolicy.NONE': 'Unrestricted access',
  'cameraZonePolicy.AUTHORIZATION_REQUIRED': 'Requires permission',
  'cameraZonePolicy.PROHIBITED_FOR_ALL': 'Prohibited for everyone',
  'cameraZonePolicy.edit': 'Edit access policy',
  'cameraZonePolicy.create': 'Create Zone',
  'cameraZonePolicy.save': 'Save access policy',
  'cameraZonePolicy.cancel': 'Cancel',
  'cameraZonePolicy.name': 'Zone name',
  'cameraZonePolicy.worker': 'Worker with active Face enrollment',
  'cameraZonePolicy.choose': 'Select a Worker',
  'cameraZonePolicy.none': 'No active Face enrollments are available at this Site.',
  'cameraZonePolicy.next':
    'Save this Zone, then open Manage access permissions to review the selected Worker. Saving alone does not grant access.',
  'cameraZonePolicy.manager':
    'A Site Manager approves assignments and grants Contractor access. The Contractor Representative grants individual access.',
  'cameraZonePolicy.grant': 'Manage access permissions',
  'cameraZonePolicy.locked':
    'This Zone policy is locked because a camera region is linked. Create another Zone to use a different policy.',
  'cameraZonePolicy.authority':
    'For permission-based access, grant the Contractor permission and an approved Worker assignment first. Face enrollment alone does not grant access. PPE requirements still apply.',
  'cameraZonePolicy.saved':
    'Access policy saved. Link a camera region and apply the configuration to AI.',
};
const vi: Record<keyof typeof en, string> = {
  'cameraZonePolicy.title': 'Chính sách ra vào khu vực',
  'cameraZonePolicy.NONE': 'Không hạn chế ra vào',
  'cameraZonePolicy.AUTHORIZATION_REQUIRED': 'Yêu cầu cấp quyền',
  'cameraZonePolicy.PROHIBITED_FOR_ALL': 'Cấm tất cả mọi người',
  'cameraZonePolicy.edit': 'Sửa chính sách ra vào',
  'cameraZonePolicy.create': 'Tạo khu vực',
  'cameraZonePolicy.save': 'Lưu chính sách ra vào',
  'cameraZonePolicy.cancel': 'Hủy',
  'cameraZonePolicy.name': 'Tên khu vực',
  'cameraZonePolicy.worker': 'Công nhân đã đăng ký khuôn mặt',
  'cameraZonePolicy.choose': 'Chọn công nhân',
  'cameraZonePolicy.none': 'Chưa có công nhân có mẫu khuôn mặt đang hoạt động tại công trường này.',
  'cameraZonePolicy.next':
    'Lưu khu vực rồi mở Quản lý quyền ra vào để kiểm tra công nhân đã chọn. Lưu khu vực chưa cấp quyền cho công nhân.',
  'cameraZonePolicy.manager':
    'Quản lý công trường duyệt phân công và cấp quyền cho nhà thầu. Đại diện nhà thầu cấp quyền cho từng công nhân.',
  'cameraZonePolicy.grant': 'Quản lý quyền ra vào',
  'cameraZonePolicy.locked':
    'Chính sách đã khóa vì khu vực đã liên kết với vùng camera. Tạo khu vực khác nếu cần đổi chính sách.',
  'cameraZonePolicy.authority':
    'Với khu vực yêu cầu cấp quyền, cần quyền nhà thầu và phân công công nhân đã duyệt trước khi cấp quyền công nhân. Đăng ký mặt không tự cấp quyền. Quy định PPE vẫn được áp dụng.',
  'cameraZonePolicy.saved':
    'Đã lưu chính sách ra vào. Liên kết vùng camera và áp dụng cấu hình cho AI.',
};
registerFeatureCatalog({ en, vi });
const policies = ['NONE', 'AUTHORIZATION_REQUIRED', 'PROHIBITED_FOR_ALL'] as const;

export function CameraZonePolicyPanel({
  client,
  token,
  siteId,
  credentialNonce,
  initialWorkerId = '',
  zone,
  disabled,
  onSaved,
}: {
  client: SmartSiteManagementClient;
  token: string;
  siteId: string;
  credentialNonce: number;
  initialWorkerId?: string;
  zone: ZoneResponse | null;
  disabled: boolean;
  onSaved: (zone: ZoneResponse, workerId?: string) => void;
}) {
  const { t } = useTranslation(SAFETY_NAMESPACE);
  const cache = useQueryClient();
  const [mode, setMode] = useState<'create' | 'edit' | null>(null);
  const [name, setName] = useState('');
  const [policy, setPolicy] = useState<ZoneResponse['restrictionPolicy']>('NONE');
  const [workerId, setWorkerId] = useState(initialWorkerId);
  const requiresPermission = (mode ? policy : zone?.restrictionPolicy) === 'AUTHORIZATION_REQUIRED';
  const setup = useQuery({
    queryKey: ['camera-zone-workers', siteId, credentialNonce],
    queryFn: () => client.accessSetup(token, siteId),
    enabled: requiresPermission && !disabled && Boolean(siteId && token),
    retry: false,
    gcTime: 0,
  });
  const enrolled = setup.isError
    ? []
    : (setup.data?.workers.filter((w) => w.faceRegistered === true) ?? []);
  const selected = requiresPermission && enrolled.find((w) => w.id === workerId);
  const href = new URLSearchParams({ siteId, zoneId: zone?.id ?? '' });
  if (selected) href.set('workerId', selected.id);
  const save = useMutation({
    mutationFn: () => {
      if (mode === 'edit') {
        if (!zone || zone.siteId !== siteId || zone.configurationLocked)
          throw new Error(t('cameraZonePolicy.locked'));
        return client.updateZonePolicy(token, siteId, zone.id, {
          type: zone.type,
          restrictionPolicy: policy,
          requiredPpe: zone.requiredPpe,
        });
      }
      return client.createZone(token, siteId, {
        name: name.trim(),
        type: policy === 'NONE' ? 'STANDARD' : 'RESTRICTED',
        restrictionPolicy: policy,
        requiredPpe: [],
      });
    },
    onSuccess: async (saved) => {
      if (saved.siteId !== siteId) throw new Error('Zone response scope mismatch');
      await cache.invalidateQueries({ predicate: (q) => q.queryKey.includes(siteId) });
      setMode(null);
      if (selected && saved.restrictionPolicy === 'AUTHORIZATION_REQUIRED')
        onSaved(saved, selected.id);
      else onSaved(saved);
    },
  });
  const busy = disabled || save.isPending;
  const buttonClass =
    'rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-800 disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900';
  const picker = requiresPermission && !disabled && (
    <div className="space-y-2 rounded-lg border border-slate-200 bg-white p-3 text-xs text-slate-700">
      {setup.isPending ? (
        <p role="status">{tr('site_access_setup_view.loading_site_access_setup')}</p>
      ) : setup.isError ? (
        <div role="alert">
          {userErrorMessage(setup.error)}{' '}
          <button className={buttonClass} type="button" onClick={() => void setup.refetch()}>
            {tr('common.retry')}
          </button>
        </div>
      ) : !enrolled.length ? (
        <p role="status">{t('cameraZonePolicy.none')}</p>
      ) : (
        <label className="block font-semibold">
          {t('cameraZonePolicy.worker')}
          <SmartNativeSelect
            className="mt-1 block w-full rounded-lg border border-slate-300 p-2 text-sm"
            value={selected ? selected.id : ''}
            disabled={busy}
            onChange={(e) => setWorkerId(e.target.value)}
          >
            <option value="">{t('cameraZonePolicy.choose')}</option>
            {enrolled.map((w) => (
              <option key={w.id} value={w.id}>
                {w.name}
              </option>
            ))}
          </SmartNativeSelect>
        </label>
      )}
      <p>{t('cameraZonePolicy.authority')}</p>
      {setup.data?.canGrantContractorZones && !setup.data.canGrantWorkerZones && (
        <p>{t('cameraZonePolicy.manager')}</p>
      )}
      {mode && <p className="font-semibold text-slate-900">{t('cameraZonePolicy.next')}</p>}
    </div>
  );
  return (
    <section
      aria-label={t('cameraZonePolicy.title')}
      className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h4 className="text-sm font-bold text-slate-900">{t('cameraZonePolicy.title')}</h4>
          {zone && (
            <p className="mt-1 text-sm text-slate-700">
              {zone.name} · {t(`cameraZonePolicy.${zone.restrictionPolicy}`)}
            </p>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          {zone && (
            <button
              type="button"
              className={buttonClass}
              disabled={busy || zone.configurationLocked}
              onClick={() => {
                save.reset();
                setPolicy(zone.restrictionPolicy);
                setMode('edit');
              }}
            >
              {t('cameraZonePolicy.edit')}
            </button>
          )}
          <button
            type="button"
            className={buttonClass}
            disabled={busy}
            onClick={() => {
              save.reset();
              setName('');
              setWorkerId('');
              setPolicy('NONE');
              setMode('create');
            }}
          >
            {t('cameraZonePolicy.create')}
          </button>
          {!mode &&
            zone?.siteId === siteId &&
            zone.restrictionPolicy === 'AUTHORIZATION_REQUIRED' &&
            (busy ? (
              <button type="button" className={buttonClass} disabled>
                {t('cameraZonePolicy.grant')}
              </button>
            ) : (
              <a className={buttonClass} href={`/zone-permissions?${href}`}>
                {t('cameraZonePolicy.grant')}
              </a>
            ))}
        </div>
      </div>
      {zone?.configurationLocked && (
        <p className="text-xs text-slate-600">{t('cameraZonePolicy.locked')}</p>
      )}
      {!mode && picker}
      {mode && (
        <form
          className="space-y-3 border-t border-slate-200 pt-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (!busy) save.mutate();
          }}
        >
          {mode === 'create' && (
            <label className="block text-xs font-semibold">
              {t('cameraZonePolicy.name')}
              <input
                required
                maxLength={255}
                value={name}
                disabled={busy}
                onChange={(e) => setName(e.target.value)}
                className="mt-1 block w-full rounded-lg border border-slate-300 bg-white p-2 text-sm"
              />
            </label>
          )}
          <fieldset disabled={busy} className="space-y-2">
            <legend className="mb-2 text-xs font-semibold">{t('cameraZonePolicy.title')}</legend>
            {policies.map((value) => (
              <label key={value} className="flex items-center gap-2 text-sm">
                <input
                  type="radio"
                  name="zone-access-policy"
                  value={value}
                  checked={policy === value}
                  onChange={() => {
                    setPolicy(value);
                    setWorkerId('');
                  }}
                />
                {t(`cameraZonePolicy.${value}`)}
              </label>
            ))}
          </fieldset>
          {picker}
          <div className="flex gap-2">
            <button
              type="submit"
              className={buttonClass}
              disabled={busy || (mode === 'create' && !name.trim())}
            >
              {t('cameraZonePolicy.save')}
            </button>
            <button
              type="button"
              className={buttonClass}
              disabled={busy}
              onClick={() => {
                setMode(null);
                setWorkerId('');
              }}
            >
              {t('cameraZonePolicy.cancel')}
            </button>
          </div>
        </form>
      )}
      {save.error && (
        <p role="alert" className="text-sm text-red-700">
          {userErrorMessage(save.error)}
        </p>
      )}
      {save.isSuccess && (
        <p role="status" className="text-xs text-emerald-800">
          {t('cameraZonePolicy.saved')}
        </p>
      )}
    </section>
  );
}
