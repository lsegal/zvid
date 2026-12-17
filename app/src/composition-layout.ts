// Pure layout math for the preview/export compositor. With an Order effect
// every active layer gets its own slot of the canvas: a horizontal band, a
// column or a grid cell as the Order arranges them. Without one every layer's
// slot is the whole canvas and the layers overlap. The layer's source covers
// its slot and the Layout anchor decides which part of an overflowing source
// shows. Everything a layer draws, Transforms included, is cropped to its
// slot. Positions are in clip space (-1..1, +y up), matching the composite
// shader.

import {
  type CompositionOrder,
  DEFAULT_COMPOSITION_ORDER,
  isLayerArranged,
  visibleLayerCount,
  Z_ORDER_COMPOSITION,
} from "./composition-order.ts";
import { resolveSlotMotions } from "./composition-slot-motions.ts";
import {
  resolveSlotBounds,
  resolveSlotOpacity,
  resolveSlotScissor,
} from "./composition-slot-rects.ts";
import type { SlotCollapse, SlotEntry } from "./composition-squish.ts";
import type {
  LayerTransform,
  TransformMotion,
} from "./composition-transform.ts";
import type { SessionEdges } from "./fx-animation-clip.ts";

export {
  isSlotScissorEmpty,
  resolveSlotBounds,
  resolveSlotGrid,
  resolveSlotOpacity,
  resolveSlotScissor,
  resolveSpacingPixels,
} from "./composition-slot-rects.ts";

export type LayoutAnchor = "top" | "center" | "bottom";

export type FrameBounds = {
  centerX: number;
  centerY: number;
  halfWidth: number;
  halfHeight: number;
  aspect: number;
};

export type HalfExtents = { x: number; y: number };

export type ScissorBox = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export type LayerVisual = {
  scale: number;
  translateX: number;
  translateY: number;
  layoutAnchor: LayoutAnchor;
  // Applied after Layout, to the slot as a whole. Absent means identity.
  transform?: LayerTransform;
  // A clip's own Transform, applied inside `transform`. Absent means
  // identity.
  clipTransform?: LayerTransform;
  // The layer's and the clip's Moves at the playhead, nested with their
  // stack's Transform. Absent means none.
  motion?: TransformMotion;
  clipMotion?: TransformMotion;
};

export type LayerPlacement = {
  frame: FrameBounds;
  // Half size of the drawn quad, including the layer's own scale.
  halfExtents: HalfExtents;
  translate: { x: number; y: number };
  // Slot in framebuffer pixels (origin bottom-left), for gl.scissor: the
  // layer is cropped to it, transformed or not.
  scissor: ScissorBox;
  // What the layer's opacity is multiplied by while it fades in or out of
  // an animated Order (`resolveSlotOpacity`).
  opacity: number;
};

export type StackedLayer = {
  laneRank: number;
  clip: {
    // Absent in tests that never need it.
    id?: string;
    startQ: number;
    laneId?: string;
    durationSeconds?: number;
    // Set when this is one piece of a layer clip (see render-clips.ts): the
    // whole clip's duration, which its slides are timed over.
    layerClipDurationSeconds?: number;
    // Set when the clip's layer is hidden: it is drawn only into the mask
    // of a layer whose Mask targets it.
    hidden?: boolean;
  };
  // How far through its clip the playhead is, 0..1. With the clip's
  // duration it times an animated Order's slides.
  clipProgress?: number;
  // The clip's ends on the session's, which it doesn't slide in or out at.
  sessionEdges?: SessionEdges;
  // Those and the ends where its layer's slot stays in the arrangement, at a
  // cut on the layer or across a Transition. Overrides sessionEdges.
  orderEdges?: SessionEdges;
  // Set for a clip drawn only for a Transition beneath which it is not
  // active, held on its last or first frame (see composition-clip-timing.ts).
  held?: boolean;
};

// The clips a Transition FX clip blends between, by id: those beneath it at
// its start (comp A) and at its end (comp B).
export type TransitionComps = {
  outgoing: ReadonlySet<string>;
  incoming: ReadonlySet<string>;
};

// How an animated Order's layer sits between arrangements while clips
// enter and exit. Its slot is the weighted sum of `slots`, each a slot
// `slot` of `slotCount` of the Order, and it is `slide` of the way out of
// it, 0 in place. An entering or exiting layer is cropped to the gap the
// others leave for it, collapsed that far towards `collapse` (see
// composition-squish.ts), 1 zero wide or high, from its `entry` side. With
// Squish its content fills that gap. With Push it is drawn that far towards
// its `entry` edge, 1 just off the canvas, or from the middle it stays in
// its slot and fades out that far.
export type SlotMotion = {
  slots: {
    slot: number;
    slotCount: number;
    weight: number;
    collapse?: SlotCollapse;
  }[];
  slide: number;
  entry?: SlotEntry;
};

// One step of drawing the composite: a layer drawn into slot `slot` of
// `slotCount` as `order` arranges them, an FX clip whose chain adjusts what
// has been drawn so far, or an FX clip with an Order that arranges the
// layers beneath it (`steps`) by `order` inside its own box, or an FX clip
// with a Transition that blends from the layers beneath it at its start
// (`outgoing`) to those at its end (`incoming`), each arranged by `order`
// as one comp. A layer the
// Order leaves out is drawn with the z-order overlay, into the whole
// canvas. While an animated Order's clips enter or exit, `motion` says
// where the layer is on its way.
export type LayerDrawStep<T> =
  | {
      type: "layer";
      entry: T;
      slot: number;
      slotCount: number;
      order: CompositionOrder;
      motion?: SlotMotion;
    }
  | { type: "fx"; entry: T }
  | {
      type: "arrange";
      entry: T;
      order: CompositionOrder;
      steps: LayerDrawStep<T>[];
    }
  | {
      type: "transition";
      entry: T;
      order: CompositionOrder;
      outgoing: LayerDrawStep<T>[];
      incoming: LayerDrawStep<T>[];
    };

/**
 * The steps that draw `layers`, back to front. Layers the Order arranges
 * take slots as `orderStackedLayers` orders them, and a Grid shows no more
 * layers than it has cells. Layers it excludes take no slot and cover the
 * whole canvas. FX clips (`fx` set) take no slot: each is applied once
 * every higher-numbered layer beneath it is drawn and before the layers
 * above it. Without an Order that is the usual draw order; with one, layers
 * are drawn from the highest-numbered up while an excluded layer or an FX
 * clip is present, so they stack by z-order around the arranged layers.
 * Among arranged layers that changes nothing, since each is cropped to its
 * own slot.
 *
 * The topmost FX clip with an Order of its own (`order` set) governs every
 * layer beneath it: they are planned again by its Order, as an "arrange"
 * step drawn first, under everything above it. Layers above it keep the
 * slots they have without it: the slots are counted over every arranged
 * layer but those held for a Transition.
 *
 * An FX clip with a Transition (`transition` set) governs the layers
 * beneath it the same way, if it is above any FX clip with an Order: they
 * are planned as two comps, each arranged by the clip's Order or `order`,
 * in a "transition" step. A layer whose clip is in neither comp started
 * after the Transition did, so it is coming in with comp B. Only the
 * topmost Transition blends: inside its comps, and inside any Order there,
 * an FX clip's Transition is ignored (`transitions` false) and the clip is
 * applied as a plain FX clip. Blending a lower one there would draw it over
 * only the clips of one comp, from or to nothing.
 *
 * Clips on a hidden layer are left out, as if they weren't there: they take
 * no slot and FX clips on it change nothing (see planHiddenLayerDraws).
 */
export function planLayerDraws<
  T extends StackedLayer & {
    fx?: boolean;
    order?: CompositionOrder;
    transition?: TransitionComps;
  },
>(
  allLayers: readonly T[],
  order: CompositionOrder = DEFAULT_COMPOSITION_ORDER,
  transitions = true,
): LayerDrawStep<T>[] {
  const layers = allLayers.filter((layer) => !layer.clip.hidden);
  const blends = (layer: T) => transitions && layer.transition !== undefined;
  const arranger = layers
    .filter((layer) => layer.fx && (layer.order || blends(layer)))
    .reduce<T | undefined>(
      (top, layer) =>
        top === undefined || layer.laneRank < top.laneRank ? layer : top,
      undefined,
    );
  const isGoverned = (layer: T) =>
    arranger !== undefined && layer.laneRank > arranger.laneRank;
  const isArranged = (layer: T) =>
    order.arrangement === "none" ||
    layer.clip.laneId === undefined ||
    isLayerArranged(order, layer.clip.laneId);
  const ordered = orderStackedLayers(
    layers.filter(
      (layer) =>
        !layer.fx && isArranged(layer) && !(layer.held && isGoverned(layer)),
    ),
    order,
  );
  const stacked = ordered.slice(0, visibleLayerCount(ordered.length, order));
  const motions = order.slide
    ? resolveSlotMotions(stacked, order.slide, order)
    : undefined;
  const draws = stacked
    .map<LayerDrawStep<T> & { type: "layer" }>((entry, slot) => {
      const motion = motions?.get(entry);
      return {
        type: "layer",
        entry,
        slot,
        slotCount: stacked.length,
        order,
        ...(motion ? { motion } : {}),
      };
    })
    .filter((draw) => !isGoverned(draw.entry));
  const excluded = orderStackedLayers(
    layers.filter(
      (layer) => !layer.fx && !isArranged(layer) && !isGoverned(layer),
    ),
    Z_ORDER_COMPOSITION,
  ).map<LayerDrawStep<T> & { type: "layer" }>((entry) => ({
    type: "layer",
    entry,
    slot: 0,
    slotCount: 1,
    order: Z_ORDER_COMPOSITION,
  }));
  const arrange: LayerDrawStep<T>[] = !arranger
    ? []
    : blends(arranger)
      ? [planTransition(arranger, layers.filter(isGoverned), order)]
      : arranger.order
        ? [
            {
              type: "arrange",
              entry: arranger,
              order: arranger.order,
              steps: planLayerDraws(
                layers.filter(isGoverned),
                arranger.order,
                transitions,
              ),
            },
          ]
        : [];
  const fxLayers = layers
    .filter((layer) => layer.fx && layer !== arranger && !isGoverned(layer))
    .sort((left, right) => right.laneRank - left.laneRank);
  if (!fxLayers.length && !excluded.length) {
    return [...arrange, ...draws];
  }

  const steps: LayerDrawStep<T>[] = [...arrange];
  let nextFx = 0;
  for (const draw of [...draws, ...excluded].sort(
    (left, right) =>
      right.entry.laneRank - left.entry.laneRank ||
      left.entry.clip.startQ - right.entry.clip.startQ,
  )) {
    while (
      nextFx < fxLayers.length &&
      fxLayers[nextFx].laneRank > draw.entry.laneRank
    ) {
      steps.push({ type: "fx", entry: fxLayers[nextFx++] });
    }
    steps.push(draw);
  }
  for (const entry of fxLayers.slice(nextFx)) {
    steps.push({ type: "fx", entry });
  }
  return steps;
}

// The steps that would draw the clips on hidden layers among `layers`, for a
// Mask that targets one: each covers the whole surface, as a layer the Order
// excludes does, since a hidden layer takes no slot. FX clips draw nothing,
// so they have none.
export function planHiddenLayerDraws<T extends StackedLayer & { fx?: boolean }>(
  layers: readonly T[],
): (LayerDrawStep<T> & { type: "layer" })[] {
  return orderStackedLayers(
    layers.filter((layer) => layer.clip.hidden && !layer.fx),
    Z_ORDER_COMPOSITION,
  ).map((entry) => ({
    type: "layer",
    entry,
    slot: 0,
    slotCount: 1,
    order: Z_ORDER_COMPOSITION,
  }));
}

// The "transition" step of `entry`, whose comps are made of `governed`, the
// layers beneath it, each arranged by the clip's own Order or `order`.
function planTransition<
  T extends StackedLayer & {
    fx?: boolean;
    order?: CompositionOrder;
    transition?: TransitionComps;
  },
>(entry: T, governed: readonly T[], order: CompositionOrder): LayerDrawStep<T> {
  const comps = entry.transition as TransitionComps;
  const outgoing = (layer: T) =>
    layer.clip.id !== undefined && comps.outgoing.has(layer.clip.id);
  const incoming = (layer: T) =>
    !outgoing(layer) ||
    (layer.clip.id !== undefined && comps.incoming.has(layer.clip.id));
  const compOrder = entry.order ?? order;
  return {
    type: "transition",
    entry,
    order: compOrder,
    outgoing: planLayerDraws(governed.filter(outgoing), compOrder, false),
    incoming: planLayerDraws(governed.filter(incoming), compOrder, false),
  };
}

// The whole canvas as clip-space bounds: the box an FX clip adjusts before
// its Transforms move it.
export function resolveCanvasBounds(
  canvasWidth: number,
  canvasHeight: number,
): FrameBounds {
  return {
    centerX: 0,
    centerY: 0,
    halfWidth: 1,
    halfHeight: 1,
    aspect: Math.max(1, canvasWidth) / Math.max(1, canvasHeight),
  };
}

// Draw order, back to front, then earlier clips first within a lane. With an
// Order arrangement this is also slot order (bands from the top, or cells
// left to right, then down): lanes in timeline order, Layer 1 in the first
// slot. Without one the layers overlap, so the highest-numbered layer is
// drawn first and Layer 1 last, on top.
export function orderStackedLayers<T extends StackedLayer>(
  layers: T[],
  order: CompositionOrder = DEFAULT_COMPOSITION_ORDER,
) {
  const laneDirection = order.arrangement === "none" ? -1 : 1;
  return [...layers].sort((left, right) => {
    if (left.laneRank !== right.laneRank) {
      return (left.laneRank - right.laneRank) * laneDirection;
    }

    return left.clip.startQ - right.clip.startQ;
  });
}

// The Vertical arrangement with no spacing: `slotCount` equal full-width
// bands, top to bottom.
export function resolveFrameBounds(
  index: number,
  slotCount: number,
  canvasAspect: number,
): FrameBounds {
  const normalizedSlotCount = Math.max(1, slotCount);
  const slotHeight = 2 / normalizedSlotCount;
  const halfHeight = slotHeight / 2;

  return {
    centerX: 0,
    centerY: 1 - slotHeight * (index + 0.5),
    halfWidth: 1,
    halfHeight,
    aspect: canvasAspect * normalizedSlotCount,
  };
}

// Half extents that make a source of `sourceAspect` cover `frame` without
// distortion. `canvasAspect` converts between x and y clip-space units.
export function resolveCoverHalfExtents(
  frame: FrameBounds,
  sourceAspect: number,
  canvasAspect: number,
): HalfExtents {
  if (sourceAspect > frame.aspect) {
    return {
      x: (frame.halfHeight * sourceAspect) / Math.max(canvasAspect, 0.0001),
      y: frame.halfHeight,
    };
  }

  return {
    x: frame.halfWidth,
    y: (frame.halfWidth * canvasAspect) / Math.max(sourceAspect, 0.0001),
  };
}

// Vertical shift that pins the top or bottom edge of a source taller than its
// slot to the slot's matching edge.
export function resolveAnchorOffsetY(
  frame: FrameBounds,
  halfExtentY: number,
  anchor: LayoutAnchor,
) {
  if (anchor === "top") {
    return frame.halfHeight - halfExtentY;
  }

  if (anchor === "bottom") {
    return halfExtentY - frame.halfHeight;
  }

  return 0;
}

// Band `index` of `count` in whole framebuffer pixels (origin bottom-left).
// Edges are rounded from the same row positions for neighboring bands, so
// the boxes tile the surface with no gap or overlap at any size.
export function resolveBandScissor(
  index: number,
  count: number,
  width: number,
  height: number,
): ScissorBox {
  const normalizedCount = Math.max(1, count);
  const topRow = Math.round((index * height) / normalizedCount);
  const bottomRow = Math.round(((index + 1) * height) / normalizedCount);

  return {
    x: 0,
    y: height - bottomRow,
    width: Math.max(1, width),
    height: Math.max(1, bottomRow - topRow),
  };
}

export function resolveLayerPlacement(options: {
  index: number;
  count: number;
  canvasWidth: number;
  canvasHeight: number;
  sourceWidth: number;
  sourceHeight: number;
  visual: LayerVisual;
  // Absent means stacked bands with no spacing.
  order?: CompositionOrder;
  // The box the layer fills, when it isn't its slot: a text layer's box,
  // which its Transform resizes.
  frame?: FrameBounds;
  // Where an animated Order's layer is on its way between slots.
  motion?: SlotMotion;
}): LayerPlacement {
  const { index, count, canvasWidth, canvasHeight, visual, motion } = options;
  const order = options.order ?? DEFAULT_COMPOSITION_ORDER;
  const canvasAspect = canvasWidth / Math.max(1, canvasHeight);
  const sourceAspect = options.sourceWidth / Math.max(1, options.sourceHeight);
  const frame =
    options.frame ??
    resolveSlotBounds(index, count, order, canvasWidth, canvasHeight, motion);
  const cover = resolveCoverHalfExtents(frame, sourceAspect, canvasAspect);
  const layoutScale = Math.max(1, visual.scale);
  const halfExtents = { x: cover.x * layoutScale, y: cover.y * layoutScale };
  const anchorOffsetY = resolveAnchorOffsetY(
    frame,
    halfExtents.y,
    visual.layoutAnchor,
  );

  return {
    frame,
    halfExtents,
    translate: {
      x: frame.centerX + visual.translateX * frame.halfWidth,
      y: frame.centerY + anchorOffsetY + visual.translateY * frame.halfHeight,
    },
    scissor: resolveSlotScissor(
      index,
      count,
      order,
      canvasWidth,
      canvasHeight,
      motion,
    ),
    opacity: resolveSlotOpacity(order, motion),
  };
}
