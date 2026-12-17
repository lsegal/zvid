import type { SlotMotion, StackedLayer } from "./composition-layout.ts";
import type { CompositionOrder, OrderSlide } from "./composition-order.ts";
import {
  blendSlots,
  groupMovingLayers,
  groupOf,
  type SlotGroup,
} from "./composition-slot-blend.ts";
import { resolveSlotEntry } from "./composition-slot-entry.ts";
import { orderSlideWeight } from "./fx-animation-clip.ts";

export { TRANSITION_EPSILON } from "./composition-slot-blend.ts";
export { resolveSlotEntry } from "./composition-slot-entry.ts";

// How far `layer` has slid in: 1 settled in its slot, 0 not yet in or
// already out.
function slideWeight(layer: StackedLayer, slide: OrderSlide) {
  // A piece of a layer clip slides in and out with the whole clip.
  const duration =
    layer.clip.layerClipDurationSeconds ?? layer.clip.durationSeconds;
  return duration === undefined || layer.clipProgress === undefined
    ? 1
    : orderSlideWeight(
        slide,
        layer.clipProgress * duration,
        duration,
        layer.orderEdges ?? layer.sessionEdges,
      );
}

// The motion of the layer at `index` of `count`, or undefined while it is
// settled in its slot.
function layerMotion(
  groups: readonly SlotGroup[],
  count: number,
  index: number,
  order: CompositionOrder,
): SlotMotion | undefined {
  const group = groupOf(groups, index);
  const slots = blendSlots({ groups, count, index, forced: group });
  if (group >= 0) {
    const others = Array.from({ length: count }, (_, other) => other).filter(
      (other) => groupOf(groups, other) !== group,
    );
    return {
      slots,
      slide: 1 - groups[group].weight,
      entry: resolveSlotEntry(
        order,
        index,
        others.filter((other) => other < index).length,
        others.length,
      ),
    };
  }
  const settled =
    slots.length === 1 &&
    slots[0].slot === index &&
    slots[0].slotCount === count;
  return settled ? undefined : { slots, slide: 0 };
}

/**
 * Where each of `stacked`, the layers an animated Order arranges in slot
 * order, is while clips enter and exit. Each layer's weight says how far it
 * has slid in: 1 settled in its slot, 0 not yet in or already out, from its
 * clip's position and the Order's timing. A layer that is entering or
 * exiting slides between its slot and the canvas edge, and every other
 * layer's slot is between the arrangement with it and the one without it,
 * by the same weight. Layers moving at once blend every combination of
 * their arrangements. Layers that are all settled have no motion. Each
 * moving layer enters and leaves from its `resolveSlotEntry` side of
 * `order`.
 */
export function resolveSlotMotions<T extends StackedLayer>(
  stacked: readonly T[],
  slide: OrderSlide,
  order: CompositionOrder,
): Map<T, SlotMotion> {
  const weights = stacked.map((layer) => slideWeight(layer, slide));
  const groups = groupMovingLayers(stacked, weights);
  const motions = new Map<T, SlotMotion>();
  if (!groups.length) {
    return motions;
  }
  stacked.forEach((layer, index) => {
    const motion = layerMotion(groups, stacked.length, index, order);
    if (motion) {
      motions.set(layer, motion);
    }
  });
  return motions;
}
