import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MockInstance } from 'vitest';
import type { Engine } from '../../src';
import { resetDeprecationWarnings } from '../../src/core/deprecated';
import type { HostMessage } from '../../src';
import { createRemote, linkRemote } from '../../src/remote';
import type { Remote } from '../../src/remote';
import { offlineEngine } from './setup';

// `bus.chain()` is now `bus.send()` and `bus.to(null)` is now `bus.detach()`. The old forms are
// aliases in src/core/deprecated.ts: they do the same and warn once each.

let warn: MockInstance<typeof console.warn>;

beforeEach(() => {
  resetDeprecationWarnings();
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => warn.mockRestore());

const messages = (): string[] => warn.mock.calls.map((call) => String(call[0]));

/** The destination the scope reports for a bus: null when it goes nowhere. */
const destination = (engine: Engine, name: string, scope?: string): string | null =>
  (scope ? engine.scope(scope) : engine.root).snapshot().buses.find((bus) => bus.name === name)
    ?.to ?? null;

describe('bus.detach() and bus.send()', () => {
  it('detach() sends a bus nowhere and to() routes it again, without a warning', async () => {
    const engine = await offlineEngine(0.1);
    engine.bus('drums');
    expect(destination(engine, 'drums')).toBe('main');
    engine.bus('drums').detach();
    expect(destination(engine, 'drums')).toBeNull();
    engine.bus('drums').to('main');
    expect(destination(engine, 'drums')).toBe('main');
    engine.bus('drums').insert().gain(0.5).detach();
    expect(destination(engine, 'drums')).toBeNull();
    expect(warn).not.toHaveBeenCalled();
  });

  it('send() starts a chain from a copy of the bus, without a warning', async () => {
    const engine = await offlineEngine(0.1);
    const chain = engine.bus('drums').send().gain({ id: 'copy' }).to('main');
    expect(chain.nodes.nodes.map((node) => node.id)).toEqual(['copy']);
    engine.bus('drums').insert().gain(0.5).send().gain({ id: 'copy2' });
    expect(engine.select('#copy2').nodes).toHaveLength(1);
    expect(warn).not.toHaveBeenCalled();
  });
});

describe('the old forms', () => {
  it('to(null) still detaches, and warns once', async () => {
    const engine = await offlineEngine(0.1);
    engine.bus('drums').to(null);
    engine.bus('drums').to('main');
    engine.bus('drums').insert().gain(0.5).to(null);
    expect(destination(engine, 'drums')).toBeNull();
    expect(messages()).toEqual([expect.stringContaining('bus.to(null) is deprecated')]);
    expect(messages()[0]).toContain('bus.detach()');
  });

  it('to() with a name does not warn', async () => {
    const engine = await offlineEngine(0.1);
    engine.bus('drums').to('main');
    expect(warn).not.toHaveBeenCalled();
  });

  it('chain() on a bus still starts a chain from it, and warns once', async () => {
    const engine = await offlineEngine(0.1);
    engine.bus('drums').chain().gain({ id: 'a' }).to('main');
    engine.bus('drums').insert().gain(0.5).chain().gain({ id: 'b' }).to('main');
    expect(engine.select('#a').nodes).toHaveLength(1);
    expect(engine.select('#b').nodes).toHaveLength(1);
    expect(messages()).toEqual([expect.stringContaining('bus.chain() is deprecated')]);
    expect(messages()[0]).toContain('bus.send()');
  });

  it('chain() on the engine, a scope or a selection is not deprecated', async () => {
    const engine = await offlineEngine(0.1);
    engine.chain().sine({ id: 'tone' }).to('main');
    engine.scope('x').chain().sine().to('main');
    engine.select('#tone').chain().gain().to('main');
    expect(warn).not.toHaveBeenCalled();
  });

  it('the old and the new form make the same graph', async () => {
    const make = async (old: boolean): Promise<unknown> => {
      const engine = await offlineEngine(0.1);
      const bus = engine.bus('fx');
      (old ? bus.to(null) : bus.detach()).insert().gain(0.5);
      (old ? engine.bus('fx').chain() : engine.bus('fx').send()).gain({ id: 'tap' }).to('main');
      return engine.root.snapshot();
    };
    expect(await make(true)).toEqual(await make(false));
  });
});

describe('in a remote (the sandbox end)', () => {
  /** A remote linked to a real scope, with every message cloned on the way, as a sandbox would. */
  async function linked() {
    const engine = await offlineEngine(0.1);
    const holder: { remote?: Remote } = {};
    const link = linkRemote(engine.scope('script'), {
      send: (message: HostMessage) => holder.remote?.receive(structuredClone(message)),
    });
    const remote = createRemote({
      ...structuredClone(link.state()),
      send: (message) => link.receive(structuredClone(message)),
    });
    holder.remote = remote;
    return { engine, remote, __: remote.__ };
  }

  it('has detach() and send(), and the old forms warn once', async () => {
    const { __, engine, remote } = await linked();
    __.bus('fx').detach().send().gain({ id: 'tap' }).to('main');
    expect(warn).not.toHaveBeenCalled();
    remote.flush();
    expect(destination(engine, 'fx', 'script')).toBeNull();
    __.bus('fx').to('main');
    remote.flush();
    expect(destination(engine, 'fx', 'script')).toBe('main');
    __.bus('fx').to(null).chain().gain({ id: 'tap2' }).to('main');
    __.bus('fx').insert().gain(0.5).to(null).chain();
    remote.flush();
    expect(destination(engine, 'fx', 'script')).toBeNull();
    expect(messages()).toHaveLength(2);
    expect(messages().join()).toContain('bus.to(null)');
    expect(messages().join()).toContain('bus.chain()');
  });
});
