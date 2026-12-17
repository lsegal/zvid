// Auditions a note through a MIDI clip's instrument when the piano roll's
// note or key is clicked, or a Drum Rack's pad is pressed: one voice like
// the ones the mix renders (see audio-mix/synth.ts, audio-mix/granular.ts
// and audio-mix/drum-rack.ts), played straight away on a context of its
// own, suspended again once nothing is sounding. A key from a device playing
// MPE holds its voice until the key comes up, so its expression stays audible,
// and a voice already sounding starts holding once its device is shown to.
// Given its track's stack, a voice plays on through its effects, whose chain
// keeps the context running for its tail (see audio-mix/audition-chain.ts).
import type { AuditionStack } from "./audio-mix/audition-chain.ts";
import { padForNote } from "./fx/effects/drum-rack/banks.ts";
import { type AuditionVoice, FULL_VELOCITY } from "./midi-audition-context.ts";
import { auditionDrumPad, drumPadVoice } from "./midi-audition-drums.ts";
import { auditionGranular } from "./midi-audition-granular.ts";
import { auditionSynth } from "./midi-audition-synth.ts";
import type { ExpressionSample, MidiInstrument } from "./midi-clip.ts";

export {
  AUDITION_HOLD_SECONDS,
  type AuditionVoice,
  setAuditionWorkletUrl,
  updateAuditionChains,
} from "./midi-audition-context.ts";
export { auditionDrumPad } from "./midi-audition-drums.ts";

/**
 * Plays `pitch` through `instrument`, starting from `expression` if it has
 * any: for a moment, or with `hold` until the voice is released, which a Drum
 * Rack's one-shot pads don't wait for. Returns the voice, unless the
 * instrument has nothing to play. With `stack` it plays through that chain. It
 * sounds as hard as `velocity`, as the same note does in the mix.
 */
export function auditionNote(
  pitch: number,
  instrument: MidiInstrument,
  expression?: ExpressionSample,
  hold = false,
  stack?: AuditionStack,
  velocity = FULL_VELOCITY,
): AuditionVoice | undefined {
  if (instrument.kind === "granular") {
    return auditionGranular(
      pitch,
      instrument.params,
      expression,
      hold,
      stack,
      instrument.modulation,
      velocity,
    );
  }
  if (instrument.kind === "drums") {
    const pad = padForNote(pitch);
    if (pad === undefined) {
      return undefined;
    }
    const voice = drumPadVoice(expression);
    void auditionDrumPad(pad, instrument.params, voice, stack, velocity);
    return voice;
  }
  return auditionSynth(
    pitch,
    instrument.params,
    expression,
    hold,
    stack,
    instrument.modulation,
    velocity,
  );
}
