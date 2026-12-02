export interface LyricsResult {
  readonly title: string;
  readonly artist: string;
  readonly plainLyrics: string;
  readonly syncedLyrics?: string | undefined;
  readonly source: 'lrclib';
}

/**
 * Strips common YouTube noise tags like "(Official Video)", "[Lyrics]", etc.
 */
export function cleanTrackQueryForLyrics(raw: string): string {
  return raw
    .replace(/\([^)]*(?:official|video|audio|lyric|lyrics|hd|4k|visualizer|remaster)[^)]*\)/gi, '')
    .replace(/\[[^\]]*(?:official|video|audio|lyric|lyrics|hd|4k|visualizer|remaster)[^\]]*\]/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Fetches track lyrics from the public LRCLIB API (no API key required).
 */
export async function fetchLyrics(
  query: string,
  fetcher: typeof fetch = fetch,
): Promise<LyricsResult | null> {
  const cleaned = cleanTrackQueryForLyrics(query);
  if (!cleaned) return null;

  const url = `https://lrclib.net/api/search?q=${encodeURIComponent(cleaned)}`;
  const res = await fetcher(url, {
    headers: { 'User-Agent': 'Riffly-Discord-Bot/2.0' },
    signal: AbortSignal.timeout(8_000),
  });

  if (!res.ok) {
    return null;
  }

  const items = (await res.json()) as Array<{
    trackName?: string;
    artistName?: string;
    plainLyrics?: string;
    syncedLyrics?: string;
  }>;

  if (!Array.isArray(items) || items.length === 0) {
    return null;
  }

  const match = items.find((i) => i.plainLyrics && i.plainLyrics.trim().length > 0) ?? items[0];
  if (!match?.plainLyrics) {
    return null;
  }

  return {
    title: match.trackName ?? cleaned,
    artist: match.artistName ?? 'Unknown Artist',
    plainLyrics: match.plainLyrics.trim(),
    ...(match.syncedLyrics ? { syncedLyrics: match.syncedLyrics } : {}),
    source: 'lrclib',
  };
}
