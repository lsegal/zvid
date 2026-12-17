// Migrations of saved effect stacks: renamed effects, the default Order,
// and Modulation and Animation settings saved by older builds.
import { HIGH_CUT_EFFECT_NAME } from "./fx/effects/high-cut/high-cut.ts";
import { LOW_CUT_EFFECT_NAME } from "./fx/effects/low-cut/low-cut.ts";
import { normalizeEffectAnimation } from "./fx-animation-defaults.ts";
import { normalizeEffectModulation } from "./fx-modulation-defaults.ts";
import { ensureGlobalOrder, type SessionEffect } from "./fx-stack.ts";

// Effects that have been renamed, by the name older sessions saved.
const RENAMED_EFFECTS: ReadonlyMap<string, string> = new Map([
  ["Low Pass", HIGH_CUT_EFFECT_NAME],
  ["High Pass", LOW_CUT_EFFECT_NAME],
]);

// Low Pass is High Cut and High Pass is Low Cut now. A session saved with
// an old name opens with the effect under its new one, with the same
// parameters, so it sounds the same and is saved under the new name.
export function migrateRenamedEffects(effects: SessionEffect[]) {
  if (!effects.some((effect) => RENAMED_EFFECTS.has(effect.effectName))) {
    return effects;
  }

  return effects.map((effect) => {
    const effectName = RENAMED_EFFECTS.get(effect.effectName);
    return effectName ? { ...effect, effectName } : effect;
  });
}

// Sessions saved before layers could overlap had no Order effect and were
// arranged in Vertical bands anyway. Opening one adds that Order so it looks
// the same, so it comes without animation. A session saved since carries
// `orderDefaulted` and opens with its Global stack as saved, so an Order the
// user removed stays removed.
export function migrateDefaultOrder(
  effects: SessionEffect[],
  orderDefaulted: boolean | undefined,
) {
  if (orderDefaulted === true) {
    return effects;
  }

  const migrated = ensureGlobalOrder(effects);
  return migrated === effects
    ? effects
    : migrated.map((effect) => {
        if (effects.includes(effect)) {
          return effect;
        }
        const { animation: _animation, ...rest } = effect;
        return rest;
      });
}

// Audio effects' Modulation as a workspace snapshot saved it, filled in from
// each effect's defaults where something is missing or malformed. Settings
// on an effect that doesn't support modulation are dropped. Snapshots from
// before Modulation have none, and load unchanged.
export function migrateEffectModulation(
  effects: SessionEffect[],
): SessionEffect[] {
  if (!effects.some((effect) => "modulation" in effect)) {
    return effects;
  }

  return effects.map((effect) => {
    if (!("modulation" in effect)) {
      return effect;
    }
    const { modulation: raw, ...rest } = effect;
    const modulation = normalizeEffectModulation(raw, effect.effectName);
    return modulation ? { ...rest, modulation } : rest;
  });
}

// Effects' Animation as a workspace snapshot or a peer saved it, filled in
// from each effect's defaults the way a session file's is. Reactive settings
// saved before Reactivity became a threshold get their Amplitude, and
// settings on an effect that doesn't support animation are dropped.
// Restored history shares effects between snapshots, so each is normalized
// once and stays shared.
const migratedAnimations = new WeakMap<SessionEffect, SessionEffect>();

export function migrateEffectAnimation(
  effects: SessionEffect[],
): SessionEffect[] {
  if (!effects.some((effect) => "animation" in effect)) {
    return effects;
  }

  return effects.map((effect) => {
    if (!("animation" in effect)) {
      return effect;
    }
    let migrated = migratedAnimations.get(effect);
    if (!migrated) {
      const { animation: raw, ...rest } = effect;
      const animation = normalizeEffectAnimation(raw, effect.effectName);
      migrated = animation ? { ...rest, animation } : rest;
      migratedAnimations.set(effect, migrated);
    }
    return migrated;
  });
}
