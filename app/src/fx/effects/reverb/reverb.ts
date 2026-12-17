// The Reverb effect: an algorithmic room/hall reverb. The input passes
// through a pre-delay, then feeds a set of early reflections and, through a
// few allpass diffusers, an 8-line feedback delay network (FDN) whose
// lossless Householder matrix recirculates it. Each line's gain sets the
// network's RT60 to Decay at every Size, and a one-pole low-pass in each
// line makes high frequencies die sooner below the Damping frequency.
// Nothing is random, so the preview and an export ring identically.
import { LONGEST_REFLECTION_MS, sizeScale } from "./reverb-network.ts";

export const REVERB_EFFECT_NAME = "Reverb";

export const DECAY_KEY = "Decay";
export const PRE_DELAY_KEY = "Pre-delay";
export const SIZE_KEY = "Size";
export const DAMPING_KEY = "Damping";
export const MIX_KEY = "Mix";

// Seconds, the RT60.
export const DECAY_MIN = 0.2;
export const DECAY_MAX = 10;
export const DECAY_DEFAULT = 2;
// Milliseconds; the maximum is PRE_DELAY_MAX_MS.
export const PRE_DELAY_DEFAULT_MS = 20;
// Hz.
export const DAMPING_MIN = 1000;
export const DAMPING_MAX = 20_000;
export const DAMPING_DEFAULT = 8000;
// Fractions, shown as percentages.
export const SIZE_DEFAULT = 0.5;
export const MIX_DEFAULT = 0.25;

export { type ReverbBlock, ReverbDsp } from "./reverb-dsp.ts";
export {
  lineGain,
  PRE_DELAY_MAX_MS,
  SHAPE_FADE_SECONDS,
  sizeScale,
} from "./reverb-network.ts";

export function formatDecay(seconds: number) {
  return `${seconds < 10 ? seconds.toFixed(2) : seconds.toFixed(1)} s`;
}

export function formatPreDelay(ms: number) {
  return `${Math.round(ms)} ms`;
}

// "1.00 kHz", "8.00 kHz", "20.0 kHz".
export function formatDamping(hz: number) {
  const khz = hz / 1000;
  return `${khz.toFixed(khz < 10 ? 2 : 1)} kHz`;
}

// How long the reverb keeps sounding once its input falls silent: the
// pre-delay and the last early reflection, then Decay to fall 60 dB.
export function reverbTailSeconds(
  decay: number,
  preDelayMs: number,
  size: number,
) {
  return decay + (preDelayMs + LONGEST_REFLECTION_MS * sizeScale(size)) / 1000;
}
