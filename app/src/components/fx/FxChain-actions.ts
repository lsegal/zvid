// The FX chain's device actions: moving a device within its stack or onto
// another, adding, removing, resetting and duplicating one, each announced
// in the chain's live region and followed by keyboard focus.
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import {
  addableEffectsFor,
  canMoveDevice as canMoveDeviceIn,
  describeDeviceMove,
  FX_CHAIN_SECTIONS,
  type FxChainGroups,
  getStackMoveIndex,
} from "../../fx-chain";
import type { FxEffectScope } from "../../fx-registry";
import {
  type FxDevice,
  type FxDeviceGroup,
  GLOBAL_EFFECT_TRACK_ID,
} from "../../fx-stack";
import type { DeviceStackTarget } from "./device-menu";
import type { FxChainProps } from "./FxChain";

export function sectionLabel(group: FxDeviceGroup, layerLabel: string) {
  if (group === "global") {
    return "Global";
  }
  return group === "clip" ? "Clip" : layerLabel;
}

export function addMenuLabel(group: FxDeviceGroup, layerLabel: string) {
  return group === "global"
    ? "Add device to Global"
    : `Add device to this ${sectionLabel(group, layerLabel).toLowerCase()}`;
}

// The stacks shown with a track to move devices onto.
export function movableSectionsFor(
  canEdit: boolean,
  layerName: string | undefined,
  showClip: boolean,
) {
  const shown: Record<FxDeviceGroup, boolean> = {
    global: canEdit,
    layer: canEdit && layerName !== undefined,
    clip: showClip,
  };
  return FX_CHAIN_SECTIONS.filter((group) => shown[group]);
}

type MoveAction = { type: "move"; direction: -1 | 1; toStack: boolean };
type TitleKeyAction = MoveAction | { type: "remove" };

function hasCommandModifier(event: ReactKeyboardEvent<HTMLElement>) {
  return event.ctrlKey || event.metaKey;
}

// What a key pressed on a device's title bar does: Alt+Left/Right moves the
// device, with Shift onto the neighboring stack, and Delete or Backspace
// removes it.
export function titleKeyAction(
  event: ReactKeyboardEvent<HTMLElement>,
): TitleKeyAction | null {
  if (hasCommandModifier(event)) {
    return null;
  }
  const arrow = event.key === "ArrowLeft" || event.key === "ArrowRight";
  if (event.altKey) {
    return arrow
      ? {
          type: "move",
          direction: event.key === "ArrowLeft" ? -1 : 1,
          toStack: event.shiftKey,
        }
      : null;
  }
  const remove = event.key === "Delete" || event.key === "Backspace";
  return remove ? { type: "remove" } : null;
}

type ChainActionOptions = Pick<
  FxChainProps,
  | "kind"
  | "layerTrackId"
  | "layerName"
  | "clipTrackId"
  | "onMove"
  | "onMoveToStack"
  | "onAdd"
  | "onRemove"
  | "onDuplicate"
  | "onReset"
> & {
  groups: FxChainGroups;
  layerLabel: string;
  clipScope: FxEffectScope;
  movableSections: readonly FxDeviceGroup[];
  requestFocus: (target: string) => void;
  setAnnouncement: (announcement: string) => void;
};

export function getChainActions({
  groups,
  kind,
  layerTrackId,
  layerName,
  layerLabel,
  clipTrackId,
  clipScope,
  movableSections,
  requestFocus,
  setAnnouncement,
  onMove,
  onMoveToStack,
  onAdd,
  onRemove,
  onDuplicate,
  onReset,
}: ChainActionOptions) {
  function trackIdOf(group: FxDeviceGroup) {
    if (group === "global") {
      return GLOBAL_EFFECT_TRACK_ID;
    }
    return group === "clip" ? clipTrackId : layerTrackId;
  }

  // The scope a section's add menu offers effects for.
  function scopeOf(group: FxDeviceGroup): FxEffectScope {
    return group === "clip" ? clipScope : group;
  }

  function canMoveDevice(
    device: FxDevice,
    toGroup: FxDeviceGroup,
    toIndex: number,
  ) {
    return (
      (toGroup === device.group || movableSections.includes(toGroup)) &&
      canMoveDeviceIn(groups, device, toGroup, toIndex, clipScope)
    );
  }

  function moveWithinStack(device: FxDevice, toIndex: number) {
    const stack = groups[device.group];
    if (stack[toIndex]?.id === device.id) {
      return;
    }

    requestFocus(device.id);
    onMove(device, toIndex);
    setAnnouncement(describeDeviceMove(device, toIndex, stack.length));
  }

  function moveToStack(
    device: FxDevice,
    toGroup: FxDeviceGroup,
    toIndex: number,
  ) {
    const stack = groups[toGroup];
    const trackId = trackIdOf(toGroup);
    if (!trackId) {
      return;
    }

    requestFocus(device.id);
    onMoveToStack(device, trackId, scopeOf(toGroup), stack[toIndex]?.id);
    setAnnouncement(
      describeDeviceMove(
        device,
        toIndex,
        stack.length + 1,
        toGroup === "layer"
          ? (layerName ?? layerLabel)
          : sectionLabel(toGroup, layerLabel),
      ),
    );
  }

  // Moves a device to `toIndex` of the `toGroup` stack, counted without the
  // device itself.
  function moveDevice(
    device: FxDevice,
    toGroup: FxDeviceGroup,
    toIndex: number,
  ) {
    if (!canMoveDevice(device, toGroup, toIndex)) {
      return;
    }
    if (toGroup === device.group) {
      moveWithinStack(device, toIndex);
    } else {
      moveToStack(device, toGroup, toIndex);
    }
  }

  // The other stacks shown that a device can be sent to, left to right.
  function getStackTargets(device: FxDevice): DeviceStackTarget[] {
    return movableSections
      .filter((group) => group !== device.group)
      .map((group) => ({
        group,
        label: sectionLabel(group, layerLabel),
        index: getStackMoveIndex(groups, device, group),
      }));
  }

  // Sends a device to the nearest stack on one side that takes it.
  function moveDeviceToNextStack(device: FxDevice, direction: -1 | 1) {
    const from = FX_CHAIN_SECTIONS.indexOf(device.group);
    const targets = getStackTargets(device).filter(
      (target) =>
        Math.sign(FX_CHAIN_SECTIONS.indexOf(target.group) - from) ===
          direction && canMoveDevice(device, target.group, target.index),
    );
    const target = direction < 0 ? targets.at(-1) : targets[0];
    if (target) {
      moveDevice(device, target.group, target.index);
    }
  }

  function removeDevice(device: FxDevice) {
    // A layer's own Layout can only be reset, not removed.
    if (device.layerDefault) {
      return;
    }

    const stack = groups[device.group];
    const index = stack.findIndex((candidate) => candidate.id === device.id);
    const neighbor = stack[index + 1] ?? stack[index - 1];
    requestFocus(neighbor?.id ?? `add-${device.group}`);
    onRemove(device);
    setAnnouncement(`Removed ${device.name}`);
  }

  function resetDevice(device: FxDevice) {
    onReset(device);
    setAnnouncement(`Reset ${device.name}`);
  }

  function duplicateDevice(device: FxDevice) {
    const id = crypto.randomUUID();
    requestFocus(id);
    onDuplicate(device, id);
    setAnnouncement(`Duplicated ${device.name}`);
  }

  function addDevice(group: FxDeviceGroup, effectName: string) {
    const trackId = trackIdOf(group);
    const definition = addableEffectsFor(
      scopeOf(group),
      kind,
      groups[group],
    ).find((candidate) => candidate.effectName === effectName);
    if (!trackId || !definition) {
      return;
    }

    const id = crypto.randomUUID();
    requestFocus(id);
    onAdd(trackId, effectName, id);
    setAnnouncement(`Added ${definition.displayName}`);
  }

  function handleTitleKeyDown(
    event: ReactKeyboardEvent<HTMLElement>,
    device: FxDevice,
    index: number,
  ) {
    const action = titleKeyAction(event);
    if (!action) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (action.type === "remove") {
      // The app deletes the selected clip on Delete; this one is ours.
      removeDevice(device);
    } else if (action.toStack) {
      // Shift sends the device to the neighboring stack instead.
      moveDeviceToNextStack(device, action.direction);
    } else {
      moveDevice(device, device.group, index + action.direction);
    }
  }

  return {
    trackIdOf,
    scopeOf,
    canMoveDevice,
    moveDevice,
    removeDevice,
    resetDevice,
    duplicateDevice,
    addDevice,
    handleTitleKeyDown,
  };
}
