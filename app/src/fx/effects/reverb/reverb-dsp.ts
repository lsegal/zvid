// The Reverb's DSP (see reverb.ts): per side, a pre-delay feeding the early
// reflections and the input diffusers, then the feedback delay network.
// A Pre-delay or Size change crossfades from the old delays to the new.
import {
  Allpass,
  DelayLine,
  DIFFUSER_MS,
  LATE_LEVEL,
  LINE_MS,
  LINES,
  LONGEST_REFLECTION_MS,
  PRE_DELAY_MAX_MS,
  REFLECTION_LEVEL,
  reflectionSum,
  SCALE_MAX,
  SHAPE_FADE_SECONDS,
  Shape,
} from "./reverb-network.ts";

// One block's settings, which each processor fills in again every block.
export type ReverbBlock = {
  frames: number;
  sampleRate: number;
  // Decay, Damping and Mix at every frame, as the chain ramps them.
  decay: Float32Array;
  damping: Float32Array;
  mix: Float32Array;
  // Pre-delay and Size as stored: they move the network's delays, which
  // the reverb crossfades rather than sweeps.
  preDelayMs: number;
  size: number;
};

export class ReverbDsp {
  readonly channels: number;
  private readonly sampleRate: number;
  // Per side: the pre-delay line, which the reflections also read.
  private readonly preDelays: DelayLine[];
  private readonly diffusers: Allpass[][];
  private readonly lines: DelayLine[];
  // Each FDN line's damping filter state, which is also its output.
  private readonly damped = new Float64Array(LINES);
  private lastDamping = Number.NaN;
  private dampingCoefficient = 0;
  // The delays in use and, while fading to it, the next; a change that
  // arrives mid-fade waits in `pending`. All three come from `shapes`.
  private readonly shapes = [new Shape(), new Shape(), new Shape()];
  private shape: Shape | null = null;
  private next: Shape | null = null;
  private pending: Shape | null = null;
  // The share of `next` this frame.
  private fade = 0;
  private readonly wet = [0, 0];
  private readonly diffused = [0, 0];

  constructor(sampleRate: number, channels: number) {
    this.sampleRate = sampleRate;
    this.channels = channels;
    const preDelayFrames = Math.ceil(
      ((PRE_DELAY_MAX_MS + LONGEST_REFLECTION_MS * SCALE_MAX) / 1000) *
        sampleRate,
    );
    this.preDelays = [0, 1].map(() => new DelayLine(preDelayFrames));
    this.diffusers = DIFFUSER_MS.map((side) =>
      side.map(
        (ms) => new Allpass(Math.max(1, Math.round((ms / 1000) * sampleRate))),
      ),
    );
    this.lines = LINE_MS.map(
      (ms) => new DelayLine(Math.ceil((ms / 1000) * SCALE_MAX * sampleRate)),
    );
  }

  private retarget(preDelayMs: number, size: number) {
    const latest = this.pending ?? this.next ?? this.shape;
    if (latest?.preDelayMs === preDelayMs && latest.size === size) {
      return;
    }
    // A waiting change is replaced; otherwise one of the three is free.
    let shape = this.pending;
    for (let at = 0; !shape; at++) {
      const candidate = this.shapes[at];
      if (candidate !== this.shape && candidate !== this.next) {
        shape = candidate;
      }
    }
    shape.set(preDelayMs, size, this.sampleRate);
    if (this.shape) {
      this.pending = shape;
    } else {
      this.shape = shape;
    }
  }

  // Back to silence, as constructed.
  reset() {
    for (let side = 0; side < 2; side++) {
      this.preDelays[side].clear();
      for (const diffuser of this.diffusers[side]) {
        diffuser.clear();
      }
    }
    for (const line of this.lines) {
      line.clear();
    }
    this.damped.fill(0);
    this.lastDamping = Number.NaN;
    this.dampingCoefficient = 0;
    this.shape = null;
    this.next = null;
    this.pending = null;
    this.fade = 0;
    this.wet[0] = 0;
    this.wet[1] = 0;
    this.diffused[0] = 0;
    this.diffused[1] = 0;
  }

  process(
    input: readonly Float32Array[],
    output: Float32Array[],
    block: ReverbBlock,
  ) {
    const { frames, sampleRate } = block;
    this.retarget(block.preDelayMs, block.size);
    const channels = this.channels;
    const right = channels > 1 ? 1 : 0;
    const wet = this.wet;
    const fadeStep = 1 / (SHAPE_FADE_SECONDS * sampleRate);
    for (let index = 0; index < frames; index++) {
      this.beginFrame(block.decay[index], block.damping[index], sampleRate);
      this.early(0, input[0][index]);
      this.early(1, input[right][index]);
      this.late();
      this.advanceFade(fadeStep);

      const mix = block.mix[index];
      for (let channel = 0; channel < channels; channel++) {
        const wetSample =
          channels === 1 ? (wet[0] + wet[1]) / 2 : wet[channel & 1];
        output[channel][index] =
          input[channel][index] * (1 - mix) + wetSample * mix;
      }
    }
  }

  // Starts a pending change fading in, and sets the delays' gains for
  // `decay` and the damping filters for `damping`.
  private beginFrame(decay: number, damping: number, sampleRate: number) {
    if (!this.next && this.pending) {
      this.next = this.pending;
      this.pending = null;
      this.fade = 0;
    }
    (this.shape as Shape).updateGains(decay, sampleRate);
    this.next?.updateGains(decay, sampleRate);
    if (damping !== this.lastDamping) {
      this.dampingCoefficient = Math.exp((-2 * Math.PI * damping) / sampleRate);
      this.lastDamping = damping;
    }
  }

  // Pushes `sample` into `side`'s pre-delay, sets that side's wet signal to
  // its early reflections, and diffuses the pre-delayed input for the
  // network.
  private early(side: number, sample: number) {
    const from = this.shape as Shape;
    const to = this.next;
    const fade = this.fade;
    const line = this.preDelays[side];
    line.push(sample);
    let reflections = reflectionSum(line, from.reflections[side], side);
    let delayed = line.read(from.preDelay);
    if (to) {
      const next = reflectionSum(line, to.reflections[side], side);
      reflections += (next - reflections) * fade;
      delayed += (line.read(to.preDelay) - delayed) * fade;
    }
    this.wet[side] = reflections * REFLECTION_LEVEL;
    for (const diffuser of this.diffusers[side]) {
      delayed = diffuser.process(delayed);
    }
    this.diffused[side] = delayed;
  }

  // Runs the network a frame, adding its late tail to the wet signal.
  private late() {
    const from = this.shape as Shape;
    const to = this.next;
    const fade = this.fade;
    const lines = this.lines;
    const damped = this.damped;
    // Each line's output, scaled for the decay and damped.
    const coefficient = this.dampingCoefficient;
    let sum = 0;
    for (let line = 0; line < LINES; line++) {
      let delayed = lines[line].read(from.lengths[line]) * from.gains[line];
      if (to) {
        const next = lines[line].read(to.lengths[line]) * to.gains[line];
        delayed += (next - delayed) * fade;
      }
      damped[line] = delayed + coefficient * (damped[line] - delayed);
      sum += damped[line];
    }
    // Householder feedback, with the left side feeding the even lines and
    // the right the odd ones; the same split taps the output.
    const reflect = (2 / LINES) * sum;
    let lateLeft = 0;
    let lateRight = 0;
    for (let line = 0; line < LINES; line++) {
      lines[line].push(damped[line] - reflect + this.diffused[line & 1]);
      const sign = line & 2 ? -1 : 1;
      if (line & 1) {
        lateRight += sign * damped[line];
      } else {
        lateLeft += sign * damped[line];
      }
    }
    this.wet[0] += lateLeft * LATE_LEVEL;
    this.wet[1] += lateRight * LATE_LEVEL;
  }

  // Moves a crossfade on a frame, finishing it once the next delays are
  // all that sound.
  private advanceFade(fadeStep: number) {
    if (!this.next) {
      return;
    }
    this.fade += fadeStep;
    if (this.fade >= 1) {
      this.shape = this.next;
      this.next = null;
      this.fade = 0;
    }
  }
}
