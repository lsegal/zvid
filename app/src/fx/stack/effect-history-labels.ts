// Display names and history labels for effect edits.

import { getEffectDefinition } from "../../fx-registry.ts";
import { findParameterDefinition } from "./effect-edits.ts";

export function getEffectDisplayName(effectName: string) {
  return getEffectDefinition(effectName).displayName;
}

function getParameterLabel(effectName: string, key: string) {
  return (
    findParameterDefinition(getEffectDefinition(effectName), key)?.label ?? key
  );
}

// History labels for effect edits.
export const effectHistoryLabels = {
  parameter: (effectName: string, key: string) =>
    `Change ${getParameterLabel(effectName, key)}`,
  move: (effectName: string) => `Move ${getEffectDisplayName(effectName)}`,
  add: (effectName: string) => `Add ${getEffectDisplayName(effectName)}`,
  remove: (effectName: string) => `Remove ${getEffectDisplayName(effectName)}`,
  reset: (effectName: string) => `Reset ${getEffectDisplayName(effectName)}`,
  duplicate: (effectName: string) =>
    `Duplicate ${getEffectDisplayName(effectName)}`,
  cut: (effectName: string) => `Cut ${getEffectDisplayName(effectName)}`,
  paste: (effectName: string) => `Paste ${getEffectDisplayName(effectName)}`,
  clearAll: () => "Clear All Effects",
  enabled: (effectName: string, enabled: boolean) =>
    `${enabled ? "Enable" : "Bypass"} ${getEffectDisplayName(effectName)}`,
  animationEnabled: (effectName: string, enabled: boolean) =>
    `Turn Animation ${enabled ? "On" : "Off"} for ${getEffectDisplayName(effectName)}`,
  animation: (effectName: string) =>
    `Change ${getEffectDisplayName(effectName)} Animation`,
  modulationEnabled: (effectName: string, enabled: boolean) =>
    `Turn Modulation ${enabled ? "On" : "Off"} for ${getEffectDisplayName(effectName)}`,
  modulation: (effectName: string) =>
    `Change ${getEffectDisplayName(effectName)} Modulation`,
  layerFx: (layerName: string, enabled: boolean) =>
    `Turn FX ${enabled ? "On" : "Off"} for ${layerName}`,
};
