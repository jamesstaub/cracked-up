import { describe, expect, it } from 'vitest';
import type { SequenceEvent } from '../../src';
import { liveEngine, wait } from '../inspect/util';
import { offlineEngine } from './setup';

/**
 * `transport.onDisplay`: a call on an animation frame once a sequence's step is heard, for moving a
 * playhead. It needs a live context (an offline render has no "now" to be heard at), so these tests
 * stop early where the browser will not start audio without a click.
 */
describe('transport.onDisplay', () => {
  it('calls back with each step whose function ran, once it is heard, in order', async (ctx) => {
    // The scheduler skips steps it is too late for (a 'late' event), which on a loaded machine can
    // take a step out of the middle. That is the scheduler's documented behaviour, not what this
    // checks, so a run that saw 'late' is tried again, up to three times.
    for (let attempt = 1; attempt <= 3; attempt++) {
      const { engine, context, running } = await liveEngine();
      if (!running) ctx.skip();
      let late = false;
      try {
        engine.transport.on('late', () => {
          late = true;
        });
        engine.transport.bpm = 240;
        const given: SequenceEvent[] = [];
        engine.transport.sequence('beat', { steps: [1, 2, 3, 4], step: '1/16' }, (ev) => {
          given.push(ev);
        });
        const shown: { event: SequenceEvent; at: number }[] = [];
        engine.transport.onDisplay((event) => {
          // what the page hears now: the context's clock less the output's own delay
          shown.push({ event, at: context.currentTime - (context.outputLatency ?? 0) });
        });
        engine.transport.start();
        // (up to 3 s for four steps: frames come late on a busy machine)
        for (let waited = 0; shown.length < 4 && waited < 3000; waited += 50) await wait(50);
        engine.transport.stop();

        if (late && attempt < 3) continue;
        expect(shown.length).toBeGreaterThanOrEqual(4);
        // The same events the sequence's function was given, none of them before its time.
        for (const { event, at } of shown) {
          expect(given).toContain(event);
          expect(at).toBeGreaterThanOrEqual(event.time - 1e-6);
        }
        const times = shown.map(({ event }) => event.time);
        expect(times).toEqual([...times].sort((a, b) => a - b));
        expect(shown.slice(0, 4).map(({ event }) => event.value)).toEqual([1, 2, 3, 4]);
        return;
      } finally {
        engine.dispose();
        await context.close();
      }
    }
  });

  it('shows only steps whose function runs: no rests left out, no muted sequence, no every() or at()', async (ctx) => {
    const { engine, context, running } = await liveEngine();
    if (!running) ctx.skip();
    try {
      engine.transport.bpm = 240;
      engine.transport.sequence(
        'sparse',
        { steps: [1, 0, 0, 0], step: '1/16', rests: false },
        () => undefined,
      );
      const muted = engine.transport.sequence('muted', { steps: 4, step: '1/16' }, () => undefined);
      muted.muted = true;
      engine.transport.every('1/16', () => undefined);
      engine.transport.at(0.25, () => undefined);
      const shown: SequenceEvent[] = [];
      engine.transport.onDisplay((event) => shown.push(event));
      engine.transport.start();
      await wait(700);
      engine.transport.stop();

      expect(shown.length).toBeGreaterThan(0);
      for (const event of shown) {
        expect(event.sequence.name).toBe('sparse');
        expect(event.value).toBe(1);
      }
    } finally {
      engine.dispose();
      await context.close();
    }
  });

  it('stops calling once unsubscribed; a listener that throws does not stop the others', async (ctx) => {
    const { engine, context, running } = await liveEngine();
    if (!running) ctx.skip();
    const logged = console.error;
    const errors: unknown[] = [];
    console.error = (...args: unknown[]) => void errors.push(args);
    try {
      engine.transport.bpm = 240;
      engine.transport.sequence('beat', { steps: 4, step: '1/16' }, () => undefined);
      let gone = 0;
      let kept = 0;
      engine.transport.onDisplay(() => {
        throw new Error('drawing failed');
      });
      const stop = engine.transport.onDisplay(() => gone++);
      engine.transport.onDisplay(() => kept++);
      stop();
      engine.transport.start();
      await wait(500);
      engine.transport.stop();

      expect(gone).toBe(0);
      expect(kept).toBeGreaterThan(0);
      expect(errors.length).toBeGreaterThan(0);
    } finally {
      console.error = logged;
      engine.dispose();
      await context.close();
    }
  });

  it("a scope's onDisplay hears only that scope's sequences, and goes when the scope is disposed", async (ctx) => {
    const { engine, context, running } = await liveEngine();
    if (!running) ctx.skip();
    try {
      engine.transport.bpm = 240;
      const one = engine.root.scope('one');
      const two = engine.root.scope('two');
      one.transport.sequence('a', { steps: 4, step: '1/16' }, () => undefined);
      two.transport.sequence('b', { steps: 4, step: '1/16' }, () => undefined);
      const heardByOne: string[] = [];
      const heardByAll: string[] = [];
      let afterDispose = 0;
      one.transport.onDisplay((ev) => heardByOne.push(ev.sequence.name ?? ''));
      engine.transport.onDisplay((ev) => heardByAll.push(ev.sequence.name ?? ''));
      two.transport.onDisplay(() => afterDispose++);
      engine.transport.start();
      for (let waited = 0; heardByOne.length < 2 && waited < 3000; waited += 50) await wait(50);
      two.dispose();
      afterDispose = 0;
      await wait(300);
      engine.transport.stop();

      expect(heardByOne.length).toBeGreaterThan(0);
      expect(new Set(heardByOne)).toEqual(new Set(['a']));
      expect(new Set(heardByAll)).toEqual(new Set(['a', 'b']));
      expect(afterDispose).toBe(0);
    } finally {
      engine.dispose();
      await context.close();
    }
  });

  it('stopping drops the steps not yet heard: nothing is shown after stop()', async (ctx) => {
    const { engine, context, running } = await liveEngine();
    if (!running) ctx.skip();
    try {
      engine.transport.bpm = 240;
      // a long look-ahead, so steps are queued well before they are heard
      engine.transport.lookahead = 0.5;
      engine.transport.sequence('beat', { steps: 8, step: '1/16' }, () => undefined);
      let shown = 0;
      engine.transport.onDisplay(() => shown++);
      engine.transport.start();
      for (let waited = 0; shown < 1 && waited < 3000; waited += 20) await wait(20);
      engine.transport.stop();
      const atStop = shown;
      await wait(700);

      expect(atStop).toBeGreaterThan(0);
      expect(shown).toBe(atStop);
    } finally {
      engine.dispose();
      await context.close();
    }
  });

  it('never calls back while rendering offline', async () => {
    const engine = await offlineEngine(0.5);
    engine.transport.bpm = 240;
    engine.transport.sequence('beat', { steps: 4, step: '1/16' }, () => undefined);
    let shown = 0;
    engine.transport.onDisplay(() => shown++);
    engine.transport.start();
    await engine.render();
    await wait(50);
    expect(shown).toBe(0);
  });
});
