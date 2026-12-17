// Migrations of effect parameters older builds saved: Colorize's Reactivity
// knob and the Order's Margin toggle.
import {
  isOrderEffectName,
  LEGACY_OUTER_MARGIN_KEY,
  MARGIN_KEY,
  parseCompositionOrder,
} from "./fx/effects/order/order.ts";
import { createDefaultAnimation } from "./fx-animation-defaults.ts";
import type { SessionEffect } from "./fx-stack.ts";

const COLORIZE_REACTIVITY_KEY = "_Reactivity";

// Colorize used to swing its hue on audio hits by its own Reactivity knob.
// The music moves an effect only through its Animation modifier now, so a
// Colorize saved with Reactivity above 0 and no animation opens with Reactive
// mode on, moving Hue Shift at that Reactivity, and keeps pulsing. The old
// knob is dropped either way, so it is not saved again.
export function migrateColorizeReactivity(effects: SessionEffect[]) {
  if (
    !effects.some(
      (effect) =>
        effect.effectName === "Colorize" &&
        effect.parameters.some(
          (parameter) => parameter.key === COLORIZE_REACTIVITY_KEY,
        ),
    )
  ) {
    return effects;
  }

  return effects.map((effect) => {
    const old = effect.parameters.find(
      (parameter) => parameter.key === COLORIZE_REACTIVITY_KEY,
    );
    if (effect.effectName !== "Colorize" || !old) {
      return effect;
    }

    const parameters = effect.parameters.filter(
      (parameter) => parameter !== old,
    );
    const reactivity = Math.min(
      1,
      old.numericValue ?? Number.parseFloat(old.value),
    );
    const defaults = createDefaultAnimation(effect.effectName);
    if (effect.animation || !defaults?.reactive || !(reactivity > 0)) {
      return { ...effect, parameters };
    }
    return {
      ...effect,
      parameters,
      animation: {
        ...defaults,
        mode: "reactive" as const,
        reactive: {
          ...defaults.reactive,
          reactivity: 1,
          amplitude: reactivity,
          parameters: ["_HueOffset"],
        },
      },
    };
  });
}

// The Order's Margin used to be an On/Off toggle that inset the
// arrangement by its spacing. An Order saved with it On opens with its
// Margin knob at its Spacing, so it looks the same; Off opens at 0. The old
// toggle is dropped either way, so it is not saved again.
export function migrateOrderOuterMargin(effects: SessionEffect[]) {
  if (
    !effects.some(
      (effect) =>
        isOrderEffectName(effect.effectName) &&
        effect.parameters.some(
          (parameter) => parameter.key === LEGACY_OUTER_MARGIN_KEY,
        ),
    )
  ) {
    return effects;
  }

  return effects.map((effect) => {
    const old = effect.parameters.find(
      (parameter) => parameter.key === LEGACY_OUTER_MARGIN_KEY,
    );
    if (!isOrderEffectName(effect.effectName) || !old) {
      return effect;
    }

    // Read as the compositor reads it, so it opens looking the same.
    const { margin = 0 } = parseCompositionOrder(effect.parameters);
    const parameters = effect.parameters.filter(
      (parameter) => parameter !== old && parameter.key !== MARGIN_KEY,
    );
    return {
      ...effect,
      parameters: margin
        ? [
            ...parameters,
            { key: MARGIN_KEY, value: String(margin), numericValue: margin },
          ]
        : parameters,
    };
  });
}
