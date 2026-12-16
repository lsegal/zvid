// Auto Pan as a chain stage (see tremolo/tremolo-lfo-processor.ts).
import { lfoEffectProcessor } from "../tremolo/tremolo-lfo-processor.ts";
import { AUTO_PAN_EFFECT_NAME, AutoPanDsp, NOTE_DEFAULT } from "./auto-pan.ts";

export const processor = lfoEffectProcessor(
  AUTO_PAN_EFFECT_NAME,
  (channels) => new AutoPanDsp(channels),
  NOTE_DEFAULT,
);
