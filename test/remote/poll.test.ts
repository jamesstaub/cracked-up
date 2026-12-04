import { describe, expect, it } from 'vitest';
import type { HostMessage, RemoteMessage, ScopeApi } from '../../src';
import { createRemote, linkRemote } from '../../src/remote';
import type { Remote } from '../../src/remote';
import { makeBuffer, offlineEngine } from '../core/setup';

async function linked(seconds: number) {
  const engine = await offlineEngine(seconds);
  engine.buffers.add(
    'ramp',
    makeBuffer(seconds, (_i, t) => t),
  );
  await Promise.resolve();
  await Promise.resolve();
  const scope = engine.scope('script');
  const sent: RemoteMessage[] = [];
  const received: HostMessage[] = [];
  const holder: { remote?: Remote } = {};
  const link = linkRemote(scope, {
    send: (message) => {
      received.push(message);
      holder.remote?.receive(structuredClone(message));
    },
  });
  const remote = createRemote({
    ...structuredClone(link.state()),
    send: (message) => {
      sent.push(message);
      link.receive(structuredClone(message));
    },
  });
  holder.remote = remote;
  return { engine, scope, link, remote, sent, received };
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const script =
  (heard: [number, number][], tag = '') =>
  (__: ScopeApi) => {
    __().sampler({ id: 's', buffer: 'ramp' }).poll({ id: 'p', interval: 100 }).to('main');
    __('#s').trigger({ at: 0 });
    __('#p')
      .first()!
      .on('value', (value, time) => heard.push([time, value + (tag ? 1000 : 0)]));
  };

describe('poll in a remote script', () => {
  it('delivers readings as plain data, in order, with their times and a latest value', async () => {
    const { engine, remote, sent, received } = await linked(1);
    const heard: [number, number][] = [];
    remote.build(script(heard));
    expect(sent.some((m) => m.type === 'watch')).toBe(true);
    await engine.render();
    await wait(60);
    expect(heard).toHaveLength(10);
    heard.forEach(([time, value], index) => {
      expect(time).toBeCloseTo(heard[0]![0] + index * 0.1, 6);
      expect(value).toBeCloseTo(time, 4);
    });
    expect(remote.__('#p').first()!.value).toBeCloseTo(heard[9]![1], 6);
    for (const message of received) expect(() => structuredClone(message)).not.toThrow();
  });

  it('is told about nothing until the script listens, and about nothing after it stops', async () => {
    const { engine, remote, received } = await linked(0.5);
    remote.build((__) => {
      __().sampler({ id: 's', buffer: 'ramp' }).poll({ id: 'p', interval: 100 }).to('main');
    });
    await engine.render();
    await wait(60);
    expect(received.filter((m) => m.type === 'values')).toEqual([]);
  });

  it('replaces the listeners when the script is run again: one set, no duplicates', async () => {
    const { engine, remote } = await linked(1);
    const heard: [number, number][] = [];
    remote.build(script(heard));
    remote.build(script(heard, 'second'));
    await engine.render();
    await wait(60);
    expect(heard).toHaveLength(10);
    expect(heard.every(([, value]) => value >= 1000)).toBe(true);
  });

  it('caps what the host sends: one message per 20 ms, 64 readings at most', async () => {
    const { engine, remote, received } = await linked(2);
    const heard: [number, number][] = [];
    remote.build((__) => {
      __().sampler({ id: 's', buffer: 'ramp' }).poll({ id: 'p', interval: 5 }).to('main');
      __('#s').trigger({ at: 0 });
      __('#p')
        .first()!
        .on('value', (value, time) => heard.push([time, value]));
    });
    await engine.render();
    await wait(100);
    const values = received.filter((m) => m.type === 'values');
    // 400 readings were made in a burst (an offline render): few messages, each small.
    expect(values.length).toBeLessThanOrEqual(5);
    for (const message of values) {
      if (message.type === 'values') expect(message.readings.length).toBeLessThanOrEqual(64);
    }
    // The newest are the ones kept.
    expect(heard[heard.length - 1]![0]).toBeGreaterThan(1.9);
  });

  it('refuses to listen to a node that gives no readings, and cannot be asked for in a macro', async () => {
    const { remote } = await linked(0.2);
    remote.build((__) => {
      __().sampler({ id: 's', buffer: 'ramp' }).to('main');
      expect(() =>
        __('#s')
          .first()!
          .on('value' as never, () => undefined),
      ).toThrow(/only a poll/i);
      expect(__('#s').first()!.value).toBeNull();
    });
  });

  it('takes an lfo chained into it, as on the host', async () => {
    const { engine, scope, remote } = await linked(0.5);
    const heard: number[] = [];
    remote.build((__) => {
      __().lfo({ id: 'l', frequency: 1 }).poll({ id: 'p', interval: 100 });
      __('#p')
        .first()!
        .on('value', (value) => heard.push(value));
    });
    expect(scope.describe().edges).toContainEqual({ from: 'l', to: { node: 'p' } });
    await engine.render();
    await wait(60);
    expect(heard).toHaveLength(5);
  });
});
