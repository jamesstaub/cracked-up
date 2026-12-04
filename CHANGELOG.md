# Changelog

What changed in each release of cracked-up. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/spec/v2.0.0.html). How versions are chosen and released is
described in the README.

Write changes under "Unreleased" as you make them, grouped under Added, Changed, Fixed or Removed.
`npm version` turns that section into the new release's section.

## [Unreleased]

## [0.3.1] - 2026-12-04

### Fixed

- **Docs: the bus examples played every drum on every step.** `transport.steps` calls its function
  on every step, rests included, and six examples ignored the step's value. They now check it:
  `(i, on) => on && __('#kick').trigger()`. The library's behaviour has not changed.

## [0.3.0] - 2026-12-04

### Added

- **`poll` (experimental): read a signal from script code.** Its API may change in a later release, and a
  step callback does not see its readings in an offline render yet. Like Max's `snapshot~`. A pass-through node that
  reads the signal at a fixed rate: `node.on('value', (value, time) => ...)` for each reading (`time`
  is the audio-clock time of the sample) and `node.value` for the latest. `interval` is in
  milliseconds (5 at the least, 50 by default) or a note length such as `'1/16'` that follows the
  tempo; `mode` is `'last'`, `'peak'` or `'rms'`; `active: false` stops it. Use it to make a page
  element follow an lfo, to read an envelope follower made from a squared signal and a lowpass, or to
  watch what drives a parameter by polling the modulator chain that feeds it. It works at the end of
  a chain, keeps reading while audio runs, and is bit-exact. `engine.render()` waits until every
  reading of an offline render has been delivered. Sandboxed scripts can listen too (the host
  batches and caps the readings).
- A chained modulator can feed a node's input instead of one of its parameters: a node type with
  `takesSignal: true` (`poll` has it) gets `__().lfo().poll()`. `syncAs: 'ms'` for a parameter that
  is a note length in milliseconds. `node.on('value')`, `node.value`, and `BuildContext.emitValue`
  and `whenRendered` for node types that read signals. Listeners added to a node during a `build()`
  are replaced by the next build.
- **Sampler fades.** `fadeIn` (default 0.002 s), `fadeOut` (0.005 s) and `fadeShape` (`'linear'` or
  `'hann'`) on the sampler and on each trigger: every voice fades in at its start and out before
  its end (the end of its region at its speed, `duration`, a loop switched off), and a voice that is
  cut off (a trigger that chokes it, `release()`, the `voices` limit, a stop) fades out from the
  moment it is cut, from the level it had reached. A loop does not fade at its turns. A fade longer
  than half the voice is shortened so the two meet. Short overlapping voices make grains. A voice in
  its fade-out after a cut no longer counts towards `voices` or `activeVoices()`.
- `POLL` in `cracked-up/worklets`. The name `poll` is chosen in one place, `type: 'poll'` in
  `src/nodes/poll.ts`.

### Changed

- **Sampler voices fade at their edges by default.** Renders differ slightly from 0.2.0 at the first
  2 ms and the last 5 ms of each voice and at every cut. For the old hard edges, to the sample, set
  `fadeIn: 0, fadeOut: 0` on the sampler (or on a trigger).

### Fixed

- A parameter with named choices (`poll`'s `mode`, the sampler's `fadeShape`) was treated as
  following the tempo when given a string, and so showed up under `synced` in `describe()`. Only a
  number parameter with `sync` does that.
- **`midi.follow` is put right onto the clock when the conversion of MIDI times to audio times
  steps.** A device reports where its output is only after the first tens of milliseconds of a
  context (zeros until then, and a few tens of milliseconds off for a while after), and until it
  does, times were converted with the computed clock, which is ahead of what is heard by the output
  latency. Pulses after the step were all later or earlier by that much, which the follower took for
  a phase error and, held to its smoothing, took three or more beats to close (pulses from before
  and after the step also spoiled the measured tempo). The same happens when the output device
  changes (a busy machine's run showed a 41 ms step three seconds in). The follower now measures
  the step and puts the transport on the count at once, and restarts its tempo measurement. A jump
  onto the count (this, and the existing one for a gap of over a quarter beat) also lands where the
  transport should be now rather than at the pulse's time, which is behind now by the output
  latency, so it no longer leaves the transport off by that much and 3 to 6 beats of slow closing. The last report of the output position is kept when a later one is
  empty, which also steadies `sendClock` and event times at a context's start. `MidiTiming` has an
  optional `origin()` for custom conversions.

## [0.2.0] - 2026-12-04

### Added

- **More scales.** `scales(name)` (and `randomScale`) also know `dorian`, `phrygian`, `locrian`,
  `aeolian` (the same as `minor`), `harmonic_minor`, `melodic_minor` (the ascending form),
  `major_pentatonic`, `minor_pentatonic`, `blues` (the six-note minor blues scale) and `chromatic`.
  The earlier names and their values are unchanged.

Buses and the graph:

- **Inserts on a bus.** Calling a node type on a bus puts that node inside the bus, in series
  between its mix and its level: `__.bus('drums').compressor({ id: 'glue', threshold: -18 })`. The
  bus stays routed where it was, and calls follow one another in signal order.
- What an insert call returns (`BusInserts`) has every node type as a method, `to()` (routes the
  bus), `send()` (starts a chain from it), `detach()`, `bus` and `nodes`. An insert is an ordinary node of the scope; it needs
  an input and an output, and can only be added from the scope that owns the bus.
- `bus.insert()` returns the same `BusInserts` without adding anything, which is the way to a gain
  node, since `bus.gain` is the bus's level: `bus.insert().gain(0.5)`.
- `bus.inserts` is a selection of a bus's inserts in signal order, and `node.insertOf` is the bus a
  node is an insert on, or null.
- Inside `build()` a bus ends up with exactly the inserts the build asked for, in order, keeping
  the ones that did not change. Outside it each call adds another insert.
- Inserts as data: `GraphData.inserts` lists each bus's insert ids in order, so `describe()`,
  `apply()`, `snapshot()` and a remote carry them. The command
  `{ op: 'bus', name, inserts: [ids] }` sets a bus's inserts from existing nodes.
- **Node types can be described without an engine.** `describeNodeTypes(definitions?)` and
  `describeNodeType(definition)` from `cracked-up` return what `engine.registry.list()` and
  `describe(type)` report, read from the definitions alone. No audio context is made.
- `node.autoId` is in the public types: true when the node was made without an `id` and the
  library gave it one from its type and position.
- `node.insideScope`: the private scope of a macro instance, or null for any other node.

Parameters:

- **`set` with `glide`.** `param.set(value, { glide: 0.02 })` moves to the value in a straight line
  over that many seconds, starting from the value the parameter has reached. It is safe to repeat
  while the last move is in flight, which is how a fader is followed without clicks.
- `glide` is also taken by `selection.set`, the generated setters (`.gain(0.5, { glide })`),
  `setNormalized`, `reset`, the `set` command and a remote. A parameter that cannot be ramped is
  set at once, and a `glide` that is negative or not a number throws `invalid-param`.

Transport and sequences:

- **Step listeners.** `sequence.on('step', listener)` calls the listener with the event the
  sequence's callback gets, before the callback, for every step the sequence comes to: rests,
  steps `probability` drops and steps of a muted sequence included. It returns a function that
  stops it.
- `transport.on('step', listener)` does the same for every sequence of a scope, and
  `engine.transport.on('step', listener)` for those of every scope, with `ev.sequence` saying
  which. It runs after a sequence's own listeners and outlasts sequences that are stopped and
  declared again.
- Step listeners stay with a sequence through `update`, `setStep`, `restart`, a later declaration
  of the same name and a rebuild, and are released when it is stopped, cleared, left out of a
  rebuild or its scope disposed. In a sandbox both forms throw `unsupported`; the host listens with
  `scope.transport.get(name).on('step', listener)`.
- `transport.sequences`: the named sequences of the scope whose view of the transport it is, in the
  order they were first made. Sequences made without a name, `every` and `at` are not listed.
- **Callback errors say where they came from.** A `callback` error has an `origin`: the `scope`,
  the `kind` (`'sequence'`, `'every'`, `'at'` or `'listener'`), the `sequence` and its `name`, and
  `cancel()`, which removes the sequence or repeating callback, or for a step listener only that
  listener. The error message names the sequence and the scope.

The sampler:

- **Loop points.** Two parameters, `loopStart` and `loopEnd`, in seconds of the buffer. With `loop`
  on, a voice plays from `start` and goes round between the two points until it is released; a
  `loopEnd` at or before `loopStart`, which is the default, repeats the whole region as before.
- **Changing a sampler's sound without making a new node.** `setOption('buffer', key)` on a node or
  a selection points a sampler at another buffer. Voices already sounding finish on the old sound,
  and triggers from the change's time on play the new one.
- Live options in general: an option a node type can change in place is marked `live` in its
  `OptionInfo`, and its `build` returns a handler for it in `options`. The change is the command
  `{ op: 'option', target, at, name, value }`, and the scope emits `option:changed`.
- `node.buffer`: the buffer store entry a sampler plays (`key`, `duration`, `slices`, `buffer`), or
  null. Its `duration` is the real range of `start`, `end`, `loopStart` and `loopEnd`.
- **Voice count.** `node.activeVoices(at?)` is how many voices a sampler has sounding at an audio
  time (default: now), and `node.maxVoices` the most it sounds at once with `choke` off (the
  `voices` option, 16 by default; null for node types without voices). Both are cheap and
  allocation free, so a UI can read them on every animation frame. A sandboxed script's
  `activeVoices()` is always 0, as `playheads()` is empty, but its `maxVoices` is known from the
  options. A `BuiltNode` gives them as `activeVoices(at)` and `maxVoices`.
- **Play position.** `node.playheads(at?, into?)` gives where each sounding voice of a sampler is
  in its buffer, in seconds, at an audio time, for drawing a play cursor. It is worked out from
  what each voice was told, and a remote's nodes answer with nothing.
- **Slices as data.** `addSlice`, `moveSlice`, `removeSlice`, `normalizeSlices` and `sliceAt` in
  `cracked-up/util` take a list of boundaries and return a new one, sorted and without repeats.
  `moveSlice` keeps a boundary between its neighbours.
- The buffer store has a `slices` event, fired when an entry's boundaries are set to something
  different. A sandboxed script sets them with `remote.buffers.setSlices(key, boundaries)`, which
  is the new `slices` command.
- **Slice grids and onsets.** `sliceGrid(seconds, count, offset?)`,
  `sliceByTempo(seconds, bpm, step?, offset?)` and `sliceByOnsets(sound, options?)` make a list of
  boundaries for `ref.slices`. `detectOnsets(sound, { sensitivity, minGap, start, end })` gives
  the times where hits begin.
- **Waveform data for drawing.** `waveformPeaks(source, { buckets, start, end, channel, rms })`
  gives the lowest and highest sample, and optionally the RMS, of each of `buckets` parts of a time
  range. `createWaveformCache(source)` gives the same numbers in a time that does not grow with the
  length of the sound.
- All of these are in `helpers` and `HELPER_GROUPS`, in a new group, "Sounds and slices", so
  scripts and the editor's completion have them.

The editor:

- **`cracked-up/editor`**: a code editor for an app to embed, built on CodeMirror 6.
  `createEditor({ parent, doc, catalog, onChange })` mounts into an element; any number can be on
  one page.
- **Completion, hover and signature help** from a catalog of plain data, so the editor needs no
  engine and works the same beside a sandbox. `catalogFromEngine` and `catalogFromRemoteState`
  build a catalog, and `createCatalogStore` shares one between editors.
- `catalogFromNodes(definitions?, extra?)` builds a catalog from node definitions alone, for a page
  that shows an editor before any audio exists.
- **Go to definition**: Cmd/Ctrl-click or F12 on a node type or helper jumps to a type the script
  defines, or opens a source panel with its description, parameters and TypeScript source.
  `createSourcePanel` makes the panel on its own, and `onDefinition` hands the result to the host.
- **Functions of the host's own.** A catalog's `functions` list describes a function an app puts
  in scope of scripts: its signatures, and for each argument a kind (`'selector'`, `'param'`,
  `'sequence'`, `'bus'`, `'buffer'`, `'name'`, `'options'`, `'list'` or `'value'`). The editor
  completes each argument accordingly, shows the signature that fits, and completes the members of
  what the function returns.
- **Catalog entries can say what they are.** `buses` and `sequences` take `{ name, description }`
  as well as a name, and `ids` take `{ name, type, description }`, where the type gives the editor
  the parameters of that node. `catalogFromScope(scope)` and `catalogFromSnapshot(snapshot)` read
  these names from a scope, and `catalogFromRemoteState` lists them when the state has a snapshot.
- **Problems from the host.** `editor.setDiagnostics([{ line | from, severity, message, source? }])`
  underlines each place and shows the message on hover and with F8 / Shift-F8;
  `clearDiagnostics()` removes them and `editor.diagnostics` is the list as it stands. New theme
  properties `--cu-warning-text` and `--cu-info-text`.
- **Going to a place and knowing where the cursor is.** `editor.reveal({ line, column? } | { pos },
  { select, flash, focus, align })`, `editor.cursor`, and the `onCursor` option, which reports the
  user's cursor moves and not the host's.
- The editor completes node types after `__.bus('x').` and follows what an insert call returns,
  offers `glide` among the options of `set`, and describes on hover a parameter name in a string,
  and an id or node type inside a selector.
- Completion, hover and signature help for MIDI and the interaction helpers. A host names its midi
  object in the catalog (`globals: [{ name: 'midi', kind: 'midi' }]`) and lists the ports
  (`midiInputs`, `midiOutputs`).
- `cracked-up/util` exports `HELPER_GROUPS`, `HELPER_DOCS`, `helpers` and `wrapUserCode`: every
  helper with its documentation, and by name for putting in scope of scripts.
- `scripts/extract-sources.mjs` (`npm run sources`, run by `npm run build`) copies the source of
  every built-in node type and helper into `src/editor/sources.generated.ts`, which the editor
  loads on first use.
- The CodeMirror packages are optional peer dependencies. No other entry point imports them.

The inspector, interaction and MIDI:

- **`cracked-up/inspect`.** A graph view for debugging: `createInspector(engine or scope,
  { parent })` draws a scope's nodes, buses, inserts and connections into an element you supply,
  with a meter on each output and the details of any node. `openInspector` and `toggleInspector`
  open it in a sidebar or modal of their own, which a "Full width" button (`wide`, `setWide`)
  widens to the whole page.
- **Interaction helpers**, after Cracked's `key_press` and `mouse_movement`: `createInteraction()`
  in `cracked-up/util` gives `keyPress`, `keyRelease` and `mouseMovement`, and a `clear()` that
  removes every listener added through it. Keys typed into a text box or editor are left out.
- **`midi.build(run)`** and **`midi.session()`**, for scripts that are re-run: a run's MIDI calls
  replace the last run's, and a `follow` or `sendClock` whose arguments have not changed is left
  running. Nothing changes if the run throws.

Demo and docs:

- `demo/inspect.html`, a patch with the inspector beside it. The live demo offers `midi` and the
  interaction helpers to scripts.
- A guide section on macros, with a simple and a larger example and a reference of the definition.
  The live demo gives scripts `define`, as the sandboxed demo does, so the examples run there.
- The guide's part on buses is rewritten around one picture of a bus (input, inserts, level, output,
  destination) and six routings, each with its graph drawn from the example's own code. The docs
  say "a chain from the bus" for `bus.send()` and "destination" for `bus.to()` throughout.
- **`engine.stopAll({ fade?, at? })`** stops everything at once: the transport stops, the main
  output fades out, every node is cut off (voices, envelopes, loops, and the tails of delays and
  reverbs), and the output fades back in. Nothing is rebuilt. A node type says what silencing means
  for it with `silence(at)` on what `build` returns; without one, `release` is called.
- Guide sections on branching from existing nodes with a selection's `chain()`, and on
  `transport.onDisplay` for drawing what is heard (it reports only steps whose callback ran, and
  never in an offline render or a sandbox). `onDisplay` is in the editor's completion and the
  sequencing reference, and has tests of its own.
- Docs sections for everything above, a reference of every sequencing, interaction and MIDI
  method, and a contents list that links to each part of a section and to every method, helper and
  node type.

Per-step melodies and slices:

- **`monosynth` and `polysynth` have a `frequency` parameter** (Hz, C3 to begin): the note a
  `trigger()` with no `pitch` plays. Set it on each step and the steps are a melody; it glides like
  any parameter. `trigger({ pitch })` still plays a note of its own, and on a monosynth the next
  trigger with no pitch goes back to the parameter's note.
- **`sampler` has a `slice` parameter**: which slice a trigger plays, counting from 1 (0, the
  default, plays the region). Set on each step it plays a loop's slices in a new order. A trigger's
  own `slice` option (counting from 0) still wins.

Delay time that follows the tempo:

- **`time` of `delay`, `comb`, `delayline` and `tapedelay` takes a note length** in the transport's
  duration notation (`'1/4'`, `'1/8d'`, `'1/8t'`, `'1 bar'`) as well as seconds, in options, `set()`
  and the shorthand: `__().delay({ time: '1/8d' })`. The time is worked out again when the
  transport's tempo or time signature changes, gliding there over 50 ms. A number sets seconds and
  stops it following, as before. It is held at the node's maximum, with one console warning, if
  longer. It works in a sandbox (the string crosses the remote) and in an offline render, and the
  listener goes with the node.

LFO rate that follows the tempo:

- **`frequency` of `lfo` and `lfoRate` of `monosynth` and `polysynth` take a note length that is
  the period** of one cycle: `__().lfo({ frequency: '1/4' })` is one cycle per quarter note (2 Hz at
  120 bpm). It is worked out again, as 1 divided by the seconds the length lasts, when the tempo or
  time signature changes, gliding over 50 ms without restarting the wave. Options, `set()`,
  `param.set('1 bar')`, `describe()`/`apply()` and the remote work as for a delay's time; a number,
  `reset()` or a ramp stops it following. `param.value` is Hz, `param.synced` the length. It is held
  between the parameter's minimum and maximum (0.01 to 50 Hz for the lfo) with one warning. The
  wave runs freely: its phase is not locked to the bar. `stepper` has no rate parameter and did not
  change.
- Parameter metadata: **`syncAs: 'period'`** next to `sync: true` says the length is one cycle of a
  rate, so the parameter is 1 divided by its seconds (the default, `'seconds'`, is the length
  itself). `NumberParamMeta` has it, and `describe(type)` reports it.
- A parameter whose metadata has `sync: true` accepts note lengths (any node type can declare it).
  **`param.synced`** is the note length it follows or `null`; `value` stays the seconds. `'change'`
  events carry `synced` and `fromTempo`; `describe()` lists `synced` per node and `apply()` keeps it;
  `'params'` messages to a sandbox carry `synced`.

Tuning helpers:

- **`noteToPitch(name)`**, **`noteToFreq(name)`**, **`semitonesToSpeed(n)`**, **`speedToSemitones(ratio)`**
  and **`speedBetween(from, to)`**, in `cracked-up/util` and the host's script scope, with docs and
  editor completion. Note names are a to g, `#` or `s` for sharp, `b` for flat, an optional octave
  (default 4, may be negative), with C4 = 60; `'bb3'` is B flat 3. Bad names give NaN, not an
  error. `semitonesToSpeed(n)` is `2 ** (n / 12)`, the ratio for a sampler's `speed`;
  `speedBetween('c3', 'e3')` is the ratio that retunes a sample from one note to another.

### Changed

- **Two renames on a bus.** `bus.chain()` is now `bus.send()` (a chain fed a copy of the bus's
  output, like an aux send) and `bus.to(null)` is now `bus.detach()`. Both old forms still work and
  log one console warning each; they are marked `@deprecated` and will be removed. They live in
  `src/core/deprecated.ts`. `chain()` on the engine, a scope and a selection is unchanged.
- **`scope.build()` is all or nothing.** If the builder throws, or asks for anything that cannot
  be done, the promise rejects and nothing the builder asked for has happened: nodes, values,
  connections, buses, sequences and tempo are as they were, and no event is emitted. Before, only
  a throwing builder was undone, and only partly.
- A bad value for a node being kept (`frequency: 'loud'`) now refuses the build with an error that
  names the parameter and carries the node's id. Before, that one value was skipped and listed in
  `result.errors`.
- `result.errors` from `build()` now holds only what a node's own code threw while a successful
  build was carried out (a `trigger`, `release` or method on a kept node, a custom parameter
  handler).
- Inside a builder, what is asked of a node or bus that was there before the build is checked as
  it is asked and carried out when the builder has returned, in the order asked. So `param.value`
  and `node.bypass` of a kept node still read the old value there.
- A build that fails gives a replaced sequence back its exact state, with its steps, mute and step
  listeners. Not undone: starting, stopping or seeking the transport inside the builder, buffers
  loaded and node types registered there.
- A build of another scope made inside a builder is part of the outer build. `param:changed` for
  a node a build adds is now emitted after that node's `node:added`.
- `scope.apply()` still works node by node, and is now consistent about it: a node with a value
  that cannot be set is left exactly as it was and reported in `result.errors`.
- **`remote.build()` is all or nothing too.** A build's commands are sent as one message with a
  build number (`RemoteMessage.build`); the host applies all of them or none and answers with a
  new `built` message, and on a refusal the remote goes back to what it held before.
- A remote checks `set`, shortcut setters, `ramp`, `offset` and creation values in the sandbox
  with the host's rules: a value of the wrong kind now throws there, where it used to come back as
  an `error` event.
- A `ramp` with a duration or `from` that is not a finite number, and an `offset` with such a
  duration, are refused with an `invalid-param` error in place of the browser's own `TypeError`.
- An error thrown by a sequence, `every` or `at` callback is now also sent to the `error` event of
  the scope it was scheduled in, before the engine's. The callback is still called again at its
  next step.
- **`sequence.options` is as given, and read-only.** `{ steps: 16 }` reads back with `steps` as 16,
  and an array or a pattern string as that array or string; after `update` they are the merged
  options, and `setStep` leaves them alone. The object is a frozen copy, an array of steps in it
  included, so changing the array you passed no longer reaches the sequence.
- **A rebuild keeps a sampler whose buffer changed.** `build()` and `apply()` used to replace a
  sampler when its `buffer` differed; it is now kept, in `updated`, and its buffer changed in
  place. Any other creation option that changes (`choke`, `voices`) still replaces it.
- `bus.send()` takes its copy at the bus's output, which is now after its inserts as well as its
  level.
  `bus.input` is a mix node of its own in front of the inserts.
- `apply()` now sets the inserts of the scope's buses: a description without `inserts` leaves them
  with none.
- `bus`, `send`, `detach` and `chain` can no longer be node type names, as they are members of what an insert call
  returns.
- The live demo and the sandboxed demo use `cracked-up/editor` in place of a text box. The docs
  page's contents list keeps its own scroll.
- `npm run lint` also checks that `src/editor/sources.generated.ts` is up to date.

- `trigger()` on a synth no longer requires a `pitch` (see the `frequency` parameter); a `pitch`
  that is not a number is still an error.

### Fixed

- **A sampler's loop switched off now ends the voices that are looping.** Before, `loop` was read
  once, when a voice was triggered, so setting it back to false left sounding voices looping until
  they were released. Now each looping voice plays on from where it is to the end of its region
  (`end`, or the end of the buffer) and stops: not cut off, not looping on. It works for a change
  scheduled ahead (`set({ loop: false }, { at })`), at any speed, and `release()`, `duration`,
  choke and `stopAll()` still stop the voice. Switching `loop` on reaches only later triggers; a
  voice triggered with `loop` of its own keeps it. `playheads()` follows the hand-over.
- A sampler's `voices` limit counted voices that had already ended or been stopped by the time of a
  new trigger, so with `choke` off and triggers scheduled ahead it could stop a voice for no reason
  or let more than the limit sound. Only voices still sounding at the trigger's time count now.
- A voice triggered with a `speed` of its own (`trigger({ speed: 1.5 })`) no longer jumps to a
  later change of the `speed` parameter; voices without one still follow it, as before.
- The sampler's parameter descriptions now say which are read when a voice is triggered (`start`,
  `end`, `loop`, `loopStart`, `loopEnd`, `reverse`, `slice`), which reach voices already sounding
  (`speed`, `gain`, and `loop` off), and that any numeric parameter, `loop` and `reverse` may be
  given per trigger, `speed` included.
- The editor's tooltips (a type's parameters, a completion's docs) scroll inside their box when
  they have more to say than the room above or below the line; they no longer spill out of it.
- `transport.onDisplay` added through a scope's view hears only that scope's sequences and is
  removed when the scope is disposed, like a `step` listener; `engine.transport.onDisplay` still
  hears every scope's. Stopping or pausing the transport drops the steps still waiting to be heard,
  so a playhead no longer moves on after stop.

- **`ramp` during a ramp.** `ramp` without `from` starts from the value the parameter has at `at`,
  as its documentation said, and the ramp that was in flight stops there. It used to jump to the
  earlier ramp's target first.
- **`set` during a ramp** stops the ramp, and the value stays where it was set. Before, the value
  stepped and then carried on ramping to the old target.
- `build()`: a `set` or `ramp` the code makes after asking for a node now has the last word on a
  re-run as well. Before, a kept node went back to the value it is made with on every run after
  the first.
- The level parameters of `looper` (`gain`, `monitor`, `overdub`) and of `input` (`gain`) had no
  unit in their metadata; they now say `gain`.
- Following MIDI clock: a MIDI Start that arrives while the transport is already playing now moves
  it to the beginning.
- `follow.stop()` on an earlier follow no longer takes the tempo back from a later one.
- Following MIDI clock: a pulse that arrives before a transport started by hand has begun no longer
  throws ("Invalid duration").

## [0.1.0] - 2026-11-12

The first numbered version. Everything is new; this lists what the library contains.

### Added

- **Engine and graph.** An engine built on an audio context you supply, live or offline, with no
  global state. Scopes with their own ids, buses, immutable selections with a CSS-style selector
  grammar, chains, and one shortcut setter per parameter name.
- **Parameters** with metadata (range, unit, curve, description), scheduled sets, ramps, temporary
  offsets and audio-rate modulation.
- **Transport.** Look-ahead scheduling with sequences, polyrhythm, swing, tempo changes, a loop
  region, `every` and `at`, and the same callbacks in offline renders. `__.transport` is the
  transport as one scope sees it.
- **Rebuilding in place.** `scope.build()` and `scope.apply()` keep unchanged nodes sounding, set
  changed values on them, and remove what is no longer asked for. `build()` undoes itself if the
  builder throws. `bypass` on any node.
- **Node types**: sources, filters, dynamics, delays, distortion, modulators, envelopes, a sampler
  with slices, `monosynth` and `polysynth`, a `bitcrusher` worklet, `recorder`, `looper`, `input`,
  and the effect macros `multiband` and `tapedelay`. `defineNode` and `defineMacro` for your own.
- **Recording.** Sample-exact recording into the buffer store, aligned stems from an offline
  render, a layered looper, and `encodeWav`.
- **`cracked-up/remote`.** The same scripting API for code in a sandboxed frame or Worker, driven
  by plain-data commands, including sequences and macros defined in the sandbox.
- **`cracked-up/midi`.** Devices, messages, controller binding and learn, timed output, and clock
  sync in both directions.
- **`cracked-up/util`.** The composing helpers from Cracked, pattern transforms, binary patterns,
  sieves, Euclidean rhythms, scales and chords, conversions, and seeded randomness.
- **Demo and docs** (`npm run demo`): a live-coding page, a sandboxed version of it, a guide with a
  node reference generated from the library, and a guide to running other people's scripts.

### Known limits

- Clock sync has not been measured against real MIDI hardware. Safari has no Web MIDI.
- Each trip round a feedback loop costs 128 samples in Chromium and WebKit, and none in Firefox.
- Live audio capture is tested only in Chromium.
