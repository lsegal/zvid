import { normalizeEffectAnimation } from "../../fx-animation-defaults.ts";
import { normalizeEffectModulation } from "../../fx-modulation-defaults.ts";
import type { ProjectSession } from "../../session.ts";
import type { SessionEffect } from "./types.ts";

export function mapEffects(source: ProjectSession["effects"]) {
  return (source ?? []).map<SessionEffect>((effect) => {
    const animation = normalizeEffectAnimation(
      effect.animation,
      effect.effectName,
    );
    const modulation = normalizeEffectModulation(
      effect.modulation,
      effect.effectName,
    );
    return {
      id: effect.id,
      trackId: effect.trackId,
      effectName: effect.effectName,
      parameters: Object.entries(effect.parameters ?? {}).map(
        ([key, value]) => {
          // Session files are never checked against the types, so a value
          // that isn't a string or number reads as 0.
          const floatValue =
            typeof value?.floatValue === "number"
              ? value.floatValue
              : undefined;
          return {
            key,
            value:
              typeof value?.stringValue === "string"
                ? value.stringValue
                : formatStoredNumber(floatValue ?? 0),
            numericValue: floatValue,
          };
        },
      ),
      // Sessions without the flag, including every Layers session, are on.
      enabled: effect.enabled !== false,
      ...(animation ? { animation } : {}),
      ...(modulation ? { modulation } : {}),
      ...(effect.defaulted === true ? { defaulted: true } : {}),
    };
  });
}

export function formatStoredNumber(value: number) {
  return value.toFixed(3);
}
