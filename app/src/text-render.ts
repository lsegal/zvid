// Draws a text clip into a canvas the size of its box with Canvas 2D: fill
// (solid or gradient), optional solid or dashed stroke outline, drop shadow,
// underline and strikethrough. Preview and export both upload the result as the layer's
// texture, so they draw identically.

import { formatCssColor } from "./fill-paint.ts";
import { type FontFace, formatFontSpec } from "./text-fonts.ts";
import { layoutText, type TextLayout } from "./text-layout.ts";
import { MIN_FONT_SIZE, type TextStyle } from "./text-style.ts";
import {
  type Context2D,
  createPaintStyle,
  fontMeasurer,
  measureFontBox,
  setLetterSpacing,
  setShadow,
  setStrokeDash,
  supportsLetterSpacing,
} from "./text-render-canvas.ts";
import { drawCircleText } from "./text-render-circle.ts";

export type TextCanvas = OffscreenCanvas | HTMLCanvasElement;

export function createTextCanvas(
  width: number,
  height: number,
): TextCanvas | undefined {
  if (typeof OffscreenCanvas !== "undefined") {
    return new OffscreenCanvas(width, height);
  }
  if (typeof document !== "undefined") {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    return canvas;
  }
  return undefined;
}

// Lays the style's text out in a `width` × `height` box, measuring with
// the context in the face at each size tried.
export function layoutTextStyle(
  context: Context2D,
  style: TextStyle,
  face: FontFace,
  width: number,
  height: number,
  scale: number,
): TextLayout {
  return layoutText(
    {
      text: style.allCaps ? style.text.toUpperCase() : style.text,
      fontSize: style.fontSize * scale,
      minFontSize: MIN_FONT_SIZE * scale,
      resizeToFit: style.resizeToFit,
      lineHeight: style.lineHeight,
      letterSpacing: style.letterSpacing,
      align: style.align,
      verticalAlign: style.verticalAlign,
      width,
      height,
      padding: style.padding * scale,
    },
    fontMeasurer(context, face),
  );
}

type Run = { text: string; x: number; baseline: number };

// Draws a run of text left-aligned at `x`, a character at a time where the
// context can't space letters itself.
function drawRun(
  context: Context2D,
  run: Run,
  spacing: number,
  mode: "fill" | "stroke",
) {
  const draw = (text: string, x: number) =>
    mode === "fill"
      ? context.fillText(text, x, run.baseline)
      : context.strokeText(text, x, run.baseline);
  if (!spacing || supportsLetterSpacing(context)) {
    draw(run.text, run.x);
    return;
  }
  let x = run.x;
  for (const character of run.text) {
    draw(character, x);
    x += context.measureText(character).width + spacing;
  }
}

type Decoration = { x: number; y: number; width: number };

type TextLine = TextLayout["lines"][number];

function lineRuns(line: TextLine, baseline: number): Run[] {
  if (line.words) {
    return line.words.map((word) => ({ text: word.text, x: word.x, baseline }));
  }
  return [{ text: line.text, x: line.x, baseline }];
}

// The underline and strikethrough the style asks for under a line of text.
function lineDecorations(
  line: TextLine,
  baseline: number,
  style: TextStyle,
  fontSize: number,
): Decoration[] {
  if (!line.text) {
    return [];
  }
  const decoration = (y: number) => ({ x: line.x, y, width: line.width });
  return [
    ...(style.underline ? [decoration(baseline + fontSize * 0.1)] : []),
    ...(style.strikethrough ? [decoration(baseline - fontSize * 0.3)] : []),
  ];
}

// The runs of text to draw and the lines to decorate them with.
function layoutRuns(
  context: Context2D,
  layout: TextLayout,
  style: TextStyle,
) {
  const { fontSize, lineHeight } = layout;
  // Lines sit centered in their line box on the font's own ascent and descent.
  const { ascent, descent } = measureFontBox(context, fontSize);
  const runs: Run[] = [];
  const decorations: Decoration[] = [];
  for (const line of layout.lines) {
    const baseline = line.y + (lineHeight - ascent - descent) / 2 + ascent;
    runs.push(...lineRuns(line, baseline));
    decorations.push(...lineDecorations(line, baseline, style, fontSize));
  }
  return { runs, decorations };
}

/**
 * Draws the text into `canvas`, sized to the box (`width` × `height`
 * pixels). `scale` converts the style's 1080p pixel sizes to the output.
 */
export function drawText(
  canvas: TextCanvas,
  style: TextStyle,
  face: FontFace,
  width: number,
  height: number,
  scale: number,
) {
  const context = canvas.getContext("2d") as Context2D | null;
  if (!context) {
    return undefined;
  }
  context.clearRect(0, 0, canvas.width, canvas.height);
  if (style.path === "circle") {
    return drawCircleText(context, style, face, { width, height, scale });
  }
  const layout = layoutTextStyle(context, style, face, width, height, scale);
  const { fontSize } = layout;
  const spacing = style.letterSpacing * fontSize;
  context.font = formatFontSpec(face, fontSize);
  setLetterSpacing(context, spacing);
  context.textAlign = "left";
  context.textBaseline = "alphabetic";

  const { runs, decorations } = layoutRuns(context, layout, style);
  const thickness = Math.max(1, fontSize * 0.06);

  const applyShadow = (on: boolean) =>
    setShadow(context, on ? style.shadow : undefined, scale);

  // The stroke is centered on the outline and the fill covers its inner
  // half, so the visible outline is the stroke width. The shadow is cast by
  // whichever is drawn first, so it is only drawn once.
  if (style.stroke) {
    applyShadow(true);
    context.strokeStyle = formatCssColor(style.stroke.color);
    context.lineWidth = style.stroke.width * scale * 2;
    context.lineJoin = "round";
    setStrokeDash(context, style.stroke, scale);
    for (const run of runs) {
      drawRun(context, run, spacing, "stroke");
    }
    for (const line of decorations) {
      context.strokeRect(line.x, line.y - thickness / 2, line.width, thickness);
    }
    setStrokeDash(context, undefined, scale);
  }
  applyShadow(!style.stroke);
  context.fillStyle = createPaintStyle(context, style.paint, width, height);
  for (const run of runs) {
    drawRun(context, run, spacing, "fill");
  }
  for (const line of decorations) {
    context.fillRect(line.x, line.y - thickness / 2, line.width, thickness);
  }
  applyShadow(false);
  return layout;
}
