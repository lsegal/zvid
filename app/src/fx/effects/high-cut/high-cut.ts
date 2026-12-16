// The High Cut effect's DSP: an RBJ cookbook low-pass biquad, cascaded for
// 24 dB/oct, its parameter ranges and readouts (see high-cut-filter.ts).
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
} from "./high-cut-filter.ts";

export {
  type BiquadCoefficients,
  FREQUENCY_KEY,
  formatFrequency,
  formatResonance,
  RESONANCE_KEY,
  SLOPE_KEY,
} from "./high-cut-filter.ts";

export const HIGH_CUT_EFFECT_NAME = "High Cut";

export type HighCutNumberKey = CutNumberKey;

export const HIGH_CUT_RANGES = cutRanges(8000);

export const HIGH_CUT_SLOPES = CUT_SLOPES;
export type HighCutSlope = CutSlope;
export const DEFAULT_HIGH_CUT_SLOPE: HighCutSlope = DEFAULT_CUT_SLOPE;

// The stored Slope as one of the slopes; anything else is 12 dB/oct.
export const highCutSlope: (value: string) => HighCutSlope = cutSlope;

export type HighCutSettings = CutSettings;

// RBJ Audio EQ Cookbook low-pass coefficients. The frequency is kept below
// Nyquist so a 20 kHz cutoff stays stable at 44.1 kHz.
export function highCutCoefficients(
  frequency: number,
  q: number,
  sampleRate: number,
): BiquadCoefficients {
  return cutCoefficients("lowpass", frequency, q, sampleRate);
}

// The stages' coefficients for `settings`, in processing order.
export function highCutStages(settings: HighCutSettings, sampleRate: number) {
  return cutStages("lowpass", settings, sampleRate);
}

// The filter's magnitude response in dB at `frequency`, for tests and
// displays.
export function highCutResponseDb(
  settings: HighCutSettings,
  frequency: number,
  sampleRate: number,
) {
  return biquadResponseDb(
    highCutStages(settings, sampleRate),
    frequency,
    sampleRate,
  );
}

// The low-pass's per-channel memory (see CutFilter).
export class HighCutFilter extends CutFilter {
  constructor(sampleRate: number, channels: number) {
    super(sampleRate, channels, "lowpass");
  }

  // Sets every stage's memory as if the input had been holding at its
  // first frame, so a filter faded in mid-signal (on a Slope change)
  // doesn't step up from silence. A low-pass passes DC at unity, so each
  // stage's output equals that held input.
  protected override start(input: readonly Float32Array[], start: number) {
    for (let channel = 0; channel < this.state.length; channel++) {
      const x = input[channel]?.[start] ?? 0;
      const z = this.state[channel];
      for (let stage = 0; stage < this.stageCount; stage++) {
        const c = this.stages[stage];
        z[stage * 2] = (1 - c.b0) * x;
        z[stage * 2 + 1] = (c.b2 - c.a2) * x;
      }
    }
  }
}
