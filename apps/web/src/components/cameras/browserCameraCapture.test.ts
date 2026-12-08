import { describe, expect, it, vi } from 'vitest';
import {
  acquireBrowserCameraStream,
  BrowserCameraCaptureError,
  computeBoundedDimensions,
  encodeVideoFrameToJpeg,
  releaseBrowserCameraStream,
} from './browserCameraCapture';

function makeJpegBytes(size: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(new ArrayBuffer(size));
  bytes[0] = 0xff;
  bytes[1] = 0xd8;
  bytes[2] = 0xff;
  bytes[3] = 0xe0;
  return bytes;
}

describe('browserCameraCapture', () => {
  it('computes aspect-preserving bounded dimensions within [64, max] limits', () => {
    expect(computeBoundedDimensions(1920, 1080, 640, 480)).toEqual({ width: 640, height: 360 });
    expect(computeBoundedDimensions(640, 480, 640, 480)).toEqual({ width: 640, height: 480 });
    expect(computeBoundedDimensions(480, 960, 640, 480)).toEqual({ width: 240, height: 480 });
    expect(computeBoundedDimensions(1000, 1400, 640, 480)).toEqual({ width: 343, height: 480 });
    expect(computeBoundedDimensions(40, 40, 640, 480)).toEqual({ width: 64, height: 64 });
  });

  it('requests native aspect ratio without landscape ideal dimensions or exact resizeMode locks', async () => {
    const fakeStream = { getTracks: () => [] } as unknown as MediaStream;
    const defaultGetUserMedia = vi.fn().mockResolvedValue(fakeStream);

    const streamDefault = await acquireBrowserCameraStream({
      maxWidth: 640,
      maxHeight: 480,
      mediaDevices: {
        getUserMedia: defaultGetUserMedia,
        enumerateDevices: vi.fn(),
        getSupportedConstraints: vi.fn(() => ({
          resizeMode: true,
          deviceId: true,
          facingMode: true,
        })),
      } as unknown as MediaDevices,
    });

    expect(streamDefault).toBe(fakeStream);
    expect(defaultGetUserMedia).toHaveBeenCalledTimes(1);
    expect(defaultGetUserMedia).toHaveBeenCalledWith({
      video: {
        facingMode: 'user',
        resizeMode: 'none',
      },
      audio: false,
    });

    const selectedDeviceGetUserMedia = vi.fn().mockResolvedValue(fakeStream);
    await acquireBrowserCameraStream({
      deviceId: 'cam-portrait-1',
      maxWidth: 640,
      maxHeight: 480,
      mediaDevices: {
        getUserMedia: selectedDeviceGetUserMedia,
        enumerateDevices: vi.fn(),
        getSupportedConstraints: vi.fn(() => ({ resizeMode: true })),
      } as unknown as MediaDevices,
    });

    expect(selectedDeviceGetUserMedia).toHaveBeenCalledTimes(1);
    expect(selectedDeviceGetUserMedia).toHaveBeenCalledWith({
      video: {
        deviceId: { exact: 'cam-portrait-1' },
        resizeMode: 'none',
      },
      audio: false,
    });

    const unsupportedGetUserMedia = vi.fn().mockResolvedValue(fakeStream);
    await acquireBrowserCameraStream({
      deviceId: 'cam-landscape-1',
      maxWidth: 640,
      maxHeight: 480,
      mediaDevices: {
        getUserMedia: unsupportedGetUserMedia,
        enumerateDevices: vi.fn(),
        getSupportedConstraints: vi.fn(() => ({ resizeMode: false })),
      } as unknown as MediaDevices,
    });

    expect(unsupportedGetUserMedia).toHaveBeenCalledTimes(1);
    expect(unsupportedGetUserMedia).toHaveBeenCalledWith({
      video: {
        deviceId: { exact: 'cam-landscape-1' },
      },
      audio: false,
    });

    const absentSupportedGetUserMedia = vi.fn().mockResolvedValue(fakeStream);
    await acquireBrowserCameraStream({
      maxWidth: 640,
      maxHeight: 480,
      mediaDevices: {
        getUserMedia: absentSupportedGetUserMedia,
        enumerateDevices: vi.fn(),
      } as unknown as MediaDevices,
    });

    expect(absentSupportedGetUserMedia).toHaveBeenCalledTimes(1);
    expect(absentSupportedGetUserMedia).toHaveBeenCalledWith({
      video: {
        facingMode: 'user',
      },
      audio: false,
    });

    const throwingSupportedGetUserMedia = vi.fn().mockResolvedValue(fakeStream);
    await acquireBrowserCameraStream({
      maxWidth: 640,
      maxHeight: 480,
      mediaDevices: {
        getUserMedia: throwingSupportedGetUserMedia,
        enumerateDevices: vi.fn(),
        getSupportedConstraints: vi.fn(() => {
          throw new Error('unsupported check');
        }),
      } as unknown as MediaDevices,
    });

    expect(throwingSupportedGetUserMedia).toHaveBeenCalledTimes(1);
    expect(throwingSupportedGetUserMedia).toHaveBeenCalledWith({
      video: {
        facingMode: 'user',
      },
      audio: false,
    });
  });

  it('preserves portrait 1000x1400 aspect ratio when encoding to bounded JPEG', async () => {
    const drawImage = vi.fn();
    const fakeCanvas = {
      width: 0,
      height: 0,
      getContext: vi.fn(() => ({ drawImage })),
      toBlob: vi.fn((cb: BlobCallback) => {
        cb(new Blob([makeJpegBytes(32_000)], { type: 'image/jpeg' }));
      }),
    } as unknown as HTMLCanvasElement;
    const fakePortraitVideo = {
      readyState: 2,
      videoWidth: 1000,
      videoHeight: 1400,
    } as HTMLVideoElement;

    const encoded = await encodeVideoFrameToJpeg(fakePortraitVideo, {
      maxWidth: 640,
      maxHeight: 480,
      maxBytes: 130_000,
      canvas: fakeCanvas,
    });

    expect(encoded.width).toBe(343);
    expect(encoded.height).toBe(480);
    expect(drawImage).toHaveBeenCalledWith(fakePortraitVideo, 0, 0, 343, 480);
  });

  it('steps JPEG quality down to satisfy maxBytes and fails honestly with FRAME_TOO_LARGE when still oversized', async () => {
    const qualitiesTried: number[] = [];
    const fakeCtx = { drawImage: vi.fn() };
    const fakeCanvas = {
      width: 0,
      height: 0,
      getContext: vi.fn(() => fakeCtx),
      toBlob: vi.fn((cb: BlobCallback, _type?: string, quality?: number) => {
        qualitiesTried.push(quality ?? 1);
        const bytes = makeJpegBytes((quality ?? 1) > 0.7 ? 150_000 : 95_000);
        cb(new Blob([bytes], { type: 'image/jpeg' }));
      }),
    } as unknown as HTMLCanvasElement;
    const fakeVideo = {
      readyState: 2,
      videoWidth: 1280,
      videoHeight: 720,
    } as HTMLVideoElement;

    const encoded = await encodeVideoFrameToJpeg(fakeVideo, {
      maxWidth: 640,
      maxHeight: 480,
      maxBytes: 130_000,
      canvas: fakeCanvas,
    });

    expect(encoded.width).toBe(640);
    expect(encoded.height).toBe(360);
    expect(encoded.jpegBytes.byteLength).toBe(95_000);
    expect(qualitiesTried).toEqual([0.82, 0.68]);

    const alwaysHugeCanvas = {
      width: 0,
      height: 0,
      getContext: vi.fn(() => fakeCtx),
      toBlob: vi.fn((cb: BlobCallback) => {
        cb(new Blob([makeJpegBytes(200_000)], { type: 'image/jpeg' }));
      }),
    } as unknown as HTMLCanvasElement;

    await expect(
      encodeVideoFrameToJpeg(fakeVideo, {
        maxWidth: 640,
        maxHeight: 480,
        maxBytes: 130_000,
        canvas: alwaysHugeCanvas,
      }),
    ).rejects.toMatchObject({
      name: 'BrowserCameraCaptureError',
      code: 'FRAME_TOO_LARGE',
    });
  });

  it('classifies getUserMedia errors cleanly and stops every track on release', async () => {
    await expect(
      acquireBrowserCameraStream({
        maxWidth: 640,
        maxHeight: 480,
        mediaDevices: undefined,
      }),
    ).rejects.toSatisfy(
      (err: unknown) => err instanceof BrowserCameraCaptureError && err.code === 'UNSUPPORTED',
    );

    const deniedErr = Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' });
    const deniedGetUserMedia = vi.fn().mockRejectedValue(deniedErr);
    await expect(
      acquireBrowserCameraStream({
        maxWidth: 640,
        maxHeight: 480,
        mediaDevices: {
          getUserMedia: deniedGetUserMedia,
          enumerateDevices: vi.fn(),
        } as unknown as MediaDevices,
      }),
    ).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    expect(deniedGetUserMedia).toHaveBeenCalledTimes(1);

    for (const [errName, expectedCode] of [
      ['SecurityError', 'PERMISSION_DENIED'],
      ['NotFoundError', 'NOT_FOUND'],
      ['OverconstrainedError', 'NOT_FOUND'],
      ['NotReadableError', 'DEVICE_BUSY'],
    ] as const) {
      const err = Object.assign(new Error(errName), { name: errName });
      const getUserMedia = vi.fn().mockRejectedValue(err);
      await expect(
        acquireBrowserCameraStream({
          maxWidth: 640,
          maxHeight: 480,
          mediaDevices: {
            getUserMedia,
            enumerateDevices: vi.fn(),
            getSupportedConstraints: vi.fn(() => ({ resizeMode: true })),
          } as unknown as MediaDevices,
        }),
      ).rejects.toMatchObject({ code: expectedCode });
      expect(getUserMedia).toHaveBeenCalledTimes(1);
    }

    const stopTrack = vi.fn();
    const fakeStream = { getTracks: () => [{ stop: stopTrack }] } as unknown as MediaStream;
    const fakeVideo = { srcObject: fakeStream } as unknown as HTMLVideoElement;
    releaseBrowserCameraStream(fakeStream, fakeVideo);
    expect(stopTrack).toHaveBeenCalledTimes(1);
    expect(fakeVideo.srcObject).toBeNull();
  });
});
