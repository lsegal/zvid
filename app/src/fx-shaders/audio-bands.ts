import {
  BandEnvelope,
  bandEnergy,
  bandFlux,
  byteBins,
  ENVELOPE_REFERENCE_FPS,
  HIGH_BAND_MAX_HZ,
  HIGH_BAND_MIN_HZ,
  LOW_BAND_MAX_HZ,
  MAX_ENVELOPE_STEP_SECONDS,
  measureLevels,
  TICK_SECONDS,
} from "./audio-bands-levels.ts";
import {
  decayImpulse,
  EnergyRiseDetector,
  OnsetDetector,
} from "./audio-bands-onsets.ts";
import { FFT_SIZE, Spectrum } from "./audio-bands-spectrum.ts";

export {
  createMeterTap,
  type MasterMeterTap,
  meterFftSize,
  type StereoAnalysers,
} from "./audio-bands-meter.ts";
export {
  createBandAnalyser,
  SPECTRUM_SIZE,
  Spectrum,
} from "./audio-bands-spectrum.ts";

export type AudioBands = {
  // Smoothed band level, 0..1.
  low: number;
  high: number;
  // Detected onsets, 0..1: jumps on a hit and decays quickly between hits.
  impulseLow: number;
  impulseHigh: number;
  // Low-band hits (kicks and bass notes) detected in the last
  // ONSET_MEMORY_SECONDS, oldest first.
  onsets?: readonly AudioOnset[];
};

export type AudioOnset = {
  // Seconds from the hit to the moment the bands describe.
  secondsAgo: number;
  // 0..1.
  strength: number;
};

export const SILENT_AUDIO_BANDS: AudioBands = {
  low: 0,
  high: 0,
  impulseLow: 0,
  impulseHigh: 0,
  onsets: [],
};

// The grid AudioBandTracker steps on, in ticks per second.
export const BAND_TICK_RATE = ENVELOPE_REFERENCE_FPS;
// Offline envelopes are rebuilt from this much audio before a random seek.
// It must cover the onset window so seeks detect the same hits.
const OFFLINE_WARMUP_SECONDS = 1;
// How long a hit is remembered in `AudioBands.onsets`. It stays within the
// warm-up so seeks remember the same hits.
export const ONSET_MEMORY_SECONDS = 1;

const ONSET_MEMORY_TICKS = Math.round(
  ONSET_MEMORY_SECONDS * ENVELOPE_REFERENCE_FPS,
);

// Level envelopes and onset detectors for both bands. Onsets are detected on
// the fixed reference-rate grid, the same one OfflineAudioBands steps, so
// preview and export fire on the same hits at any frame rate.
export class AudioBandTracker {
  private readonly envelope = new BandEnvelope();
  private readonly lowOnsets = new EnergyRiseDetector();
  private readonly highOnsets = new OnsetDetector();
  private readonly bins = new Uint8Array(FFT_SIZE / 2);
  private readonly previous = new Uint8Array(FFT_SIZE / 2);
  private hasPrevious = false;
  // Seconds since the last onset tick, carried between live samples.
  private sinceTick = 0;
  // Ticks stepped since the last reset, and the hits among the latest of
  // them.
  private tickCount = 0;
  private readonly hits: Array<{ tick: number; strength: number }> = [];
  // The onsets `bands` gives, reused from call to call.
  private readonly onsets: AudioOnset[] = [];

  // Feeds the latest analyser spectrum, in decibels as
  // getFloatFrequencyData gives it, after `elapsedSeconds` of playback and
  // steps every grid tick that elapsed. Only the latest spectrum is known,
  // so it is held until the last of those ticks, which takes the whole
  // rise, as it would at the reference rate.
  advance(decibels: Float32Array, sampleRate: number, elapsedSeconds: number) {
    const bins = byteBins(decibels, this.bins);
    const elapsed = Math.min(
      MAX_ENVELOPE_STEP_SECONDS,
      Math.max(0, elapsedSeconds),
    );
    this.envelope.step(measureLevels(bins, sampleRate), elapsed);
    this.sinceTick += elapsed;
    // The epsilon absorbs rounding in frame times that land on the grid.
    const ticks = Math.floor(this.sinceTick / TICK_SECONDS + 1e-6);
    this.sinceTick = Math.max(0, this.sinceTick - ticks * TICK_SECONDS);
    for (let tick = 1; tick < ticks; tick++) {
      this.holdTick();
    }
    if (ticks > 0) {
      this.tickOnsets(decibels, bins, sampleRate);
    }
  }

  // Steps exactly one grid tick with the spectrum measured at that tick, in
  // decibels.
  step(decibels: Float32Array, sampleRate: number) {
    const bins = byteBins(decibels, this.bins);
    this.envelope.step(measureLevels(bins, sampleRate), TICK_SECONDS);
    this.tickOnsets(decibels, bins, sampleRate);
    this.sinceTick = 0;
  }

  // The bands `sinceTickSeconds` after the last tick, with the impulses
  // decayed over that gap. Defaults to the time carried by `advance`. The
  // onsets array is reused, so it holds only until the next call.
  bands(sinceTickSeconds = this.sinceTick): AudioBands {
    this.onsets.length = this.hits.length;
    this.hits.forEach((hit, index) => {
      const secondsAgo =
        (this.tickCount - hit.tick) * TICK_SECONDS + sinceTickSeconds;
      const onset = this.onsets[index];
      if (onset) {
        onset.secondsAgo = secondsAgo;
        onset.strength = hit.strength;
      } else {
        this.onsets[index] = { secondsAgo, strength: hit.strength };
      }
    });
    return {
      low: this.envelope.low,
      high: this.envelope.high,
      impulseLow: decayImpulse(this.lowOnsets.impulse, sinceTickSeconds),
      impulseHigh: decayImpulse(this.highOnsets.impulse, sinceTickSeconds),
      onsets: this.onsets,
    };
  }

  reset() {
    this.envelope.reset();
    this.lowOnsets.reset();
    this.highOnsets.reset();
    this.hasPrevious = false;
    this.sinceTick = 0;
    this.tickCount = 0;
    this.hits.length = 0;
  }

  // A tick whose spectrum matches the previous one, so nothing rose.
  private holdTick() {
    if (this.hasPrevious) {
      this.lowOnsets.hold();
      this.highOnsets.tick(0);
    }
    this.recordHit(0);
  }

  // Only the low band's hits are remembered: Reactivity follows kicks and
  // bass notes, not hats, claps or sibilance. The high band still keeps
  // its own impulse.
  private tickOnsets(
    decibels: Float32Array,
    bins: Uint8Array,
    sampleRate: number,
  ) {
    // The first spectrum after a reset has nothing to rise from.
    let hit = 0;
    if (this.hasPrevious) {
      hit = this.lowOnsets.tick(
        bandEnergy(decibels, sampleRate, 0, LOW_BAND_MAX_HZ),
      );
      this.highOnsets.tick(
        bandFlux(
          bins,
          this.previous,
          sampleRate,
          HIGH_BAND_MIN_HZ,
          HIGH_BAND_MAX_HZ,
        ),
      );
    }
    this.previous.set(bins);
    this.hasPrevious = true;
    this.recordHit(hit);
  }

  // Counts a tick, remembering it when it was a hit, and forgets hits older
  // than ONSET_MEMORY_SECONDS.
  private recordHit(strength: number) {
    this.tickCount += 1;
    if (strength > 0) {
      this.hits.push({ tick: this.tickCount, strength });
    }
    const oldest = this.tickCount - ONSET_MEMORY_TICKS;
    while (this.hits.length && this.hits[0].tick <= oldest) {
      this.hits.shift();
    }
  }

  // The hits `bands` gives, one at a time, for the audio thread to read
  // without making the bands: how many there are, oldest first, and each
  // one's seconds before the last tick and strength.
  get hitCount() {
    return this.hits.length;
  }

  hitSecondsAgo(index: number) {
    return (this.tickCount - this.hits[index].tick) * TICK_SECONDS;
  }

  hitStrength(index: number) {
    return this.hits[index].strength;
  }
}

// Measures the preview's audio mix as it plays, through the analyser the
// mixer feeds it (see createBandAnalyser). The preview volume is a gain
// after the analyser, so the bands don't follow it.
// Without an analyser it measures nothing and starts afresh once given one,
// so the preview passes none while no effect reacts to the mix.
export class LiveAudioBands {
  private decibels = new Float32Array(FFT_SIZE / 2);
  private tracker = new AudioBandTracker();
  private lastSampleMs: number | null = null;

  sample(analyser: AnalyserNode | null, nowMs: number): AudioBands {
    const elapsedSeconds =
      this.lastSampleMs === null ? 0 : (nowMs - this.lastSampleMs) / 1000;
    this.lastSampleMs = nowMs;
    if (!analyser) {
      this.tracker.reset();
      return SILENT_AUDIO_BANDS;
    }

    analyser.getFloatFrequencyData(this.decibels);
    this.tracker.advance(
      this.decibels,
      analyser.context.sampleRate,
      elapsedSeconds,
    );
    return this.tracker.bands();
  }
}

// Reproduces the live analyser from decoded samples for offline rendering.
// The tracker advances on a fixed 60 Hz grid, so sequential export frames
// reuse the previous state instead of re-reading the warm-up window.
export class OfflineAudioBands {
  private readonly samples: Float32Array;
  private readonly sampleRate: number;
  private readonly spectrum = new Spectrum();
  private tracker = new AudioBandTracker();
  private envelopeStep = -1;

  constructor(samples: Float32Array, sampleRate: number) {
    this.samples = samples;
    this.sampleRate = sampleRate;
  }

  // Measures channels of the mix, down-mixed to mono the way Web Audio
  // down-mixes for analysis.
  static fromChannels(channels: readonly Float32Array[], sampleRate: number) {
    const mono = new Float32Array(channels[0]?.length ?? 0);
    for (const data of channels) {
      for (let index = 0; index < mono.length; index++) {
        mono[index] += data[index] / channels.length;
      }
    }
    return new OfflineAudioBands(mono, sampleRate);
  }

  at(timeSeconds: number): AudioBands {
    const targetStep = Math.max(
      0,
      Math.floor(timeSeconds * ENVELOPE_REFERENCE_FPS),
    );
    const warmupSteps = OFFLINE_WARMUP_SECONDS * ENVELOPE_REFERENCE_FPS;
    if (
      this.envelopeStep < 0 ||
      targetStep < this.envelopeStep ||
      targetStep - this.envelopeStep > warmupSteps
    ) {
      this.tracker.reset();
      this.envelopeStep = Math.max(0, targetStep - warmupSteps) - 1;
    }

    while (this.envelopeStep < targetStep) {
      this.envelopeStep += 1;
      this.tracker.step(
        this.measureAt(this.envelopeStep / ENVELOPE_REFERENCE_FPS),
        this.sampleRate,
      );
    }

    return this.tracker.bands(
      Math.max(0, timeSeconds) - targetStep * TICK_SECONDS,
    );
  }

  // The spectrum of the FFT_SIZE samples before `timeSeconds`.
  private measureAt(timeSeconds: number) {
    const start = Math.floor(timeSeconds * this.sampleRate) - FFT_SIZE;
    return this.spectrum.measure((index) => {
      const sampleIndex = start + index;
      return sampleIndex >= 0 && sampleIndex < this.samples.length
        ? this.samples[sampleIndex]
        : 0;
    });
  }
}
