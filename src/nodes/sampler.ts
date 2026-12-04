import type { BufferRef, BufferSource } from '../api';
import { defineNode } from '../define';

/** Reversed copies, made once per buffer and dropped with it. */
const reversedCopies = new WeakMap<AudioBuffer, AudioBuffer>();

function reversed(buffer: AudioBuffer): AudioBuffer {
  let copy = reversedCopies.get(buffer);
  if (!copy) {
    copy = new AudioBuffer({
      length: buffer.length,
      numberOfChannels: buffer.numberOfChannels,
      sampleRate: buffer.sampleRate,
    });
    for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
      copy.copyToChannel(buffer.getChannelData(channel).slice().reverse(), channel);
    }
    reversedCopies.set(buffer, copy);
  }
  return copy;
}

/** One source node of a voice, and the time it is told to stop: a voice is handed from one to the next. */
interface Part {
  readonly source: AudioBufferSourceNode;
  end: number;
}

/** The shape of a fade, from 0 (silent) to 1 (full) over 0 to 1, and how many straight segments draw it. */
const SHAPES: Record<string, { at(x: number): number; segments: number }> = {
  linear: { at: (x) => x, segments: 1 },
  hann: { at: (x) => 0.5 - 0.5 * Math.cos(Math.PI * x), segments: 12 },
};

/** Breakpoints of a voice's level: [time, level] pairs in time order, straight lines between them. */
type Points = [number, number][];

interface Voice {
  /** The sources that play the voice. The last is the one sounding now or next. */
  readonly parts: Part[];
  /** Where the sources connect to: the node that gives its velocity and fades, or the output. */
  readonly sink: AudioNode;
  /** The level of that node over time (null with no node: no fade and a velocity of 1). */
  readonly gain: AudioParam | null;
  readonly level: number;
  /** Seconds of fade, as this voice was triggered, and the shape name. */
  readonly fadeIn: number;
  readonly fadeOut: number;
  readonly fadeShape: string;
  /** When `duration` ends it, or Infinity. A planned end: its fade-out finishes at it. */
  plannedStop: number;
  /** When it was cut off (and its fade-out began), or Infinity. */
  cutFrom: number;
  /** Seconds of fade-out after `cutFrom`. */
  tail: number;
  /** The names of the parameters this trigger gave its own number or flag for: later changes of them pass it by. */
  readonly own: ReadonlySet<string>;
  readonly startTime: number;
  /** When its sources have been told to stop (after a fade-out, if it was cut), or Infinity. */
  stopTime: number;
  /** When it stops counting as sounding: the cut or planned stop, before any fade-out; or Infinity. */
  limit: number;
  /** Where it starts, and how much it plays unless it loops: seconds of the buffer it plays. */
  readonly from: number;
  readonly length: number;
  /** The part it repeats, in seconds of the buffer it plays, or null when it does not loop. */
  readonly loop: readonly [number, number] | null;
  /** When `loop` was switched off for this voice: it plays on from there to the end of its region. */
  loopOffAt: number;
  /** It plays the reversed copy, so its place in the sound is counted from the end. */
  readonly reverse: boolean;
  /** Seconds the whole buffer lasts. */
  readonly total: number;
  /** Its speed over time: `rates[i]` from `times[i]` on. The first time is when it starts. */
  readonly times: number[];
  readonly rates: number[];
}

/**
 * Where a voice is in its sound at an audio time, in seconds from the start of the sound, or NaN
 * when it is not sounding then. Worked out from what the voice was told, not read from the audio.
 */
function positionOf(voice: Voice, time: number): number {
  if (time < voice.startTime || time >= voice.limit) return Number.NaN;
  let place = voice.from + playedBetween(voice, voice.startTime, time);
  if (voice.loop) {
    const [loopStart, loopEnd] = voice.loop;
    if (time > voice.loopOffAt) {
      place = wrapped(voice, voice.from + playedBetween(voice, voice.startTime, voice.loopOffAt));
      place += playedBetween(voice, voice.loopOffAt, time);
      if (place >= voice.from + voice.length) return Number.NaN;
    } else if (place >= loopEnd) {
      place = loopStart + ((place - loopStart) % (loopEnd - loopStart));
    }
  } else if (place >= voice.from + voice.length) {
    return Number.NaN;
  }
  return voice.reverse ? voice.total - place : place;
}

/** Seconds of the sound a voice plays between two audio times, at the speeds it was given. */
function playedBetween(voice: Voice, from: number, to: number): number {
  let played = 0;
  for (let i = 0; i < voice.times.length; i++) {
    const begin = Math.max(voice.times[i]!, from);
    const until = Math.min(to, i + 1 < voice.times.length ? voice.times[i + 1]! : to);
    if (until > begin) played += voice.rates[i]! * (until - begin);
  }
  return played;
}

/** A place in the sound of a looping voice, brought back inside its loop if it is past the end of it. */
function wrapped(voice: Voice, place: number): number {
  const [loopStart, loopEnd] = voice.loop!;
  return place >= loopEnd ? loopStart + ((place - loopStart) % (loopEnd - loopStart)) : place;
}

/** The speed a voice has at an audio time. */
function rateAt(voice: Voice, time: number): number {
  let index = voice.times.length - 1;
  while (index > 0 && voice.times[index]! > time) index--;
  return voice.rates[index]!;
}

/**
 * Notes a change of speed on a voice. The browser reads a source's playback rate once per block of
 * 128 frames, so a change takes effect at the first block that starts at or after its time.
 */
function noteRate(voice: Voice, rate: number, at: number, sampleRate: number): void {
  const block = 128 / sampleRate;
  const time = Math.ceil(at / block - 1e-9) * block;
  if (time <= voice.startTime) {
    voice.rates[0] = rate;
    return;
  }
  let index = voice.times.length;
  while (index > 1 && voice.times[index - 1]! > time) index--;
  if (voice.times[index - 1] === time) voice.rates[index - 1] = rate;
  else {
    voice.times.splice(index, 0, time);
    voice.rates.splice(index, 0, rate);
  }
}

/** The audio time a voice reaches the end of its region at the speeds it was given, or Infinity if it loops on. */
function naturalEnd(voice: Voice): number {
  let base = voice.startTime;
  let amount = voice.length;
  if (voice.loop) {
    if (voice.loopOffAt === Number.POSITIVE_INFINITY) return Number.POSITIVE_INFINITY;
    const place = wrapped(
      voice,
      voice.from + playedBetween(voice, voice.startTime, voice.loopOffAt),
    );
    base = voice.loopOffAt;
    amount = voice.from + voice.length - place;
  }
  for (let i = 0; i < voice.times.length; i++) {
    const begin = Math.max(voice.times[i]!, base);
    const until = i + 1 < voice.times.length ? voice.times[i + 1]! : Number.POSITIVE_INFINITY;
    if (until <= begin) continue;
    const rate = voice.rates[i]!;
    if (rate * (until - begin) >= amount) return begin + amount / rate;
    amount -= rate * (until - begin);
  }
  return Number.POSITIVE_INFINITY;
}

/** When a voice ends on its own or at its `duration`, whichever is first. */
const plannedEnd = (voice: Voice): number => Math.min(naturalEnd(voice), voice.plannedStop);

/** Breakpoints of a ramp from one level to another over `seconds`, shaped by `shape`. */
function ramp(
  into: Points,
  from: number,
  to: number,
  begin: number,
  seconds: number,
  shape: string,
) {
  const { at, segments } = SHAPES[shape] ?? SHAPES['linear']!;
  const steps = seconds > 0 ? segments : 1;
  for (let k = 0; k <= steps; k++) {
    into.push([begin + (seconds * k) / steps, from + (to - from) * at(k / steps)]);
  }
}

/** The level a set of breakpoints has at a time. */
function levelAt(points: Points, time: number): number {
  let level = points[0]![1];
  for (let i = 0; i < points.length; i++) {
    const [t, v] = points[i]!;
    if (t > time) {
      if (i === 0) return level;
      const [t0, v0] = points[i - 1]!;
      return t > t0 ? v0 + ((v - v0) * (time - t0)) / (t - t0) : v;
    }
    level = v;
  }
  return level;
}

/**
 * Draws a voice's level from scratch on its gain node: a fade in from its start, full level, a fade
 * out that ends where the voice does (each fade shortened to half the voice if it is that short),
 * and if it was cut off, a fade out from the cut instead, starting at the level it had then. Drawn
 * again whenever something moves the end: a change of speed, a loop switched off, a cut.
 */
function plan(voice: Voice): void {
  const gain = voice.gain;
  if (!gain) return;
  const end = plannedEnd(voice);
  const half = (end - voice.startTime) / 2;
  const fadeIn = Math.min(voice.fadeIn, half);
  const fadeOut = Math.min(voice.fadeOut, half);
  const points: Points = [];
  if (fadeIn > 0) ramp(points, 0, voice.level, voice.startTime, fadeIn, voice.fadeShape);
  else points.push([voice.startTime, voice.level]);
  if (Number.isFinite(end) && fadeOut > 0) {
    points.push([end - fadeOut, voice.level]);
    ramp(points, voice.level, 0, end - fadeOut, fadeOut, voice.fadeShape);
  }
  let drawn = points;
  if (Number.isFinite(voice.cutFrom)) {
    const level = levelAt(points, voice.cutFrom);
    drawn = points.filter(([t]) => t < voice.cutFrom);
    ramp(drawn, level, 0, voice.cutFrom, voice.tail, voice.fadeShape);
  }
  gain.cancelScheduledValues(0);
  gain.setValueAtTime(drawn[0]![1], drawn[0]![0]);
  for (let i = 1; i < drawn.length; i++) gain.linearRampToValueAtTime(drawn[i]![1], drawn[i]![0]);
}

/**
 * Stops a voice at `time` unless it already stops sooner. A later `stop()` replaces an earlier one, so
 * calling it blindly would let a voice cut short by its own `duration` ring on until the next trigger.
 *
 * A voice that is cut off (not `planned`, as its `duration` is) fades out over its `fadeOut` from
 * `time`, and its sources are stopped when that is done. One already in the fade-out before its own
 * end is left to finish it. A voice that has not started by `time` is never heard.
 */
function stopVoice(voice: Voice, time: number, planned = false): void {
  if (time >= voice.limit) return;
  let tail = 0;
  if (!planned && voice.gain && voice.fadeOut > 0 && time > voice.startTime) {
    const end = plannedEnd(voice);
    const fadeOut = Math.min(voice.fadeOut, (end - voice.startTime) / 2);
    if (Number.isFinite(end) && time >= end - fadeOut) return;
    tail = Math.min(voice.fadeOut, end - time);
  }
  voice.limit = time;
  if (planned) voice.plannedStop = time;
  if (tail > 0) {
    voice.cutFrom = time;
    voice.tail = tail;
  }
  voice.stopTime = Math.min(voice.stopTime, time + tail);
  // a source that is handed on at its end time keeps that, if it is sooner
  for (const part of voice.parts) part.source.stop(Math.min(voice.stopTime, part.end));
  if (tail > 0 || planned) plan(voice);
}

/**
 * Plays a buffer. Every trigger starts a new one-shot voice, so there is nothing to stop or rewind
 * between hits, and voices clean up after themselves when they end.
 */
export const sampler = defineNode({
  type: 'sampler',
  category: 'source',
  description:
    'Plays a recorded sound each time it is triggered. Every trigger starts a new voice, so nothing needs stopping or rewinding between hits. Silent until it has a buffer. A voice takes start, end, loop, loopStart, loopEnd, reverse, slice, fadeIn, fadeOut and fadeShape as they are when it is triggered; only speed, gain and a loop switched off reach voices already sounding. Every voice fades in and out over a few milliseconds, so a cut or the edge of a region does not click (fadeIn: 0, fadeOut: 0 turn that off).',
  options: {
    buffer: {
      type: 'string | AudioBuffer | BufferRef',
      description:
        'The sound to play. A string is looked up in engine.buffers by name; if nothing has that name it is loaded as a URL. It can be changed later with setOption: voices already sounding finish on the sound they started with (a looping one that is switched off plays out on it), and triggers from then on play the new one.',
      live: true,
    },
    choke: {
      type: 'boolean',
      default: 'true',
      description:
        'A new trigger cuts off voices that are still sounding, looping ones too, at the trigger time. Turn off to let hits overlap.',
    },
    voices: {
      type: 'number',
      default: '16',
      description:
        'Most voices sounding at once when choke is off (node.maxVoices; node.activeVoices() counts them). A trigger that would be one more cuts off the voice that started first, at the trigger time (it fades out over fadeOut); voices that have already ended, or been cut off (even if still fading out), by then do not count.',
    },
  },
  triggerOptions: {
    speed: {
      type: 'number',
      description:
        'Playback rate of this voice only, as the speed parameter (2 is an octave up). The voice keeps it: later changes of the speed parameter pass it by. Any other numeric parameter (start, end, loopStart, loopEnd, slice, as well as speed) and loop and reverse may be given per trigger in the same way, and win over the parameter for that voice.',
    },
    slice: {
      type: 'number',
      description:
        "Plays one slice of the buffer by index, using the buffer's slice boundaries. Wraps past the last slice.",
    },
    duration: {
      type: 'seconds',
      description:
        'Stops the voice after this long, a looping one too, however its loop or speed change meanwhile.',
    },
    velocity: { type: 'number', default: '1', description: 'Level of this voice.' },
  },
  params: {
    speed: {
      default: 1,
      min: 0.0625,
      max: 8,
      unit: 'ratio',
      curve: 'log',
      rate: 'control',
      description:
        'Playback rate. 2 is twice as fast and an octave up; 0.5 is half speed, an octave down. A change reaches every voice already sounding, at the 128-frame block at or after its time (a jump, not a glide), except one triggered with a speed of its own.',
    },
    start: {
      default: 0,
      min: 0,
      max: 60,
      unit: 'seconds',
      rate: 'control',
      description:
        "Where in the buffer playback begins. The sound's own length is the real upper limit. Read when a voice is triggered: a voice sounding keeps its start.",
    },
    end: {
      default: 0,
      min: 0,
      max: 60,
      unit: 'seconds',
      rate: 'control',
      description:
        'Where playback stops. At or before start means the end of the buffer. Read when a voice is triggered: a voice sounding keeps its end.',
    },
    loop: {
      default: false,
      description:
        'Repeats until released: the whole region, or the part of it between loopStart and loopEnd. Read when a voice is triggered. Switched off, every looping voice already sounding plays on from where it is to the end of its region (end, or the end of the buffer) and stops, neither cut off nor looping on. Switched on, only the triggers after it loop: a voice already playing once plays out. release(), duration, choke and stopAll stop a looping voice at any time.',
    },
    loopStart: {
      default: 0,
      min: 0,
      max: 60,
      unit: 'seconds',
      rate: 'control',
      description:
        'With loop on, where in the buffer each repeat begins. Playback still begins at start. Kept inside the region. Read when a voice is triggered: moving it does not move the loop of a voice already sounding.',
    },
    loopEnd: {
      default: 0,
      min: 0,
      max: 60,
      unit: 'seconds',
      rate: 'control',
      description:
        'With loop on, where in the buffer playback jumps back to loopStart. At or before loopStart means the whole region repeats; past the region it is kept inside it. Read when a voice is triggered.',
    },
    reverse: {
      default: false,
      description:
        'Plays the region backwards. Read when a voice is triggered: a voice sounding keeps its direction.',
    },
    slice: {
      default: 0,
      min: 0,
      max: 128,
      step: 1,
      unit: 'none',
      rate: 'control',
      description:
        "Which slice a trigger plays, counting from 1, by the buffer's slice boundaries (wrapping past the last). 0 plays the region from start to end. Set it on each step to play a loop's slices in a new order. A trigger's own slice option (counting from 0) wins. Read when a voice is triggered.",
    },
    fadeIn: {
      default: 0.002,
      min: 0,
      max: 0.5,
      unit: 'seconds',
      rate: 'control',
      description:
        "Seconds a voice takes to fade in from silence when it starts, so a region that begins in the middle of a sound does not click. 2 ms by default: too short to hear as a fade. 0 starts the voice with no fade at all. 0.02 to 0.1 makes a window for grains. Shortened to half the voice's length when the voice is shorter than the two fades together. Read when a voice is triggered; a trigger's own fadeIn wins.",
    },
    fadeOut: {
      default: 0.005,
      min: 0,
      max: 0.5,
      unit: 'seconds',
      rate: 'control',
      description:
        "Seconds a voice takes to fade out, ending where the voice ends (the end of its region at its speed, its duration, a loop switched off) or, for a voice that is cut off (a trigger that chokes it, release(), the voice limit, a stop), starting at the cut. 5 ms by default. 0 ends the voice at once. Shortened to half the voice's length for a short voice. Read when a voice is triggered; a trigger's own fadeOut wins.",
    },
    fadeShape: {
      default: 'linear',
      choices: ['linear', 'hann'],
      rate: 'control',
      description:
        "The curve of both fades. 'linear' is a straight line. 'hann' is a raised cosine: smoother at both ends, the usual window for short grains. Read when a voice is triggered; a trigger's own fadeShape wins.",
    },
    gain: {
      default: 1,
      min: 0,
      max: 2,
      unit: 'gain',
      description:
        'Output level of the whole sampler: it follows at once for voices already sounding.',
    },
  },
  triggerable: true,
  build(context, init) {
    const out = new GainNode(context.audio);
    const voices = new Set<Voice>();
    const choke = init['choke'] !== false;
    const maxVoices =
      typeof init['voices'] === 'number' && init['voices'] >= 1 ? init['voices'] : 16;
    const resolve = (source: unknown): BufferRef | null =>
      source === undefined || source === null ? null : context.buffer(source as BufferSource);
    // The buffer over time: `sounds[i]` from `since[i]` on. More than one only while a change of
    // buffer is scheduled ahead.
    const since: number[] = [Number.NEGATIVE_INFINITY];
    const sounds: (BufferRef | null)[] = [resolve(init['buffer'])];
    const soundAt = (time: number): BufferRef | null => {
      let index = since.length - 1;
      while (index > 0 && since[index]! > time) index--;
      return sounds[index]!;
    };

    /**
     * Hands a looping voice on to a source that plays the rest of its region once, from the audio
     * time `at`. A source's `loop` cannot be scheduled, so the loop is not switched off on the
     * source itself: it would end at the wrong time for a change ahead of now.
     */
    const endLoop = (voice: Voice, at: number) => {
      const time = Math.max(at, voice.startTime);
      if (time >= voice.limit || time >= voice.loopOffAt) return;
      const previous = voice.parts[voice.parts.length - 1]!;
      const place = wrapped(voice, voice.from + playedBetween(voice, voice.startTime, time));
      const rest = voice.from + voice.length - place;
      previous.end = time;
      previous.source.stop(Math.min(time, voice.stopTime));
      voice.loopOffAt = time;
      const source = new AudioBufferSourceNode(context.audio, {
        buffer: previous.source.buffer,
        playbackRate: rateAt(voice, time),
      });
      source.connect(voice.sink);
      for (let i = 0; i < voice.times.length; i++) {
        if (voice.times[i]! > time)
          source.playbackRate.setValueAtTime(voice.rates[i]!, voice.times[i]!);
      }
      source.start(time, place, rest);
      const part: Part = { source, end: Number.POSITIVE_INFINITY };
      voice.parts.push(part);
      if (Number.isFinite(voice.stopTime)) source.stop(voice.stopTime);
      watch(voice, part);
      // The voice now has an end, and fades out before it.
      plan(voice);
    };

    /** Takes the voice out of the set once its last source has ended. */
    const watch = (voice: Voice, part: Part) => {
      part.source.onended = () => {
        part.source.disconnect();
        if (voice.parts[voice.parts.length - 1] !== part) return;
        voices.delete(voice);
        if (voice.sink !== out) voice.sink.disconnect();
      };
    };

    const stopVoicesBefore = (time: number) => {
      for (const voice of voices) if (voice.startTime <= time) stopVoice(voice, time);
    };

    return {
      output: out,
      params: {
        gain: out.gain,
        // Voices already sounding follow speed changes; the rest are read when a voice starts.
        // A voice triggered with a speed of its own keeps it.
        speed(value, at) {
          for (const voice of voices) {
            if (voice.own.has('speed')) continue;
            for (const part of voice.parts)
              part.source.playbackRate.setValueAtTime(value as number, at);
            noteRate(voice, value as number, at, context.audio.sampleRate);
            // The end of the region comes sooner or later: its fade-out moves with it.
            plan(voice);
          }
        },
        fadeIn() {},
        fadeOut() {},
        fadeShape() {},
        start() {},
        end() {},
        // Turned off, each voice that is looping plays on from where it is to the end of its region and
        // stops. Turned on, only the triggers after it loop. A voice triggered with a loop of its own
        // keeps it.
        loop(value, at) {
          if (value === true) return;
          for (const voice of voices) {
            if (voice.loop && !voice.own.has('loop')) endLoop(voice, at);
          }
        },
        loopStart() {},
        loopEnd() {},
        reverse() {},
      },
      options: {
        buffer(value, at) {
          const next = resolve(value);
          // Changes scheduled for later than this one are replaced by it; ones now in the past go.
          while (since.length > 1 && since[since.length - 1]! >= at) {
            since.pop();
            sounds.pop();
          }
          since.push(at);
          sounds.push(next);
          const now = context.audio.currentTime;
          while (since.length > 1 && since[1]! <= now) {
            since.shift();
            sounds.shift();
          }
        },
      },
      trigger(options, at) {
        const ref = soundAt(at);
        const buffer = ref?.buffer;
        if (!ref || !buffer) return;
        const number = (name: string) =>
          typeof options[name] === 'number' ? options[name] : (context.value(name, at) as number);
        const flag = (name: string) =>
          typeof options[name] === 'boolean' ? options[name] : (context.value(name, at) as boolean);

        let start = number('start');
        let end = number('end');
        // the trigger's own slice (from 0), else the slice parameter's (from 1; 0 is none)
        const own = options['slice'];
        const chosen = typeof own === 'number' ? Math.floor(own) : Math.round(number('slice')) - 1;
        if (typeof own === 'number' || chosen >= 0) {
          const boundaries = ref.slices;
          const count = boundaries.length - 1;
          if (count >= 1) {
            const index = ((chosen % count) + count) % count;
            start = boundaries[index]!;
            end = boundaries[index + 1]!;
          }
        }
        const total = buffer.duration;
        start = Math.min(Math.max(start, 0), total);
        if (!(end > start)) end = total;
        end = Math.min(end, total);
        const length = end - start;
        if (length <= 0) return;

        const reverse = flag('reverse');
        const loop = flag('loop');
        const from = reverse ? total - end : start;
        // The part that repeats, in seconds of the buffer the voice plays: the loop points where
        // they fall inside the region, or all of it.
        let repeats: readonly [number, number] | null = loop ? [from, from + length] : null;
        if (loop) {
          const inside = (time: number) => Math.min(Math.max(time, start), end);
          const first = inside(number('loopStart'));
          const last = inside(number('loopEnd'));
          if (last > first) repeats = reverse ? [total - last, total - first] : [first, last];
        }

        if (choke) {
          stopVoicesBefore(at);
        } else {
          // Voices that are still sounding at `at` count: one already stopped or run out by then is gone.
          let sounding = 0;
          let oldest: Voice | undefined;
          for (const voice of voices) {
            if (
              voice.startTime > at ||
              voice.stopTime <= at ||
              Number.isNaN(positionOf(voice, at))
            ) {
              continue;
            }
            sounding++;
            if (!oldest || voice.startTime < oldest.startTime) oldest = voice;
          }
          if (sounding >= maxVoices && oldest) stopVoice(oldest, at);
        }

        const speed = number('speed');
        const fadeIn = Math.max(0, number('fadeIn'));
        const fadeOut = Math.max(0, number('fadeOut'));
        const shape =
          typeof options['fadeShape'] === 'string'
            ? options['fadeShape']
            : (context.value('fadeShape', at) as string);
        const source = new AudioBufferSourceNode(context.audio, {
          buffer: reverse ? reversed(buffer) : buffer,
          playbackRate: speed,
        });
        const velocity = typeof options['velocity'] === 'number' ? options['velocity'] : 1;
        // A node for what is particular to the voice: its velocity and its fades. With neither it is left out.
        const level =
          velocity === 1 && fadeIn === 0 && fadeOut === 0
            ? null
            : new GainNode(context.audio, { gain: fadeIn > 0 ? 0 : velocity });
        if (level) {
          source.connect(level);
          level.connect(out);
        } else {
          source.connect(out);
        }

        if (repeats) {
          source.loop = true;
          source.loopStart = repeats[0];
          source.loopEnd = repeats[1];
          source.start(at, from);
        } else {
          source.start(at, from, length);
        }
        const given = new Set<string>();
        for (const name of ['speed', 'loop']) {
          if (typeof options[name] === (name === 'loop' ? 'boolean' : 'number')) given.add(name);
        }
        const part: Part = { source, end: Number.POSITIVE_INFINITY };
        const voice: Voice = {
          parts: [part],
          sink: level ?? out,
          gain: level?.gain ?? null,
          level: velocity,
          fadeIn,
          fadeOut,
          fadeShape: shape,
          plannedStop: Infinity,
          cutFrom: Infinity,
          tail: 0,
          own: given,
          startTime: at,
          stopTime: Infinity,
          limit: Infinity,
          from,
          length,
          loop: repeats,
          loopOffAt: Number.POSITIVE_INFINITY,
          reverse,
          total,
          times: [at],
          rates: [speed],
        };
        if (typeof options['duration'] === 'number')
          stopVoice(voice, at + options['duration'], true);
        plan(voice);
        voices.add(voice);
        watch(voice, part);
      },
      release(_options, at) {
        stopVoicesBefore(at);
      },
      silence(at) {
        // every voice, those due to start later too (a voice stopped before it starts is never heard)
        for (const voice of voices) stopVoice(voice, at);
      },
      buffer: () => sounds[sounds.length - 1] ?? null,
      maxVoices,
      activeVoices(at) {
        let count = 0;
        for (const voice of voices) if (!Number.isNaN(positionOf(voice, at))) count++;
        return count;
      },
      playheads(at, into) {
        for (const voice of voices) {
          const position = positionOf(voice, at);
          if (!Number.isNaN(position)) into.push(position);
        }
      },
      dispose() {
        for (const voice of voices) {
          for (const part of voice.parts) {
            part.source.onended = null;
            part.source.stop();
            part.source.disconnect();
          }
          if (voice.sink !== out) voice.sink.disconnect();
        }
        voices.clear();
      },
    };
  },
});
