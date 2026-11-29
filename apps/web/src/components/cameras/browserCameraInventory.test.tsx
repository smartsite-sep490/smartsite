// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useBrowserCameraUplink } from './useBrowserCameraUplink';

const originalMediaDevices = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');

afterEach(() => {
  cleanup();
  if (originalMediaDevices) {
    Object.defineProperty(navigator, 'mediaDevices', originalMediaDevices);
  } else {
    Reflect.deleteProperty(navigator, 'mediaDevices');
  }
});

it('lists local cameras before capture and refreshes attached devices without opening media', async () => {
  const events = new EventTarget();
  const getUserMedia = vi.fn();
  const enumerateDevices = vi.fn().mockResolvedValue([
    { kind: 'videoinput', deviceId: 'laptop', label: 'Laptop camera' },
    { kind: 'videoinput', deviceId: 'usb', label: 'USB camera' },
  ]);
  const remove = vi.spyOn(events, 'removeEventListener');
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      getUserMedia,
      enumerateDevices,
      addEventListener: events.addEventListener.bind(events),
      removeEventListener: events.removeEventListener.bind(events),
    },
  });
  const { result, unmount } = renderHook(() =>
    useBrowserCameraUplink({
      apiUrl: 'https://api.example.test',
      token: 'synthetic-token',
      siteId: 'site-a',
      cameraId: 'camera-a',
      supported: true,
      canWrite: true,
      cameraInactive: false,
      onRevoked: vi.fn(),
    }),
  );
  await waitFor(() =>
    expect(result.current.devices.map((device) => device.deviceId)).toEqual(['laptop', 'usb']),
  );
  expect(getUserMedia).not.toHaveBeenCalled();
  enumerateDevices.mockResolvedValue([
    { kind: 'videoinput', deviceId: 'laptop', label: 'Laptop camera' },
  ]);
  act(() => events.dispatchEvent(new Event('devicechange')));
  await waitFor(() =>
    expect(result.current.devices.map((device) => device.deviceId)).toEqual(['laptop']),
  );
  expect(getUserMedia).not.toHaveBeenCalled();
  let finishEarlier: ((value: unknown[]) => void) | undefined;
  enumerateDevices.mockReturnValueOnce(
    new Promise((resolve) => {
      finishEarlier = resolve;
    }),
  );
  act(() => events.dispatchEvent(new Event('devicechange')));
  enumerateDevices.mockResolvedValue([
    { kind: 'videoinput', deviceId: 'replacement', label: 'Replacement camera' },
  ]);
  act(() => events.dispatchEvent(new Event('devicechange')));
  await waitFor(() => expect(result.current.devices[0]?.deviceId).toBe('replacement'));
  await act(async () => {
    finishEarlier?.([]);
  });
  expect(result.current.devices[0]?.deviceId).toBe('replacement');
  unmount();
  expect(remove).toHaveBeenCalledWith('devicechange', expect.any(Function));
});
