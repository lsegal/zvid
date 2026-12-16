// Tremolo as a chain stage (see tremolo-lfo-processor.ts).
import { NOTE_DEFAULT, TREMOLO_EFFECT_NAME, TremoloDsp } from "./tremolo.ts";
import { lfoEffectProcessor } from "./tremolo-lfo-processor.ts";

export const processor = lfoEffectProcessor(
  TREMOLO_EFFECT_NAME,
  (channels) => new TremoloDsp(channels),
  NOTE_DEFAULT,
);
