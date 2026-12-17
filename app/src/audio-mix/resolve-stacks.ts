// The audio mix's effects (see resolve.ts) grouped into stacks by track:
// the audio effects, which run in its chains, and the MIDI effects, which
// play its MIDI clips' notes.
import { isAudioEffectName, isMidiEffectName } from "../fx-registry.ts";

type StackedEffect = { effectName: string; trackId: string };

// `effects` by track id, in order, audio effects and MIDI effects apart;
// any other effect is left out.
export function effectStacks<Effect extends StackedEffect>(
  effects: readonly Effect[],
) {
  const audioEffects = new Map<string, Effect[]>();
  const midiEffects = new Map<string, Effect[]>();
  for (const effect of effects) {
    const stacks = isAudioEffectName(effect.effectName)
      ? audioEffects
      : isMidiEffectName(effect.effectName)
        ? midiEffects
        : undefined;
    if (!stacks) {
      continue;
    }
    const stack = stacks.get(effect.trackId);
    if (stack) {
      stack.push(effect);
    } else {
      stacks.set(effect.trackId, [effect]);
    }
  }
  return { audioEffects, midiEffects };
}
