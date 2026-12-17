// The side of an Order's arrangement a layer enters and leaves from, for
// composition-slot-motions.ts.

import type { CompositionOrder } from "./composition-order.ts";
import type { SlotEntry } from "./composition-squish.ts";

// The side in a Horizontal or Vertical Order, `before` of the `others` that
// stay ahead of the layer.
function lineEntry(
  start: SlotEntry,
  end: SlotEntry,
  before: number,
  others: number,
): SlotEntry {
  if (others <= 0) {
    return "middle";
  }
  if (before <= 0) {
    return start;
  }
  return before >= others ? end : "middle";
}

// The side in a Grid of `gridSize` columns, by the layer's own cell.
function gridEntry(gridSize: number, index: number): SlotEntry {
  const last = gridSize - 1;
  const column = index % gridSize;
  const row = Math.floor(index / gridSize);
  if (column === 0) {
    return "left";
  }
  if (column === last) {
    return "right";
  }
  if (row === 0) {
    return "top";
  }
  return row === last ? "bottom" : "middle";
}

/**
 * The side of `order`'s arrangement a layer enters and leaves from. In a
 * Horizontal or Vertical Order that is its place among the `others` that
 * stay, `before` of them ahead of it: the start edge (left or top) first,
 * the end edge (right or bottom) last, and the middle between them. A Grid
 * goes by the layer's own cell, slot `index`: the left or right edge in the
 * first or last column, else the top or bottom edge in the first or last
 * row, else the middle. A layer with no others enters in the middle.
 */
export function resolveSlotEntry(
  order: CompositionOrder,
  index: number,
  before: number,
  others: number,
): SlotEntry {
  if (order.arrangement === "horizontal") {
    return lineEntry("left", "right", before, others);
  }
  if (order.arrangement === "vertical") {
    return lineEntry("top", "bottom", before, others);
  }
  if (order.arrangement !== "grid" || others <= 0) {
    return "middle";
  }
  return gridEntry(order.gridSize, index);
}
