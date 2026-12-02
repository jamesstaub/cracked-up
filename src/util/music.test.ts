import { createRandom } from './random';
import { describe, expect, it } from 'vitest';
import {
  CHORD_NAMES,
  SCALE_NAMES,
  chords,
  clamp,
  freq2pitch,
  min2ms,
  minToMs,
  ms2min,
  ms2sec,
  msToMin,
  pitch2freq,
  randomArpeggio,
  randomScale,
  random_arpeggio,
  random_scale,
  sec2ms,
  dbToGain,
  freqToPitch,
  gainToDb,
  msToSec,
  pitchToFreq,
  scale,
  scales,
  secToMs,
  noteToPitch,
  noteToFreq,
  semitonesToSpeed,
  speedToSemitones,
  speedBetween,
} from './music';

describe('pitch and frequency', () => {
  it('anchors', () => {
    expect(pitchToFreq(69)).toBe(440);
    expect(pitchToFreq(81)).toBeCloseTo(880, 9);
    expect(pitchToFreq(60)).toBeCloseTo(261.6256, 3);
    expect(freqToPitch(440)).toBe(69);
  });
  it('does not floor', () => {
    expect(pitchToFreq(69.5)).toBeGreaterThan(440);
    expect(freqToPitch(450)).not.toBe(Math.floor(freqToPitch(450)));
  });
  it('round-trips', () => {
    for (let p = 0; p <= 127; p += 0.37) expect(freqToPitch(pitchToFreq(p))).toBeCloseTo(p, 9);
  });
});

describe('scale', () => {
  it('is linear by default and returns a number', () => {
    expect(scale(5, 0, 10, 0, 100)).toBe(50);
    expect(typeof scale(1, 0, 3, 0, 1)).toBe('number');
    expect(scale(1, 0, 3, 0, 1)).toBeCloseTo(1 / 3, 12);
  });
  it('log interpolates exponentially', () => {
    expect(scale(0, 0, 1, 20, 20000, 'log')).toBeCloseTo(20, 9);
    expect(scale(1, 0, 1, 20, 20000, 'log')).toBeCloseTo(20000, 6);
    expect(scale(0.5, 0, 1, 20, 20000, 'log')).toBeCloseTo(632.4555, 3);
  });
  it('log keeps the original `|| 1` for zero bounds', () => {
    expect(scale(0, 0, 1, 0, 100, 'log')).toBeCloseTo(1, 12);
  });
});

describe('gain and time', () => {
  it('db', () => {
    expect(gainToDb(1)).toBe(0);
    expect(gainToDb(0.5)).toBeCloseTo(-6.0206, 4);
    expect(gainToDb(0)).toBe(-Infinity);
    expect(dbToGain(gainToDb(0.37))).toBeCloseTo(0.37, 12);
    expect(dbToGain(-Infinity)).toBe(0);
  });
  it('ms', () => {
    expect(msToSec(1500)).toBe(1.5);
    expect(secToMs(1.5)).toBe(1500);
  });
});

describe('scales and chords', () => {
  it('match the original tables', () => {
    expect(scales('major')).toEqual([0, 2, 4, 5, 7, 9, 11]);
    expect(scales('wholetone')).toEqual([0, 2, 4, 6, 8, 10]);
    expect(chords('minor')).toEqual([0, 3, 7]);
    expect(chords('thirteenth')).toEqual([0, 4, 7, 10, 14, 17, 21]);
    expect(SCALE_NAMES).toHaveLength(17);
    expect(CHORD_NAMES).toHaveLength(10);
  });
  it('keeps the first seven names and values, and adds the modes, minors, pentatonics, blues and chromatic', () => {
    expect(SCALE_NAMES.slice(0, 7)).toEqual([
      'major',
      'minor',
      'wholetone',
      'overtone',
      'lydian',
      'mixolydian',
      'ionian',
    ]);
    expect(scales('minor')).toEqual([0, 2, 3, 5, 7, 8, 10]);
    expect(scales('overtone')).toEqual([0, 2, 4, 6, 7, 9, 10]);
    const added: Record<string, number[]> = {
      dorian: [0, 2, 3, 5, 7, 9, 10],
      phrygian: [0, 1, 3, 5, 7, 8, 10],
      locrian: [0, 1, 3, 5, 6, 8, 10],
      aeolian: [0, 2, 3, 5, 7, 8, 10],
      harmonic_minor: [0, 2, 3, 5, 7, 8, 11],
      melodic_minor: [0, 2, 3, 5, 7, 9, 11],
      major_pentatonic: [0, 2, 4, 7, 9],
      minor_pentatonic: [0, 3, 5, 7, 10],
      blues: [0, 3, 5, 6, 7, 10],
      chromatic: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    };
    for (const [name, offsets] of Object.entries(added)) {
      expect(scales(name as never), name).toEqual(offsets);
    }
    expect(scales('aeolian')).toEqual(scales('minor'));
  });
  it('every scale starts at 0 and rises within one octave', () => {
    for (const n of SCALE_NAMES) {
      const s = scales(n);
      expect(s[0], n).toBe(0);
      for (let i = 1; i < s.length; i++) expect(s[i]!, n).toBeGreaterThan(s[i - 1]!);
      expect(s[s.length - 1]!, n).toBeLessThanOrEqual(11);
    }
  });
  it('randomScale and randomArpeggio work with the new names', () => {
    const r = createRandom(3);
    for (const n of SCALE_NAMES) {
      expect(Number.isFinite(randomScale(n, 3, 5, r)), n).toBe(true);
      expect(Number.isFinite(randomArpeggio('major', 3, 5, r))).toBe(true);
    }
  });
  it('returns fresh arrays', () => {
    const a = scales('major');
    a[0] = 99;
    expect(scales('major')[0]).toBe(0);
  });
  it('every listed name resolves', () => {
    for (const n of SCALE_NAMES) expect(scales(n).length).toBeGreaterThan(0);
    for (const n of CHORD_NAMES) expect(chords(n).length).toBeGreaterThan(0);
  });
  it('throws on unknown names, including prototype keys', () => {
    expect(() => scales('nope' as never)).toThrow(RangeError);
    expect(() => scales('toString' as never)).toThrow(RangeError);
    expect(() => chords('nope' as never)).toThrow(RangeError);
  });
});

describe('clamp', () => {
  it('keeps a value inside the range', () => {
    expect(clamp(5, 0, 10)).toBe(5);
    expect(clamp(-1, 0, 10)).toBe(0);
    expect(clamp(11, 0, 10)).toBe(10);
    expect(clamp(11, 10, 0)).toBe(10);
  });
});

describe('minutes, and the Cracked names', () => {
  it('converts milliseconds and minutes', () => {
    expect(msToMin(90000)).toBe(1.5);
    expect(minToMs(1.5)).toBe(90000);
    expect(minToMs(msToMin(1234))).toBeCloseTo(1234, 9);
  });
  it('keeps the Cracked names', () => {
    expect(pitch2freq).toBe(pitchToFreq);
    expect(freq2pitch).toBe(freqToPitch);
    expect(ms2sec).toBe(msToSec);
    expect(sec2ms).toBe(secToMs);
    expect(ms2min).toBe(msToMin);
    expect(min2ms).toBe(minToMs);
    expect(random_scale).toBe(randomScale);
    expect(random_arpeggio).toBe(randomArpeggio);
  });
  it("scale accepts Cracked's 'logarithmic' spelling", () => {
    expect(scale(0.5, 0, 1, 100, 1600, 'logarithmic')).toBe(scale(0.5, 0, 1, 100, 1600, 'log'));
  });
});

describe('randomScale and randomArpeggio', () => {
  const pitchClass = (hz: number): number => Math.round(freqToPitch(hz)) % 12;
  it('give notes of the scale or chord, inside the octaves asked for', () => {
    const r = createRandom(3);
    const seenScale = new Set<number>();
    const seenChord = new Set<number>();
    for (let i = 0; i < 400; i++) {
      const a = freqToPitch(randomScale('minor', 4, 5, r));
      expect(a).toBeCloseTo(Math.round(a), 9);
      expect(Math.round(a)).toBeGreaterThanOrEqual(48);
      expect(Math.round(a)).toBeLessThan(72);
      seenScale.add(Math.round(a) % 12);
      seenChord.add(pitchClass(randomArpeggio('major', 3, 7, r)));
    }
    expect([...seenScale].sort((x, y) => x - y)).toEqual(scales('minor'));
    expect([...seenChord].sort((x, y) => x - y)).toEqual(chords('major'));
  });
  it('default to octaves 3 to 7', () => {
    const r = createRandom(5);
    for (let i = 0; i < 300; i++) {
      const pitch = Math.round(freqToPitch(randomScale('major', undefined, undefined, r)));
      expect(pitch).toBeGreaterThanOrEqual(36);
      expect(pitch).toBeLessThan(96);
    }
  });
  it('repeat for the same seed', () => {
    const run = (seed: number) => {
      const r = createRandom(seed);
      return Array.from({ length: 16 }, () => randomScale('lydian', 4, 6, r));
    };
    expect(run(2)).toEqual(run(2));
    expect(run(2)).not.toEqual(run(3));
  });
  it('throw on unknown names', () => {
    expect(() => randomScale('nope' as never)).toThrow(RangeError);
    expect(() => randomArpeggio('nope' as never)).toThrow(RangeError);
  });
});

describe('semitones and speed', () => {
  it('converts both ways', () => {
    expect(semitonesToSpeed(0)).toBe(1);
    expect(semitonesToSpeed(12)).toBe(2);
    expect(semitonesToSpeed(-12)).toBe(0.5);
    expect(semitonesToSpeed(7)).toBeCloseTo(1.4983, 4);
    expect(speedToSemitones(2)).toBe(12);
    expect(speedToSemitones(semitonesToSpeed(3.5))).toBeCloseTo(3.5, 10);
  });
});

describe('note names', () => {
  it('uses C4 = 60 and A4 = 69', () => {
    expect(noteToPitch('c4')).toBe(60);
    expect(noteToPitch('A4')).toBe(69);
    expect(noteToPitch('c-1')).toBe(0);
    expect(noteToPitch('c-2')).toBe(-12);
    expect(noteToPitch('g9')).toBe(127);
  });
  it('defaults the octave to 4', () => {
    expect(noteToPitch('c')).toBe(60);
    expect(noteToPitch('f#')).toBe(66);
  });
  it('reads sharps (# and s) and flats', () => {
    expect(noteToPitch('c#4')).toBe(61);
    expect(noteToPitch('Cs4')).toBe(61);
    expect(noteToPitch('db4')).toBe(61);
    expect(noteToPitch('e#4')).toBe(65);
    expect(noteToPitch('cb4')).toBe(59);
  });
  it('tells the note B from a flat sign', () => {
    expect(noteToPitch('b3')).toBe(59);
    expect(noteToPitch('b')).toBe(71);
    expect(noteToPitch('bb3')).toBe(58);
    expect(noteToPitch('Bb')).toBe(70);
    expect(noteToPitch('bbb')).toBeNaN();
    expect(noteToPitch('b#3')).toBe(60);
  });
  it('gives NaN for garbage', () => {
    for (const bad of ['', 'h4', 'c##4', 'c 4', 'c4x', '4', 'cc', 'c--1', 'c4.5']) {
      expect(noteToPitch(bad)).toBeNaN();
    }
    expect(noteToPitch(60 as unknown as string)).toBeNaN();
    expect(noteToPitch(undefined as unknown as string)).toBeNaN();
    expect(noteToFreq('nope')).toBeNaN();
  });
  it('gives frequencies', () => {
    expect(noteToFreq('a4')).toBe(440);
    expect(noteToFreq('c4')).toBeCloseTo(261.6256, 3);
    expect(noteToFreq('c#4')).toBe(pitchToFreq(61));
  });
  it('speedBetween retunes between notes or numbers', () => {
    expect(speedBetween('c3', 'c4')).toBe(2);
    expect(speedBetween('c3', 'e3')).toBe(semitonesToSpeed(4));
    expect(speedBetween(60, 'c3')).toBe(0.5);
    expect(speedBetween('x', 'c3')).toBeNaN();
  });
});
