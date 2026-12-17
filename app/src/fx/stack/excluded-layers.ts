// Keeping each Order's stored excluded layers in step with the session's
// layers.

import {
  EXCLUDED_LAYERS_KEY,
  isOrderEffectName,
  parseLayerIdList,
  pruneLayerIdList,
  serializeLayerIdList,
} from "../../composition-order.ts";
import type { EffectParameter } from "./types.ts";

type OrderLike = { effectName: string; parameters: EffectParameter[] };

// `effect` with its stored excluded layers passed through `update`, or
// `effect` itself when they are unchanged or it is not an Order.
function updateEffectExclusions<T extends OrderLike>(
  effect: T,
  update: (value: string) => string,
): T {
  if (!isOrderEffectName(effect.effectName)) {
    return effect;
  }

  let changed = false;
  const parameters = effect.parameters.map((parameter) => {
    if (parameter.key !== EXCLUDED_LAYERS_KEY) {
      return parameter;
    }
    const value = update(parameter.value);
    if (value === parameter.value) {
      return parameter;
    }
    changed = true;
    return { key: parameter.key, value };
  });
  return changed ? { ...effect, parameters } : effect;
}

// The effects with each Order's stored excluded layers passed through
// `update`. Returns `effects` itself when nothing changed.
function updateExcludedLayers<T extends OrderLike>(
  effects: T[],
  update: (value: string) => string,
) {
  const result = effects.map((effect) =>
    updateEffectExclusions(effect, update),
  );
  return result.some((effect, index) => effect !== effects[index])
    ? result
    : effects;
}

// The effects with each Order's excluded layers limited to `layerIds`, the
// layers that still exist. Effects with nothing to drop are kept as they
// are.
export function pruneExcludedLayers<T extends OrderLike>(
  effects: T[],
  layerIds: Iterable<string>,
) {
  const existing = [...layerIds];
  return updateExcludedLayers(effects, (value) =>
    pruneLayerIdList(value, existing),
  );
}

// The effects with layer `copyId` excluded from each Order that excludes
// `layerId`, the layer it was copied from.
export function copyLayerExclusions<T extends OrderLike>(
  effects: T[],
  layerId: string,
  copyId: string,
) {
  return updateExcludedLayers(effects, (value) => {
    const ids = parseLayerIdList(value);
    return ids.includes(layerId)
      ? serializeLayerIdList([...ids, copyId])
      : value;
  });
}
