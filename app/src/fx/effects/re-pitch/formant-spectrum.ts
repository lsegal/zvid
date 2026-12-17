// The spectral pieces of Re-Pitch's Formants algorithm: the frame's peaks,
// each peak's region, and the spectral envelope (the log spectrum smoothed
// by keeping only its first cepstral coefficients).
import type { Fft } from "./fft.ts";

// The smallest magnitude the envelope works with, so silent bins neither
// divide by zero nor take the log of it.
const FLOOR = 1e-9;
// The envelope follows nothing quieter than this share of the frame's
// loudest bin (−60 dB), so the deep floor around a lone tone does not turn
// into a steep envelope.
const ENVELOPE_RANGE = 1e-3;
// How far keeping the envelope may scale a bin (24 dB), and so how far the
// frame may be scaled back to restore its power.
const MAX_CORRECTION = 16;
// The quefrency below which the cepstrum is kept as envelope: 1.5 ms, under
// the pitch period of voices and most instruments.
const ENVELOPE_SECONDS = 0.0015;

export function wrapPhase(phase: number) {
  return phase - 2 * Math.PI * Math.round(phase / (2 * Math.PI));
}

// A correction to a bin's level held to MAX_CORRECTION either way.
export function clampCorrection(correction: number) {
  return Math.min(MAX_CORRECTION, Math.max(1 / MAX_CORRECTION, correction));
}

// Writes the bins below `half` louder than the bin before them and at
// least as loud as the one after into `peaks`, and returns how many.
export function findPeaks(
  magnitude: Float64Array,
  half: number,
  peaks: Int32Array,
) {
  let peakCount = 0;
  for (let bin = 1; bin < half; bin++) {
    if (
      magnitude[bin] > magnitude[bin - 1] &&
      magnitude[bin] >= magnitude[bin + 1]
    ) {
      peaks[peakCount++] = bin;
    }
  }
  return peakCount;
}

// The last bin of the region of the peak `index` of `peakCount`: the
// quietest bin before the next peak, or `half` for the last one.
export function regionEnd(
  magnitude: Float64Array,
  peaks: Int32Array,
  index: number,
  peakCount: number,
) {
  if (index + 1 >= peakCount) {
    return magnitude.length - 1;
  }
  const peak = peaks[index];
  let end = peak;
  for (let bin = peak + 1; bin < peaks[index + 1]; bin++) {
    if (magnitude[bin] < magnitude[end]) {
      end = bin;
    }
  }
  return end;
}

export class SpectralEnvelope {
  // The envelope's magnitude at each bin, from the last find().
  readonly values: Float64Array;
  private readonly frameSize: number;
  private readonly lifter: number;
  private readonly fft: Fft;
  // Scratch.
  private readonly envelopeReal: Float64Array;
  private readonly envelopeImaginary: Float64Array;

  constructor(sampleRate: number, frameSize: number, fft: Fft) {
    this.frameSize = frameSize;
    this.lifter = Math.min(
      frameSize / 4,
      Math.max(4, Math.round(sampleRate * ENVELOPE_SECONDS)),
    );
    this.fft = fft;
    this.values = new Float64Array(frameSize / 2 + 1);
    this.envelopeReal = new Float64Array(frameSize);
    this.envelopeImaginary = new Float64Array(frameSize);
  }

  // Smooths the frame's log magnitudes into its spectral envelope, keeping
  // its cepstrum's first `lifter` coefficients.
  find(magnitude: Float64Array) {
    const frameSize = this.frameSize;
    const lifter = this.lifter;
    const envelopeReal = this.envelopeReal;
    const envelopeImaginary = this.envelopeImaginary;
    const half = frameSize / 2;
    let loudest = 0;
    for (let bin = 0; bin <= half; bin++) {
      loudest = Math.max(loudest, magnitude[bin]);
    }
    const floor = Math.max(FLOOR, loudest * ENVELOPE_RANGE);
    for (let bin = 0; bin <= half; bin++) {
      const log = Math.log(Math.max(floor, magnitude[bin]));
      envelopeReal[bin] = log;
      if (bin > 0 && bin < half) {
        envelopeReal[frameSize - bin] = log;
      }
    }
    envelopeImaginary.fill(0);
    this.fft.inverse(envelopeReal, envelopeImaginary);
    envelopeReal.fill(0, lifter + 1, frameSize - lifter);
    envelopeImaginary.fill(0);
    this.fft.forward(envelopeReal, envelopeImaginary);
    for (let bin = 0; bin <= half; bin++) {
      this.values[bin] = Math.max(FLOOR, Math.exp(envelopeReal[bin]));
    }
  }
}
