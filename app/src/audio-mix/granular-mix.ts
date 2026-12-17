// Mixes a Granular's grains (see granular.ts) into samples: each a
// Hann-windowed read of the source sound, reading back the other way past
// its ends.
import { granularSource } from "./granular-source.ts";

/** A grain, in seconds from the clip's content start. */
export type Grain = {
  startSeconds: number;
  durationSeconds: number;
  // Where in the source it starts reading, from 0 to 1.
  offset: number;
  // How fast it reads the source: 2 is an octave up.
  rate: number;
  level: number;
};

// The Hann window over `count` samples, kept for the last count asked for,
// since every grain of a clip lasts as long.
let hann = new Float64Array(0);

function hannWindow(count: number) {
  if (hann.length !== count) {
    hann = new Float64Array(count);
    for (let step = 0; step < count; step++) {
      hann[step] = 0.5 - 0.5 * Math.cos((2 * Math.PI * step) / (count - 1));
    }
  }
  return hann;
}

/**
 * `grains` mixed into `length` samples at `sampleRate`, each a
 * Hann-windowed read of `source`, reading back the other way past its end.
 * Long, dense grains overlap by the dozen, so this does as little per
 * sample as it can: the window is looked up, and each grain reads one way
 * at a time between the source's ends rather than folding every read back
 * with mirror.
 */
export function mixGrains(
  grains: readonly Grain[],
  sampleRate: number,
  length: number,
  source = granularSource(sampleRate),
): Float32Array<ArrayBuffer> {
  const out = new Float32Array(length);
  const last = source.length - 1;
  // A read past the end comes back by the start, so it repeats this often.
  const period = 2 * last;
  for (const grain of grains) {
    const first = Math.round(grain.startSeconds * sampleRate);
    const count = Math.max(2, Math.round(grain.durationSeconds * sampleRate));
    const window = hannWindow(count);
    const end = Math.min(length, first + count);
    const { level, rate } = grain;
    const from = Math.abs(grain.offset * last);
    let index = Math.max(0, first);
    // Each pass reads one way through the source until it reaches an end.
    while (index < end) {
      const step = index - first;
      const at = (from + step * rate) % period;
      const forward = at <= last;
      // Where this pass's read reaches the end it is heading to.
      const turn = forward ? last : period;
      const steps = Math.max(1, Math.ceil((turn - at) / rate));
      const stop = Math.min(end, index + steps);
      const sign = forward ? rate : -rate;
      let read = forward ? at : period - at;
      for (; index < stop; index++, read += sign) {
        const clamped = read < 0 ? 0 : read;
        const whole = clamped < last ? clamped | 0 : last - 1;
        const before = source[whole];
        const sample =
          before + (source[whole + 1] - before) * (clamped - whole);
        out[index] += level * window[index - first] * sample;
      }
    }
  }
  return out;
}
