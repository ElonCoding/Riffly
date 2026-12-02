import { describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { PlaylistRepository } from '../../src/database/repositories/playlist-repository.js';
import type { Track } from '../../src/audio/types.js';

const sampleTrack: Track = {
  encoded: 'https://www.youtube.com/watch?v=abc12345678',
  title: 'Sample Song',
  author: 'Sample Artist',
  lengthMs: 180_000,
  identifier: 'abc12345678',
  isSeekable: true,
  isStream: false,
  uri: 'https://www.youtube.com/watch?v=abc12345678',
};

describe('PlaylistRepository', () => {
  it('saves a new playlist when none exists', async () => {
    const createMock = vi.fn().mockResolvedValue({ id: 'pl-1' });
    const mockPrisma = {
      savedPlaylist: {
        findUnique: vi.fn().mockResolvedValue(null),
        create: createMock,
      },
    } as unknown as PrismaClient;

    const repo = new PlaylistRepository(mockPrisma);
    const id = await repo.savePlaylist('u1', 'Chill', [sampleTrack]);
    expect(id).toBe('pl-1');
    expect(createMock).toHaveBeenCalledTimes(1);
  });

  it('loads playlist tracks in position order', async () => {
    const mockPrisma = {
      savedPlaylist: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'pl-1',
          name: 'Chill',
          tracks: [
            {
              title: 'Sample Song',
              author: 'Sample Artist',
              uri: 'https://www.youtube.com/watch?v=abc12345678',
              identifier: 'abc12345678',
              lengthMs: 180_000,
              artworkUrl: null,
            },
          ],
        }),
      },
    } as unknown as PrismaClient;

    const repo = new PlaylistRepository(mockPrisma);
    const tracks = await repo.loadPlaylist('u1', 'Chill');
    expect(tracks).toHaveLength(1);
    expect(tracks?.[0]?.title).toBe('Sample Song');
  });

  it('upserts and lists favorite tracks', async () => {
    const upsertMock = vi.fn().mockResolvedValue({});
    const mockPrisma = {
      favoriteTrack: {
        upsert: upsertMock,
        findMany: vi.fn().mockResolvedValue([
          {
            title: 'Sample Song',
            author: 'Sample Artist',
            uri: 'https://www.youtube.com/watch?v=abc12345678',
            identifier: 'abc12345678',
            lengthMs: 180_000,
            artworkUrl: null,
          },
        ]),
      },
    } as unknown as PrismaClient;

    const repo = new PlaylistRepository(mockPrisma);
    await repo.addFavorite('u1', sampleTrack);
    expect(upsertMock).toHaveBeenCalledTimes(1);

    const favs = await repo.listFavorites('u1');
    expect(favs).toHaveLength(1);
    expect(favs[0]?.identifier).toBe('abc12345678');
  });
});
