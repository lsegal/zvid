// Text drawn round a circle (see text-render.ts).

import { formatCssColor } from "./fill-paint.ts";
import { type FontFace, formatFontSpec } from "./text-fonts.ts";
import { type CircleTextLayout, layoutCircleText } from "./text-path.ts";
import {
  type Context2D,
  createPaintStyle,
  fontMeasurer,
  measureFontBox,
  setShadow,
  setStrokeDash,
  type TextBox,
} from "./text-render-canvas.ts";
import { MIN_FONT_SIZE, type TextStyle } from "./text-style.ts";

// Draws the text round a circle centered in the box, each character upright
// to the circle. Vertical places it against the circle: Top sits on it,
// Middle centers on it and Bottom hangs inside it.
export function drawCircleText(
  context: Context2D,
  style: TextStyle,
  face: FontFace,
  box: TextBox,
): CircleTextLayout {
  const { width, height, scale } = box;
  const radius = style.pathRadius * scale;
  const layout = layoutCircleText(
    {
      text: style.allCaps ? style.text.toUpperCase() : style.text,
      fontSize: style.fontSize * scale,
      minFontSize: MIN_FONT_SIZE * scale,
      resizeToFit: style.resizeToFit,
      letterSpacing: style.letterSpacing,
      align: style.align,
      radius,
    },
    fontMeasurer(context, face),
  );
  const { fontSize } = layout;
  context.font = formatFontSpec(face, fontSize);
  context.textAlign = "left";
  context.textBaseline = "alphabetic";
  const { ascent, descent } = measureFontBox(context, fontSize);
  const baseline =
    style.verticalAlign === "top"
      ? radius
      : style.verticalAlign === "bottom"
        ? radius - ascent
        : radius - (ascent - descent) / 2;
  const centerX = width / 2;
  const centerY = height / 2;
  const thickness = Math.max(1, fontSize * 0.06);
  const decorations = [
    ...(style.underline ? [baseline - fontSize * 0.1] : []),
    ...(style.strikethrough ? [baseline + fontSize * 0.3] : []),
  ];

  // Shadow offsets ignore the context's transform, so they stay in the box.
  const applyShadow = (on: boolean) =>
    setShadow(context, on ? style.shadow : undefined, scale);
  const drawGlyphs = (mode: "fill" | "stroke", shadow: boolean) => {
    applyShadow(shadow);
    for (const glyph of layout.glyphs) {
      const rotation = glyph.angle + Math.PI / 2;
      context.setTransform(1, 0, 0, 1, centerX, centerY);
      context.rotate(rotation);
      if (mode === "fill") {
        const cos = Math.cos(rotation);
        const sin = Math.sin(rotation);
        context.fillStyle = createPaintStyle(
          context,
          style.paint,
          width,
          height,
          ([x, y]) => [
            (x - centerX) * cos + (y - centerY) * sin,
            (y - centerY) * cos - (x - centerX) * sin,
          ],
        );
        context.fillText(glyph.text, -glyph.width / 2, -baseline);
      } else {
        context.strokeText(glyph.text, -glyph.width / 2, -baseline);
      }
    }
    context.setTransform(1, 0, 0, 1, 0, 0);
  };
  const drawDecorations = (lineWidth: number, shadow: boolean) => {
    applyShadow(shadow);
    context.lineWidth = lineWidth;
    context.lineCap = "butt";
    for (const decoration of decorations) {
      context.beginPath();
      context.arc(
        centerX,
        centerY,
        Math.max(0, decoration),
        layout.startAngle,
        layout.startAngle + layout.sweep,
      );
      context.stroke();
    }
  };

  // As on straight text, the stroke goes under the fill and whichever is
  // drawn first casts the shadow.
  if (style.stroke) {
    context.strokeStyle = formatCssColor(style.stroke.color);
    context.lineWidth = style.stroke.width * scale * 2;
    context.lineJoin = "round";
    setStrokeDash(context, style.stroke, scale);
    drawGlyphs("stroke", true);
    drawDecorations(thickness + style.stroke.width * scale * 2, true);
    setStrokeDash(context, undefined, scale);
  }
  drawGlyphs("fill", !style.stroke);
  context.strokeStyle = createPaintStyle(context, style.paint, width, height);
  drawDecorations(thickness, !style.stroke);
  setShadow(context, undefined, scale);
  return layout;
}
