import type { FxEffectDefinition } from "../../types.ts";
import {
  DEPTH_DEFAULT,
  NOTE_DEFAULT,
  NOTE_OPTIONS,
  RATE_DEFAULT,
  RATE_MIN,
  TREMOLO_EFFECT_NAME,
} from "./tremolo.ts";
import { lfoParameters } from "./tremolo-lfo-parameters.ts";

export const menuOrder = 340;

export const definition: FxEffectDefinition = {
  effectName: TREMOLO_EFFECT_NAME,
  displayName: "Tremolo",
  description: "Pulses the volume up and down with an LFO.",
  accent: "#facc15",
  category: "volume",
  domain: "audio",
  known: true,
  scopes: ["layer", "clip", "global"],
  parameters: lfoParameters({
    rateMin: RATE_MIN,
    rateDefault: RATE_DEFAULT,
    noteOptions: NOTE_OPTIONS,
    noteDefault: NOTE_DEFAULT,
    depthDefault: DEPTH_DEFAULT,
  }),
};
