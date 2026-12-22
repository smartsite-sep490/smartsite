import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type { SmartSiteManagementClient } from '@smartsite/api-client';
import { registerFeatureCatalog } from '../../i18n/feature-catalog-registry';
import { SAFETY_NAMESPACE } from '../../i18n/runtime';
import { formatClockTime } from './monitoringUtils';
import { useScopedCameraPreview } from './useScopedCameraPreview';

const en = {
  'cameraSource.livePreview.liveBadge': 'Live preview',
  'cameraSource.livePreview.replayBadge': 'Replay preview',
  'cameraSource.livePreview.connecting': 'Connecting live preview…',
  'cameraSource.livePreview.unavailable': 'Live preview is not ready yet.',
  'cameraSource.livePreview.retry': 'Retry preview',
  'cameraSource.livePreview.imageAlt': 'Live preview from {{camera}}',
  'cameraSource.livePreview.fallbackAlt': 'Last checked image from {{camera}} while connecting',
};

const vi: Record<keyof typeof en, string> = {
  'cameraSource.livePreview.liveBadge': 'Xem trước trực tiếp',
  'cameraSource.livePreview.replayBadge': 'Xem trước phát lại',
  'cameraSource.livePreview.connecting': 'Đang tải hình trực tiếp…',
  'cameraSource.livePreview.unavailable': 'Chưa có khung hình trực tiếp.',
  'cameraSource.livePreview.retry': 'Thử tải lại',
  'cameraSource.livePreview.imageAlt': 'Hình xem trước trực tiếp từ {{camera}}',
  'cameraSource.livePreview.fallbackAlt': 'Ảnh vừa kiểm tra từ {{camera}} trong lúc kết nối',
};

registerFeatureCatalog({ en, vi });

export interface CameraConnectedLivePreviewProps {
  apiUrl: string;
  client: SmartSiteManagementClient;
  token: string;
  sessionScope: string;
  siteId: string;
  cameraId: string;
  cameraName: string;
  enabled: boolean;
  fallbackFrame?: {
    imageDataUrl: string;
    width: number;
    height: number;
  } | null;
  onUnauthorized?: () => void;
}

export function CameraConnectedLivePreview({
  apiUrl,
  client,
  token,
  sessionScope,
  siteId,
  cameraId,
  cameraName,
  enabled,
  fallbackFrame = null,
  onUnauthorized,
}: CameraConnectedLivePreviewProps) {
  const { t } = useTranslation(SAFETY_NAMESPACE);
  const preview = useScopedCameraPreview({
    apiUrl,
    client,
    token,
    sessionScope,
    siteId,
    cameraId,
    enabled,
    cadenceMs: 1000,
  });

  const lastUnauthorizedRef = useRef<string | null>(null);
  const scopeKey = `${siteId}:${cameraId}`;
  useEffect(() => {
    if (preview.errorStatus === 401 && lastUnauthorizedRef.current !== scopeKey) {
      lastUnauthorizedRef.current = scopeKey;
      onUnauthorized?.();
    } else if (preview.errorStatus !== 401) {
      lastUnauthorizedRef.current = null;
    }
  }, [preview.errorStatus, scopeKey, onUnauthorized]);

  if (!enabled || preview.errorStatus === 401 || preview.errorStatus === 403) {
    return null;
  }

  const liveFrame = preview.preview?.frame ?? null;
  const parsedTime = preview.capturedAt ? new Date(preview.capturedAt) : null;
  const clockLabel =
    parsedTime && !Number.isNaN(parsedTime.getTime()) ? formatClockTime(parsedTime) : null;
  const isReplay = preview.sourceKind === 'REPLAY';

  if (liveFrame) {
    return (
      <figure
        data-testid="camera-source-live-preview"
        data-live-preview-status={preview.status}
        className="overflow-hidden rounded-lg border border-slate-200 bg-slate-950"
      >
        <div className="relative aspect-video max-h-72 w-full bg-slate-950">
          <img
            src={liveFrame.imageDataUrl}
            alt={t('cameraSource.livePreview.imageAlt', { camera: cameraName })}
            width={liveFrame.width}
            height={liveFrame.height}
            className="h-full w-full object-contain"
          />
          <figcaption className="pointer-events-none absolute top-2 left-2 flex flex-wrap items-center gap-1.5 rounded-full bg-slate-950/80 px-2.5 py-0.5 text-[11px] font-semibold text-white">
            <span
              aria-hidden="true"
              className={`h-1.5 w-1.5 rounded-full ${isReplay ? 'bg-amber-400' : 'bg-emerald-400'}`}
            />
            <span>
              {t(
                isReplay
                  ? 'cameraSource.livePreview.replayBadge'
                  : 'cameraSource.livePreview.liveBadge',
              )}
            </span>
            {clockLabel && (
              <span className="font-mono text-[11px] font-normal text-slate-300 tabular-nums">
                {clockLabel}
              </span>
            )}
          </figcaption>
        </div>
      </figure>
    );
  }

  if (preview.isLoading || preview.status === 'CONNECTING') {
    return (
      <div
        role="status"
        data-testid="camera-source-live-preview"
        data-live-preview-status="CONNECTING"
        className="overflow-hidden rounded-lg border border-slate-200 bg-slate-950 text-white"
      >
        {fallbackFrame ? (
          <div className="relative aspect-video max-h-64 w-full bg-slate-950">
            <img
              src={fallbackFrame.imageDataUrl}
              alt={t('cameraSource.livePreview.fallbackAlt', { camera: cameraName })}
              width={fallbackFrame.width}
              height={fallbackFrame.height}
              className="h-full w-full object-contain opacity-80"
            />
            <span className="absolute top-2 left-2 inline-flex items-center gap-1.5 rounded-full bg-slate-950/85 px-2.5 py-0.5 text-[11px] font-semibold text-slate-100">
              <span aria-hidden="true" className="h-1.5 w-1.5 animate-pulse rounded-full bg-teal-400" />
              {t('cameraSource.livePreview.connecting')}
            </span>
          </div>
        ) : (
          <div className="flex items-center gap-2 px-3 py-2.5 text-xs text-slate-200">
            <span aria-hidden="true" className="h-2 w-2 animate-pulse rounded-full bg-teal-400" />
            <span>{t('cameraSource.livePreview.connecting')}</span>
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      role="status"
      data-testid="camera-source-live-preview"
      data-live-preview-status="UNAVAILABLE"
      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-700"
    >
      <span>{t('cameraSource.livePreview.unavailable')}</span>
      {preview.errorStatus !== 404 && preview.errorStatus !== 429 && (
        <button
          type="button"
          onClick={preview.retry}
          className="inline-flex min-h-11 sm:min-h-8 cursor-pointer items-center justify-center rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-semibold text-slate-800 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-slate-900"
        >
          {t('cameraSource.livePreview.retry')}
        </button>
      )}
    </div>
  );
}
