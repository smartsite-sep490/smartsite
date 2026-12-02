import { useCallback, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { registerFeatureCatalog } from '../../i18n/feature-catalog-registry';
import { SAFETY_NAMESPACE } from '../../i18n/runtime';
import {
  useBrowserCameraUplink,
  type BrowserCameraUplinkController,
} from './useBrowserCameraUplink';
import {
  BrowserCaptureContext,
  sameBrowserCaptureCamera,
  type BrowserCaptureTarget,
} from './useSessionBrowserCameraUplink';

registerFeatureCatalog({
  en: {
    'cameraCapture.ongoing': 'Browser camera → {{camera}} · {{count}} frames uploaded',
    'cameraCapture.stop': 'Stop browser camera',
    'cameraCapture.otherCamera':
      'Stop the ongoing browser capture before selecting another camera.',
  },
  vi: {
    'cameraCapture.ongoing': 'Camera trình duyệt → {{camera}} · đã gửi {{count}} khung hình',
    'cameraCapture.stop': 'Dừng camera trình duyệt',
    'cameraCapture.otherCamera': 'Dừng phiên camera đang chạy trước khi chọn camera khác.',
  },
});

/** Owns local media only. Backend status and authorization remain authoritative. */
export function BrowserCameraCaptureProvider({
  apiUrl,
  token,
  authorizedSiteIds,
  onRevoked,
  children,
}: {
  apiUrl: string;
  token: string;
  authorizedSiteIds: readonly string[];
  onRevoked: () => void;
  children: ReactNode;
}) {
  const { t } = useTranslation(SAFETY_NAMESPACE);
  const [target, setTarget] = useState<BrowserCaptureTarget | null>(null);
  const busyRef = useRef(false);
  const controller = useBrowserCameraUplink({
    apiUrl,
    token,
    siteId: target?.siteId ?? '',
    cameraId: target?.cameraId ?? '',
    supported: target?.supported ?? false,
    canWrite: Boolean(target?.canWrite && authorizedSiteIds.includes(target.siteId)),
    cameraInactive: target?.cameraInactive ?? true,
    onRevoked,
    client: target?.client,
    frameEncoder: target?.frameEncoder,
  });
  const busy = ['starting', 'uploading', 'stopping'].includes(controller.phase);
  const { phase, framesUploaded, stop, videoRef } = controller;
  const register = useCallback(
    (next: BrowserCaptureTarget) => {
      setTarget((current) => {
        if (busy && !sameBrowserCaptureCamera(current, next)) return current;
        if (
          current &&
          sameBrowserCaptureCamera(current, next) &&
          current.supported === next.supported &&
          current.canWrite === next.canWrite &&
          current.cameraInactive === next.cameraInactive &&
          current.cameraName === next.cameraName &&
          current.client === next.client &&
          current.frameEncoder === next.frameEncoder
        )
          return current;
        // Retain no route-owned callbacks after the setup panel unmounts.
        return { ...next, onRevoked: () => {} };
      });
    },
    [busy],
  );
  const sharedController: BrowserCameraUplinkController = {
    ...controller,
    transportOwned: true,
    start: async () => {
      if (busy || busyRef.current) return;
      busyRef.current = true;
      try {
        await controller.start();
      } finally {
        busyRef.current = false;
      }
    },
  };
  return (
    <BrowserCaptureContext.Provider
      value={{ target, controller: sharedController, register, busy }}
    >
      <video
        ref={videoRef}
        autoPlay
        muted
        playsInline
        aria-hidden="true"
        className="sr-only"
        width={640}
        height={480}
      />
      {busy && (
        <div
          role="status"
          data-testid="browser-capture-ongoing"
          className="sticky top-0 z-40 flex flex-wrap items-center justify-between gap-2 border-b border-teal-200 bg-teal-50 px-4 py-2 text-sm text-teal-950"
        >
          <span>
            {t('cameraCapture.ongoing', { camera: target?.cameraName, count: framesUploaded })}
          </span>
          <button
            type="button"
            className="rounded border border-teal-700 px-3 py-1 focus-visible:outline-2"
            onClick={() => void stop('USER_STOPPED')}
            disabled={phase === 'stopping'}
          >
            {t('cameraCapture.stop')}
          </button>
        </div>
      )}
      {children}
    </BrowserCaptureContext.Provider>
  );
}
