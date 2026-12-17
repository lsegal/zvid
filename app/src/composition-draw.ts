import {
  borderClearColor,
  sceneClearColor,
} from "./composition-clear-color.ts";
import type { RetimeBlend } from "./composition-clip-timing.ts";
import { bindCompositeState, drawQuad } from "./composition-draw-gl.ts";
import { drawLayer, type StackTarget } from "./composition-draw-layer.ts";
import { takesCompositeSlot } from "./composition-draw-slots.ts";
import {
  applyFxClip,
  drawFxResult,
  type FxMaskProgram,
  placeArrangement,
} from "./composition-fx-clip.ts";
import {
  type CompositeUniformLocations,
  drawLayerMask,
  findMaskTargets,
  type MaskDrawing,
  type MaskedComposite,
} from "./composition-layer-mask.ts";
import {
  type LayerDrawStep,
  type LayerVisual,
  planHiddenLayerDraws,
  planLayerDraws,
  type TransitionComps,
} from "./composition-layout.ts";
import {
  type CompositionOrder,
  DEFAULT_COMPOSITION_ORDER,
} from "./composition-order.ts";
import {
  beginTextureDraw,
  type MediaSource,
  type SourceTextures,
} from "./composition-textures.ts";
import { type QuadAxes, quadAxes } from "./composition-transform.ts";
import { drawTransition } from "./composition-transition-draw.ts";
import type { FillPaint } from "./fill-paint.ts";
import type { LayerMask } from "./fx/effects/mask/mask.ts";
import type { TransitionRenderer } from "./fx/effects/transition/renderer.ts";
import type { TransitionSettings } from "./fx/effects/transition/transition.ts";
import type { AudioBands } from "./fx-shaders/audio-bands.ts";
import {
  type EffectChainRenderer,
  type PreparedEffectStep,
  type TextureRegion,
  wholeTexture,
} from "./fx-shaders/chain.ts";
import { PROGRAM_FRAME_ID, publishFrame } from "./fx-shaders/frame-analysis.ts";
import type { EffectChainStep } from "./fx-shaders/registry.ts";
import { recordRenderFrame } from "./render-stats.ts";
import type { TextStyle } from "./text-style.ts";

export {
  createWebGlResources,
  disposeWebGlResources,
  ensureWebGlResources,
} from "./composition-draw-resources.ts";

export type CompositeVisual = LayerVisual & {
  opacity: number;
  rotationDeg: number;
  brightness: number;
  contrast: number;
  saturation: number;
};

export type CompositeLayer = {
  // `laneId` is the layer the clip is on, which an Order can exclude. With
  // `clipProgress`, `durationSeconds` times an animated Order's slides.
  clip: {
    id?: string;
    startQ: number;
    laneId?: string;
    durationSeconds?: number;
  };
  // Image clips also name their kind, URL and file name.
  media: MediaSource["media"] & { id: string };
  // Seconds into the media the clip shows, which picks an animation's frame.
  mediaTime?: number;
  // Key of the media element in `mediaRefs` this layer draws from.
  sourceKey: string;
  isInBounds: boolean;
  laneRank: number;
  clipProgress: number;
  visual: CompositeVisual;
  effectChain: EffectChainStep[];
  // Set for fill clips, which draw this paint instead of a media element.
  fill?: FillPaint;
  // Set for text clips, which draw this text instead of a media element.
  text?: TextStyle;
  // Set for FX clips, which draw nothing and instead run `effectChain` on
  // the composite beneath them.
  fx?: boolean;
  // Set for FX clips with an Order, which arranges the layers beneath them
  // inside the clip's box before `effectChain` runs.
  order?: CompositionOrder;
  // Set for clips masked by another layer's drawn pixels, or FX clips
  // whose effects apply only where it lets them.
  mask?: LayerMask;
  // Set for FX clips with a Transition, which blends from the comp of the
  // layers beneath them at their start to the one at their end.
  transition?: TransitionSettings & TransitionComps;
  // Set for clips drawn only for a Transition, held on a frame.
  held?: boolean;
  // Set for clips a Retime blends, toward this next frame.
  blend?: RetimeBlend;
};

export type FrameContext = {
  time: number;
  audio: AudioBands;
  groupClipProgress: number;
  // Set for preview frames during playback, which may draw an animating
  // text or fill clip from a nearby raster rather than a new one every
  // frame.
  preview?: boolean;
};

export type CompositeSurface = { width: number; height: number };

export type WebGlResources = SourceTextures & {
  program: WebGLProgram;
  positionBuffer: WebGLBuffer;
  effectChain: EffectChainRenderer;
  transitions: TransitionRenderer;
  // A frame's FX clip chains and the layers it draws, reused each frame.
  fxSteps: Map<CompositeLayer, PreparedEffectStep[]>;
  drawnLayers: CompositeLayer[];
  // Copies an FX clip's adjusted composite back into its box, or blends it
  // there by its Mask.
  fxMask: FxMaskProgram;
  maskedFxMask: FxMaskProgram;
  uniforms: CompositeUniformLocations;
  // The layer shader for a layer a Mask masks by its Target's drawn alpha.
  masked: MaskedComposite;
};

// Returns false when a preview frame drew a clip from a nearby raster.
export function drawComposition(
  resources: WebGlResources,
  surface: CompositeSurface,
  activeClips: CompositeLayer[],
  mediaRefs: Map<string, HTMLMediaElement>,
  groupChain: EffectChainStep[],
  frameContext: FrameContext,
  order: CompositionOrder = DEFAULT_COMPOSITION_ORDER,
): boolean {
  const startedAt = performance.now();
  const { gl, effectChain } = resources;
  const { width, height } = surface;
  beginTextureDraw(resources, mediaRefs);
  effectChain.syncSurface(width, height);
  effectChain.settlePrecompiled();
  const groupSteps = effectChain.prepare(groupChain);
  // Each FX clip's chain, when it has one; an FX clip without effects
  // changes nothing, so it is skipped unless its Order arranges the layers
  // beneath it.
  const { fxSteps, drawnLayers } = resources;
  fxSteps.clear();
  for (const entry of activeClips) {
    if (entry.fx && entry.isInBounds) {
      const steps = effectChain.prepare(entry.effectChain);
      if (steps.length) {
        fxSteps.set(entry, steps);
      }
    }
  }
  // FX clips and the Global chain read the composite back, so it is drawn
  // offscreen when either has work to do.
  const scene =
    groupSteps.length || fxSteps.size
      ? effectChain.getSceneTarget(width, height)
      : null;
  const sceneTarget: StackTarget = {
    framebuffer: scene?.framebuffer ?? null,
    width,
    height,
    region: scene ? wholeTexture(scene.texture) : undefined,
  };
  bindCompositeState(resources, sceneTarget.framebuffer, width, height);
  // The Global Order's border fills its gaps and empty cells.
  gl.clearColor(...sceneClearColor(order));
  gl.clear(gl.COLOR_BUFFER_BIT);

  // FX clips and the layers the Order excludes take no slot, and a Grid has
  // one cell per arranged layer, so arranged layers past the last cell are
  // not drawn. Clips on hidden layers are drawn only into the masks that
  // target them.
  drawnLayers.length = 0;
  for (const entry of activeClips) {
    if (takesCompositeSlot(entry, fxSteps, mediaRefs)) {
      drawnLayers.push(entry);
    }
  }
  // Draws a picture onto `target` with `axes`, unadjusted.
  const drawPicture = (
    target: { framebuffer: WebGLFramebuffer | null } & CompositeSurface,
    source: TextureRegion,
    axes: QuadAxes,
  ) => {
    bindCompositeState(
      resources,
      target.framebuffer,
      target.width,
      target.height,
    );
    drawQuad(resources, source, {
      ...axes,
      opacity: 1,
      brightness: 0,
      contrast: 1,
      saturation: 1,
    });
  };
  let settled = true;
  const planned = planLayerDraws(drawnLayers, order);
  // What a Mask finds its Target among: the planned steps, and the hidden
  // layers' clips, which only masks draw, on the canvas.
  const hiddenSteps = planHiddenLayerDraws(drawnLayers);
  const maskable = hiddenSteps.length ? [...planned, ...hiddenSteps] : planned;
  // The layers whose masks are being drawn, so a cycle of masks ends.
  const masking = new Set<CompositeLayer>();
  // A layer or FX clip step's mask from mask target `slot` on: undefined
  // when it has none, or when it closes a cycle of masks, and null when its
  // Target draws nothing.
  const maskFor = (step: LayerDrawStep<CompositeLayer>, slot: number) => {
    const { mask } = step.entry;
    if (!mask || masking.has(step.entry)) {
      return undefined;
    }
    masking.add(step.entry);
    const drawn = drawLayerMask(
      maskDrawing,
      findMaskTargets(maskable, step, mask),
      mask,
      surface,
      slot,
    );
    masking.delete(step.entry);
    return drawn;
  };
  // An FX clip step's mask, drawn once what it processes is: false when
  // its Target draws nothing and it is Additive, so its effects apply
  // nowhere.
  const fxMaskFor = (step: LayerDrawStep<CompositeLayer>) => {
    const drawn = maskFor(step, 0);
    return drawn === null && step.entry.mask?.mode === "additive"
      ? false
      : (drawn ?? undefined);
  };
  // Draws a layer step on `target`, masked from mask target `slot` on.
  const drawLayerStep = (
    step: LayerDrawStep<CompositeLayer> & { type: "layer" },
    target: StackTarget,
    slot: number,
  ) => {
    const drawnMask = maskFor(step, slot);
    // With nothing drawn on its Target, an Additive mask shows nothing.
    if (drawnMask === null && step.entry.mask?.mode === "additive") {
      return;
    }
    const drawn = drawLayer({
      resources,
      target,
      // The Order, or the z-order overlay for a layer it excludes.
      order: step.order,
      mediaRefs,
      frameContext,
      entry: step.entry,
      index: step.slot,
      count: step.slotCount,
      motion: step.motion,
      mask: drawnMask ?? undefined,
    });
    settled = drawn && settled;
  };
  const maskDrawing: MaskDrawing<CompositeLayer> = {
    gl,
    effectChain,
    bind: (target) =>
      bindCompositeState(
        resources,
        target.framebuffer,
        target.width,
        target.height,
      ),
    placeArrangement: (step, parent) =>
      placeArrangement(gl, step.entry, parent),
    drawStep: (target, step, slot) => drawLayerStep(step, target, slot),
    drawHop: (target, source, axes) => drawPicture(target, source, axes),
  };
  const drawSteps = (
    steps: LayerDrawStep<CompositeLayer>[],
    target: StackTarget,
    depth: number,
  ) => {
    for (const step of steps) {
      if (step.type === "layer") {
        drawLayerStep(step, target, 0);
      } else if (step.type === "transition") {
        drawTransition(
          resources,
          step,
          target,
          depth,
          drawSteps,
          fxSteps.get(step.entry) ?? [],
          frameContext,
          () => fxMaskFor(step),
        );
      } else if (step.type === "arrange") {
        drawArrangement(step, target, depth);
      } else if (target.region && target.framebuffer) {
        const mask = fxMaskFor(step);
        if (mask !== false) {
          applyFxClip(
            resources,
            { framebuffer: target.framebuffer, region: target.region },
            { width: target.width, height: target.height },
            step.entry,
            fxSteps.get(step.entry) ?? [],
            frameContext,
            mask,
          );
        }
      }
    }
  };

  // An FX clip with an Order draws the layers beneath it into its own box,
  // arranged by its Order over its border color, runs the rest of its
  // chain on the result and draws that into its box on `parent`. Nothing is
  // beneath it there but the background, which a translucent border shows.
  const drawArrangement = (
    step: LayerDrawStep<CompositeLayer> & { type: "arrange" },
    parent: StackTarget,
    depth: number,
  ) => {
    const { entry } = step;
    const { size, axes } = placeArrangement(gl, entry, parent);
    const target = effectChain.getArrangementTarget(
      depth,
      size.width,
      size.height,
    );
    bindCompositeState(resources, target.framebuffer, size.width, size.height);
    gl.clearColor(...borderClearColor(step.order));
    gl.clear(gl.COLOR_BUFFER_BIT);
    drawSteps(step.steps, { ...size, ...target }, depth + 1);
    gl.disable(gl.SCISSOR_TEST);

    // The FX clip's other effects run on the arranged layers, where its
    // Mask lets them and by its Opacity.
    const arrangement = target.region;
    const mask = fxMaskFor(step);
    const steps = mask === false ? [] : (fxSteps.get(entry) ?? []);
    const arranged = steps.length
      ? (effectChain.run(arrangement, size.width, size.height, steps, {
          time: frameContext.time,
          clipProgress: entry.clipProgress,
          resolution: [size.width, size.height],
          // The arrangement framebuffer is rendered normally, so it is
          // bottom-up.
          bottomUp: true,
        }) ?? arrangement)
      : arrangement;
    const { opacity } = entry.visual;
    drawFxResult(resources, parent, arrangement, arranged, axes, mask, opacity);
  };

  drawSteps(planned, sceneTarget, 0);

  gl.disable(gl.SCISSOR_TEST);
  if (scene && !groupSteps.length) {
    // Only FX clips needed the offscreen composite: show it as it is.
    bindCompositeState(resources, null, width, height);
    gl.disable(gl.BLEND);
    drawQuad(resources, wholeTexture(scene.texture), {
      // The scene is bottom-up, unlike the top-row-first layer textures the
      // composite shader expects, so it is drawn flipped.
      ...quadAxes([1, -1], [0, 0], 0),
      opacity: 1,
      brightness: 0,
      contrast: 1,
      saturation: 1,
    });
  } else if (scene) {
    effectChain.run(
      wholeTexture(scene.texture),
      width,
      height,
      groupSteps,
      {
        time: frameContext.time,
        clipProgress: frameContext.groupClipProgress,
        resolution: [width, height],
        // The scene framebuffer is rendered normally, so it is bottom-up.
        bottomUp: true,
      },
      "screen",
    );
    bindCompositeState(resources, null, width, height);
  }
  recordRenderFrame(performance.now() - startedAt);
  // The Scopes pane reads the finished frame while it is open.
  publishFrame(effectChain.analysis, PROGRAM_FRAME_ID, gl.canvas);
  return settled;
}
