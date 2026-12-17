// Band levels for AudioBandTracker (see audio-bands.ts): the low and high
// bands' bins, their mean level, flux and energy, and the fast-attack,
// slow-release envelope that follows the levels.

import {
  FFT_SIZE,
  MAX_DECIBELS,
  MIN_DECIBELS,
} from "./audio-bands-spectrum.ts";

export const LOW_BAND_MAX_HZ = 250;
export const HIGH_BAND_MIN_HZ = 2000;
export const HIGH_BAND_MAX_HZ = 10000;
// Per-frame envelope coefficients at the reference rate. They are rescaled by
// the real frame duration so preview and export agree at any frame rate.
const ENVELOPE_ATTACK = 0.6;
const ENVELOPE_RELEASE = 0.1;
export const ENVELOPE_REFERENCE_FPS = 60;
export const MAX_ENVELOPE_STEP_SECONDS = 0.25;
export const TICK_SECONDS = 1 / ENVELOPE_REFERENCE_FPS;

function bandBins(sampleRate: number, minimumHz: number, maximumHz: number) {
  const binHz = sampleRate / FFT_SIZE;
  // Bin 0 is DC, which carries no audible energy.
  const first = Math.max(1, Math.ceil(minimumHz / binHz));
  const last = Math.min(FFT_SIZE / 2 - 1, Math.ceil(maximumHz / binHz) - 1);
  return { first, last };
}

function bandMean(
  bins: Uint8Array,
  sampleRate: number,
  minimumHz: number,
  maximumHz: number,
) {
  const { first, last } = bandBins(sampleRate, minimumHz, maximumHz);
  if (last < first) {
    return 0;
  }

  let total = 0;
  for (let index = first; index <= last; index++) {
    total += bins[index];
  }

  return total / ((last - first + 1) * 255);
}

// Positive spectral flux: the mean rise of a band's bins since `previous`.
export function bandFlux(
  bins: Uint8Array,
  previous: Uint8Array,
  sampleRate: number,
  minimumHz: number,
  maximumHz: number,
) {
  const { first, last } = bandBins(sampleRate, minimumHz, maximumHz);
  if (last < first) {
    return 0;
  }

  let total = 0;
  for (let index = first; index <= last; index++) {
    total += Math.max(0, bins[index] - previous[index]);
  }

  return total / ((last - first + 1) * 255);
}

// A band's total energy, in decibels, from the analyser's unclipped
// decibel bins; -Infinity in silence.
export function bandEnergy(
  decibels: Float32Array,
  sampleRate: number,
  minimumHz: number,
  maximumHz: number,
) {
  const { first, last } = bandBins(sampleRate, minimumHz, maximumHz);
  let power = 0;
  for (let index = first; index <= last; index++) {
    power += 10 ** (decibels[index] / 10);
  }
  return 10 * Math.log10(power);
}

// The bins getByteFrequencyData gives for `decibels`, the bins
// getFloatFrequencyData gives, from an analyser set up by
// createBandAnalyser.
export function byteBins(decibels: Float32Array, into: Uint8Array) {
  const scale = 255 / (MAX_DECIBELS - MIN_DECIBELS);
  for (let index = 0; index < into.length; index++) {
    const value = Math.floor(scale * (decibels[index] - MIN_DECIBELS));
    into[index] = Number.isFinite(value)
      ? Math.max(0, Math.min(255, value))
      : 0;
  }
  return into;
}

export function measureLevels(bins: Uint8Array, sampleRate: number) {
  return {
    low: bandMean(bins, sampleRate, 0, LOW_BAND_MAX_HZ),
    high: bandMean(bins, sampleRate, HIGH_BAND_MIN_HZ, HIGH_BAND_MAX_HZ),
  };
}

// Fast-attack, slow-release follower for the raw band levels.
export class BandEnvelope {
  low = 0;
  high = 0;

  step(raw: { low: number; high: number }, elapsedSeconds: number) {
    const frames =
      Math.min(MAX_ENVELOPE_STEP_SECONDS, Math.max(0, elapsedSeconds)) *
      ENVELOPE_REFERENCE_FPS;
    this.low = follow(this.low, raw.low, frames);
    this.high = follow(this.high, raw.high, frames);
  }

  reset() {
    this.low = 0;
    this.high = 0;
  }
}

function follow(current: number, target: number, frames: number) {
  const coefficient = target > current ? ENVELOPE_ATTACK : ENVELOPE_RELEASE;
  const blend = 1 - (1 - coefficient) ** frames;
  return current + (target - current) * blend;
}
