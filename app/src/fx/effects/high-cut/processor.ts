// High Cut as a chain stage (see high-cut-stage.ts).

import {
  HIGH_CUT_EFFECT_NAME,
  HIGH_CUT_RANGES,
  HighCutFilter,
} from "./high-cut.ts";
import {
  CUT_COEFFICIENT_FRAMES,
  cutFilterProcessor,
} from "./high-cut-stage.ts";

export const HIGH_CUT_COEFFICIENT_FRAMES = CUT_COEFFICIENT_FRAMES;

export const processor = cutFilterProcessor({
  effectName: HIGH_CUT_EFFECT_NAME,
  ranges: HIGH_CUT_RANGES,
  createFilter: (sampleRate, channels) =>
    new HighCutFilter(sampleRate, channels),
});
