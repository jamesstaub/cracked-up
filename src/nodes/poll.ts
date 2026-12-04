import { defineNode } from '../define';
import { POLL } from '../worklets/processors';

const isOffline = (context: BaseAudioContext): context is OfflineAudioContext =>
  typeof (context as OfflineAudioContext).startRendering === 'function';

/** The value of the `mode` choice, as the processor's parameter holds it. */
const MODES = ['last', 'peak', 'rms'] as const;

export const poll = defineNode({
  type: 'poll',
  category: 'utility',
  description:
    "Reads the signal passing through it at a fixed rate and gives the readings to your code, like Max's snapshot~: `__('#watch').on('value', (value, time) => ...)`, or `__('#watch').value` for the latest. The signal continues unchanged, so put it anywhere in a chain, or at the end of one: `__().lfo().poll({ id: 'watch' })`. Use it to make a screen element follow an lfo, or to let an envelope follower change a sequence. A signal with several channels is mixed down to one for reading (the channels averaged); a reading that is not a finite number counts as 0. It keeps reading while audio runs, whether or not the transport is.",
  readsSignal: true,
  takesSignal: true,
  params: {
    interval: {
      default: 50,
      min: 5,
      max: 5000,
      unit: 'ms',
      curve: 'exp',
      sync: true,
      syncAs: 'ms',
      description:
        "Milliseconds between readings, or a note length such as '1/16' that follows the tempo. 5 at the least: a shorter time is held at 5.",
    },
    mode: {
      default: 'last',
      choices: ['last', 'peak', 'rms'],
      rate: 'control',
      description:
        "What a reading is. 'last': the sample at that moment, like snapshot~. 'peak': the largest size the signal reached since the previous reading. 'rms': its average power since then (the root mean square), which follows loudness. The time of a 'peak' or 'rms' reading is the end of the interval it covers.",
    },
    active: {
      default: true,
      rate: 'control',
      description:
        'false stops the readings, and the signal still passes. Turning it on again starts a new interval at once.',
    },
  },
  build(context) {
    const audio = context.audio;
    const offline = isOffline(audio);
    const node = context.worklet(POLL, {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],
      // Mixed to one channel by the browser before it reaches the processor.
      channelCount: 1,
      channelCountMode: 'explicit',
      channelInterpretation: 'speakers',
      processorOptions: offline ? { endFrame: audio.length } : {},
    });
    const active = node.parameters.get('active')!;
    const mode = node.parameters.get('mode')!;
    active.value = context.value('active', 0) === false ? 0 : 1;
    mode.value = Math.max(0, MODES.indexOf(context.value('mode', 0) as (typeof MODES)[number]));

    // The signal passes through a gain of exactly 1, so it is unchanged to the bit. The processor
    // listens on the side, and its (silent) output goes to the destination through a gain of 0: a
    // worklet whose output goes nowhere may not be run by the browser, and this way a poll at the
    // end of a chain keeps reading.
    const through = new GainNode(audio);
    const silent = new GainNode(audio, { gain: 0 });
    through.connect(node);
    node.connect(silent).connect(audio.destination);

    let finished: () => void = () => undefined;
    // Offline, the end of the render says every reading has been delivered (see `engine.render()`).
    if (offline) context.whenRendered(new Promise<void>((resolve) => (finished = resolve)));

    node.port.onmessage = (event: MessageEvent) => {
      const message = event.data as { time?: number; value?: number; end?: boolean };
      if (message.end) finished();
      else if (typeof message.time === 'number' && typeof message.value === 'number') {
        context.emitValue(message.value, message.time);
      }
    };

    return {
      input: through,
      output: through,
      params: {
        interval: node.parameters.get('interval')!,
        mode(value, at) {
          mode.setValueAtTime(Math.max(0, MODES.indexOf(value as (typeof MODES)[number])), at);
        },
        active(value, at) {
          active.setValueAtTime(value === false ? 0 : 1, at);
        },
      },
      dispose() {
        node.port.onmessage = null;
        node.port.postMessage('stop');
        finished();
        through.disconnect();
        node.disconnect();
        silent.disconnect();
      },
    };
  },
});
