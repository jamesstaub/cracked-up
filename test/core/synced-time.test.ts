import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HostMessage, RemoteMessage } from '../../src';
import { createRemote, linkRemote } from '../../src/remote';
import type { Remote } from '../../src/remote';
import { findOnsets } from '../helpers';
import { click, offlineEngine } from './setup';

afterEach(() => vi.restoreAllMocks());

const retimeListeners = (engine: unknown): boolean =>
  (
    engine as { transportImpl: { retimes: { has(event: string): boolean } } }
  ).transportImpl.retimes.has('retime');

describe('delay time that follows the tempo', () => {
  it('takes a note length in the options, and a number as before', async () => {
    const engine = await offlineEngine(0.1);
    engine.transport.bpm = 120;
    engine.chain().delay({ id: 'a', time: '1/8d' });
    engine.chain().delay({ id: 'b', time: 0.3 });
    engine.chain().delay('1/4');
    const a = engine.select('#a').param('time');
    expect(a.value).toBeCloseTo(0.375, 10);
    expect(a.synced).toBe('1/8d');
    const b = engine.select('#b').param('time');
    expect(b.value).toBe(0.3);
    expect(b.synced).toBeNull();
    expect(engine.select('delay').nodes[2]!.param('time').value).toBeCloseTo(0.5, 10);
  });

  it('follows set(), and a number un-syncs it', async () => {
    const engine = await offlineEngine(0.1);
    engine.transport.bpm = 120;
    engine.chain().delay({ id: 'd', time: '1/8' });
    const time = engine.select('#d').param('time');
    engine.select('#d').set({ time: '1/4' });
    expect(time.value).toBeCloseTo(0.5, 10);
    expect(time.synced).toBe('1/4');
    time.set('1/8t');
    expect(time.value).toBeCloseTo(1 / 6, 10);
    engine.select('#d').set({ time: 0.2 });
    expect(time.value).toBe(0.2);
    expect(time.synced).toBeNull();
    engine.transport.bpm = 60;
    expect(time.value).toBe(0.2);
  });

  it('works out the time again when the tempo or the time signature changes', async () => {
    const engine = await offlineEngine(0.1);
    engine.transport.bpm = 120;
    engine.chain().delay({ id: 'd', time: '1/4' });
    const time = engine.select('#d').param('time');
    const changes: { value: unknown; synced: unknown; fromTempo: unknown }[] = [];
    time.on('change', (c) =>
      changes.push({ value: c.value, synced: c.synced, fromTempo: c.fromTempo }),
    );
    engine.transport.bpm = 60;
    expect(time.value).toBeCloseTo(1, 10);
    expect(time.synced).toBe('1/4');
    expect(changes).toEqual([{ value: 1, synced: '1/4', fromTempo: true }]);
    engine.select('#d').set({ time: '1 bar' });
    expect(time.value).toBeCloseTo(2, 10); // held at the delay's 2 second maximum
    engine.transport.bpm = 120;
    expect(time.value).toBeCloseTo(2, 10);
    time.set('1/2');
    expect(time.value).toBeCloseTo(1, 10);
    engine.transport.timeSignature = [4, 4];
    time.set('1 bar');
    engine.transport.bpm = 240;
    expect(time.value).toBeCloseTo(1, 10);
    engine.transport.timeSignature = [3, 4];
    expect(time.value).toBeCloseTo(0.75, 10);
  });

  it('moves the sound in an offline render, after the short glide', async () => {
    const engine = await offlineEngine(1.5);
    engine.transport.bpm = 120;
    engine
      .chain()
      .sampler({ id: 'in', buffer: click() })
      .delay({ id: 'd', time: '1/8', feedback: 0, mix: 1 })
      .to('main');
    engine.transport.bpm = 60;
    engine.select('#in').trigger({ at: 0.3 });
    const audio = await engine.render();
    const onsets = findOnsets(audio, { threshold: 0.05, minGapSamples: 1000 });
    // 1/8 at 60 bpm is 0.5 s, so the echo of the click at 0.3 s is heard at 0.8 s.
    expect(onsets[0]).toBe(Math.round(0.8 * 48000));
  });

  it('is shared by comb, delayline and tapedelay', async () => {
    const engine = await offlineEngine(0.1);
    engine.transport.bpm = 240;
    engine.chain().delayline({ id: 'line', time: '1/8' });
    engine.chain().comb({ id: 'comb', time: '1/64' });
    engine.chain().tapedelay({ id: 'tape', time: '1/8' });
    expect(engine.select('#line').param('time').value).toBeCloseTo(0.125, 10);
    expect(engine.select('#comb').param('time').value).toBeCloseTo(1 / 64 / 1, 3);
    const tape = engine.select('#tape').param('time');
    expect(tape.value).toBeCloseTo(0.125, 10);
    expect(tape.synced).toBe('1/8');
    engine.transport.bpm = 120;
    expect(engine.select('#line').param('time').value).toBeCloseTo(0.25, 10);
    expect(tape.value).toBeCloseTo(0.25, 10);
    expect(engine.select('#comb').param('time').value).toBeCloseTo(1 / 32 / 1, 3);
  });

  it('clamps to the most the node can hold and warns once', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const engine = await offlineEngine(0.1);
    engine.transport.bpm = 60;
    engine.chain().delay({ id: 'd', time: '2 bars' });
    const time = engine.select('#d').param('time');
    expect(time.value).toBe(2);
    expect(time.synced).toBe('2 bars');
    time.set('1 bar');
    engine.transport.bpm = 30;
    expect(time.value).toBe(2);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]![0])).toContain('delay "d"');
  });

  it('refuses a name that is not a note length, and for a parameter that cannot sync', async () => {
    const engine = await offlineEngine(0.1);
    engine.chain().delay({ id: 'd' });
    engine.chain().gain({ id: 'g' });
    expect(() => engine.select('#d').set({ time: 'soon' })).toThrow(/note length/);
    expect(() => engine.select('#d').param('time').set('-1/4')).toThrow(/note length/);
    expect(() => engine.select('#g').set({ gain: '1/4' } as never)).toThrow();
    expect(engine.select('#d').param('time').value).toBe(0.25);
  });

  it('is described as data and applied again', async () => {
    const engine = await offlineEngine(0.1);
    engine.transport.bpm = 120;
    engine.chain().delay({ id: 'd', time: '1/8d' });
    engine.chain().delay({ id: 'n', time: 0.2 });
    const data = engine.root.describe();
    const nodes = Object.fromEntries(data.nodes.map((n) => [n.id, n]));
    expect(nodes['d']!.params!['time']).toBeCloseTo(0.375, 10);
    expect(nodes['d']!.synced).toEqual({ time: '1/8d' });
    expect(nodes['n']!.synced).toBeUndefined();
    const other = await offlineEngine(0.1);
    other.transport.bpm = 60;
    other.root.apply(data);
    expect(other.select('#d').param('time').synced).toBe('1/8d');
    expect(other.select('#d').param('time').value).toBeCloseTo(0.75, 10);
    expect(other.select('#n').param('time').synced).toBeNull();
  });

  it('keeps following through build() calls that repeat the same note length', async () => {
    const engine = await offlineEngine(0.1);
    engine.transport.bpm = 120;
    const run = () => engine.root.build(() => void engine.chain().delay({ id: 'd', time: '1/4' }));
    run();
    engine.transport.bpm = 60;
    const before = engine.select('#d').nodes[0];
    run();
    expect(engine.select('#d').nodes[0]).toBe(before);
    expect(engine.select('#d').param('time').synced).toBe('1/4');
    expect(engine.select('#d').param('time').value).toBeCloseTo(1, 10);
  });

  it('stops listening to the tempo when the node goes, or the time is a number', async () => {
    const engine = await offlineEngine(0.1);
    expect(retimeListeners(engine)).toBe(false);
    engine.chain().delay({ id: 'd', time: '1/4' });
    expect(retimeListeners(engine)).toBe(true);
    engine.select('#d').set({ time: 0.3 });
    expect(retimeListeners(engine)).toBe(false);
    engine.select('#d').set({ time: '1/4' });
    expect(retimeListeners(engine)).toBe(true);
    engine.select('#d').dispose();
    expect(retimeListeners(engine)).toBe(false);
    engine.chain().tapedelay({ id: 't', time: '1/4' });
    expect(retimeListeners(engine)).toBe(true);
    engine.select('#t').dispose();
    expect(retimeListeners(engine)).toBe(false);
  });
});

describe('synced time across the remote', () => {
  async function linked() {
    const engine = await offlineEngine(0.1);
    engine.transport.bpm = 120;
    const scope = engine.scope('script');
    const holder: { remote?: Remote } = {};
    const received: HostMessage[] = [];
    const link = linkRemote(scope, {
      send: (message) => {
        received.push(message);
        holder.remote?.receive(structuredClone(message));
      },
    });
    const sent: RemoteMessage[] = [];
    const remote = createRemote({
      ...structuredClone(link.state()),
      send: (message) => {
        sent.push(message);
        link.receive(structuredClone(message));
      },
    });
    holder.remote = remote;
    return { engine, scope, remote, __: remote.__, received };
  }
  const tick = async () => {
    await Promise.resolve();
    await Promise.resolve();
  };

  it('carries a note length to the host and back, and follows the tempo', async () => {
    const { scope, remote, __, received } = await linked();
    __().delay({ id: 'd', time: '1/8d' });
    await tick();
    const host = scope.select('#d').param('time');
    expect(host.synced).toBe('1/8d');
    expect(host.value).toBeCloseTo(0.375, 10);
    const mirror = __('#d').param('time');
    expect(mirror.synced).toBe('1/8d');
    expect(mirror.value).toBeCloseTo(0.375, 10);

    __('#d').set({ time: '1/4' });
    await tick();
    expect(host.synced).toBe('1/4');
    expect(mirror.value).toBeCloseTo(0.5, 10);

    // The tempo moves on the host: the mirror hears the new seconds and still the same length.
    scope.transport.bpm = 60;
    await tick();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(host.value).toBeCloseTo(1, 10);
    expect(mirror.value).toBeCloseTo(1, 10);
    expect(mirror.synced).toBe('1/4');
    expect(received.some((m) => m.type === 'params')).toBe(true);

    // A number is a number, on both sides.
    __('#d').param('time').set(0.3);
    await tick();
    expect(host.synced).toBeNull();
    expect(host.value).toBe(0.3);
    expect(mirror.synced).toBeNull();
    scope.transport.bpm = 120;
    await tick();
    expect(mirror.value).toBe(0.3);
    expect(remote).toBeDefined();
  });

  it('refuses a bad note length in the sandbox, as the host would', async () => {
    const { __ } = await linked();
    __().delay({ id: 'd' });
    expect(() => __('#d').set({ time: 'later' })).toThrow(/note length/);
  });
});
