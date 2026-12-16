import type { FxEffectDefinition } from "../../types.ts";
import { cutParameters } from "../high-cut/high-cut-parameters.ts";
import { LOW_CUT_EFFECT_NAME, LOW_CUT_RANGES } from "./low-cut.ts";

// In the Audio group of the add menus, among the other audio effects.
export const menuOrder = 290;

export const definition: FxEffectDefinition = {
  effectName: LOW_CUT_EFFECT_NAME,
  displayName: "Low Cut",
  description:
    "Removes low frequencies below the cutoff, at 12 or 24 dB per octave, with an optional resonant peak.",
  accent: "#60a5fa",
  category: "eq",
  domain: "audio",
  known: true,
  scopes: ["layer", "clip", "global"],
  parameters: cutParameters(LOW_CUT_RANGES),
};
