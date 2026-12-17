// Moving layers of an animated Order grouped by how far they have slid in,
// and the slots a layer blends between while those groups move, for
// composition-slot-motions.ts.

import type { SlotMotion, StackedLayer } from "./composition-layout.ts";

// Transitions blended at once. Clips entering or exiting at the same moment
// move together, so this is only reached with that many overlapping at
// different moments; any more are drawn settled in their slots.
const MAX_SLOT_TRANSITIONS = 6;

// Weights closer than this move as one transition.
export const TRANSITION_EPSILON = 1e-6;

export type SlotGroup = {
  weight: number;
  exiting: boolean;
  members: Set<number>;
};

type BlendedSlot = SlotMotion["slots"][number];

// The layer at `index` of the stack, `forced` in, over `groups`.
export type BlendTarget = {
  groups: readonly SlotGroup[];
  count: number;
  index: number;
  forced: number;
};

// Moving layers, grouped by weight, so clips entering or exiting together
// move as one. A clip entering and one exiting are never together, even
// at the same weight.
export function groupMovingLayers(
  stacked: readonly StackedLayer[],
  weights: readonly number[],
): SlotGroup[] {
  const groups: SlotGroup[] = [];
  weights.forEach((weight, index) => {
    if (weight >= 1) {
      return;
    }
    const exiting = (stacked[index].clipProgress ?? 0) >= 0.5;
    const group = groups.find(
      (candidate) =>
        candidate.exiting === exiting &&
        Math.abs(candidate.weight - weight) < TRANSITION_EPSILON,
    );
    if (group) {
      group.members.add(index);
    } else if (groups.length < MAX_SLOT_TRANSITIONS) {
      groups.push({ weight, exiting, members: new Set([index]) });
    }
  });
  return groups;
}

export function groupOf(groups: readonly SlotGroup[], index: number) {
  return groups.findIndex((group) => group.members.has(index));
}

// How likely the groups are in or out as `mask` says, leaving out `forced`.
function maskWeight(
  groups: readonly SlotGroup[],
  mask: number,
  forced: number,
) {
  let weight = 1;
  groups.forEach((group, groupIndex) => {
    if (groupIndex !== forced) {
      weight *= mask & (1 << groupIndex) ? group.weight : 1 - group.weight;
    }
  });
  return weight;
}

// The layer's slot with the groups in or out as `mask` says.
function maskSlot(
  { groups, count, index, forced }: BlendTarget,
  mask: number,
  weight: number,
): BlendedSlot {
  const present = Array.from({ length: count }, (_, other) => other).filter(
    (other) => {
      const group = groupOf(groups, other);
      return group < 0 || Boolean(mask & (1 << group));
    },
  );
  const slot = present.indexOf(index);
  // Where a moving layer's slot is among the others without its group.
  const others = present.filter((other) => groupOf(groups, other) !== forced);
  const collapse =
    forced >= 0
      ? {
          boundary: others.filter((other) => other < index).length,
          slotCount: others.length,
        }
      : undefined;
  return {
    slot,
    slotCount: present.length,
    weight,
    ...(collapse ? { collapse } : {}),
  };
}

// The layer's slots over every combination of the other groups being in
// or out, with `forced` in.
export function blendSlots(target: BlendTarget): BlendedSlot[] {
  const { groups, forced } = target;
  const slots = new Map<string, BlendedSlot>();
  for (let mask = 0; mask < 1 << groups.length; mask++) {
    if (forced >= 0 && !(mask & (1 << forced))) {
      continue;
    }
    const weight = maskWeight(groups, mask, forced);
    if (weight <= 0) {
      continue;
    }
    const entry = maskSlot(target, mask, weight);
    const key = `${entry.slot}/${entry.slotCount}/${entry.collapse?.boundary}/${entry.collapse?.slotCount}`;
    const existing = slots.get(key);
    if (existing) {
      existing.weight += weight;
    } else {
      slots.set(key, entry);
    }
  }
  return [...slots.values()];
}
