import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HostMessage, RemoteMessage } from '../../src';
import { createRemote, linkRemote } from '../../src/remote';
import type { Remote } from '../../src/remote';
import { SAMPLE_RATE, offlineEngine } from './setup';

afterEach(() => vi.restoreAllMocks());

const retimeListeners = (engine: unknown): boolean =>
  (
    engine as { transportImpl: { retimes: { has(event: string): boolean } } }
  ).transportImpl.retimes.has('retime');

/** Upward zero crossings per second of a sine, between its first and last. */
function measuredHz(data: Float32Array): number {
  const crossings: number[] = [];
  for (let i = 1; i < data.length; i++) {
    if (data[i - 1]! < 0 && data[i]! >= 0) {
      crossings.push(i - 1 + -data[i - 1]! / (data[i]! - data[i - 1]!));
    }
  }
  const span = crossings[crossings.length - 1]! - crossings[0]!;
  return ((crossings.length - 1) * SAMPLE_RATE) / span;
}

describe('lfo rate that follows the tempo', () => {
  it('takes a note length that is the period, in the options, set() and param.set()', async () => {
    const engine = await offlineEngine(0.1);
    engine.transport.bpm = 120;
    engine.chain().lfo({ id: 'a', frequency: '1/4' });
    engine.chain().lfo({ id: 'b', frequency: 3 });
    const a = engine.select('#a').param('frequency');
    expect(a.value).toBeCloseTo(2, 10);
    expect(a.synced).toBe('1/4');
    expect(engine.select('#b').param('frequency').synced).toBeNull();
    engine.select('#a').set({ frequency: '1/8d' });
    expect(a.value).toBeCloseTo(1 / 0.375, 10);
    a.set('1 bar');
    expect(a.value).toBeCloseTo(0.5, 10);
    expect(a.synced).toBe('1 bar');
    a.set('1/8t');
    expect(a.value).toBeCloseTo(6, 10);
  });

  it('is un-synced by a number, reset() and a ramp', async () => {
    const engine = await offlineEngine(0.1);
    engine.transport.bpm = 120;
    engine.chain().lfo({ id: 'a', frequency: '1/4' });
    const f = engine.select('#a').param('frequency');
    f.set(5);
    expect(f.synced).toBeNull();
    engine.transport.bpm = 60;
    expect(f.value).toBe(5);
    f.set('1/4');
    expect(f.value).toBeCloseTo(1, 10);
    f.reset();
    expect(f.synced).toBeNull();
    expect(f.value).toBe(2);
    f.set('1/4');
    f.ramp(4, { duration: 0.1 });
    expect(f.synced).toBeNull();
    engine.transport.bpm = 120;
    expect(f.value).toBe(4);
  });

  it('works out the rate again on a tempo or time signature change', async () => {
    const engine = await offlineEngine(0.1);
    engine.transport.bpm = 120;
    engine.chain().lfo({ id: 'a', frequency: '1/4' });
    const f = engine.select('#a').param('frequency');
    const changes: { value: unknown; synced: unknown; fromTempo: unknown }[] = [];
    f.on('change', (c) =>
      changes.push({ value: c.value, synced: c.synced, fromTempo: c.fromTempo }),
    );
    engine.transport.bpm = 60;
    expect(f.value).toBeCloseTo(1, 10);
    expect(changes).toEqual([{ value: 1, synced: '1/4', fromTempo: true }]);
    f.set('1 bar');
    engine.transport.timeSignature = [3, 4];
    expect(f.value).toBeCloseTo(1 / 3, 10);
  });

  it('holds a rate outside 0.01 to 50 Hz at the nearest, with one warning', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const engine = await offlineEngine(0.1);
    engine.transport.bpm = 60;
    engine.chain().lfo({ id: 'a', frequency: '4 bars' });
    const f = engine.select('#a').param('frequency');
    expect(f.value).toBeCloseTo(1 / 16, 10); // 16 s: inside the range
    expect(warn).not.toHaveBeenCalled();
    f.set('1/256');
    expect(f.value).toBe(50);
    expect(f.synced).toBe('1/256');
    engine.transport.bpm = 30;
    f.set('100 bars');
    expect(f.value).toBe(0.01);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]![0])).toContain('lfo "a"');
  });

  it('refuses a name that is not a note length', async () => {
    const engine = await offlineEngine(0.1);
    engine.chain().lfo({ id: 'a' });
    expect(() => engine.select('#a').set({ frequency: 'fast' })).toThrow(/note length/);
    expect(engine.select('#a').param('frequency').value).toBe(2);
  });

  it('runs at the tempo in an offline render, before and after a bpm set', async () => {
    const rate = async (bpm: number, change?: number): Promise<number> => {
      const engine = await offlineEngine(4);
      engine.transport.bpm = bpm;
      engine.chain().lfo({ id: 'l', frequency: '1/4' }).to('main');
      if (change !== undefined) engine.transport.bpm = change;
      const audio = await engine.render();
      return measuredHz(audio.getChannelData(0));
    };
    expect(await rate(120)).toBeCloseTo(2, 2);
    expect(await rate(60)).toBeCloseTo(1, 2);
    expect(await rate(120, 90)).toBeCloseTo(1.5, 2);
    expect(await rate(120, 240)).toBeCloseTo(4, 2);
  });

  it('keeps the phase when the tempo moves: the oscillator frequency is glided, not restarted', async () => {
    const engine = await offlineEngine(1);
    engine.transport.bpm = 120;
    engine.chain().lfo({ id: 'l', frequency: '1/4' }).to('main');
    const f = engine.select('#l').param('frequency');
    engine.transport.bpm = 60;
    // The change is a 50 ms glide on the frequency, not a jump or a restart.
    expect(f.value).toBeCloseTo(1, 10);
    const audio = await engine.render();
    const data = audio.getChannelData(0);
    expect(Math.abs(data[0]!)).toBeLessThan(1e-3);
  });

  it('is shared by the synths lfoRate, and not by stepper', async () => {
    const engine = await offlineEngine(0.1);
    engine.transport.bpm = 120;
    engine.chain().monosynth({ id: 'm', lfoRate: '1/2' });
    engine.chain().polysynth({ id: 'p', lfoRate: '1/4' });
    const m = engine.select('#m').param('lfoRate');
    expect(m.value).toBeCloseTo(1, 10);
    expect(m.synced).toBe('1/2');
    expect(engine.select('#p').param('lfoRate').value).toBeCloseTo(2, 10);
    engine.transport.bpm = 60;
    expect(m.value).toBeCloseTo(0.5, 10);
    const inner = engine.select('#m').nodes[0]!.insideScope!.select('#lfo').param('frequency');
    expect(inner.value).toBeCloseTo(0.5, 10);
    engine.chain().stepper({ id: 's' });
    expect(() =>
      engine
        .select('#s')
        .param('depth')
        .set('1/4' as never),
    ).toThrow();
  });

  it('is described as data and applied again', async () => {
    const engine = await offlineEngine(0.1);
    engine.transport.bpm = 120;
    engine.chain().lfo({ id: 'a', frequency: '1/8d' });
    const data = engine.root.describe();
    const node = data.nodes.find((n) => n.id === 'a')!;
    expect(node.params!['frequency']).toBeCloseTo(1 / 0.375, 10);
    expect(node.synced).toEqual({ frequency: '1/8d' });
    const other = await offlineEngine(0.1);
    other.transport.bpm = 60;
    other.root.apply(data);
    const f = other.select('#a').param('frequency');
    expect(f.synced).toBe('1/8d');
    expect(f.value).toBeCloseTo(1 / 0.75, 10);
  });

  it('stops listening to the tempo when the node goes, or the rate is a number', async () => {
    const engine = await offlineEngine(0.1);
    expect(retimeListeners(engine)).toBe(false);
    engine.chain().lfo({ id: 'a', frequency: '1/4' });
    expect(retimeListeners(engine)).toBe(true);
    engine.select('#a').set({ frequency: 3 });
    expect(retimeListeners(engine)).toBe(false);
    engine.select('#a').set({ frequency: '1/4' });
    expect(retimeListeners(engine)).toBe(true);
    engine.select('#a').dispose();
    expect(retimeListeners(engine)).toBe(false);
  });
});

describe('synced lfo rate across the remote', () => {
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
    const remote = createRemote({
      ...structuredClone(link.state()),
      send: (message: RemoteMessage) => link.receive(structuredClone(message)),
    });
    holder.remote = remote;
    return { scope, __: remote.__ };
  }
  const tick = async () => {
    await Promise.resolve();
    await Promise.resolve();
  };

  it('carries a note length to the host and back, and follows the tempo', async () => {
    const { scope, __ } = await linked();
    __().lfo({ id: 'l', frequency: '1/4' });
    await tick();
    const host = scope.select('#l').param('frequency');
    const mirror = __('#l').param('frequency');
    expect(host.synced).toBe('1/4');
    expect(host.value).toBeCloseTo(2, 10);
    expect(mirror.synced).toBe('1/4');
    expect(mirror.value).toBeCloseTo(2, 10);
    __('#l').set({ frequency: '1/8d' });
    await tick();
    expect(host.synced).toBe('1/8d');
    expect(mirror.value).toBeCloseTo(1 / 0.375, 10);
    scope.transport.bpm = 60;
    await tick();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(host.value).toBeCloseTo(1 / 0.75, 10);
    expect(mirror.value).toBeCloseTo(1 / 0.75, 10);
    expect(mirror.synced).toBe('1/8d');
    __('#l').param('frequency').set(3);
    await tick();
    expect(host.synced).toBeNull();
    expect(mirror.synced).toBeNull();
    expect(mirror.value).toBe(3);
  });

  it('refuses a bad note length in the sandbox, as the host would', async () => {
    const { __ } = await linked();
    __().lfo({ id: 'l' });
    expect(() => __('#l').set({ frequency: 'later' })).toThrow(/note length/);
  });
});
