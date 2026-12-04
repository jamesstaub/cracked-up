import { describe, expect, it } from 'vitest';
import { SAMPLE_RATE, makeBuffer, offlineEngine, ones } from './setup';

const at = (seconds: number) => Math.round(seconds * SAMPLE_RATE);
/** One second whose every sample holds its own time, so a render says where in the sound it was. */
const ramp = () => makeBuffer(1, (_i, t) => t);

describe('sampler loop switched off while sounding', () => {
  it('lets a sounding voice play on to the end of its region and stop', async () => {
    const engine = await offlineEngine(2);
    engine
      .chain()
      .sampler({ id: 's', buffer: ones(0.5), loop: true })
      .to('main');
    const s = engine.select('#s');
    s.trigger({ at: 0 });
    s.set({ loop: false }, { at: 0.8 });
    const data = (await engine.render()).getChannelData(0);
    // 0.8 s is inside the third pass of the half-second sound; it ends with that pass, at 1.0 s
    expect(data[at(0.7)]).toBe(1);
    expect(data[at(0.95)]).toBe(1);
    expect(data[at(1.05)]).toBe(0);
    expect(Math.max(...data.subarray(at(1.05)))).toBe(0);
  });

  it('plays a looped part out through the rest of the region, not just to the loop end', async () => {
    const engine = await offlineEngine(2);
    engine
      .chain()
      .sampler({
        id: 's',
        buffer: ramp(),
        start: 0.1,
        end: 0.6,
        loop: true,
        loopStart: 0.2,
        loopEnd: 0.3,
      })
      .to('main');
    const s = engine.select('#s');
    s.trigger({ at: 0 });
    // 0.1 s in the buffer's play: from 0.1 to 0.3 it is 0.2 s, then back to 0.2; at 0.55 s of time it is at 0.25
    s.set({ loop: false }, { at: 0.55 });
    const data = (await engine.render()).getChannelData(0);
    expect(data[at(0.549)]).toBeGreaterThanOrEqual(0.2);
    expect(data[at(0.549)]).toBeLessThan(0.3);
    // after the switch it goes on from where it was, past 0.3 to 0.6, then silence
    expect(data[at(0.58)]).toBeCloseTo(0.28, 3);
    const last = Math.max(...data.subarray(at(0.55), at(1.9)));
    expect(last).toBeLessThan(0.6 + 1e-6);
    expect(data[at(0.85)]).toBeGreaterThan(0.5);
    expect(data[at(0.95)]).toBe(0);
  });

  it('does not touch a voice that was triggered with its own loop', async () => {
    const engine = await offlineEngine(2);
    engine
      .chain()
      .sampler({ id: 's', buffer: ones(0.5) })
      .to('main');
    const s = engine.select('#s');
    s.trigger({ at: 0, loop: true });
    s.set({ loop: false }, { at: 0.8 });
    const data = (await engine.render()).getChannelData(0);
    expect(data[at(1.8)]).toBe(1);
  });

  it('can still be released, stopped by duration, choked and silenced', async () => {
    for (const how of ['release', 'duration', 'choke', 'silence']) {
      const engine = await offlineEngine(2);
      engine
        .chain()
        .sampler({ id: 'l', buffer: ones(0.5), loop: true })
        .to('main');
      const l = engine.select('#l');
      l.trigger({ at: 0, ...(how === 'duration' ? { duration: 1.2 } : {}) });
      if (how === 'release') l.release({ at: 1.2 });
      if (how === 'choke') l.trigger({ at: 1.2, duration: 0.001 });
      if (how === 'silence') engine.transport.at(1.2 / 0.5, () => engine.stopAll({ fade: 0.001 }));
      if (how === 'silence') {
        engine.transport.bpm = 120;
        engine.transport.start();
      }
      const data = (await engine.render()).getChannelData(0);
      expect(data[at(1.1)], how).toBe(1);
      expect(data[at(1.6)], how).toBe(0);
    }
  });
});

/** Renders `seconds` of a sampler of the given buffer, after `play` has scheduled what it does. */
async function render(
  buffer: AudioBuffer,
  init: Record<string, unknown>,
  play: (
    s: ReturnType<Awaited<ReturnType<typeof offlineEngine>>['select']>,
    e: Awaited<ReturnType<typeof offlineEngine>>,
  ) => void,
  seconds = 2,
) {
  const engine = await offlineEngine(seconds);
  engine
    .chain()
    .sampler({ id: 's', buffer, ...init })
    .to('main');
  play(engine.select('#s'), engine);
  return (await engine.render()).getChannelData(0).slice();
}

describe('sampler parameter changes on sounding voices', () => {
  it('ends a loop on time at speed 2, and after a speed change', async () => {
    // 0.3 s at speed 2 is 0.6 s of sound: round once, 0.1 s in; 0.4 s left is 0.2 s of time
    const fast = await render(ones(0.5), { loop: true, speed: 2 }, (s) => {
      s.trigger({ at: 0 });
      s.set({ loop: false }, { at: 0.3 });
    });
    // Resampling at another speed may overshoot a flat buffer a little (Firefox: 1.0007), so "sounding" is near 1.
    expect(fast[at(0.49)]).toBeCloseTo(1, 2);
    expect(fast[at(0.52)]).toBe(0);
    // slowed to 1 at 0.4 s: 0.1 s in the sound at 0.3, 0.2 s more at 2x, then 0.2 s left at 1x
    const slowed = await render(ones(0.5), { loop: true, speed: 2 }, (s) => {
      s.trigger({ at: 0 });
      s.set({ loop: false }, { at: 0.3 });
      s.set({ speed: 1 }, { at: 0.4 });
    });
    expect(slowed[at(0.59)]).toBeCloseTo(1, 2);
    expect(slowed[at(0.62)]).toBe(0);
  });

  it('keeps a voice that turned its loop off from looping again when loop goes back on', async () => {
    const data = await render(ones(0.5), { loop: true }, (s) => {
      s.trigger({ at: 0 });
      s.set({ loop: false }, { at: 0.2 });
      s.set({ loop: true }, { at: 0.3 });
    });
    expect(data[at(0.45)]).toBe(1);
    expect(data[at(0.6)]).toBe(0);
  });

  it('turning loop on affects only the triggers after it', async () => {
    const data = await render(ones(0.5), {}, (s) => {
      s.trigger({ at: 0 });
      s.set({ loop: true }, { at: 0.2 });
      s.trigger({ at: 1, choke: undefined });
    });
    expect(data[at(0.6)]).toBe(0);
    expect(data[at(1.9)]).toBe(1);
  });

  it('turning loop off before a scheduled trigger starts makes it play once', async () => {
    const data = await render(ones(0.5), { loop: true }, (s) => {
      s.trigger({ at: 0.5 });
      s.set({ loop: false }, { at: 0.2 });
    });
    expect(data[at(0.9)]).toBe(1);
    expect(data[at(1.1)]).toBe(0);
  });

  it('release and duration still stop a voice whose loop was turned off, and release before the change wins', async () => {
    const released = await render(ones(0.5), { loop: true }, (s) => {
      s.trigger({ at: 0 });
      s.set({ loop: false }, { at: 0.3 });
      s.release({ at: 0.4 });
    });
    expect(released[at(0.35)]).toBe(1);
    expect(released[at(0.45)]).toBe(0);
    const early = await render(ones(0.5), { loop: true }, (s) => {
      s.trigger({ at: 0 });
      s.release({ at: 0.2 });
      s.set({ loop: false }, { at: 0.3 });
    });
    expect(early[at(0.25)]).toBe(0);
    expect(Math.max(...early.subarray(at(0.25)))).toBe(0);
  });

  it('follows the play position across the hand-over', async () => {
    const engine = await offlineEngine(2);
    engine
      .chain()
      .sampler({
        id: 's',
        buffer: ramp(),
        start: 0.1,
        end: 0.6,
        loop: true,
        loopStart: 0.2,
        loopEnd: 0.3,
      })
      .to('main');
    const s = engine.select('#s');
    s.trigger({ at: 0 });
    s.set({ loop: false }, { at: 0.55 });
    const node = s.first()!;
    expect(node.playheads(0.5)[0]).toBeCloseTo(0.2, 6);
    expect(node.playheads(0.55)[0]).toBeCloseTo(0.25, 6);
    expect(node.playheads(0.7)[0]).toBeCloseTo(0.4, 6);
    expect(node.playheads(0.95)).toEqual([]);
  });

  it('keeps a voice triggered with its own speed or loop out of later changes of them', async () => {
    const data = await render(ramp(), {}, (s) => {
      s.trigger({ at: 0, speed: 0.5 });
      s.set({ speed: 2 }, { at: 0.2 });
    });
    expect(data[at(0.4)]).toBeCloseTo(0.2, 3);
  });

  it('sets start, end, reverse and slice for the next trigger and leaves sounding voices alone', async () => {
    const data = await render(ramp(), {}, (s) => {
      s.trigger({ at: 0 });
      s.set({ start: 0.5, end: 0.2, reverse: true, slice: 1 }, { at: 0.1 });
    });
    expect(data[at(0.3)]).toBeCloseTo(0.3, 5);
  });

  it('changes the level of sounding voices with gain, and leaves them on their buffer when it changes', async () => {
    const engine = await offlineEngine(1);
    engine
      .chain()
      .sampler({ id: 's', buffer: ones(1) })
      .to('main');
    const s = engine.select('#s');
    s.trigger({ at: 0 });
    s.set({ gain: 0.5 }, { at: 0.3 });
    s.setOption(
      'buffer',
      makeBuffer(1, () => 0.25),
      { at: 0.5 },
    );
    const data = (await engine.render()).getChannelData(0);
    expect(data[at(0.2)]).toBe(1);
    expect(data[at(0.4)]).toBe(0.5);
    expect(data[at(0.7)]).toBe(0.5);
  });

  it('holds to the voices limit, counting only the voices still sounding', async () => {
    const data = await render(ones(1), { choke: false, voices: 2 }, (s) => {
      for (let i = 0; i < 6; i++) s.trigger({ at: i * 0.01 });
    });
    expect(data[at(0.2)]).toBe(2);
    const short = await render(ones(0.05), { choke: false, voices: 2 }, (s) => {
      s.trigger({ at: 0 });
      s.trigger({ at: 0.01 });
      s.trigger({ at: 0.1 });
      s.trigger({ at: 0.11 });
    });
    // the first two are long over by 0.1 s: nothing is stolen
    expect(short[at(0.12)]).toBe(2);
    expect(short[at(0.2)]).toBe(0);
  });

  it('keeps hits apart with choke on, and layers them with it off', async () => {
    const play = (s: Parameters<Parameters<typeof render>[2]>[0]) => {
      s.trigger({ at: 0 });
      s.trigger({ at: 0.1 });
    };
    expect((await render(ones(1), { choke: true }, play))[at(0.2)]).toBe(1);
    expect((await render(ones(1), { choke: false }, play))[at(0.2)]).toBe(2);
    const looping = await render(ones(0.3), { choke: true, loop: true }, (s) => {
      play(s);
      s.release({ at: 0.5 });
    });
    expect(looping[at(0.45)]).toBe(1);
    expect(looping[at(0.55)]).toBe(0);
  });

  it('renders the same twice, loop change and all', async () => {
    const run = () =>
      render(ramp(), { loop: true, loopStart: 0.2, loopEnd: 0.3 }, (s) => {
        s.trigger({ at: 0.05, speed: 1.5 });
        s.set({ loop: false }, { at: 0.5 });
      });
    expect(await run()).toEqual(await run());
  });

  it('can be disposed with voices sounding, looping ones too', async () => {
    const engine = await offlineEngine(1);
    engine
      .chain()
      .sampler({ id: 's', buffer: ones(0.5), loop: true })
      .to('main');
    const s = engine.select('#s');
    s.trigger({ at: 0 });
    s.set({ loop: false }, { at: 0.2 });
    expect(() => s.first()!.dispose()).not.toThrow();
    await engine.render();
  });
});

describe('sampler voice count', () => {
  it('counts voices sounding at a time, up to the limit, and is back to 0 after they end', async () => {
    const engine = await offlineEngine(2);
    engine
      .chain()
      .sampler({ id: 's', buffer: ones(0.5), choke: false, voices: 6 })
      .to('main');
    engine
      .chain()
      .sampler({ id: 'd', buffer: ones(0.5) })
      .to('main');
    const s = engine.select('#s');
    const node = s.first()!;
    expect(node.maxVoices).toBe(6);
    expect(engine.select('#d').first()!.maxVoices).toBe(16);
    for (let i = 0; i < 10; i++) s.trigger({ at: i * 0.01 });
    s.trigger({ at: 0.7, duration: 0.01 });
    expect(node.activeVoices(0)).toBe(1);
    expect(node.activeVoices(0.035)).toBe(4);
    expect(node.activeVoices(0.095)).toBe(6);
    expect(node.activeVoices(0.3)).toBe(6);
    expect(node.activeVoices(0.6)).toBe(0);
    expect(node.activeVoices(0.705)).toBe(1);
    expect(node.activeVoices(0.8)).toBe(0);
    expect(node.activeVoices(1.9)).toBe(0);
    await engine.render();
    expect(node.activeVoices(1.9)).toBe(0);
    expect(engine.select('#d').first()!.activeVoices(0.1)).toBe(0);
    engine.chain().gain({ id: 'g' });
    expect(engine.select('#g').first()!.maxVoices).toBeNull();
  });

  it('forgets every voice once they have ended (no node is left behind)', async () => {
    const engine = await offlineEngine(1.5);
    engine
      .chain()
      .sampler({ id: 's', buffer: ones(0.05), choke: false })
      .to('main');
    const s = engine.select('#s');
    for (let i = 0; i < 100; i++) s.trigger({ at: i * 0.005 });
    const node = s.first()!;
    expect(node.activeVoices(0.01)).toBeGreaterThan(0);
    await engine.render();
    // ended sources are dropped from the set as their ended events run
    await new Promise((resolve) => setTimeout(resolve, 50));
    // the voices are gone from the set, so even a time they sounded at finds none
    expect(node.activeVoices(0.01)).toBe(0);
  });
});
