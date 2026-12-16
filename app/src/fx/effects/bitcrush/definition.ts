import { formatPercent } from "../../params.ts";
import { rangeKnobs } from "../../range-knob.ts";
import type { FxEffectDefinition } from "../../types.ts";
import {
  BITCRUSH_EFFECT_NAME,
  BITCRUSH_RANGES,
  BITS_KEY,
  DOWNSAMPLE_KEY,
  formatBits,
  formatDownsample,
  MIX_KEY,
} from "./bitcrush.ts";

// In the Audio group of the add menus, in the order the audio effects were
// requested.
export const menuOrder = 280;

// A knob over the parameter's range. Downsample uses a log taper, so the
// small factors get as much travel as the large ones.
const knob = rangeKnobs(BITCRUSH_RANGES);

export const definition: FxEffectDefinition = {
  effectName: BITCRUSH_EFFECT_NAME,
  displayName: "Bitcrush",
  description:
    "Lo-fi grit: reduces the sound's bit depth and holds samples to lower its sample rate.",
  accent: "#c084fc",
  category: "distortion",
  domain: "audio",
  known: true,
  scopes: ["layer", "clip", "global"],
  parameters: [
    knob(BITS_KEY, 1, formatBits),
    knob(DOWNSAMPLE_KEY, 1, formatDownsample, "log"),
    knob(MIX_KEY, 0.01, formatPercent),
  ],
};
