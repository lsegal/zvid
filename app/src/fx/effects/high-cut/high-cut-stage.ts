// High Cut or Low Cut as a chain stage. The host ramps Frequency and
// Resonance after an edit; while either moves, the coefficients follow the
// ramp every CUT_COEFFICIENT_FRAMES frames, so a sweep has no zipper noise.
// Slope is a switch, so the host crossfades between two filters to change
// it.
import type {
  AudioEffectDsp,
  AudioParameterBlock,
} from "../../../audio-mix/processor.ts";
import {
  type CutFilter,
  type CutNumberKey,
  type CutRanges,
  type CutSettings,
  cutSlope,
  DEFAULT_CUT_SLOPE,
  FREQUENCY_KEY,
  RESONANCE_KEY,
  SLOPE_KEY,
} from "./high-cut-filter.ts";

export const CUT_COEFFICIENT_FRAMES = 16;

// A parameter's value clamped to `ranges`. The host reads an unset one as
// 0, which neither may be, so 0 is its default.
function inRange(ranges: CutRanges, key: CutNumberKey, value: number) {
  const range = ranges[key];
  if (!Number.isFinite(value) || value <= 0) {
    return range.defaultValue;
  }
  return Math.min(range.max, Math.max(range.min, value));
}

// A parameter's value at frame `index` of the block, or settled when -1.
function readValue(params: AudioParameterBlock, key: string, index: number) {
  return index < 0 ? params.value(key) : params.number(key)[index];
}

// What a cut effect's processor is made from.
export type CutStageOptions = {
  effectName: string;
  ranges: CutRanges;
  createFilter: (sampleRate: number, channels: number) => CutFilter;
};

export function cutFilterProcessor({
  effectName,
  ranges,
  createFilter,
}: CutStageOptions): AudioEffectDsp {
  // Reads Frequency and Resonance at frame `index` of the block, or settled
  // when -1, into `settings`, which each processor reuses.
  function readSettings(
    params: AudioParameterBlock,
    index: number,
    settings: CutSettings,
  ) {
    settings.frequency = inRange(
      ranges,
      FREQUENCY_KEY,
      readValue(params, FREQUENCY_KEY, index),
    );
    settings.resonance = inRange(
      ranges,
      RESONANCE_KEY,
      readValue(params, RESONANCE_KEY, index),
    );
  }

  return {
    effectName,
    createProcessor(sampleRate, channels) {
      const filter = createFilter(sampleRate, channels);
      const settings: CutSettings = {
        frequency: 0,
        resonance: 0,
        slope: DEFAULT_CUT_SLOPE,
      };
      // cutSlope trims and lowercases, so it runs only when Slope changes.
      let slopeValue: string | null = null;
      return {
        process(input, output, frames, params) {
          const slope = params.switch(SLOPE_KEY);
          if (slope !== slopeValue) {
            slopeValue = slope;
            settings.slope = cutSlope(slope);
          }
          if (
            !params.changing(FREQUENCY_KEY) &&
            !params.changing(RESONANCE_KEY)
          ) {
            readSettings(params, -1, settings);
            filter.setSettings(settings);
            filter.process(input, output, 0, frames);
            return;
          }
          for (let start = 0; start < frames; start += CUT_COEFFICIENT_FRAMES) {
            readSettings(params, start, settings);
            filter.setSettings(settings);
            const end = Math.min(frames, start + CUT_COEFFICIENT_FRAMES);
            filter.process(input, output, start, end);
          }
        },
        reset() {
          filter.reset();
          slopeValue = null;
          settings.slope = DEFAULT_CUT_SLOPE;
        },
      };
    },
  };
}
