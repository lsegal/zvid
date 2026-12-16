// The parameters of an effect built on the shared LFO (see tremolo-lfo.ts):
// Sync, then Rate when free-running or Note when synced, Depth and Shape.
import { formatPercent } from "../../params.ts";
import type { FxEffectDefinition, FxParameterDefinition } from "../../types.ts";
import {
  DEPTH_KEY,
  formatRate,
  NOTE_KEY,
  RATE_KEY,
  RATE_MAX,
  SHAPE_DEFAULT,
  SHAPE_KEY,
  SHAPE_OPTIONS,
  SYNC_DEFAULT,
  SYNC_KEY,
  SYNC_OFF,
  SYNC_ON,
  SYNC_OPTIONS,
} from "./tremolo-lfo.ts";

// What differs between the LFO effects' parameters.
export type LfoParameterRanges = {
  rateMin: number;
  rateDefault: number;
  noteOptions: readonly string[];
  noteDefault: string;
  depthDefault: number;
};

export function lfoParameters(
  ranges: LfoParameterRanges,
): FxParameterDefinition[] {
  return [
    {
      kind: "enum",
      key: SYNC_KEY,
      label: "Sync",
      options: SYNC_OPTIONS,
      defaultValue: SYNC_DEFAULT,
    },
    {
      kind: "number",
      key: RATE_KEY,
      label: "Rate",
      min: ranges.rateMin,
      max: RATE_MAX,
      defaultValue: ranges.rateDefault,
      step: 0.01,
      taper: "log",
      format: formatRate,
      visibleWhen: { key: SYNC_KEY, values: [SYNC_OFF] },
    },
    {
      kind: "enum",
      key: NOTE_KEY,
      label: "Note",
      options: ranges.noteOptions,
      menu: true,
      defaultValue: ranges.noteDefault,
      visibleWhen: { key: SYNC_KEY, values: [SYNC_ON] },
    },
    {
      kind: "number",
      key: DEPTH_KEY,
      label: "Depth",
      min: 0,
      max: 1,
      defaultValue: ranges.depthDefault,
      step: 0.01,
      format: formatPercent,
    },
    {
      kind: "enum",
      key: SHAPE_KEY,
      label: "Shape",
      options: SHAPE_OPTIONS,
      defaultValue: SHAPE_DEFAULT,
    },
  ];
}

// What differs between the LFO effects' definitions.
export type LfoEffect = LfoParameterRanges &
  Pick<
    FxEffectDefinition,
    "effectName" | "displayName" | "description" | "accent"
  >;

// An LFO effect's definition: an audio Volume effect for layers, clips and
// Global, with lfoParameters.
export function lfoEffectDefinition(effect: LfoEffect): FxEffectDefinition {
  return {
    effectName: effect.effectName,
    displayName: effect.displayName,
    description: effect.description,
    accent: effect.accent,
    category: "volume",
    domain: "audio",
    known: true,
    scopes: ["layer", "clip", "global"],
    parameters: lfoParameters(effect),
  };
}
