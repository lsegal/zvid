// Saturation's filters: the linear-phase oversampling low-pass, split into
// one polyphase branch per oversampled frame, and the Tone filter's
// coefficients.

export const OVERSAMPLING = 4;
// Taps of the anti-imaging and anti-aliasing filter, at the oversampled
// rate. Upsampling and decimation each delay by half of it less one.
export const TAPS = 97;
// Frames the stage's output lags its input, at the host's rate.
export const SATURATION_LATENCY_FRAMES = (TAPS - 1) / OVERSAMPLING;
// The filter's cutoff as a fraction of the host's Nyquist frequency: it
// passes the audible band and stops what would fold back into it.
const CUTOFF = 0.9;
// The Kaiser window's shape, for about 70 dB of stopband attenuation.
const KAISER_BETA = 7;
// The asymmetric curves add DC, which a high-pass this low removes.
const DC_BLOCK_HZ = 5;

// Zeroth-order modified Bessel function of the first kind, for the window.
function besselI0(x: number) {
  let sum = 1;
  let term = 1;
  for (let k = 1; k < 32; k++) {
    term *= (x / (2 * k)) ** 2;
    sum += term;
  }
  return sum;
}

// A Kaiser-windowed sinc low-pass at the oversampled rate, summing to 1.
function designFilter() {
  const kernel = new Float64Array(TAPS);
  const middle = (TAPS - 1) / 2;
  const cutoff = (0.5 * CUTOFF) / OVERSAMPLING;
  let sum = 0;
  for (let n = 0; n < TAPS; n++) {
    const t = n - middle;
    const sinc =
      t === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * t) / (Math.PI * t);
    const ratio = t / middle;
    const window =
      besselI0(KAISER_BETA * Math.sqrt(1 - ratio * ratio)) /
      besselI0(KAISER_BETA);
    kernel[n] = sinc * window;
    sum += kernel[n];
  }
  for (let n = 0; n < TAPS; n++) {
    kernel[n] /= sum;
  }
  return kernel;
}

export const KERNEL = designFilter();
// The kernel split into one phase per oversampled frame, each scaled by
// the oversampling factor to make up for the zeros upsampling inserts.
export const PHASE_TAPS = Math.ceil(TAPS / OVERSAMPLING);
export const PHASES = Array.from({ length: OVERSAMPLING }, (_, phase) => {
  const taps = new Float64Array(PHASE_TAPS);
  for (let index = 0; index < PHASE_TAPS; index++) {
    const tap = phase + index * OVERSAMPLING;
    taps[index] = tap < TAPS ? KERNEL[tap] * OVERSAMPLING : 0;
  }
  return taps;
});

// The Tone filter's coefficients, at the oversampled rate.
export class ToneFilter {
  a1 = 0;
  a2 = 0;
  a3 = 0;
  readonly dcPole: number;
  private hz = Number.NaN;
  private readonly oversampledRate: number;

  constructor(sampleRate: number) {
    this.oversampledRate = sampleRate * OVERSAMPLING;
    this.dcPole = 1 - (2 * Math.PI * DC_BLOCK_HZ) / sampleRate;
  }

  // Back to its constructed state, so the next set() recomputes.
  reset() {
    this.a1 = 0;
    this.a2 = 0;
    this.a3 = 0;
    this.hz = Number.NaN;
  }

  set(hz: number) {
    if (hz === this.hz) {
      return;
    }
    this.hz = hz;
    const g = Math.tan(
      (Math.PI * Math.min(hz, 0.45 * this.oversampledRate)) /
        this.oversampledRate,
    );
    const k = Math.SQRT2;
    this.a1 = 1 / (1 + g * (g + k));
    this.a2 = g * this.a1;
    this.a3 = g * this.a2;
  }
}
