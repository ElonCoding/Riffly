import { EmbedBuilder, SlashCommandBuilder } from 'discord.js';
import type { Command } from './types.js';
import type { GuildPlayerManager } from '../player/guild-player.js';
import { PlaylistRepository } from '../database/repositories/playlist-repository.js';
import { assertBotVoicePermissions, getBotVoiceChannelId, resolveMemberVoiceChannelId } from './helpers.js';
import { RifflyError } from '../errors.js';

export const playlistCommandData = new SlashCommandBuilder()
  .setName('playlist')
  .setDescription('Save, load, list, or delete personal music playlists.')
  .addSubcommand((sub) =>
    sub
      .setName('save')
      .setDescription('Save the current track and queue as a personal playlist.')
      .addStringOption((opt) =>
        opt.setName('name').setDescription('Playlist name').setRequired(true).setMaxLength(60),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName('load')
      .setDescription('Load and play a saved playlist.')
      .addStringOption((opt) =>
        opt.setName('name').setDescription('Playlist name').setRequired(true).setMaxLength(60),
      ),
  )
  .addSubcommand((sub) => sub.setName('list').setDescription('List your saved playlists.'))
  .addSubcommand((sub) =>
    sub
      .setName('delete')
      .setDescription('Delete one of your saved playlists.')
      .addStringOption((opt) =>
        opt.setName('name').setDescription('Playlist name').setRequired(true).setMaxLength(60),
      ),
  );

export function makePlaylistCommand(
  playerManager: GuildPlayerManager,
  repo: PlaylistRepository = new PlaylistRepository(),
): Command {
  return {
    data: playlistCommandData,
    async execute(interaction) {
      if (!interaction.inGuild() || !interaction.guildId) {
        await interaction.reply({ content: '❌ This command can only be used in a server.', ephemeral: true });
        return;
      }

      const sub = interaction.options.getSubcommand(true);
      const userId = interaction.user.id;
      const guildId = interaction.guildId;

      if (sub === 'save') {
        const name = interaction.options.getString('name', true).trim();
        const state = playerManager.getState(guildId);
        const tracks = [
          ...(state.current ? [state.current] : []),
          ...state.upcoming,
        ];
        if (tracks.length === 0) {
          await interaction.reply({ content: '❌ Nothing is playing or queued to save.', ephemeral: true });
          return;
        }
        await interaction.deferReply({ ephemeral: true });
        await repo.savePlaylist(userId, name, tracks);
        await interaction.editReply(`💾 Saved playlist **${name}** with **${tracks.length}** track(s).`);
        return;
      }

      if (sub === 'list') {
        await interaction.deferReply({ ephemeral: true });
        const playlists = await repo.listPlaylists(userId);
        if (playlists.length === 0) {
          await interaction.editReply('ℹ️ You have no saved playlists yet. Use `/playlist save <name>`.');
          return;
        }
        const embed = new EmbedBuilder()
          .setTitle('🎶 Your Saved Playlists')
          .setColor(0x5865f2)
          .setDescription(
            playlists
              .map((p, i) => `${i + 1}. **${p.name}** — ${p.trackCount} track(s)`)
              .join('\n'),
          );
        await interaction.editReply({ embeds: [embed] });
        return;
      }

      if (sub === 'delete') {
        const name = interaction.options.getString('name', true).trim();
        await interaction.deferReply({ ephemeral: true });
        const deleted = await repo.deletePlaylist(userId, name);
        await interaction.editReply(
          deleted ? `🗑️ Deleted playlist **${name}**.` : `❌ Playlist **${name}** not found.`,
        );
        return;
      }

      // sub === 'load'
      const name = interaction.options.getString('name', true).trim();
      await interaction.deferReply();
      const tracks = await repo.loadPlaylist(userId, name);
      if (!tracks || tracks.length === 0) {
        await interaction.editReply(`❌ Playlist **${name}** not found or empty.`);
        return;
      }

      try {
        const userChannelId = await resolveMemberVoiceChannelId(interaction);
        if (!userChannelId) {
          await interaction.editReply('❌ You must be in a voice channel to load a playlist.');
          return;
        }
        const botChannelId = getBotVoiceChannelId(interaction);
        if (botChannelId && botChannelId !== userChannelId) {
          await interaction.editReply('❌ You must be in the same voice channel as the bot.');
          return;
        }
        assertBotVoicePermissions(interaction, userChannelId);
        if (!botChannelId) {
          await playerManager.join(guildId, userChannelId);
        }
        if (interaction.channelId) {
          playerManager.setTextChannelId(guildId, interaction.channelId);
        }
        const { started } = await playerManager.play(guildId, tracks);
        await interaction.editReply(
          `▶️ Loaded playlist **${name}** (**${tracks.length}** tracks)${started ? ' and started playback!' : ' into queue.'}`,
        );
      } catch (err) {
        const msg = err instanceof RifflyError ? err.userMessage : '❌ Could not load playlist.';
        await interaction.editReply(msg);
      }
    },
  };
}
