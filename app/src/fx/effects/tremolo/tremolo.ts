// The Tremolo effect: rhythmic volume modulation. An LFO sets the gain,
// 1 − Depth · (1 − lfo) / 2, so the sound swings between full level and
// 1 − Depth once a cycle. The LFO phase comes from the timeline time, the
// rate times the time when free-running or the bar-aligned position in a
// note value's cycle when synced, so the preview, scrubbing and an export
// modulate identically (see tremolo-lfo.ts).
import type { AudioTempo } from "../../../audio-mix/processor.ts";
import { NOTE_VALUES, noteValueOption } from "../../../audio-mix/tempo.ts";
import {
  type LfoBlock,
  LfoClock,
  type LfoShape,
  lfoRelock,
  lfoShape,
  lfoSyncedPeriod,
  lfoValue,
} from "./tremolo-lfo.ts";

export {
  DEPTH_KEY,
  formatRate,
  NOTE_KEY,
  PHASE_RELOCK_SECONDS,
  RATE_KEY,
  RATE_MAX,
  SHAPE_DEFAULT,
  SHAPE_KEY,
  SHAPE_OPTIONS,
  SHAPE_SINE,
  SHAPE_SQUARE,
  SHAPE_TRIANGLE,
  SQUARE_EDGE_SECONDS,
  SYNC_DEFAULT,
  SYNC_KEY,
  SYNC_OFF,
  SYNC_ON,
  SYNC_OPTIONS,
} from "./tremolo-lfo.ts";

export const TREMOLO_EFFECT_NAME = "Tremolo";

// Hz.
export const RATE_MIN = 0.1;
export const RATE_DEFAULT = 5;

// 1/32 up to one bar, each straight, dotted and triplet.
export const NOTE_OPTIONS: readonly string[] = NOTE_VALUES.slice(
  0,
  NOTE_VALUES.indexOf("1 bar") + 1,
).flatMap((value) => [
  noteValueOption(value),
  noteValueOption(value, "dotted"),
  noteValueOption(value, "triplet"),
]);
export const NOTE_DEFAULT = "1/8";

// A fraction, shown as a percentage.
export const DEPTH_DEFAULT = 0.5;

export type TremoloShape = LfoShape;

export const tremoloShape: (value: string) => TremoloShape = lfoShape;

// The waves in phase with cos(2π cycles): 1 at the cycle's start, -1
// halfway through.
const TREMOLO_WAVES = {
  sine: (cycles: number) => Math.cos(2 * Math.PI * cycles),
  triangle: (cycles: number) =>
    4 * Math.abs(cycles - Math.floor(cycles) - 0.5) - 1,
};

// The LFO's value, -1 to 1, at phase `cycles`: 1 (full level) at each
// cycle's start, so the loudest point falls on the beat when synced. A
// square's edges take `edgeCycles` to cross from one level to the other.
export function tremoloLfo(
  shape: TremoloShape,
  cycles: number,
  edgeCycles = 0,
) {
  return lfoValue(TREMOLO_WAVES, shape, cycles, edgeCycles);
}

// The gain for LFO value `lfo` at `depth`: 1 at the LFO's top, 1 − depth at
// its bottom.
export function tremoloGain(depth: number, lfo: number) {
  return 1 - (depth * (1 - lfo)) / 2;
}

// One block's settings, which each processor fills in again every block.
export type TremoloBlock = LfoBlock;

export class TremoloDsp {
  readonly channels: number;
  private readonly clock = new LfoClock();

  constructor(channels: number) {
    this.channels = channels;
  }

  // Back in step with the timeline, as constructed.
  reset() {
    this.clock.reset();
  }

  process(
    input: readonly Float32Array[],
    output: Float32Array[],
    block: TremoloBlock,
  ) {
    const relock = lfoRelock(block.sampleRate);
    const clock = this.clock;
    for (let index = 0; index < block.frames; index++) {
      clock.advance(block, index, relock);
      const gain = tremoloGain(
        block.depth[index],
        tremoloLfo(block.shape, clock.cycles, clock.edgeCycles),
      );
      for (let channel = 0; channel < this.channels; channel++) {
        output[channel][index] = input[channel][index] * gain;
      }
    }
  }
}

// The synced cycle's length for note value `note`, or undefined when Sync
// is off. A note that names no length at the tempo uses the default.
export function tremoloSyncedPeriod(
  sync: string,
  note: string,
  tempo: AudioTempo,
) {
  return lfoSyncedPeriod(sync, note, tempo, NOTE_DEFAULT);
}
