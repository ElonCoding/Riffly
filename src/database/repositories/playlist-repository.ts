import type { PrismaClient } from '@prisma/client';
import type { Track } from '../../audio/types.js';
import { getPrismaClient } from '../client.js';

export interface SavedPlaylistSummary {
  readonly id: string;
  readonly name: string;
  readonly trackCount: number;
  readonly updatedAt: Date;
}

export class PlaylistRepository {
  private readonly prisma: PrismaClient;

  constructor(prisma?: PrismaClient) {
    this.prisma = prisma ?? getPrismaClient();
  }

  async savePlaylist(userId: string, name: string, tracks: readonly Track[]): Promise<string> {
    const cleanName = name.trim().slice(0, 60);
    if (!cleanName) {
      throw new Error('Playlist name cannot be empty.');
    }

    const existing = await this.prisma.savedPlaylist.findUnique({
      where: { userId_name: { userId, name: cleanName } },
    });

    if (existing) {
      await this.prisma.savedPlaylistTrack.deleteMany({
        where: { playlistId: existing.id },
      });
      await this.prisma.savedPlaylistTrack.createMany({
        data: tracks.slice(0, 100).map((t, index) => ({
          playlistId: existing.id,
          position: index,
          title: t.title,
          author: t.author,
          uri: t.uri ?? t.encoded,
          identifier: t.identifier,
          lengthMs: Math.max(0, Math.floor(t.lengthMs)),
          artworkUrl: t.artworkUrl ?? null,
        })),
      });
      return existing.id;
    }

    const created = await this.prisma.savedPlaylist.create({
      data: {
        userId,
        name: cleanName,
        tracks: {
          create: tracks.slice(0, 100).map((t, index) => ({
            position: index,
            title: t.title,
            author: t.author,
            uri: t.uri ?? t.encoded,
            identifier: t.identifier,
            lengthMs: Math.max(0, Math.floor(t.lengthMs)),
            artworkUrl: t.artworkUrl ?? null,
          })),
        },
      },
    });

    return created.id;
  }

  async loadPlaylist(userId: string, name: string): Promise<Track[] | null> {
    const playlist = await this.prisma.savedPlaylist.findUnique({
      where: { userId_name: { userId, name: name.trim() } },
      include: { tracks: { orderBy: { position: 'asc' } } },
    });

    if (!playlist) {
      return null;
    }

    return playlist.tracks.map((t) => ({
      encoded: t.uri,
      title: t.title,
      author: t.author,
      lengthMs: t.lengthMs,
      identifier: t.identifier,
      isSeekable: true,
      isStream: false,
      uri: t.uri,
      ...(t.artworkUrl ? { artworkUrl: t.artworkUrl } : {}),
    }));
  }

  async listPlaylists(userId: string): Promise<SavedPlaylistSummary[]> {
    const playlists = await this.prisma.savedPlaylist.findMany({
      where: { userId },
      include: { _count: { select: { tracks: true } } },
      orderBy: { updatedAt: 'desc' },
    });

    return playlists.map((p) => ({
      id: p.id,
      name: p.name,
      trackCount: p._count.tracks,
      updatedAt: p.updatedAt,
    }));
  }

  async deletePlaylist(userId: string, name: string): Promise<boolean> {
    const res = await this.prisma.savedPlaylist.deleteMany({
      where: { userId, name: name.trim() },
    });
    return res.count > 0;
  }

  async addFavorite(userId: string, track: Track): Promise<void> {
    await this.prisma.favoriteTrack.upsert({
      where: { userId_identifier: { userId, identifier: track.identifier } },
      update: {
        title: track.title,
        author: track.author,
        uri: track.uri ?? track.encoded,
        lengthMs: Math.max(0, Math.floor(track.lengthMs)),
        artworkUrl: track.artworkUrl ?? null,
      },
      create: {
        userId,
        identifier: track.identifier,
        title: track.title,
        author: track.author,
        uri: track.uri ?? track.encoded,
        lengthMs: Math.max(0, Math.floor(track.lengthMs)),
        artworkUrl: track.artworkUrl ?? null,
      },
    });
  }

  async listFavorites(userId: string, limit = 25): Promise<Track[]> {
    const rows = await this.prisma.favoriteTrack.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      take: limit,
    });

    return rows.map((r) => ({
      encoded: r.uri,
      title: r.title,
      author: r.author,
      lengthMs: r.lengthMs,
      identifier: r.identifier,
      isSeekable: true,
      isStream: false,
      uri: r.uri,
      ...(r.artworkUrl ? { artworkUrl: r.artworkUrl } : {}),
    }));
  }
}
