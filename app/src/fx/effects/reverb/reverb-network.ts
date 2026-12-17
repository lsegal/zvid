// The Reverb's delay network (see reverb.ts): its pre-delay, early
// reflections, input diffusers and feedback delay lines, and the delays one
// Pre-delay and Size setting makes of them.

// The longest Pre-delay, in milliseconds.
export const PRE_DELAY_MAX_MS = 200;

// How long a Pre-delay or Size change crossfades from the old delays to the
// new ones. Sweeping a delay instead would bend the pitch of everything
// still ringing.
export const SHAPE_FADE_SECONDS = 0.05;

// The network's delay lengths at Size 0 % and 100 %, as a scale of the base
// lengths below: a small room to a large hall.
const SCALE_MIN = 0.25;
export const SCALE_MAX = 1.5;

// The FDN lines' lengths at scale 1, in milliseconds. Mutually prime-ish
// lengths keep their echoes from piling up on the same frames.
export const LINE_MS = [29.7, 37.1, 41.1, 43.7, 50.3, 53.9, 59.3, 63.7];
export const LINES = LINE_MS.length;

// The early reflections at scale 1, after the pre-delay: their delays in
// milliseconds and their gains, one set per side so the reflections arrive
// differently in each ear.
const REFLECTION_MS = [
  [0, 4.3, 11.7, 19.1, 27.9, 36.7, 48.3],
  [0, 5.9, 13.1, 21.7, 30.1, 41.3, 52.9],
];
const REFLECTION_GAINS = [
  [0.5, 0.45, 0.4, 0.33, 0.27, 0.2, 0.14],
  [0.5, 0.45, 0.38, 0.32, 0.26, 0.19, 0.13],
];
export const LONGEST_REFLECTION_MS = Math.max(...REFLECTION_MS.flat());

// The input diffusers per side: Schroeder allpasses of fixed length.
export const DIFFUSER_MS = [
  [4.77, 3.59, 2.53],
  [4.97, 3.71, 2.41],
];
const DIFFUSION = 0.6;

// How loud the reflections and the late tail sound in the wet signal.
export const REFLECTION_LEVEL = 0.6;
export const LATE_LEVEL = 0.35;

// The scale Size applies to every delay in the network.
export function sizeScale(size: number) {
  return SCALE_MIN + (SCALE_MAX - SCALE_MIN) * size;
}

// The gain a line `seconds` long needs per pass for the network to fall
// 60 dB in `decay` seconds.
export function lineGain(seconds: number, decay: number) {
  return 10 ** ((-3 * seconds) / decay);
}

// A ring buffer read at fractional delays.
export class DelayLine {
  private readonly buffer: Float32Array;
  private readonly mask: number;
  private write = 0;

  constructor(frames: number) {
    let size = 1;
    while (size < frames + 4) {
      size *= 2;
    }
    this.buffer = new Float32Array(size);
    this.mask = size - 1;
  }

  // The sample written `delay` frames before the next write, linearly
  // interpolated; `delay` is at least 1.
  read(delay: number) {
    const whole = Math.floor(delay);
    const fraction = delay - whole;
    const newer = this.buffer[(this.write - whole) & this.mask];
    const older = this.buffer[(this.write - whole - 1) & this.mask];
    return newer + (older - newer) * fraction;
  }

  push(value: number) {
    this.buffer[this.write] = value;
    this.write = (this.write + 1) & this.mask;
  }

  clear() {
    this.buffer.fill(0);
    this.write = 0;
  }
}

export class Allpass {
  private readonly line: DelayLine;
  private readonly frames: number;

  constructor(frames: number) {
    this.frames = frames;
    this.line = new DelayLine(frames);
  }

  process(input: number) {
    const delayed = this.line.read(this.frames);
    const inner = input + DIFFUSION * delayed;
    this.line.push(inner);
    return delayed - DIFFUSION * inner;
  }

  clear() {
    this.line.clear();
  }
}

// The delays one Pre-delay and Size setting makes. The reverb keeps a few
// and sets them again for each new setting, so a change allocates nothing.
export class Shape {
  preDelayMs = Number.NaN;
  size = Number.NaN;
  // The pre-delay in frames, read after that frame's push.
  preDelay = 0;
  // Each early reflection's delay per side, in frames, pre-delay included.
  readonly reflections = REFLECTION_MS.map(
    (side) => new Float64Array(side.length),
  );
  // Each FDN line's length in whole frames: interpolating inside the loop
  // would low-pass every pass and shorten the decay.
  readonly lengths = new Float64Array(LINES);
  // Each line's gain per pass for the latest Decay.
  readonly gains = new Float64Array(LINES);
  private decay = Number.NaN;

  set(preDelayMs: number, size: number, sampleRate: number) {
    this.preDelayMs = preDelayMs;
    this.size = size;
    this.decay = Number.NaN;
    const scale = sizeScale(size);
    // The newest sample sits one frame back after the push.
    this.preDelay = 1 + (preDelayMs / 1000) * sampleRate;
    for (let side = 0; side < REFLECTION_MS.length; side++) {
      const delays = this.reflections[side];
      for (let tap = 0; tap < delays.length; tap++) {
        delays[tap] =
          this.preDelay +
          (REFLECTION_MS[side][tap] / 1000) * scale * sampleRate;
      }
    }
    for (let line = 0; line < LINES; line++) {
      this.lengths[line] = Math.max(
        1,
        Math.round((LINE_MS[line] / 1000) * scale * sampleRate),
      );
    }
  }

  updateGains(decay: number, sampleRate: number) {
    if (decay !== this.decay) {
      for (let line = 0; line < LINES; line++) {
        this.gains[line] = lineGain(this.lengths[line] / sampleRate, decay);
      }
      this.decay = decay;
    }
  }
}

export function reflectionSum(
  line: DelayLine,
  delays: Float64Array,
  side: number,
) {
  const gains = REFLECTION_GAINS[side];
  let sum = 0;
  for (let tap = 0; tap < delays.length; tap++) {
    sum += gains[tap] * line.read(delays[tap]);
  }
  return sum;
}
