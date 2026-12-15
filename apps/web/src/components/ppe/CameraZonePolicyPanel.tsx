import { Dialog } from '../ui/Dialog';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { SmartSiteManagementClient, ZoneResponse } from '@smartsite/api-client';
import { translate as tr } from '../../i18n';
import { registerFeatureCatalog } from '../../i18n/feature-catalog-registry';
import { SAFETY_NAMESPACE } from '../../i18n/runtime';
import { userErrorMessage } from '../../i18n/messages';

import {
  evaluateWorkerZoneAccessReadiness,
  scopeAccessSetupToZone,
} from '../access/permissions/zone-access-readiness';
import { SmartNativeSelect } from '../ui/SmartNativeSelect';

import { formatPpeLabel } from './zone-ppe-setup-helpers';
import { registerZonePpeSetupCopy } from './zone-ppe-setup-copy';

registerZonePpeSetupCopy();

const en = {
  'cameraZonePolicy.zonePpe': 'Zone PPE settings',
  'cameraZonePolicy.zonePpeHelp': 'Check the PPE tab for the rules applied to each camera region.',
  'cameraZonePolicy.hint.NONE':
    'Entry alone does not trigger an intrusion alert. PPE rules still apply.',
  'cameraZonePolicy.hint.AUTHORIZATION_REQUIRED':
    'Access requires an active permission. Selecting a registered face does not grant access.',
  'cameraZonePolicy.hint.PROHIBITED_FOR_ALL':
    'Anyone entering this area triggers an alert once monitoring is active. No face registration is needed.',
  'cameraZonePolicy.newTitle': 'Create a new Zone',
  'cameraZonePolicy.workers': 'Worker access',
  'cameraZonePolicy.configured': 'Active permission for this Zone',
  'cameraZonePolicy.list': 'Workers with active permissions',
  'cameraZonePolicy.noneGranted': 'No active worker permissions for this Zone.',
  'cameraZonePolicy.grantWorker': 'Grant worker access',
  'cameraZonePolicy.notice': 'PPE rules still apply.',
  'cameraZonePolicy.AWAIT_CONTRACTOR_ZONE':
    'The Site Manager must grant the contractor access to this Zone.',
  'cameraZonePolicy.REQUEST_SITE_ASSIGNMENT':
    'The contractor representative must request a site assignment.',
  'cameraZonePolicy.AWAIT_MANAGER_APPROVAL':
    'Waiting for the Site Manager to approve the assignment.',
  'cameraZonePolicy.GRANT_WORKER_ZONE':
    'The contractor representative can grant individual access.',
  'cameraZonePolicy.WORKER_UNAVAILABLE': 'Worker unavailable',
  'cameraZonePolicy.draft': 'Save the new Zone before assigning workers.',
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
  'cameraZonePolicy.grant': 'Manage access permissions',
  'cameraZonePolicy.locked':
    'This Zone policy is locked because a camera region is linked. Create another Zone to use a different policy.',
  'cameraZonePolicy.saved':
    'Access policy saved. Link a camera region and apply the configuration to AI.',
};
const vi: Record<keyof typeof en, string> = {
  'cameraZonePolicy.zonePpe': 'PPE của khu vực',
  'cameraZonePolicy.zonePpeHelp':
    'Mở Chính sách PPE để xem quy định áp dụng cho từng vùng trên camera.',
  'cameraZonePolicy.hint.NONE':
    'Không cảnh báo xâm nhập khi có người vào. Quy định PPE vẫn áp dụng.',
  'cameraZonePolicy.hint.AUTHORIZATION_REQUIRED':
    'Cần quyền còn hiệu lực để vào khu vực. Chọn công nhân đã đăng ký mặt không tự cấp quyền.',
  'cameraZonePolicy.hint.PROHIBITED_FOR_ALL':
    'Khi giám sát hoạt động, bất kỳ ai vào vùng đều bị cảnh báo. Không cần đăng ký khuôn mặt.',
  'cameraZonePolicy.newTitle': 'Tạo khu vực mới',
  'cameraZonePolicy.workers': 'Quyền của công nhân',
  'cameraZonePolicy.configured': 'Đã có quyền tại khu vực này',
  'cameraZonePolicy.list': 'Công nhân đang có quyền',
  'cameraZonePolicy.noneGranted': 'Chưa có công nhân nào có quyền tại khu vực này.',
  'cameraZonePolicy.grantWorker': 'Cấp quyền cho công nhân',
  'cameraZonePolicy.notice': 'Vẫn áp dụng quy định PPE.',
  'cameraZonePolicy.AWAIT_CONTRACTOR_ZONE':
    'Quản lý công trường cần cấp quyền khu vực này cho nhà thầu.',
  'cameraZonePolicy.REQUEST_SITE_ASSIGNMENT':
    'Đại diện nhà thầu cần gửi đề nghị phân công công nhân vào công trường.',
  'cameraZonePolicy.AWAIT_MANAGER_APPROVAL': 'Đang chờ quản lý công trường duyệt phân công.',
  'cameraZonePolicy.GRANT_WORKER_ZONE': 'Đại diện nhà thầu có thể cấp quyền cho công nhân này.',
  'cameraZonePolicy.WORKER_UNAVAILABLE': 'Không tìm thấy công nhân',
  'cameraZonePolicy.draft': 'Lưu khu vực mới trước khi cấp quyền cho công nhân.',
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
  'cameraZonePolicy.grant': 'Quản lý quyền ra vào',
  'cameraZonePolicy.locked':
    'Chính sách đã khóa vì khu vực đã liên kết với vùng camera. Tạo khu vực khác nếu cần đổi chính sách.',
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
  zone,
  disabled,
  onSaved,
}: {
  client: SmartSiteManagementClient;
  token: string;
  siteId: string;
  credentialNonce: number;
  zone: ZoneResponse | null;
  disabled: boolean;
  onSaved: (zone: ZoneResponse) => void;
}) {
  const { t } = useTranslation(SAFETY_NAMESPACE);
  const cache = useQueryClient();
  const [mode, setMode] = useState<'create' | 'edit' | null>(null);
  const [name, setName] = useState('');
  const [policy, setPolicy] = useState<ZoneResponse['restrictionPolicy']>('NONE');
  const [workerId, setWorkerId] = useState('');
  const requiresPermission =
    !mode && zone?.siteId === siteId && zone.restrictionPolicy === 'AUTHORIZATION_REQUIRED';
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
  const scoped =
    setup.data && requiresPermission && !setup.isError && !disabled
      ? scopeAccessSetupToZone(setup.data, zone.id)
      : null;
  const readiness =
    scoped && selected ? evaluateWorkerZoneAccessReadiness(scoped, selected.id) : null;
  const granted =
    scoped?.workers.filter(
      (w) => evaluateWorkerZoneAccessReadiness(scoped, w.id).hasActiveConfiguredPermission,
    ) ?? [];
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
      onSaved(saved);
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
      {scoped && (
        <>
          {readiness && (
            <p
              role="status"
              className={
                readiness.hasActiveConfiguredPermission
                  ? 'font-semibold text-emerald-800'
                  : 'font-medium text-amber-900'
              }
            >
              {readiness.nextAction === 'CONFIGURED_ZONE_PERMISSIONS'
                ? t('cameraZonePolicy.configured')
                : t(`cameraZonePolicy.${readiness.nextAction}`)}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-3">
            <a
              className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white focus-visible:outline-offset-2"
              href={`/zone-permissions?${href}`}
            >
              {scoped.canGrantWorkerZones && readiness?.nextAction === 'GRANT_WORKER_ZONE'
                ? t('cameraZonePolicy.grantWorker')
                : t('cameraZonePolicy.grant')}
            </a>
            <span>{t('cameraZonePolicy.notice')}</span>
          </div>
          <div className="border-t border-slate-200 pt-3">
            <h5 className="font-semibold">
              {t('cameraZonePolicy.list')} ({granted.length})
            </h5>
            {granted.length ? (
              <ul className="mt-2 flex max-h-32 flex-wrap gap-2 overflow-auto">
                {granted.map((w) => (
                  <li key={w.id} className="rounded-md bg-emerald-50 px-2 py-1 text-emerald-900">
                    {w.name}
                  </li>
                ))}
              </ul>
            ) : (
              <p>{t('cameraZonePolicy.noneGranted')}</p>
            )}
          </div>
        </>
      )}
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
          {mode !== 'create' && zone && (
            <p className="mt-1 text-sm text-slate-700">
              {zone.name} · {t(`cameraZonePolicy.${zone.restrictionPolicy}`)}
            </p>
          )}
        </div>
        {!mode && (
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
                setPolicy('NONE');
                setMode('create');
              }}
            >
              {t('cameraZonePolicy.create')}
            </button>
          </div>
        )}
      </div>
      {!mode && zone?.siteId === siteId && (
        <div className="grid gap-3 text-xs sm:grid-cols-2">
          <p
            className={
              zone.restrictionPolicy === 'PROHIBITED_FOR_ALL'
                ? 'rounded-lg border border-rose-200 bg-rose-50 p-3 text-rose-900'
                : 'rounded-lg border border-sky-200 bg-sky-50 p-3 text-sky-950'
            }
          >
            {t(`cameraZonePolicy.hint.${zone.restrictionPolicy}`)}
          </p>
          <div className="rounded-lg border border-slate-200 bg-white p-3 text-slate-700">
            <div className="flex flex-wrap items-center gap-1.5">
              <strong>{t('cameraZonePolicy.zonePpe')}</strong>
              {zone.requiredPpe.map((item) => (
                <span key={item} className="rounded bg-slate-100 px-2 py-1">
                  {formatPpeLabel(item, t)}
                </span>
              ))}
            </div>
            <p className="mt-1">{t('cameraZonePolicy.zonePpeHelp')}</p>
          </div>
        </div>
      )}
      {!mode && zone?.configurationLocked && (
        <p className="text-xs text-slate-600">{t('cameraZonePolicy.locked')}</p>
      )}
      {picker && (
        <div className="space-y-2">
          <h5 className="text-sm font-semibold">{t('cameraZonePolicy.workers')}</h5>
          {picker}
        </div>
      )}
      {requiresPermission && disabled && (
        <button type="button" disabled className={buttonClass}>
          {t('cameraZonePolicy.grant')}
        </button>
      )}
      {mode && (
        <Dialog
          open
          title={mode === 'create' ? t('cameraZonePolicy.newTitle') : t('cameraZonePolicy.edit')}
          description={mode === 'edit' ? zone?.name : undefined}
          onClose={() => {
            if (!busy) {
              save.reset();
              setMode(null);
            }
          }}
        >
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
                <label
                  key={value}
                  className="flex cursor-pointer items-center gap-3 rounded-lg border border-slate-200 p-3 text-sm has-checked:border-sky-600 has-checked:bg-sky-50"
                >
                  <input
                    type="radio"
                    name="zone-access-policy"
                    value={value}
                    checked={policy === value}
                    onChange={() => {
                      setPolicy(value);
                    }}
                  />
                  {t(`cameraZonePolicy.${value}`)}
                </label>
              ))}
            </fieldset>
            {mode === 'create' && policy === 'AUTHORIZATION_REQUIRED' && (
              <p>{t('cameraZonePolicy.draft')}</p>
            )}
            <div className="flex justify-end gap-2">
              <button
                type="submit"
                className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
                disabled={busy || (mode === 'create' && !name.trim())}
              >
                {mode === 'create' ? t('cameraZonePolicy.create') : t('cameraZonePolicy.save')}
              </button>
              <button
                type="button"
                className={buttonClass}
                disabled={busy}
                onClick={() => {
                  setMode(null);
                }}
              >
                {t('cameraZonePolicy.cancel')}
              </button>
            </div>
            {save.error && (
              <p role="alert" className="text-sm text-red-700">
                {userErrorMessage(save.error)}
              </p>
            )}
          </form>
        </Dialog>
      )}
      {save.isSuccess && (
        <p role="status" className="text-xs text-emerald-800">
          {t('cameraZonePolicy.saved')}
        </p>
      )}
    </section>
  );
}
