// The chain stage for an effect built on the shared LFO (see tremolo-lfo.ts).
// Rate and Depth are numbers the chain ramps, so the processor reads them per
// frame; Sync, Note and Shape are switches the chain crossfades between two
// processors when they change.
import type {
  AudioEffectDsp,
  AudioTempo,
} from "../../../audio-mix/processor.ts";
import {
  DEPTH_KEY,
  type LfoBlock,
  lfoShape,
  lfoSyncedPeriod,
  NOTE_KEY,
  RATE_KEY,
  SHAPE_DEFAULT,
  SHAPE_KEY,
  SYNC_KEY,
} from "./tremolo-lfo.ts";

const EMPTY = new Float32Array(0);

// The DSP an LFO effect runs each block.
export type LfoDsp = {
  process(
    input: readonly Float32Array[],
    output: Float32Array[],
    block: LfoBlock,
  ): void;
  reset(): void;
};

// The tempo and switches the synced period was last worked out from, so it
// is worked out again only when one of them changes.
class SyncedPeriodCache {
  private sync = "";
  private note = "";
  private bpm = Number.NaN;
  private numerator = Number.NaN;
  private denominator = Number.NaN;

  // Whether `sync`, `note` or `tempo` differ from what was last stored, and
  // stores them.
  update(sync: string, note: string, tempo: AudioTempo) {
    const { signature } = tempo;
    const unchanged =
      sync === this.sync &&
      note === this.note &&
      tempo.bpm === this.bpm &&
      this.signatureMatches(signature.numerator, signature.denominator);
    if (unchanged) {
      return false;
    }
    this.sync = sync;
    this.note = note;
    this.bpm = tempo.bpm;
    this.numerator = signature.numerator;
    this.denominator = signature.denominator;
    return true;
  }

  private signatureMatches(numerator: number, denominator: number) {
    return numerator === this.numerator && denominator === this.denominator;
  }
}

// The processor for effect `effectName`, running the DSP `createDsp` makes,
// whose synced Note falls back to `noteDefault`.
export function lfoEffectProcessor(
  effectName: string,
  createDsp: (channels: number) => LfoDsp,
  noteDefault: string,
): AudioEffectDsp {
  return {
    effectName,
    createProcessor(sampleRate, channels) {
      const dsp = createDsp(channels);
      // Filled in again every block, so processing allocates nothing.
      const block: LfoBlock = {
        frames: 0,
        sampleRate,
        timeSeconds: 0,
        syncedPeriodSeconds: undefined,
        shape: SHAPE_DEFAULT,
        rate: EMPTY,
        depth: EMPTY,
      };
      const period = new SyncedPeriodCache();
      // What Shape last read; its derived value is worked out again only
      // when it changes.
      let shape = "";
      return {
        process(input, output, frames, params, time) {
          const sync = params.switch(SYNC_KEY);
          const note = params.switch(NOTE_KEY);
          if (period.update(sync, note, time)) {
            block.syncedPeriodSeconds = lfoSyncedPeriod(
              sync,
              note,
              time,
              noteDefault,
            );
          }
          const nextShape = params.switch(SHAPE_KEY);
          if (nextShape !== shape) {
            shape = nextShape;
            block.shape = lfoShape(shape);
          }
          block.frames = frames;
          block.timeSeconds = time.timeSeconds;
          block.rate = params.number(RATE_KEY);
          block.depth = params.number(DEPTH_KEY);
          dsp.process(input, output, block);
        },
        // The switch values above depend only on what they were read from,
        // so they stay.
        reset() {
          dsp.reset();
        },
      };
    },
  };
}
