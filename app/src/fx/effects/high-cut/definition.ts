import type { FxEffectDefinition } from "../../types.ts";
import { HIGH_CUT_EFFECT_NAME, HIGH_CUT_RANGES } from "./high-cut.ts";
import { cutParameters } from "./high-cut-parameters.ts";

// In the Audio group of the add menus, among the other audio effects.
export const menuOrder = 300;

export const definition: FxEffectDefinition = {
  effectName: HIGH_CUT_EFFECT_NAME,
  displayName: "High Cut",
  description:
    "Removes high frequencies above the cutoff, at 12 or 24 dB per octave, with an optional resonant peak.",
  accent: "#3b82f6",
  category: "eq",
  domain: "audio",
  known: true,
  scopes: ["layer", "clip", "global"],
  parameters: cutParameters(HIGH_CUT_RANGES),
};
