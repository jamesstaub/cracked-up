import type {
  At,
  Duration,
  Modulation,
  Node,
  OffsetOptions,
  Param,
  ParamChange,
  NumberParamMeta,
  ParamHandler,
  ParamMeta,
  ParamValue,
  RampOptions,
  SetOptions,
  Unsubscribe,
} from '../api';
import { fromNormalized, toNormalized } from '../util/curves';
import { durationToBeats } from '../util/duration';
import { Automation } from './automation';
import { CrackedUpError, Emitter } from './errors';
import { Timeline } from './timeline';
import type { NodeImpl } from './node';

/** Seconds a synced parameter takes to move to the time a tempo change gives it. */
const RETIME_GLIDE = 0.05;

type ParamEvents = {
  change: (change: ParamChange) => void;
  modulators: (modulators: readonly Modulation[]) => void;
};

/** An inner parameter that a macro's exposed parameter drives. */
export interface ParamLink {
  readonly param: ParamImpl;
  readonly scale?: (value: number) => number;
}

/** What a parameter drives: a native AudioParam, a function, or nothing yet. */
export type ParamTarget = AudioParam | ParamHandler | undefined;

function isAudioParam(target: ParamTarget): target is AudioParam {
  return typeof target === 'object' && target !== null && 'setValueAtTime' in target;
}

/** Implements the public `Param` interface; typed loosely inside the library and cast at its edges. */
export class ParamImpl {
  readonly node: NodeImpl;
  readonly name: string;
  readonly meta: ParamMeta;

  private base: ParamValue;
  /** The base value over time, so voices started in the future read the value they will start with. */
  private baseLine: Timeline<ParamValue>;
  private offsetLine = new Timeline<number>(0);
  private target: ParamTarget;
  /** What is scheduled on the AudioParam, when the target is one. */
  private automation: Automation | null = null;
  /** For a macro's exposed parameter: finds the inner parameters it drives right now. */
  private links: (() => readonly ParamLink[]) | null = null;
  /** Offsets on an AudioParam are a separate constant signal added to it, so they never disturb the base. */
  private offsetSource: ConstantSourceNode | null = null;
  private mods: Modulation[] = [];
  /** The note length a synced parameter follows, or null (see `Param.synced`). */
  private syncedTo: string | null = null;
  private stopFollowing: (() => void) | null = null;
  private retiming = false;
  private clampWarned = false;
  private events = new Emitter<ParamEvents>();

  constructor(node: NodeImpl, meta: ParamMeta, initial: ParamValue | undefined) {
    this.node = node;
    this.name = meta.name;
    this.meta = meta;
    this.base = initial === undefined ? meta.default : this.coerce(initial);
    this.baseLine = new Timeline<ParamValue>(this.base);
    if (typeof initial === 'string' && this.takesLengths) this.follow(initial);
  }

  /** Whether a string given to this parameter is a note length (a number parameter with `sync`), not a choice. */
  private get takesLengths(): boolean {
    return this.meta.kind === 'number' && this.meta.sync === true;
  }

  /** The note length this parameter follows, or null. */
  get synced(): string | null {
    return this.syncedTo;
  }

  /** Follows (or stops following) the tempo, as `syncedTo` says. */
  private follow(synced: string | null): void {
    this.syncedTo = synced;
    if (synced === null) {
      this.stopFollowing?.();
      this.stopFollowing = null;
    } else if (!this.stopFollowing) {
      this.stopFollowing = this.node.engine.transportImpl.onRetime(() => this.retime());
    }
  }

  /** The tempo or time signature moved: work the note length out again, with a short glide. */
  private retime(): void {
    const length = this.syncedTo;
    if (length === null || this.node.disposed) return;
    this.retiming = true;
    try {
      this.applySet(length, this.node.engine.resolveAt(undefined), RETIME_GLIDE);
    } catch (error) {
      console.error(`cracked-up: ${this.name} on ${this.node.type} "${this.node.id}"`, error);
    } finally {
      this.retiming = false;
    }
  }

  /**
   * What a note length makes now, held within the parameter's range (warning once if it was
   * outside): its seconds, or for a `syncAs: 'period'` parameter the rate of one cycle per length.
   */
  private lengthToValue(length: string): number {
    const meta = this.meta as NumberParamMeta;
    let seconds: number;
    try {
      seconds = this.node.engine.transportImpl.seconds(length as Duration);
    } catch {
      throw this.error(
        `needs a number or a note length such as '1/8d', got ${JSON.stringify(length)}`,
      );
    }
    const value = syncedValue(meta, seconds);
    const held = Math.min(meta.max, Math.max(meta.min, value));
    if (held !== value && !this.clampWarned) {
      this.clampWarned = true;
      const unit = meta.syncAs === 'period' ? 'Hz' : meta.syncAs === 'ms' ? 'ms' : 'seconds';
      console.warn(
        `cracked-up: ${length} is ${Number(value.toPrecision(4))} ${unit} at this tempo, outside what ${this.name} on ${this.node.type} "${this.node.id}" can hold; it is held at ${held} ${unit}.`,
      );
    }
    return held;
  }

  /** Attaches the parameter to what the node's build returned, and applies the starting value. */
  bind(target: ParamTarget): void {
    this.target = target;
    this.automation = null;
    if (isAudioParam(target)) {
      target.value = this.base as number;
      this.automation = new Automation(target, this.base as number);
    } else if (target) {
      target(this.base, this.node.engine.now());
    }
  }

  /**
   * Makes this a macro's exposed parameter: setting it sets the inner parameters `resolve` returns.
   * They are looked up on every change, so nodes the macro creates later follow too.
   */
  bindLinks(resolve: () => readonly ParamLink[]): void {
    this.links = resolve;
    this.bind((value, at) => {
      for (const link of resolve()) {
        link.param.applySet(
          link.scale && typeof value === 'number' ? link.scale(value) : value,
          at,
        );
      }
    });
  }

  /** Every native AudioParam a modulator of this parameter should be connected to. */
  audioParams(): AudioParam[] {
    if (isAudioParam(this.target)) return [this.target];
    if (!this.links) return [];
    // A scaled link cannot be modulated faithfully: the scaling happens in code, not in the signal.
    return this.links()
      .filter((link) => !link.scale)
      .flatMap((link) => link.param.audioParams());
  }

  get value(): ParamValue {
    return this.base;
  }

  /** The native AudioParam behind this parameter, or null when it is not audio-rate. */
  get audioParam(): AudioParam | null {
    return isAudioParam(this.target) ? this.target : null;
  }

  set(value: ParamValue, options?: SetOptions): this {
    this.applySet(value, this.node.engine.resolveAt(options?.at), options?.glide);
    return this;
  }

  applySet(value: ParamValue, at: number, glide?: number): void {
    this.node.scope.paramSet(this.node, this.name);
    const check = (): void => {
      this.check(value);
      this.checkGlide(glide);
    };
    if (this.later(at, check, () => this.applySet(value, at, glide))) return;
    const next = this.coerce(value);
    this.checkGlide(glide);
    const previousSynced = this.syncedTo;
    const nextSynced = typeof value === 'string' && this.takesLengths ? value : null;
    if (glide !== undefined && glide > 0 && this.applyGlide(next, at, glide, nextSynced)) return;
    const previous = this.base;
    this.follow(nextSynced);
    this.base = next;
    this.baseLine.prune(this.node.engine.now());
    this.baseLine.set(at, next);
    if (this.automation) {
      this.automation.prune(Math.min(at, this.node.engine.now()));
      this.settle(this.automation.cut(at), at);
      this.automation.set(next as number, at);
    } else if (this.target && !isAudioParam(this.target)) {
      this.target(this.effectiveAt(at), at);
    }
    if (next !== previous || nextSynced !== previousSynced) {
      this.emitChange({ param: this.asPublic(), value: next, previous, at });
    }
  }

  /**
   * Moves to a value over `glide` seconds from the value the parameter has reached at `at`,
   * replacing whatever was scheduled from then on. Returns false for a parameter that can only be
   * set at once: one that is not a number, or not audio-rate.
   */
  private applyGlide(
    value: ParamValue,
    at: number,
    glide: number,
    synced: string | null = null,
  ): boolean {
    if (this.meta.kind !== 'number') return false;
    const to = value as number;
    const end = at + glide;
    const automation = this.automation;
    if (automation) {
      automation.prune(Math.min(at, this.node.engine.now()));
      const { value: reached } = automation.hold(at);
      // An anchor: without one a ramp with nothing scheduled before it would start from time 0.
      automation.set(reached, at);
      automation.rampTo(to, end, 'linear');
    } else if (this.links) {
      // A macro's exposed parameter: glide each inner parameter it drives.
      for (const link of this.links()) {
        link.param.applySet(link.scale ? link.scale(to) : to, at, glide);
      }
    } else {
      return false;
    }
    const previous = this.base;
    const previousSynced = this.syncedTo;
    this.follow(synced);
    this.base = to;
    this.baseLine.prune(this.node.engine.now());
    this.baseLine.truncateAfter(at);
    this.baseLine.set(end, to);
    if (to !== previous || synced !== previousSynced) {
      this.emitChange({ param: this.asPublic(), value: to, previous, at: end });
    }
    return true;
  }

  /** After a ramp in flight was stopped: its target is no longer a value the parameter will have. */
  private settle(held: { rampEnd: number | null }, at: number): void {
    if (held.rampEnd !== null && held.rampEnd > at) this.baseLine.remove(held.rampEnd);
  }

  /** Tells this parameter's listeners and the scope's `param:changed` listeners. */
  private emitChange(given: ParamChange): void {
    const change: ParamChange =
      this.meta.kind === 'number' && this.meta.sync === true
        ? { ...given, synced: this.syncedTo, ...(this.retiming ? { fromTempo: true } : {}) }
        : given;
    this.events.emit('change', change);
    this.node.scope.paramChanged(change);
  }

  get normalized(): number {
    const meta = this.meta;
    if (meta.kind === 'number') return toNormalized(this.base as number, meta);
    if (meta.kind === 'boolean') return this.base ? 1 : 0;
    const index = meta.choices.indexOf(this.base as string);
    return meta.choices.length > 1 ? Math.max(index, 0) / (meta.choices.length - 1) : 0;
  }

  setNormalized(position: number, options?: SetOptions): this {
    const meta = this.meta;
    const clamped = Math.min(1, Math.max(0, position));
    if (meta.kind === 'number') return this.set(fromNormalized(clamped, meta), options);
    if (meta.kind === 'boolean') return this.set(clamped >= 0.5, options);
    const index = Math.round(clamped * (meta.choices.length - 1));
    return this.set(meta.choices[index] ?? meta.default, options);
  }

  ramp(target: number, options: RampOptions): this {
    this.applyRamp(target, this.node.engine.resolveAt(options.at), options);
    return this;
  }

  applyRamp(target: number, at: number, options: Omit<RampOptions, 'at'>): void {
    this.node.scope.paramSet(this.node, this.name);
    const check = (): void => this.checkRamp(target, options);
    if (this.later(at, check, () => this.applyRamp(target, at, options))) return;
    check();
    // A ramp to a number is a decision about seconds: the parameter stops following the tempo.
    this.follow(null);
    if (this.meta.kind === 'number' && !this.automation && this.links) {
      // A macro's exposed parameter: ramp each inner parameter it drives.
      const to = this.coerce(target) as number;
      const from = options.from;
      for (const link of this.links()) {
        const scale = link.scale ?? ((value: number) => value);
        link.param.applyRamp(scale(to), at, {
          ...options,
          ...(from === undefined ? {} : { from: scale(from) }),
        });
      }
      const previous = this.base;
      const end = at + options.duration;
      this.base = to;
      this.baseLine.set(end, to);
      if (to !== previous) {
        this.emitChange({ param: this.asPublic(), value: to, previous, at: end });
      }
      return;
    }
    const automation = this.automation;
    if (!automation) return;
    const to = target;
    automation.prune(Math.min(at, this.node.engine.now()));
    // A ramp still in flight stops here, at the value it has reached, so its end cannot pull this
    // one off course.
    const held = automation.cut(at);
    this.settle(held, at);
    const from = options.from === undefined ? held.value : options.from;
    const end = at + options.duration;
    automation.set(from, at);
    if (options.curve === 'exp') {
      // An exponential ramp cannot start at, end at, or cross zero.
      const floor = 1e-4;
      const safeFrom = Math.abs(from) < floor ? floor * (to < 0 ? -1 : 1) : from;
      const safeTo = Math.abs(to) < floor ? floor * (safeFrom < 0 ? -1 : 1) : to;
      if (safeFrom !== from) automation.set(safeFrom, at);
      if (Math.sign(safeFrom) === Math.sign(safeTo)) automation.rampTo(safeTo, end, 'exp');
      else automation.rampTo(to, end, 'linear');
    } else {
      automation.rampTo(to, end, 'linear');
    }
    const previous = this.base;
    this.base = to;
    this.baseLine.set(end, to);
    if (to !== previous) {
      this.emitChange({ param: this.asPublic(), value: to, previous, at: end });
    }
  }

  offset(amount: number, options?: OffsetOptions): this {
    this.applyOffset(amount, this.node.engine.resolveAt(options?.at), options?.duration);
    return this;
  }

  applyOffset(amount: number, at: number, duration?: number): void {
    const check = (): void => {
      if (this.meta.kind !== 'number') throw this.error(`cannot be offset: it is not a number`);
      if (!Number.isFinite(amount)) throw this.error(`offset must be a finite number`);
      if (duration !== undefined && !(duration >= 0 && Number.isFinite(duration))) {
        throw this.error(`offset needs a duration of 0 or more seconds`);
      }
    };
    if (this.later(at, check, () => this.applyOffset(amount, at, duration))) return;
    check();
    const end = duration === undefined ? undefined : at + duration;
    this.offsetLine.prune(this.node.engine.now());
    this.offsetLine.set(at, amount);
    if (end !== undefined) this.offsetLine.set(end, 0);

    const audio = this.audioParam;
    if (audio) {
      const source = this.ensureOffsetSource(audio);
      source.offset.setValueAtTime(amount, at);
      if (end !== undefined) source.offset.setValueAtTime(0, end);
    } else if (this.target && !isAudioParam(this.target)) {
      this.target(this.effectiveAt(at), at);
      if (end !== undefined) this.target(this.effectiveAt(end), end);
    }
  }

  clearOffset(options?: At): this {
    this.applyOffset(0, this.node.engine.resolveAt(options?.at));
    return this;
  }

  cancel(options?: At): this {
    this.applyCancel(this.node.engine.resolveAt(options?.at));
    return this;
  }

  applyCancel(at: number): void {
    if (
      this.later(
        at,
        () => undefined,
        () => this.applyCancel(at),
      )
    )
      return;
    this.automation?.cancel(at);
    this.offsetSource?.offset.cancelScheduledValues(at);
    this.baseLine.truncate(at);
    this.offsetLine.truncate(at);
    this.base = this.baseLine.valueAt(Number.POSITIVE_INFINITY);
  }

  reset(options?: SetOptions): this {
    return this.set(this.meta.default, options);
  }

  /** Base value plus any offset active at the time. */
  effectiveAt(time: number): ParamValue {
    const base = this.baseLine.valueAt(time);
    return typeof base === 'number' ? base + this.offsetLine.valueAt(time) : base;
  }

  get modulators(): readonly Modulation[] {
    return this.mods;
  }

  /** Records that a node's output now feeds this parameter. The native connection is made by the caller. */
  addModulation(source: NodeImpl, disconnect: () => void): Modulation {
    const modulation: Modulation = {
      source: source as unknown as Node,
      target: this as unknown as Param<number>,
      disconnect,
    };
    this.mods = [...this.mods, modulation];
    this.events.emit('modulators', this.mods);
    return modulation;
  }

  removeModulation(source: NodeImpl): void {
    const next = this.mods.filter((modulation) => (modulation.source as unknown) !== source);
    if (next.length === this.mods.length) return;
    this.mods = next;
    this.events.emit('modulators', this.mods);
  }

  on(event: 'change', listener: (change: ParamChange) => void): Unsubscribe;
  on(event: 'modulators', listener: (modulators: readonly Modulation[]) => void): Unsubscribe;
  on(
    event: keyof ParamEvents,
    listener: ((change: ParamChange) => void) | ((modulators: readonly Modulation[]) => void),
  ): Unsubscribe {
    return this.events.on(event, listener as ParamEvents[typeof event]);
  }

  private asPublic(): Param {
    return this as unknown as Param;
  }

  dispose(): void {
    this.follow(null);
    if (this.offsetSource) {
      try {
        this.offsetSource.stop();
      } catch {
        // already stopped
      }
      this.offsetSource.disconnect();
      this.offsetSource = null;
    }
    this.mods = [];
    this.events.clear();
    this.target = undefined;
    this.automation = null;
  }

  /**
   * Throws what setting this value would throw, and sets nothing. For a macro's exposed parameter
   * that includes what the inner parameters it drives would say.
   */
  check(value: ParamValue): void {
    const next = this.coerce(value);
    for (const link of this.links?.() ?? []) {
      link.param.check(link.scale && typeof next === 'number' ? link.scale(next) : next);
    }
  }

  /** Throws what this glide time would throw. */
  private checkGlide(glide: number | undefined): void {
    if (glide !== undefined && !(glide >= 0 && Number.isFinite(glide))) {
      throw this.error(`needs a glide of 0 or more seconds, got ${JSON.stringify(glide)}`);
    }
  }

  /** Throws what this ramp would throw, and schedules nothing. */
  private checkRamp(target: number, options: Omit<RampOptions, 'at'>): void {
    const { duration, from } = options;
    if (!(duration >= 0 && Number.isFinite(duration))) {
      throw this.error(`ramp needs a duration of 0 or more seconds`);
    }
    if (from !== undefined && !Number.isFinite(from)) {
      throw this.error(`ramp needs a finite number to start from, got ${JSON.stringify(from)}`);
    }
    if (this.meta.kind === 'number' && !this.audioParam && this.links) {
      const to = this.coerce(target) as number;
      for (const link of this.links()) {
        const scale = link.scale ?? ((value: number) => value);
        link.param.checkRamp(scale(to), {
          ...options,
          ...(from === undefined ? {} : { from: scale(from) }),
        });
      }
      return;
    }
    if (this.meta.kind !== 'number' || !this.audioParam) {
      throw this.error(`cannot be ramped: only audio-rate number parameters can`);
    }
    this.coerce(target);
  }

  /**
   * During a build, something asked of a parameter that was there before the build is checked at
   * once and done only when the build succeeds. Returns whether that is the case here.
   */
  private later(at: number, check: () => void, run: () => void): boolean {
    const tx = this.node.engine.holding(this.node);
    if (!tx) return false;
    check();
    if (!(at >= 0 && Number.isFinite(at))) {
      throw this.error(`needs a time of 0 or more seconds, got ${String(at)}`);
    }
    tx.defer(() => {
      if (!this.node.disposed) run();
    });
    return true;
  }

  /** Checks a value against the parameter's kind. */
  private coerce(value: ParamValue): ParamValue {
    if (typeof value === 'string' && this.meta.kind === 'number' && this.meta.sync === true) {
      return this.lengthToValue(value);
    }
    return checkValue(this.meta, value, this.node);
  }

  private ensureOffsetSource(audio: AudioParam): ConstantSourceNode {
    if (!this.offsetSource) {
      const source = new ConstantSourceNode(this.node.engine.context, { offset: 0 });
      source.connect(audio);
      source.start();
      this.offsetSource = source;
    }
    return this.offsetSource;
  }

  private error(problem: string): CrackedUpError {
    return paramError(this.meta, this.node, problem);
  }
}

/** The error for a request a parameter refuses. It names the parameter and its node. */
export function paramError(
  meta: ParamMeta,
  node: { readonly type: string; readonly id: string },
  problem: string,
): CrackedUpError {
  return new CrackedUpError(
    'invalid-param',
    `"${meta.name}" on ${node.type} "${node.id}" ${problem}.`,
    { nodeId: node.id },
  );
}

/**
 * Checks a value against a parameter's kind and returns it as the parameter will hold it. Shared
 * with the remote, so a script in a sandbox is refused the same values, with the same words.
 */
export function checkValue(
  meta: ParamMeta,
  value: ParamValue,
  node: { readonly type: string; readonly id: string },
): ParamValue {
  if (meta.kind === 'number') {
    if (typeof value === 'string' && meta.sync === true) {
      try {
        durationToBeats(value as Duration);
      } catch {
        throw paramError(
          meta,
          node,
          `needs a number or a note length such as '1/8d', got ${JSON.stringify(value)}`,
        );
      }
      return value;
    }
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw paramError(meta, node, `needs a finite number, got ${JSON.stringify(value)}`);
    }
    // The metadata range is the range a control covers, not a limit: modulation depths and the like
    // legitimately go beyond it, and the AudioParam enforces its own hard limits.
    return value;
  }
  if (meta.kind === 'boolean') {
    if (typeof value === 'boolean') return value;
    if (value === 0 || value === 1) return value === 1;
    throw paramError(meta, node, `needs true or false, got ${JSON.stringify(value)}`);
  }
  if (typeof value !== 'string' || !meta.choices.includes(value)) {
    throw paramError(
      meta,
      node,
      `must be one of ${meta.choices.join(', ')}; got ${JSON.stringify(value)}`,
    );
  }
  return value;
}

/**
 * What a note length of `seconds` makes for a parameter with `sync`: the seconds, or for one with
 * `syncAs: 'period'` the rate of one cycle per length, in Hz (infinite for a length of nothing), and
 * for one with `syncAs: 'ms'` the milliseconds.
 */
export function syncedValue(meta: NumberParamMeta, seconds: number): number {
  if (meta.syncAs === 'ms') return seconds * 1000;
  if (meta.syncAs !== 'period') return seconds;
  return seconds > 0 ? 1 / seconds : Number.POSITIVE_INFINITY;
}
