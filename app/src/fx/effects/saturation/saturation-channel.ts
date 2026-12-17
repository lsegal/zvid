// One Saturation channel's filter histories and curve state: it upsamples
// a driven frame, shapes it, low-passes it at Tone and decimates it back.
import {
  type SaturationType,
  shapeHard,
  shapeSoft,
  shapeTape,
  shapeTube,
} from "./saturation.ts";
import {
  KERNEL,
  OVERSAMPLING,
  PHASE_TAPS,
  PHASES,
  SATURATION_LATENCY_FRAMES,
  TAPS,
  type ToneFilter,
} from "./saturation-filters.ts";

// Tape's curve follows its input this much of an oversampled frame late, so
// a rising wave takes a lower path than a falling one: a mild hysteresis.
const TAPE_HYSTERESIS = 0.3;

const SHAPES: Readonly<Record<SaturationType, (x: number) => number>> = {
  Soft: shapeSoft,
  Hard: shapeHard,
  Tape: shapeTape,
  Tube: shapeTube,
};

// One channel's filter histories and curve state.
export class SaturationChannel {
  // Recent driven input frames, written twice so a phase reads them
  // contiguously from `upAt`.
  private readonly up = new Float64Array(2 * PHASE_TAPS);
  private upAt = 0;
  // Recent oversampled frames, likewise.
  private readonly down = new Float64Array(2 * TAPS);
  private downAt = 0;
  private readonly dry = new Float32Array(SATURATION_LATENCY_FRAMES);
  private dryAt = 0;
  private tapeLast = 0;
  // The Tone filter's two integrators.
  private low1 = 0;
  private low2 = 0;
  private dcIn = 0;
  private dcOut = 0;

  // Fills the histories as if the input had held at `sample` (driven to
  // `driven`), so a fresh processor, such as the one a Type change fades
  // to, starts from the signal rather than stepping up from silence.
  prime(sample: number, driven: number, shape: SaturationType) {
    const shaped = SHAPES[shape](driven);
    this.up.fill(driven);
    this.down.fill(shaped);
    this.dry.fill(sample);
    this.tapeLast = driven;
    this.low1 = 0;
    this.low2 = shaped;
    this.dcIn = shaped;
    this.dcOut = 0;
  }

  // Back to its constructed state: silent histories.
  reset() {
    this.up.fill(0);
    this.upAt = 0;
    this.down.fill(0);
    this.downAt = 0;
    this.dry.fill(0);
    this.dryAt = 0;
    this.tapeLast = 0;
    this.low1 = 0;
    this.low2 = 0;
    this.dcIn = 0;
    this.dcOut = 0;
  }

  // The input SATURATION_LATENCY_FRAMES frames ago, as `sample` goes in.
  delayDry(sample: number) {
    const delayed = this.dry[this.dryAt];
    this.dry[this.dryAt] = sample;
    this.dryAt = (this.dryAt + 1) % this.dry.length;
    return delayed;
  }

  // The shaped and filtered signal for one driven input frame, at the
  // host's rate.
  process(driven: number, shape: SaturationType, tone: ToneFilter) {
    this.upAt = (this.upAt + PHASE_TAPS - 1) % PHASE_TAPS;
    this.up[this.upAt] = driven;
    this.up[this.upAt + PHASE_TAPS] = driven;
    const curve = SHAPES[shape];
    let decimated = 0;
    for (let phase = 0; phase < OVERSAMPLING; phase++) {
      const taps = PHASES[phase];
      let sample = 0;
      for (let index = 0; index < PHASE_TAPS; index++) {
        sample += taps[index] * this.up[this.upAt + index];
      }
      if (shape === "Tape") {
        const lagged = sample - TAPE_HYSTERESIS * (sample - this.tapeLast);
        this.tapeLast = sample;
        sample = lagged;
      }
      sample = this.lowPass(curve(sample), tone);
      this.downAt = (this.downAt + TAPS - 1) % TAPS;
      this.down[this.downAt] = sample;
      this.down[this.downAt + TAPS] = sample;
      // Decimates on the frame's first oversampled frame, so the stage's
      // delay is a whole number of the host's frames.
      if (phase === 0) {
        for (let index = 0; index < TAPS; index++) {
          decimated += KERNEL[index] * this.down[this.downAt + index];
        }
      }
    }
    if (shape === "Tape" || shape === "Tube") {
      const blocked = decimated - this.dcIn + tone.dcPole * this.dcOut;
      this.dcIn = decimated;
      this.dcOut = blocked;
      return blocked;
    }
    return decimated;
  }

  // A two-pole Butterworth low-pass, as a trapezoidal state-variable
  // filter, which stays smooth while its cutoff moves.
  private lowPass(sample: number, tone: ToneFilter) {
    const v3 = sample - this.low2;
    const v1 = tone.a1 * this.low1 + tone.a2 * v3;
    const v2 = this.low2 + tone.a2 * this.low1 + tone.a3 * v3;
    this.low1 = 2 * v1 - this.low1;
    this.low2 = 2 * v2 - this.low2;
    return v2;
  }
}
