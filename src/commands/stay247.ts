import { PermissionFlagsBits, SlashCommandBuilder } from 'discord.js';
import type { Command } from './types.js';
import type { GuildPlayerManager } from '../player/guild-player.js';

export const stay247CommandData = new SlashCommandBuilder()
  .setName('247')
  .setDescription('Toggle 24/7 mode so Riffly stays in the voice channel when idle.')
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild);

export function makeStay247Command(playerManager: GuildPlayerManager): Command {
  return {
    data: stay247CommandData,
    async execute(interaction) {
      if (!interaction.inGuild() || !interaction.guildId) {
        await interaction.reply({ content: '❌ This command can only be used in a server.', ephemeral: true });
        return;
      }

      const next = !playerManager.isStay247(interaction.guildId);
      playerManager.setStay247(interaction.guildId, next);
      await interaction.reply(
        next
          ? '♾️ **24/7 mode enabled** — Riffly will stay connected even when idle.'
          : '⏱️ **24/7 mode disabled** — Riffly will auto-disconnect after inactivity.',
      );
    },
  };
}
