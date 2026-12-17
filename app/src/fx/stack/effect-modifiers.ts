// Turning an effect's Animation and Modulation modifiers on and off, and
// replacing their settings.

import {
  createDefaultAnimation,
  type EffectAnimation,
  normalizeEffectAnimation,
  supportsAnimation,
} from "../../fx-animation-defaults.ts";
import {
  createDefaultModulation,
  type EffectModulation,
  normalizeEffectModulation,
  supportsModulation,
} from "../../fx-modulation-defaults.ts";
import { updateEffect } from "./effect-edits.ts";
import type { SessionEffect } from "./types.ts";

// An effect modifier (Animation or Modulation) that can be turned on and
// off: the effect field holding its settings, whether an effect supports
// it, its defaults for an effect, and its settings normalized for an
// effect.
type EffectModifier<Key extends "animation" | "modulation"> = {
  key: Key;
  supports: (effectName: string) => boolean;
  createDefault: (effectName: string) => SessionEffect[Key];
  normalize: (
    settings: NonNullable<SessionEffect[Key]>,
    effectName: string,
  ) => SessionEffect[Key];
};

const ANIMATION_MODIFIER: EffectModifier<"animation"> = {
  key: "animation",
  supports: supportsAnimation,
  createDefault: createDefaultAnimation,
  normalize: normalizeEffectAnimation,
};

const MODULATION_MODIFIER: EffectModifier<"modulation"> = {
  key: "modulation",
  supports: supportsModulation,
  createDefault: createDefaultModulation,
  normalize: normalizeEffectModulation,
};

// `effect` with `modifier` turned on or off. Turning it on the first time
// fills in its defaults; turning it off keeps the settings for next time.
// Effects without support for it, or already so, are unchanged.
function withModifierEnabled<Key extends "animation" | "modulation">(
  effect: SessionEffect,
  modifier: EffectModifier<Key>,
  enabled: boolean,
): SessionEffect {
  const { key } = modifier;
  const settings = effect[key];
  if (
    !modifier.supports(effect.effectName) ||
    (settings?.enabled ?? false) === enabled
  ) {
    return effect;
  }
  const current = settings ?? modifier.createDefault(effect.effectName);
  return current ? { ...effect, [key]: { ...current, enabled } } : effect;
}

// `effect` with `modifier`'s settings replaced by `settings`. Effects
// without support for it, and settings that match the current ones, are
// unchanged.
function withModifierSettings<Key extends "animation" | "modulation">(
  effect: SessionEffect,
  modifier: EffectModifier<Key>,
  settings: NonNullable<SessionEffect[Key]>,
): SessionEffect {
  const { key } = modifier;
  const next = modifier.normalize(settings, effect.effectName);
  return !next || JSON.stringify(next) === JSON.stringify(effect[key])
    ? effect
    : { ...effect, [key]: next };
}

// Turns an effect's Animation modifier on or off. Turning it on the first
// time fills in the effect's animation defaults; turning it off keeps the
// settings for next time. Effects without animation support are unchanged.
export function setEffectAnimationEnabled(
  effects: SessionEffect[],
  effectId: string,
  enabled: boolean,
) {
  return updateEffect(effects, effectId, (effect) =>
    withModifierEnabled(effect, ANIMATION_MODIFIER, enabled),
  );
}

// Replaces an effect's animation settings, such as its mode or timing.
// Effects without animation support, and settings that match the current
// ones, are unchanged.
export function setEffectAnimation(
  effects: SessionEffect[],
  effectId: string,
  animation: EffectAnimation,
) {
  return updateEffect(effects, effectId, (effect) =>
    withModifierSettings(effect, ANIMATION_MODIFIER, animation),
  );
}

// Turns an audio effect's Modulation modifier on or off. Turning it on the
// first time fills in the effect's modulation defaults; turning it off keeps
// the settings for next time. Effects without modulation support are
// unchanged.
export function setEffectModulationEnabled(
  effects: SessionEffect[],
  effectId: string,
  enabled: boolean,
) {
  return updateEffect(effects, effectId, (effect) =>
    withModifierEnabled(effect, MODULATION_MODIFIER, enabled),
  );
}

// Replaces an audio effect's modulation settings, such as its mode or
// depth. Effects without modulation support, and settings that match the
// current ones, are unchanged.
export function setEffectModulation(
  effects: SessionEffect[],
  effectId: string,
  modulation: EffectModulation,
) {
  return updateEffect(effects, effectId, (effect) =>
    withModifierSettings(effect, MODULATION_MODIFIER, modulation),
  );
}
