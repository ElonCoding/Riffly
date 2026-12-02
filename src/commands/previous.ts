import { SlashCommandBuilder } from 'discord.js';
import type { Command } from './types.js';
import type { GuildPlayerManager } from '../player/guild-player.js';
import { RifflyError } from '../errors.js';

export const previousCommandData = new SlashCommandBuilder()
  .setName('previous')
  .setDescription('Play the previous track from listening history.');

export function makePreviousCommand(playerManager: GuildPlayerManager): Command {
  return {
    data: previousCommandData,
    async execute(interaction) {
      if (!interaction.inGuild() || !interaction.guildId) {
        await interaction.reply({ content: '❌ This command can only be used in a server.', ephemeral: true });
        return;
      }

      try {
        const prev = await playerManager.previous(interaction.guildId);
        if (!prev) {
          await interaction.reply({ content: 'ℹ️ No previous track in history.', ephemeral: true });
          return;
        }
        await interaction.reply(`⏮️ Playing previous track: **${prev.title}** by ${prev.author}.`);
      } catch (err) {
        const message = err instanceof RifflyError ? err.userMessage : '❌ Could not play previous track.';
        await interaction.reply({ content: message, ephemeral: true });
      }
    },
  };
}
