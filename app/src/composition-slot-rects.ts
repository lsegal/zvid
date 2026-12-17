// Where each slot of an Order's arrangement is on the canvas, in canvas
// pixels, clip space and framebuffer pixels, including a layer on its way
// between slots (see composition-layout.ts).

import type {
  FrameBounds,
  ScissorBox,
  SlotMotion,
} from "./composition-layout.ts";
import type { CompositionOrder } from "./composition-order.ts";
import {
  isSquishOrder,
  resolveSquishRect,
  type SlotEntry,
  type SlotRect,
} from "./composition-squish.ts";

// The grid of slots `order` arranges `count` layers in. Without an Order
// there is one slot, the whole canvas, which every layer shares.
export function resolveSlotGrid(count: number, order: CompositionOrder) {
  const normalizedCount = Math.max(1, count);
  if (order.arrangement === "none") {
    return { columns: 1, rows: 1 };
  }

  if (order.arrangement === "horizontal") {
    return { columns: normalizedCount, rows: 1 };
  }

  if (order.arrangement === "grid") {
    return { columns: order.gridSize, rows: order.gridSize };
  }

  return { columns: 1, rows: normalizedCount };
}

// Order spacing and margin are in output pixels at 1080p, so they keep the
// same share of the frame at any output size.
export function resolveSpacingPixels(
  order: CompositionOrder,
  width: number,
  height: number,
  value = order.spacing,
) {
  return (value * Math.max(0, Math.min(width, height))) / 1080;
}

// Start and end, in pixels, of cell `index` of `cells` equal cells across
// `size`, with `gap` between neighbors and `margin` before the first and
// after the last. Neighbors share the expressions for their edges, so with
// no gap one cell ends exactly where the next starts.
function resolveCellEdges(
  index: number,
  cells: number,
  size: number,
  gap: number,
  margin = 0,
) {
  const normalizedCells = Math.max(1, cells);
  // The margin and gaps never squeeze a cell below one pixel.
  const clampedMargin = Math.max(
    0,
    Math.min(margin, (size - normalizedCells) / 2),
  );
  const inner = size - clampedMargin * 2;
  const clampedGap =
    normalizedCells > 1
      ? Math.max(
          0,
          Math.min(gap, (inner - normalizedCells) / (normalizedCells - 1)),
        )
      : 0;
  const available = inner - clampedGap * (normalizedCells - 1);
  return {
    start:
      clampedMargin +
      (index * available) / normalizedCells +
      index * clampedGap,
    end:
      clampedMargin +
      ((index + 1) * available) / normalizedCells +
      index * clampedGap,
  };
}

// Slot `index` in canvas pixels (origin top-left). Slots are filled row by
// row, left to right; without an Order every slot is the whole canvas. An
// Order's margin insets them from the canvas edges, independently of the
// spacing between them.
function resolveSlotRect(
  index: number,
  count: number,
  order: CompositionOrder,
  width: number,
  height: number,
) {
  if (order.arrangement === "none") {
    return { left: 0, right: width, top: 0, bottom: height };
  }

  const { columns, rows } = resolveSlotGrid(count, order);
  const gap = resolveSpacingPixels(order, width, height);
  const margin = resolveSpacingPixels(order, width, height, order.margin ?? 0);
  const x = resolveCellEdges(index % columns, columns, width, gap, margin);
  const y = resolveCellEdges(
    Math.floor(index / columns),
    rows,
    height,
    gap,
    margin,
  );
  return { left: x.start, right: x.end, top: y.start, bottom: y.end };
}

// Slot `index`, or the slot a moving layer is at: the weighted sum of the
// slots it is between. An entering or exiting layer is at each of them
// collapsed into the gap the others leave it, unless `collapsed` is false.
function resolveMovingSlotRect(
  index: number,
  count: number,
  order: CompositionOrder,
  width: number,
  height: number,
  motion?: SlotMotion,
  collapsed = true,
): SlotRect {
  if (!motion?.slots.length) {
    return resolveSlotRect(index, count, order, width, height);
  }

  // A moving layer's slot is asked for several times a frame (its scissor,
  // bounds and placement), and a squishing one blends its neighbors' slots,
  // so it is worked out once per motion, which is planned anew each frame.
  // It depends only on the motion's own slots, not on `index` of `count`.
  const key = `${width}x${height}/${collapsed}`;
  const cached = movingSlotRects.get(motion);
  if (cached?.order === order && cached.rects.has(key)) {
    return cached.rects.get(key) as SlotRect;
  }
  const rect = blendMovingSlotRect(order, width, height, motion, collapsed);
  if (cached?.order === order) {
    cached.rects.set(key, rect);
  } else {
    movingSlotRects.set(motion, { order, rects: new Map([[key, rect]]) });
  }
  return rect;
}

const movingSlotRects = new WeakMap<
  SlotMotion,
  { order: CompositionOrder; rects: Map<string, SlotRect> }
>();

function blendMovingSlotRect(
  order: CompositionOrder,
  width: number,
  height: number,
  motion: SlotMotion,
  collapsed: boolean,
): SlotRect {
  const total = motion.slots.reduce((sum, { weight }) => sum + weight, 0) || 1;
  const squish = collapsed && motion.slide > 0;
  const slotRect = (slot: number, slotCount: number) =>
    resolveSlotRect(slot, slotCount, order, width, height);
  return motion.slots.reduce(
    (rect, { slot, slotCount, weight, collapse }) => {
      const share = weight / total;
      const settled = slotRect(slot, slotCount);
      const next = squish
        ? resolveSquishRect(
            settled,
            motion.entry,
            collapse,
            order,
            width,
            height,
            slotRect,
            1 - motion.slide,
          )
        : settled;
      return {
        left: rect.left + next.left * share,
        right: rect.right + next.right * share,
        top: rect.top + next.top * share,
        bottom: rect.bottom + next.bottom * share,
      };
    },
    { left: 0, right: 0, top: 0, bottom: 0 },
  );
}

// Where a layer `slide` of the way out of `slot` is drawn: moved towards
// the canvas `edge` it slides in from, just off the canvas at 1. From the
// middle it stays in its slot.
function resolveSlideRect(
  slot: SlotRect,
  edge: SlotEntry | undefined,
  width: number,
  height: number,
  slide: number,
): SlotRect {
  if (!(slide > 0)) {
    return slot;
  }

  const dx =
    edge === "left" ? -slot.right : edge === "right" ? width - slot.left : 0;
  const dy =
    edge === "top" ? -slot.bottom : edge === "bottom" ? height - slot.top : 0;
  return {
    left: slot.left + dx * slide,
    right: slot.right + dx * slide,
    top: slot.top + dy * slide,
    bottom: slot.bottom + dy * slide,
  };
}

// The box slot `index` draws its layer in. A moving layer (`motion`) is
// drawn where it has got to, which a Push can take out of its slot.
export function resolveSlotBounds(
  index: number,
  count: number,
  order: CompositionOrder,
  canvasWidth: number,
  canvasHeight: number,
  motion?: SlotMotion,
): FrameBounds {
  const width = Math.max(1, canvasWidth);
  const height = Math.max(1, canvasHeight);
  const squish = isSquishOrder(order);
  const slot = resolveSlideRect(
    resolveMovingSlotRect(index, count, order, width, height, motion, squish),
    motion?.entry,
    width,
    height,
    squish ? 0 : (motion?.slide ?? 0),
  );
  return {
    centerX: (slot.left + slot.right) / width - 1,
    centerY: 1 - (slot.top + slot.bottom) / height,
    halfWidth: (slot.right - slot.left) / width,
    halfHeight: (slot.bottom - slot.top) / height,
    aspect: (slot.right - slot.left) / Math.max(slot.bottom - slot.top, 0.0001),
  };
}

// Slot `index` in whole framebuffer pixels (origin bottom-left). Like
// `resolveBandScissor`, edges are rounded from the same positions for
// neighboring slots, so without spacing the boxes tile the surface with no
// gap or overlap at any size. A moving layer (`motion`) is cropped to the
// slot it is at, and one entering or exiting to the gap the others leave
// it, even while it slides into or out of it.
export function resolveSlotScissor(
  index: number,
  count: number,
  order: CompositionOrder,
  width: number,
  height: number,
  motion?: SlotMotion,
): ScissorBox {
  const slot = resolveMovingSlotRect(
    index,
    count,
    order,
    width,
    height,
    motion,
  );
  const left = Math.round(slot.left);
  const right = Math.round(slot.right);
  const top = Math.round(slot.top);
  const bottom = Math.round(slot.bottom);
  return {
    x: left,
    y: height - bottom,
    width: Math.max(1, right - left),
    height: Math.max(1, bottom - top),
  };
}

// Whether slot `index` covers no whole pixel, rounded as its scissor is: a
// clip squished to zero width or height, which is drawn nowhere rather
// than into the 1 px its scissor keeps for its framed texture.
export function isSlotScissorEmpty(
  ...slot: Parameters<typeof resolveMovingSlotRect>
) {
  const { left, right, top, bottom } = resolveMovingSlotRect(...slot);
  const round = Math.round;
  return round(right) <= round(left) || round(bottom) <= round(top);
}

// How opaque a layer is drawn where `motion` has it: a Push entering or
// exiting between others fades in and out, and everything else is opaque.
export function resolveSlotOpacity(
  order: CompositionOrder,
  motion?: SlotMotion,
) {
  return motion?.entry === "middle" && !isSquishOrder(order)
    ? 1 - motion.slide
    : 1;
}
