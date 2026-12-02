import { describe, expect, it, vi } from 'vitest';
import { NativeProvider } from '../../src/provider/native-provider.js';

describe('NativeProvider (youtubei.js + ytdl-core)', () => {
  it('resolves YouTube search tracks via youtubei.js primary client', async () => {
    const provider = new NativeProvider();
    vi.spyOn(provider as unknown as { getInnertube: () => Promise<unknown> }, 'getInnertube').mockResolvedValue({
      search: vi.fn().mockResolvedValue({
        videos: [
          {
            id: 'dQw4w9WgXcQ',
            title: { text: 'Never Gonna Give You Up' },
            author: { name: 'Rick Astley' },
            duration: { seconds: 213 },
            thumbnails: [{ url: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg' }],
            is_live: false,
          },
        ],
      }),
    });

    const tracks = await provider.searchTracks('rick astley', 1);
    expect(tracks).toHaveLength(1);
    expect(tracks[0]?.title).toBe('Never Gonna Give You Up');
    expect(tracks[0]?.uri).toBe('https://www.youtube.com/watch?v=dQw4w9WgXcQ');
    expect(tracks[0]?.lengthMs).toBe(213_000);
  });

  it('resolves YouTube playlist via youtubei.js getPlaylist', async () => {
    const provider = new NativeProvider();
    vi.spyOn(provider as unknown as { getInnertube: () => Promise<unknown> }, 'getInnertube').mockResolvedValue({
      getPlaylist: vi.fn().mockResolvedValue({
        info: { title: 'Chill Mix' },
        videos: [
          {
            id: 'abc12345678',
            title: { text: 'Track One' },
            author: { name: 'Artist A' },
            duration: { seconds: 120 },
          },
          {
            id: 'def12345678',
            title: { text: 'Track Two' },
            author: { name: 'Artist B' },
            duration: { seconds: 150 },
          },
        ],
      }),
    });

    const playlist = await provider.resolvePlaylistUrl(
      new URL('https://www.youtube.com/playlist?list=PL12345'),
      1,
    );
    expect(playlist.title).toBe('Chill Mix');
    expect(playlist.tracks).toHaveLength(1);
    expect(playlist.skipped).toBe(1);
  });

  it('falls back to ytsearch: rather than raw Spotify HTML URL when YouTube search fails', async () => {
    const provider = new NativeProvider();
    vi.spyOn(provider, 'searchTracks').mockResolvedValue([]);
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ title: 'Midnight City', thumbnail_url: 'https://img.example/1.jpg' }), {
        status: 200,
      }),
    );

    const track = await provider.resolveTrackUrl(new URL('https://open.spotify.com/track/123456'));
    expect(track.uri).toMatch(/^ytsearch:/);
    expect(track.uri).not.toContain('open.spotify.com');

    fetchSpy.mockRestore();
  });
});
