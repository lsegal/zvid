// Pure helpers for the horizontal FX device chain: which devices show in
// which group, how knob values are formatted, and the per-device collapse
// state that is kept in localStorage.

import { parseLayerIdList, serializeLayerIdList } from "./composition-order.ts";
import { formatShapePercent } from "./fx/effects/transient-shaper/transient-shaper.ts";
import { formatPercent, formatSignedPercent } from "./fx/params.ts";
import {
  FX_EFFECT_DEFINITIONS,
  type FxEffectCategory,
  type FxEffectDefinition,
  type FxEffectDomain,
  type FxEffectScope,
  formatRawNumber,
  getEffectDefinition,
  getEffectDomain,
  isEffectSupportedIn,
} from "./fx-registry.ts";
import {
  type FxDevice,
  type FxDeviceGroup,
  type FxDeviceParameter,
  isContentEffectName,
  isLayoutEffectName,
} from "./fx-stack.ts";
import { TEXT_CLIP_KIND } from "./text-clip.ts";
import { isTextEffectName } from "./text-style.ts";

export const FX_COLLAPSED_STORAGE_KEY = "zvid-fx-collapsed-devices";

type KeyValueStorage = Pick<Storage, "getItem" | "setItem">;

export type FxChainGroups = {
  global: FxDevice[];
  layer: FxDevice[];
  clip: FxDevice[];
};

// The chain's sections, left to right.
export const FX_CHAIN_SECTIONS: readonly FxDeviceGroup[] = [
  "global",
  "layer",
  "clip",
];

// Splits the devices for the selection into the Global stack, the layer's
// own stack and the selected clip's own stack. An audio or MIDI clip has no
// picture, so it shows only the audio and MIDI devices.
export function groupChainDevices(
  devices: FxDevice[],
  kind: string | undefined,
): FxChainGroups {
  const shown =
    kind === "audio" || kind === "midi"
      ? devices.filter((device) => device.domain !== "video")
      : devices;
  return {
    global: shown.filter((device) => device.group === "global"),
    layer: shown.filter((device) => device.group === "layer"),
    clip: shown.filter((device) => device.group === "clip"),
  };
}

// The FX panel's title: the selected clip and its layer, else the selected
// layer, else the Global stack alone.
export function getFxPanelTitle(
  layerName: string | undefined,
  clipName: string | undefined,
) {
  if (!layerName) {
    return "Global Effects";
  }
  return clipName
    ? `Clip ${clipName} Effects (${layerName})`
    : `${layerName} Effects`;
}

// What a clip is called in the FX panel: its label, or else the first line
// of its text, so an unnamed clip still reads as one.
export function getFxClipName(label: string, textPreview = "") {
  return label.trim() || textPreview.trim() || "Untitled";
}

// Effects the `group` add menu offers: the known ones designed for that
// stack, except on a layer those every layer is already given (Layout), and
// a Layout once the stack (`stack`) has one. An FX clip's stack is the
// "fxClip" scope. An audio clip's menus offer only audio effects, and a
// MIDI clip's (`kind` "midi") audio and, on its own stack and its track's,
// MIDI effects. A source track without media shown on its own (`kind`
// "midiTrack") offers MIDI effects on its stack, as no other stack does.
// Text draws only on a text clip (`kind` "text"), which already has one.
export function addableEffectsFor(
  group: FxEffectScope,
  kind: string | undefined = undefined,
  stack: readonly Pick<FxDevice, "effectName">[] = [],
) {
  return FX_EFFECT_DEFINITIONS.filter(
    (definition) =>
      isListedIn(definition, group) &&
      canPlaceDevice(definition.effectName, group, stack, kind) &&
      definition.scopes.includes(group) &&
      isOfferedFor(getEffectDomain(definition), group, kind),
  );
}

// Whether a known effect is listed in `group`'s menus: a layer's default
// effects, always on its stack, are not offered again.
function isListedIn(
  definition: { known: boolean; layerDefault?: boolean },
  group: FxEffectScope,
) {
  return definition.known && !(definition.layerDefault && group === "layer");
}

function isOfferedFor(
  domain: FxEffectDomain,
  group: FxEffectScope,
  kind: string | undefined,
) {
  if (domain === "midi") {
    return (
      (kind === "midi" && (group === "clip" || group === "layer")) ||
      (kind === "midiTrack" && group === "layer")
    );
  }
  return (kind !== "audio" && kind !== "midi") || domain === "audio";
}

// The add menus' category submenus, in menu order: the video ones, the
// audio ones, then the MIDI one.
export const FX_EFFECT_CATEGORIES: readonly {
  category: FxEffectCategory;
  label: string;
}[] = [
  { category: "transform", label: "Transform" },
  { category: "color", label: "Color" },
  { category: "blur", label: "Blur" },
  { category: "distort", label: "Distort" },
  { category: "glitch", label: "Glitch" },
  { category: "stylize", label: "Stylize" },
  { category: "text", label: "Text" },
  { category: "volume", label: "Volume & Stereo" },
  { category: "eq", label: "EQ & Filter" },
  { category: "dynamics", label: "Dynamics" },
  { category: "modulation", label: "Modulation & Delay" },
  { category: "distortion", label: "Distortion" },
  { category: "utility", label: "Utility" },
  { category: "midi", label: "MIDI" },
];

export type FxAddMenuCategory = {
  category: FxEffectCategory;
  label: string;
  effects: FxEffectDefinition[];
};

// The add menu's groups: the MIDI effects, the video ones, then the audio
// ones, each in menu order and split into categories in FX_EFFECT_CATEGORIES order. Empty
// groups and categories are left out.
export function groupAddableEffects(
  definitions: readonly FxEffectDefinition[],
): {
  domain: FxEffectDomain;
  label: string;
  effects: FxEffectDefinition[];
  categories: FxAddMenuCategory[];
}[] {
  return (
    [
      { domain: "midi", label: "MIDI" },
      { domain: "video", label: "Video" },
      { domain: "audio", label: "Audio" },
    ] as const
  )
    .map((group) => {
      const effects = definitions.filter(
        (definition) => getEffectDomain(definition) === group.domain,
      );
      return {
        ...group,
        effects,
        categories: FX_EFFECT_CATEGORIES.map((entry) => ({
          ...entry,
          effects: effects.filter(
            (definition) => definition.category === entry.category,
          ),
        })).filter((entry) => entry.effects.length > 0),
      };
    })
    .filter((group) => group.effects.length > 0);
}

export function getParameterFormat(effectName: string, key: string) {
  const definition = getEffectDefinition(effectName).parameters.find(
    (parameter) => parameter.key === key,
  );
  return definition?.kind === "number" ? definition.format : formatRawNumber;
}

// Formats that read a 0–1 value out as a percentage.
const PERCENT_FORMATS: ReadonlySet<(value: number) => string> = new Set([
  formatPercent,
  formatSignedPercent,
  formatShapePercent,
]);

// What a parameter's readout multiplies its value by, so typing a value
// into its knob uses the readout's units: 100 for a percentage.
export function getParameterDisplayScale(effectName: string, key: string) {
  return PERCENT_FORMATS.has(getParameterFormat(effectName, key)) ? 100 : 1;
}

// Knobs fill at most two rows left to right, and never fewer than two
// columns unless there is only one knob.
export function knobColumnCount(knobCount: number) {
  return knobCount <= 1 ? 1 : Math.max(2, Math.ceil(knobCount / 2));
}

// Devices with more full-width controls than this, such as Text, lay them
// out in columns so they fit the panel's height.
const MAX_CONTROL_ROWS = 2;

export function usesColumnLayout(controlCount: number) {
  return controlCount > MAX_CONTROL_ROWS;
}

// Splits a device's parameters into the full-width controls (enums), which
// sit on their own rows first, and the knobs that fill the grid below them.
// A color listed after a knob, such as the Order's Border after Spacing,
// sits in the knob grid beside it instead, as does a curve listed after
// them, such as Levels' after its wheels.
export function splitDeviceParameters(parameters: FxDeviceParameter[]) {
  const firstKnob = parameters.findIndex(
    (parameter) => parameter.kind === "number",
  );
  const followsKnob = (parameter: FxDeviceParameter) =>
    parameter.kind === "color" || parameter.kind === "curve";
  const inGrid = (parameter: FxDeviceParameter, index: number) =>
    parameter.kind === "number" ||
    (followsKnob(parameter) && firstKnob >= 0 && index > firstKnob);
  return {
    controls: parameters.filter(
      (parameter, index) => !inGrid(parameter, index),
    ),
    knobs: parameters.filter(inGrid),
  };
}

// The knobs split evenly into rows labeled `labels`, in order, such as a
// Move's Start and End rows. Undefined when there are no labels or the
// knobs don't split evenly, so they fill the usual two rows instead.
export function splitKnobRows<T>(
  knobs: readonly T[],
  labels: readonly string[] | undefined,
) {
  if (!labels?.length || !knobs.length || knobs.length % labels.length !== 0) {
    return undefined;
  }
  const size = knobs.length / labels.length;
  return labels.map((label, index) => ({
    label,
    knobs: knobs.slice(index * size, (index + 1) * size),
  }));
}

export function readCollapsedDevices(storage: KeyValueStorage | undefined) {
  try {
    const parsed: unknown = JSON.parse(
      storage?.getItem(FX_COLLAPSED_STORAGE_KEY) ?? "[]",
    );
    return new Set(
      Array.isArray(parsed)
        ? parsed.filter((id): id is string => typeof id === "string")
        : [],
    );
  } catch {
    return new Set<string>();
  }
}

export function writeCollapsedDevices(
  storage: KeyValueStorage | undefined,
  collapsed: ReadonlySet<string>,
) {
  try {
    storage?.setItem(
      FX_COLLAPSED_STORAGE_KEY,
      JSON.stringify(Array.from(collapsed).sort()),
    );
  } catch {
    // Storage can be unavailable (private mode, quota); collapsing still works.
  }
}

// The collapse-state key of a device's Animation section, kept alongside the
// devices' own.
export function animationCollapseKey(deviceId: string) {
  return `${deviceId}#animation`;
}

// The collapse-state key of an audio device's Modulation section.
export function modulationCollapseKey(deviceId: string) {
  return `${deviceId}#modulation`;
}

// The collapse-state key of the Clip widget (the selected source clip's
// properties) that leads the chain, kept alongside the devices' own.
export const SOURCE_CLIP_COLLAPSE_KEY = "source-clip";

export function toggleCollapsedDevice(
  collapsed: ReadonlySet<string>,
  deviceId: string,
) {
  const next = new Set(collapsed);
  if (next.has(deviceId)) {
    next.delete(deviceId);
  } else {
    next.add(deviceId);
  }
  return next;
}

// Where a dragged device would land: the number of panels in its stack whose
// horizontal midpoint is left of the pointer, so 0 is before the first panel
// and `midpoints.length` is after the last.
export function getDropSlot(midpoints: readonly number[], pointerX: number) {
  return midpoints.filter((midpoint) => midpoint < pointerX).length;
}

// Turns a drop slot into the stack index `moveEffect` expects. Slots on
// either side of the dragged device leave it where it is.
export function dropSlotToStackIndex(fromIndex: number, slot: number) {
  return slot > fromIndex ? slot - 1 : slot;
}

export function isNoopDropSlot(fromIndex: number, slot: number) {
  return slot === fromIndex || slot === fromIndex + 1;
}

// How far to scroll the chain while a drag hovers near one of its edges:
// up to `maxStep` pixels per frame, faster the closer the pointer gets.
export function getAutoScrollDelta(
  pointerX: number,
  left: number,
  right: number,
  edge = 48,
  maxStep = 18,
) {
  const width = right - left;
  const zone = Math.min(edge, width / 3);
  if (zone <= 0) {
    return 0;
  }

  if (pointerX < left + zone) {
    return -Math.round(maxStep * Math.min(1, (left + zone - pointerX) / zone));
  }

  if (pointerX > right - zone) {
    return Math.round(
      maxStep * Math.min(1, (pointerX - (right - zone)) / zone),
    );
  }

  return 0;
}

// Parts of the chain that keep their own pointer behavior: devices (knobs,
// controls and the title bars that reorder them), add slots and buttons.
// Everything else (gaps, padding, the Global divider and the empty space
// after the last slot) is background that hand-grab pans the chain.
export const FX_CHAIN_CONTROL_SELECTOR =
  ".fx-device-panel, .fx-animation-panel, .fx-chain__add, .fx-chain__empty, .fx-chain__layer-off, button, input, select, textarea, a[href], [role='menu']";

// Whether a press starts hand-grab panning the chain: the primary button on
// its background, or the middle button anywhere, since it operates no
// controls.
export function canStartFxChainPan(event: {
  button: number;
  target: EventTarget | null;
}) {
  if (event.button === 1) {
    return true;
  }

  const target = event.target as { closest?: (selector: string) => unknown };
  return event.button === 0 && !target?.closest?.(FX_CHAIN_CONTROL_SELECTOR);
}

// What a click inside a device operates rather than selecting the device. The
// device's name selects it, and is the keyboard's way to.
const FX_DEVICE_CONTROL_SELECTOR =
  "button:not([data-fx-focus]), input, select, textarea, label, a[href], .fx-curve__plot, [role='slider'], [role='listbox'], [role='option'], [role='menu']";

// Whether a click on a device's header or body selects it.
export function canSelectFxDevice(target: EventTarget | null) {
  const element = target as { closest?: (selector: string) => unknown };
  return !element?.closest?.(FX_DEVICE_CONTROL_SELECTOR);
}

// Screen reader text for a device that moved within its stack, or to the
// `stack` named.
export function describeDeviceMove(
  device: Pick<FxDevice, "name" | "group" | "subtitle">,
  toIndex: number,
  stackSize: number,
  stack = device.group === "global" ? "Global" : device.subtitle,
) {
  return `Moved ${device.name} to position ${toIndex + 1} of ${stackSize} in ${stack}`;
}

// A clip's content device (its Text or Color) defines the clip, so it stays
// at the front of the Clip stack: it can't be moved, and nothing can be put
// ahead of it.
export function isPinnedDevice(device: Pick<FxDevice, "group" | "effectName">) {
  return device.group === "clip" && isContentEffectName(device.effectName);
}

// Whether `device` can move to `toIndex` of the `toGroup` stack, counted
// without the device itself. Within its own stack any device but a pinned
// one reorders. Moving to another stack also needs the effect to be designed
// for that stack's scope (the Clip stack's is `clipScope`), and is never
// allowed for the content effects that define a layer or clip.
export function canMoveDevice(
  groups: FxChainGroups,
  device: FxDevice,
  toGroup: FxDeviceGroup,
  toIndex: number,
  clipScope: FxEffectScope,
) {
  if (isPinnedDevice(device)) {
    return false;
  }

  if (
    toGroup !== device.group &&
    (device.layerDefault ||
      isContentEffectName(device.effectName) ||
      !isEffectSupportedIn(
        device.effectName,
        toGroup === "clip" ? clipScope : toGroup,
      ))
  ) {
    return false;
  }

  const target = groups[toGroup].filter(
    (candidate) => candidate.id !== device.id,
  );
  return (
    toIndex >= target.findLastIndex(isPinnedDevice) + 1 &&
    toIndex <= target.length
  );
}

// Where a device sent to another stack lands: at the end of a stack to its
// left, or at the start of one to its right, after any pinned device.
export function getStackMoveIndex(
  groups: FxChainGroups,
  device: Pick<FxDevice, "group">,
  toGroup: FxDeviceGroup,
) {
  const target = groups[toGroup];
  return FX_CHAIN_SECTIONS.indexOf(toGroup) <
    FX_CHAIN_SECTIONS.indexOf(device.group)
    ? target.length
    : target.findLastIndex(isPinnedDevice) + 1;
}

// Whether a device can't be cut, deleted or cleared: a layer's own Layout
// and the clip's pinned content device.
export function isFixedDevice(
  device: Pick<FxDevice, "effectName" | "group" | "layerDefault">,
) {
  return Boolean(device.layerDefault) || isPinnedDevice(device);
}

// Whether an `effectName` device can be pasted onto a `scope` stack holding
// `stack`, of a clip of `kind`: its definition must support the scope, a
// stack keeps a single Layout, and a Text goes only on a text clip's stack
// that has none, as it draws nothing elsewhere and a clip draws one Text.
export function canPlaceDevice(
  effectName: string,
  scope: FxEffectScope,
  stack: readonly Pick<FxDevice, "effectName">[],
  kind: string | undefined = undefined,
) {
  if (isTextEffectName(effectName)) {
    return (
      scope === "clip" &&
      kind === TEXT_CLIP_KIND &&
      !stack.some((device) => isTextEffectName(device.effectName))
    );
  }
  return (
    isEffectSupportedIn(effectName, scope) &&
    !(
      isLayoutEffectName(effectName) &&
      stack.some((device) => isLayoutEffectName(device.effectName))
    )
  );
}

// The devices Clear All removes: every device of the layer and clip stacks
// that isn't fixed. Global devices stay.
export function getClearableDevices(
  groups: Pick<FxChainGroups, "layer" | "clip">,
) {
  return [...groups.layer, ...groups.clip].filter(
    (device) => !isFixedDevice(device),
  );
}

type SelectableLane = { id: string };
type SelectableClip = { id: string; laneId: string };
type LaneEffect = { trackId: string; effectName: string };

// The layer selected when a session opens: the first one with effects
// besides the Layout every layer has, or else the first layer.
export function getDefaultLaneId(
  lanes: readonly SelectableLane[],
  effects: readonly LaneEffect[],
) {
  return (
    lanes.find((lane) =>
      effects.some(
        (effect) =>
          effect.trackId === lane.id && !isLayoutEffectName(effect.effectName),
      ),
    )?.id ?? lanes[0]?.id
  );
}

// The layer one step above (-1) or below (1) the current one, stopping at
// the first and last layer.
export function stepSelectedLaneId(
  lanes: readonly SelectableLane[],
  currentLaneId: string | undefined,
  direction: -1 | 1,
) {
  const index = lanes.findIndex((lane) => lane.id === currentLaneId);
  if (index === -1) {
    return (direction === 1 ? lanes[0] : lanes[lanes.length - 1])?.id;
  }
  return lanes[Math.min(Math.max(index + direction, 0), lanes.length - 1)].id;
}

// The layer whose effects the FX chain shows. A selected clip selects its
// own layer; otherwise the selected layer is kept while it still exists
// (undo can remove it), falling back to the session default.
export function resolveSelectedLaneId(
  lanes: readonly SelectableLane[],
  effects: readonly LaneEffect[],
  selectedLaneId: string | undefined,
  selectedClip: SelectableClip | undefined,
) {
  if (selectedClip && lanes.some((lane) => lane.id === selectedClip.laneId)) {
    return selectedClip.laneId;
  }
  if (selectedLaneId && lanes.some((lane) => lane.id === selectedLaneId)) {
    return selectedLaneId;
  }
  return getDefaultLaneId(lanes, effects);
}

// A layer an Order's Layers menu lists, in timeline order.
export type FxLayerOption = {
  id: string;
  // Its position in the timeline, from 1.
  number: number;
  name: string;
  // The layer's color, for its swatch.
  color?: string;
};

// The Layers button's label: how many of `layers` the Order arranges.
// Excluded ids of layers that no longer exist don't count.
export function describeArrangedLayers(
  excludedLayers: string | undefined,
  layers: readonly FxLayerOption[],
) {
  const excluded = new Set(parseLayerIdList(excludedLayers));
  const arranged = layers.filter((layer) => !excluded.has(layer.id)).length;
  if (arranged === layers.length) {
    return "Layers: All";
  }
  return arranged ? `Layers: ${arranged} of ${layers.length}` : "Layers: None";
}

// The stored exclusions that leave every one of `layers` out.
export function excludeAllLayers(layers: readonly FxLayerOption[]) {
  return serializeLayerIdList(layers.map((layer) => layer.id));
}

// A Mask's Target button label: the layer it names among `layers`, or None
// when it names none of them, such as a layer that no longer exists.
export function describeMaskTarget(
  targetLayerId: string | undefined,
  layers: readonly FxLayerOption[],
) {
  const target = layers.find((layer) => layer.id === targetLayerId?.trim());
  return target ? `Target: ${target.name}` : "Target: None";
}

// The layers a device's layer menus list, by the stack it is on: every
// layer on the Global stack, those beneath an FX clip on its stack, and
// every layer but the selected one, `layerId`, on a layer's or a layer
// clip's, since a layer can't mask itself.
export function deviceLayerOptions(
  group: "global" | "layer" | "clip",
  clipScope: string,
  layers: readonly FxLayerOption[],
  clipLayers: readonly FxLayerOption[],
  layerId: string | undefined,
) {
  if (group === "global") {
    return layers;
  }
  if (group === "clip" && clipScope === "fxClip") {
    return clipLayers;
  }
  return layers.filter((layer) => layer.id !== layerId);
}
