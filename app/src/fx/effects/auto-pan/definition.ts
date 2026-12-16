import { NOTE_VALUE_OPTIONS } from "../../../audio-mix/tempo.ts";
import { lfoEffectDefinition } from "../tremolo/tremolo-lfo-parameters.ts";
import {
  AUTO_PAN_EFFECT_NAME,
  DEPTH_DEFAULT,
  NOTE_DEFAULT,
  RATE_DEFAULT,
  RATE_MIN,
} from "./auto-pan.ts";

export const menuOrder = 350;

export const definition = lfoEffectDefinition({
  effectName: AUTO_PAN_EFFECT_NAME,
  displayName: "Auto Pan",
  description: "Moves the sound between left and right with an LFO.",
  accent: "#f472b6",
  rateMin: RATE_MIN,
  rateDefault: RATE_DEFAULT,
  noteOptions: NOTE_VALUE_OPTIONS,
  noteDefault: NOTE_DEFAULT,
  depthDefault: DEPTH_DEFAULT,
});
