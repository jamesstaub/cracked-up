import { describe, expect, it } from 'vitest';
import { createEngine } from '../../src';
import type { Engine } from '../../src';
import { SAMPLE_RATE, hardEdgedSampler, makeBuffer, offlineEngine } from '../core/setup';
import { identical, samples } from './util';

/** A buffer whose sample is its own time in seconds: a ramp from 0 up by 1 per second. */
const ramp = (seconds: number): AudioBuffer => makeBuffer(seconds, (_index, time) => time);

type Reading = { time: number; value: number };

/** Listens to a poll and collects what it reports. */
function collect(engine: Engine, selector = '#p'): Reading[] {
  const readings: Reading[] = [];
  engine
    .select(selector)
    .first()!
    .on('value', (value, time) => readings.push({ time, value }));
  return readings;
}

/** An engine playing a ramp from time 0, through a poll with the id `p`, to `main`. */
async function rampEngine(
  seconds: number,
  poll: Record<string, unknown> = {},
  toMain = true,
): Promise<Engine> {
  const engine = await offlineEngine(seconds);
  engine.buffers.add('ramp', ramp(seconds));
  const chain = engine
    .chain()
    .sampler({ id: 's', buffer: 'ramp' })
    .poll({ id: 'p', ...poll });
  if (toMain) chain.to('main');
  engine.select('#s').trigger({ at: 0 });
  return engine;
}

describe('poll', () => {
  it('reads a ramp at the interval: the values are the sample times, the times are exact', async () => {
    const engine = await rampEngine(1, { interval: 50 });
    const readings = collect(engine);
    await engine.render();
    // Every 50 ms from 0 up to the last one before the end.
    expect(readings).toHaveLength(20);
    // The first is at the first block the browser runs: 0, or in Safari sometimes one block (3 ms) later.
    const first = readings[0]!.time;
    expect(first).toBeLessThan(0.004);
    readings.forEach((reading, index) => {
      expect(reading.time).toBeCloseTo(first + index * 0.05, 9);
      // The ramp is its own clock: the value is the time of the sample that was read.
      expect(reading.value).toBeCloseTo(reading.time, 4);
    });
    expect(engine.select('#p').first()!.value).toBeCloseTo(0.95, 4);
  });

  it('has a latest value, 0 until the first reading and null on other nodes', async () => {
    const engine = await rampEngine(0.2);
    expect(engine.select('#p').first()!.value).toBe(0);
    expect(engine.select('#s').first()!.value).toBeNull();
    expect(() =>
      engine
        .select('#s')
        .first()!
        .on('value', () => undefined),
    ).toThrow(/only a poll/i);
    await engine.render();
    expect(engine.select('#p').first()!.value).toBeGreaterThan(0);
  });

  it('passes the signal on unchanged, to the bit', async () => {
    const render = async (withPoll: boolean): Promise<Float32Array> => {
      const engine = await offlineEngine(0.5);
      engine.buffers.add(
        'ramp',
        makeBuffer(0.5, (index) => Math.sin(index * 0.01) * 0.7),
      );
      const source = engine.chain().sampler({ id: 's', buffer: 'ramp' });
      (withPoll ? source.poll({ interval: 5 }) : source).to('main');
      engine.select('#s').trigger({ at: 0 });
      return samples(await engine.render());
    };
    expect(identical(await render(true), await render(false))).toBe(true);
  });

  it('keeps reading at the end of a chain, with nothing after it', async () => {
    const engine = await rampEngine(0.5, { interval: 50 }, false);
    const readings = collect(engine);
    await engine.render();
    expect(readings).toHaveLength(10);
    expect(readings[9]!.value).toBeCloseTo(0.45, 4);
  });

  it('reads an lfo chained straight into it, and the lfo can go on to drive a parameter', async () => {
    const engine = await offlineEngine(1);
    engine.chain().sine({ frequency: 440 }).gain({ id: 'target', gain: 0.1 }).to('main');
    engine.select('#target').trigger({ at: 0 });
    engine
      .chain()
      .lfo({ id: 'wobble', frequency: 1, depth: 1 })
      .poll({ id: 'p', interval: 50 })
      .modulate('#target', 'gain');
    const readings = collect(engine);
    await engine.render();
    expect(readings).toHaveLength(20);
    // A sine of 1 Hz, sampled every 50 ms: value = sin(2 pi t).
    for (const { time, value } of readings) {
      expect(value).toBeCloseTo(Math.sin(2 * Math.PI * time), 2);
    }
    // The signal reached the parameter as well: the node it modulates has the poll as a modulator.
    expect(
      engine
        .select('#target')
        .param('gain')
        .modulators.map((m) => m.source.id),
    ).toEqual(['p']);
  });

  it('reads a parameter the way it is driven: the modulator chain feeding it', async () => {
    const engine = await offlineEngine(1);
    engine.chain().sine({ id: 'tone', frequency: 440 }).gain(0.5).lowpass({ id: 'f' }).to('main');
    // The lfo moves the filter's frequency by up to +-1000 Hz; the poll sees that offset.
    engine
      .chain()
      .lfo({ id: 'sweep', frequency: 2, depth: 1000 })
      .poll({ id: 'p', interval: 25 })
      .modulate('#f', 'frequency');
    const readings = collect(engine);
    await engine.render();
    expect(readings).toHaveLength(40);
    const values = readings.map((reading) => reading.value);
    expect(Math.max(...values)).toBeGreaterThan(900);
    expect(Math.min(...values)).toBeLessThan(-900);
  });

  it('follows an envelope built from existing nodes: square the signal, then lowpass it', async () => {
    const engine = await offlineEngine(1);
    // 200 Hz at 0.8 for the first half second, then silence.
    engine.buffers.add(
      'burst',
      makeBuffer(1, (_index, time) => (time < 0.5 ? 0.8 * Math.sin(2 * Math.PI * 200 * time) : 0)),
    );
    const source = engine.chain().sampler({ id: 's', buffer: 'burst' });
    // A signal into a gain node's own gain parameter multiplies it by itself.
    source
      .gain({ id: 'square', gain: 0 })
      .lowpass({ frequency: 20 })
      .poll({ id: 'env', interval: 50 });
    source.modulate('#square', 'gain');
    engine.select('#s').trigger({ at: 0 });
    const readings = collect(engine, '#env');
    await engine.render();
    const at = (seconds: number) =>
      readings.find((reading) => Math.abs(reading.time - seconds) < 0.001)!.value;
    // The mean of the squared sine is 0.8^2 / 2 = 0.32 once the lowpass has caught up.
    expect(at(0.4)).toBeGreaterThan(0.27);
    expect(at(0.4)).toBeLessThan(0.37);
    expect(Math.abs(at(0.95))).toBeLessThan(0.02);
  });

  describe('modes', () => {
    /** A 100 Hz sine of amplitude 0.6, a whole number of cycles in each 50 ms. */
    const tone = (): AudioBuffer =>
      makeBuffer(1, (_index, time) => 0.6 * Math.sin(2 * Math.PI * 100 * time));

    const withMode = async (mode: 'last' | 'peak' | 'rms', buffer = tone()): Promise<Reading[]> => {
      const engine = await offlineEngine(1);
      engine.buffers.add('tone', buffer);
      engine.chain().sampler({ id: 's', buffer: 'tone' }).poll({ id: 'p', mode }).to('main');
      engine.select('#s').trigger({ at: 0 });
      const readings = collect(engine);
      await engine.render();
      return readings;
    };

    it("'rms' gives the root mean square of the interval, reported at its end", async () => {
      const readings = await withMode('rms');
      // The first reading is an interval after the start: it covers 0 to 50 ms.
      expect(readings).toHaveLength(19);
      expect(readings[0]!.time).toBeGreaterThanOrEqual(0.05);
      expect(readings[0]!.time).toBeLessThan(0.054);
      for (const { value } of readings) expect(value).toBeCloseTo(0.6 / Math.SQRT2, 3);
    });

    it("'peak' gives the largest size the signal reached in the interval", async () => {
      const readings = await withMode('peak');
      expect(readings).toHaveLength(19);
      for (const { value } of readings) expect(value).toBeCloseTo(0.6, 3);
      // Sizes, not signs: a negative-going signal reads the same.
      const negative = await withMode(
        'peak',
        makeBuffer(1, (_index, time) => -0.6 * Math.sin(2 * Math.PI * 100 * time)),
      );
      for (const { value } of negative) expect(value).toBeCloseTo(0.6, 3);
    });

    it('can be changed while running', async () => {
      const engine = await rampEngine(1, { interval: 50 });
      engine.select('#p').set({ mode: 'rms' }, { at: 0.5 });
      const readings = collect(engine);
      await engine.render();
      // Last-sample readings of the ramp are its time; rms of a ramp over 50 ms is a little below
      // the time at the end of the window.
      const before = readings.filter((r) => r.time < 0.5);
      const after = readings.filter((r) => r.time > 0.6);
      before.forEach((r) => expect(r.value).toBeCloseTo(r.time, 3));
      after.forEach((r) => {
        expect(r.value).toBeLessThan(r.time);
        expect(r.value).toBeGreaterThan(r.time - 0.05);
      });
    });
  });

  it('treats a signal with several channels as their average', async () => {
    const context = new OfflineAudioContext(2, SAMPLE_RATE / 2, SAMPLE_RATE);
    const engine = await createEngine({ context, nodes: [hardEdgedSampler] });
    const stereo = new AudioBuffer({
      length: SAMPLE_RATE / 2,
      numberOfChannels: 2,
      sampleRate: SAMPLE_RATE,
    });
    stereo.getChannelData(0).fill(1);
    stereo.getChannelData(1).fill(0.2);
    engine.buffers.add('stereo', stereo);
    engine
      .chain()
      .sampler({ id: 's', buffer: 'stereo' })
      .poll({ id: 'p', interval: 100 })
      .to('main');
    engine.select('#s').trigger({ at: 0 });
    const readings = collect(engine);
    const audio = await engine.render();
    expect(readings.length).toBeGreaterThan(3);
    for (const { value } of readings) expect(value).toBeCloseTo(0.6, 5);
    // The signal itself stays stereo.
    expect(audio.getChannelData(0)[1000]).toBeCloseTo(1, 5);
    expect(audio.getChannelData(1)[1000]).toBeCloseTo(0.2, 5);
  });

  describe('interval', () => {
    const gaps = (readings: Reading[]): number[] =>
      readings.slice(1).map((reading, i) => reading.time - readings[i]!.time);

    it('changes while running, from the time it is set', async () => {
      const engine = await rampEngine(1, { interval: 50 });
      engine.select('#p').set({ interval: 100 }, { at: 0.5 });
      const readings = collect(engine);
      await engine.render();
      const early = readings.filter((r) => r.time <= 0.451);
      const late = readings.filter((r) => r.time >= 0.549);
      gaps(early).forEach((gap) => expect(gap).toBeCloseTo(0.05, 3));
      gaps(late).forEach((gap) => expect(gap).toBeCloseTo(0.1, 3));
      // Nothing is lost or doubled at the change: the next reading is one new interval after the last.
      const around = readings.filter((r) => r.time > 0.44 && r.time < 0.66).map((r) => r.time);
      expect(around.length).toBeLessThanOrEqual(4);
    });

    it('a shorter interval takes effect at once, not after the old one has run out', async () => {
      const engine = await rampEngine(1.5, { interval: 1000 });
      engine.select('#p').set({ interval: 50 }, { at: 0.2 });
      const readings = collect(engine);
      await engine.render();
      // Without that the next reading after the one at 0 would be at 1 s.
      expect(readings.filter((r) => r.time < 0.5).length).toBeGreaterThan(4);
    });

    it('is held at 5 ms at the least', async () => {
      const engine = await rampEngine(0.2, { interval: 1 });
      const readings = collect(engine);
      await engine.render();
      gaps(readings).forEach((gap) => expect(gap).toBeGreaterThan(0.0049));
    });

    it('takes a note length and follows the tempo', async () => {
      const engine = await rampEngine(1, { interval: '1/16' });
      const param = engine.select('#p').param('interval');
      // A sixteenth at 120 bpm is 125 ms.
      expect(param.value).toBeCloseTo(125, 6);
      expect(param.synced).toBe('1/16');
      engine.transport.bpm = 240;
      expect(param.value).toBeCloseTo(62.5, 6);
      const readings = collect(engine);
      await engine.render();
      expect(readings.length).toBeGreaterThan(14);
    });
  });

  describe('active', () => {
    it('stops the readings when off and starts them again when on', async () => {
      const engine = await rampEngine(1, { interval: 50 });
      engine.select('#p').set({ active: false }, { at: 0.3 }).set({ active: true }, { at: 0.6 });
      const readings = collect(engine);
      await engine.render();
      const times = readings.map((reading) => reading.time);
      expect(times.filter((time) => time > 0.3 && time < 0.599)).toEqual([]);
      expect(times.filter((time) => time <= 0.3).length).toBeGreaterThan(4);
      // A new interval starts at once when it is turned on again.
      const resumed = times.find((time) => time >= 0.599)!;
      expect(resumed).toBeCloseTo(0.6, 2);
      expect(times.filter((time) => time >= 0.599).length).toBeGreaterThan(6);
    });

    it('can start off, and the signal passes either way', async () => {
      const engine = await rampEngine(0.5, { active: false });
      const readings = collect(engine);
      const audio = await engine.render();
      expect(readings).toEqual([]);
      expect(audio.getChannelData(0)[12000]).toBeCloseTo(0.25, 3);
    });
  });

  describe('when a script is run again', () => {
    const script =
      (events: string[], tag: string, interval = 100) =>
      (__: import('../../src').ScopeApi) => {
        __.transport.bpm = 120;
        __().lfo({ id: 'lfo', frequency: 1 }).poll({ id: 'watch', interval });
        __('#watch')
          .first()!
          .on('value', () => events.push(tag));
      };

    it('keeps the node and has one set of listeners, the last run its own', async () => {
      const engine = await offlineEngine(1);
      const events: string[] = [];
      await engine.root.build(script(events, 'first'));
      const node = engine.select('#watch').first()!;
      const result = await engine.root.build(script(events, 'second'));
      await engine.root.build(script(events, 'third'));
      expect(engine.select('#watch').first()).toBe(node);
      expect(result.unchanged.map((n) => n.id)).toContain('watch');
      await engine.render();
      // Ten readings in a second at 100 ms, each heard once and only by the last run's listener.
      expect(events).toHaveLength(10);
      expect(new Set(events)).toEqual(new Set(['third']));
    });

    it('takes a changed interval on the kept node', async () => {
      const engine = await offlineEngine(1);
      const events: string[] = [];
      await engine.root.build(script(events, 'a', 100));
      const node = engine.select('#watch').first()!;
      await engine.root.build(script(events, 'b', 250));
      expect(engine.select('#watch').first()).toBe(node);
      expect(node.param('interval').value).toBe(250);
      await engine.render();
      expect(events).toHaveLength(4);
    });

    it('drops the listener of a run that no longer asks for it', async () => {
      const engine = await offlineEngine(1);
      const events: string[] = [];
      await engine.root.build(script(events, 'first'));
      await engine.root.build((__) => {
        __().lfo({ id: 'lfo', frequency: 1 }).poll({ id: 'watch', interval: 100 });
      });
      await engine.render();
      expect(events).toEqual([]);
    });

    it('leaves the last run in place when a run fails', async () => {
      const engine = await offlineEngine(1);
      const events: string[] = [];
      await engine.root.build(script(events, 'good'));
      await expect(
        engine.root.build((__) => {
          script(events, 'bad')(__);
          throw new Error('no');
        }),
      ).rejects.toThrow();
      await engine.render();
      expect(events).toHaveLength(10);
      expect(new Set(events)).toEqual(new Set(['good']));
    });
  });

  describe('unsubscribing and disposing', () => {
    it('stops calling a listener that was removed', async () => {
      const engine = await rampEngine(0.5);
      const kept: number[] = [];
      const removed: number[] = [];
      engine
        .select('#p')
        .first()!
        .on('value', (value) => kept.push(value));
      const off = engine
        .select('#p')
        .first()!
        .on('value', (value) => removed.push(value));
      off();
      await engine.render();
      expect(kept).toHaveLength(10);
      expect(removed).toEqual([]);
    });

    it('stops everything when disposed, and does not hold up the render', async () => {
      const engine = await rampEngine(0.5);
      const readings = collect(engine);
      const node = engine.select('#p').first()!;
      node.dispose();
      const started = performance.now();
      await engine.render();
      expect(performance.now() - started).toBeLessThan(1500);
      expect(readings).toEqual([]);
      expect(node.disposed).toBe(true);
      expect(engine.select('#p').length).toBe(0);
    });
  });

  it('delivers every reading before render() resolves', async () => {
    // Firefox has handed over only a few messages by the time startRendering() resolves; render() waits
    // for the processor's last message, so the count is complete in every browser.
    const engine = await rampEngine(2, { interval: 10 });
    const readings = collect(engine);
    await engine.render();
    expect(readings).toHaveLength(200);
    readings.forEach((reading, index) =>
      expect(reading.time).toBeCloseTo(readings[0]!.time + index * 0.01, 9),
    );
  });

  // VITE_SKIP_LIVE_AUDIO is set where there may be no sound device at all (the release checks on GitHub).
  const isChromium =
    /Chrome\//.test(navigator.userAgent) &&
    !(import.meta as { env?: Record<string, string | undefined> }).env?.['VITE_SKIP_LIVE_AUDIO'];

  it.skipIf(!isChromium)('keeps reading on a live context with the transport stopped', async () => {
    const context = new AudioContext();
    try {
      await context.resume();
      const engine = await createEngine({ context, nodes: [hardEdgedSampler] });
      engine.chain().lfo({ id: 'l', frequency: 2 }).poll({ id: 'p', interval: 20 });
      const readings = collect(engine);
      expect(engine.transport.state).toBe('stopped');
      // Wait for some readings (a busy machine may start the audio late).
      for (let waited = 0; readings.length < 20 && waited < 5000; waited += 50) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      expect(readings.length).toBeGreaterThanOrEqual(20);
      // In order on the audio clock, never closer than one interval, and one interval apart as a
      // rule. A live context on a busy machine can drop audio, and the clock then moves on without
      // the worklet having run, so a single gap may be longer: the typical gap is what is judged.
      const gaps = readings.slice(1).map((reading, i) => reading.time - readings[i]!.time);
      gaps.forEach((gap) => expect(gap).toBeGreaterThan(0.02 - 0.005));
      const typical = [...gaps].sort((a, b) => a - b)[Math.floor(gaps.length / 2)]!;
      expect(typical).toBeCloseTo(0.02, 2);
      const last = readings[readings.length - 1]!.time;
      expect(last).toBeLessThanOrEqual(context.currentTime);
      // Disposed: no more messages.
      engine.select('#p').dispose();
      const count = readings.length;
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(readings.length).toBe(count);
      engine.dispose();
    } finally {
      await context.close();
    }
  });

  it('keeps its rate when the interval is not a whole number of frames', async () => {
    const engine = await rampEngine(0.5, { interval: 33.3 });
    const readings = collect(engine);
    await engine.render();
    expect(readings.length).toBeGreaterThan(13);
    // The first reading is at the first block the browser runs (usually 0; Safari may be a block late).
    const first = readings[0]!.time;
    expect(first).toBeLessThan(0.01);
    readings.forEach((reading, n) => {
      expect(Math.abs(reading.time - first - n * 0.0333)).toBeLessThan(1 / SAMPLE_RATE + 1e-9);
    });
  });
});
