// Adding effects to a stack and moving them within or between stacks.

import { isOrderEffectName } from "../../composition-order.ts";
import { type FxEffectScope, isEffectSupportedIn } from "../../fx-registry.ts";
import { GLOBAL_EFFECT_TRACK_ID, getTrackGroup } from "./clip-stacks.ts";
import {
  bypassStackOrders,
  createEffect,
  getStack,
  stackInsertIndex,
} from "./effect-edits.ts";
import { isContentEffectName, isLayoutEffectName } from "./layer-fx.ts";
import type { SessionEffect } from "./types.ts";

// Moves an effect to `toIndex` within its own stack. `toIndex` counts only
// effects with the same `trackId` and is clamped to the stack. Passing a
// different `toTrackId` is a cross-stack move, which is rejected.
export function moveEffect(
  effects: SessionEffect[],
  effectId: string,
  toIndex: number,
  toTrackId?: string,
) {
  const effect = effects.find((candidate) => candidate.id === effectId);
  if (!effect || (toTrackId !== undefined && toTrackId !== effect.trackId)) {
    return effects;
  }

  const stack = getStack(effects, effect.trackId);
  const fromIndex = stack.indexOf(effect);
  const targetIndex = Math.max(
    0,
    Math.min(stack.length - 1, Math.trunc(toIndex)),
  );
  if (fromIndex === targetIndex || !Number.isFinite(toIndex)) {
    return effects;
  }

  // A moved effect is the user's own, no longer a defaulted one.
  const { defaulted: _defaulted, ...moved } = effect;
  const reordered = stack.slice();
  reordered.splice(fromIndex, 1);
  reordered.splice(targetIndex, 0, moved);

  // Other stacks keep their slots; this stack's slots get the new order.
  let stackIndex = 0;
  return effects.map((candidate) =>
    candidate.trackId === effect.trackId ? reordered[stackIndex++] : candidate,
  );
}

// Whether `effect` can move onto the `toTrackId` stack of `scope`.
function canMoveToStack(
  effect: SessionEffect,
  toTrackId: string,
  scope: FxEffectScope,
) {
  return (
    effect.trackId !== toTrackId &&
    !isContentEffectName(effect.effectName) &&
    isEffectSupportedIn(effect.effectName, scope)
  );
}

// Moves an effect onto another stack, ahead of `beforeId` or else at its
// end, with its parameters, bypass state, animation and modulation. Only
// effects designed for the target's `scope` can move there, and the content
// effects that define a layer or clip (Layout, Color, Text) stay where they
// are.
export function moveEffectToStack(
  effects: SessionEffect[],
  effectId: string,
  toTrackId: string,
  beforeId?: string,
  scope: FxEffectScope = getTrackGroup(toTrackId),
) {
  const effect = effects.find((candidate) => candidate.id === effectId);
  if (!effect || !canMoveToStack(effect, toTrackId, scope)) {
    return effects;
  }

  let current = effects.filter((candidate) => candidate !== effect);
  // A stack arranges its layers one way: an Order moved in bypasses the
  // ones already there, as a new one would.
  if (isOrderEffectName(effect.effectName) && effect.enabled) {
    current = bypassStackOrders(current, toTrackId);
  }

  const stack = getStack(current, toTrackId);
  const before = stack.find((candidate) => candidate.id === beforeId);
  if (beforeId !== undefined && !before) {
    return effects;
  }

  const insertAt = stackInsertIndex(
    current,
    stack,
    before ? stack.indexOf(before) : stack.length,
  );

  // A moved effect is the user's own, no longer a defaulted one.
  const { defaulted: _defaulted, ...rest } = effect;
  const moved = { ...rest, trackId: toTrackId };
  return [...current.slice(0, insertAt), moved, ...current.slice(insertAt)];
}

// Whether the `trackId` stack, `stack`, can't take another Layout. Layout
// is per layer or clip: never on the Global stack, and one per stack.
function rejectsLayout(trackId: string, stack: SessionEffect[]) {
  return (
    trackId === GLOBAL_EFFECT_TRACK_ID ||
    stack.some((effect) => isLayoutEffectName(effect.effectName))
  );
}

// Inserts a new effect with the registry defaults at `atIndex` within the
// `trackId` stack, or at the end of the stack when omitted. `scope` is the
// stack's scope when the track alone doesn't tell: "fxClip" for an FX
// clip's own stack.
export function addEffect(
  effects: SessionEffect[],
  trackId: string,
  effectName: string,
  atIndex?: number,
  id?: string,
  scope: FxEffectScope = getTrackGroup(trackId),
) {
  // Only effects designed for the stack can be added to it: Transform
  // places one layer, so never on the Global stack, and Order arranges
  // several layers at once, so only on the Global stack or an FX clip.
  if (!isEffectSupportedIn(effectName, scope)) {
    return effects;
  }

  // A stack arranges its layers one way: a new Order bypasses the ones
  // already there, which stay to be switched back on.
  const current = isOrderEffectName(effectName)
    ? bypassStackOrders(effects, trackId)
    : effects;
  const stack = getStack(current, trackId);

  if (isLayoutEffectName(effectName) && rejectsLayout(trackId, stack)) {
    return effects;
  }

  const effect = createEffect(trackId, effectName, id);
  const stackIndex =
    atIndex === undefined || !Number.isFinite(atIndex)
      ? stack.length
      : Math.max(0, Math.min(stack.length, Math.trunc(atIndex)));
  const insertAt = stackInsertIndex(current, stack, stackIndex);
  return [...current.slice(0, insertAt), effect, ...current.slice(insertAt)];
}
