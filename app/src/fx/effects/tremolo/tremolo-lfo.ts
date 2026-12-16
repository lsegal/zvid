// The tempo-synced LFO that Tremolo and Auto Pan share: their parameter keys
// and switch values, the shape lookup, the synced cycle length, and the
// clock that turns timeline time into LFO phase. The phase comes from the
// timeline time, the rate times the time when free-running or the
// bar-aligned position in a note value's cycle when synced, so the preview,
// scrubbing and an export modulate identically.
import type { AudioTempo } from "../../../audio-mix/processor.ts";
import { noteValueSeconds, timelinePhase } from "../../../audio-mix/tempo.ts";

export const SYNC_KEY = "Sync";
export const RATE_KEY = "Rate";
export const NOTE_KEY = "Note";
export const DEPTH_KEY = "Depth";
export const SHAPE_KEY = "Shape";

export const SYNC_OFF = "Off";
export const SYNC_ON = "On";
export const SYNC_OPTIONS = [SYNC_OFF, SYNC_ON] as const;
export const SYNC_DEFAULT = SYNC_ON;

// Hz.
export const RATE_MAX = 20;

export const SHAPE_SINE = "Sine";
export const SHAPE_TRIANGLE = "Triangle";
export const SHAPE_SQUARE = "Square";
export const SHAPE_OPTIONS = [
  SHAPE_SINE,
  SHAPE_TRIANGLE,
  SHAPE_SQUARE,
] as const;
export const SHAPE_DEFAULT = SHAPE_SINE;

export type LfoShape = (typeof SHAPE_OPTIONS)[number];

// A square LFO moves between its levels over this long instead of jumping,
// so its edges do not click.
export const SQUARE_EDGE_SECONDS = 0.005;

// After a live Rate change the LFO keeps its phase, then drifts back into
// step with the timeline over about this long, so playback after the edit
// matches an export again.
export const PHASE_RELOCK_SECONDS = 0.5;

// Below this many cycles the drift back counts as done.
const PHASE_LOCKED = 1e-9;

export function formatRate(hz: number) {
  return `${hz < 1 ? hz.toFixed(2) : hz.toFixed(1)} Hz`;
}

export function lfoShape(value: string): LfoShape {
  return (
    SHAPE_OPTIONS.find(
      (shape) => shape.toLowerCase() === value.trim().toLowerCase(),
    ) ?? SHAPE_DEFAULT
  );
}

// The two waves an LFO is drawn from, each -1 to 1 at phase `cycles`, with
// the triangle crossing zero where the sine does.
export type LfoWaves = {
  sine: (cycles: number) => number;
  triangle: (cycles: number) => number;
};

// The LFO's value, -1 to 1, at phase `cycles` for `shape`, drawn from
// `waves`. A square's edges take `edgeCycles` to cross from one level to the
// other.
export function lfoValue(
  waves: LfoWaves,
  shape: LfoShape,
  cycles: number,
  edgeCycles: number,
) {
  if (shape === SHAPE_SINE) {
    return waves.sine(cycles);
  }
  const wave = waves.triangle(cycles);
  if (shape === SHAPE_TRIANGLE) {
    return wave;
  }
  // The triangle moves 4 per cycle through its zero crossings, so scaling
  // it by 1 / (2 · edge) crosses from -1 to 1 in `edge` cycles.
  const edge = Math.min(0.5, Math.max(edgeCycles, 1e-9));
  return Math.max(-1, Math.min(1, wave / (2 * edge)));
}

// `cycles` less its nearest whole number of cycles, in -0.5..0.5.
function wrapCycles(cycles: number) {
  return cycles - Math.round(cycles);
}

// One block's settings, which each processor fills in again every block.
export type LfoBlock = {
  frames: number;
  sampleRate: number;
  // The timeline second of the block's first frame.
  timeSeconds: number;
  // The synced cycle's length in seconds, or undefined when free-running.
  syncedPeriodSeconds: number | undefined;
  shape: LfoShape;
  // Each number parameter's value at every frame.
  rate: Float32Array;
  depth: Float32Array;
};

// The LFO's phase over a run of blocks. `advance` works out one frame's
// phase into `cycles` and its square edge length into `edgeCycles`.
export class LfoClock {
  cycles = 0;
  edgeCycles = 0;
  // Cycles added to the free-running phase to keep it continuous across a
  // live Rate change; it decays back to 0 over PHASE_RELOCK_SECONDS.
  private phaseOffset = 0;
  private lastRate: number | null = null;

  // Back in step with the timeline, as constructed.
  reset() {
    this.phaseOffset = 0;
    this.lastRate = null;
  }

  // The free-running LFO's phase in cycles at timeline second `seconds`.
  private freePhase(seconds: number, rate: number, relock: number) {
    if (this.lastRate !== null && rate !== this.lastRate) {
      // Keep the phase where it was at this instant under the new rate.
      this.phaseOffset = wrapCycles(
        this.phaseOffset + seconds * (this.lastRate - rate),
      );
    } else if (this.phaseOffset !== 0) {
      this.phaseOffset *= relock;
      if (Math.abs(this.phaseOffset) < PHASE_LOCKED) {
        this.phaseOffset = 0;
      }
    }
    this.lastRate = rate;
    return seconds * rate + this.phaseOffset;
  }

  // Frame `index` of `block`, with `relock` from lfoRelock.
  advance(block: LfoBlock, index: number, relock: number) {
    const { sampleRate, syncedPeriodSeconds } = block;
    const seconds = block.timeSeconds + index / sampleRate;
    let periodSeconds: number;
    if (syncedPeriodSeconds !== undefined) {
      this.cycles = timelinePhase(seconds, syncedPeriodSeconds);
      periodSeconds = syncedPeriodSeconds;
    } else {
      const rate = block.rate[index];
      this.cycles = this.freePhase(seconds, rate, relock);
      periodSeconds = 1 / rate;
    }
    this.edgeCycles = SQUARE_EDGE_SECONDS / periodSeconds;
  }
}

// The per-frame decay of the free-running phase offset at `sampleRate`.
export function lfoRelock(sampleRate: number) {
  return Math.exp(-1 / (PHASE_RELOCK_SECONDS * sampleRate));
}

// The synced cycle's length for note value `note`, or undefined when Sync
// is off. A note that names no length at the tempo uses `noteDefault`.
export function lfoSyncedPeriod(
  sync: string,
  note: string,
  tempo: AudioTempo,
  noteDefault: string,
) {
  if (sync.trim().toLowerCase() !== SYNC_ON.toLowerCase()) {
    return undefined;
  }
  return noteValueSeconds(note, tempo) ?? noteValueSeconds(noteDefault, tempo);
}
