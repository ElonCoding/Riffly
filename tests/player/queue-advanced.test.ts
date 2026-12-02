import { describe, expect, it, vi } from 'vitest';
import { GuildQueue } from '../../src/player/queue.js';
import { GuildPlayerManager } from '../../src/player/guild-player.js';
import { FakeMusicEngine } from '../../src/audio/fake-engine.js';
import type { Track } from '../../src/audio/types.js';

function makeTrack(id: string): Track {
  return {
    encoded: `enc:${id}`,
    title: `Track ${id}`,
    author: `Artist ${id}`,
    lengthMs: 180_000,
    identifier: id,
    isSeekable: true,
    isStream: false,
    uri: `https://www.youtube.com/watch?v=${id}`,
  };
}

describe('GuildQueue Advanced Operations', () => {
  it('tracks history on skip/advance and supports previous()', () => {
    const q = new GuildQueue();
    const t1 = makeTrack('1');
    const t2 = makeTrack('2');
    const t3 = makeTrack('3');
    q.setCurrent(t1);
    q.enqueue([t2, t3]);

    expect(q.skip()).toBe(t2);
    expect(q.history).toEqual([t1]);

    const back = q.previous();
    expect(back).toBe(t1);
    expect(q.current).toBe(t1);
    expect(q.upcoming[0]).toBe(t2);
    expect(q.upcoming[1]).toBe(t3);
  });

  it('moves tracks between positions accurately', () => {
    const q = new GuildQueue();
    const [t1, t2, t3] = [makeTrack('1'), makeTrack('2'), makeTrack('3')];
    q.enqueue([t1, t2, t3]);

    q.move(2, 0);
    expect(q.upcoming.map((t) => t.identifier)).toEqual(['3', '1', '2']);
  });

  it('jumps to a target track and archives skipped tracks in history', () => {
    const q = new GuildQueue();
    const [t1, t2, t3, t4] = [makeTrack('1'), makeTrack('2'), makeTrack('3'), makeTrack('4')];
    q.setCurrent(t1);
    q.enqueue([t2, t3, t4]);

    const target = q.jumpTo(1); // t3
    expect(target).toBe(t3);
    expect(q.current).toBe(t3);
    expect(q.upcoming).toEqual([t4]);
    expect(q.history).toEqual([t1, t2]);
  });
});

describe('GuildPlayerManager Advanced Controls & 24/7 Mode', () => {
  it('suppresses inactivity disconnect timeout when 24/7 mode is enabled', async () => {
    vi.useFakeTimers();
    const engine = new FakeMusicEngine();
    const manager = new GuildPlayerManager(engine, { waitTimeoutMs: 1000 });
    const disconnectSpy = vi.spyOn(engine, 'disconnect');

    await manager.join('g1', 'vc1');
    expect(manager.setStay247('g1', true)).toBe(true);
    expect(manager.isStay247('g1')).toBe(true);
    expect(manager.isWaiting('g1')).toBe(false);

    await vi.advanceTimersByTimeAsync(5000);
    expect(disconnectSpy).not.toHaveBeenCalled();

    manager.setStay247('g1', false);
    expect(manager.isWaiting('g1')).toBe(true);
    await vi.advanceTimersByTimeAsync(1100);
    expect(disconnectSpy).toHaveBeenCalledWith('g1');
    vi.useRealTimers();
  });

  it('supports replay(), previous(), moveTrack(), and jumpTo()', async () => {
    const engine = new FakeMusicEngine();
    const manager = new GuildPlayerManager(engine);
    await manager.join('g1', 'vc1');

    const [t1, t2, t3] = [makeTrack('1'), makeTrack('2'), makeTrack('3')];
    await manager.play('g1', [t1, t2, t3]);

    const replayed = await manager.replay('g1');
    expect(replayed.identifier).toBe('1');

    manager.moveTrack('g1', 2, 1);
    expect(manager.getState('g1').upcoming.map((t) => t.identifier)).toEqual(['3', '2']);

    const jumped = await manager.jumpTo('g1', 2);
    expect(jumped.identifier).toBe('2');

    const prev = await manager.previous('g1');
    expect(prev?.identifier).toBe('3');
  });
});
