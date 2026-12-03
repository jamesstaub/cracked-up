/**
 * The scripting API as data: the members of `__`, the transport, chains, selections, buses,
 * sequences, parameters and sequence events, with how to call them and what they do. Node types,
 * parameter setters and helpers are not here: those come from the catalog.
 *
 * The text follows the declarations in `src/api/`. A test checks that every method named here exists
 * on the real objects.
 */

export interface ApiMember {
  readonly name: string;
  /** How to call it. A property has none. */
  readonly signature?: string;
  readonly description: string;
  /** What the member gives back, when completion can continue from it. */
  readonly returns?: ReceiverKind | 'same';
}

/** An option of an options object: `{ at }`, `{ duration }`. */
export interface ApiOption {
  readonly name: string;
  readonly type: string;
  readonly default?: string;
  readonly description: string;
}

export type ReceiverKind =
  | 'dunder'
  | 'transport'
  | 'chain'
  | 'selection'
  | 'node'
  | 'bus'
  /** What adding an insert to a bus returns: `__.bus('drums').compressor()`. */
  | 'inserts'
  | 'sequence'
  | 'param'
  | 'event'
  | 'position'
  /** The midi object of `cracked-up/midi`, when a host offers it to scripts. */
  | 'midi'
  | 'midiOut'
  | 'follow'
  | 'binding'
  /** What a `midi.on` listener is given. */
  | 'midiEvent'
  /** What `keyPress` / `keyRelease` and `mouseMovement` callbacks are given. */
  | 'keyInfo'
  | 'mouseInfo';

const TARGET = 'a selector, a selection, a node, a bus or a parameter';

export const DUNDER_CALL: ApiMember = {
  name: '__',
  signature: '__(selector?)',
  description:
    "With no argument, starts a chain: __().saw().lowpass(500).to('main'). With a selector, selects existing nodes: __('#bass'), __('sampler'), __('.drums').",
};

export const API: Readonly<Record<ReceiverKind, readonly ApiMember[]>> = {
  dunder: [
    {
      name: 'transport',
      description: 'The transport: tempo, position, sequences, every and at.',
      returns: 'transport',
    },
    {
      name: 'bus',
      signature: 'bus(name)',
      description:
        "A named mix point, made on first use. It feeds 'main' until sent elsewhere with to().",
      returns: 'bus',
    },
    {
      name: 'scope',
      description: 'The scope this __ belongs to: its nodes, buses and sequences.',
    },
  ],
  transport: [
    { name: 'bpm', description: 'Tempo in beats per minute. Assign to change it.' },
    {
      name: 'swing',
      description: 'Default swing for sequences that do not set their own. 0.5 is straight.',
    },
    { name: 'timeSignature', description: '[beats per bar, beat unit], such as [4, 4].' },
    {
      name: 'stepLength',
      description: "Default step length for sequences and steps(). Starts as '1/16'.",
    },
    { name: 'state', description: "'stopped', 'started' or 'paused'." },
    {
      name: 'position',
      description: 'Where the transport is: beats, bar, beatInBar, seconds.',
      returns: 'position',
    },
    {
      name: 'loop',
      description: 'A region of the transport to loop, { start, end }, or null to play on.',
    },
    {
      name: 'sequence',
      signature: 'sequence(name?, options, callback)',
      description:
        'Adds a repeating pattern. The callback gets an event for each step, a little ahead of the sound. With a name, a later call with the same name replaces the earlier sequence in place and in time.',
      returns: 'sequence',
    },
    {
      name: 'steps',
      signature: 'steps(name?, pattern, callback)',
      description:
        'A sequence at the default step length whose callback gets (index, value, steps, event).',
      returns: 'sequence',
    },
    {
      name: 'every',
      signature: 'every(interval, callback, options?)',
      description: "Calls back repeatedly: every('4 bars', fn). options: { offset, order }.",
    },
    {
      name: 'at',
      signature: 'at(position, callback)',
      description: 'Calls back once at a position.',
    },
    {
      name: 'sequences',
      description:
        'The named sequences of this scope, in the order they were first made. Read their name, steps and options, or mute one.',
    },
    {
      name: 'get',
      signature: 'get(name)',
      description:
        "A named sequence of this scope, or undefined: get('kick').update({ steps: 'x.x.' }).",
      returns: 'sequence',
    },
    {
      name: 'clear',
      signature: 'clear(name?)',
      description:
        'Removes one named sequence, or with no name everything this scope has scheduled.',
      returns: 'same',
    },
    {
      name: 'seconds',
      signature: 'seconds(duration)',
      description: "Seconds a duration lasts at the current tempo: seconds('1 bar').",
    },
    {
      name: 'start',
      signature: 'start(options?)',
      description: 'Starts the transport. options: { at, from }.',
      returns: 'same',
    },
    {
      name: 'stop',
      signature: 'stop(options?)',
      description: 'Stops and returns to the start.',
      returns: 'same',
    },
    {
      name: 'pause',
      signature: 'pause(options?)',
      description: 'Stops and keeps the position.',
      returns: 'same',
    },
    {
      name: 'seek',
      signature: 'seek(position)',
      description: 'Moves to a position.',
      returns: 'same',
    },
    {
      name: 'toAudioTime',
      signature: 'toAudioTime(position)',
      description: 'The audio-clock time of a position.',
    },
    {
      name: 'toBeats',
      signature: 'toBeats(audioTime)',
      description: 'The position in beats of an audio-clock time.',
    },
    {
      name: 'on',
      signature: 'on(event, listener)',
      description:
        "Listens for 'tempo', 'start', 'stop' or 'late' (the scheduler fell behind and skipped events), or with 'step' for every step of this scope's sequences, before each one's callback. Returns a function that stops listening. 'step' and 'late' are not available in a sandbox.",
    },
    {
      name: 'onDisplay',
      signature: 'onDisplay(listener)',
      description:
        "Calls the listener on an animation frame once a sequence's step is heard, with the step's event: for playheads, which a sequence's callback is too early to move. Only steps whose callback ran, of this scope's sequences (every scope's on engine.transport); steps not yet heard when the transport stops are dropped. Returns a function that stops it. Not in an offline render or a sandbox.",
    },
  ],
  chain: [
    {
      name: 'to',
      signature: 'to(bus)',
      description: "Ends the chain at a named bus: to('main').",
      returns: 'same',
    },
    {
      name: 'connect',
      signature: 'connect(target)',
      description: `Connects the tail to ${TARGET}. The chain continues from the same tail.`,
      returns: 'same',
    },
    {
      name: 'modulate',
      signature: 'modulate(target, param)',
      description:
        "Connects the tail to a parameter of the target, for modulators: modulate('#filter', 'frequency').",
      returns: 'same',
    },
    {
      name: 'split',
      signature: 'split(...branches)',
      description:
        'Parallel branches. Each function gets a chain starting at the current tail; the chain then continues from all the branch tails together.',
      returns: 'same',
    },
    {
      name: 'tail',
      description: 'The node or nodes the next call will connect from, as a selection.',
      returns: 'selection',
    },
    {
      name: 'nodes',
      description: 'Every node this chain has made, in order, as a selection.',
      returns: 'selection',
    },
  ],
  selection: [
    {
      name: 'set',
      signature: 'set(values, options?)',
      description:
        'Sets parameter values on every selected node that has the parameter: set({ frequency: 200 }). With { glide: 0.02 } the value moves there smoothly from wherever it is, which is the way to follow a fader.',
      returns: 'same',
    },
    {
      name: 'trigger',
      signature: 'trigger(options?)',
      description:
        "Starts a voice or opens the gate. Options: at, duration, the type's own trigger options, and any parameter value to use for this one trigger.",
      returns: 'same',
    },
    {
      name: 'release',
      signature: 'release(options?)',
      description: 'Closes the gate. options: { at, pitch }.',
      returns: 'same',
    },
    {
      name: 'ramp',
      signature: 'ramp(param, target, options)',
      description:
        "Moves a parameter to a value over time, from the value it has reached: ramp('frequency', 2000, { duration: 1 }).",
      returns: 'same',
    },
    {
      name: 'offset',
      signature: 'offset(param, amount, options?)',
      description: 'Adds a temporary amount on top of a parameter without changing its base value.',
      returns: 'same',
    },
    {
      name: 'param',
      signature: 'param(name)',
      description:
        'The named parameter of the first selected node. Read it with .value. Throws if nothing is selected.',
      returns: 'param',
    },
    {
      name: 'params',
      signature: 'params(name)',
      description: 'The named parameter of each selected node that has it.',
    },
    {
      name: 'call',
      signature: 'call(method, args?, options?)',
      description: "Calls a method the node type declares: call('clear').",
      returns: 'same',
    },
    {
      name: 'setOption',
      signature: 'setOption(name, value, options?)',
      description:
        "Changes a creation option that can change on a living node, such as a sampler's sound: setOption('buffer', 'snare'). Voices already sounding finish on the old sound.",
      returns: 'same',
    },
    {
      name: 'bypass',
      signature: 'bypass(on?, options?)',
      description:
        'Bypasses every selected node, or with false brings them back. A bypassed effect passes its input through; a bypassed source is silent.',
      returns: 'same',
    },
    {
      name: 'connect',
      signature: 'connect(target)',
      description: `Connects every selected node to ${TARGET}.`,
      returns: 'same',
    },
    {
      name: 'to',
      signature: 'to(bus)',
      description: 'Connects every selected node to a named bus.',
      returns: 'same',
    },
    {
      name: 'disconnect',
      signature: 'disconnect()',
      description: 'Removes the connections out of every selected node.',
      returns: 'same',
    },
    {
      name: 'chain',
      signature: 'chain()',
      description: 'Starts a chain whose first new node is fed by every selected node.',
      returns: 'chain',
    },
    {
      name: 'select',
      signature: 'select(selector)',
      description:
        'Searches inside the selected nodes, which is how the inside of a macro is reached.',
      returns: 'selection',
    },
    {
      name: 'filter',
      signature: 'filter(selector | predicate)',
      description: 'The selected nodes that match a selector or a function.',
      returns: 'same',
    },
    {
      name: 'each',
      signature: 'each(fn)',
      description: 'Calls fn(node, index) for every selected node.',
      returns: 'same',
    },
    {
      name: 'first',
      signature: 'first()',
      description: 'The first selected node, or undefined.',
      returns: 'node',
    },
    {
      name: 'at',
      signature: 'at(index)',
      description: 'The selected node at an index, or undefined.',
      returns: 'node',
    },
    { name: 'length', description: 'How many nodes are selected.' },
    { name: 'nodes', description: 'The selected nodes, as an array.' },
    {
      name: 'dispose',
      signature: 'dispose()',
      description: 'Removes every selected node from the graph.',
    },
  ],
  node: [
    { name: 'id', description: "Unique within the node's scope." },
    {
      name: 'autoId',
      description:
        'True when the node was made without an id and was given one from its type and position, such as lowpass-0. A rebuild matches such a node by its place among the nodes of its type.',
    },
    { name: 'type', description: "The node type's name." },
    { name: 'classes', description: "The node's classes, as a Set." },
    { name: 'tags', description: "The node's tags." },
    { name: 'params', description: "The node's parameters, by name." },
    {
      name: 'param',
      signature: 'param(name)',
      description: 'The named parameter.',
      returns: 'param',
    },
    {
      name: 'bypass',
      description:
        'Assign true to bypass the node: an effect passes its input through, a source is silent.',
    },
    {
      name: 'insertOf',
      description: 'The bus this node is an insert on, or null.',
      returns: 'bus',
    },
    {
      name: 'insideScope',
      description:
        'For a macro instance: the private scope holding its inner nodes. Otherwise null.',
    },
    {
      name: 'buffer',
      description:
        "For a sampler: the buffer store entry it plays (key, duration, slices, buffer), or null. Its duration is the real range of start, end, loopStart and loopEnd. It follows setOption('buffer', ...).",
    },
    {
      name: 'activeVoices',
      signature: 'activeVoices(at?)',
      description:
        'How many voices of a sampler are sounding at an audio time (default: now), against maxVoices. Cheap enough to ask on every animation frame. 0 for other node types, and always in a sandbox.',
    },
    {
      name: 'maxVoices',
      description:
        'The most voices a sampler sounds at once with choke off (its voices option, 16 by default), or null for node types without voices. Known in a sandbox too.',
    },
    {
      name: 'playheads',
      signature: 'playheads(at?, into?)',
      description:
        'Where each sounding voice of a sampler is in its sound at an audio time (default: now), in seconds from the start of the buffer. For drawing a play cursor. Empty when nothing sounds, for other node types, and always in a sandbox.',
    },
    {
      name: 'connect',
      signature: 'connect(target)',
      description: 'Connects this node to a node, a bus or a parameter.',
      returns: 'same',
    },
    {
      name: 'disconnect',
      signature: 'disconnect(target?)',
      description: 'Removes one connection, or all of them.',
      returns: 'same',
    },
    {
      name: 'trigger',
      signature: 'trigger(options?)',
      description: 'Starts a voice or opens the gate.',
      returns: 'same',
    },
    {
      name: 'release',
      signature: 'release(options?)',
      description: 'Closes the gate.',
      returns: 'same',
    },
    {
      name: 'call',
      signature: 'call(method, args?, options?)',
      description: 'Calls a method the node type declares.',
      returns: 'same',
    },
    {
      name: 'setOption',
      signature: 'setOption(name, value, options?)',
      description:
        "Changes a creation option that can change on a living node, such as a sampler's sound: setOption('buffer', 'snare').",
      returns: 'same',
    },
    { name: 'dispose', signature: 'dispose()', description: 'Removes the node from the graph.' },
  ],
  bus: [
    { name: 'name', description: "The bus's name." },
    {
      name: 'gain',
      description:
        'The level of the bus, a parameter, applied after its inserts: gain.set(0.5). To add a gain node as an insert, use insert().gain().',
      returns: 'param',
    },
    {
      name: 'to',
      signature: 'to(target)',
      description:
        "Sets the bus's destination, where its output goes: a bus name or a bus. Default: 'main'. To send it nowhere, use detach().",
      returns: 'same',
    },
    {
      name: 'detach',
      signature: 'detach()',
      description:
        "Sends the bus's output nowhere, so that it is heard only through chains started from it with send(), and not at all if there are none. to() routes it again.",
      returns: 'same',
    },
    {
      name: 'send',
      signature: 'send()',
      description:
        "Starts a chain fed a copy of this bus's output, after its inserts and level, like an aux send. The bus is not changed: it still goes to its destination, so the chain is heard as well as the bus once it ends somewhere, as in send().reverb().to('main'). To process everything on the bus, add an insert instead: bus('drums').compressor().",
      returns: 'chain',
    },
    {
      name: 'insert',
      signature: 'insert()',
      description:
        'The place to add inserts, with every node type as a method. bus.compressor() is short for bus.insert().compressor(); insert() is the way to the types whose name a bus uses itself, such as gain.',
      returns: 'inserts',
    },
    {
      name: 'inserts',
      description: "The bus's inserts as a selection, in the order the signal passes through them.",
      returns: 'selection',
    },
  ],
  inserts: [
    {
      name: 'to',
      signature: 'to(target)',
      description:
        "Sets the destination of the bus the inserts are on: a bus name or a bus. Default: 'main'.",
      returns: 'same',
    },
    {
      name: 'detach',
      signature: 'detach()',
      description: 'Sends the output of the bus the inserts are on nowhere, as bus.detach() does.',
      returns: 'same',
    },
    {
      name: 'send',
      signature: 'send()',
      description:
        "Starts a chain fed a copy of the bus's output, after its inserts and level, as bus.send() does. The bus is not changed.",
      returns: 'chain',
    },
    { name: 'bus', description: 'The bus the inserts are on.', returns: 'bus' },
    {
      name: 'nodes',
      description: 'The inserts these calls added, in order, as a selection.',
      returns: 'selection',
    },
  ],
  sequence: [
    { name: 'name', description: "The sequence's name, or null." },
    { name: 'steps', description: 'The current steps.' },
    {
      name: 'options',
      description:
        'The options the sequence was made with, as given (steps is the count, array or string passed), or as update last left them. Read-only.',
    },
    { name: 'muted', description: 'Assign true to silence the sequence without stopping it.' },
    {
      name: 'setStep',
      signature: 'setStep(index, value)',
      description: 'Changes one step. Takes effect from the next step.',
      returns: 'same',
    },
    {
      name: 'update',
      signature: 'update(options)',
      description:
        "Changes options or the pattern in place, staying in time, and leaves the callback as it is: update({ steps: 'x..x' }). What is not given stays as it was.",
      returns: 'same',
    },
    {
      name: 'restart',
      signature: 'restart()',
      description: 'Restarts the pattern from its first step at the next step boundary.',
      returns: 'same',
    },
    { name: 'stop', signature: 'stop()', description: 'Removes the sequence.' },
    {
      name: 'on',
      signature: "on('step', listener)",
      description:
        'Calls the listener with the event of every step, rests and muted steps included, before the callback for that step. Returns a function that stops listening. Not available in a sandbox.',
    },
  ],
  param: [
    {
      name: 'value',
      description: 'The base value. It does not include offsets, ramps in flight or modulation.',
    },
    {
      name: 'synced',
      description:
        "For the time of a delay, comb, delayline or tapedelay, and the frequency of an lfo: the note length it follows ('1/8d'), or null for a plain number. While set, `value` is what that length makes at the tempo now: its seconds, or for an lfo's frequency (where the length is one cycle) 1 divided by them, in Hz. Set a note length with `set('1/8d')`; setting a number clears it.",
    },
    {
      name: 'meta',
      description:
        "The parameter's metadata: range, unit, curve, description, `sync` when the parameter takes note lengths, and `syncAs: 'period'` when the length is one cycle of a rate (Hz), not a time.",
    },
    {
      name: 'normalized',
      description:
        "The base value as a position from 0 to 1 through the parameter's range and curve, for a control. Number parameters only.",
    },
    {
      name: 'setNormalized',
      signature: 'setNormalized(position, options?)',
      description:
        'Sets the base value from a position from 0 to 1. Takes { glide } like set, for following a fader.',
      returns: 'same',
    },
    {
      name: 'set',
      signature: 'set(value, options?)',
      description:
        'Sets the base value. With { glide: 0.02 } it moves there smoothly from wherever it is, which is the way to follow a fader.',
      returns: 'same',
    },
    {
      name: 'ramp',
      signature: 'ramp(target, options)',
      description:
        'Moves to a value over time: ramp(2000, { duration: 1 }). It starts from the value reached at that moment, part-way through an earlier ramp or glide included, unless from says otherwise.',
      returns: 'same',
    },
    {
      name: 'offset',
      signature: 'offset(amount, options?)',
      description: 'Adds a temporary amount on top of the base value.',
      returns: 'same',
    },
    {
      name: 'clearOffset',
      signature: 'clearOffset(options?)',
      description: 'Removes the offset.',
      returns: 'same',
    },
    {
      name: 'cancel',
      signature: 'cancel(options?)',
      description: 'Cancels ramps and offsets scheduled at or after the given time.',
      returns: 'same',
    },
    {
      name: 'reset',
      signature: 'reset(options?)',
      description: 'Returns the base value to its default. Takes { glide } like set.',
      returns: 'same',
    },
  ],
  event: [
    { name: 'time', description: 'Audio-clock time at which this step sounds.' },
    { name: 'duration', description: 'Seconds this step lasts, after swing.' },
    { name: 'beat', description: 'Position in beats from the start of the transport.' },
    { name: 'bar', description: 'Bar number, counted from 0.' },
    { name: 'index', description: 'Which step of the pattern this is, counted from 0.' },
    { name: 'value', description: "The step's value. 0 is a rest." },
    { name: 'steps', description: 'The whole pattern.' },
    { name: 'cycle', description: 'How many times the sequence has wrapped.' },
    { name: 'sequence', description: 'The sequence this event came from.', returns: 'sequence' },
    {
      name: 'at',
      signature: 'at(fraction)',
      description: 'Audio time part-way through this step: at(0.5) is halfway.',
    },
  ],
  position: [
    { name: 'beats', description: 'Beats from the start of the transport.' },
    { name: 'bar', description: 'Bar number, counted from 0.' },
    { name: 'beatInBar', description: 'Beats into the current bar.' },
    { name: 'seconds', description: 'Seconds from the start of the transport.' },
  ],
  midi: [
    { name: 'inputs', description: 'The MIDI inputs connected now, each with id, name and maker.' },
    { name: 'outputs', description: 'The MIDI outputs connected now.' },
    {
      name: 'on',
      signature: 'on(type, listener, { input, channel }?)',
      description:
        "Calls back for every message of one kind ('noteon', 'noteoff', 'cc', 'pitchbend', …), for all of them with 'message', or when a device is plugged in or removed with 'devices'. The filter narrows it to an input or channel. Returns a function that stops it.",
    },
    {
      name: 'play',
      signature: 'play(target, { input, channel }?)',
      description:
        "Plays arriving notes on the selected nodes: a note-on triggers with its pitch and velocity, a note-off releases it. Give a function that finds them, such as () => __('#keys'). Returns a function that stops it.",
    },
    {
      name: 'bind',
      signature: 'bind({ controller, channel?, input? }, target)',
      description:
        "Ties a controller (a knob or fader) to a parameter. The controller's travel covers the parameter's range. Give a function that finds the parameter, such as () => __('#filter').param('frequency').",
      returns: 'binding',
    },
    {
      name: 'learn',
      signature: 'learn(target, { input, channel }?)',
      description:
        'Ties the next controller that is moved to the parameter. A promise that resolves once one has been.',
    },
    {
      name: 'cancelLearn',
      signature: 'cancelLearn()',
      description: 'Stops waiting for a controller.',
    },
    { name: 'bindings', description: 'The controller bindings in place. Each has remove().' },
    {
      name: 'output',
      signature: 'output(idOrName?)',
      description: 'An output to send to, by id or name; the first one when no name is given.',
      returns: 'midiOut',
    },
    {
      name: 'sendClock',
      signature: 'sendClock(output?)',
      description:
        'Sends MIDI clock so other gear follows the transport: 24 pulses per quarter note, Start, Stop and Continue. Returns a function that stops it.',
    },
    {
      name: 'follow',
      signature: 'follow(input?, { pull, window }?)',
      description:
        "Makes the transport follow MIDI clock arriving on an input, named by the port's name or id: its start and stop, tempo and position. With no input, clock from any port. Gives an object with bpm, error and stop().",
      returns: 'follow',
    },
    {
      name: 'build',
      signature: 'build(run)',
      description:
        'For code that is run again and again. run is given a midi object to make its calls on, and when it returns they replace the calls the last build made. A follow or sendClock with the same arguments as one already running is left running, so the sync is not restarted. If run throws, nothing changes.',
    },
    {
      name: 'session',
      signature: 'session()',
      description:
        'build in two steps, for when success is known only later: make calls on session.midi, then commit() to put them in place or rollback() to drop them.',
    },
    {
      name: 'dispose',
      signature: 'dispose()',
      description: 'Removes every listener and binding and stops sending and following.',
    },
  ],
  midiOut: [
    { name: 'port', description: 'The device: its id, name and maker.' },
    { name: 'channel', description: 'The channel used when a call gives none. Starts as 1.' },
    {
      name: 'note',
      signature: 'note(note, { duration, velocity, channel, at }?)',
      description: 'A note-on now, or at a time, and its note-off duration seconds later.',
      returns: 'same',
    },
    {
      name: 'noteOn',
      signature: 'noteOn(note, velocity?, { channel, at }?)',
      description: 'Starts a note. It sounds until its noteOff.',
      returns: 'same',
    },
    {
      name: 'noteOff',
      signature: 'noteOff(note, { channel, at }?)',
      description: 'Ends a note.',
      returns: 'same',
    },
    {
      name: 'cc',
      signature: 'cc(controller, value, { channel, at }?)',
      description: 'Sends a controller value, 0 to 1.',
      returns: 'same',
    },
    {
      name: 'pitchBend',
      signature: 'pitchBend(value, { channel, at }?)',
      description: 'Bends the pitch: -1 is fully down, 0 is centre, 1 is fully up.',
      returns: 'same',
    },
    {
      name: 'program',
      signature: 'program(number, { channel, at }?)',
      description: 'Changes the sound (program) on the receiving device.',
      returns: 'same',
    },
    {
      name: 'send',
      signature: 'send(message, { at }?)',
      description: 'Sends any message object, or raw bytes.',
      returns: 'same',
    },
  ],
  follow: [
    {
      name: 'bpm',
      description:
        'The tempo measured from the incoming clock; null until a few pulses have arrived. Steadier than transport.bpm, which is nudged to stay in step.',
    },
    {
      name: 'error',
      description:
        'How far the transport is from the incoming clock right now, in seconds. Positive: behind.',
    },
    {
      name: 'stop',
      signature: 'stop()',
      description: 'Stops following and gives the tempo back to the transport.',
    },
  ],
  binding: [
    { name: 'controller', description: 'The controller number.' },
    { name: 'channel', description: 'The channel it listens on, or null for any.' },
    { name: 'input', description: 'The input it listens to, or null for any.' },
    { name: 'remove', signature: 'remove()', description: 'Unties the controller.' },
  ],
  midiEvent: [
    {
      name: 'type',
      description: "The kind of message: 'noteon', 'noteoff', 'cc', 'pitchbend', 'program', …",
    },
    { name: 'channel', description: '1 to 16. Clock and transport messages have none.' },
    { name: 'note', description: 'Note number, 0 to 127; 60 is middle C. On note messages.' },
    { name: 'velocity', description: 'How hard the note was played, 0 to 1. On note messages.' },
    { name: 'controller', description: 'Controller number, 0 to 127. On cc messages.' },
    {
      name: 'value',
      description: 'On cc messages: 0 to 1. On pitchbend messages: -1 to 1, 0 at centre.',
    },
    { name: 'program', description: 'Program number. On program messages.' },
    { name: 'pressure', description: 'Aftertouch pressure, 0 to 1.' },
    { name: 'time', description: 'Audio-clock time at which the message arrived.' },
    { name: 'input', description: 'The port it arrived on: id, name and maker.' },
  ],
  keyInfo: [
    { name: 'key', description: "What the key types: 'a', 'A', 'Enter', ' '." },
    {
      name: 'code',
      description:
        "Which physical key: 'KeyA', 'Space'. The same whatever the keyboard layout or shift state.",
    },
    { name: 'repeat', description: 'True for the repeats a held key sends.' },
    { name: 'event', description: "The browser's own keyboard event." },
  ],
  mouseInfo: [
    { name: 'x', description: '0 at the left edge of the page, 1 at the right.' },
    { name: 'y', description: '0 at the top of the page, 1 at the bottom.' },
    { name: 'event', description: "The browser's own pointer event." },
  ],
};

const AT: ApiOption = {
  name: 'at',
  type: 'number',
  description:
    "When it takes effect, in audio-clock seconds. Left out: the step's time inside a sequence callback, otherwise now.",
};

/** Options every node accepts when it is made. */
export const COMMON_INIT: readonly ApiOption[] = [
  {
    name: 'id',
    type: 'string',
    description: "Unique within the scope. Give one to anything you refer to later: __('#id').",
  },
  {
    name: 'class',
    type: 'string',
    description: "One or more classes, separated by spaces, to select by: __('.drums').",
  },
  {
    name: 'tags',
    type: 'object',
    description: 'Key and value tags, matched by selectors such as [role=send].',
  },
  { name: 'bypass', type: 'boolean', default: 'false', description: 'Start bypassed.' },
];

export const TRIGGER_COMMON: readonly ApiOption[] = [AT];

export const SEQUENCE_OPTIONS: readonly ApiOption[] = [
  {
    name: 'steps',
    type: 'pattern | number',
    description:
      "The pattern: an array, a string such as 'x..x..x.' or '1 0 0 2', or a step count. 0 is a rest.",
  },
  {
    name: 'step',
    type: 'duration',
    description: "Length of one step, such as '1/8'. Default: the transport's stepLength.",
  },
  {
    name: 'span',
    type: 'duration',
    description: 'Total length the steps are spread evenly across. Give this or step, not both.',
  },
  {
    name: 'swing',
    type: 'number',
    description: '0.5 is straight; above 0.5 delays every second step.',
  },
  { name: 'offset', type: 'duration', description: 'Shifts the whole sequence later.' },
  {
    name: 'probability',
    type: 'number',
    description: 'Chance from 0 to 1 that a step that is not a rest fires.',
  },
  {
    name: 'order',
    type: 'number',
    default: '0',
    description: 'Callbacks due at the same time run in ascending order.',
  },
  {
    name: 'rests',
    type: 'boolean',
    default: 'true',
    description: 'Whether the callback is also called for rests.',
  },
];

export const RAMP_OPTIONS: readonly ApiOption[] = [
  { name: 'duration', type: 'number', description: 'Seconds the ramp takes.' },
  {
    name: 'curve',
    type: "'linear' | 'exp'",
    default: "'linear'",
    description: 'Shape of the ramp.',
  },
  {
    name: 'from',
    type: 'number',
    description:
      'Start value. Default: the value the parameter has reached at the time, part-way through an earlier ramp or glide included.',
  },
  AT,
];

export const OFFSET_OPTIONS: readonly ApiOption[] = [
  {
    name: 'duration',
    type: 'number',
    description: 'Seconds the offset lasts. Left out: until cleared.',
  },
  AT,
];

export const RELEASE_OPTIONS: readonly ApiOption[] = [
  AT,
  { name: 'pitch', type: 'number', description: 'On a polyphonic node: which note to release.' },
];

export const AT_OPTIONS: readonly ApiOption[] = [AT];

export const SET_OPTIONS: readonly ApiOption[] = [
  {
    name: 'glide',
    type: 'number',
    description:
      'Seconds to take getting there, starting from the value reached at the time, part-way through a ramp or an earlier glide included. Safe to repeat while the last is in flight: set(level, { glide: 0.02 }) on every movement of a fader follows it without clicks. Parameters that cannot be ramped are set at once.',
  },
  AT,
];

const MIDI_CHANNEL: ApiOption = {
  name: 'channel',
  type: 'number',
  description: 'MIDI channel, 1 to 16.',
};

/** `{ input, channel }`: which messages a midi listener, `play` or `learn` hears. */
export const MIDI_FILTER_OPTIONS: readonly ApiOption[] = [
  {
    name: 'input',
    type: 'string',
    description: "Only this input, by the port's name or id. Left out: every input.",
  },
  { ...MIDI_CHANNEL, description: 'Only this channel, 1 to 16. Left out: every channel.' },
];

export const MIDI_BIND_OPTIONS: readonly ApiOption[] = [
  { name: 'controller', type: 'number', description: 'Controller number, 0 to 127.' },
  ...MIDI_FILTER_OPTIONS,
];

export const MIDI_SEND_OPTIONS: readonly ApiOption[] = [
  { ...MIDI_CHANNEL, description: "Channel to send on. Left out: the output's own channel." },
  AT,
];

export const MIDI_NOTE_OPTIONS: readonly ApiOption[] = [
  { name: 'duration', type: 'number', description: 'Seconds until the note-off.' },
  { name: 'velocity', type: 'number', default: '1', description: 'How hard, 0 to 1.' },
  ...MIDI_SEND_OPTIONS,
];

export const MIDI_FOLLOW_OPTIONS: readonly ApiOption[] = [
  {
    name: 'pull',
    type: 'number',
    default: '1',
    description:
      'How firmly the transport is pulled back when it drifts from the clock. 1 closes a gap in about a beat; lower is smoother and slower.',
  },
  {
    name: 'window',
    type: 'number',
    default: '24',
    description: 'How many pulses the tempo is averaged over. 24 is one beat.',
  },
];

export const KEY_PRESS_OPTIONS: readonly ApiOption[] = [
  {
    name: 'repeat',
    type: 'boolean',
    default: 'false',
    description: 'Also call back for the repeats a held key sends.',
  },
];

/** The kinds of message `midi.on` can listen for. */
export const MIDI_EVENT_TYPES: readonly (readonly [string, string])[] = [
  ['noteon', 'a note starts: note, velocity, channel'],
  ['noteoff', 'a note ends: note, channel'],
  ['cc', 'a controller moves: controller, value, channel'],
  ['pitchbend', 'the pitch wheel: value from -1 to 1'],
  ['program', 'a program change: program'],
  ['aftertouch', 'channel pressure: pressure'],
  ['polyaftertouch', 'pressure on one note: note, pressure'],
  ['clock', 'one of the 24 clock pulses per quarter note'],
  ['start', 'the other device started'],
  ['continue', 'the other device continued'],
  ['stop', 'the other device stopped'],
  ['songposition', 'where a Continue resumes: beats'],
  ['message', 'every message'],
  ['devices', 'a device was plugged in or removed'],
];

export const EVERY_OPTIONS: readonly ApiOption[] = [
  { name: 'offset', type: 'duration', description: 'Shifts every call later.' },
  {
    name: 'order',
    type: 'number',
    description: 'Callbacks due at the same time run in ascending order.',
  },
];

export const START_OPTIONS: readonly ApiOption[] = [
  AT,
  { name: 'from', type: 'position', description: 'Where to start from.' },
];

/** The fields of a macro definition, for `define({ ... })` and `defineMacro({ ... })`. */
export const DEFINITION_OPTIONS: readonly ApiOption[] = [
  {
    name: 'type',
    type: 'string',
    description: 'The name of the node type; it becomes a chain method.',
  },
  { name: 'description', type: 'string', description: 'One line saying what it is.' },
  {
    name: 'params',
    type: 'object',
    description:
      'Its own parameters by name: { default, min, max, unit, curve, description, drives: [{ select, param, scale }] }. Each entry in drives is an inner selector and the parameter to set on what it finds; scale converts the value on the way, as { multiply, add } or a function (data only in a sandbox). A function is called once per node the selector finds, as scale(value, { node, index, count }), so one parameter can give each node its own value, e.g. (root, { node }) => root * node.tags.ratio. drives: [] for one the macro only reads with macro.value.',
  },
  { name: 'shorthand', type: 'string', description: 'The parameter a bare argument sets.' },
  {
    name: 'build',
    type: 'function',
    description:
      "build(__, init, macro): makes the inner graph, in a scope of this instance alone. Send to 'out' for the output; continue from __.bus('in').send() for the input. init holds the options the node was made with that are not parameters.",
  },
  {
    name: 'trigger',
    type: 'function',
    description:
      "trigger(__, options, macro): what trigger() does. options is what the caller gave; with no time given, what it does happens at the trigger's time. macro.value(name) reads the macro's own parameters.",
  },
  {
    name: 'release',
    type: 'function',
    description: 'release(__, options, macro): what release() does.',
  },
  {
    name: 'methods',
    type: 'object',
    description:
      'Its own operations by name, each (__, args, at, macro) => { ... }, reached with call(name, args).',
  },
  {
    name: 'options',
    type: 'object',
    description:
      'Documents the creation options build reads from init: { name: { type, default, description } }. Nothing is checked against it.',
  },
  {
    name: 'triggerOptions',
    type: 'object',
    description:
      'Documents the options trigger accepts, the same way: { name: { type, default, description } }.',
  },
  {
    name: 'category',
    type: 'string',
    description: 'Where it is listed: source, filter, delay, ...',
  },
];

/** Durations offered where one is expected. */
export const DURATIONS: readonly (readonly [string, string])[] = [
  ['1/4', 'a quarter note'],
  ['1/8', 'an eighth note'],
  ['1/16', 'a sixteenth note'],
  ['1/32', 'a thirty-second note'],
  ['1/2', 'a half note'],
  ['1/8t', 'an eighth-note triplet'],
  ['1/8d', 'a dotted eighth note'],
  ['1 bar', 'one bar in the current time signature'],
  ['2 bars', 'two bars'],
  ['4 bars', 'four bars'],
];

export function apiMember(kind: ReceiverKind, name: string): ApiMember | undefined {
  return API[kind].find((member) => member.name === name);
}
