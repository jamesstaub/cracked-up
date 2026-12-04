import { afterEach, describe, expect, it } from 'vitest';
import { createEngine } from '../../src';
import type { Engine } from '../../src';
import { SAMPLE_RATE, makeBuffer, ones } from './setup';

/**
 * Voices fade in and out by default (2 ms in, 5 ms out), so a start, an end, a steal or a choke does
 * not click. These tests use the library's own sampler, with its defaults; most other tests use one
 * whose edges are hard (see `hardEdgedSampler`).
 */

async function engineOf(seconds: number): Promise<Engine> {
  const context = new OfflineAudioContext(1, Math.round(SAMPLE_RATE * seconds), SAMPLE_RATE);
  return createEngine({ context });
}

/** An engine with a sampler `s` playing a buffer of ones. */
async function playing(seconds: number, init: Record<string, unknown> = {}): Promise<Engine> {
  const engine = await engineOf(seconds);
  engine.buffers.add('ones', ones(seconds));
  engine
    .chain()
    .sampler({ id: 's', buffer: 'ones', ...init })
    .to('main');
  return engine;
}

/** The largest step between neighbouring samples of a range. */
function biggestJump(audio: AudioBuffer, from = 0, to = audio.length): number {
  const data = audio.getChannelData(0);
  let jump = 0;
  for (let i = Math.max(1, from); i < Math.min(to, data.length); i++) {
    jump = Math.max(jump, Math.abs(data[i]! - data[i - 1]!));
  }
  return jump;
}

const at = (audio: AudioBuffer, seconds: number): number =>
  audio.getChannelData(0)[Math.round(seconds * SAMPLE_RATE)]!;

// A 2 ms linear fade moves 1 / 96 per sample at 48 kHz; allow some slack on top.
const FADE_IN_STEP = 1 / (0.002 * SAMPLE_RATE) + 0.002;

describe('sampler fades', () => {
  it('fades in at the start, with no jump, and reaches full level', async () => {
    const engine = await playing(0.2);
    engine.select('#s').trigger({ at: 0.05 });
    const audio = await engine.render();
    expect(at(audio, 0.05)).toBeLessThan(0.02);
    expect(at(audio, 0.0515)).toBeGreaterThan(0.6);
    expect(at(audio, 0.0525)).toBeCloseTo(1, 3);
    expect(biggestJump(audio)).toBeLessThan(FADE_IN_STEP);
  });

  it('fades out ending at the end of the region, with no jump', async () => {
    const engine = await playing(0.2);
    engine.select('#s').setOption('buffer', 'ones');
    engine.select('#s').set({ start: 0.05, end: 0.1 });
    engine.select('#s').trigger({ at: 0.05 });
    const audio = await engine.render();
    // The region lasts 0.05 s: full level before its last 5 ms, nearly nothing at its end.
    expect(at(audio, 0.09)).toBeCloseTo(1, 3);
    expect(at(audio, 0.0999)).toBeLessThan(0.05);
    expect(at(audio, 0.11)).toBe(0);
    expect(biggestJump(audio)).toBeLessThan(FADE_IN_STEP);
  });

  it('with fadeIn and fadeOut 0 is the old hard edge, to the sample', async () => {
    const engine = await playing(0.2, { fadeIn: 0, fadeOut: 0, end: 0.05 });
    engine.select('#s').trigger({ at: 0.05 });
    const audio = await engine.render();
    const first = Math.round(0.05 * SAMPLE_RATE);
    const last = first + Math.round(0.05 * SAMPLE_RATE);
    const data = audio.getChannelData(0);
    expect(data[first - 1]).toBe(0);
    for (let i = first; i < last; i++) expect(data[i]).toBe(1);
    expect(data[last]).toBe(0);
  });

  it('can be set per trigger, and the trigger wins', async () => {
    const engine = await playing(0.2, { fadeIn: 0, fadeOut: 0 });
    engine.select('#s').trigger({ at: 0.02 }).trigger({ at: 0.1, fadeIn: 0.02 });
    const audio = await engine.render();
    expect(at(audio, 0.02)).toBe(1);
    // Choked by the second trigger with a hard edge, since the node's fadeOut is 0.
    expect(at(audio, 0.1)).toBeLessThan(0.01);
    expect(at(audio, 0.11)).toBeCloseTo(0.5, 1);
  });

  it('a choked voice fades over fadeOut from the moment it is cut', async () => {
    const engine = await playing(0.3);
    engine.select('#s').trigger({ at: 0 });
    engine.select('#s').release({ at: 0.1 });
    const audio = await engine.render();
    expect(at(audio, 0.0999)).toBeCloseTo(1, 3);
    expect(at(audio, 0.1025)).toBeCloseTo(0.5, 1);
    expect(at(audio, 0.106)).toBe(0);
    expect(biggestJump(audio, Math.round(0.09 * SAMPLE_RATE))).toBeLessThan(FADE_IN_STEP);
    // With no fade it is dead at once, as before.
    const hard = await playing(0.3, { fadeOut: 0, fadeIn: 0 });
    hard.select('#s').trigger({ at: 0 });
    hard.select('#s').release({ at: 0.1 });
    const old = await hard.render();
    expect(at(old, 0.0999)).toBe(1);
    expect(at(old, 0.1)).toBe(0);
  });

  it('a choke in the middle of the fade-in fades out from the level it had reached', async () => {
    const engine = await playing(0.2);
    engine.select('#s').trigger({ at: 0.05 });
    engine.select('#s').release({ at: 0.051 });
    const audio = await engine.render();
    expect(biggestJump(audio)).toBeLessThan(FADE_IN_STEP);
    expect(at(audio, 0.1)).toBe(0);
  });

  it('a voice cut by the voice limit fades out and stops counting at once', async () => {
    const engine = await playing(0.3, { choke: false, voices: 1 });
    engine.select('#s').trigger({ at: 0.0 }).trigger({ at: 0.1 });
    const node = engine.select('#s').first()!;
    // Counted before rendering, while the voices are still known: the first is cut at 0.1 and, though
    // it is still heard fading out, no longer counts as sounding.
    expect([0.0999, 0.1001, 0.2].map((time) => node.activeVoices(time))).toEqual([1, 1, 1]);
    const audio = await engine.render();
    // The first fades out as the second fades in: the sum never jumps, and never leaves 1 by much.
    expect(biggestJump(audio, Math.round(0.09 * SAMPLE_RATE))).toBeLessThan(FADE_IN_STEP);
    expect(at(audio, 0.15)).toBeCloseTo(1, 3);
    // Voices not yet counted as sounding: one at 0.1002 (the first fading out does not count).
  });

  it('shortens fades that are longer than half a short voice, so they meet', async () => {
    const engine = await playing(0.2, { start: 0, end: 0.004, fadeIn: 0.05, fadeOut: 0.05 });
    engine.select('#s').trigger({ at: 0.05 });
    const audio = await engine.render();
    const data = audio.getChannelData(0);
    const peak = Math.max(...data);
    expect(peak).toBeGreaterThan(0.95);
    expect(peak).toBeLessThanOrEqual(1);
    expect(at(audio, 0.05)).toBeLessThan(0.02);
    expect(at(audio, 0.052)).toBeGreaterThan(0.95);
    expect(at(audio, 0.0539)).toBeLessThan(0.1);
    expect(biggestJump(audio)).toBeLessThan(1 / (0.002 * SAMPLE_RATE) + 0.01);
  });

  it('fades out before the end of the region at the voice speed, not the buffer time', async () => {
    const engine = await playing(0.3, { end: 0.1 });
    engine.select('#s').trigger({ at: 0.05, speed: 2 });
    const audio = await engine.render();
    // 0.1 s of sound at double speed lasts 0.05 s: it ends at 0.1.
    expect(at(audio, 0.09)).toBeCloseTo(1, 2);
    expect(at(audio, 0.0999)).toBeLessThan(0.1);
    expect(at(audio, 0.105)).toBeLessThan(0.01);
  });

  it('follows a change of speed that moves the end of the region', async () => {
    const engine = await playing(0.3, { end: 0.1 });
    engine.select('#s').trigger({ at: 0.0 });
    engine.select('#s').set({ speed: 0.5 }, { at: 0.05 });
    const audio = await engine.render();
    // 0.05 s at speed 1 plays half the region, the other half at half speed takes 0.1 s more.
    expect(at(audio, 0.14)).toBeCloseTo(1, 2);
    expect(at(audio, 0.2)).toBeLessThan(0.02);
  });

  it("'hann' makes a raised-cosine window", async () => {
    const engine = await playing(0.3, { fadeIn: 0.02, fadeShape: 'hann' });
    engine.select('#s').trigger({ at: 0.05 });
    engine.select('#s').trigger({ at: 0.15, fadeShape: 'linear' });
    const audio = await engine.render();
    expect(at(audio, 0.05 + 0.005)).toBeCloseTo(0.5 - 0.5 * Math.cos(Math.PI / 4), 1);
    expect(at(audio, 0.05 + 0.01)).toBeCloseTo(0.5, 1);
    expect(at(audio, 0.05 + 0.02)).toBeCloseTo(1, 2);
  });

  it('does not fade at each turn of a loop, only when the loop ends', async () => {
    const engine = await playing(0.5, { loop: true, loopStart: 0, loopEnd: 0.01 });
    engine.select('#s').trigger({ at: 0 });
    engine.select('#s').release({ at: 0.3 });
    const audio = await engine.render();
    for (let t = 0.01; t < 0.29; t += 0.0013) expect(at(audio, t)).toBeCloseTo(1, 5);
    expect(at(audio, 0.3025)).toBeCloseTo(0.5, 1);
    expect(at(audio, 0.31)).toBe(0);
  });

  it('plays on to the end of its region and fades out when a loop is switched off', async () => {
    const engine = await playing(0.5, { loop: true, loopStart: 0, loopEnd: 0.05, end: 0.1 });
    engine.select('#s').trigger({ at: 0 });
    engine.select('#s').set({ loop: false }, { at: 0.12 });
    const audio = await engine.render();
    expect(at(audio, 0.1)).toBeCloseTo(1, 3);
    // From 0.12 it is at 0.02 of the loop, and plays the remaining 0.08 s: ends near 0.2.
    expect(at(audio, 0.19)).toBeCloseTo(1, 2);
    expect(at(audio, 0.2005)).toBeLessThan(0.05);
    expect(at(audio, 0.22)).toBe(0);
    expect(biggestJump(audio)).toBeLessThan(FADE_IN_STEP);
  });

  it('plays reversed and by slice with the same fades', async () => {
    const engine = await engineOf(0.3);
    engine.buffers.add(
      'up',
      makeBuffer(0.2, () => 1),
    );
    engine.chain().sampler({ id: 's', buffer: 'up', reverse: true }).to('main');
    engine.select('#s').trigger({ at: 0.05 });
    engine.select('#s').trigger({ at: 0.2, slice: 1 });
    const audio = await engine.render();
    expect(at(audio, 0.05)).toBeLessThan(0.02);
    expect(at(audio, 0.1)).toBeCloseTo(1, 3);
    expect(biggestJump(audio, 0, Math.round(0.19 * SAMPLE_RATE))).toBeLessThan(FADE_IN_STEP);
  });

  describe('grains', () => {
    // 50 grains a second, each 100 ms with a 30 ms hann window, so about five overlap.
    const GRAINS = 100;

    const play = async (engine: Engine): Promise<void> => {
      engine.select('#s').set({ fadeIn: 0.03, fadeOut: 0.03, fadeShape: 'hann' });
      for (let i = 0; i < GRAINS; i++) {
        engine.select('#s').trigger({
          at: 0.02 * i,
          start: 0.01 * (i % 7),
          end: 0.01 * (i % 7) + 0.1,
          speed: 1 + (i % 3) * 0.25,
        });
      }
    };

    it('sum without clicks', async () => {
      const engine = await playing(2.5, { choke: false, voices: 32 });
      await play(engine);
      const audio = await engine.render();
      // Windows of 30 ms in and out: no step bigger than a fraction of the level of the overlap.
      // A grain's own window moves at most 0.003 a sample; with five overlapping the sum moves a
      // few times that. Firefox's resampler adds a jitter of about 0.05 for a few samples where a
      // voice with a speed other than 1 starts, so the bound is not tighter than this.
      expect(biggestJump(audio)).toBeLessThan(0.12);
      expect(Math.max(...audio.getChannelData(0))).toBeLessThan(8);
    });

    it('free their nodes: the count does not grow with the number of grains', async () => {
      const live = new Set<GainNode>();
      const Original = globalThis.GainNode;
      class Counted extends Original {
        constructor(context: BaseAudioContext, options?: GainOptions) {
          super(context, options);
          live.add(this);
        }
        override disconnect(...args: unknown[]): void {
          live.delete(this);
          (super.disconnect as (...a: unknown[]) => void)(...args);
        }
      }
      globalThis.GainNode = Counted as unknown as typeof GainNode;
      try {
        const sizes: number[] = [];
        for (const grains of [100, 600]) {
          live.clear();
          const engine = await playing(grains * 0.0167 + 0.5, { choke: false, voices: 32 });
          engine.select('#s').set({ fadeIn: 0.01, fadeOut: 0.01 });
          for (let i = 0; i < grains; i++) {
            engine.select('#s').trigger({ at: i / 60, end: 0.1 });
          }
          await engine.render();
          await new Promise((resolve) => setTimeout(resolve, 200));
          sizes.push(live.size);
        }
        // 600 grains (10 seconds at 60 a second) leave no more behind than 100.
        expect(sizes[1]!).toBeLessThanOrEqual(sizes[0]! + 2);
        expect(sizes[1]!).toBeLessThan(40);
      } finally {
        globalThis.GainNode = Original;
      }
    });
  });

  afterEach(() => undefined);
});
