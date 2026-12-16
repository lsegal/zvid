import type { FxNumberParameterDefinition, FxNumberTaper } from "./types.ts";

export type KnobRange = { min: number; max: number; defaultValue: number };

// Builds the `knob(key, step, format, taper)` helper an audio effect's
// definition uses: a number parameter labeled by its key and spanning the
// key's entry in `ranges`.
export function rangeKnobs<K extends string>(
  ranges: Readonly<Record<K, KnobRange>>,
) {
  return (
    key: K,
    step: number,
    format: (value: number) => string,
    taper: FxNumberTaper = "linear",
  ): FxNumberParameterDefinition => {
    const range = ranges[key];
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
  };
}
