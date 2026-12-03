import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import {
  AudioPlayer,
  AudioPlayerStatus,
  AudioResource,
  NoSubscriberBehavior,
  VoiceConnection,
  VoiceConnectionStatus,
  createAudioPlayer,
  createAudioResource,
  entersState,
  getVoiceConnection,
  joinVoiceChannel,
  StreamType,
} from '@discordjs/voice';
import { Innertube } from 'youtubei.js';
import { Ytdl } from '@distube/ytdl-core';
import prism from 'prism-media';
import type { Client } from 'discord.js';
import type {
  AudioFilterPreset,
  MusicEngine,
  PlayerState,
  Track,
} from './types.js';
import { RifflyError } from '../errors.js';
import {
  assertSafeStreamUrl,
  getFfmpegFilterArgs,
  isAllowedHost,
  resolveFfmpegPath,
} from './stream-utils.js';

export interface NativeVoiceEngineOptions {
  readonly client: Client;
}

/**
 * Native in-process audio engine using @discordjs/voice and @distube/ytdl-core.
 * Operates with Zero Java, Zero Docker, and direct UDP voice streaming.
 */
export class NativeVoiceMusicEngine extends EventEmitter implements MusicEngine {
  private readonly client: Client;
  private ytdl: Ytdl;
  private innertubePromise: Promise<Innertube> | null = null;
  private readonly connections = new Map<string, VoiceConnection>();
  private readonly players = new Map<string, AudioPlayer>();
  private readonly resources = new Map<string, AudioResource>();
  private readonly currentTracks = new Map<string, Track>();
  private readonly volumes = new Map<string, number>();
  private readonly activeFilters = new Map<string, AudioFilterPreset>();
  private readonly seekOffsetsMs = new Map<string, number>();
  private readonly suppressingIdle = new Set<string>();
  private readonly voiceChannelIds = new Map<string, string>();
  private readonly playbackStartTimes = new Map<string, number>();
  private readonly pauseStartTimes = new Map<string, number>();

  readonly isNative = true;

  constructor(options: NativeVoiceEngineOptions) {
    super();
    this.client = options.client;
    this.ytdl = new Ytdl();
    resolveFfmpegPath();
  }

  private getInnertube(): Promise<Innertube> {
    if (!this.innertubePromise) {
      this.innertubePromise = Innertube.create({ generate_session_locally: true }).catch((err) => {
        this.innertubePromise = null;
        throw err;
      });
    }
    return this.innertubePromise;
  }

  getVoiceChannelId(guildId: string): string | undefined {
    return this.voiceChannelIds.get(guildId);
  }

  getCurrentTrack(guildId: string): Track | undefined {
    return this.currentTracks.get(guildId);
  }

  hasPlayer(guildId: string): boolean {
    return this.players.has(guildId);
  }

  isConnected(guildId: string): boolean {
    const connection = this.connections.get(guildId) ?? getVoiceConnection(guildId);
    return connection?.state.status === VoiceConnectionStatus.Ready;
  }

  init(): Promise<void> {
    console.log('[NativeAudioEngine] Native @discordjs/voice engine ready.');
    this.emit('nodeConnect', 'native-node');
    return Promise.resolve();
  }

  async connect(guildId: string, voiceChannelId: string): Promise<void> {
    const guild = this.client.guilds.cache.get(guildId);
    if (!guild) {
      throw RifflyError.notInVoiceChannel();
    }

    let connection = this.connections.get(guildId) ?? getVoiceConnection(guildId);

    // If an existing connection is broken, disconnected, or attached to a different channel, cleanly destroy it
    if (
      connection &&
      (connection.state.status !== VoiceConnectionStatus.Ready ||
        connection.joinConfig.channelId !== voiceChannelId)
    ) {
      try {
        connection.destroy();
      } catch {
        // ignore
      }
      this.connections.delete(guildId);
      connection = undefined;
    }

    if (!connection) {
      const newConn = joinVoiceChannel({
        channelId: voiceChannelId,
        guildId,
        adapterCreator: guild.voiceAdapterCreator,
        selfDeaf: true,
        selfMute: false,
      });

      connection = newConn;
      this.connections.set(guildId, newConn);
      this.voiceChannelIds.set(guildId, voiceChannelId);

      newConn.on(VoiceConnectionStatus.Disconnected, () => {
        void (async () => {
          try {
            await Promise.race([
              entersState(newConn, VoiceConnectionStatus.Signalling, 5_000),
              entersState(newConn, VoiceConnectionStatus.Connecting, 5_000),
            ]);
          } catch {
            try {
              newConn.destroy();
            } catch {
              // ignore
            }
            this.cleanupGuild(guildId);
            this.emit('playerDisconnect', guildId);
          }
        })();
      });

      newConn.on(VoiceConnectionStatus.Destroyed, () => {
        this.cleanupGuild(guildId);
        this.emit('playerDisconnect', guildId);
      });
    }

    const readyConn = connection;
    if (!readyConn) {
      throw RifflyError.notInVoiceChannel();
    }

    try {
      await entersState(readyConn, VoiceConnectionStatus.Ready, 15_000);
      this.emit('playerConnect', guildId);
    } catch {
      try {
        readyConn.destroy();
      } catch {
        // ignore
      }
      this.cleanupGuild(guildId);
      throw new Error(`Voice connection timeout for guild ${guildId} after 15000ms`);
    }
  }

  async join(guildId: string, voiceChannelId: string): Promise<void> {
    return this.connect(guildId, voiceChannelId);
  }

  disconnect(guildId: string): Promise<void> {
    const connection = this.connections.get(guildId) ?? getVoiceConnection(guildId);
    if (connection) {
      try {
        connection.destroy();
      } catch {
        // ignore
      }
    }
    this.cleanupGuild(guildId);
    this.emit('playerDisconnect', guildId);
    return Promise.resolve();
  }

  async leave(guildId: string): Promise<void> {
    return this.disconnect(guildId);
  }

  async play(guildId: string, track: Track): Promise<void> {
    this.seekOffsetsMs.delete(guildId);
    return this.playAtOffset(guildId, track, 0);
  }

  private async resolvePlayableUrl(track: Track): Promise<string> {
    let targetUrl =
      track.uri ??
      (track.identifier.startsWith('http')
        ? track.identifier
        : `https://www.youtube.com/watch?v=${track.identifier}`);

    let parsedTarget: URL | null = null;
    if (!targetUrl.startsWith('ytsearch:')) {
      try {
        parsedTarget = new URL(targetUrl);
      } catch {
        parsedTarget = null;
      }
    }

    const needsSearchResolution =
      targetUrl.startsWith('ytsearch:') ||
      (parsedTarget !== null &&
        ((isAllowedHost(parsedTarget, ['youtube.com']) &&
          parsedTarget.pathname === '/results' &&
          parsedTarget.searchParams.has('search_query')) ||
          isAllowedHost(parsedTarget, ['open.spotify.com', 'music.apple.com'])));

    if (needsSearchResolution) {
      const query =
        track.identifier.replace(/^ytsearch:/, '').trim() || `${track.author} - ${track.title}`;
      let resolvedUrl: string | undefined;

      try {
        const yt = await this.getInnertube();
        const res = await yt.search(query, { type: 'video' });
        const first = res.videos[0] as { id?: string } | undefined;
        if (first?.id) {
          resolvedUrl = `https://www.youtube.com/watch?v=${first.id}`;
        }
      } catch (err) {
        console.warn(
          '[NativeAudioEngine] youtubei.js query resolution notice:',
          err instanceof Error ? err.message : err,
        );
      }

      if (!resolvedUrl) {
        try {
          const ytRes = await this.ytdl.search(query, { limit: 1 });
          if (ytRes?.[0]?.url) {
            resolvedUrl = ytRes[0].url;
          }
        } catch (err) {
          console.warn(
            '[NativeAudioEngine] ytdl query resolution notice:',
            err instanceof Error ? err.message : err,
          );
        }
      }

      if (!resolvedUrl) {
        throw RifflyError.trackUnavailable(
          new Error(`Could not resolve playable YouTube stream for "${track.title}".`),
        );
      }

      targetUrl = resolvedUrl;
    }

    return targetUrl;
  }

  private createYouTubeStream(targetUrl: string): Readable {
    try {
      return this.ytdl.download(targetUrl, {
        filter: { hasAudio: true, hasVideo: false },
        quality: 'highestaudio',
        highWaterMark: 1 << 25,
      });
    } catch {
      this.ytdl = new Ytdl();
      return this.ytdl.download(targetUrl, {
        filter: { hasAudio: true, hasVideo: false },
        quality: 'highestaudio',
        highWaterMark: 1 << 25,
      });
    }
  }

  private async playAtOffset(guildId: string, track: Track, offsetMs: number): Promise<void> {
    const connection = this.connections.get(guildId) ?? getVoiceConnection(guildId);
    if (!connection || connection.state.status !== VoiceConnectionStatus.Ready) {
      const channelId = this.voiceChannelIds.get(guildId);
      if (!channelId) {
        throw RifflyError.notInVoiceChannel();
      }
      await this.connect(guildId, channelId);
    }

    const activeConnection = this.connections.get(guildId) ?? getVoiceConnection(guildId);
    if (!activeConnection) {
      throw RifflyError.notInVoiceChannel();
    }

    const player = this.getOrCreatePlayer(guildId);
    activeConnection.subscribe(player);

    try {
      const targetUrl = await this.resolvePlayableUrl(track);
      let audioStream: Readable;

      if (isAllowedHost(targetUrl, ['youtube.com', 'youtu.be'])) {
        audioStream = this.createYouTubeStream(targetUrl);
      } else {
        const safeUrl = assertSafeStreamUrl(targetUrl);
        const response = await fetch(safeUrl, { signal: AbortSignal.timeout(15_000) });
        if (!response.ok || !response.body) {
          throw new Error(`Failed to fetch audio stream: ${response.statusText}`);
        }
        audioStream = Readable.fromWeb(
          response.body as import('node:stream/web').ReadableStream<Uint8Array>,
        );
      }

      audioStream.on('error', (err: unknown) => {
        const error = err instanceof Error ? err : new Error(String(err));
        if (
          (error as unknown as { code?: string }).code === 'ERR_STREAM_PREMATURE_CLOSE' ||
          error.message.includes('Premature close') ||
          audioStream.destroyed
        ) {
          return;
        }
        if (
          error.message.includes('Could not prepare player') ||
          error.message.includes('decipher')
        ) {
          this.ytdl = new Ytdl();
        }
        if (this.currentTracks.get(guildId) !== track) {
          return;
        }
        console.error(`[NativeAudioEngine] Audio stream error in guild ${guildId}:`, error);
        this.emit('trackError', guildId, track, error);
      });

      const activeFilter = this.activeFilters.get(guildId) ?? 'clear';
      const filterArgs = getFfmpegFilterArgs(activeFilter);
      const needsFfmpegPipeline = offsetMs > 0 || filterArgs.length > 0;

      let resource: AudioResource;
      if (needsFfmpegPipeline) {
        const seekArgs = offsetMs > 0 ? ['-ss', (offsetMs / 1000).toFixed(2)] : [];
        const transcoder = new prism.FFmpeg({
          args: [
            '-analyzeduration',
            '0',
            '-loglevel',
            '0',
            ...seekArgs,
            '-f',
            's16le',
            '-ar',
            '48000',
            '-ac',
            '2',
            ...filterArgs,
          ],
        });
        transcoder.on('error', (err: unknown) => {
          const error = err instanceof Error ? err : new Error(String(err));
          if (error.message.includes('Premature close')) return;
          if (this.currentTracks.get(guildId) !== track) return;
          this.emit('trackError', guildId, track, error);
        });
        const piped = audioStream.pipe(transcoder);
        resource = createAudioResource(piped, {
          inputType: StreamType.Raw,
          inlineVolume: true,
        });
      } else {
        resource = createAudioResource(audioStream, {
          inputType: StreamType.Arbitrary,
          inlineVolume: true,
        });
      }

      resource.playStream.on('error', (err: unknown) => {
        const error = err instanceof Error ? err : new Error(String(err));
        if (
          (error as unknown as { code?: string }).code === 'ERR_STREAM_PREMATURE_CLOSE' ||
          error.message.includes('Premature close') ||
          resource.playStream.destroyed
        ) {
          return;
        }
        if (this.currentTracks.get(guildId) !== track) {
          return;
        }
        console.error(`[NativeAudioEngine] Resource playStream error in guild ${guildId}:`, error);
        this.emit('trackError', guildId, track, error);
      });

      const currentVol = this.volumes.get(guildId) ?? 100;
      resource.volume?.setVolume(currentVol / 100);

      this.resources.set(guildId, resource);
      this.currentTracks.set(guildId, track);
      this.seekOffsetsMs.set(guildId, Math.max(0, offsetMs));
      this.playbackStartTimes.set(guildId, Date.now());
      this.pauseStartTimes.delete(guildId);

      if (player.state.status !== AudioPlayerStatus.Idle) {
        this.suppressingIdle.add(guildId);
      }
      player.play(resource);
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      console.error(`[NativeAudioEngine] Failed to play track in guild ${guildId}:`, error);
      this.emit('trackError', guildId, track, error);
      throw error;
    }
  }

  pause(guildId: string): Promise<void> {
    const player = this.players.get(guildId);
    if (player && player.state.status === AudioPlayerStatus.Playing) {
      this.pauseStartTimes.set(guildId, Date.now());
      player.pause();
    }
    return Promise.resolve();
  }

  resume(guildId: string): Promise<void> {
    const player = this.players.get(guildId);
    if (player && player.state.status === AudioPlayerStatus.Paused) {
      const pausedAt = this.pauseStartTimes.get(guildId);
      if (pausedAt) {
        const pauseDuration = Date.now() - pausedAt;
        const currentStart = this.playbackStartTimes.get(guildId) ?? Date.now();
        this.playbackStartTimes.set(guildId, currentStart + pauseDuration);
        this.pauseStartTimes.delete(guildId);
      }
      player.unpause();
    }
    return Promise.resolve();
  }

  stop(guildId: string): Promise<void> {
    this.currentTracks.delete(guildId);
    this.resources.delete(guildId);
    this.playbackStartTimes.delete(guildId);
    this.pauseStartTimes.delete(guildId);
    const player = this.players.get(guildId);
    if (player) {
      player.stop(true);
    }
    return Promise.resolve();
  }

  async seek(guildId: string, positionMs: number): Promise<void> {
    const track = this.currentTracks.get(guildId);
    if (!track || !track.isSeekable) {
      return;
    }
    const clampedMs = Math.max(0, Math.min(positionMs, track.lengthMs || positionMs));
    await this.playAtOffset(guildId, track, clampedMs);
  }

  setVolume(guildId: string, volume: number): Promise<void> {
    const clamped = Math.max(0, Math.min(200, volume));
    this.volumes.set(guildId, clamped);
    const resource = this.resources.get(guildId);
    if (resource?.volume) {
      resource.volume.setVolume(clamped / 100);
    }
    return Promise.resolve();
  }

  async setFilter(guildId: string, preset: AudioFilterPreset): Promise<void> {
    this.activeFilters.set(guildId, preset);
    const track = this.currentTracks.get(guildId);
    if (track && !track.isStream) {
      const currentPos = this.getPosition(guildId);
      await this.playAtOffset(guildId, track, currentPos);
    }
  }

  getPosition(guildId: string): number {
    const resource = this.resources.get(guildId);
    if (!resource) {
      return 0;
    }

    const offset = this.seekOffsetsMs.get(guildId) ?? 0;

    if (resource.playbackDuration && resource.playbackDuration > 0) {
      return offset + resource.playbackDuration;
    }

    const startedAt = this.playbackStartTimes.get(guildId);
    if (startedAt) {
      const pausedAt = this.pauseStartTimes.get(guildId);
      if (pausedAt) {
        return offset + Math.max(0, pausedAt - startedAt);
      }
      return offset + Math.max(0, Date.now() - startedAt);
    }

    return offset;
  }

  getState(guildId: string): PlayerState {
    const connection = this.connections.get(guildId) ?? getVoiceConnection(guildId);
    if (!connection || connection.state.status === VoiceConnectionStatus.Destroyed) {
      return 'disconnected';
    }

    const player = this.players.get(guildId);
    if (!player) {
      return 'idle';
    }

    switch (player.state.status) {
      case AudioPlayerStatus.Playing:
        return 'playing';
      case AudioPlayerStatus.Paused:
        return 'paused';
      case AudioPlayerStatus.Buffering:
        return 'buffering';
      case AudioPlayerStatus.Idle:
      default:
        return 'idle';
    }
  }

  private getOrCreatePlayer(guildId: string): AudioPlayer {
    let player = this.players.get(guildId);
    if (!player) {
      player = createAudioPlayer({
        behaviors: {
          noSubscriber: NoSubscriberBehavior.Play,
        },
      });

      player.on(AudioPlayerStatus.Playing, () => {
        if (!this.playbackStartTimes.has(guildId)) {
          this.playbackStartTimes.set(guildId, Date.now());
        }
        const track = this.currentTracks.get(guildId);
        if (track) {
          this.emit('trackStart', guildId, track);
        }
      });

      player.on(AudioPlayerStatus.Idle, () => {
        if (this.suppressingIdle.delete(guildId)) {
          return;
        }
        const track = this.currentTracks.get(guildId);
        if (track) {
          this.currentTracks.delete(guildId);
          this.seekOffsetsMs.delete(guildId);
          this.emit('trackEnd', guildId, track, 'finished');
        }
      });

      player.on('error', (err) => {
        const track = this.currentTracks.get(guildId);
        if (
          (err as unknown as { code?: string }).code === 'ERR_STREAM_PREMATURE_CLOSE' ||
          err.message.includes('Premature close')
        ) {
          return;
        }
        console.error(`[NativeAudioEngine] Player error in guild ${guildId}:`, err);
        this.emit('trackError', guildId, track, err);
      });

      this.players.set(guildId, player);
    }
    return player;
  }

  private cleanupGuild(guildId: string): void {
    const player = this.players.get(guildId);
    if (player) {
      player.stop(true);
      this.players.delete(guildId);
    }
    this.connections.delete(guildId);
    this.resources.delete(guildId);
    this.currentTracks.delete(guildId);
    this.activeFilters.delete(guildId);
    this.seekOffsetsMs.delete(guildId);
    this.suppressingIdle.delete(guildId);
    this.voiceChannelIds.delete(guildId);
    this.playbackStartTimes.delete(guildId);
    this.pauseStartTimes.delete(guildId);
  }
}
