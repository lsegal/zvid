// The Low Cut effect's DSP: an RBJ cookbook high-pass biquad, cascaded for
// 24 dB/oct, its parameter ranges and readouts (see ../high-cut/high-cut-filter.ts).
// At Resonance 0.707 both slopes are Butterworth, so the cutoff is the −3 dB
// point either way.
import {
  type BiquadCoefficients,
  biquadResponseDb,
  CUT_SLOPES,
  CutFilter,
  type CutNumberKey,
  type CutSettings,
  type CutSlope,
  cutCoefficients,
  cutRanges,
  cutSlope,
  cutStages,
  DEFAULT_CUT_SLOPE,
} from "../high-cut/high-cut-filter.ts";

export {
  type BiquadCoefficients,
  FREQUENCY_KEY,
  formatFrequency,
  formatResonance,
  RESONANCE_KEY,
  SLOPE_KEY,
} from "../high-cut/high-cut-filter.ts";

export const LOW_CUT_EFFECT_NAME = "Low Cut";

export type LowCutNumberKey = CutNumberKey;

export const LOW_CUT_RANGES = cutRanges(80);

export const LOW_CUT_SLOPES = CUT_SLOPES;
export type LowCutSlope = CutSlope;
export const DEFAULT_LOW_CUT_SLOPE: LowCutSlope = DEFAULT_CUT_SLOPE;

// The stored Slope as one of the slopes; anything else is 12 dB/oct.
export const lowCutSlope: (value: string) => LowCutSlope = cutSlope;

export type LowCutSettings = CutSettings;

// RBJ Audio EQ Cookbook high-pass coefficients. The frequency is kept below
// Nyquist so a 20 kHz cutoff stays stable at 44.1 kHz.
export function lowCutCoefficients(
  frequency: number,
  q: number,
  sampleRate: number,
): BiquadCoefficients {
  return cutCoefficients("highpass", frequency, q, sampleRate);
}

// The stages' coefficients for `settings`, in processing order.
export function lowCutStages(settings: LowCutSettings, sampleRate: number) {
  return cutStages("highpass", settings, sampleRate);
}

// The filter's magnitude response in dB at `frequency`, for tests and
// displays.
export function lowCutResponseDb(
  settings: LowCutSettings,
  frequency: number,
  sampleRate: number,
) {
  return biquadResponseDb(
    lowCutStages(settings, sampleRate),
    frequency,
    sampleRate,
  );
}

// The high-pass's per-channel memory (see CutFilter).
//
// A fresh filter starts from silence. Unlike a low-pass, which passes the
// held level of a signal, a high-pass passes its fast movement, so from rest
// its first output (b0 × input) already tracks content above the cutoff; a
// filter faded in on a Slope change therefore matches the outgoing one.
export class LowCutFilter extends CutFilter {
  constructor(sampleRate: number, channels: number) {
    super(sampleRate, channels, "highpass");
  }
}
