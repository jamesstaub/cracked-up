import type {
  At,
  BufferRef,
  Bus,
  BuiltNode,
  MacroContext,
  MacroDefinition,
  Edge,
  Json,
  Node,
  NodeDefinition,
  Param,
  ParamValue,
  ReleaseOptions,
  Tags,
} from '../api';
import { CrackedUpError, Emitter, toGraphError } from './errors';
import { ParamImpl } from './param';
import type { RegistryEntry } from './registry';
import type { BusImpl } from './bus';
import type { EngineImpl } from './engine';
import type { ScopeImpl } from './scope';

export type EdgeEnd = NodeImpl | BusImpl | ParamImpl;

export interface EdgeImpl {
  readonly from: NodeImpl;
  readonly to: EdgeEnd;
}

export interface NodeOptions {
  id: string;
  /** True when the id was generated because the caller gave none. */
  autoId: boolean;
  classes: readonly string[];
  tags: Tags;
  /** Starting values for parameters. */
  values: Readonly<Record<string, ParamValue>>;
  /** Creation-only options, passed to the definition's build. */
  init: Readonly<Record<string, unknown>>;
  /** When set, chaining this node into another connects to that parameter of it. */
  modulates: string | null;
}

export class NodeImpl {
  readonly id: string;
  readonly autoId: boolean;
  readonly type: string;
  /** Replaced, never mutated, when a rebuild keeps the node but changes its classes or tags. */
  classes: ReadonlySet<string>;
  tags: Tags;
  readonly scope: ScopeImpl;
  readonly engine: EngineImpl;
  readonly entry: RegistryEntry;
  /** Creation options as last given. Replaced, never mutated, when a live option changes. */
  init: Readonly<Record<string, unknown>>;
  readonly modulates: string | null;
  /** The macro instance this node is inside, or null. */
  readonly parent: NodeImpl | null;
  /** For a macro instance: the private scope holding its inner nodes. */
  private innerScope: ScopeImpl | null = null;
  readonly params: Readonly<Record<string, ParamImpl>>;

  disposed = false;
  /** Whether the scope has emitted `node:added` for this node. */
  announced = false;
  inputs: EdgeImpl[] = [];
  outputs: EdgeImpl[] = [];
  /** The bus this node is an insert on, if it is one. The bus connects it; no edge records that. */
  insertOf: BusImpl | null = null;

  private built: BuiltNode;
  private bypassed = false;
  /** The latest reading of a node that reads a signal (a poll). */
  private reading = 0;
  private readings = new Emitter<{ value: (value: number, time: number) => void }>();
  /** Made the first time the node is bypassed; from then on connections go through it. */
  private wrap: BypassWrap | null = null;

  constructor(scope: ScopeImpl, entry: RegistryEntry, options: NodeOptions) {
    this.scope = scope;
    this.parent = scope.owner;
    this.engine = scope.engine;
    this.entry = entry;
    this.id = options.id;
    this.autoId = options.autoId;
    this.type = entry.type;
    this.classes = new Set(options.classes);
    this.tags = Object.freeze({ ...options.tags });
    this.init = options.init;
    this.modulates = options.modulates;

    const params: Record<string, ParamImpl> = {};
    for (const meta of entry.params.values()) {
      params[meta.name] = new ParamImpl(this, meta, options.values[meta.name]);
    }
    this.params = params;

    try {
      this.built = entry.isMacro
        ? this.buildMacro(entry.definition as MacroDefinition, options.init)
        : (entry.definition as NodeDefinition).build(this.engine.buildContext(this), options.init);
    } catch (thrown) {
      this.innerScope?.dispose();
      const error = toGraphError(thrown, 'build-failed');
      throw new CrackedUpError(
        error.code,
        `Could not build ${this.type} "${this.id}": ${error.message}`,
        { nodeId: this.id, cause: thrown },
      );
    }
    for (const param of Object.values(params)) {
      if (!entry.isMacro) param.bind(this.built.params[param.name]);
    }
  }

  /** For a macro instance: its private scope. */
  get insideScope(): ScopeImpl | null {
    return this.innerScope;
  }

  /** A macro's inner nodes, in creation order. Empty for ordinary nodes. */
  get inner(): readonly NodeImpl[] {
    return this.innerScope?.nodes ?? [];
  }

  /**
   * Builds a macro instance: a private scope with `in` and `out` buses, filled by the definition. The
   * result has the same shape as an ordinary node's, so everything else treats the two alike.
   */
  private buildMacro(
    definition: MacroDefinition,
    init: Readonly<Record<string, unknown>>,
  ): BuiltNode {
    const inner = this.scope.createInnerScope(this);
    this.innerScope = inner;
    const input = inner.busImpl('in');
    const output = inner.busImpl('out');

    const context = (time: number): MacroContext => ({
      id: this.id,
      time,
      value: (name, at = time) => {
        const param = this.findParam(name);
        if (!param)
          throw new CrackedUpError('invalid-param', `${this.type} has no parameter "${name}".`);
        return param.effectiveAt(at);
      },
      random: () => this.engine.random.float(),
    });
    /** Runs one of the definition's functions with `time` as the default time for what it does. */
    const at = <T>(time: number, fn: () => T): T => {
      const previous = this.engine.eventTime;
      this.engine.eventTime = time;
      try {
        return fn();
      } finally {
        this.engine.eventTime = previous;
      }
    };

    const now = this.engine.resolveAt(undefined);
    at(now, () => definition.build(inner.$, init, context(now)));

    // Exposed parameters drive inner ones. Bound after the build so starting values reach the nodes it made.
    for (const [name, spec] of Object.entries(definition.params)) {
      this.params[name]?.bindLinks(() =>
        spec.drives.flatMap((drive) => {
          const nodes = inner.select(drive.select).nodes;
          return nodes.flatMap((node, index) => {
            const param = node.findParam(drive.param);
            if (!param) return [];
            if (!drive.scale) return [{ param }];
            const scale = drive.scale;
            if (typeof scale !== 'function')
              return [
                {
                  param,
                  scale: (value: number) => value * (scale.multiply ?? 1) + (scale.add ?? 0),
                },
              ];
            const target = { node: node as unknown as Node, index, count: nodes.length };
            return [{ param, scale: (value: number) => scale(value, target) }];
          });
        }),
      );
    }

    const methods: NonNullable<BuiltNode['methods']> = {};
    for (const [name, method] of Object.entries(definition.methods ?? {})) {
      methods[name] = (args, time) => at(time, () => method(inner.$, args, time, context(time)));
    }
    const { trigger, release } = definition;
    return {
      // A port exists only if the definition used it.
      ...(input.hasListeners ? { input: input.input } : {}),
      ...(output.sources.size > 0 ? { output: output.output } : {}),
      params: {},
      methods,
      ...(trigger
        ? {
            trigger: (options: Readonly<Record<string, unknown>>, time: number) =>
              at(time, () => trigger(inner.$, { ...options, at: time }, context(time))),
          }
        : {}),
      ...(release
        ? {
            release: (options: ReleaseOptions, time: number) =>
              at(time, () => release(inner.$, { ...options, at: time }, context(time))),
          }
        : {}),
      dispose: () => inner.dispose(),
    };
  }

  // --- Readings -----------------------------------------------------------------------------------

  /** Called by the node's own code (see `BuildContext.emitValue`). */
  emitValue(value: number, time: number): void {
    if (this.disposed) return;
    this.reading = value;
    this.readings.emit('value', value, time);
  }

  /** The latest reading, 0 before the first; null for a node that does not read a signal. */
  get value(): number | null {
    return this.entry.info.readsSignal ? this.reading : null;
  }

  /** Whether this node type gives readings. */
  get reads(): boolean {
    return this.entry.info.readsSignal;
  }

  on(event: 'value', listener: (value: number, time: number) => void): () => void {
    if (event !== 'value' || !this.reads) {
      throw new CrackedUpError(
        'invalid-command',
        `${this.type} "${this.id}" has no "${String(event)}" event. Only a poll gives readings.`,
        { nodeId: this.id },
      );
    }
    const off = this.readings.on('value', listener);
    // Inside a rebuild the listener belongs to it: the next one replaces it (see `ScopeImpl.ownListener`).
    this.scope.ownListener(off);
    return off;
  }

  // --- Parameters ---------------------------------------------------------------------------------

  /** The parameter, or undefined if this node type has none by that name. */
  findParam(name: string): ParamImpl | undefined {
    return Object.hasOwn(this.params, name) ? this.params[name] : undefined;
  }

  param(name: string): Param {
    const param = this.findParam(name);
    if (!param) {
      const known = Object.keys(this.params).join(', ') || 'none';
      throw new CrackedUpError(
        'invalid-param',
        `${this.type} "${this.id}" has no parameter called "${name}". Its parameters: ${known}.`,
        { nodeId: this.id },
      );
    }
    return param as unknown as Param;
  }

  get bypass(): boolean {
    return this.bypassed;
  }

  set bypass(value: boolean) {
    this.applyBypass(value, this.engine.resolveAt(undefined));
  }

  /**
   * Bypassing a node that has an input passes that input straight to its output. Bypassing one that
   * has none (a source or a modulator) silences it. Either way the node keeps running, so turning the
   * bypass off brings it back mid-flight. The switch is a short crossfade starting at `at`.
   */
  applyBypass(value: boolean, at: number, fade = BYPASS_FADE): void {
    if (this.later(() => this.applyBypass(value, at, fade))) return;
    const next = Boolean(value);
    if (this.disposed || next === this.bypassed) return;
    this.bypassed = next;
    if (!this.built.output) return;
    const wrap = this.wrap ?? this.makeWrap();
    fadeTo(wrap.wet.gain, next ? 0 : 1, at, fade);
    if (wrap.dry) fadeTo(wrap.dry.gain, next ? 1 : 0, at, fade);
  }

  /**
   * Puts the node between an entry and an exit point so its signal can be switched:
   *
   *   entry -> node -> wet -> exit
   *   entry ---------> dry -> exit
   *
   * Existing connections are moved onto the entry and exit.
   */
  private makeWrap(): BypassWrap {
    const context = this.engine.context;
    const edges = new Set([...this.inputs, ...this.outputs]);
    for (const edge of edges) unwire(edge);

    const exit = new GainNode(context);
    const wet = new GainNode(context);
    this.built.output!.connect(wet).connect(exit);
    let entry: GainNode | null = null;
    let dry: GainNode | null = null;
    if (this.built.input) {
      entry = new GainNode(context);
      dry = new GainNode(context, { gain: 0 });
      entry.connect(this.built.input);
      entry.connect(dry).connect(exit);
    }
    this.wrap = { entry, exit, wet, dry };
    for (const edge of edges) wire(edge);
    this.insertOf?.patch();
    return this.wrap;
  }

  // --- Connections --------------------------------------------------------------------------------

  /** The native node incoming connections attach to, if this node takes input. */
  get inputNode(): AudioNode | null {
    return this.wrap?.entry ?? this.built.input ?? null;
  }

  get output(): AudioNode | null {
    return this.wrap?.exit ?? this.built.output ?? null;
  }

  connect(target: Node | Bus | Param<number>): this {
    connect(this, target as unknown as EdgeEnd);
    return this;
  }

  disconnect(target?: Node | Bus | Param<number>): this {
    for (const edge of [...this.outputs]) {
      if (target === undefined || edge.to === (target as unknown as EdgeEnd)) cutEdge(edge);
    }
    return this;
  }

  /**
   * During a build, something asked of a node that was there before the build is done only when the
   * build succeeds. Returns whether that is the case here.
   */
  private later(run: () => void): boolean {
    const tx = this.engine.holding(this);
    tx?.defer(() => {
      if (!this.disposed) run();
    });
    return tx !== null;
  }

  // --- Triggering ---------------------------------------------------------------------------------

  trigger(options?: At & Record<string, unknown>): this {
    const { at, ...rest } = options ?? {};
    this.applyTrigger(rest, this.engine.resolveAt(at));
    return this;
  }

  applyTrigger(options: Readonly<Record<string, unknown>>, at: number): void {
    if (this.later(() => this.applyTrigger(options, at))) return;
    this.built.trigger?.(options, at);
  }

  release(options?: ReleaseOptions): this {
    const { at, ...rest } = options ?? {};
    this.applyRelease(rest, this.engine.resolveAt(at));
    return this;
  }

  applyRelease(options: ReleaseOptions, at: number): void {
    if (this.later(() => this.applyRelease(options, at))) return;
    this.built.release?.(options, at);
  }

  call(method: string, args?: Readonly<Record<string, Json>>, options?: At): this {
    this.applyCall(method, args ?? {}, this.engine.resolveAt(options?.at));
    return this;
  }

  applyCall(method: string, args: Readonly<Record<string, unknown>>, at: number): void {
    const fn = this.built.methods?.[method];
    if (!fn) {
      throw new CrackedUpError(
        'invalid-command',
        `${this.type} "${this.id}" has no method called "${method}".`,
        { nodeId: this.id },
      );
    }
    if (this.later(() => fn(args, at))) return;
    fn(args, at);
  }

  get buffer(): BufferRef | null {
    return this.disposed ? null : (this.built.buffer?.() ?? null);
  }

  /** Whether a creation option can be changed in place. */
  hasLiveOption(name: string): boolean {
    return Object.hasOwn(this.built.options ?? {}, name);
  }

  setOption(name: string, value: unknown, options?: At): this {
    this.applyOption(name, value, this.engine.resolveAt(options?.at));
    return this;
  }

  applyOption(name: string, value: unknown, at: number): void {
    if (!this.hasLiveOption(name)) {
      throw new CrackedUpError(
        'invalid-command',
        `${this.type} "${this.id}" has no option called "${name}" that can be changed after it is made.`,
        { nodeId: this.id },
      );
    }
    this.scope.optionSet(this, name);
    if (this.later(() => this.applyOption(name, value, at))) return;
    if (this.scope.sameOption(this.init[name], value)) return;
    this.built.options![name]!(value, at);
    const init = { ...this.init, [name]: value };
    if (value === undefined) delete init[name];
    this.init = init;
    this.scope.optionChanged({ node: this as unknown as Node, name, value, at });
  }

  playheads(at: number = this.engine.now(), into: number[] = []): number[] {
    into.length = 0;
    if (!this.disposed) this.built.playheads?.(at, into);
    return into;
  }

  activeVoices(at: number = this.engine.now()): number {
    return this.disposed ? 0 : (this.built.activeVoices?.(at) ?? 0);
  }

  get maxVoices(): number | null {
    return this.disposed ? null : (this.built.maxVoices ?? null);
  }

  /**
   * Cuts off everything the node sounds or holds from `at` (see `BuiltNode.silence`): a macro's inner
   * nodes each in turn, an ordinary node through its own `silence`, or its `release` if it has none.
   * A node that fails is logged and the rest go on, since this is what a host calls to make it quiet.
   */
  silence(at: number): void {
    if (this.disposed) return;
    if (this.entry.isMacro) {
      for (const node of this.inner) node.silence(at);
      return;
    }
    try {
      if (this.built.silence) this.built.silence(at);
      else this.built.release?.({}, at);
    } catch (error) {
      console.error(`cracked-up: silencing ${this.type} "${this.id}" failed`, error);
    }
  }

  // --- Lifetime -----------------------------------------------------------------------------------

  dispose(): void {
    if (this.disposed || this.later(() => this.dispose())) return;
    this.disposed = true;
    this.insertOf?.removeInsert(this);
    for (const edge of [...this.outputs, ...this.inputs]) disconnectEdge(edge);
    try {
      this.built.dispose?.();
    } catch (error) {
      console.error(`cracked-up: dispose failed for ${this.type} "${this.id}"`, error);
    }
    this.built.output?.disconnect();
    if (this.wrap) {
      for (const node of Object.values(this.wrap)) node?.disconnect();
    }
    this.readings.clear();
    for (const param of Object.values(this.params)) param.dispose();
    this.scope.forget(this);
  }
}

function describeEnd(end: EdgeEnd): string {
  if (end instanceof NodeImpl) return `${end.type} "${end.id}"`;
  if (end instanceof ParamImpl) return `"${end.name}" of ${end.node.type} "${end.node.id}"`;
  return `bus "${end.name}"`;
}

/** How long a bypass switch takes, in seconds. Long enough not to click, short enough to feel instant. */
const BYPASS_FADE = 0.005;

interface BypassWrap {
  entry: GainNode | null;
  exit: GainNode;
  wet: GainNode;
  dry: GainNode | null;
}

/** Moves a gain that is only ever 0 or 1 to the other value, starting at `at`. */
function fadeTo(gain: AudioParam, target: number, at: number, seconds: number): void {
  gain.cancelScheduledValues(at);
  if (seconds <= 0) {
    gain.setValueAtTime(target, at);
    return;
  }
  gain.setValueAtTime(1 - target, at);
  gain.linearRampToValueAtTime(target, at + seconds);
}

/** The native things an edge's far end is made of. */
function nativeTargets(to: EdgeEnd): readonly (AudioNode | AudioParam)[] {
  if (to instanceof NodeImpl) return to.inputNode ? [to.inputNode] : [];
  if (to instanceof ParamImpl) return to.audioParams();
  return [to.input];
}

/** Makes the native connections of a recorded edge. */
function wire(edge: EdgeImpl): void {
  const output = edge.from.output;
  if (!output) return;
  for (const target of nativeTargets(edge.to)) {
    if (target instanceof AudioNode) output.connect(target);
    else output.connect(target);
  }
}

/** Removes the native connections of a recorded edge, leaving the record. */
function unwire(edge: EdgeImpl): void {
  const output = edge.from.output;
  if (!output) return;
  for (const target of nativeTargets(edge.to)) {
    try {
      if (target instanceof AudioNode) output.disconnect(target);
      else output.disconnect(target);
    } catch {
      // The native connection was already gone (for example the node was rebuilt). The record is what matters.
    }
  }
}

/** Connects a node's output to another node's input, a bus, or a parameter, and records the edge. */
export function connect(from: NodeImpl, to: EdgeEnd): void {
  if (from.disposed) return;
  const tx = from.engine.tx;
  const existing = from.outputs.find((edge) => edge.to === to);
  if (existing) {
    // Asked for again after being removed earlier in the same build: it stays.
    tx?.cut.delete(existing);
    from.scope.noteEdge(existing, false);
    if (to instanceof NodeImpl && to.scope !== from.scope) to.scope.noteEdge(existing, false);
    return;
  }
  if (!from.output) {
    throw new CrackedUpError(
      'missing-target',
      `${from.type} "${from.id}" has no output to connect from.`,
      { nodeId: from.id },
    );
  }
  const edge: EdgeImpl = { from, to };
  if (to instanceof NodeImpl) {
    if (!to.inputNode) {
      throw new CrackedUpError(
        'missing-target',
        `${to.type} "${to.id}" has no input, so ${from.type} "${from.id}" cannot connect to it. ` +
          `To drive one of its parameters, use modulate().`,
        { nodeId: to.id },
      );
    }
    wire(edge);
    to.inputs.push(edge);
  } else if (to instanceof ParamImpl) {
    if (to.audioParams().length === 0) {
      throw new CrackedUpError(
        'invalid-param',
        `${describeEnd(to)} cannot be modulated: it is not an audio-rate parameter.`,
        { nodeId: to.node.id },
      );
    }
    wire(edge);
    to.addModulation(from, () => cutEdge(edge));
  } else {
    wire(edge);
    to.sources.add(edge);
  }
  from.outputs.push(edge);
  tx?.edges.add(edge);
  from.scope.noteEdge(edge, true);
  if (to instanceof NodeImpl && to.scope !== from.scope) to.scope.noteEdge(edge, true);
}

export function disconnectEdge(edge: EdgeImpl): void {
  const { from, to } = edge;
  const index = from.outputs.indexOf(edge);
  if (index === -1) return;
  from.outputs.splice(index, 1);
  unwire(edge);
  if (to instanceof NodeImpl) to.inputs = to.inputs.filter((other) => other !== edge);
  else if (to instanceof ParamImpl) to.removeModulation(from);
  else to.sources.delete(edge);
}

/**
 * Removes a connection because someone asked for that. During a build a connection that was there
 * before it goes only when the build succeeds, and not at all if the build asks for it again.
 */
export function cutEdge(edge: EdgeImpl): void {
  const tx = edge.from.engine.tx;
  if (!tx || tx.edges.has(edge)) {
    disconnectEdge(edge);
    return;
  }
  if (tx.cut.has(edge) || !edge.from.outputs.includes(edge)) return;
  tx.cut.add(edge);
  tx.defer(() => {
    if (tx.cut.has(edge)) disconnectEdge(edge);
  });
}

/** The public Edge view of an internal edge. */
export function toPublicEdge(edge: EdgeImpl): Edge {
  return edge as unknown as Edge;
}
