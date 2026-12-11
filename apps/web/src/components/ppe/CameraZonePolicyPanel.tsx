import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import type { SmartSiteManagementClient, ZoneResponse } from '@smartsite/api-client';
import { registerFeatureCatalog } from '../../i18n/feature-catalog-registry';
import { SAFETY_NAMESPACE } from '../../i18n/runtime';
import { userErrorMessage } from '../../i18n/messages';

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
  zone,
  disabled,
  onSaved,
}: {
  client: SmartSiteManagementClient;
  token: string;
  siteId: string;
  zone: ZoneResponse | null;
  disabled: boolean;
  onSaved: (zone: ZoneResponse) => void;
}) {
  const { t } = useTranslation(SAFETY_NAMESPACE);
  const cache = useQueryClient();
  const [mode, setMode] = useState<'create' | 'edit' | null>(null);
  const [name, setName] = useState('');
  const [policy, setPolicy] = useState<ZoneResponse['restrictionPolicy']>('NONE');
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
              setPolicy('NONE');
              setMode('create');
            }}
          >
            {t('cameraZonePolicy.create')}
          </button>
          {zone?.restrictionPolicy === 'AUTHORIZATION_REQUIRED' &&
            (busy ? (
              <button type="button" className={buttonClass} disabled>
                {t('cameraZonePolicy.grant')}
              </button>
            ) : (
              <a
                className={buttonClass}
                href={`/zone-permissions?${new URLSearchParams({ siteId, zoneId: zone.id })}`}
              >
                {t('cameraZonePolicy.grant')}
              </a>
            ))}
        </div>
      </div>
      {zone?.configurationLocked && (
        <p className="text-xs text-slate-600">{t('cameraZonePolicy.locked')}</p>
      )}
      {zone?.restrictionPolicy === 'AUTHORIZATION_REQUIRED' && (
        <p className="text-xs text-slate-600">{t('cameraZonePolicy.authority')}</p>
      )}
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
                  onChange={() => setPolicy(value)}
                />
                {t(`cameraZonePolicy.${value}`)}
              </label>
            ))}
          </fieldset>
          {policy === 'AUTHORIZATION_REQUIRED' && (
            <p className="text-xs text-slate-600">{t('cameraZonePolicy.authority')}</p>
          )}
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
              onClick={() => setMode(null)}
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
