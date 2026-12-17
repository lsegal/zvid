// A layer's effect stack is the ordered subset of the project's `effects`
// array that shares one `trackId` (a Layer id, a clip's `clip:<clipId>` or
// GLOBAL_EFFECT_TRACK_ID). Array order is stack order. The helpers here are pure: each returns a new
// `effects` array, or the same array when nothing changed so history
// commits can skip no-op edits.

import { createNewDeviceAnimation } from "../../fx-animation-defaults.ts";
import { cloneModulation } from "../../fx-modulation-defaults.ts";
import { cloneAnimation } from "./clip-stacks.ts";
import { createEffect, updateEffect } from "./effect-edits.ts";
import { isLayerLayoutEffect, isLayoutEffectName } from "./layer-fx.ts";
import type { EffectParameter, SessionEffect } from "./types.ts";

export {
  createEffect,
  findParameterDefinition,
  setEffectEnabled,
  setEffectParameter,
} from "./effect-edits.ts";
export {
  effectHistoryLabels,
  getEffectDisplayName,
} from "./effect-history-labels.ts";
export {
  setEffectAnimation,
  setEffectAnimationEnabled,
  setEffectModulation,
  setEffectModulationEnabled,
} from "./effect-modifiers.ts";
export {
  addEffect,
  moveEffect,
  moveEffectToStack,
} from "./effect-placement.ts";
export {
  copyLayerExclusions,
  pruneExcludedLayers,
} from "./excluded-layers.ts";
export {
  ensureGlobalOrder,
  ensureLayerLayouts,
  hasGlobalOrder,
} from "./stack-defaults.ts";

export function removeEffect(effects: SessionEffect[], effectId: string) {
  const index = effects.findIndex((effect) => effect.id === effectId);
  if (index < 0 || isLayerLayoutEffect(effects[index])) {
    return effects;
  }

  return [...effects.slice(0, index), ...effects.slice(index + 1)];
}

// Inserts a copy of an effect, with its parameters, bypass state, animation
// and modulation, right after the original in the same stack. A stack keeps a
// single Layout, so a Layout is never copied. A copy of an effect
// saved without animation gets the defaults, as a new effect would.
export function duplicateEffect(
  effects: SessionEffect[],
  effectId: string,
  id: string = crypto.randomUUID(),
) {
  const index = effects.findIndex((effect) => effect.id === effectId);
  if (index < 0 || isLayoutEffectName(effects[index].effectName)) {
    return effects;
  }

  const source = effects[index];
  const animation = source.animation
    ? cloneAnimation(source.animation)
    : createNewDeviceAnimation(source.effectName);
  const { defaulted: _defaulted, ...rest } = source;
  const copy: SessionEffect = {
    ...rest,
    id,
    parameters: source.parameters.map((parameter) => ({ ...parameter })),
    ...(animation ? { animation } : {}),
    ...(source.modulation
      ? { modulation: cloneModulation(source.modulation) }
      : {}),
  };
  return [...effects.slice(0, index + 1), copy, ...effects.slice(index + 1)];
}

// Whether `effect` is on, with `defaults`' animation and no modulation.
function modifiersAtDefaults(effect: SessionEffect, defaults: SessionEffect) {
  return (
    effect.enabled !== false &&
    JSON.stringify(defaults.animation) === JSON.stringify(effect.animation) &&
    !effect.modulation
  );
}

// Whether `current` holds exactly `parameters`' keys and values.
function parametersMatch(
  current: readonly EffectParameter[],
  parameters: readonly EffectParameter[],
) {
  return (
    parameters.length === current.length &&
    parameters.every((parameter) => {
      const match = current.find(
        (candidate) => candidate.key === parameter.key,
      );
      return (
        match?.value === parameter.value &&
        match.numericValue === parameter.numericValue
      );
    })
  );
}

// Puts an effect's parameters and animation back to the defaults, drops its
// modulation, and turns it back on. Unrecognized parameters are kept, since they have no default.
export function resetEffect(effects: SessionEffect[], effectId: string) {
  return updateEffect(effects, effectId, (effect) => {
    const defaults = createEffect(effect.trackId, effect.effectName, effect.id);
    const knownKeys = new Set(
      defaults.parameters.map((parameter) => parameter.key),
    );
    const parameters = [
      ...defaults.parameters,
      ...effect.parameters.filter((parameter) => !knownKeys.has(parameter.key)),
    ];
    if (
      modifiersAtDefaults(effect, defaults) &&
      parametersMatch(effect.parameters, parameters)
    ) {
      return effect;
    }

    const { animation: _animation, modulation: _modulation, ...rest } = effect;
    return {
      ...rest,
      parameters,
      enabled: true,
      ...(defaults.animation ? { animation: defaults.animation } : {}),
    };
  });
}
