// Saturation as a chain stage. Per frame it boosts the input by Drive,
// upsamples it 4×, shapes it with the Type's curve, low-passes it at Tone,
// decimates it back and scales it by Output, then mixes it with the dry
// input. The oversampling filters are linear-phase, so the stage reports
// their delay as latency and delays its dry signal to match; Mix then
// blends two aligned signals. Drive, Tone, Output and Mix follow the host's
// ramps frame by frame, so edits don't click; a Type change crossfades
// between two processors.
import type {
  AudioEffectDsp,
  AudioParameterBlock,
} from "../../../audio-mix/processor.ts";
import {
  DEFAULT_SATURATION_TYPE,
  DRIVE_KEY,
  dbToAmplitude,
  MIX_KEY,
  OUTPUT_KEY,
  SATURATION_EFFECT_NAME,
  SATURATION_RANGES,
  type SaturationNumberKey,
  type SaturationType,
  saturationType,
  TONE_KEY,
  TYPE_KEY,
} from "./saturation.ts";
import { SaturationChannel } from "./saturation-channel.ts";
import {
  SATURATION_LATENCY_FRAMES,
  ToneFilter,
} from "./saturation-filters.ts";

export {
  OVERSAMPLING,
  SATURATION_LATENCY_FRAMES,
} from "./saturation-filters.ts";

// A parameter's value clamped to its range. The host reads an unset one as
// 0, which only Drive, Output and Mix may be, so a Tone of 0 is its default.
function inRange(key: SaturationNumberKey, value: number) {
  const range = SATURATION_RANGES[key];
  if (!Number.isFinite(value) || (value <= 0 && range.min > 0)) {
    return range.defaultValue;
  }
  return Math.min(range.max, Math.max(range.min, value));
}

// A parameter as a per-frame reader: the ramp while it moves, else its
// settled value, converted once. A dB parameter reads as an amplitude.
// Each processor keeps one per parameter and updates it every block, so
// reading allocates nothing.
class ParameterReader {
  private ramp: Float32Array | null = null;
  private settled = 0;
  private readonly key: SaturationNumberKey;
  private readonly decibels: boolean;

  constructor(key: SaturationNumberKey, decibels = false) {
    this.key = key;
    this.decibels = decibels;
  }

  update(params: AudioParameterBlock) {
    if (params.changing(this.key)) {
      this.ramp = params.number(this.key);
      return;
    }
    this.ramp = null;
    const value = inRange(this.key, params.value(this.key));
    this.settled = this.decibels ? dbToAmplitude(value) : value;
  }

  at(index: number) {
    if (!this.ramp) {
      return this.settled;
    }
    const value = inRange(this.key, this.ramp[index]);
    return this.decibels ? dbToAmplitude(value) : value;
  }

  reset() {
    this.ramp = null;
    this.settled = 0;
  }
}

export const processor: AudioEffectDsp = {
  effectName: SATURATION_EFFECT_NAME,
  createProcessor(sampleRate, channels) {
    const states = Array.from(
      { length: channels },
      () => new SaturationChannel(),
    );
    const tone = new ToneFilter(sampleRate);
    const drive = new ParameterReader(DRIVE_KEY, true);
    const toneHz = new ParameterReader(TONE_KEY);
    const level = new ParameterReader(OUTPUT_KEY, true);
    const mix = new ParameterReader(MIX_KEY);
    // saturationType trims and lowercases, so it runs only when Type
    // changes.
    let typeValue: string | null = null;
    let shape: SaturationType = DEFAULT_SATURATION_TYPE;
    let primed = false;
    return {
      process(input, output, frames, params) {
        const typeSwitch = params.switch(TYPE_KEY);
        if (typeSwitch !== typeValue) {
          typeValue = typeSwitch;
          shape = saturationType(typeSwitch);
        }
        drive.update(params);
        toneHz.update(params);
        level.update(params);
        mix.update(params);
        if (!primed && frames > 0) {
          primed = true;
          for (let channel = 0; channel < output.length; channel++) {
            const sample = input[channel][0];
            states[channel].prime(sample, sample * drive.at(0), shape);
          }
        }
        for (let index = 0; index < frames; index++) {
          tone.set(toneHz.at(index));
          const gain = drive.at(index);
          const makeup = level.at(index);
          const wetShare = mix.at(index);
          for (let channel = 0; channel < output.length; channel++) {
            const state = states[channel];
            const sample = input[channel][index];
            const dry = state.delayDry(sample);
            const wet = state.process(sample * gain, shape, tone) * makeup;
            output[channel][index] = wet * wetShare + dry * (1 - wetShare);
          }
        }
      },
      reset() {
        for (let channel = 0; channel < states.length; channel++) {
          states[channel].reset();
        }
        tone.reset();
        drive.reset();
        toneHz.reset();
        level.reset();
        mix.reset();
        typeValue = null;
        shape = DEFAULT_SATURATION_TYPE;
        primed = false;
      },
    };
  },
  latencyFrames: () => SATURATION_LATENCY_FRAMES,
};
