import {
  type FxEnumParameterDefinition,
  type FxNumberParameterDefinition,
  getEffectDefinition,
} from "../../fx-registry.ts";
import { formatStoredNumber } from "./session-mapping.ts";
import type { EffectParameter, SessionEffect } from "./types.ts";

// Session files are parsed JSON that is never checked against the types, so
// an opened session's effects get the same limits every other way of
// setting a value applies: numbers are clamped to their parameter's range,
// with a non-finite number taking the default, and an enum value that isn't
// one of its options, or another spelling the effect reads as one, takes
// the default. Parameters that are already valid,
// and those of effects or keys the registry doesn't know, are kept as they
// are.
export function clampSessionEffectParameters(effects: SessionEffect[]) {
  let changed = false;
  const result = effects.map((effect) => {
    const definition = getEffectDefinition(effect.effectName);
    if (!definition.known) {
      return effect;
    }
    let effectChanged = false;
    const parameters = effect.parameters.map((parameter) => {
      const parameterDefinition = definition.parameters.find(
        (candidate) => candidate.key === parameter.key,
      );
      const next =
        parameterDefinition?.kind === "number"
          ? clampNumber(parameter, parameterDefinition)
          : parameterDefinition?.kind === "enum"
            ? checkOption(parameter, parameterDefinition)
            : parameter;
      if (next !== parameter) {
        effectChanged = true;
      }
      return next;
    });
    if (!effectChanged) {
      return effect;
    }
    changed = true;
    return { ...effect, parameters };
  });
  return changed ? result : effects;
}

function clampNumber(
  parameter: EffectParameter,
  definition: FxNumberParameterDefinition,
): EffectParameter {
  const raw =
    typeof parameter.numericValue === "number"
      ? parameter.numericValue
      : Number.parseFloat(parameter.value);
  const value = Number.isFinite(raw)
    ? Math.max(definition.min, Math.min(definition.max, raw))
    : definition.defaultValue;
  if (value === raw) {
    return parameter;
  }
  return {
    key: parameter.key,
    value: formatStoredNumber(value),
    numericValue: value,
  };
}

function checkOption(
  parameter: EffectParameter,
  definition: FxEnumParameterDefinition,
): EffectParameter {
  const wanted = parameter.value.trim().toLowerCase();
  if (definition.options.some((option) => option.toLowerCase() === wanted)) {
    return parameter;
  }
  // A numeric option saved as a number, such as Phaser Stages 4.
  const numbered =
    typeof parameter.numericValue === "number"
      ? definition.options.find(
          (option) => option === String(parameter.numericValue),
        )
      : undefined;
  return {
    key: parameter.key,
    value:
      numbered ??
      definition.readOption?.(parameter.value, parameter.numericValue) ??
      definition.defaultValue,
  };
}
