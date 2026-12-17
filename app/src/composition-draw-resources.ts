// The WebGL resources the compositor (see composition-draw.ts) draws with.
import type { CompositeLayer, WebGlResources } from "./composition-draw.ts";
import { createFxMaskProgram } from "./composition-fx-clip.ts";
import {
  createMaskedComposite,
  locateCompositeUniforms,
} from "./composition-layer-mask.ts";
import {
  COMPOSITE_FRAGMENT_SOURCE,
  COMPOSITE_VERTEX_SOURCE,
} from "./composition-shaders.ts";
import {
  createSourceTextures,
  releaseAllTextures,
} from "./composition-textures.ts";
import { EFFECT_PASSES } from "./fx/effects/index.generated.ts";
import { TransitionRenderer } from "./fx/effects/transition/renderer.ts";
import {
  EffectChainRenderer,
  type PreparedEffectStep,
} from "./fx-shaders/chain.ts";
import { linkProgram } from "./fx-shaders/gl.ts";

export function ensureWebGlResources(
  canvas: HTMLCanvasElement,
  attributes: WebGLContextAttributes,
) {
  const gl = canvas.getContext("webgl", attributes);
  if (!gl) {
    throw new Error("WebGL is unavailable on this device.");
  }

  return createWebGlResources(gl);
}

export function createWebGlResources(
  gl: WebGLRenderingContext,
): WebGlResources {
  const program = linkProgram(
    gl,
    COMPOSITE_VERTEX_SOURCE,
    COMPOSITE_FRAGMENT_SOURCE,
  );
  const positionBuffer = gl.createBuffer();
  if (!positionBuffer) {
    throw new Error("Failed to allocate WebGL position buffer.");
  }

  gl.bindBuffer(gl.ARRAY_BUFFER, positionBuffer);
  gl.bufferData(
    gl.ARRAY_BUFFER,
    new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
    gl.STATIC_DRAW,
  );

  const effectChain = new EffectChainRenderer(gl, positionBuffer);
  effectChain.precompile(EFFECT_PASSES);

  return {
    ...createSourceTextures(gl),
    program,
    positionBuffer,
    effectChain,
    transitions: new TransitionRenderer(gl, positionBuffer),
    fxSteps: new Map<CompositeLayer, PreparedEffectStep[]>(),
    drawnLayers: [] as CompositeLayer[],
    fxMask: createFxMaskProgram(gl),
    maskedFxMask: createFxMaskProgram(gl, true),
    uniforms: locateCompositeUniforms(gl, program),
    masked: createMaskedComposite(gl),
  };
}

export function disposeWebGlResources(resources: WebGlResources) {
  const { gl } = resources;
  resources.effectChain.dispose();
  resources.transitions.dispose();
  releaseAllTextures(resources);
  gl.deleteBuffer(resources.positionBuffer);
  gl.deleteProgram(resources.program);
  gl.deleteProgram(resources.fxMask.program);
  gl.deleteProgram(resources.maskedFxMask.program);
  gl.deleteProgram(resources.masked.program);
}
