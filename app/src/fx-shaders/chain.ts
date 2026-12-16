import {
  bindProgram,
  readBack,
  runStages,
  setStepUniforms,
  unbindStages,
} from "./chain-draw.ts";
import {
  locateUniforms,
  PassPrograms,
  type PreparedEffectStep,
  programSource,
} from "./chain-programs.ts";
import { mergeSteps, prepareSteps } from "./chain-steps.ts";
import { ChainTargets } from "./chain-targets.ts";
import type { FrameAnalysisHub } from "./frame-analysis.ts";
import { POSITION_ATTRIBUTE_LOCATION } from "./gl.ts";
import { MergedPrograms } from "./merge.ts";
import type { EffectChainStep } from "./registry.ts";
import {
  type RenderTarget,
  type TextureRegion,
  targetRegion,
  unreadTarget,
} from "./targets.ts";
import type { EffectContext, EffectPass } from "./types.ts";

export type {
  CompiledPass,
  PreparedEffectStep,
} from "./chain-programs.ts";
export {
  bucketTargetSize,
  MAX_POOLED_TARGETS,
  type RenderTarget,
  TARGET_SIZE_BUCKET,
  type TextureRegion,
  targetRegion,
  wholeTexture,
} from "./targets.ts";

// Runs a layer's effect passes by ping-ponging between two framebuffers. One
// instance belongs to one WebGL context: `precompile` starts every program
// up front, any it missed compile on first use, and render targets are
// reallocated whenever the canvas surface changes size.
// Layer, ping-pong and stage targets come from bounded pools of bucketed
// sizes, a picture drawn into the corner of one (see `targetRegion`). A pass
// with stages draws them into their own targets just before it runs.
export class EffectChainRenderer {
  private readonly gl: WebGLRenderingContext;
  private readonly positionBuffer: WebGLBuffer;
  private readonly programs: PassPrograms;
  private readonly merged: MergedPrograms;
  private readonly targets: ChainTargets;
  // Handed to every pass, refilled for each run rather than allocated.
  private readonly stepContext: EffectContext = {
    time: 0,
    clipProgress: 0,
    resolution: [0, 0],
    bottomUp: false,
  };
  private surfaceKey = "";
  // Draws a pass and the per-pixel passes straight after it in one program
  // once it has compiled; off draws every pass on its own, for tests to
  // compare against.
  mergePasses = true;
  // Where view-only passes publish the picture at their position, for the
  // preview; unset, as for export, they are skipped and read nothing back.
  analysis: FrameAnalysisHub | null = null;

  constructor(gl: WebGLRenderingContext, positionBuffer: WebGLBuffer) {
    this.gl = gl;
    this.positionBuffer = positionBuffer;
    const parallel = gl.getExtension("KHR_parallel_shader_compile") ?? null;
    this.programs = new PassPrograms(gl, parallel);
    this.targets = new ChainTargets(gl);
    this.merged = new MergedPrograms(
      gl,
      parallel,
      (source) => programSource(source, []),
      (program) => locateUniforms(gl, program, [], []),
    );
  }

  // Allocates pooled targets at exactly each picture's size and reuses one
  // only for a picture of that size, as targets were before pooling, for
  // tests to compare against.
  get exactTargets() {
    return this.targets.exact;
  }

  set exactTargets(exact: boolean) {
    this.targets.exact = exact;
  }

  // Hands every pass in `passes` to the driver to compile, without waiting,
  // so an effect appearing during playback doesn't stall a frame compiling
  // its program. Their status is checked once `settlePrecompiled` finds them
  // done, or when the pass is first used.
  precompile(passes: readonly EffectPass[]) {
    this.programs.precompile(passes);
  }

  // Checks the precompiled programs the driver reports finished, which never
  // waits. Without KHR_parallel_shader_compile the driver can't be asked, so
  // each is checked on first use instead.
  settlePrecompiled() {
    this.programs.settlePrecompiled();
  }

  syncSurface(width: number, height: number) {
    const key = `${width}x${height}`;
    if (key !== this.surfaceKey) {
      this.surfaceKey = key;
      this.targets.releaseAll();
    }
  }

  prepare(steps: EffectChainStep[]): PreparedEffectStep[] {
    const prepared = prepareSteps(
      steps,
      (pass) => this.programs.get(pass),
      this.analysis,
    );
    return this.mergePasses ? mergeSteps(prepared, this.merged) : prepared;
  }

  // Offscreen surface the whole composition renders into when the group stack
  // has effects of its own.
  getSceneTarget(width: number, height: number) {
    return this.targets.getScene(width, height);
  }

  // Surface a layer is framed into before its own effects run, in its
  // `width` × `height` corner. It is kept apart from the ping-pong targets
  // so the chain can read it while writing.
  getLayerTarget(width: number, height: number) {
    return this.targets.getLayer(width, height);
  }

  // Surface a Mask's Target layer is drawn into, in its `width` × `height`
  // corner, for the layer it masks to read while it is drawn. It is kept
  // apart from the layer and ping-pong targets, which drawing either layer
  // uses, from a pool per `slot`.
  getMaskTarget(width: number, height: number, slot = 0) {
    return this.targets.getMask(width, height, slot);
  }

  // Surface an FX clip with an Order arranges the layers beneath it into, in
  // its `width` × `height` corner, from a pool per nesting `depth`, since an
  // arrangement can hold another.
  getArrangementTarget(depth: number, width: number, height: number) {
    return this.targets.getArrangement(depth, width, height);
  }

  // Applies `steps` to the `width` × `height` picture in `source` in order.
  // Returns the region holding the result, or null when `output` is
  // "screen" and the last pass drew straight to the default framebuffer.
  // Leaves blending and scissoring disabled and the default framebuffer
  // bound; callers restore their own program state.
  run(
    source: TextureRegion,
    width: number,
    height: number,
    steps: PreparedEffectStep[],
    ctx: EffectContext,
    output: "texture" | "screen" = "texture",
  ) {
    if (!steps.length) {
      return source;
    }

    const targets = this.targets.get(this.targets.pingPong, width, height, 2);
    this.beginRun(width, height, ctx);
    let input = source;
    for (const [index, step] of steps.entries()) {
      const toScreen = index === steps.length - 1 && output === "screen";
      if (this.readStep(input, step) && !toScreen) {
        continue;
      }
      const target = toScreen ? null : unreadTarget(targets, input);
      this.drawStep(input, step, target);
      if (target) {
        input = targetRegion(target, width, height);
      }
    }

    this.gl.bindFramebuffer(this.gl.FRAMEBUFFER, null);
    return output === "screen" ? null : input;
  }

  dispose() {
    this.targets.releaseAll();
    this.programs.dispose();
    this.merged.dispose();
  }

  // Sets up the state every step of a run draws with, and the context it is
  // handed for a `width` × `height` picture.
  private beginRun(width: number, height: number, ctx: EffectContext) {
    const { gl } = this;
    gl.disable(gl.BLEND);
    gl.disable(gl.SCISSOR_TEST);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.positionBuffer);
    gl.enableVertexAttribArray(POSITION_ATTRIBUTE_LOCATION);
    gl.vertexAttribPointer(
      POSITION_ATTRIBUTE_LOCATION,
      2,
      gl.FLOAT,
      false,
      0,
      0,
    );
    gl.activeTexture(gl.TEXTURE0);
    const stepContext = this.stepContext;
    stepContext.time = ctx.time;
    stepContext.clipProgress = ctx.clipProgress;
    stepContext.resolution[0] = width;
    stepContext.resolution[1] = height;
    stepContext.bottomUp = ctx.bottomUp;
    stepContext.pixelScale = ctx.pixelScale;
    stepContext.displayScale = ctx.displayScale;
    stepContext.frameScale = ctx.frameScale;
  }

  // Publishes `input` when `step` is view-only, returning whether it is.
  // Last on the way to the screen, it copies its input there too.
  private readStep(input: TextureRegion, step: PreparedEffectStep) {
    if (step.analysis === undefined) {
      return false;
    }
    if (this.analysis) {
      const sample = readBack(this.targets, input, step, this.stepContext);
      this.analysis.publish(step.analysis, sample);
    }
    return true;
  }

  // Draws `step` from `input` into `target`, or to the screen when null.
  private drawStep(
    input: TextureRegion,
    step: PreparedEffectStep,
    target: RenderTarget | null,
  ) {
    const { gl, stepContext } = this;
    const [width, height] = stepContext.resolution;
    const stages = runStages(this.targets, input, step, stepContext);
    gl.bindFramebuffer(gl.FRAMEBUFFER, target?.framebuffer ?? null);
    gl.viewport(0, 0, width, height);
    bindProgram(gl, step.compiled, input, stages);
    setStepUniforms(gl, step, stepContext);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    if (stages) {
      unbindStages(gl, stages.targets.length);
    }
  }
}
