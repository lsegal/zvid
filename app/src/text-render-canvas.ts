// Canvas 2D helpers the straight and circle text drawing share (see
// text-render.ts).

import { formatCssColor, type GradientStop } from "./fill-paint.ts";
import { type FontFace, formatFontSpec } from "./text-fonts.ts";
import type { TextPaint, TextStyle } from "./text-style.ts";

type Canvas2D = CanvasRenderingContext2D;
export type Context2D = OffscreenCanvasRenderingContext2D | Canvas2D;

// The text box's size in pixels, and the scale from the style's 1080p pixel
// sizes to the output.
export type TextBox = { width: number; height: number; scale: number };

// Canvas `letterSpacing` is newer than the rest of Canvas 2D. Without it,
// characters are drawn one at a time.
export function supportsLetterSpacing(context: Context2D) {
  return "letterSpacing" in context;
}

export function setLetterSpacing(context: Context2D, pixels: number) {
  if (supportsLetterSpacing(context)) {
    context.letterSpacing = `${pixels}px`;
  }
}

// Measures text with the context in `face`, switching the context's font
// only when the size changes. Starts with letter spacing off.
export function fontMeasurer(context: Context2D, face: FontFace) {
  let measuredSize = Number.NaN;
  setLetterSpacing(context, 0);
  return (text: string, fontSize: number) => {
    if (fontSize !== measuredSize) {
      context.font = formatFontSpec(face, fontSize);
      measuredSize = fontSize;
    }
    return context.measureText(text).width;
  };
}

type Point = [x: number, y: number];

// CSS gradient geometry: a linear gradient runs through the box center at
// its angle, just long enough to reach the far corners; a radial one reaches
// the farthest corner. `toLocal` maps box points into the context's current
// transform, so a rotated glyph still shows its part of the box's gradient.
export function createPaintStyle(
  context: Context2D,
  paint: TextPaint,
  width: number,
  height: number,
  toLocal: (point: Point) => Point = (point) => point,
) {
  if (paint.kind === "solid") {
    return formatCssColor(paint.color);
  }
  const centerX = width / 2;
  const centerY = height / 2;
  let gradient: CanvasGradient;
  if (paint.kind === "linear") {
    const radians = (paint.angleDeg * Math.PI) / 180;
    const sin = Math.sin(radians);
    const cos = Math.cos(radians);
    const half = (Math.abs(width * sin) + Math.abs(height * cos)) / 2;
    const [x0, y0] = toLocal([centerX - sin * half, centerY + cos * half]);
    const [x1, y1] = toLocal([centerX + sin * half, centerY - cos * half]);
    gradient = context.createLinearGradient(x0, y0, x1, y1);
  } else {
    const [x, y] = toLocal([centerX, centerY]);
    gradient = context.createRadialGradient(
      x,
      y,
      0,
      x,
      y,
      Math.hypot(centerX, centerY),
    );
  }
  for (const stop of paint.stops as GradientStop[]) {
    gradient.addColorStop(stop.offset, formatCssColor(stop.color));
  }
  return gradient;
}

// The font's own ascent and descent at the context's current font.
export function measureFontBox(context: Context2D, fontSize: number) {
  const metrics = context.measureText("Hg");
  return {
    ascent: metrics.fontBoundingBoxAscent || fontSize * 0.8,
    descent: metrics.fontBoundingBoxDescent || fontSize * 0.2,
  };
}

// Dashes the context's strokes as the style's stroke asks, or makes them
// solid. Each glyph run starts the pattern afresh.
export function setStrokeDash(
  context: Context2D,
  stroke: TextStyle["stroke"],
  scale: number,
) {
  const dash = stroke?.dash;
  context.setLineDash(dash ? [dash.length * scale, dash.gap * scale] : []);
  context.lineDashOffset = dash ? dash.offset * scale : 0;
}

export function setShadow(
  context: Context2D,
  shadow: TextStyle["shadow"],
  scale: number,
) {
  context.shadowColor = shadow ? formatCssColor(shadow.color) : "transparent";
  context.shadowBlur = shadow ? shadow.blur * scale : 0;
  context.shadowOffsetX = shadow ? shadow.offsetX * scale : 0;
  context.shadowOffsetY = shadow ? shadow.offsetY * scale : 0;
}
