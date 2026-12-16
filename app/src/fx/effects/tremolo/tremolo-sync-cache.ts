import type { AudioTempo } from "../../../audio-mix/processor.ts";

// The Sync and Note switches and tempo a synced period (Tremolo's and Auto
// Pan's LFO cycle, Delay's time) was last worked out from, so it is worked
// out again only when one of them changes.
export class SyncedPeriodCache {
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
