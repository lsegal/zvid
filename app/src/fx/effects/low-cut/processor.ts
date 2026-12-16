// Low Cut as a chain stage (see ../high-cut/high-cut-stage.ts).
import {
  CUT_COEFFICIENT_FRAMES,
  cutFilterProcessor,
} from "../high-cut/high-cut-stage.ts";
import {
  LOW_CUT_EFFECT_NAME,
  LOW_CUT_RANGES,
  LowCutFilter,
} from "./low-cut.ts";

export const LOW_CUT_COEFFICIENT_FRAMES = CUT_COEFFICIENT_FRAMES;

export const processor = cutFilterProcessor({
  effectName: LOW_CUT_EFFECT_NAME,
  ranges: LOW_CUT_RANGES,
  createFilter: (sampleRate, channels) =>
    new LowCutFilter(sampleRate, channels),
});
