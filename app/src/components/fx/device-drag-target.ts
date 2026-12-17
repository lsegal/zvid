// Where a dragged FX device would drop: the stack under the pointer, its
// index there, and the insertion marker's position.
import {
  dropSlotToStackIndex,
  FX_CHAIN_SECTIONS,
  getDropSlot,
  isNoopDropSlot,
} from "../../fx-chain";
import type { FxDevice, FxDeviceGroup } from "../../fx-stack";

export type DropTarget = { group: FxDeviceGroup; index: number };

export type DropPlacement = {
  target: DropTarget | null;
  // Insertion marker position in scroll content coordinates, or null when
  // there's nothing to mark.
  markerX: number | null;
};

const REJECTED: DropPlacement = { target: null, markerX: null };

// The stack whose section holds viewport point `x` in the `chain`. A stack
// spans from the middle of its own divider to the middle of the next one.
// Left of the first divider are the leading devices, such as a source
// track's Record device, which belong to no stack.
export function findStackAt(chain: HTMLElement, x: number) {
  return FX_CHAIN_SECTIONS.findLast((section) => {
    const divider = chain
      .querySelector<HTMLElement>(`[data-fx-divider="${section}"]`)
      ?.getBoundingClientRect();
    return divider !== undefined && divider.left + divider.width / 2 <= x;
  });
}

// Bounds of the panels of one stack, in stack order.
function getStackPanelRects(scroller: HTMLElement, group: FxDeviceGroup) {
  return Array.from(
    scroller.querySelectorAll<HTMLElement>(`[data-fx-group="${group}"]`),
  ).map((panel) => panel.getBoundingClientRect());
}

// Viewport x of the insertion edge for `slot` in the `group` stack.
function getEdgeX(
  scroller: HTMLElement,
  group: FxDeviceGroup,
  panels: DOMRect[],
  slot: number,
  pointerX: number,
) {
  const gap = Number.parseFloat(getComputedStyle(scroller).columnGap) || 0;
  if (panels.length) {
    return slot === 0
      ? panels[0].left - gap / 2
      : panels[slot - 1].right + gap / 2;
  }
  // An empty stack takes the device ahead of its add slot.
  const add = scroller
    .querySelector<HTMLElement>(`[data-fx-focus="add-${group}"]`)
    ?.getBoundingClientRect();
  const divider = scroller
    .querySelector<HTMLElement>(`[data-fx-divider="${group}"]`)
    ?.getBoundingClientRect();
  return add ? add.left - gap / 2 : (divider?.right ?? pointerX) + gap / 2;
}

// Where `device`, dragged from `fromIndex`, drops with the pointer at
// viewport x `pointerX`.
export function getDropPlacement(
  scroller: HTMLElement,
  drag: { device: FxDevice; fromIndex: number; pointerX: number },
  canMoveDevice: (
    device: FxDevice,
    toGroup: FxDeviceGroup,
    toIndex: number,
  ) => boolean,
): DropPlacement {
  const { device, fromIndex, pointerX } = drag;
  const group = findStackAt(scroller, pointerX);
  if (!group) {
    return REJECTED;
  }

  const panels = getStackPanelRects(scroller, group);
  const sameStack = group === device.group;
  const slot = getDropSlot(
    panels.map((rect) => rect.left + rect.width / 2),
    pointerX,
  );
  const index = sameStack ? dropSlotToStackIndex(fromIndex, slot) : slot;
  if (!canMoveDevice(device, group, index)) {
    return REJECTED;
  }

  const target = { group, index };
  if (sameStack && isNoopDropSlot(fromIndex, slot)) {
    return { target, markerX: null };
  }

  const edgeX = getEdgeX(scroller, group, panels, slot, pointerX);
  const scrollerRect = scroller.getBoundingClientRect();
  return {
    target,
    markerX: edgeX - scrollerRect.left + scroller.scrollLeft,
  };
}
