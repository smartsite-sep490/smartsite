import { describe, expect, it } from 'vitest';
import { isValidRtspEndpoint } from './rtspEndpoint';

describe('RTSP endpoint input', () => {
  it.each([
    'rtsp://192.0.2.1:554/stream1',
    'rtsp://192.0.2.2:8554/Streaming/Channels/101?transportmode=unicast',
    'rtsps://[2001:db8::1]:322/channel/2',
  ])('accepts an independent camera URL %s', (url) => {
    expect(isValidRtspEndpoint(url)).toBe(true);
  });
  it.each([
    'http://192.0.2.1/stream',
    'rtsp://192.0.2.1',
    'rtsp://user:pass@192.0.2.1/stream',
    'rtsp://192.0.2.1:70000/stream',
    'rtsp://192.0.2.1:0/stream',
    'rtsp://192.0.2.999/stream',
    'rtsp://camera.example/stream',
    'rtsp://192.0.2.1/stream#fragment',
    'rtsp://192.0.2.1/a b',
  ])('rejects input the current AI boundary cannot use %s', (url) => {
    expect(isValidRtspEndpoint(url)).toBe(false);
  });
});
