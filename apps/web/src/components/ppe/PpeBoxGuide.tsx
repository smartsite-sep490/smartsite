import { useTranslation } from 'react-i18next';
import { registerFeatureCatalog } from '../../i18n/feature-catalog-registry';
import { SAFETY_NAMESPACE } from '../../i18n/runtime';

registerFeatureCatalog({
  en: {
    'ppeBoxes.label': 'Extra PPE boxes',
    'ppeBoxes.title': 'Object observation only. Zone PPE rules stay unchanged.',
    'ppeBoxes.scope':
      'Gloves, boots, goggles, masks, harnesses and hooks can appear even when the zone does not require them.',
    'ppeBoxes.limit':
      'A box marks a possible object. It cannot confirm whether a hook is attached or PPE is worn correctly.',
  },
  vi: {
    'ppeBoxes.label': 'Khung PPE bổ sung',
    'ppeBoxes.title': 'Chỉ bật hoặc tắt khung vật thể. Quy định PPE của khu vực vẫn giữ nguyên.',
    'ppeBoxes.scope':
      'Găng tay, giày, kính, khẩu trang, dây đai và móc có thể hiện khung dù khu vực không yêu cầu.',
    'ppeBoxes.limit':
      'Khung đánh dấu vật thể AI phát hiện. Cần kiểm tra riêng việc cài móc và đeo bảo hộ đúng cách.',
  },
});

export function PpeBoxGuide() {
  const { t } = useTranslation(SAFETY_NAMESPACE);
  return (
    <details className="min-w-0 border-y border-sky-300/25 bg-slate-900 px-4 py-2 text-sm text-slate-100">
      <summary className="cursor-pointer rounded text-sky-200 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-white">
        {t('ppeBoxes.scope')}
      </summary>
      <p className="mt-1 text-slate-200">{t('ppeBoxes.limit')}</p>
    </details>
  );
}
