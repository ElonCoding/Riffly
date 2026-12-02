import { SlashCommandBuilder } from 'discord.js';
import type { Command } from './types.js';
import type { GuildPlayerManager } from '../player/guild-player.js';
import { RifflyError } from '../errors.js';

export const replayCommandData = new SlashCommandBuilder()
  .setName('replay')
  .setDescription('Restart the currently playing track from the beginning.');

export function makeReplayCommand(playerManager: GuildPlayerManager): Command {
  return {
    data: replayCommandData,
    async execute(interaction) {
      if (!interaction.inGuild() || !interaction.guildId) {
        await interaction.reply({ content: '❌ This command can only be used in a server.', ephemeral: true });
        return;
      }

      try {
        const track = await playerManager.replay(interaction.guildId);
        await interaction.reply(`🔁 Replaying **${track.title}** from \`0:00\`.`);
      } catch (err) {
        const message = err instanceof RifflyError ? err.userMessage : '❌ Could not replay track.';
        await interaction.reply({ content: message, ephemeral: true });
      }
    },
  };
}
