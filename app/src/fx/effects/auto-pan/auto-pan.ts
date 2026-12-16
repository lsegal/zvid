// The Auto Pan effect: an equal-power pan whose position an LFO sweeps
// between left and right. The LFO phase comes from the timeline time, the
// rate times the time when free-running or the bar-aligned position in a
// note value's cycle when synced, so the preview and an export pan
// identically (see tremolo/tremolo-lfo.ts). A centered (mono) sound moves
// between the speakers; a stereo sound has its balance swept.
import { type AudioTempo, copyFrames } from "../../../audio-mix/processor.ts";
import {
  type LfoBlock,
  LfoClock,
  type LfoShape,
  lfoRelock,
  lfoShape,
  lfoSyncedPeriod,
  lfoValue,
} from "../tremolo/tremolo-lfo.ts";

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
} from "../tremolo/tremolo-lfo.ts";

export const AUTO_PAN_EFFECT_NAME = "Auto Pan";

// Hz.
export const RATE_MIN = 0.05;
export const RATE_DEFAULT = 1;

export const NOTE_DEFAULT = "1 bar";

// A fraction, shown as a percentage.
export const DEPTH_DEFAULT = 1;

export type AutoPanShape = LfoShape;

export const autoPanShape: (value: string) => AutoPanShape = lfoShape;

// The waves in phase with sin(2π cycles): 0 at the cycle's start, 1 a
// quarter in, -1 three quarters in.
const AUTO_PAN_WAVES = {
  sine: (cycles: number) => Math.sin(2 * Math.PI * cycles),
  triangle: (cycles: number) => {
    const shifted = cycles + 0.25;
    return 1 - 4 * Math.abs(shifted - Math.floor(shifted) - 0.5);
  },
};

// The LFO's value, -1 (left) to 1 (right), at phase `cycles`. A square's
// edges take `edgeCycles` to cross from one side to the other.
export function autoPanLfo(
  shape: AutoPanShape,
  cycles: number,
  edgeCycles = 0,
) {
  return lfoValue(AUTO_PAN_WAVES, shape, cycles, edgeCycles);
}

// The left and right gains for pan position `position`, -1 (left) to 1
// (right). The center leaves both channels at unity, and the gains' powers
// always sum to 2, so a centered sound keeps its loudness wherever it sits.
// Written into `out`, which the audio thread reuses every frame.
export function autoPanGains(
  position: number,
  out: [number, number] = [0, 0],
): [number, number] {
  const angle = ((Math.max(-1, Math.min(1, position)) + 1) * Math.PI) / 4;
  out[0] = Math.SQRT2 * Math.cos(angle);
  out[1] = Math.SQRT2 * Math.sin(angle);
  return out;
}

// One block's settings, which each processor fills in again every block.
export type AutoPanBlock = LfoBlock;

export class AutoPanDsp {
  readonly channels: number;
  private readonly clock = new LfoClock();
  private readonly gains: [number, number] = [0, 0];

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
    block: AutoPanBlock,
  ) {
    const { frames } = block;
    // A single channel has nowhere to pan to; any channels past the stereo
    // pair pass through.
    const panned = this.channels < 2 ? 0 : 2;
    for (let channel = panned; channel < this.channels; channel++) {
      copyFrames(input[channel], output[channel], frames);
    }
    if (panned === 0) {
      return;
    }
    const relock = lfoRelock(block.sampleRate);
    const clock = this.clock;
    const left = input[0];
    const right = input[1];
    const leftOut = output[0];
    const rightOut = output[1];
    const gains = this.gains;
    for (let index = 0; index < frames; index++) {
      clock.advance(block, index, relock);
      const position =
        block.depth[index] *
        autoPanLfo(block.shape, clock.cycles, clock.edgeCycles);
      autoPanGains(position, gains);
      leftOut[index] = left[index] * gains[0];
      rightOut[index] = right[index] * gains[1];
    }
  }
}

// The synced cycle's length for note value `note`, or undefined when Sync
// is off or the note names no length at the tempo.
export function autoPanSyncedPeriod(
  sync: string,
  note: string,
  tempo: AudioTempo,
) {
  return lfoSyncedPeriod(sync, note, tempo, NOTE_DEFAULT);
}
