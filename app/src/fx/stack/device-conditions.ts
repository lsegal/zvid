// Per-effect conditions a device shows: which parameters are visible or
// dimmed for the effect's current values, and the warnings on an Order or
// Text device.

import {
  hiddenLayerCount,
  isLayerArranged,
  isOrderEffectName,
  parseCompositionOrder,
} from "../../composition-order.ts";
import type {
  FxEffectDefinition,
  FxParameterDefinition,
  FxParameterVisibility,
} from "../../fx-registry.ts";
import { parseFontChoice } from "../../text-fonts.ts";
import { isTextEffectName } from "../../text-style.ts";
import { findParameterDefinition } from "./effect-edits.ts";
import type { SessionEffect } from "./types.ts";

// Whether the effect's current value of `condition.key` is one of
// `condition.values`: numerically for numbers, otherwise ignoring case.
export function matchesCondition(
  condition: FxParameterVisibility,
  definition: FxEffectDefinition,
  effect: SessionEffect,
) {
  const controlling = findParameterDefinition(definition, condition.key);
  const stored = effect.parameters.find(
    (candidate) => candidate.key === condition.key,
  );
  const value = (stored?.value ?? `${controlling?.defaultValue ?? ""}`)
    .trim()
    .toLowerCase();
  const numeric = stored?.numericValue ?? Number.parseFloat(value);
  return condition.values.some((candidate) =>
    Number.isFinite(numeric) && Number.isFinite(Number.parseFloat(candidate))
      ? Number.parseFloat(candidate) === numeric
      : candidate.toLowerCase() === value,
  );
}

// Whether a parameter with a `visibleWhen` condition shows for the effect's
// current values.
export function isParameterVisible(
  parameter: FxParameterDefinition,
  definition: FxEffectDefinition,
  effect: SessionEffect,
) {
  const condition = parameter.visibleWhen;
  return !condition || matchesCondition(condition, definition, effect);
}

// Whether a parameter with a `dimmedWhen` condition is dimmed for the
// effect's current values.
export function isParameterDimmed(
  parameter: FxParameterDefinition,
  definition: FxEffectDefinition,
  effect: SessionEffect,
) {
  const condition =
    "dimmedWhen" in parameter ? parameter.dimmedWhen : undefined;
  const conditions = condition ? [condition].flat() : [];
  return (
    conditions.length > 0 &&
    conditions.every((candidate) =>
      matchesCondition(candidate, definition, effect),
    )
  );
}

// Layers an enabled Order grid has no cell for, when there are any. Layers
// the Order excludes need no cell.
export function describeHiddenLayers(
  effect: SessionEffect,
  activeLayerIds: readonly string[],
) {
  if (effect.enabled === false || !isOrderEffectName(effect.effectName)) {
    return undefined;
  }

  const order = parseCompositionOrder(effect.parameters);
  const hidden = hiddenLayerCount(
    activeLayerIds.filter((id) => isLayerArranged(order, id)).length,
    order,
  );
  return hidden
    ? `${hidden} ${hidden === 1 ? "layer" : "layers"} hidden by grid`
    : undefined;
}

// The font of an enabled Text effect that could not be loaded, which is
// drawn in the default font instead.
export function describeMissingFont(
  effect: SessionEffect,
  missingFonts: ReadonlySet<string>,
) {
  if (effect.enabled === false || !isTextEffectName(effect.effectName)) {
    return undefined;
  }

  const stored = effect.parameters.find(
    (parameter) => parameter.key === "FontFamily",
  )?.value;
  const font = parseFontChoice(stored);
  const value = stored?.trim();
  return value && missingFonts.has(value)
    ? `Font not available: ${font.family}`
    : undefined;
}
