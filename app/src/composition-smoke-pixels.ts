// Pixel probes for the compositor layout smoke test (see
// composition-smoke.ts).
import {
  type LayoutAnchor,
  resolveSlotBounds,
  resolveSpacingPixels,
} from "./composition-layout.ts";
import type { CompositionOrder } from "./composition-order.ts";
import {
  CANVAS_HEIGHT,
  CANVAS_WIDTH,
  type EffectMode,
  LAYER_COLORS,
  type Rgb,
  TOLERANCE,
  ZOOM_SCALE,
  ZOOM_Y,
} from "./composition-smoke-scene.ts";

// A slot in canvas pixels, origin top-left.
export function slotRect(
  index: number,
  count: number,
  order: CompositionOrder,
) {
  const bounds = resolveSlotBounds(
    index,
    count,
    order,
    CANVAS_WIDTH,
    CANVAS_HEIGHT,
  );
  return {
    left: ((bounds.centerX - bounds.halfWidth + 1) / 2) * CANVAS_WIDTH,
    right: ((bounds.centerX + bounds.halfWidth + 1) / 2) * CANVAS_WIDTH,
    top: ((1 - (bounds.centerY + bounds.halfHeight)) / 2) * CANVAS_HEIGHT,
    bottom: ((1 - (bounds.centerY - bounds.halfHeight)) / 2) * CANVAS_HEIGHT,
    aspect: bounds.aspect,
  };
}

// Which third of the source shows at the center of a slot. The source covers
// its slot, so a source relatively taller than the slot shows only a slice,
// placed by the anchor. Layer effects work on that slice: Zoom & Pan picks
// its window inside what the slot shows, not inside the whole source.
export function expectedThird(
  anchor: LayoutAnchor,
  source: { width: number; height: number },
  slotAspect: number,
  effectMode: EffectMode,
) {
  const visible = Math.min(1, source.width / source.height / slotAspect);
  const start =
    anchor === "top"
      ? 0
      : anchor === "bottom"
        ? 1 - visible
        : (1 - visible) / 2;
  const withinBand =
    effectMode === "zoom" ? ZOOM_Y * (1 - ZOOM_SCALE) + ZOOM_SCALE / 2 : 0.5;
  return Math.min(2, Math.floor((start + visible * withinBand) * 3));
}

export function readPixel(
  gl: WebGLRenderingContext,
  x: number,
  yFromTop: number,
) {
  const pixel = new Uint8Array(4);
  gl.readPixels(
    Math.round(x),
    CANVAS_HEIGHT - 1 - Math.round(yFromTop),
    1,
    1,
    gl.RGBA,
    gl.UNSIGNED_BYTE,
    pixel,
  );
  return [pixel[0], pixel[1], pixel[2]] as Rgb;
}

// Black (nothing decoded yet, or the Order's default border) or the
// compositor's clear color.
export function isEmpty(pixel: Rgb) {
  const [r, g, b] = pixel;
  return r + g + b < 24 || isClearColor(pixel);
}

function isClearColor([r, g, b]: Rgb) {
  return r < 30 && g < 30 && b < 40 && b > r;
}

export function slotsHaveContent(
  gl: WebGLRenderingContext,
  count: number,
  order: CompositionOrder,
) {
  for (let slot = 0; slot < count; slot++) {
    const rect = slotRect(slot, count, order);
    const x = (rect.left + rect.right) / 2;
    const y = (rect.top + rect.bottom) / 2;
    if (isEmpty(readPixel(gl, x, y))) return false;
  }
  return true;
}

export function matches(actual: Rgb, expected: Rgb) {
  return actual.every(
    (value, index) => Math.abs(value - expected[index]) <= TOLERANCE,
  );
}

// With spacing, the middle of the gap after each slot shows the Order's
// border, black by default; without it, the next slot starts right away.
// Grid cells with no layer show the border too.
export function checkGaps(
  gl: WebGLRenderingContext,
  count: number,
  order: CompositionOrder,
) {
  const failures: string[] = [];
  const gap = resolveSpacingPixels(order, CANVAS_WIDTH, CANVAS_HEIGHT);
  const columns =
    order.arrangement === "horizontal"
      ? count
      : order.arrangement === "grid"
        ? order.gridSize
        : 1;
  for (let slot = 0; slot < count; slot++) {
    const rect = slotRect(slot, count, order);
    const probes: Array<[string, number, number]> = [];
    if (slot % columns < columns - 1 && slot + 1 < count) {
      probes.push([
        "right",
        rect.right + gap / 2,
        (rect.top + rect.bottom) / 2,
      ]);
    }
    if (slot + columns < count) {
      probes.push([
        "below",
        (rect.left + rect.right) / 2,
        rect.bottom + gap / 2,
      ]);
    }
    for (const [side, x, y] of probes) {
      const pixel = readPixel(gl, x, y);
      if (gap >= 2 && !isEmpty(pixel)) {
        failures.push(
          `gap ${side} of slot ${slot} is rgb(${pixel.join(", ")}), not the background`,
        );
      }
      if (gap === 0 && isEmpty(pixel)) {
        failures.push(`seam ${side} of slot ${slot} shows the background`);
      }
    }
  }
  if (order.arrangement === "grid") {
    for (let cell = count; cell < order.gridSize ** 2; cell++) {
      const rect = slotRect(cell, count, order);
      const pixel = readPixel(
        gl,
        (rect.left + rect.right) / 2,
        (rect.top + rect.bottom) / 2,
      );
      if (!isEmpty(pixel)) {
        failures.push(
          `empty cell ${cell} is rgb(${pixel.join(", ")}), not the background`,
        );
      }
    }
  }
  return failures;
}

// Whether a slot's top and bottom edges show its own layer. Slot `slot`
// holds layer `slot`, the first lane in slot 0.
export function checkEdges(
  gl: WebGLRenderingContext,
  slot: number,
  { top, bottom, centerX }: { top: number; bottom: number; centerX: number },
) {
  const failures: string[] = [];
  const layer = slot;
  for (const [edge, y] of [
    ["top", top + 2],
    ["bottom", bottom - 3],
  ] as const) {
    const pixel = readPixel(gl, centerX, y);
    const primary = LAYER_COLORS[layer][0];
    const isLayer = primary.every(
      (value, index) =>
        value === 0 || Math.abs(pixel[index] - value) <= TOLERANCE,
    );
    if (!isLayer) {
      failures.push(
        `slot ${slot} ${edge} edge is rgb(${pixel.join(", ")}), not layer ${layer + 1}`,
      );
    }
  }
  return failures;
}
