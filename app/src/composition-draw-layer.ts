// Draws one layer of the composite (see composition-draw.ts) into its slot.
import { bindCompositeState, drawQuad } from "./composition-draw-gl.ts";
import { frameLayer, layerUniforms } from "./composition-draw-layer-frame.ts";
import {
  type LayerDrawContext,
  uploadLayerSource,
} from "./composition-draw-layer-source.ts";
import { sourceBounds } from "./composition-framing.ts";
import { type DrawnMask, drawMaskedQuad } from "./composition-layer-mask.ts";
import {
  isSlotScissorEmpty,
  resolveLayerPlacement,
} from "./composition-layout.ts";
import {
  canvasBoxToFrame,
  frameBoxInCanvas,
  isIdentityChain,
  matrixQuadAxes,
  quadAxes,
  visualTransformChain,
  visualTransformMatrix,
} from "./composition-transform.ts";
import type { TextureRegion } from "./fx-shaders/chain.ts";

// A surface a stack of layers is drawn into: the canvas itself
// (`framebuffer` null) or an offscreen target the FX clips can read back.
export type StackTarget = {
  framebuffer: WebGLFramebuffer | null;
  width: number;
  height: number;
  region?: TextureRegion;
};

export type LayerDraw = Omit<LayerDrawContext, "surface"> & {
  target: StackTarget;
  mask?: DrawnMask;
};

// Draws `entry` into slot `index` of `count` of `target`, arranged by
// `order`, or where `motion` has it on its way between slots, masked by
// `mask` when given. Returns false when it was drawn from a nearby raster.
export function drawLayer(draw: LayerDraw): boolean {
  const { resources, target, order, entry, index, count, motion } = draw;
  const { gl, effectChain } = resources;
  const { width, height } = target;
  // A clip squished to nothing shows no sliver of itself.
  if (isSlotScissorEmpty(index, count, order, width, height, motion)) {
    return true;
  }
  const surface = { width, height };
  const context: LayerDrawContext = { ...draw, surface };
  const source = uploadLayerSource(context);
  if (!source) {
    return true;
  }
  const { textBox } = source;

  const placement = resolveLayerPlacement({
    index,
    count: count,
    canvasWidth: width,
    canvasHeight: height,
    sourceWidth: source.width,
    sourceHeight: source.height,
    visual: entry.visual,
    order,
    frame: textBox && canvasBoxToFrame(textBox.box, surface),
    motion,
  });
  const { frame, halfExtents, translate, scissor, opacity } = placement;
  let texture = source.texture;
  let uniforms = layerUniforms(
    quadAxes(
      [halfExtents.x, halfExtents.y],
      [translate.x, translate.y],
      (entry.visual.rotationDeg * Math.PI) / 180,
    ),
    entry.visual,
    entry.visual.opacity * source.opacity * opacity,
  );

  // A Transform moves the layer's whole source about its slot, and the slot
  // crops what it draws, so moving a source that covers its slot reveals
  // what the slot cropped away: by the clip's own Transform inside its
  // layer's Transform, with their Moves.
  const transformed = !isIdentityChain(visualTransformChain(entry.visual));
  const matrix = transformed
    ? (textBox?.matrix ??
      visualTransformMatrix(
        frameBoxInCanvas(frame, surface),
        surface,
        entry.visual,
      ))
    : undefined;
  // The clip's own chain steps come first, then its layer's.
  const steps = effectChain.prepare(entry.effectChain);
  if (matrix && !textBox && !steps.length && !entry.visual.rotationDeg) {
    // An unrotated source with no effects to run is drawn transformed
    // directly, whole, sparing a framing pass.
    uniforms = layerUniforms(
      matrixQuadAxes(sourceBounds(placement, 0), matrix, surface),
      entry.visual,
      entry.visual.opacity * source.opacity * opacity,
    );
  } else if (steps.length || transformed) {
    ({ texture, uniforms } = frameLayer(context, {
      source,
      placement,
      steps,
      matrix,
    }));
  }

  bindCompositeState(resources, target.framebuffer, width, height);
  // Every layer is cropped to its slot, transformed or not, so a Transform
  // or Move never spills into a neighboring slot or the spacing between
  // them.
  // Without an Order the slot is the whole of `target`: the canvas, or the
  // box of the FX clip arranging it.
  gl.enable(gl.SCISSOR_TEST);
  gl.scissor(scissor.x, scissor.y, scissor.width, scissor.height);
  const { mask } = draw;
  if (mask) {
    drawMaskedQuad(gl, resources.masked, mask, width, height, (located) =>
      drawQuad(resources, texture, uniforms, located),
    );
  } else {
    drawQuad(resources, texture, uniforms);
  }
  return source.settled;
}
