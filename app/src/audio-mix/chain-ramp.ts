// The audio chain's building blocks (see chain.ts): its timing constants,
// ramped values and the buffer arithmetic its stages run every block. All
// of it runs in the audio thread, so nothing here allocates per block.
import { copyFrames } from "./processor.ts";

// Frames per block: the Web Audio render quantum, which offline renders use
// too, so both hosts split the timeline into the same blocks.
export const BLOCK_FRAMES = 128;
export const PARAMETER_RAMP_SECONDS = 0.015;
export const SWITCH_CROSSFADE_SECONDS = 0.008;
// A swung knob's value is worked out through its taper this many frames
// apart and interpolated in between, rather than at every frame.
export const SWING_STEP_FRAMES = 16;

// A value that moves linearly to its target over a number of frames.
export class Ramp {
  value: number;
  target: number;
  private step = 0;
  private remaining = 0;
  private readonly buffer: Float32Array;
  private filledWith = Number.NaN;

  constructor(value: number, maxFrames: number) {
    this.value = value;
    this.target = value;
    this.buffer = new Float32Array(maxFrames);
  }

  get changing() {
    return this.remaining > 0;
  }

  // Moves to `target` over `frames` frames, or at once when `frames` is 0.
  set(target: number, frames: number) {
    if (target === this.target) {
      return;
    }
    this.target = target;
    if (frames <= 0) {
      this.jump(target);
      return;
    }
    this.remaining = frames;
    this.step = (target - this.value) / frames;
  }

  jump(target: number) {
    this.value = target;
    this.target = target;
    this.remaining = 0;
  }

  // The values the last fill() gave.
  get values() {
    return this.buffer;
  }

  // The values over the next `frames` frames, advancing the ramp.
  fill(frames: number) {
    if (this.remaining === 0) {
      if (this.filledWith !== this.value) {
        this.buffer.fill(this.value);
        this.filledWith = this.value;
      }
      return this.buffer;
    }
    for (let index = 0; index < frames; index++) {
      if (this.remaining > 0) {
        this.remaining -= 1;
        this.value =
          this.remaining === 0 ? this.target : this.value + this.step;
      }
      this.buffer[index] = this.value;
    }
    this.filledWith = Number.NaN;
    return this.buffer;
  }
}

export function createBuffers(channels: number, frames: number) {
  return Array.from({ length: channels }, () => new Float32Array(frames));
}

function bufferIsSilent(buffer: Float32Array, frames: number) {
  for (let index = 0; index < frames; index++) {
    if (buffer[index] !== 0) {
      return false;
    }
  }
  return true;
}

export function isSilent(buffers: readonly Float32Array[], frames: number) {
  for (let channel = 0; channel < buffers.length; channel++) {
    if (!bufferIsSilent(buffers[channel], frames)) {
      return false;
    }
  }
  return true;
}

export function copyBuffers(
  from: readonly Float32Array[],
  to: Float32Array[],
  frames: number,
) {
  for (let channel = 0; channel < to.length; channel++) {
    copyFrames(from[channel], to[channel], frames);
  }
}

export function clearBuffers(buffers: Float32Array[], frames: number) {
  for (let channel = 0; channel < buffers.length; channel++) {
    buffers[channel].fill(0, 0, frames);
  }
}

// Moves each channel of `out` toward `toward` by `weight` per frame:
// weight 0 keeps `out`, 1 gives `toward`.
export function blendBuffers(
  out: Float32Array[],
  toward: readonly Float32Array[],
  weight: Float32Array,
  frames: number,
) {
  for (let channel = 0; channel < out.length; channel++) {
    const to = out[channel];
    const from = toward[channel];
    for (let index = 0; index < frames; index++) {
      to[index] += (from[index] - to[index]) * weight[index];
    }
  }
}

// Mixes `dry` under `out` by `wet` per frame: wet 1 keeps `out`, 0 gives
// `dry`.
export function mixWetBuffers(
  out: Float32Array[],
  dry: readonly Float32Array[],
  wet: Float32Array,
  frames: number,
) {
  for (let channel = 0; channel < out.length; channel++) {
    const to = out[channel];
    const from = dry[channel];
    for (let index = 0; index < frames; index++) {
      to[index] = from[index] + (to[index] - from[index]) * wet[index];
    }
  }
}

// Multiplies `from` by `gain` per frame into `to`.
export function scaleBuffer(
  from: Float32Array,
  to: Float32Array,
  gain: Float32Array,
  frames: number,
) {
  for (let index = 0; index < frames; index++) {
    to[index] = from[index] * gain[index];
  }
}
