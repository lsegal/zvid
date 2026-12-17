// Onset detectors for AudioBandTracker (see audio-bands.ts), advanced one
// reference-rate tick at a time: the high band's spectral flux against an
// adaptive threshold, and the low band's rise in energy.

import { ENVELOPE_REFERENCE_FPS, TICK_SECONDS } from "./audio-bands-levels.ts";

// Onset detection runs once per tick of the reference-rate grid, outside the
// refractory period of the band's previous hit.
const ONSET_REFRACTORY_SECONDS = 0.08;
// The high band's onset function is its positive spectral flux: the mean
// rise of its bins since the previous tick, as a fraction of full scale. A
// tick is a hit when the flux beats `mean + k * stddev` of the flux over the
// preceding window (and a floor, so near-silence never fires).
const ONSET_WINDOW_SECONDS = 0.75;
const ONSET_THRESHOLD_DEVIATIONS = 2.5;
const ONSET_MIN_FLUX = 0.02;
// Flux above the threshold that gives a full-strength impulse.
const ONSET_FULL_STRENGTH_FLUX = 0.2;
// The low band's onset function is the rise of its total energy, in
// decibels, over the loudest of the previous few ticks. A kick or bass note
// lands on a band that a held bass already fills, so the bins themselves
// sit at the analyser's ceiling and barely move; the energy still jumps.
// The window is short next to a bass wave, so a held note's energy dips
// for a tick now and then, and comparing against the previous tick alone
// would fire when it recovers.
const LOW_ONSET_LOOKBACK_TICKS = 4;
// The rise a hit needs, and the rise that gives a full-strength impulse.
const LOW_ONSET_MIN_RISE_DB = 5;
const LOW_ONSET_FULL_RISE_DB = 10;
// Quieter low-band energy never fires.
const LOW_ONSET_MIN_ENERGY_DB = -70;
// Time for an impulse to decay to 10% of its peak.
const IMPULSE_DECAY_SECONDS = 0.15;
const ONSET_WINDOW_TICKS = Math.round(
  ONSET_WINDOW_SECONDS * ENVELOPE_REFERENCE_FPS,
);
const ONSET_REFRACTORY_TICKS = Math.round(
  ONSET_REFRACTORY_SECONDS * ENVELOPE_REFERENCE_FPS,
);

export function decayImpulse(impulse: number, elapsedSeconds: number) {
  return impulse * 0.1 ** (Math.max(0, elapsedSeconds) / IMPULSE_DECAY_SECONDS);
}

// Adaptive-threshold onset detector and impulse envelope for the high band,
// advanced one reference-rate tick at a time.
export class OnsetDetector {
  private readonly history = new Float64Array(ONSET_WINDOW_TICKS);
  private historyCount = 0;
  private historyNext = 0;
  // Running sums of the history and its squares, so each tick costs the
  // same however long the window is.
  private sum = 0;
  private sumOfSquares = 0;
  private refractoryTicks = 0;
  impulse = 0;

  // Steps one tick and returns the strength of the hit it detected, or 0.
  tick(flux: number) {
    const count = Math.max(1, this.historyCount);
    const mean = this.sum / count;
    const variance = Math.max(0, this.sumOfSquares / count - mean * mean);
    const threshold = Math.max(
      ONSET_MIN_FLUX,
      mean + ONSET_THRESHOLD_DEVIATIONS * Math.sqrt(variance),
    );

    this.impulse = decayImpulse(this.impulse, TICK_SECONDS);
    let hit = 0;
    if (this.refractoryTicks > 0) {
      this.refractoryTicks -= 1;
    } else if (flux > threshold) {
      hit = Math.min(1, (flux - threshold) / ONSET_FULL_STRENGTH_FLUX);
      this.impulse = Math.max(this.impulse, hit);
      this.refractoryTicks = ONSET_REFRACTORY_TICKS;
    }

    this.record(flux);
    return hit;
  }

  reset() {
    this.historyCount = 0;
    this.historyNext = 0;
    this.sum = 0;
    this.sumOfSquares = 0;
    this.refractoryTicks = 0;
    this.impulse = 0;
  }

  private record(flux: number) {
    if (this.historyCount === ONSET_WINDOW_TICKS) {
      const dropped = this.history[this.historyNext];
      this.sum -= dropped;
      this.sumOfSquares -= dropped * dropped;
    } else {
      this.historyCount += 1;
    }
    this.history[this.historyNext] = flux;
    this.sum += flux;
    this.sumOfSquares += flux * flux;
    this.historyNext = (this.historyNext + 1) % ONSET_WINDOW_TICKS;
    // Sums the window afresh once per lap, so rounding never accumulates
    // over a long session.
    if (this.historyNext === 0) {
      this.sum = 0;
      this.sumOfSquares = 0;
      for (const value of this.history) {
        this.sum += value;
        this.sumOfSquares += value * value;
      }
    }
  }
}

// Onset detector and impulse envelope for the low band, advanced one
// reference-rate tick at a time: a hit is a jump in the band's energy.
export class EnergyRiseDetector {
  private readonly recent = new Float64Array(LOW_ONSET_LOOKBACK_TICKS).fill(
    Number.NEGATIVE_INFINITY,
  );
  private recentNext = 0;
  private refractoryTicks = 0;
  impulse = 0;

  // Steps one tick with the band's energy in decibels and returns the
  // strength of the hit it detected, or 0.
  tick(energy: number) {
    const rise = energy - Math.max(...this.recent);
    this.impulse = decayImpulse(this.impulse, TICK_SECONDS);
    let hit = 0;
    if (this.refractoryTicks > 0) {
      this.refractoryTicks -= 1;
    } else if (
      energy > LOW_ONSET_MIN_ENERGY_DB &&
      rise > LOW_ONSET_MIN_RISE_DB
    ) {
      hit = Math.min(
        1,
        (rise - LOW_ONSET_MIN_RISE_DB) /
          (LOW_ONSET_FULL_RISE_DB - LOW_ONSET_MIN_RISE_DB),
      );
      this.impulse = Math.max(this.impulse, hit);
      this.refractoryTicks = ONSET_REFRACTORY_TICKS;
    }

    this.recent[this.recentNext] = energy;
    this.recentNext = (this.recentNext + 1) % LOW_ONSET_LOOKBACK_TICKS;
    return hit;
  }

  // Steps a tick whose spectrum matches the previous one.
  hold() {
    const last =
      this.recent[
        (this.recentNext + LOW_ONSET_LOOKBACK_TICKS - 1) %
          LOW_ONSET_LOOKBACK_TICKS
      ];
    this.tick(last);
  }

  reset() {
    this.recent.fill(Number.NEGATIVE_INFINITY);
    this.recentNext = 0;
    this.refractoryTicks = 0;
    this.impulse = 0;
  }
}
