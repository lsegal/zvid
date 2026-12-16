// The draws the effect chain makes for one step: binding a program with its
// input and stage pictures, drawing a pass's stages, and reading a view-only
// step's picture back.
import type {
  CompiledPass,
  CompiledProgram,
  PreparedEffectStep,
} from "./chain-programs.ts";
import type { ChainTargets } from "./chain-targets.ts";
import { frameSampleSize } from "./frame-analysis.ts";
import { activateProgram } from "./gl.ts";
import {
  type RenderTarget,
  type TextureRegion,
  targetRegion,
} from "./targets.ts";
import {
  type EffectContext,
  type EffectParameter,
  effectPixelScale,
  stageSize,
} from "./types.ts";

export type StagePictures = {
  targets: RenderTarget[];
  region: TextureRegion;
};

// Uses `compiled`'s program with `input` on texture unit 0 and `stages`'
// pictures on the units after it.
export function bindProgram(
  gl: WebGLRenderingContext,
  compiled: CompiledProgram,
  input: TextureRegion,
  stages: StagePictures | null,
) {
  activateProgram(gl, compiled.program);
  gl.bindTexture(gl.TEXTURE_2D, input.texture);
  gl.uniform1i(compiled.texture, 0);
  gl.uniform2f(compiled.uvScale, ...input.uvScale);
  gl.uniform2f(compiled.uvMax, ...input.uvMax);
  if (!stages) {
    return;
  }
  for (const [index, location] of compiled.stageTextures.entries()) {
    gl.activeTexture(gl.TEXTURE1 + index);
    gl.bindTexture(gl.TEXTURE_2D, stages.targets[index]?.texture ?? null);
    gl.uniform1i(location, 1 + index);
  }
  gl.activeTexture(gl.TEXTURE0);
  gl.uniform2f(compiled.stageUvScale, ...stages.region.uvScale);
  gl.uniform2f(compiled.stageUvMax, ...stages.region.uvMax);
}

// Unbinds the stage pictures from the units after unit 0, so no later
// draw into one of their targets forms a feedback loop.
export function unbindStages(gl: WebGLRenderingContext, count: number) {
  for (let index = 0; index < count; index++) {
    gl.activeTexture(gl.TEXTURE1 + index);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }
  gl.activeTexture(gl.TEXTURE0);
}

// Sets the uniforms of `step`'s pass, or of each pass merged into it.
export function setStepUniforms(
  gl: WebGLRenderingContext,
  step: PreparedEffectStep,
  ctx: EffectContext,
) {
  const { compiled, parameters } = step;
  if (!compiled.parts) {
    compiled.pass.setUniforms(gl, compiled.locations, parameters, ctx);
    return;
  }
  for (const [part, { pass, locations }] of compiled.parts.entries()) {
    const partParameters = step.partParameters?.[part] ?? parameters;
    pass.setUniforms(gl, locations, partParameters, ctx);
  }
}

// Draws `compiled`'s stages from `input` into pooled stage targets and
// returns them, or null when the pass has none or its scale skips them.
export function runStages(
  targets: ChainTargets,
  input: TextureRegion,
  step: Pick<PreparedEffectStep, "compiled" | "parameters">,
  ctx: EffectContext,
): StagePictures | null {
  const { compiled, parameters } = step;
  const scale = stageScale(compiled, parameters, ctx);
  if (!(scale > 0)) {
    return null;
  }

  const { gl } = targets;
  const [width, height] = ctx.resolution;
  const stageWidth = stageSize(width, scale);
  const stageHeight = stageSize(height, scale);
  const stageTargets = targets.get(
    targets.stage,
    stageWidth,
    stageHeight,
    compiled.stages.length,
  );
  const region = targetRegion(stageTargets[0], stageWidth, stageHeight);
  const stageCtx: EffectContext = {
    ...ctx,
    resolution: [stageWidth, stageHeight],
    pixelScale: (effectPixelScale(ctx) * stageWidth) / width,
    stageScale: stageWidth / width,
  };
  for (const [index, stage] of compiled.stages.entries()) {
    gl.bindFramebuffer(gl.FRAMEBUFFER, stageTargets[index].framebuffer);
    gl.viewport(0, 0, stageWidth, stageHeight);
    const earlier = stageTargets.slice(0, index);
    bindProgram(gl, stage, input, { targets: earlier, region });
    stage.stage.setUniforms(gl, stage.locations, parameters, stageCtx);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    unbindStages(gl, earlier.length);
  }

  return { targets: stageTargets, region };
}

function stageScale(
  compiled: CompiledPass,
  parameters: EffectParameter[],
  ctx: EffectContext,
) {
  return compiled.stages.length
    ? (compiled.pass.stageScale?.(parameters, ctx) ?? 0)
    : 0;
}

// Draws `input` at a sample's size with view-only `step`'s copy shader and
// returns the picture read back.
export function readBack(
  targets: ChainTargets,
  input: TextureRegion,
  step: PreparedEffectStep,
  ctx: EffectContext,
) {
  const { gl } = targets;
  const { width, height } = frameSampleSize(...ctx.resolution);
  const [target] = targets.get(targets.analysis, width, height, 1);
  gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
  gl.viewport(0, 0, width, height);
  bindProgram(gl, step.compiled, input, null);
  step.compiled.pass.setUniforms(
    gl,
    step.compiled.locations,
    step.parameters,
    ctx,
  );
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  const pixels = new Uint8Array(width * height * 4);
  gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
  return { width, height, pixels };
}
