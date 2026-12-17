// The picture a layer draws (see composition-draw-layer.ts): its media
// element's current frame, or its fill or text drawn at its slot's size.
import type {
  CompositeLayer,
  CompositeSurface,
  FrameContext,
  WebGlResources,
} from "./composition-draw.ts";
import { visualShrink } from "./composition-framing.ts";
import {
  resolveSlotBounds,
  resolveSlotScissor,
  type SlotMotion,
} from "./composition-layout.ts";
import type { CompositionOrder } from "./composition-order.ts";
import { retimeBlendedTexture } from "./composition-retime-blend.ts";
import {
  uploadFillTexture,
  uploadMediaTexture,
  uploadTextTexture,
} from "./composition-textures.ts";
import {
  type Box,
  frameBoxInCanvas,
  type Matrix2D,
  resolveVisualTextBox,
} from "./composition-transform.ts";
import type { FillPaint } from "./fill-paint.ts";
import { type TextureRegion, wholeTexture } from "./fx-shaders/chain.ts";
import { TEXT_REFERENCE_HEIGHT, type TextStyle } from "./text-style.ts";

// Everything drawing one layer into slot `index` of `count` of a surface,
// arranged by `order`, or where `motion` has it on its way between slots.
export type LayerDrawContext = {
  resources: WebGlResources;
  surface: CompositeSurface;
  order: CompositionOrder;
  mediaRefs: Map<string, HTMLMediaElement>;
  frameContext: FrameContext;
  entry: CompositeLayer;
  index: number;
  count: number;
  motion: SlotMotion | undefined;
};

export type LayerTextBox = { box: Box; matrix: Matrix2D };

export type LayerSource = {
  width: number;
  height: number;
  texture: TextureRegion;
  // A fill's, which its texture is drawn without.
  opacity: number;
  // False when it was drawn from a nearby raster.
  settled: boolean;
  textBox?: LayerTextBox;
};

type PaintedSize = {
  width: number;
  height: number;
  textBox: LayerTextBox | undefined;
};

// Undefined when there is nothing to draw yet.
export function uploadLayerSource(
  context: LayerDrawContext,
): LayerSource | undefined {
  return context.entry.fill || context.entry.text
    ? uploadPaintedSource(context)
    : uploadMediaSource(context);
}

function uploadMediaSource(context: LayerDrawContext): LayerSource | undefined {
  const { resources, entry, mediaRefs } = context;
  const { width, height } = context.surface;
  const uploaded = uploadMediaTexture(
    resources,
    entry,
    mediaRefs.get(entry.sourceKey),
    { width, height },
  );
  if (!uploaded) {
    return undefined;
  }
  return {
    width: uploaded.width,
    height: uploaded.height,
    texture: retimeBlendedTexture(resources, entry, mediaRefs, uploaded),
    opacity: 1,
    settled: true,
  };
}

// The size a fill or text is drawn at in its slot, where `at` has it.
function paintedSize(
  context: LayerDrawContext,
  at: SlotMotion | undefined,
): PaintedSize {
  const { entry, index, count, order, surface } = context;
  const { width, height } = surface;
  const slot = resolveSlotScissor(index, count, order, width, height, at);
  const size: PaintedSize = {
    width: Math.max(1, slot.width),
    height: Math.max(1, slot.height),
    textBox: undefined,
  };
  if (entry.text) {
    // The Transforms' scale resizes the text box, which the text is
    // laid out and drawn in at full size, rather than stretching it.
    const band = frameBoxInCanvas(
      resolveSlotBounds(index, count, order, width, height, at),
      surface,
    );
    size.textBox = resolveVisualTextBox(band, surface, entry.visual);
    size.width *= size.textBox.box.width / Math.max(1e-6, band.width);
    size.height *= size.textBox.box.height / Math.max(1e-6, band.height);
  }
  return size;
}

function uploadFill(
  context: LayerDrawContext,
  fill: FillPaint,
  raster: PaintedSize,
) {
  const { resources, entry, index, count, order, surface } = context;
  // A fill is drawn only as large as its Transforms show it.
  const shrink = visualShrink(
    resolveSlotBounds(index, count, order, surface.width, surface.height),
    surface,
    entry.visual,
  );
  return uploadFillTexture(
    resources,
    entry.sourceKey,
    fill,
    raster.width * shrink,
    raster.height * shrink,
    context.frameContext,
  );
}

// Fills and text are drawn at their slot's own size, so they cover the
// slot exactly in any arrangement. While an animated Order moves the slot,
// they keep the texture drawn at the size of the slot they are settled in,
// stretched to where the slot has got to, rather than being drawn again
// every frame.
function uploadPaintedSource(
  context: LayerDrawContext,
): LayerSource | undefined {
  const { resources, entry, motion, surface } = context;
  const moving = paintedSize(context, motion);
  const raster = motion ? paintedSize(context, undefined) : moving;
  const uploaded = entry.fill
    ? uploadFill(context, entry.fill, raster)
    : uploadTextTexture(
        resources,
        entry.sourceKey,
        entry.text as TextStyle,
        raster.width,
        raster.height,
        // Text sizes are given at 1080p and scale with the output's
        // short side, in portrait as in landscape.
        Math.min(surface.width, surface.height) / TEXT_REFERENCE_HEIGHT,
        context.frameContext,
      );
  if (!uploaded) {
    return undefined;
  }
  return {
    width: moving.width,
    height: moving.height,
    textBox: moving.textBox,
    texture: wholeTexture(uploaded.texture),
    opacity: entry.fill?.opacity ?? 1,
    settled: uploaded.settled,
  };
}
