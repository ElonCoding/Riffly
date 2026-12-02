import { PermissionFlagsBits, type GuildMember } from 'discord.js';

/**
 * Manages per-guild DJ role configuration and vote-skip state.
 */
export class DjAndVoteService {
  private readonly djRoles = new Map<string, string>();
  private readonly skipVotes = new Map<string, Set<string>>();

  setDjRole(guildId: string, roleId: string | null): void {
    if (roleId) {
      this.djRoles.set(guildId, roleId);
    } else {
      this.djRoles.delete(guildId);
    }
  }

  getDjRole(guildId: string): string | undefined {
    return this.djRoles.get(guildId);
  }

  /**
   * Returns true if the member has DJ privileges:
   * - Administrator or ManageGuild permission
   * - Holds the configured DJ role
   * - Is the only non-bot member in their voice channel
   */
  hasDjPermission(guildId: string, member: GuildMember, humanListenersInChannel = 2): boolean {
    if (
      member.permissions.has(PermissionFlagsBits.Administrator) ||
      member.permissions.has(PermissionFlagsBits.ManageGuild)
    ) {
      return true;
    }

    if (humanListenersInChannel <= 1) {
      return true;
    }

    const djRoleId = this.djRoles.get(guildId);
    if (djRoleId && member.roles.cache.has(djRoleId)) {
      return true;
    }

    return false;
  }

  /**
   * Records a vote to skip for a guild's current track and returns vote progress.
   */
  addSkipVote(
    guildId: string,
    userId: string,
    humanListenersInChannel: number,
  ): { votes: number; required: number; passed: boolean; alreadyVoted: boolean } {
    const required = Math.max(1, Math.ceil(humanListenersInChannel / 2));
    let voters = this.skipVotes.get(guildId);
    if (!voters) {
      voters = new Set<string>();
      this.skipVotes.set(guildId, voters);
    }

    const alreadyVoted = voters.has(userId);
    voters.add(userId);
    const votes = voters.size;
    return {
      votes,
      required,
      passed: votes >= required,
      alreadyVoted,
    };
  }

  clearVotes(guildId: string): void {
    this.skipVotes.delete(guildId);
  }
}
