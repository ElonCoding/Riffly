import { EmbedBuilder, SlashCommandBuilder } from 'discord.js';
import type { Command } from './types.js';
import type { GuildPlayerManager } from '../player/guild-player.js';
import { fetchLyrics } from '../modules/music/lyrics-service.js';
import { RifflyError } from '../errors.js';

export const lyricsCommandData = new SlashCommandBuilder()
  .setName('lyrics')
  .setDescription('Fetch lyrics for the current track or a given song query.')
  .addStringOption((opt) =>
    opt
      .setName('query')
      .setDescription('Song title / artist (defaults to currently playing track)')
      .setRequired(false),
  );

export function makeLyricsCommand(playerManager: GuildPlayerManager): Command {
  return {
    data: lyricsCommandData,
    async execute(interaction) {
      if (!interaction.inGuild() || !interaction.guildId) {
        await interaction.reply({ content: '❌ This command can only be used in a server.', ephemeral: true });
        return;
      }

      const explicit = interaction.options.getString('query')?.trim();
      const current = playerManager.getState(interaction.guildId).current;
      const query = explicit || (current ? `${current.author} ${current.title}` : '');

      if (!query) {
        await interaction.reply({
          content: `❌ ${RifflyError.notPlaying().userMessage} Provide a \`query\` to search lyrics.`,
          ephemeral: true,
        });
        return;
      }

      await interaction.deferReply();
      const result = await fetchLyrics(query);
      if (!result) {
        await interaction.editReply({ content: `❌ No lyrics found for **${query}**.` });
        return;
      }

      const truncated =
        result.plainLyrics.length > 3800
          ? `${result.plainLyrics.slice(0, 3800)}...\n*(truncated)*`
          : result.plainLyrics;

      const embed = new EmbedBuilder()
        .setTitle(`🎤 ${result.title} — ${result.artist}`)
        .setDescription(truncated)
        .setColor(0x5865f2)
        .setFooter({ text: 'Lyrics via LRCLIB' });

      await interaction.editReply({ embeds: [embed] });
    },
  };
}
