// The parameters High Cut and Low Cut share: Frequency and Resonance knobs
// over the effect's ranges, then Slope.
import { rangeKnobs } from "../../range-knob.ts";
import type { FxParameterDefinition } from "../../types.ts";
import {
  CUT_SLOPES,
  type CutRanges,
  DEFAULT_CUT_SLOPE,
  FREQUENCY_KEY,
  formatFrequency,
  formatResonance,
  RESONANCE_KEY,
  SLOPE_KEY,
} from "./high-cut-filter.ts";

// Frequency uses a log taper, so each octave takes the same travel.
export function cutParameters(ranges: CutRanges): FxParameterDefinition[] {
  const knob = rangeKnobs(ranges);
  return [
    knob(FREQUENCY_KEY, 1, formatFrequency, "log"),
    knob(RESONANCE_KEY, 0.01, formatResonance),
    {
      kind: "enum",
      key: SLOPE_KEY,
      label: SLOPE_KEY,
      options: CUT_SLOPES,
      defaultValue: DEFAULT_CUT_SLOPE,
    },
  ];
}
