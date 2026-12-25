import { SmartNativeSelect } from '../ui/SmartNativeSelect';
import { useTranslation } from 'react-i18next';
import type { ZoneResponse } from '@smartsite/api-client';
import type { CameraResponse } from '@smartsite/contracts';
import { registerFeatureCatalog } from '../../i18n/feature-catalog-registry';
import { SAFETY_NAMESPACE } from '../../i18n/runtime';
import { IconAlertTriangle, IconChevronRight } from '../icons';
import {
  getSafePublicErrorMessage,
  registerCameraRegionPanelCatalog,
} from './camera-region-panel-catalog';

const SELECTION_EN = {
  'regionSetup.selection.unnamedZone': 'Zone #{{index}}',
  'regionSetup.selection.noZonesOption': 'No Zones available',
} as const;

const SELECTION_VI: Record<keyof typeof SELECTION_EN, string> = {
  'regionSetup.selection.unnamedZone': 'Khu vực #{{index}}',
  'regionSetup.selection.noZonesOption': 'Chưa có khu vực',
};

function registerSelectionCatalog(): void {
  registerCameraRegionPanelCatalog();
  registerFeatureCatalog({ en: SELECTION_EN, vi: SELECTION_VI });
}

registerSelectionCatalog();

const GENERATED_TECHNICAL_ID_RE =
  /^(?:(?:ZONE|CAM|CAMERA)[-_])?(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{16,})$/i;

function normalizeLabelKey(value: string): string {
  return value.normalize().trim().replace(/\s+/g, ' ').toLowerCase();
}

function cleanDisplayText(value: string): string {
  return value.trim().replace(/\s+/g, ' ');
}

function isGeneratedTechnicalId(value: string): boolean {
  const trimmed = value.trim();
  return trimmed.length > 0 && GENERATED_TECHNICAL_ID_RE.test(trimmed);
}

// Number ties by stable ID without changing the operator's list order.
function duplicateRanks(entries: { id: string; key: string }[]) {
  const groups = new Map<string, string[]>();
  for (const { id, key } of entries) {
    const group = groups.get(key);
    if (group) group.push(id);
    else groups.set(key, [id]);
  }
  const ranks = new Map<string, number>();
  for (const ids of groups.values()) {
    if (ids.length > 1) ids.sort().forEach((id, index) => ranks.set(id, index + 1));
  }
  return ranks;
}

const SELECT_TRIGGER_CLASS =
  'w-full min-w-0 max-w-full h-auto min-h-11 sm:min-h-10 rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 sm:py-2 text-sm sm:text-xs font-medium text-slate-900 outline-none focus:border-slate-900 focus:ring-2 focus:ring-slate-900/15 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900 disabled:opacity-50 truncate';

export interface CameraRegionSelectionControlsProps {
  zones: ZoneResponse[];
  selectedZoneId: string;
  onZoneChange: (zoneId: string) => void;
  selectedCameraId: string;
  onCameraChange: (cameraId: string) => void;
  allFetchedCameras: CameraResponse[];
  visibleActiveCameras: CameraResponse[];
  cameraServerTotal: number;
  isCamerasInitialLoading: boolean;
  cameraError: unknown;
  isCameraBaseError: boolean;
  isTransientNextCameraError: boolean;
  isFetchingCameras: boolean;
  hasNextCameraPage: boolean;
  isSaving?: boolean;
  hideCameraSelector?: boolean;
  hideZoneTechnicalDetails?: boolean;
  onRetryInitialCameras: () => void;
  onFetchNextCameras: () => void;
}

export function CameraRegionSelectionControls({
  zones,
  selectedZoneId,
  onZoneChange,
  selectedCameraId,
  onCameraChange,
  allFetchedCameras,
  visibleActiveCameras,
  cameraServerTotal,
  isCamerasInitialLoading,
  cameraError,
  isCameraBaseError,
  isTransientNextCameraError,
  isFetchingCameras,
  hasNextCameraPage,
  isSaving = false,
  hideCameraSelector = false,
  hideZoneTechnicalDetails = false,
  onRetryInitialCameras,
  onFetchNextCameras,
}: CameraRegionSelectionControlsProps) {
  registerSelectionCatalog();
  const { t } = useTranslation(SAFETY_NAMESPACE);

  const zoneBaseEntries = zones.map((zone, index) => {
    const cleanedName = cleanDisplayText(zone.name);
    const baseName =
      cleanedName && !isGeneratedTechnicalId(cleanedName)
        ? cleanedName
        : t('regionSetup.selection.unnamedZone', { index: index + 1 });
    return { zone, baseName, nameKey: normalizeLabelKey(baseName) };
  });
  const zoneRanks = duplicateRanks(
    zoneBaseEntries.map(({ zone, nameKey }) => ({ id: zone.id, key: nameKey })),
  );
  const zoneGroupCodeCounts = new Map<string, Map<string, number>>();
  for (const entry of zoneBaseEntries) {
    const trimmedCode = cleanDisplayText(entry.zone.code);
    if (trimmedCode && !isGeneratedTechnicalId(trimmedCode)) {
      const codeKey = normalizeLabelKey(trimmedCode);
      const codeMap = zoneGroupCodeCounts.get(entry.nameKey) ?? new Map<string, number>();
      codeMap.set(codeKey, (codeMap.get(codeKey) ?? 0) + 1);
      zoneGroupCodeCounts.set(entry.nameKey, codeMap);
    }
  }
  const zoneOptions = zoneBaseEntries.map(({ zone, baseName, nameKey }) => {
    const duplicateRank = zoneRanks.get(zone.id);
    const trimmedCode = cleanDisplayText(zone.code);
    const fullTitle = `${zone.name.trim() ? zone.name : baseName} (${zone.code})`;
    if (!duplicateRank) {
      return { zone, optionLabel: baseName, fullTitle };
    }
    const hasUniqueHumanCode = Boolean(
      trimmedCode &&
      !isGeneratedTechnicalId(trimmedCode) &&
      (zoneGroupCodeCounts.get(nameKey)?.get(normalizeLabelKey(trimmedCode)) ?? 0) === 1,
    );
    const optionLabel = hasUniqueHumanCode
      ? `${baseName} (${trimmedCode})`
      : `${baseName} (#${duplicateRank})`;
    return { zone, optionLabel, fullTitle };
  });

  const cameraBaseEntries = visibleActiveCameras.map((camera) => {
    const cleanedName = cleanDisplayText(camera.name);
    const cleanedCode = cleanDisplayText(camera.code);
    const baseLabel =
      cleanedName && cleanedName !== cleanedCode
        ? isGeneratedTechnicalId(cleanedCode)
          ? cleanedName
          : `${cleanedName} (${cleanedCode})`
        : cleanedCode || cleanedName;
    return { camera, baseLabel, labelKey: normalizeLabelKey(baseLabel) };
  });
  const cameraRanks = duplicateRanks(
    cameraBaseEntries.map(({ camera, labelKey }) => ({ id: camera.id, key: labelKey })),
  );
  const cameraOptions = cameraBaseEntries.map(({ camera, baseLabel }) => {
    const rank = cameraRanks.get(camera.id);
    if (!rank) return { camera, label: baseLabel };
    return { camera, label: `${baseLabel} (#${rank})` };
  });

  const selectedZoneEntry = zoneOptions.find((entry) => entry.zone.id === selectedZoneId) ?? null;
  const selectedZone = selectedZoneEntry?.zone ?? null;
  const selectedCameraEntry =
    cameraOptions.find((entry) => entry.camera.id === selectedCameraId) ?? null;
  const selectedCameraTitle = selectedCameraEntry?.label;

  const showCameraRecoveryStatus = Boolean(
    isCamerasInitialLoading ||
    cameraError ||
    isCameraBaseError ||
    isTransientNextCameraError ||
    (!hideCameraSelector && hasNextCameraPage),
  );

  return (
    <div
      className={
        hideCameraSelector
          ? 'grid grid-cols-1 gap-2.5 min-w-0 w-full max-w-full'
          : 'grid grid-cols-1 md:grid-cols-2 gap-3 sm:gap-4 min-w-0 w-full max-w-full'
      }
    >
      <div className="min-w-0 w-full space-y-1.5">
        <label htmlFor="select-zone-link" className="block text-xs font-semibold text-slate-700">
          {t('regionSetup.field.selectZone')}
        </label>
        <SmartNativeSelect
          id="select-zone-link"
          aria-label={t('regionSetup.field.selectZone')}
          title={selectedZoneEntry?.fullTitle}
          value={selectedZoneId}
          onChange={(e) => onZoneChange(e.target.value)}
          disabled={zones.length === 0 || isSaving}
          className={SELECT_TRIGGER_CLASS}
        >
          {zones.length === 0 && (
            <option value="">{t('regionSetup.selection.noZonesOption')}</option>
          )}
          {zones.length > 0 && !selectedZone && (
            <option value="">{t('regionSetup.field.selectZone')}</option>
          )}
          {zoneOptions.map(({ zone, optionLabel, fullTitle }) => (
            <option key={zone.id} value={zone.id} title={fullTitle}>
              {optionLabel}
            </option>
          ))}
        </SmartNativeSelect>
        {selectedZone && !hideZoneTechnicalDetails && (
          <details
            data-testid="region-zone-selection-tech"
            className="group/tech text-xs sm:text-[11px] text-slate-500"
          >
            <summary className="inline-flex min-h-11 sm:min-h-6 cursor-pointer select-none items-center rounded-lg px-1.5 py-0.5 font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900">
              <IconChevronRight
                aria-hidden="true"
                className="mr-1 h-4 w-4 group-open/tech:rotate-90"
              />
              {t('regionSetup.list.technicalIdSummary')}
            </summary>
            <div className="mt-1 space-y-0.5 rounded-lg border border-slate-200/80 bg-slate-50/70 px-2.5 py-1.5 font-mono text-[11px] text-slate-600 break-all">
              <p className="select-all">
                {t('regionSetup.list.technicalZoneCode', { code: selectedZone.code })}
              </p>
              <p className="text-slate-500 select-all">
                {t('regionSetup.list.technicalZoneId', { id: selectedZone.id })}
              </p>
            </div>
          </details>
        )}
      </div>

      {(!hideCameraSelector || showCameraRecoveryStatus) && (
        <div className="min-w-0 w-full space-y-1.5">
          {!hideCameraSelector && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 min-w-0">
                <label
                  htmlFor="select-camera-link"
                  className="block text-xs font-semibold text-slate-700"
                >
                  {t('regionSetup.field.selectCamera')}
                </label>
                {!isCameraBaseError && allFetchedCameras.length > 0 && (
                  <span className="text-[11px] text-slate-500 font-normal">
                    {t('regionSetup.camera.countSummary', {
                      active: visibleActiveCameras.length,
                      loaded: allFetchedCameras.length,
                      total: cameraServerTotal,
                    })}
                  </span>
                )}
              </div>

              <SmartNativeSelect
                id="select-camera-link"
                aria-label={t('regionSetup.field.selectCamera')}
                title={selectedCameraTitle}
                value={selectedCameraId}
                onChange={(e) => onCameraChange(e.target.value)}
                disabled={visibleActiveCameras.length === 0 || isSaving}
                className={SELECT_TRIGGER_CLASS}
              >
                {!selectedCameraId && (
                  <option value="">{t('regionSetup.field.selectCamera')}</option>
                )}
                {cameraOptions.map(({ camera, label }) => (
                  <option key={camera.id} value={camera.id} title={label}>
                    {label}
                  </option>
                ))}
              </SmartNativeSelect>
            </>
          )}

          {isCamerasInitialLoading && (
            <div role="status" aria-live="polite" className="text-xs text-slate-500 py-1">
              {t('regionSetup.camera.loading')}
            </div>
          )}

          {Boolean(cameraError) && (
            <div
              role="alert"
              className="rounded-xl border border-rose-200 bg-rose-50 p-2.5 text-xs text-rose-800 flex items-center gap-2"
            >
              <IconAlertTriangle className="h-4 w-4 shrink-0 text-rose-600" />
              <span>{getSafePublicErrorMessage(cameraError, 'camera', t)}</span>
            </div>
          )}

          {(isCameraBaseError ||
            isTransientNextCameraError ||
            (!hideCameraSelector && hasNextCameraPage)) && (
            <div
              aria-busy={isFetchingCameras ? 'true' : 'false'}
              className="flex flex-wrap items-center gap-2 pt-0.5"
            >
              {isCameraBaseError && (
                <button
                  type="button"
                  onClick={onRetryInitialCameras}
                  disabled={isFetchingCameras}
                  className="inline-flex min-h-11 sm:min-h-9 items-center justify-center rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2 sm:py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-100 transition-colors cursor-pointer disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-rose-600"
                >
                  {isFetchingCameras
                    ? t('regionSetup.camera.retrying')
                    : t('regionSetup.camera.retryInitial')}
                </button>
              )}

              {isTransientNextCameraError && (
                <button
                  type="button"
                  onClick={onFetchNextCameras}
                  disabled={isFetchingCameras}
                  className="inline-flex min-h-11 sm:min-h-9 items-center justify-center rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2 sm:py-1.5 text-xs font-semibold text-amber-800 hover:bg-amber-100 transition-colors cursor-pointer disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-amber-600"
                >
                  {isFetchingCameras
                    ? t('regionSetup.camera.retryingMore')
                    : t('regionSetup.camera.retryNextPage')}
                </button>
              )}

              {!hideCameraSelector &&
                !isCameraBaseError &&
                !isTransientNextCameraError &&
                hasNextCameraPage && (
                  <button
                    type="button"
                    onClick={onFetchNextCameras}
                    disabled={isFetchingCameras}
                    className="inline-flex min-h-11 sm:min-h-9 items-center justify-center rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 sm:py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100 transition-colors cursor-pointer disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900"
                  >
                    {isFetchingCameras
                      ? t('regionSetup.camera.loadingMore')
                      : t('regionSetup.camera.loadMore')}
                  </button>
                )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
