// The analyser AudioBandTracker reads and its offline twin: an
// AnalyserNode set up for the bands, and Spectrum, which measures the same
// decibels from samples.

export const FFT_SIZE = 1024;
// AnalyserNode defaults, reproduced offline so export matches the preview.
export const MIN_DECIBELS = -100;
export const MAX_DECIBELS = -30;

// An analyser set up the way LiveAudioBands measures it, and OfflineAudioBands
// reproduces: no temporal smoothing, the default decibel range.
export function createBandAnalyser(context: BaseAudioContext) {
  const analyser = context.createAnalyser();
  analyser.fftSize = FFT_SIZE;
  analyser.smoothingTimeConstant = 0;
  analyser.minDecibels = MIN_DECIBELS;
  analyser.maxDecibels = MAX_DECIBELS;
  return analyser;
}

// The spectrum an analyser set up by createBandAnalyser reads, measured
// from samples: what AnalyserNode.getFloatFrequencyData gives with no
// temporal smoothing.
export class Spectrum {
  private readonly window = new Float32Array(FFT_SIZE);
  private readonly real = new Float64Array(FFT_SIZE);
  private readonly imaginary = new Float64Array(FFT_SIZE);
  readonly decibels = new Float32Array(FFT_SIZE / 2);

  constructor() {
    for (let index = 0; index < FFT_SIZE; index++) {
      const phase = (2 * Math.PI * index) / FFT_SIZE;
      this.window[index] =
        0.42 - 0.5 * Math.cos(phase) + 0.08 * Math.cos(2 * phase);
    }
  }

  // The decibels of the FFT_SIZE samples `sample(0)` to
  // `sample(FFT_SIZE - 1)`, oldest first: Blackman window, then FFT scaled
  // by 1/N.
  measure(sample: (index: number) => number) {
    for (let index = 0; index < FFT_SIZE; index++) {
      this.real[index] = sample(index) * this.window[index];
      this.imaginary[index] = 0;
    }
    return this.transform();
  }

  // The decibels of the FFT_SIZE samples of the ring buffer `ring` from index
  // `start` on, wrapping: what measure gives, without a call per sample.
  measureRing(ring: Float32Array, start: number) {
    const length = ring.length;
    for (let index = 0; index < FFT_SIZE; index++) {
      this.real[index] = ring[(start + index) % length] * this.window[index];
      this.imaginary[index] = 0;
    }
    return this.transform();
  }

  private transform() {
    fft(this.real, this.imaginary);
    for (let index = 0; index < this.decibels.length; index++) {
      const magnitude =
        Math.hypot(this.real[index], this.imaginary[index]) / FFT_SIZE;
      this.decibels[index] = 20 * Math.log10(magnitude);
    }

    return this.decibels;
  }
}

// The samples Spectrum measures at once.
export const SPECTRUM_SIZE = FFT_SIZE;

// In-place iterative radix-2 FFT; `real.length` must be a power of two.
function fft(real: Float64Array, imaginary: Float64Array) {
  const size = real.length;
  for (let index = 1, swap = 0; index < size; index++) {
    let bit = size >> 1;
    for (; swap & bit; bit >>= 1) {
      swap ^= bit;
    }
    swap ^= bit;
    if (index < swap) {
      const swappedReal = real[index];
      real[index] = real[swap];
      real[swap] = swappedReal;
      const swappedImaginary = imaginary[index];
      imaginary[index] = imaginary[swap];
      imaginary[swap] = swappedImaginary;
    }
  }

  for (let length = 2; length <= size; length <<= 1) {
    const angle = (-2 * Math.PI) / length;
    const stepReal = Math.cos(angle);
    const stepImaginary = Math.sin(angle);
    for (let offset = 0; offset < size; offset += length) {
      let twiddleReal = 1;
      let twiddleImaginary = 0;
      for (let index = 0; index < length / 2; index++) {
        const even = offset + index;
        const odd = even + length / 2;
        const oddReal =
          real[odd] * twiddleReal - imaginary[odd] * twiddleImaginary;
        const oddImaginary =
          real[odd] * twiddleImaginary + imaginary[odd] * twiddleReal;
        real[odd] = real[even] - oddReal;
        imaginary[odd] = imaginary[even] - oddImaginary;
        real[even] += oddReal;
        imaginary[even] += oddImaginary;
        const nextReal =
          twiddleReal * stepReal - twiddleImaginary * stepImaginary;
        twiddleImaginary =
          twiddleReal * stepImaginary + twiddleImaginary * stepReal;
        twiddleReal = nextReal;
      }
    }
  }
}
