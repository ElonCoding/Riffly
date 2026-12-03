import { describe, expect, it } from 'vitest';
import {
  assertSafeStreamUrl,
  extractYouTubeVideoId,
  getFfmpegFilterArgs,
  isAllowedHost,
  isPrivateOrLoopbackHost,
  resolveFfmpegPath,
} from '../../src/audio/stream-utils.js';

describe('audio/stream-utils', () => {
  it('resolves an ffmpeg executable path', () => {
    const resolved = resolveFfmpegPath();
    expect(typeof resolved).toBe('string');
    expect(resolved.length).toBeGreaterThan(0);
  });

  it('blocks SSRF targets on private, loopback, and link-local hosts', () => {
    expect(isPrivateOrLoopbackHost('localhost')).toBe(true);
    expect(isPrivateOrLoopbackHost('127.0.0.1')).toBe(true);
    expect(isPrivateOrLoopbackHost('169.254.169.254')).toBe(true);
    expect(isPrivateOrLoopbackHost('10.0.0.5')).toBe(true);
    expect(isPrivateOrLoopbackHost('192.168.1.1')).toBe(true);
    expect(isPrivateOrLoopbackHost('172.16.0.1')).toBe(true);
    expect(isPrivateOrLoopbackHost('::1')).toBe(true);
    expect(isPrivateOrLoopbackHost('cdn.example.com')).toBe(false);

    expect(() => assertSafeStreamUrl('http://169.254.169.254/latest/meta-data')).toThrow(/Blocked/);
    expect(() => assertSafeStreamUrl('file:///etc/passwd')).toThrow(/Unsupported/);
    expect(assertSafeStreamUrl('https://cdn.example.com/audio.mp3').hostname).toBe('cdn.example.com');
  });

  it('builds FFmpeg filter args for all presets', () => {
    expect(getFfmpegFilterArgs('clear')).toEqual([]);
    expect(getFfmpegFilterArgs('bassboost')).toEqual(['-af', 'bass=g=8:f=110:w=0.6']);
    expect(getFfmpegFilterArgs('nightcore')[0]).toBe('-af');
    expect(getFfmpegFilterArgs('vaporwave')[0]).toBe('-af');
    expect(getFfmpegFilterArgs('8d')[0]).toBe('-af');
    expect(getFfmpegFilterArgs('tremolo')[0]).toBe('-af');
    expect(getFfmpegFilterArgs('karaoke')[0]).toBe('-af');
  });

  it('extracts YouTube video IDs from watch, youtu.be, and shorts URLs', () => {
    expect(extractYouTubeVideoId('https://www.youtube.com/watch?v=dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ');
    expect(extractYouTubeVideoId('https://youtu.be/dQw4w9WgXcQ?t=10')).toBe('dQw4w9WgXcQ');
    expect(extractYouTubeVideoId('https://www.youtube.com/shorts/dQw4w9WgXcQ')).toBe('dQw4w9WgXcQ');
    expect(extractYouTubeVideoId('https://open.spotify.com/track/123')).toBeNull();
    expect(extractYouTubeVideoId('https://evil-youtube.com/watch?v=dQw4w9WgXcQ')).toBeNull();
    expect(extractYouTubeVideoId('https://youtube.com.evil.com/watch?v=dQw4w9WgXcQ')).toBeNull();
  });

  it('validates allowed hostnames without substring bypasses', () => {
    expect(isAllowedHost('https://open.spotify.com/track/123', ['spotify.com'])).toBe(true);
    expect(isAllowedHost(new URL('https://music.youtube.com/watch?v=abc'), ['youtube.com'])).toBe(true);
    expect(isAllowedHost('https://youtube.com./watch?v=abc', ['youtube.com'])).toBe(true);
    expect(isAllowedHost('https://evil.com/?open.spotify.com', ['spotify.com'])).toBe(false);
    expect(isAllowedHost('https://spotify.com.evil.com/track/123', ['spotify.com'])).toBe(false);
    expect(isAllowedHost('https://evil-youtube.com/', ['youtube.com'])).toBe(false);
    expect(isAllowedHost('not-a-url', ['youtube.com'])).toBe(false);
  });
});
