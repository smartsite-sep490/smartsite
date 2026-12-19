import type { CameraMediaFrame } from '@smartsite/contracts/camera-preview';

export type CameraMediaImage = HTMLImageElement | ImageBitmap;
type ImageDimensions =
  Pick<HTMLImageElement, 'naturalWidth' | 'naturalHeight'> | Pick<ImageBitmap, 'width' | 'height'>;

export function mediaWidth(image: ImageDimensions) {
  return 'naturalWidth' in image ? image.naturalWidth : image.width;
}

export function mediaHeight(image: ImageDimensions) {
  return 'naturalHeight' in image ? image.naturalHeight : image.height;
}

export function releaseMediaImage(image?: CameraMediaImage) {
  if (image && 'close' in image) image.close();
}

// The client already validated JPEG type, base64 and payload size. One unique
// data URL per frame can accumulate in the browser's image resource cache.
export async function decodeMediaImage(frame: CameraMediaFrame): Promise<CameraMediaImage> {
  let image: CameraMediaImage;
  if (typeof createImageBitmap === 'function') {
    const prefix = 'data:image/jpeg;base64,';
    if (!frame.imageDataUrl.startsWith(prefix)) throw new Error('Invalid media frame format.');
    const encoded = frame.imageDataUrl.slice(prefix.length);
    const binary = atob(encoded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    image = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }));
  } else {
    image = new Image();
    image.src = frame.imageDataUrl;
    await image.decode();
  }
  const width = mediaWidth(image);
  const height = mediaHeight(image);
  if (width !== frame.width || height !== frame.height) {
    releaseMediaImage(image);
    throw new Error(
      `Decoded media image dimensions (${width}x${height}) do not match metadata (${frame.width}x${frame.height})`,
    );
  }
  return image;
}
