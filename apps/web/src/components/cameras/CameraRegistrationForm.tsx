import { useId, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ApiError, SmartSiteManagementClient } from '@smartsite/api-client';
import type { CameraResponse } from '@smartsite/contracts/management';
import { SAFETY_NAMESPACE } from '../../i18n/runtime';
import { getZonePpeScopeKey } from '../ppe/zone-ppe-scope';
import { CameraDiscardBanner, CameraFeedbackNotice } from './CameraDialogPrimitives';
import { CAMERA_BUTTON_STYLES, CAMERA_FIELD_STYLES } from './camera-dialog-styles';
import {
  registerCameraRegistrationCopy,
  type CameraRegistrationCopyKey,
} from './camera-registration-copy';

registerCameraRegistrationCopy();

export interface CameraRegistrationFormProps {
  apiUrl: string;
  token: string | null;
  sessionScope: string | null;
  credentialId: number;
  siteId: string | null;
  siteName: string;
  canManageCamera: boolean;
  catalogUnavailable?: boolean;
  client?: SmartSiteManagementClient;
  onCreated?: (camera: CameraResponse) => void;
  onUnauthorized?: () => void;
  onCancel?: () => void;
  /** A containing dialog can own the discard decision; standalone forms confirm locally. */
  onCancelRequest?: (trigger?: HTMLElement | null) => void;
  onDraftStateChange?: (state: { dirty: boolean; saving: boolean }) => void;
}

const clientIds = new WeakMap<SmartSiteManagementClient, number>();
let nextClientId = 1;
type CameraInput = Required<
  Pick<Parameters<SmartSiteManagementClient['createCamera']>[2], 'code' | 'name' | 'externalId'>
>;
type FieldErrors = Partial<Record<keyof CameraInput, CameraRegistrationCopyKey>>;
const fields = ['name', 'code', 'externalId'] as const;
const labelKeys: Record<keyof CameraInput, CameraRegistrationCopyKey> = {
  code: 'cameraSetup.field.code',
  name: 'cameraSetup.field.name',
  externalId: 'cameraSetup.field.externalId',
};
const helpKeys: Record<keyof CameraInput, CameraRegistrationCopyKey> = {
  name: 'cameraSetup.register.nameHelp',
  code: 'cameraSetup.register.codeHelp',
  externalId: 'cameraSetup.register.sourceHelp',
};
const validationKeys: Record<keyof CameraInput, CameraRegistrationCopyKey> = {
  code: 'cameraSetup.register.validation.code',
  name: 'cameraSetup.register.validation.name',
  externalId: 'cameraSetup.register.validation.externalId',
};
const dtoErrorKeys: Record<keyof CameraInput, CameraRegistrationCopyKey> = {
  code: 'cameraSetup.register.validation.dtoCode',
  name: 'cameraSetup.register.validation.dtoName',
  externalId: 'cameraSetup.register.validation.dtoExternalId',
};

/** Registration stores metadata only; source provisioning and capture remain separate. */
export function CameraRegistrationForm(props: CameraRegistrationFormProps) {
  const { t } = useTranslation(SAFETY_NAMESPACE);
  const queryClient = useQueryClient();
  const defaultClient = useMemo(() => new SmartSiteManagementClient(props.apiUrl), [props.apiUrl]);
  const client = props.client ?? defaultClient;
  let clientId = clientIds.get(client);
  if (clientId === undefined) {
    clientId = nextClientId++;
    clientIds.set(client, clientId);
  }
  const scopeKey = getZonePpeScopeKey(queryClient, {
    apiUrl: props.apiUrl,
    token: props.token ?? '',
    sessionScope: props.sessionScope ?? '',
    credentialId: props.credentialId,
    siteId: props.siteId ?? '',
  });
  if (!props.canManageCamera || !props.token || !props.sessionScope || !props.siteId) {
    return (
      <p className="min-w-0 rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 py-2.5 text-sm leading-relaxed text-slate-600 break-words">
        {t('cameraSetup.register.authRequired')}
      </p>
    );
  }
  return (
    <ScopedCameraRegistrationForm
      key={JSON.stringify([scopeKey, clientId])}
      {...props}
      token={props.token}
      siteId={props.siteId}
      client={client}
      scopeKey={scopeKey}
    />
  );
}

function generateOpaqueCameraExternalId(): string {
  return `zone-cam-${crypto.randomUUID()}`;
}

function validate(input: CameraInput): FieldErrors {
  const errors: FieldErrors = {};
  for (const field of ['code', 'name'] as const) {
    const limit = field === 'code' ? 64 : 255;
    if (
      !input[field] ||
      Array.from(input[field]).length > limit ||
      /[\p{Cc}\p{Cs}]/u.test(input[field])
    ) {
      errors[field] = validationKeys[field];
    }
  }
  const trimmedExternalId = input.externalId.trim();
  if (
    Array.from(input.externalId).length > 128 ||
    /[\p{Cs}]/u.test(input.externalId) ||
    input.externalId.includes('\0') ||
    (trimmedExternalId.length > 0 &&
      (/^[a-z][a-z0-9+.-]*:\/\//iu.test(trimmedExternalId) ||
        /[^/\s:@]+:[^/\s@]+@/u.test(trimmedExternalId)))
  ) {
    errors.externalId = validationKeys.externalId;
  }
  return errors;
}

function parseCreatedCamera(value: unknown, siteId: string, input: CameraInput): CameraResponse {
  if (!value || typeof value !== 'object')
    throw new ApiError('invalid-response', 'Invalid camera response.');
  const row = value as Partial<CameraResponse>;
  if (
    typeof row.id !== 'string' ||
    !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu.test(row.id) ||
    row.siteId !== siteId ||
    row.code !== input.code ||
    row.name !== input.name ||
    row.externalId !== input.externalId ||
    row.type !== 'ZONE' ||
    row.gateId !== null ||
    (row.status !== 'ACTIVE' && row.status !== 'INACTIVE') ||
    !Number.isSafeInteger(row.configurationVersion) ||
    (row.configurationVersion ?? 0) < 1 ||
    typeof row.createdAt !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/u.test(row.createdAt) ||
    !Number.isFinite(Date.parse(row.createdAt))
  ) {
    throw new ApiError('invalid-response', 'Invalid camera response.');
  }
  return {
    type: 'ZONE',
    gateId: null,
    id: row.id,
    siteId,
    code: input.code,
    name: input.name,
    externalId: input.externalId,
    status: row.status,
    configurationVersion: row.configurationVersion!,
    createdAt: row.createdAt,
  };
}

function publicErrorKey(error: unknown): CameraRegistrationCopyKey {
  if (error instanceof ApiError) {
    if (error.status === 401) return 'cameraSetup.register.error.401';
    if (error.status === 403) return 'cameraSetup.register.error.403';
    if (error.status === 404) return 'cameraSetup.register.error.404';
    if (error.status === 400) return 'cameraSetup.register.error.400';
    if (error.status === 409) return 'cameraSetup.register.error.409';
    if (error.status === 429) return 'cameraSetup.register.error.429';
  }
  return 'cameraSetup.register.error.default';
}

function ScopedCameraRegistrationForm(
  props: CameraRegistrationFormProps & {
    token: string;
    siteId: string;
    client: SmartSiteManagementClient;
    scopeKey: string;
  },
) {
  const { t } = useTranslation(SAFETY_NAMESPACE);
  const id = useId();
  const [draft, setDraft] = useState<CameraInput>({ code: '', name: '', externalId: '' });
  const [errors, setErrors] = useState<FieldErrors>({});
  const [feedback, setFeedback] = useState<{
    kind: 'error' | 'success';
    key: CameraRegistrationCopyKey;
  } | null>(null);
  const [blocked, setBlocked] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const active = useRef(false);
  const submitting = useRef(false);
  const cancelButtonRef = useRef<HTMLButtonElement>(null);
  const lastFocusedRef = useRef<HTMLElement | null>(null);
  const dirty = Object.values(draft).some((value) => value.length > 0);
  const onDraftStateChange = props.onDraftStateChange;
  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  useLayoutEffect(() => {
    if (!confirmDiscard && lastFocusedRef.current) {
      const elementToFocus = lastFocusedRef.current;
      lastFocusedRef.current = null;
      if (elementToFocus.isConnected) {
        elementToFocus.focus();
      }
    }
  }, [confirmDiscard]);

  const pendingSelection = useRef<CameraResponse | null>(null);
  const create = useMutation({
    mutationKey: ['camera-registration', props.scopeKey],
    retry: false,
    gcTime: 0,
    mutationFn: async (input: CameraInput) => {
      const camera = await props.client.createCamera(props.token, props.siteId, {
        ...input,
        type: 'ZONE',
        gateId: null,
      });
      return parseCreatedCamera(camera, props.siteId, input);
    },
    onSuccess: (camera) => {
      if (!active.current) return;
      submitting.current = false;
      setDraft({ code: '', name: '', externalId: '' });
      setFeedback({
        kind: 'success',
        key: 'ppe.admin.registrationSuccess',
      });
      if (props.catalogUnavailable) pendingSelection.current = camera;
      else props.onCreated?.(camera);
    },
    onError: (error) => {
      if (!active.current) return;
      submitting.current = false;
      setFeedback({ kind: 'error', key: publicErrorKey(error) });
      if (error instanceof ApiError) {
        const fieldErrors: FieldErrors = {};
        for (const issue of error.backendError?.issues ?? []) {
          const field = fields.find((field) => `/${field}` === issue.path);
          if (field) {
            fieldErrors[field] = dtoErrorKeys[field];
          }
        }
        setErrors(fieldErrors);
        if ([401, 403, 404].includes(error.status ?? 0)) setBlocked(true);
        if (error.status === 401) props.onUnauthorized?.();
      }
    },
  });
  // A catalog refetch can fail while the POST succeeds. Hand off the saved
  // camera once, when the current workspace can select it again.
  const { onCreated, catalogUnavailable, canManageCamera } = props;
  useLayoutEffect(() => {
    if (!pendingSelection.current || catalogUnavailable || !canManageCamera) return;
    const saved = pendingSelection.current;
    pendingSelection.current = null;
    onCreated?.(saved);
  }, [catalogUnavailable, canManageCamera, onCreated]);
  useLayoutEffect(() => {
    onDraftStateChange?.({ dirty, saving: create.isPending });
  }, [dirty, create.isPending, onDraftStateChange]);

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (
      !active.current ||
      submitting.current ||
      blocked ||
      props.catalogUnavailable ||
      !props.canManageCamera
    )
      return;
    const trimmedExternalId = draft.externalId.trim();
    const input = { ...draft, code: draft.code.trim(), name: draft.name.trim() };
    const invalid = validate(input);
    setErrors(invalid);
    setFeedback(null);
    setConfirmDiscard(false);
    if (Object.keys(invalid).length) {
      const field = fields.find((key) => invalid[key]);
      if (field) document.getElementById(`${id}-${field}`)?.focus();
      return;
    }
    const payload: CameraInput = {
      code: input.code,
      name: input.name,
      externalId: trimmedExternalId || generateOpaqueCameraExternalId(),
    };
    submitting.current = true;
    create.mutate(payload);
  };
  const cancel = () => {
    if (submitting.current) return;
    if (props.onCancelRequest) {
      props.onCancelRequest(cancelButtonRef.current);
      return;
    }
    if (dirty) {
      lastFocusedRef.current = cancelButtonRef.current;
      setConfirmDiscard(true);
    } else {
      props.onCancel?.();
    }
  };
  const handleKeepEditing = () => {
    if (create.isPending) return;
    if (!lastFocusedRef.current) {
      lastFocusedRef.current = cancelButtonRef.current;
    }
    setConfirmDiscard(false);
  };
  return (
    <form
      aria-label={t('ppe.admin.registerCamera')}
      noValidate
      onSubmit={submit}
      onKeyDown={(event) => {
        if (confirmDiscard && !create.isPending && event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          handleKeepEditing();
        }
      }}
      className="min-w-0 space-y-3"
    >
      <div
        data-testid="camera-registration-source-guidance"
        className="min-w-0 space-y-1 rounded-xl border border-slate-200 bg-slate-50/70 p-2.5 text-xs sm:text-sm leading-snug text-slate-600 break-words"
      >
        <p className="min-w-0 break-words [overflow-wrap:anywhere]">
          {t('cameraSetup.register.introPrefix')}{' '}
          <strong className="font-semibold text-slate-950 break-words">{props.siteName}</strong>.{' '}
          {t('cameraSetup.register.introSuffix')}
        </p>
        <p className="min-w-0 break-words [overflow-wrap:anywhere] text-xs text-slate-600">
          {t('cameraSetup.register.nextStepGuide')}
        </p>
      </div>
      {fields.map((field) => (
        <div key={field} className="min-w-0 space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <label htmlFor={`${id}-${field}`} className={CAMERA_FIELD_STYLES.label}>
              {t(labelKeys[field])}
            </label>
            {field === 'externalId' && (
              <span className="text-xs font-normal text-slate-500">
                {t('cameraSetup.register.optionalTag')}
              </span>
            )}
          </div>
          <input
            id={`${id}-${field}`}
            value={draft[field]}
            autoComplete="off"
            required={field !== 'externalId'}
            disabled={create.isPending || blocked}
            aria-invalid={Boolean(errors[field])}
            aria-describedby={
              [`${id}-${field}-help`, errors[field] ? `${id}-${field}-error` : '']
                .filter(Boolean)
                .join(' ') || undefined
            }
            onChange={(event) => {
              setDraft((previous) => ({ ...previous, [field]: event.target.value }));
              setErrors((previous) => ({ ...previous, [field]: undefined }));
              setFeedback(null);
            }}
            className={`${CAMERA_FIELD_STYLES.input}${field === 'externalId' || field === 'code' ? ' font-mono' : ''}`}
          />
          <p id={`${id}-${field}-help`} className={CAMERA_FIELD_STYLES.help}>
            {t(helpKeys[field])}
          </p>
          {errors[field] && (
            <p id={`${id}-${field}-error`} className={CAMERA_FIELD_STYLES.error}>
              {t(errors[field]!)}
            </p>
          )}
        </div>
      ))}
      {feedback && <CameraFeedbackNotice kind={feedback.kind} messageKey={feedback.key} />}
      {confirmDiscard && (
        <CameraDiscardBanner
          disabled={create.isPending}
          onKeepEditing={handleKeepEditing}
          onDiscardChanges={() => {
            setDraft({ code: '', name: '', externalId: '' });
            setConfirmDiscard(false);
            props.onCancel?.();
          }}
        />
      )}
      <div className="flex flex-wrap items-center justify-end gap-2 border-t border-slate-200 pt-3">
        {(props.onCancel || props.onCancelRequest) && (
          <button
            ref={cancelButtonRef}
            id={`${id}-cancel`}
            type="button"
            disabled={create.isPending}
            onClick={cancel}
            className={`${CAMERA_BUTTON_STYLES.secondary} min-h-11 sm:min-h-10`}
          >
            {t('zoneSetup.action.cancel')}
          </button>
        )}
        <button
          type="submit"
          disabled={create.isPending || blocked || props.catalogUnavailable}
          className={`${CAMERA_BUTTON_STYLES.primary} min-h-11 sm:min-h-10`}
        >
          {create.isPending ? t('cameraSetup.register.submitting') : t('ppe.admin.registerCamera')}
        </button>
      </div>
    </form>
  );
}
