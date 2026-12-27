import { isOrderEffectName } from "../../composition-order.ts";
import { supportsAnimation } from "../../fx-animation-defaults.ts";
import { supportsModulation } from "../../fx-modulation-defaults.ts";
import {
  type FxEffectDefinition,
  type FxEffectScope,
  getEffectDefinition,
  getEffectDomain,
  getFallbackParameterDefinition,
  isEffectSupportedIn,
} from "../../fx-registry.ts";
import { isTextEffectName } from "../../text-style.ts";
import { GLOBAL_EFFECT_TRACK_ID, getTrackGroup } from "./clip-stacks.ts";
import {
  describeHiddenLayers,
  describeMissingFont,
  isParameterDimmed,
  isParameterVisible,
  matchesCondition,
} from "./device-conditions.ts";
import { groupWheelChannels, toDeviceParameter } from "./device-parameter.ts";
import { isLayerLayoutEffect } from "./layer-fx.ts";
import type { FxDevice, SessionEffect } from "./types.ts";

// The definitions of the effect's parameters: its definition's, then a
// fallback for each stored parameter the definition doesn't know.
function getParameterDefinitions(
  definition: FxEffectDefinition,
  effect: SessionEffect,
) {
  const knownKeys = new Set([
    ...definition.parameters.map((parameter) => parameter.key),
    ...(definition.retiredParameters ?? []),
  ]);
  return [
    ...definition.parameters,
    ...effect.parameters
      .filter((parameter) => !knownKeys.has(parameter.key))
      .map((parameter) =>
        getFallbackParameterDefinition(
          parameter.key,
          parameter.numericValue === undefined &&
            !Number.isFinite(Number.parseFloat(parameter.value))
            ? parameter.value
            : undefined,
        ),
      ),
  ];
}

// The device controls for the effect's visible parameters.
function toDeviceParameters(
  definition: FxEffectDefinition,
  effect: SessionEffect,
) {
  const read = (key: string) =>
    effect.parameters.find((stored) => stored.key === key)?.value;
  return groupWheelChannels(
    getParameterDefinitions(definition, effect)
      .filter(
        (parameter) =>
          !parameter.hidden &&
          isParameterVisible(parameter, definition, effect),
      )
      .map((parameter) => {
        const device = toDeviceParameter(
          parameter,
          effect.parameters.find((stored) => stored.key === parameter.key),
          read,
        );
        return isParameterDimmed(parameter, definition, effect)
          ? { ...device, dimmed: true }
          : device;
      }),
  );
}

// The knob row labels shown for the effect's current values.
function getKnobRows(definition: FxEffectDefinition, effect: SessionEffect) {
  return definition.knobRows?.flatMap((row) => {
    if (typeof row === "string") {
      return [row];
    }
    return matchesCondition(row.visibleWhen, definition, effect)
      ? [row.label]
      : [];
  });
}

const GROUP_SUBTITLES: Partial<Record<FxDevice["group"], string>> = {
  global: "Global stack",
  clip: "Clip",
};

function toDevice(
  effect: SessionEffect,
  layerName: string,
  activeLayerIds: readonly string[] = [],
  missingFonts: ReadonlySet<string> = new Set(),
  // The scope a clip stack's effects are checked against: "fxClip" for an
  // FX clip.
  clipScope: FxEffectScope = "clip",
): FxDevice {
  const definition = getEffectDefinition(effect.effectName);
  const group = getTrackGroup(effect.trackId);
  const scope = group === "clip" ? clipScope : group;
  const domain = getEffectDomain(definition);
  const knobRows = getKnobRows(definition, effect);

  return {
    id: effect.id,
    effectName: effect.effectName,
    name: definition.displayName,
    description: definition.description,
    subtitle: GROUP_SUBTITLES[group] ?? layerName,
    accent: definition.accent,
    group,
    domain,
    enabled: effect.enabled !== false,
    // Audio and MIDI effects carry Modulation instead of Animation.
    supportsAnimation:
      domain === "video" && supportsAnimation(effect.effectName),
    ...(effect.animation ? { animation: effect.animation } : {}),
    supportsModulation:
      (domain === "audio" || domain === "midi") &&
      supportsModulation(effect.effectName),
    ...(effect.modulation ? { modulation: effect.modulation } : {}),
    layerDefault: isLayerLayoutEffect(effect) || undefined,
    ...(knobRows ? { knobRows } : {}),
    ...(definition.knobColumns ? { knobColumns: definition.knobColumns } : {}),
    unsupported: !isEffectSupportedIn(effect.effectName, scope) || undefined,
    warning:
      describeHiddenLayers(effect, activeLayerIds) ??
      describeMissingFont(effect, missingFonts),
    parameters: toDeviceParameters(definition, effect),
  };
}

// Shown on an Order that isn't first on an FX clip's stack.
export const ORDER_RUNS_FIRST_NOTE =
  "Arranges the layers before the effects to its left";

// Devices for a layer: the layer's own stack, then the Global stack, then
// the selected clip's own stack (`clipTrackId`), which is processed first.
// Whether `device`, at `index` in an FX clip's stack, is an Order below the
// top with no other warning to show.
function isLateOrder(device: FxDevice, index: number) {
  return (
    index > 0 &&
    !device.warning &&
    !device.unsupported &&
    isOrderEffectName(device.effectName)
  );
}

export function mapSessionEffectsToDevices(
  effects: SessionEffect[],
  laneId: string | undefined,
  // Display name of the layer, such as "Layer 3"; defaults to its id.
  layerName = `Layer ${laneId}`,
  // Ids of the layers the compositor draws at the playhead, for the Order
  // grid warning.
  activeLayerIds: readonly string[] = [],
  // Fonts that could not be loaded, for the Text device's warning.
  missingFonts: ReadonlySet<string> = new Set(),
  // The selected clip's own stack, such as `clipEffectTrackId(clipId)`,
  // which is listed too.
  clipTrackId?: string,
  // "fxClip" when the selected clip is an FX clip.
  clipScope: FxEffectScope = "clip",
  // Ids of the layers beneath the selected FX clip at the playhead, for the
  // grid warning of an Order on its stack.
  clipLayerIds: readonly string[] = [],
  // Whether the selected clip is a text clip, the only kind a Text draws
  // on; left undefined when unknown, which marks no Text.
  clipIsText?: boolean,
) {
  const layerDevices = effects
    .filter((effect) => laneId !== undefined && effect.trackId === laneId)
    .map((effect) => toDevice(effect, layerName, [], missingFonts));
  const globalDevices = effects
    .filter((effect) => effect.trackId === GLOBAL_EFFECT_TRACK_ID)
    .map((effect) => toDevice(effect, layerName, activeLayerIds));
  const clipEffects = effects.filter(
    (effect) => effect.trackId === clipTrackId,
  );
  // The Text a text clip draws: its last enabled one.
  const drawnText = clipEffects.findLast(
    (effect) => effect.enabled !== false && isTextEffectName(effect.effectName),
  );
  const clipDevices = clipEffects
    .map((effect) =>
      markTextDevice(
        toDevice(
          effect,
          layerName,
          clipScope === "fxClip" ? clipLayerIds : [],
          missingFonts,
          clipScope,
        ),
        clipIsText,
        drawnText,
      ),
    )
    .map((device, index) =>
      // An FX clip arranges the layers beneath it before any of its other
      // effects run, wherever its Order sits in the stack.
      clipScope === "fxClip" && isLateOrder(device, index)
        ? { ...device, warning: ORDER_RUNS_FIRST_NOTE }
        : device,
    );
  return [...layerDevices, ...globalDevices, ...clipDevices];
}

// Shown on a text clip's Text that another, later enabled Text overrides.
export const TEXT_OVERRIDDEN_NOTE =
  "Not drawn: the clip shows its last enabled Text";

// A Text on a clip's stack draws only on a text clip, and only the last
// enabled one there: one elsewhere is unsupported, and a text clip's other
// enabled ones say they aren't drawn.
function markTextDevice(
  device: FxDevice,
  clipIsText: boolean | undefined,
  drawnText: SessionEffect | undefined,
): FxDevice {
  if (clipIsText === undefined || !isTextEffectName(device.effectName)) {
    return device;
  }
  if (!clipIsText) {
    return { ...device, unsupported: true };
  }
  return device.enabled && device.id !== drawnText?.id && !device.warning
    ? { ...device, warning: TEXT_OVERRIDDEN_NOTE }
    : device;
}
