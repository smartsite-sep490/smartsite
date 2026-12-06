import { createContext, useContext, useEffect } from 'react';
import {
  useBrowserCameraUplink,
  type BrowserCameraUplinkController,
  type UseBrowserCameraUplinkOptions,
} from './useBrowserCameraUplink';

export type BrowserCaptureTarget = UseBrowserCameraUplinkOptions & { cameraName: string };
export const BrowserCaptureContext = createContext<{
  target: BrowserCaptureTarget | null;
  controller: BrowserCameraUplinkController;
  register: (target: BrowserCaptureTarget) => void;
  busy: boolean;
  statusPollingActive?: boolean;
} | null>(null);
export const sameBrowserCaptureCamera = (
  a: BrowserCaptureTarget | null,
  b: UseBrowserCameraUplinkOptions,
) => a?.apiUrl === b.apiUrl && a.siteId === b.siteId && a.cameraId === b.cameraId;

export function useSessionBrowserCameraUplink(
  options: BrowserCaptureTarget,
  policyKnown = true,
): BrowserCameraUplinkController {
  const shared = useContext(BrowserCaptureContext);
  const standalone = useBrowserCameraUplink({
    ...options,
    supported: !shared && options.supported,
    canWrite: !shared && options.canWrite,
  });
  const register = shared?.register;
  const {
    apiUrl,
    token,
    siteId,
    cameraId,
    cameraName,
    supported,
    canWrite,
    cameraInactive,
    client,
    frameEncoder,
  } = options;
  useEffect(() => {
    if (policyKnown)
      register?.({
        apiUrl,
        token,
        siteId,
        cameraId,
        cameraName,
        supported,
        canWrite,
        cameraInactive,
        client,
        frameEncoder,
        onRevoked: () => {},
      });
  }, [
    register,
    policyKnown,
    apiUrl,
    token,
    siteId,
    cameraId,
    cameraName,
    supported,
    canWrite,
    cameraInactive,
    client,
    frameEncoder,
  ]);
  if (!shared) return standalone;
  if (sameBrowserCaptureCamera(shared.target, options)) return shared.controller;
  return { ...standalone, blockedByActiveCapture: true };
}
