// The device-panel view of one effect parameter: its stored value read
// against its definition, as a number, an option, or a string.

import type {
  FxEnumParameterDefinition,
  FxNumberParameterDefinition,
  FxParameterDefinition,
} from "../../fx-registry.ts";
import { parseFontChoice } from "../../text-fonts.ts";
import { drumRackBank, parseDrumRack } from "../effects/drum-rack/drum-rack.ts";
import { describeLut } from "../effects/lut/lut.ts";
import { taperPosition } from "../taper.ts";
import type { EffectParameter, FxDeviceParameter } from "./types.ts";

type FxStringLikeParameterDefinition = Exclude<
  FxParameterDefinition,
  FxNumberParameterDefinition | FxEnumParameterDefinition
>;

// Kinds whose value can be empty; the others fall back to their defaults.
const EMPTYABLE_KINDS = new Set(["text", "flags", "layers", "layer"]);

// How a string value reads in the device, by parameter kind.
const STRING_DISPLAYS: Partial<Record<string, (value: string) => string>> = {
  font: (value) => parseFontChoice(value).family,
  lut: describeLut,
  "drum-rack": (value) => drumRackBank(parseDrumRack(value)).name,
};

// The option of `available` nearest to `value` in the full `options` order.
function nearestOption(
  value: string,
  options: readonly string[],
  available: readonly string[],
) {
  const index = options.indexOf(value);
  let best = available[0] ?? value;
  for (const candidate of available) {
    if (
      Math.abs(options.indexOf(candidate) - index) <
      Math.abs(options.indexOf(best) - index)
    ) {
      best = candidate;
    }
  }
  return best;
}

function toStringDeviceParameter(
  definition: FxStringLikeParameterDefinition,
  stored: EffectParameter | undefined,
): FxDeviceParameter {
  // Text, style toggles and layers can be empty; paint and fonts fall
  // back to their defaults.
  const stringValue = EMPTYABLE_KINDS.has(definition.kind)
    ? (stored?.value ?? definition.defaultValue)
    : stored?.value.trim() || definition.defaultValue;
  const display = STRING_DISPLAYS[definition.kind];
  return {
    key: definition.key,
    label: definition.label,
    kind: definition.kind,
    value: 0,
    stringValue,
    min: 0,
    max: 0,
    defaultValue: definition.defaultValue,
    flags: definition.kind === "flags" ? definition.options : undefined,
    display: display ? display(stringValue) : stringValue,
  };
}

function toEnumDeviceParameter(
  definition: FxEnumParameterDefinition,
  stored: EffectParameter | undefined,
  read: (key: string) => string | undefined,
): FxDeviceParameter {
  const raw = stored?.value ?? definition.defaultValue;
  const option = definition.options.find(
    (candidate) => candidate.toLowerCase() === raw.trim().toLowerCase(),
  );
  const available = definition.optionsFor?.(read) ?? definition.options;
  const stringValue =
    option && !available.includes(option)
      ? nearestOption(option, definition.options, available)
      : (option ?? raw);
  const optionIndex = Math.max(0, available.indexOf(stringValue));
  return {
    key: definition.key,
    label: definition.label,
    kind: "enum",
    value: available.length > 1 ? optionIndex / (available.length - 1) : 0.5,
    stringValue,
    min: 0,
    max: Math.max(0, available.length - 1),
    defaultValue: definition.defaultValue,
    options: available.includes(stringValue)
      ? available
      : [...available, stringValue],
    menu: definition.menu,
    display: stringValue,
  };
}

function toNumberDeviceParameter(
  definition: FxNumberParameterDefinition,
  stored: EffectParameter | undefined,
): FxDeviceParameter {
  const numericValue =
    stored?.numericValue ??
    (stored ? Number.parseFloat(stored.value) : Number.NaN);
  const resolved = Number.isFinite(numericValue)
    ? numericValue
    : definition.defaultValue;
  return {
    key: definition.key,
    label: definition.label,
    kind: "number",
    value: taperPosition(
      resolved,
      definition.min,
      definition.max,
      definition.taper,
    ),
    numericValue: resolved,
    min: definition.min,
    max: definition.max,
    defaultValue: definition.defaultValue,
    step: definition.step,
    ...(definition.control && definition.control !== "knob"
      ? { control: definition.control }
      : {}),
    ...(definition.taper && definition.taper !== "linear"
      ? { taper: definition.taper }
      : {}),
    ...(definition.ticks ? { ticks: definition.ticks } : {}),
    ...(definition.wheel ? { wheel: definition.wheel } : {}),
    display: definition.format(resolved),
  };
}

export function toDeviceParameter(
  definition: FxParameterDefinition,
  stored: EffectParameter | undefined,
  read: (key: string) => string | undefined,
): FxDeviceParameter {
  if (definition.kind === "enum") {
    return toEnumDeviceParameter(definition, stored, read);
  }
  if (definition.kind === "number") {
    return toNumberDeviceParameter(definition, stored);
  }
  return toStringDeviceParameter(definition, stored);
}

// `parameters` with each color wheel's channels gathered into one control,
// its master's, in the master's place, listing the wheel's channels.
export function groupWheelChannels(parameters: FxDeviceParameter[]) {
  const wheels = new Map<string, FxDeviceParameter[]>();
  for (const parameter of parameters) {
    if (parameter.control === "wheel" && parameter.wheel) {
      const channels = wheels.get(parameter.wheel.name) ?? [];
      channels.push(parameter);
      wheels.set(parameter.wheel.name, channels);
    }
  }
  if (!wheels.size) {
    return parameters;
  }
  return parameters.flatMap((parameter) => {
    if (parameter.control !== "wheel" || !parameter.wheel) {
      return [parameter];
    }
    if (parameter.wheel.channel !== "y") {
      return [];
    }
    const channels = wheels.get(parameter.wheel.name) ?? [parameter];
    return [{ ...parameter, label: parameter.wheel.name, channels }];
  });
}
