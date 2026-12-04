/**
 * Proposed surface of `cracked-up/remote`: the scripting API for code that runs where there is no
 * audio graph, such as a sandboxed iframe or a Worker.
 *
 * The goal: a script written against `__` and the transport behaves the same whether it runs next to
 * the engine or inside a sandbox. Inside a sandbox, the same interfaces are backed by a mirror of the
 * scope's state for reads, and by commands for writes.
 *
 *   sandbox                                   host
 *   -------                                   ----
 *   remote.__ / remote.transport   --RemoteMessage-->   link.receive()  -> scope.dispatch(), transport
 *   remote.receive()               <--HostMessage---    link (sequence events, state patches, calls)
 *
 * How each kind of work crosses the boundary:
 * - Building and editing a graph: the remote records chains into GraphData and sends an `apply` command.
 *   A bus's inserts are part of that graph (`GraphData.inserts`), so they travel the same way.
 * - Node operations (trigger, set, ramp, offset, call, ...): one command each, stamped with a time.
 * - Reading state (`param.value`, a sequence's steps, buffer durations and slices): answered from the
 *   mirror, which the host keeps current with patches. Reads are synchronous, as they are locally.
 * - Sequences: the remote sends the sequence's options; the callback stays in the sandbox. The host's
 *   transport sends each event ahead of time, the sandbox runs the callback, and the commands it
 *   produces default to the event's time. The round trip must fit inside the transport's look-ahead.
 *   `poll` readings (`node.on('value')`) cross as `values` messages, for the nodes named in a `watch`
 *   message, batched and rate-capped by the host. The script's listeners are replaced by each
 *   `remote.build()`, as the host's are by `scope.build()`.
 *   Step listeners (`sequence.on('step')`, `transport.on('step')`) are the host's: added there to the
 *   sequence the remote declared (`scope.transport.get(name)`), they run before the event is sent.
 *   In the sandbox both throw `unsupported`; steps are not sent across for them.
 * - Custom macros defined in the sandbox: the inner graph and exposed parameters travel as data. The
 *   macro's methods, trigger and release run in the sandbox, so the host forwards calls to it.
 *
 * Not available remotely: native AudioNodes (`node.output`, `bus.input`), `defineNode` with a `build`
 * function, and worklets. Those need the audio context and stay on the host.
 *
 * Times: a remote has no audio clock. Inside a sequence callback an operation defaults to the event's
 * time, as it does locally. Anywhere else it is sent with time 0, which the host reads as "now".
 *
 */

import type { Command, GraphData, GraphError, Json, ScopeApi, ScopeSnapshot } from './graph';
import type { MacroDefinition, NodeCategory, NodeTypeInfo, OptionInfo } from './nodes';
import type { ParamMetaInput } from './params';
import type { ParamValue } from './params';
import type {
  Pattern,
  Position,
  ScheduledEvent,
  Sequence,
  SequenceCallback,
  SequenceOptions,
  StepCallback,
  Duration,
} from './transport';
import type { Unsubscribe } from './params';

/** A sequence event as data. The remote rebuilds the event object (including `at()`) from it. */
export interface SequenceEventData {
  readonly name: string;
  readonly time: number;
  readonly duration: number;
  readonly beat: number;
  readonly bar: number;
  readonly index: number;
  readonly value: number;
  readonly cycle: number;
}

export interface TransportSnapshot {
  readonly bpm: number;
  readonly swing: number;
  readonly timeSignature: readonly [number, number];
  readonly stepLength: Duration;
  readonly state: 'stopped' | 'started' | 'paused';
}

/** A macro defined inside the sandbox, as the host sees it. */
export interface RemoteMacroData {
  readonly type: string;
  readonly category?: NodeCategory;
  readonly description?: string;
  /** Exposed parameters. A drive's `scale` must be in its data form; a function cannot travel. */
  readonly params: Readonly<
    Record<
      string,
      ParamMetaInput & {
        drives: readonly {
          select: string;
          param: string;
          scale?: { multiply?: number; add?: number };
        }[];
      }
    >
  >;
  readonly shorthand?: string;
  readonly options?: Readonly<Record<string, OptionInfo>>;
  readonly triggerOptions?: Readonly<Record<string, OptionInfo>>;
  /**
   * The inner graph the definition builds when given no options. Instances the sandbox creates carry
   * their own graph (in `init.remote.graph`), built by the sandbox with that instance's options; this
   * one is for instances created on the host.
   */
  readonly graph: GraphData;
  /** Names of the methods the sandbox implements, including `trigger` and `release` when present. */
  readonly methods: readonly string[];
}

/** Sandbox to host. */
export type RemoteMessage =
  | {
      type: 'commands';
      commands: readonly Command[];
      /**
       * Present when the commands are one `remote.build()`: its number. The host then applies all of
       * them or none, and answers with a `built` message carrying the same number.
       */
      build?: number;
    }
  | { type: 'define'; macro: RemoteMacroData }
  /**
   * The ids of the `poll` nodes the script listens to (`node.on('value')`), always the whole list.
   * The host sends readings for these and no others. At most `MAX_WATCHED` are honoured.
   */
  | { type: 'watch'; nodes: readonly string[] };

/** Host to sandbox. */
export type HostMessage =
  | { type: 'event'; event: SequenceEventData; steps: readonly number[] }
  | { type: 'transport'; transport: TransportSnapshot }
  /** Base values that changed on the host (a slider, MIDI learn, another collaborator). */
  | {
      type: 'params';
      /** `synced` is the note length a tempo-following parameter now follows, null for a number. */
      changes: readonly {
        node: string;
        param: string;
        value: ParamValue;
        synced?: string | null;
      }[];
    }
  /** The scope's graph changed on the host. */
  | { type: 'snapshot'; snapshot: ScopeSnapshot }
  /** Something the remote sent could not be applied. */
  | { type: 'error'; error: RemoteError }
  /**
   * Readings of watched `poll` nodes, oldest first. The host sends at most one of these every 20 ms,
   * with at most 64 readings: when more arrive in that time the oldest are dropped, so a script
   * cannot make the host send a flood, and a slow script is not buried.
   */
  | {
      type: 'values';
      readings: readonly { node: string; value: number; time: number }[];
    }
  /**
   * The answer to a `remote.build()`. With `ok: false` nothing of it was applied (the reasons were
   * sent as `error` messages first), and the remote goes back to what it held before that build.
   */
  | { type: 'built'; build: number; ok: boolean }
  | { type: 'buffer'; key: string; duration: number; slices: readonly number[] }
  /**
   * A method of a sandbox-defined macro was called (`trigger` and `release` included). `path` is the
   * instance's id, preceded by the ids of the macro instances it is nested inside, outermost first.
   */
  | {
      type: 'call';
      path: readonly string[];
      method: string;
      args: Readonly<Record<string, Json>>;
      at: number;
    };

/** A `GraphError` as data. */
export type RemoteError = Pick<GraphError, 'code' | 'message' | 'nodeId'>;

/** What a remote needs to start: everything `RemoteOptions` asks for except `send`. */
export type RemoteState = Required<
  Pick<RemoteOptions, 'snapshot' | 'transport' | 'types' | 'buffers'>
>;

/** What a sandbox can know about a buffer in the host's store. */
export interface BufferInfo {
  readonly key: string;
  /** Seconds. */
  readonly duration: number;
  readonly slices: readonly number[];
}

/** The host's buffer store as a sandbox sees it. */
export interface RemoteBuffers {
  /** A buffer that has finished loading on the host, or undefined. */
  get(key: string): BufferInfo | undefined;
  /** Asks the host to load a URL. The host may refuse. `get` answers once it has loaded. */
  load(url: string, options?: { key?: string }): void;
  /**
   * Replaces a buffer's slice boundaries, as setting `ref.slices` does on the host. The host may
   * refuse. `get` answers with the new list at once.
   */
  setSlices(key: string, boundaries: readonly number[]): void;
}

/**
 * The part of the transport a remote script can use. Tempo changes are sent as `transport` commands.
 *
 * Not here: the position, `start`, `stop` and `seek`, the list of `sequences` (`get(name)` finds
 * one), and step listeners, which are the host's: `on('step')` here and on a remote's sequence
 * throws `unsupported`.
 */
export interface RemoteTransport {
  bpm: number;
  swing: number;
  readonly timeSignature: readonly [number, number];
  readonly stepLength: Duration;
  readonly state: 'stopped' | 'started' | 'paused';
  /**
   * As on the host. A sequence without a name is told apart by its position among the unnamed
   * sequences a `build` declares, so give sequences names if their order may change.
   */
  sequence(options: SequenceOptions, callback: SequenceCallback): Sequence;
  sequence(name: string, options: SequenceOptions, callback: SequenceCallback): Sequence;
  steps(pattern: Pattern, callback: StepCallback): Sequence;
  steps(name: string, pattern: Pattern, callback: StepCallback): Sequence;
  at(position: Position, callback: (event: ScheduledEvent) => void): Unsubscribe;
  every(
    interval: Duration,
    callback: (event: ScheduledEvent) => void,
    options?: { offset?: Duration; order?: number },
  ): Unsubscribe;
  get(name: string): Sequence | undefined;
  clear(name?: string): this;
  seconds(duration: Duration): number;
  on(event: 'tempo', listener: (bpm: number) => void): Unsubscribe;
  on(event: 'start' | 'stop', listener: () => void): Unsubscribe;
}

export interface RemoteOptions {
  /** Delivers messages to the host. Batched: one call per turn of the event loop at most. */
  send(message: RemoteMessage): void;
  snapshot: ScopeSnapshot;
  transport: TransportSnapshot;
  /** `registry.list()` from the host, so chain methods and setters exist for every node type. */
  types: readonly NodeTypeInfo[];
  /** The buffers loaded on the host when the remote is created. */
  buffers?: readonly BufferInfo[];
}

export interface Remote {
  /** The same `__` a local script gets, backed by the mirror and by commands. */
  readonly __: ScopeApi;
  readonly transport: RemoteTransport;
  readonly buffers: RemoteBuffers;

  /**
   * Registers a macro written in the sandbox. Its inner graph is built here and sent as data; its
   * `trigger`, `release` and `methods` run here whenever the host calls them. A drive's `scale` must
   * be in the data form (`{ multiply, add }`). Defining the same type again replaces it.
   */
  define(definition: MacroDefinition): void;

  /** Feed every message from the host here. */
  receive(message: HostMessage): void;

  /**
   * Runs `fn` and makes the scope match what it built, like `Scope.build`: the host keeps nodes that
   * are unchanged, and sequences `fn` no longer declares are removed.
   *
   * All or nothing, as there. If `fn` throws, nothing is sent and the error is rethrown; that
   * includes a parameter value of the wrong kind, which is checked here as it is on the host. What
   * only the host can tell (a bus that does not exist, a node that cannot be built there) it finds
   * when the build arrives: it then applies none of it, reports why through `on('error')`, and this
   * remote goes back to what it held before the build, callbacks included.
   */
  build(fn: (__: ScopeApi) => void): void;

  /** The graph as this remote currently believes it to be. */
  describe(): GraphData;

  /** Sends what is waiting now instead of at the end of the current turn of the event loop. */
  flush(): void;

  /** Errors the host reports back, and errors thrown by this remote's sequence callbacks. */
  on(event: 'error', listener: (error: RemoteError) => void): () => void;
}

export interface LinkOptions {
  /** Delivers messages to the sandbox. */
  send(message: HostMessage): void;
  /**
   * Called for every command before it is applied. Return false to drop it. Use this to refuse tempo
   * changes, restrict which URLs may be loaded, or cap how many nodes a script may create.
   */
  allow?(command: Command): boolean;
}

export interface Link {
  /** Feed every message from the sandbox here. Commands are applied to the linked scope only. */
  receive(message: RemoteMessage): void;
  /**
   * What to create the remote with. Plain data, safe to post to a frame or Worker. Take it right
   * before creating the remote, so nothing changes in between.
   */
  state(): RemoteState;
  /** Stops forwarding and removes the sequences and macro types the remote created. */
  dispose(): void;
}
