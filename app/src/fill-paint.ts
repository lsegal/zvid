// The paint a fill clip draws: a solid color or a linear/radial gradient,
// read from the Color effect on the clip or its layer. Colors and
// gradients are stored as the CSS strings the color picker produces, such
// as `rgba(255,0,0,1)` or `linear-gradient(90deg, rgba(0,0,0,1) 0%, ...)`,
// so the timeline can show them directly and the compositor parses them
// here.

import { formatCssColor, type Rgba } from "./css-color.ts";
import type { GradientStop } from "./css-gradient.ts";

export { formatCssColor, parseCssColor, type Rgba } from "./css-color.ts";
export {
  type GradientStop,
  type ParsedGradient,
  parseCssGradient,
} from "./css-gradient.ts";

export type FillPaint =
  | { kind: "solid"; color: Rgba; opacity: number }
  | {
      kind: "linear";
      // CSS angle: 0° points up, 90° right, clockwise.
      angleDeg: number;
      stops: GradientStop[];
      opacity: number;
    }
  | { kind: "radial"; stops: GradientStop[]; opacity: number };

export type FillEffect = {
  trackId: string;
  effectName: string;
  parameters: Array<{ key: string; value: string; numericValue?: number }>;
  enabled?: boolean;
};

function sampleStops(stops: readonly GradientStop[], t: number): Rgba {
  if (t <= stops[0].offset) {
    return stops[0].color;
  }
  for (let index = 1; index < stops.length; index += 1) {
    const to = stops[index];
    if (t <= to.offset) {
      const from = stops[index - 1];
      const span = to.offset - from.offset;
      const mix = span > 0 ? (t - from.offset) / span : 1;
      return {
        r: from.color.r + (to.color.r - from.color.r) * mix,
        g: from.color.g + (to.color.g - from.color.g) * mix,
        b: from.color.b + (to.color.b - from.color.b) * mix,
        a: from.color.a + (to.color.a - from.color.a) * mix,
      };
    }
  }
  return stops[stops.length - 1].color;
}

/**
 * The paint's color at pixel center (`x`, `y`) of a `width` × `height`
 * frame, with `y` growing downwards, following CSS gradient geometry.
 */
export function sampleFillPaint(
  paint: FillPaint,
  x: number,
  y: number,
  width: number,
  height: number,
): Rgba {
  let color: Rgba;
  if (paint.kind === "solid") {
    color = paint.color;
  } else {
    const dx = x - width / 2;
    const dy = y - height / 2;
    let t: number;
    if (paint.kind === "linear") {
      const radians = (paint.angleDeg * Math.PI) / 180;
      const sin = Math.sin(radians);
      const cos = Math.cos(radians);
      const length = Math.abs(width * sin) + Math.abs(height * cos);
      t = length > 0 ? (dx * sin - dy * cos) / length + 0.5 : 0;
    } else {
      const radius = Math.hypot(width / 2, height / 2);
      t = radius > 0 ? Math.hypot(dx, dy) / radius : 0;
    }
    color = sampleStops(paint.stops, t);
  }
  return { ...color, a: color.a * paint.opacity };
}

/**
 * RGBA bytes for the paint over a `width` × `height` frame, top row first,
 * ready to upload as a texture.
 */
export function rasterizeFillPaint(
  paint: FillPaint,
  width: number,
  height: number,
) {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  const pixels = new Uint8Array(w * h * 4);
  for (let row = 0; row < h; row += 1) {
    for (let column = 0; column < w; column += 1) {
      const { r, g, b, a } = sampleFillPaint(
        paint,
        column + 0.5,
        row + 0.5,
        w,
        h,
      );
      const offset = (row * w + column) * 4;
      pixels[offset] = Math.round(r);
      pixels[offset + 1] = Math.round(g);
      pixels[offset + 2] = Math.round(b);
      pixels[offset + 3] = Math.round(a * 255);
    }
  }
  return { width: w, height: h, pixels };
}

/** CSS `background` for a fill clip's timeline swatch. */
export function formatFillPaintCss(paint: FillPaint) {
  const withOpacity = (color: Rgba) =>
    formatCssColor({ ...color, a: color.a * paint.opacity });
  if (paint.kind === "solid") {
    return withOpacity(paint.color);
  }

  const stops = paint.stops
    .map(
      (stop) =>
        `${withOpacity(stop.color)} ${Number((stop.offset * 100).toFixed(2))}%`,
    )
    .join(", ");
  return paint.kind === "linear"
    ? `linear-gradient(${Number(paint.angleDeg.toFixed(2))}deg, ${stops})`
    : `radial-gradient(circle, ${stops})`;
}

// The Color effect's own parameters, kept here so existing imports still
// resolve.
export * from "./fx/effects/color/color.ts";
