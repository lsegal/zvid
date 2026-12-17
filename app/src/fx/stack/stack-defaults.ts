// Migrations that give a session the effects every stack expects: a Layout
// per layer and an Order on the Global stack.

import {
  isOrderEffectName,
  ORDER_EFFECT_NAME,
} from "../../composition-order.ts";
import { GLOBAL_EFFECT_TRACK_ID } from "./clip-stacks.ts";
import { addEffect } from "./effect-placement.ts";
import { isLayoutEffectName, LAYOUT_EFFECT_NAME } from "./layer-fx.ts";
import type { SessionEffect } from "./types.ts";

// `id` when no effect has it yet, else a fresh one. A stable id keeps
// collaborating peers that add the same effect in agreement.
function unusedStableId(effects: readonly SessionEffect[], id: string) {
  return effects.some((effect) => effect.id === id) ? crypto.randomUUID() : id;
}

// `layout` with `inherited`'s parameters, plus its own that `inherited`
// lacks.
function inheritLayout(layout: SessionEffect, inherited: SessionEffect) {
  const knownKeys = new Set(
    inherited.parameters.map((parameter) => parameter.key),
  );
  return {
    ...layout,
    parameters: [
      ...inherited.parameters.map((parameter) => ({ ...parameter })),
      ...layout.parameters.filter((parameter) => !knownKeys.has(parameter.key)),
    ],
  };
}

function hasLayout(effects: readonly SessionEffect[], trackId: string) {
  return effects.some(
    (effect) =>
      effect.trackId === trackId && isLayoutEffectName(effect.effectName),
  );
}

// Gives each of `laneIds` its own Layout effect at the start of its stack
// and removes Layout from the Global stack. Sessions from before Layout was
// per layer could hold one global Layout for every layer, so layers without
// their own copy its parameters (the last enabled one, as it used to win),
// or else get the defaults. Returns `effects` itself when nothing changed.
export function ensureLayerLayouts(
  effects: SessionEffect[],
  laneIds: readonly string[],
) {
  const globalLayouts = effects.filter(
    (effect) =>
      effect.trackId === GLOBAL_EFFECT_TRACK_ID &&
      isLayoutEffectName(effect.effectName),
  );
  const inherited = globalLayouts.findLast(
    (effect) => effect.enabled !== false,
  );
  let result = globalLayouts.length
    ? effects.filter((effect) => !globalLayouts.includes(effect))
    : effects;

  for (const laneId of laneIds) {
    if (hasLayout(result, laneId)) {
      continue;
    }

    const id = unusedStableId(result, `layout-${laneId}`);
    result = addEffect(result, laneId, LAYOUT_EFFECT_NAME, 0, id);
    if (inherited) {
      const index = result.findIndex((effect) => effect.id === id);
      result[index] = inheritLayout(result[index], inherited);
    }
  }

  return result;
}

// Adds an Order effect with its defaults (Vertical, no spacing) at the start
// of the Global stack when the stack has none, enabled or bypassed, so the
// layers keep their stacked bands. Returns `effects` itself when nothing
// changed.
export function ensureGlobalOrder(effects: SessionEffect[]) {
  if (hasGlobalOrder(effects)) {
    return effects;
  }

  const id = unusedStableId(effects, "order-global");
  return addEffect(effects, GLOBAL_EFFECT_TRACK_ID, ORDER_EFFECT_NAME, 0, id);
}

// True when the Global stack holds an Order effect, enabled or bypassed.
export function hasGlobalOrder(effects: readonly SessionEffect[]) {
  return effects.some(
    (effect) =>
      effect.trackId === GLOBAL_EFFECT_TRACK_ID &&
      isOrderEffectName(effect.effectName),
  );
}
