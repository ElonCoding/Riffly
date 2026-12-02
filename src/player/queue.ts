/**
 * Per-guild track queue.
 *
 * Bounded, ordered, idempotent-advancement queue.
 * No playback logic here — that lives in GuildPlayerManager.
 */

import type { Track } from '../audio/types.js';
import { RifflyError } from '../errors.js';

export const DEFAULT_QUEUE_LIMIT = 100;

export type LoopMode = 'off' | 'track' | 'queue';

export class GuildQueue {
  private static readonly MAX_HISTORY = 25;
  private readonly _tracks: Track[] = [];
  private readonly _history: Track[] = [];
  private _current: Track | undefined;
  private _loopMode: LoopMode = 'off';
  private _volume = 100;
  readonly limit: number;

  constructor(limit = DEFAULT_QUEUE_LIMIT) {
    this.limit = limit;
  }

  get current(): Track | undefined {
    return this._current;
  }

  get history(): readonly Track[] {
    return this._history;
  }

  get upcoming(): readonly Track[] {
    return this._tracks;
  }

  get tracks(): readonly Track[] {
    return this._tracks;
  }

  get loopMode(): LoopMode {
    return this._loopMode;
  }

  get size(): number {
    return this._tracks.length;
  }

  get length(): number {
    return this._tracks.length;
  }

  get isEmpty(): boolean {
    return this._tracks.length === 0;
  }

  get volume(): number {
    return this._volume;
  }

  setVolume(volume: number): void {
    this._volume = volume;
  }

  setLoopMode(mode: LoopMode): void {
    this._loopMode = mode;
  }

  /**
   * Add one or more tracks. Throws QueueLimitExceeded if adding would exceed
   * the cap.
   */
  enqueue(tracks: readonly Track[]): void {
    if (this._tracks.length + tracks.length > this.limit) {
      throw RifflyError.queueLimitExceeded(this.limit);
    }
    this._tracks.push(...tracks);
  }

  /**
   * Advance to the next track. Returns the next track or undefined if the
   * queue is exhausted. Applies loop mode.
   *
   * Call this when a trackEnd event arrives. The caller is responsible for
   * deduplicating rapid events.
   */
  advance(reason: string): Track | undefined {
    const finished = this._current;
    const isError = reason === 'loadFailed' || reason === 'error';

    if (this._loopMode === 'track' && finished && reason !== 'stopped' && !isError) {
      // Re-play the same track
      return finished;
    }

    if (this._loopMode === 'queue' && finished && reason !== 'stopped' && !isError) {
      // Push the finished track to the back
      this._tracks.push(finished);
    }

    if (finished && this._loopMode !== 'track') {
      this.pushHistory(finished);
    }

    this._current = this._tracks.shift();
    return this._current;
  }

  /** Skip the current track and return the next one (ignores loop mode). */
  skip(): Track | undefined {
    if (this._current) {
      this.pushHistory(this._current);
    }
    this._current = this._tracks.shift();
    return this._current;
  }

  /** Return to the most recently played track, pushing current back to the front of upcoming. */
  previous(): Track | undefined {
    const prev = this._history.pop();
    if (!prev) {
      return undefined;
    }
    if (this._current) {
      this._tracks.unshift(this._current);
    }
    this._current = prev;
    return prev;
  }

  /** Move a track from one 0-based upcoming index to another 0-based index. */
  move(fromIndex: number, toIndex: number): Track {
    if (!Number.isInteger(fromIndex) || fromIndex < 0 || fromIndex >= this._tracks.length) {
      throw new RangeError(`Source index ${fromIndex} is out of bounds.`);
    }
    if (!Number.isInteger(toIndex) || toIndex < 0 || toIndex >= this._tracks.length) {
      throw new RangeError(`Target index ${toIndex} is out of bounds.`);
    }
    const [item] = this._tracks.splice(fromIndex, 1);
    this._tracks.splice(toIndex, 0, item!);
    return item!;
  }

  /** Jump directly to a 0-based upcoming track, skipping earlier tracks into history. */
  jumpTo(index: number): Track {
    if (!Number.isInteger(index) || index < 0 || index >= this._tracks.length) {
      throw new RangeError(`Target index ${index} is out of bounds.`);
    }
    if (this._current) {
      this.pushHistory(this._current);
    }
    const skipped = this._tracks.splice(0, index);
    for (const t of skipped) {
      this.pushHistory(t);
    }
    const next = this._tracks.shift()!;
    this._current = next;
    return next;
  }

  private pushHistory(track: Track): void {
    this._history.push(track);
    if (this._history.length > GuildQueue.MAX_HISTORY) {
      this._history.shift();
    }
  }

  /**
   * Shuffle upcoming tracks in place using the Fisher-Yates algorithm.
   * Current track remains unchanged.
   */
  shuffle(): void {
    for (let i = this._tracks.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const temp = this._tracks[i]!;
      this._tracks[i] = this._tracks[j]!;
      this._tracks[j] = temp;
    }
  }

  /**
   * Remove a track at the specified 0-based index from upcoming tracks.
   */
  removeAt(index: number): Track {
    if (!Number.isInteger(index) || index < 0 || index >= this._tracks.length) {
      throw new RangeError(
        `Index ${index} is out of bounds for queue of size ${this._tracks.length}`,
      );
    }
    const [removed] = this._tracks.splice(index, 1);
    return removed!;
  }

  /**
   * Remove a track at the specified 1-based index from upcoming tracks.
   */
  remove(oneBasedIndex: number): Track {
    return this.removeAt(oneBasedIndex - 1);
  }

  /** Clear the upcoming tracks and optionally current track. */
  clear(clearCurrent = true): void {
    this._tracks.length = 0;
    if (clearCurrent) {
      this._current = undefined;
    }
  }

  /** Clear all upcoming tracks while keeping current playing track. */
  clearUpcoming(): void {
    this._tracks.length = 0;
  }

  /** Set current (called when playback begins). */
  setCurrent(track: Track): void {
    this._current = track;
  }

  /** Remove the current track without advancing (e.g. on stop). */
  clearCurrent(): void {
    this._current = undefined;
  }

  /** Formatted position display. */
  positionOf(track: Track): number {
    return this._tracks.indexOf(track);
  }
}
