// Shared building blocks for the pure effect-stack edits in ops.ts: new
// parameters and effects with the registry defaults, single-effect updates,
// and where an effect lands in a stack.

import { isOrderEffectName } from "../../composition-order.ts";
import { createNewDeviceAnimation } from "../../fx-animation-defaults.ts";
import {
  type FxEffectDefinition,
  type FxParameterDefinition,
  getEffectDefinition,
  getFallbackParameterDefinition,
  isDisplayParameter,
} from "../../fx-registry.ts";
import { formatStoredNumber } from "./session-mapping.ts";
import type { EffectParameter, SessionEffect } from "./types.ts";

export function findParameterDefinition(
  definition: FxEffectDefinition,
  key: string,
) {
  return definition.parameters.find((parameter) => parameter.key === key);
}

function createParameter(
  definition: FxParameterDefinition,
  value: number | string,
  clampToRange = true,
): EffectParameter {
  if (definition.kind !== "number" || typeof value === "string") {
    return { key: definition.key, value: `${value}` };
  }

  const clamped = clampToRange
    ? Math.max(definition.min, Math.min(definition.max, value))
    : value;
  return {
    key: definition.key,
    value: formatStoredNumber(clamped),
    numericValue: clamped,
  };
}

export function getStack(effects: SessionEffect[], trackId: string) {
  return effects.filter((effect) => effect.trackId === trackId);
}

// The index in `effects` for an effect inserted at `stackIndex` within
// `stack`, the effects of one stack in `effects`: before the effect now
// there, else after the stack's last effect, else at the end.
export function stackInsertIndex(
  effects: SessionEffect[],
  stack: SessionEffect[],
  stackIndex: number,
) {
  if (stackIndex < stack.length) {
    return effects.indexOf(stack[stackIndex]);
  }
  if (stack.length) {
    return effects.indexOf(stack[stack.length - 1]) + 1;
  }
  return effects.length;
}

export function updateEffect(
  effects: SessionEffect[],
  effectId: string,
  updater: (effect: SessionEffect) => SessionEffect,
) {
  const index = effects.findIndex((effect) => effect.id === effectId);
  if (index < 0) {
    return effects;
  }

  const current = effects[index];
  const next = updater(current);
  if (next === current) {
    return effects;
  }

  // An edited effect is the user's own, no longer a defaulted one.
  const { defaulted: _defaulted, ...edited } = next;
  const result = effects.slice();
  result[index] = edited;
  return result;
}

export function setEffectParameter(
  effects: SessionEffect[],
  effectId: string,
  key: string,
  value: number | string,
) {
  if (typeof value === "number" && !Number.isFinite(value)) {
    return effects;
  }

  return updateEffect(effects, effectId, (effect) => {
    // Unrecognized parameters have no known range, so they are not clamped.
    const knownDefinition = findParameterDefinition(
      getEffectDefinition(effect.effectName),
      key,
    );
    const definition =
      knownDefinition ??
      getFallbackParameterDefinition(
        key,
        typeof value === "string" ? value : undefined,
      );
    const nextParameter = createParameter(
      definition,
      value,
      Boolean(knownDefinition),
    );
    const index = effect.parameters.findIndex(
      (parameter) => parameter.key === key,
    );
    const current = effect.parameters[index];
    if (
      current &&
      current.value === nextParameter.value &&
      current.numericValue === nextParameter.numericValue
    ) {
      return effect;
    }

    const parameters =
      index < 0
        ? [...effect.parameters, nextParameter]
        : effect.parameters.map((parameter, parameterIndex) =>
            parameterIndex === index ? nextParameter : parameter,
          );
    return { ...effect, parameters };
  });
}

export function setEffectEnabled(
  effects: SessionEffect[],
  effectId: string,
  enabled: boolean,
) {
  return updateEffect(effects, effectId, (effect) =>
    (effect.enabled !== false) === enabled ? effect : { ...effect, enabled },
  );
}

// `effects` with every Order on the `trackId` stack bypassed. A stack
// arranges its layers one way, so a new or moved-in Order bypasses the ones
// already there, which stay to be switched back on.
export function bypassStackOrders(effects: SessionEffect[], trackId: string) {
  let current = effects;
  for (const existing of getStack(effects, trackId)) {
    if (isOrderEffectName(existing.effectName)) {
      current = setEffectEnabled(current, existing.id, false);
    }
  }
  return current;
}

// A new effect with the registry defaults. Effects that support animation
// come with their Animation modifier at its defaults, turned on unless the
// effect is added with it off (see `createNewDeviceAnimation`).
export function createEffect(
  trackId: string,
  effectName: string,
  id: string = crypto.randomUUID(),
): SessionEffect {
  const definition = getEffectDefinition(effectName);
  const animation = createNewDeviceAnimation(effectName);
  return {
    id,
    trackId,
    effectName,
    // A display, such as Scopes' waveform, stores nothing.
    parameters: definition.parameters
      .filter((parameter) => !isDisplayParameter(parameter))
      .map((parameter) => createParameter(parameter, parameter.defaultValue)),
    enabled: true,
    ...(animation ? { animation } : {}),
  };
}
