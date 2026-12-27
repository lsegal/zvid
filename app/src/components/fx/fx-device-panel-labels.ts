// Labels, shortcuts and layout counts for an FX device's panel.
import { isMoveEffectName } from "../../fx/effects/move/move.ts";
import { isPinnedDevice } from "../../fx-chain";
import type { FxDevice } from "../../fx-stack";
import { isTextEffectName } from "../../text-style.ts";

const STACK_NAMES: Record<string, string> = {
  global: "the Global stack",
  clip: "a clip",
};

// Explains the "Not supported here" chip on a device loaded onto a stack its
// effect isn't designed for.
export function getUnsupportedTitle(device: FxDevice) {
  if (device.group === "clip" && isTextEffectName(device.effectName)) {
    return `${device.name} only draws on a text clip. Remove it, or add a text clip for the words.`;
  }
  const stack = STACK_NAMES[device.group] ?? "a layer";
  return `${device.name} isn't designed for ${stack}. Remove it, or add it where it is supported.`;
}

const MOVE_SHORTCUTS =
  "Alt+ArrowLeft Alt+ArrowRight Alt+Shift+ArrowLeft Alt+Shift+ArrowRight";

// A clip's content device can't move, and a layer's Layout can't be deleted.
export function getTitleShortcuts(device: FxDevice) {
  const move = isPinnedDevice(device) ? [] : [MOVE_SHORTCUTS];
  return [...move, ...(device.layerDefault ? [] : ["Delete"])].join(" ");
}

// Levels and Scopes keep their arrangement on a short panel, and their own
// controls get shorter: the curve keeps its tab, and the scope its canvas.
export function shrinksInPlace(device: FxDevice) {
  return device.parameters.some(
    ({ kind }) => kind === "curve" || kind === "waveform",
  );
}

// How many layouts a device has for a short panel, its usual one first. Most
// put the controls beside the knobs, then the knobs in one row, then the
// controls in fewer rows too; labeled knob rows go side by side instead.
export function getLayoutCount(device: FxDevice, labeledRows: boolean) {
  if (!device.parameters.length) {
    return 1;
  }
  if (shrinksInPlace(device)) {
    return 3;
  }
  if (!labeledRows) {
    return 4;
  }
  return isMoveEffectName(device.effectName) ? 2 : 3;
}

export function getTitleLabel(device: FxDevice) {
  return isPinnedDevice(device)
    ? device.name
    : `${device.name}, drag or press Alt+Left or Alt+Right to move, with Shift to move to another stack`;
}

// The panel's class names for its state.
export function getPanelClassName(
  device: FxDevice,
  state: {
    collapsed: boolean;
    layerBypassed: boolean;
    dragging: boolean;
    attached: boolean;
    selected: boolean;
  },
) {
  const modifiers: Array<[boolean | undefined, string]> = [
    [state.collapsed, "collapsed"],
    [!device.enabled, "bypassed"],
    [state.layerBypassed, "layer-off"],
    [state.dragging, "dragging"],
    [device.unsupported, "unsupported"],
    [state.attached, "attached"],
    [state.selected, "selected"],
    [isPinnedDevice(device), "pinned"],
  ];
  return [
    "fx-device-panel",
    ...modifiers
      .filter(([on]) => on)
      .map(([, name]) => `fx-device-panel--${name}`),
  ].join(" ");
}
