import { useLayoutEffect, useRef } from 'react';

export interface LocalBrowserMediaPreviewProps {
  stream: MediaStream | null;
  ariaLabel: string;
  className?: string;
}

/**
 * Renders the capturing browser's own live MediaStream directly on <video srcObject>
 * without round-tripping pixels through PostgreSQL or pasting stale moving AI boxes.
 *
 * Strictly clears srcObject synchronously on stream change, stop, scope change, or unmount.
 * Remote viewers must never use this component; they consume the authenticated Backend stream.
 */
export function LocalBrowserMediaPreview({
  stream,
  ariaLabel,
  className = 'h-full w-full object-contain',
}: LocalBrowserMediaPreviewProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);

  useLayoutEffect(() => {
    const element = videoRef.current;
    if (!element) return;
    if (!stream) {
      element.srcObject = null;
      return;
    }
    element.srcObject = stream;
    const playResult = element.play?.();
    if (playResult && typeof playResult.catch === 'function') {
      void playResult.catch(() => undefined);
    }
    return () => {
      element.srcObject = null;
    };
  }, [stream]);

  return (
    <div className="relative flex h-full w-full items-center justify-center overflow-hidden">
      <video
        ref={videoRef}
        data-testid="local-browser-camera-video"
        aria-label={ariaLabel}
        autoPlay
        muted
        playsInline
        className={className}
      />
    </div>
  );
}
