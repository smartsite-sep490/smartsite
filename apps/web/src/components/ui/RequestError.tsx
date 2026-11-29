import { useTranslation } from 'react-i18next';
import { translate as tr } from '../../i18n';
import { userErrorMessage } from '../../i18n/messages';
import { ApiError } from '@smartsite/api-client';
import { wasWorkflowNotified } from './form-feedback';
const buttonClass =
  'inline-flex min-h-10 items-center rounded-lg border px-3 py-2 text-sm font-semibold';
export function RequestError({ error, retry }: { error: unknown; retry?: () => void }) {
  useTranslation();

  if (
    !error ||
    (wasWorkflowNotified(error) && !(error instanceof ApiError && error.status === 409))
  )
    return null;
  const conflict = error instanceof ApiError && error.status === 409;
  const message =
    error instanceof ApiError
      ? error.status === 403
        ? tr('safety_workflow_ui.this_account_does_not_have_access')
        : error.status === 503 || error.status === 404
          ? tr('safety_workflow_ui.evidence_or_service_unavailable')
          : userErrorMessage(error)
      : userErrorMessage(error);
  return (
    <div className="space-y-3 rounded-lg border border-red-200 bg-[var(--semantic-red-bg)] p-3 text-sm text-[var(--semantic-red-text)]">
      <p role="alert">
        {message}
        {conflict && <span className="block mt-1">{tr('safety_ux.conflict_guidance')}</span>}
      </p>
      {retry && (
        <button className={buttonClass} type="button" onClick={retry}>
          {conflict ? tr('common.reload_data') : tr('common.retry')}
        </button>
      )}
    </div>
  );
}
