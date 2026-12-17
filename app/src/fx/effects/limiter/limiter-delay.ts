// The Limiter stage's lookahead delay: the driven signal and each frame's
// required gain in a shared history, and the gain computers that read it.
// A Lookahead change crossfades from the old delay and gain computer to a
// new one, primed from the history.
import { LimiterGain, LOOKAHEAD_MAX_MS, lookaheadFrames } from "./limiter.ts";

export class LimiterDelay {
  private readonly mask: number;
  private readonly driven: Float32Array[];
  private readonly required: Float64Array;
  private readonly fadeFrames: number;
  // The two gain computers a Lookahead change fades between, each with
  // room for the longest lookahead, so a change allocates nothing.
  private readonly computers: [LimiterGain, LimiterGain];
  private frame = 0;
  private current: LimiterGain | null = null;
  // The computer faded out after a Lookahead change, and how far.
  private fading: LimiterGain | null = null;
  private fadeAt = 0;

  constructor(sampleRate: number, channels: number, fadeFrames: number) {
    // Two lookaheads of history, so a new gain computer can be primed with
    // every frame its window and average reach back to.
    const longest = lookaheadFrames(LOOKAHEAD_MAX_MS, sampleRate);
    let size = 1;
    while (size < 2 * longest + 2) {
      size *= 2;
    }
    this.mask = size - 1;
    this.driven = Array.from(
      { length: channels },
      () => new Float32Array(size),
    );
    this.required = new Float64Array(size).fill(1);
    this.fadeFrames = fadeFrames;
    this.computers = [new LimiterGain(0, longest), new LimiterGain(0, longest)];
  }

  // Starts a block at `lookahead` frames: primes the first gain computer,
  // or starts a crossfade when the lookahead changed.
  begin(lookahead: number, release: number) {
    if (!this.current) {
      this.current = this.primed(lookahead, release);
    } else if (!this.fading && this.current.lookahead !== lookahead) {
      this.fading = this.current;
      this.fadeAt = 0;
      this.current = this.primed(lookahead, release);
    }
  }

  // Stores this frame's driven samples, scaled by `amount`, and returns
  // their peak.
  drive(input: readonly Float32Array[], index: number, amount: number) {
    const at = this.frame & this.mask;
    let peak = 0;
    for (let channel = 0; channel < this.driven.length; channel++) {
      const sample = input[channel][index] * amount;
      this.driven[channel][at] = sample;
      peak = Math.max(peak, Math.abs(sample));
    }
    return peak;
  }

  // Records this frame's required gain, writes the delayed frame to
  // `output` at `index` and moves on a frame.
  emit(output: Float32Array[], index: number, need: number, pole: number) {
    const current = this.current as LimiterGain;
    this.required[this.frame & this.mask] = need;
    const gain = current.next(this.frame, need, pole);
    if (this.fading) {
      this.crossfade(
        output,
        index,
        gain,
        this.fading.next(this.frame, need, pole),
      );
    } else {
      for (let channel = 0; channel < output.length; channel++) {
        output[channel][index] = this.tap(channel, current.lookahead, gain);
      }
    }
    this.frame++;
  }

  // Back to silence, as created. The gain computers are primed afresh on
  // the next block.
  reset() {
    for (const channel of this.driven) {
      channel.fill(0);
    }
    this.required.fill(1);
    this.frame = 0;
    this.current = null;
    this.fading = null;
    this.fadeAt = 0;
  }

  // The new computer's delayed frame at `gain`, faded in over the old
  // one's at `oldGain`.
  private crossfade(
    output: Float32Array[],
    index: number,
    gain: number,
    oldGain: number,
  ) {
    const current = this.current as LimiterGain;
    const old = this.fading as LimiterGain;
    const weight = 1 - this.fadeAt / this.fadeFrames;
    for (let channel = 0; channel < output.length; channel++) {
      const sample = this.tap(channel, current.lookahead, gain);
      output[channel][index] =
        sample + (this.tap(channel, old.lookahead, oldGain) - sample) * weight;
    }
    this.fadeAt++;
    if (this.fadeAt >= this.fadeFrames) {
      this.fading = null;
    }
  }

  // A gain computer for `lookahead` frames, fed the frames before this one
  // as if it had been running all along: whichever one is not fading out.
  private primed(lookahead: number, release: number) {
    const [first, second] = this.computers;
    const gain = first === this.fading ? second : first;
    gain.reset(lookahead);
    for (let back = 2 * lookahead + 1; back > 0; back--) {
      const at = this.frame - back;
      gain.next(at, at < 0 ? 1 : this.required[at & this.mask], release);
    }
    return gain;
  }

  // The delayed frame `lookahead` back, at `gain`, but never above that
  // frame's required gain, whatever the rounding.
  private tap(channel: number, lookahead: number, gain: number) {
    const at = (this.frame - lookahead) & this.mask;
    return this.driven[channel][at] * Math.min(gain, this.required[at]);
  }
}
