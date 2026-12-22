import { useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { SmartSiteManagementClient } from '@smartsite/api-client';
import type { CameraResponse } from '@smartsite/contracts/management';
import { SAFETY_NAMESPACE } from '../../i18n/runtime';
import { PpeDialog } from '../ppe/PpeDialog';
import { CameraDiscardBanner } from './CameraDialogPrimitives';
import { resolveDialogCloseTrigger } from './camera-dialog-focus';
import { registerCameraRegistrationCopy } from './camera-registration-copy';
import { CameraRegistrationForm } from './CameraRegistrationForm';

registerCameraRegistrationCopy();

export interface CameraRegistrationDialogProps {
  open: boolean;
  onClose: () => void;
  apiUrl: string;
  token: string | null;
  sessionScope: string | null;
  credentialId: number;
  siteId: string | null;
  siteName: string;
  canManageCamera: boolean;
  catalogNotice?: React.ReactNode;
  client?: SmartSiteManagementClient;
  onCreated?: (camera: CameraResponse) => void;
  onUnauthorized?: () => void;
}

/**
 * Accessible rounded dialog wrapper around CameraRegistrationForm.
 * Manages dirty-draft confirmation for Escape, backdrop, and Close dialog triggers,
 * while preventing dismissal during active mutation submissions.
 */
export function CameraRegistrationDialog({
  open,
  onClose,
  apiUrl,
  token,
  sessionScope,
  credentialId,
  siteId,
  siteName,
  canManageCamera,
  catalogNotice,
  client,
  onCreated,
  onUnauthorized,
}: CameraRegistrationDialogProps) {
  const { t } = useTranslation(SAFETY_NAMESPACE);
  const [draftState, setDraftState] = useState<{ dirty: boolean; saving: boolean }>({
    dirty: false,
    saving: false,
  });
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const lastFocusedRef = useRef<HTMLElement | null>(null);

  useLayoutEffect(() => {
    if (!confirmDiscard && lastFocusedRef.current) {
      const elementToFocus = lastFocusedRef.current;
      lastFocusedRef.current = null;
      if (elementToFocus.isConnected) {
        elementToFocus.focus();
      }
    }
  }, [confirmDiscard]);

  const handleAttemptClose = (trigger?: unknown) => {
    if (draftState.saving) return;
    if (confirmDiscard) {
      setConfirmDiscard(false);
      return;
    }
    if (draftState.dirty) {
      lastFocusedRef.current = resolveDialogCloseTrigger(trigger);
      setConfirmDiscard(true);
      return;
    }
    setConfirmDiscard(false);
    onClose();
  };

  return (
    <PpeDialog
      open={open}
      onClose={handleAttemptClose}
      title={t('ppe.admin.registerCamera')}
      description={t('cameraSetup.register.dialogDescription')}
      closeDisabled={draftState.saving}
    >
      <div className="min-w-0 space-y-4">
        {confirmDiscard && (
          <CameraDiscardBanner
            disabled={draftState.saving}
            onKeepEditing={() => {
              if (draftState.saving) return;
              setConfirmDiscard(false);
            }}
            onDiscardChanges={() => {
              if (draftState.saving) return;
              setConfirmDiscard(false);
              onClose();
            }}
          />
        )}

        <fieldset disabled={confirmDiscard} className="contents m-0 border-0 p-0 min-w-0">
          {catalogNotice}
          <CameraRegistrationForm
            catalogUnavailable={Boolean(catalogNotice)}
            apiUrl={apiUrl}
            token={token}
            sessionScope={sessionScope}
            credentialId={credentialId}
            siteId={siteId}
            siteName={siteName}
            canManageCamera={canManageCamera}
            client={client}
            onCreated={onCreated}
            onUnauthorized={onUnauthorized}
            onCancelRequest={handleAttemptClose}
            onCancel={() => {
              setConfirmDiscard(false);
              onClose();
            }}
            onDraftStateChange={setDraftState}
          />
        </fieldset>
      </div>
    </PpeDialog>
  );
}
