import { describe, expect, it, vi } from 'vitest';
import { PermissionFlagsBits, type GuildMember } from 'discord.js';
import { DjAndVoteService } from '../../src/modules/music/dj-service.js';
import { cleanTrackQueryForLyrics, fetchLyrics } from '../../src/modules/music/lyrics-service.js';

function makeMember(opts: { admin?: boolean; manageGuild?: boolean; roles?: string[] }): GuildMember {
  const roleSet = new Set(opts.roles ?? []);
  return {
    permissions: {
      has: (flag: bigint) => {
        if (flag === PermissionFlagsBits.Administrator) return Boolean(opts.admin);
        if (flag === PermissionFlagsBits.ManageGuild) return Boolean(opts.manageGuild);
        return false;
      },
    },
    roles: {
      cache: {
        has: (id: string) => roleSet.has(id),
      },
    },
  } as unknown as GuildMember;
}

describe('DjAndVoteService', () => {
  it('grants DJ permission to admins, DJ role holders, or solo listeners', () => {
    const svc = new DjAndVoteService();
    svc.setDjRole('g1', 'role-dj');

    expect(svc.hasDjPermission('g1', makeMember({ admin: true }), 5)).toBe(true);
    expect(svc.hasDjPermission('g1', makeMember({ roles: ['role-dj'] }), 5)).toBe(true);
    expect(svc.hasDjPermission('g1', makeMember({}), 1)).toBe(true);
    expect(svc.hasDjPermission('g1', makeMember({}), 3)).toBe(false);
  });

  it('tracks unique skip votes and calculates majority threshold', () => {
    const svc = new DjAndVoteService();
    const v1 = svc.addSkipVote('g1', 'u1', 3);
    expect(v1).toEqual({ votes: 1, required: 2, passed: false, alreadyVoted: false });

    const v1Dup = svc.addSkipVote('g1', 'u1', 3);
    expect(v1Dup).toEqual({ votes: 1, required: 2, passed: false, alreadyVoted: true });

    const v2 = svc.addSkipVote('g1', 'u2', 3);
    expect(v2).toEqual({ votes: 2, required: 2, passed: true, alreadyVoted: false });

    svc.clearVotes('g1');
    const vAfter = svc.addSkipVote('g1', 'u3', 3);
    expect(vAfter.votes).toBe(1);
  });
});

describe('LyricsService', () => {
  it('cleans YouTube noise tags from track titles', () => {
    expect(cleanTrackQueryForLyrics('Daft Punk - Get Lucky (Official Audio) [Lyrics]')).toBe(
      'Daft Punk - Get Lucky',
    );
  });

  it('fetches and parses lyrics from LRCLIB API', async () => {
    const mockFetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify([
          {
            trackName: 'Get Lucky',
            artistName: 'Daft Punk',
            plainLyrics: 'Like the legend of the phoenix...',
          },
        ]),
        { status: 200 },
      ),
    );

    const res = await fetchLyrics('Daft Punk - Get Lucky (Official Video)', mockFetch);
    expect(res?.title).toBe('Get Lucky');
    expect(res?.artist).toBe('Daft Punk');
    expect(res?.plainLyrics).toContain('legend of the phoenix');
  });
});
