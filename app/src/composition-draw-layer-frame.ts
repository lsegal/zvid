// Frames a layer (see composition-draw-layer.ts) offscreen when its effects
// or Transforms need it framed before it is drawn into its slot.
import type { CompositeVisual } from "./composition-draw.ts";
import type { CompositeUniforms } from "./composition-draw-gl.ts";
import type {
  LayerDrawContext,
  LayerSource,
} from "./composition-draw-layer-source.ts";
import {
  frameWholeSource,
  renderLayerFrame,
  transformShrink,
  wholeSourceFrameSize,
} from "./composition-framing.ts";
import type { LayerPlacement } from "./composition-layout.ts";
import { fitTextureSize } from "./composition-textures.ts";
import {
  type Matrix2D,
  matrixQuadAxes,
  type QuadAxes,
  quadAxes,
} from "./composition-transform.ts";
import type { PreparedEffectStep, TextureRegion } from "./fx-shaders/chain.ts";
import { REFERENCE_OUTPUT_SIDE } from "./fx-shaders/types.ts";
import { bleedTextPlacement } from "./text-effect-bleed.ts";

// A layer's uniforms: `axes` with its color adjustments at `opacity`, built
// as one object since it runs for every layer every frame.
export function layerUniforms(
  axes: QuadAxes,
  visual: CompositeVisual,
  opacity: number,
): CompositeUniforms {
  return {
    axisX: axes.axisX,
    axisY: axes.axisY,
    offset: axes.offset,
    opacity,
    brightness: visual.brightness,
    contrast: visual.contrast,
    saturation: visual.saturation,
  };
}

// What a layer is framed from: its picture placed in its slot, the clip's
// and its layer's chain steps, and its Transforms' matrix when it has any.
export type LayerFraming = {
  source: LayerSource;
  placement: LayerPlacement;
  steps: PreparedEffectStep[];
  matrix: Matrix2D | undefined;
};

type FrameSize = { width: number; height: number };

// Runs the layer's chain steps on its framed picture.
function runLayerSteps(
  context: LayerDrawContext,
  framing: LayerFraming,
  framed: TextureRegion,
  frame: { size: FrameSize; scale: number; outputScale: number },
) {
  const { matrix } = framing;
  const { size, scale } = frame;
  return (
    context.resources.effectChain.run(
      framed,
      size.width,
      size.height,
      framing.steps,
      {
        time: context.frameContext.time,
        clipProgress: context.entry.clipProgress,
        resolution: [size.width, size.height],
        // The frame is in output pixels, unless a text box is scaled
        // down to fit a texture or a Transform shrinks it.
        pixelScale: scale * frame.outputScale,
        // The framed layer is written top row first, like a layer texture.
        bottomUp: false,
        // The Transforms stretch the frame where it is shown.
        displayScale: matrix && [
          Math.hypot(matrix.a, matrix.b) / scale,
          Math.hypot(matrix.c, matrix.d) / scale,
        ],
        frameScale: scale,
      },
    ) ?? framed
  );
}

// Text is framed at its box's size, so its effects see it unstretched,
// with room around the box for the effects that spread it past it. A
// transformed source is framed whole, past its slot where it covers it.
export function frameLayer(context: LayerDrawContext, framing: LayerFraming) {
  const { resources, entry, surface } = context;
  const { gl } = resources;
  const { source, placement, steps, matrix } = framing;
  const { textBox } = source;
  const outputScale =
    Math.min(surface.width, surface.height) / REFERENCE_OUTPUT_SIDE;
  const wholeTransformed = matrix && !textBox;
  const bled = wholeTransformed
    ? frameWholeSource(placement, entry.visual.rotationDeg)
    : bleedTextPlacement(placement, textBox?.box, steps, surface, outputScale);
  // A Transform that shrinks the slot frames it at the size it is drawn
  // at, keeping its aspect.
  const shrink = wholeTransformed ? transformShrink(matrix) : 1;
  const fitted =
    textBox &&
    fitTextureSize(gl, source.width * bled.grow.x, source.height * bled.grow.y);
  const { size, scale } = fitted
    ? { size: fitted, scale: fitted.factor }
    : wholeSourceFrameSize(gl, placement.scissor, bled.grow, shrink);
  const framed = renderLayerFrame(
    resources,
    source.texture,
    bled.placement,
    entry.visual,
    size,
    source.opacity,
  );
  const texture = !steps.length
    ? framed
    : runLayerSteps(context, framing, framed, { size, scale, outputScale });
  // The framed result already holds the layer's placement, so it fills
  // its slot exactly, or the box its Transforms move its frame to. A text
  // box already holds the Transforms' scale, so it is drawn without it,
  // padded as it was framed.
  const drawn = bled.placement.frame;
  const uniforms = layerUniforms(
    matrix
      ? matrixQuadAxes(drawn, matrix, surface)
      : quadAxes(
          [drawn.halfWidth, drawn.halfHeight],
          [drawn.centerX, drawn.centerY],
          0,
        ),
    entry.visual,
    entry.visual.opacity * placement.opacity,
  );
  return { texture, uniforms };
}
