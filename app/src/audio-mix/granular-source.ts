// The built-in source sound a Granular's grains read (see granular.ts),
// and the seeded random generator that makes it, and the grains' strays,
// the same every time.

// The pitch the source sounds at when read at its own rate: middle C.
export const GRANULAR_SOURCE_PITCH = 60;
// How long the source lasts. A grain reading past either end reads back
// the other way, so it never jumps (see mirror in granular.ts).
const SOURCE_SECONDS = 2;
const SOURCE_PARTIALS = 12;

/** A seeded random generator (mulberry32) returning numbers in [0, 1). */
export function seededRandom(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value ^= value + Math.imul(value ^ (value >>> 7), 61 | value);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

const sources = new Map<number, Float32Array>();

/**
 * The source sound grains read, at `sampleRate`: a tone at middle C whose
 * harmonics brighten, and whose partials beat more, from its start
 * (Position 0) to its end (Position 1). It is the same every time for a
 * sample rate.
 */
export function granularSource(sampleRate: number): Float32Array {
  const cached = sources.get(sampleRate);
  if (cached) {
    return cached;
  }
  const fundamental = 440 * 2 ** ((GRANULAR_SOURCE_PITCH - 69) / 12);
  const length = Math.round(SOURCE_SECONDS * sampleRate);
  const random = seededRandom(0x6a7d);
  const phases = Array.from(
    { length: SOURCE_PARTIALS },
    () => random() * 2 * Math.PI,
  );
  // How many times each partial swells over the source.
  const swells = Array.from(
    { length: SOURCE_PARTIALS },
    () => 1 + Math.floor(random() * 6),
  );
  const data = new Float32Array(length);
  let peak = 0;
  for (let index = 0; index < length; index++) {
    const along = index / length;
    const cycles = (fundamental * index) / sampleRate;
    let sample = 0;
    for (let partial = 1; partial <= SOURCE_PARTIALS; partial++) {
      const swell =
        1 -
        0.6 *
          along *
          (0.5 + 0.5 * Math.cos(2 * Math.PI * swells[partial - 1] * along));
      sample +=
        partial ** -(2.2 - 1.4 * along) *
        swell *
        Math.sin(2 * Math.PI * partial * cycles + phases[partial - 1]);
    }
    data[index] = sample;
    peak = Math.max(peak, Math.abs(sample));
  }
  for (let index = 0; index < length; index++) {
    data[index] /= peak;
  }
  sources.set(sampleRate, data);
  return data;
}
