import { createRequire } from 'node:module';
import net from 'node:net';
import type { AudioFilterPreset } from './types.js';

const require = createRequire(import.meta.url);

/**
 * Ensures `process.env.FFMPEG_PATH` is populated from `ffmpeg-static` if not already set,
 * so `prism-media` and `spawn` reliably locate FFmpeg on Windows, macOS, Linux, and Docker.
 */
export function resolveFfmpegPath(): string {
  if (process.env.FFMPEG_PATH && process.env.FFMPEG_PATH.trim().length > 0) {
    return process.env.FFMPEG_PATH.trim();
  }

  try {
    const staticPath = require('ffmpeg-static') as string | null;
    if (typeof staticPath === 'string' && staticPath.length > 0) {
      process.env.FFMPEG_PATH = staticPath;
      return staticPath;
    }
  } catch {
    // Fall back to system PATH `ffmpeg`
  }

  return 'ffmpeg';
}

/**
 * Returns true if an IPv4/IPv6 literal or hostname targets loopback, private, or link-local ranges.
 */
export function isPrivateOrLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    lower === 'localhost' ||
    lower === 'ip6-localhost' ||
    lower === '::1' ||
    lower === '::' ||
    lower.endsWith('.local') ||
    lower.endsWith('.internal')
  ) {
    return true;
  }

  const ipVersion = net.isIP(lower);
  if (ipVersion === 4) {
    const parts = lower.split('.').map((p) => Number.parseInt(p, 10));
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
    const [a, b] = parts as [number, number, number, number];
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true; // Link-local / cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT
    return false;
  }

  if (ipVersion === 6) {
    if (lower === '::1' || lower === '::') return true;
    if (lower.startsWith('fe80:') || lower.startsWith('fc') || lower.startsWith('fd')) {
      return true;
    }
    if (lower.startsWith('::ffff:')) {
      return isPrivateOrLoopbackHost(lower.slice(7));
    }
  }

  return false;
}

/**
 * Validates that a direct stream URL is safe to fetch (HTTP/HTTPS, non-private host).
 */
export function assertSafeStreamUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Invalid stream URL.');
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error(`Unsupported stream protocol: ${parsed.protocol}`);
  }

  if (isPrivateOrLoopbackHost(parsed.hostname)) {
    throw new Error(`Blocked stream fetch to private or loopback host: ${parsed.hostname}`);
  }

  return parsed;
}

/**
 * Maps a Riffly DSP filter preset to an FFmpeg `-af` filtergraph string.
 */
export function getFfmpegFilterArgs(preset: AudioFilterPreset): string[] {
  switch (preset) {
    case 'bassboost':
      return ['-af', 'bass=g=8:f=110:w=0.6'];
    case 'nightcore':
      return ['-af', 'asetrate=48000*1.25,aresample=48000,atempo=1.0'];
    case 'vaporwave':
      return ['-af', 'asetrate=48000*0.82,aresample=48000,atempo=1.0'];
    case '8d':
      return ['-af', 'apulsator=hz=0.18'];
    case 'tremolo':
      return ['-af', 'tremolo=f=4.0:d=0.6'];
    case 'karaoke':
      return ['-af', 'stereotools=mlev=0.03'];
    case 'clear':
    default:
      return [];
  }
}

/**
 * Checks whether a URL has a hostname matching one of the allowed domains
 * (exact match or subdomain). Returns false for malformed URLs.
 */
export function isAllowedHost(urlOrStr: URL | string, allowedDomains: readonly string[]): boolean {
  let rawHost: string;
  if (urlOrStr instanceof URL) {
    rawHost = urlOrStr.hostname;
  } else {
    try {
      rawHost = new URL(urlOrStr).hostname;
    } catch {
      return false;
    }
  }

  const host = rawHost.toLowerCase().replace(/\.$/, '');
  if (!host) return false;

  return allowedDomains.some((domain) => host === domain || host.endsWith(`.${domain}`));
}

/**
 * Extracts a 11-character YouTube video ID from standard watch, short, or shorts URLs.
 */
export function extractYouTubeVideoId(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (isAllowedHost(parsed, ['youtu.be'])) {
      const id = parsed.pathname.slice(1).split('/')[0];
      return id && /^[a-zA-Z0-9_-]{11}$/.test(id) ? id : null;
    }
    if (isAllowedHost(parsed, ['youtube.com'])) {
      const v = parsed.searchParams.get('v');
      if (v && /^[a-zA-Z0-9_-]{11}$/.test(v)) return v;
      const shortsMatch = parsed.pathname.match(/^\/(?:shorts|embed|live)\/([a-zA-Z0-9_-]{11})/);
      if (shortsMatch?.[1]) return shortsMatch[1];
    }
  } catch {
    return null;
  }
  return null;
}
