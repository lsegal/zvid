// What High Cut and Low Cut share: their parameter keys, ranges and readouts,
// the 12 and 24 dB/oct stage layout around an RBJ cookbook biquad, and the
// cascaded filter that runs it. Each effect supplies its own coefficients
// (see high-cut.ts and low-cut.ts). At Resonance 0.707 both slopes are
// Butterworth, so the cutoff is the −3 dB point either way.

export const FREQUENCY_KEY = "Frequency";
export const RESONANCE_KEY = "Resonance";
export const SLOPE_KEY = "Slope";

export type CutNumberKey = typeof FREQUENCY_KEY | typeof RESONANCE_KEY;

export type CutRanges = Readonly<
  Record<CutNumberKey, { min: number; max: number; defaultValue: number }>
>;

// The ranges with Frequency defaulting to `frequencyDefault`.
export function cutRanges(frequencyDefault: number): CutRanges {
  return {
    [FREQUENCY_KEY]: { min: 20, max: 20_000, defaultValue: frequencyDefault },
    [RESONANCE_KEY]: { min: 0.1, max: 18, defaultValue: Math.SQRT1_2 },
  };
}

export const CUT_SLOPES = ["12 dB/oct", "24 dB/oct"] as const;
export type CutSlope = (typeof CUT_SLOPES)[number];
export const DEFAULT_CUT_SLOPE: CutSlope = "12 dB/oct";

// The stored Slope as one of the slopes; anything else is 12 dB/oct.
export function cutSlope(value: string): CutSlope {
  const match = CUT_SLOPES.find(
    (slope) => slope.toLowerCase() === value.trim().toLowerCase(),
  );
  return match ?? DEFAULT_CUT_SLOPE;
}

export type CutSettings = {
  frequency: number;
  resonance: number;
  slope: CutSlope;
};

// "80 Hz", "1.50 kHz", "12.0 kHz".
export function formatFrequency(hz: number) {
  if (hz < 1000) {
    return `${Math.round(hz)} Hz`;
  }
  const khz = hz / 1000;
  return `${khz.toFixed(khz < 10 ? 2 : 1)} kHz`;
}

export function formatResonance(q: number) {
  return q.toFixed(2);
}

export function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

// Normalized biquad coefficients (a0 = 1).
export type BiquadCoefficients = {
  b0: number;
  b1: number;
  b2: number;
  a1: number;
  a2: number;
};

// Which side of the cutoff a filter passes: High Cut is a low-pass, Low Cut
// a high-pass.
export type CutKind = "lowpass" | "highpass";

function emptyCoefficients(): BiquadCoefficients {
  return { b0: 0, b1: 0, b2: 0, a1: 0, a2: 0 };
}

// RBJ Audio EQ Cookbook low- or high-pass coefficients, written into `out`
// so the audio thread need not allocate. The frequency is kept below Nyquist
// so a 20 kHz cutoff stays stable at 44.1 kHz.
export function writeCutCoefficients(
  out: BiquadCoefficients,
  kind: CutKind,
  frequency: number,
  q: number,
  sampleRate: number,
) {
  const f = clamp(frequency, 1, sampleRate * 0.49);
  const w0 = (2 * Math.PI * f) / sampleRate;
  const cos = Math.cos(w0);
  const alpha = Math.sin(w0) / (2 * q);
  const a0 = 1 + alpha;
  if (kind === "lowpass") {
    const b1 = (1 - cos) / a0;
    out.b0 = b1 / 2;
    out.b1 = b1;
    out.b2 = b1 / 2;
  } else {
    const b0 = (1 + cos) / 2 / a0;
    out.b0 = b0;
    out.b1 = -2 * b0;
    out.b2 = b0;
  }
  out.a1 = (-2 * cos) / a0;
  out.a2 = (1 - alpha) / a0;
}

// writeCutCoefficients into a fresh object.
export function cutCoefficients(
  kind: CutKind,
  frequency: number,
  q: number,
  sampleRate: number,
): BiquadCoefficients {
  const out = emptyCoefficients();
  writeCutCoefficients(out, kind, frequency, q, sampleRate);
  return out;
}

// The pole Qs of a 4th-order Butterworth filter. The 24 dB/oct slope runs
// the first as is and scales the second by Resonance / 0.707, so the
// default is flat to the cutoff and higher settings peak there.
const BUTTERWORTH_4_Q1 = 0.541_196_1;
const BUTTERWORTH_4_Q2 = 1.306_563;

// The `kind` stages' coefficients for `settings`, in processing order,
// written into `out`, which has room for two stages. Returns how many it
// uses.
export function writeCutStages(
  out: readonly BiquadCoefficients[],
  kind: CutKind,
  settings: CutSettings,
  sampleRate: number,
) {
  const { frequency } = settings;
  if (settings.slope === "24 dB/oct") {
    const q2 = BUTTERWORTH_4_Q2 * (settings.resonance / Math.SQRT1_2);
    writeCutCoefficients(out[0], kind, frequency, BUTTERWORTH_4_Q1, sampleRate);
    writeCutCoefficients(out[1], kind, frequency, q2, sampleRate);
    return 2;
  }
  writeCutCoefficients(out[0], kind, frequency, settings.resonance, sampleRate);
  return 1;
}

// writeCutStages into a fresh array of the stages used.
export function cutStages(
  kind: CutKind,
  settings: CutSettings,
  sampleRate: number,
) {
  const stages = [0, 1].map(emptyCoefficients);
  return stages.slice(0, writeCutStages(stages, kind, settings, sampleRate));
}

// The magnitude response in dB at `frequency` of `stages` run in series,
// for tests and displays.
export function biquadResponseDb(
  stages: readonly BiquadCoefficients[],
  frequency: number,
  sampleRate: number,
) {
  const w = (2 * Math.PI * frequency) / sampleRate;
  let db = 0;
  for (const c of stages) {
    // |H(e^jw)| from the numerator and denominator at z = e^jw.
    const nRe = c.b0 + c.b1 * Math.cos(w) + c.b2 * Math.cos(2 * w);
    const nIm = -(c.b1 * Math.sin(w) + c.b2 * Math.sin(2 * w));
    const dRe = 1 + c.a1 * Math.cos(w) + c.a2 * Math.cos(2 * w);
    const dIm = -(c.a1 * Math.sin(w) + c.a2 * Math.sin(2 * w));
    db += 10 * Math.log10((nRe * nRe + nIm * nIm) / (dRe * dRe + dIm * dIm));
  }
  return db;
}

function settingsEqual(a: CutSettings, b: CutSettings) {
  return (
    a.frequency === b.frequency &&
    a.resonance === b.resonance &&
    a.slope === b.slope
  );
}

// Each stage's filter memory for each channel, run with the latest
// settings' `kind` coefficients. Uses transposed direct form II in
// doubles. Subclasses may set up the memory from the first frame processed
// in `start`.
export class CutFilter {
  private hasSettings = false;
  private readonly settings: CutSettings = {
    frequency: 0,
    resonance: 0,
    slope: DEFAULT_CUT_SLOPE,
  };
  private readonly kind: CutKind;
  // Room for both stages, rewritten in place; the first `stageCount` run.
  protected readonly stages: readonly BiquadCoefficients[] = [0, 1].map(
    emptyCoefficients,
  );
  protected stageCount = 0;
  // Per channel: z1 and z2 of each stage in turn.
  protected readonly state: Float64Array[];
  private started = false;

  readonly sampleRate: number;

  constructor(sampleRate: number, channels: number, kind: CutKind) {
    this.sampleRate = sampleRate;
    this.kind = kind;
    this.state = Array.from({ length: channels }, () => new Float64Array(4));
  }

  // Uses `settings` from the next frame processed on. The slope is fixed
  // for the filter's life: the host crossfades to a fresh one to change it.
  setSettings(settings: CutSettings) {
    if (this.hasSettings && settingsEqual(this.settings, settings)) {
      return;
    }
    this.hasSettings = true;
    this.settings.frequency = settings.frequency;
    this.settings.resonance = settings.resonance;
    this.settings.slope = settings.slope;
    this.stageCount = writeCutStages(
      this.stages,
      this.kind,
      settings,
      this.sampleRate,
    );
  }

  // Back to its constructed state: no settings and silent memory.
  reset() {
    this.hasSettings = false;
    this.stageCount = 0;
    for (let channel = 0; channel < this.state.length; channel++) {
      this.state[channel].fill(0);
    }
    this.started = false;
  }

  // Called once with the first frame processed since construction or reset.
  protected start(_input: readonly Float32Array[], _start: number) {}

  // Filters frames `start` to `end` of `input` into `output`.
  process(
    input: readonly Float32Array[],
    output: Float32Array[],
    start: number,
    end: number,
  ) {
    if (!this.started && end > start) {
      this.start(input, start);
      this.started = true;
    }
    const stages = this.stages;
    const stageCount = this.stageCount;
    for (let channel = 0; channel < output.length; channel++) {
      const from = input[channel];
      const to = output[channel];
      const z = this.state[channel];
      for (let index = start; index < end; index++) {
        let x = from[index];
        for (let stage = 0; stage < stageCount; stage++) {
          const c = stages[stage];
          const y = c.b0 * x + z[stage * 2];
          z[stage * 2] = c.b1 * x - c.a1 * y + z[stage * 2 + 1];
          z[stage * 2 + 1] = c.b2 * x - c.a2 * y;
          x = y;
        }
        to[index] = x;
      }
    }
  }
}
