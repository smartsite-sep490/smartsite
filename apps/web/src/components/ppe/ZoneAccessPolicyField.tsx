import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import type { ZoneResponse } from '@smartsite/api-client';
import { registerFeatureCatalog } from '../../i18n/feature-catalog-registry';
import { SAFETY_NAMESPACE } from '../../i18n/runtime';

registerFeatureCatalog({
  en: {
    'cameraZonePolicy.hint.NONE':
      'Entry alone does not trigger an intrusion alert. PPE rules still apply.',
    'cameraZonePolicy.hint.AUTHORIZATION_REQUIRED':
      'Access requires an active permission. Selecting a registered face does not grant access.',
    'cameraZonePolicy.hint.PROHIBITED_FOR_ALL':
      'Anyone entering this area triggers an alert once monitoring is active. No face registration is needed.',
    'cameraZonePolicy.title': 'Zone access policy',
    'cameraZonePolicy.NONE': 'Unrestricted access',
    'cameraZonePolicy.AUTHORIZATION_REQUIRED': 'Requires permission',
    'cameraZonePolicy.PROHIBITED_FOR_ALL': 'Prohibited for everyone',
  },
  vi: {
    'cameraZonePolicy.hint.NONE':
      'Không cảnh báo xâm nhập khi có người vào. Quy định PPE vẫn áp dụng.',
    'cameraZonePolicy.hint.AUTHORIZATION_REQUIRED':
      'Cần quyền còn hiệu lực để vào khu vực. Chọn công nhân đã đăng ký mặt không tự cấp quyền.',
    'cameraZonePolicy.hint.PROHIBITED_FOR_ALL':
      'Khi giám sát hoạt động, bất kỳ ai vào vùng đều bị cảnh báo. Không cần đăng ký khuôn mặt.',
    'cameraZonePolicy.title': 'Chính sách ra vào khu vực',
    'cameraZonePolicy.NONE': 'Không hạn chế ra vào',
    'cameraZonePolicy.AUTHORIZATION_REQUIRED': 'Yêu cầu cấp quyền',
    'cameraZonePolicy.PROHIBITED_FOR_ALL': 'Cấm tất cả mọi người',
  },
});
const policies = ['NONE', 'AUTHORIZATION_REQUIRED', 'PROHIBITED_FOR_ALL'] as const;

type AccessPolicy = ZoneResponse['restrictionPolicy'];

export function ZoneAccessPolicyField({
  policy,
  onChange,
  disabled,
}: {
  policy: AccessPolicy;
  onChange: (value: AccessPolicy) => void;
  disabled: boolean;
}) {
  const policyId = useId();
  const { t } = useTranslation(SAFETY_NAMESPACE);
  return (
    <fieldset disabled={disabled} className="space-y-2">
      <legend className="mb-2 text-xs font-semibold">{t('cameraZonePolicy.title')}</legend>
      {policies.map((value) => (
        <label
          key={value}
          className="flex cursor-pointer items-center gap-3 rounded-lg border border-slate-200 p-3 text-sm has-checked:border-sky-600 has-checked:bg-sky-50"
        >
          <input
            type="radio"
            name={policyId}
            aria-label={t(`cameraZonePolicy.${value}`)}
            aria-describedby={`${policyId}-${value}`}
            value={value}
            checked={policy === value}
            onChange={() => {
              onChange(value);
            }}
          />
          <span>
            <strong className="block">{t(`cameraZonePolicy.${value}`)}</strong>
            <span className="mt-1 block text-xs text-slate-700" id={`${policyId}-${value}`}>
              {t(`cameraZonePolicy.hint.${value}`)}
            </span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}
