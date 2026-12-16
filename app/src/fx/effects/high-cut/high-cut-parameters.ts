// The parameters High Cut and Low Cut share: Frequency and Resonance knobs
// over the effect's ranges, then Slope.
import type {
  FxNumberParameterDefinition,
  FxNumberTaper,
  FxParameterDefinition,
} from "../../types.ts";
import {
  CUT_SLOPES,
  type CutNumberKey,
  type CutRanges,
  DEFAULT_CUT_SLOPE,
  FREQUENCY_KEY,
  formatFrequency,
  formatResonance,
  RESONANCE_KEY,
  SLOPE_KEY,
} from "./high-cut-filter.ts";

// A knob over the parameter's range. Frequency uses a log taper, so each
// octave takes the same travel.
function knob(
  range: CutRanges[CutNumberKey],
  key: CutNumberKey,
  step: number,
  format: (value: number) => string,
  taper: FxNumberTaper = "linear",
): FxNumberParameterDefinition {
  return {
    kind: "number",
    key,
    label: key,
    min: range.min,
    max: range.max,
    defaultValue: range.defaultValue,
    step,
    format,
    taper,
  };
}

export function cutParameters(ranges: CutRanges): FxParameterDefinition[] {
  return [
    knob(ranges[FREQUENCY_KEY], FREQUENCY_KEY, 1, formatFrequency, "log"),
    knob(ranges[RESONANCE_KEY], RESONANCE_KEY, 0.01, formatResonance),
    {
      kind: "enum",
      key: SLOPE_KEY,
      label: SLOPE_KEY,
      options: CUT_SLOPES,
      defaultValue: DEFAULT_CUT_SLOPE,
    },
  ];
}
