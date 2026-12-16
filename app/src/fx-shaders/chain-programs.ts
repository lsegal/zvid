// The effect chain's shader programs: the header every pass is compiled
// with, the uniforms it finds in a linked program, and the cache of each
// pass's compiled programs.
import {
  FULLSCREEN_VERTEX_SOURCE,
  finishProgram,
  isProgramReady,
  type PendingProgram,
  startProgram,
} from "./gl.ts";
import type {
  EffectParameter,
  EffectPass,
  EffectStage,
  EffectUniformLocations,
} from "./types.ts";

// Pooled targets hold their picture in the corner at texture coordinate 0,
// so every pass samples through `fxTexture2D`, which maps a coordinate over
// the picture into it and clamps it to the picture's last texels, as
// CLAMP_TO_EDGE does for a texture of exactly the picture's size.
const FRAGMENT_HEADER = `precision mediump float;
uniform vec2 uFxUvScale;
uniform vec2 uFxUvMax;
vec4 fxTexture2D(sampler2D tex, vec2 uv) {
  return texture2D(tex, min(uv * uFxUvScale, uFxUvMax));
}
`;

// Added for a pass with stages: their pooled targets hold their pictures in
// the corner as well, all at one size, so they share one mapping.
const STAGE_HEADER = `uniform vec2 uFxStageUvScale;
uniform vec2 uFxStageUvMax;
vec4 fxStageTexture2D(sampler2D tex, vec2 uv) {
  return texture2D(tex, min(uv * uFxStageUvScale, uFxStageUvMax));
}
`;

// A fragment shader body made to read the pass's input through
// `fxTexture2D` and the pictures of the stages named `stageNames` through
// `fxStageTexture2D`.
export function programSource(fragmentSource: string, stageNames: string[]) {
  let source = fragmentSource;
  for (const name of stageNames) {
    source = source.replace(
      new RegExp(`\\btexture2D\\s*\\(\\s*${name}\\b`, "g"),
      `fxStageTexture2D(${name}`,
    );
  }
  source = source.replace(/\btexture2D\s*\(/g, "fxTexture2D(");
  return FRAGMENT_HEADER + (stageNames.length ? STAGE_HEADER : "") + source;
}

export type CompiledProgram = {
  program: WebGLProgram;
  texture: WebGLUniformLocation | null;
  uvScale: WebGLUniformLocation | null;
  uvMax: WebGLUniformLocation | null;
  // The samplers of the pass's stages, in order; null where unused.
  stageTextures: Array<WebGLUniformLocation | null>;
  stageUvScale: WebGLUniformLocation | null;
  stageUvMax: WebGLUniformLocation | null;
  locations: EffectUniformLocations;
};

type CompiledStage = CompiledProgram & { stage: EffectStage };

export type CompiledPass = CompiledProgram & {
  pass: EffectPass;
  stages: CompiledStage[];
  // For passes merged into one program (see merge.ts), each pass and its
  // uniforms in that program, in order.
  parts?: Array<{ pass: EffectPass; locations: EffectUniformLocations }>;
};

export type PreparedEffectStep = {
  compiled: CompiledPass;
  parameters: EffectParameter[];
  // For a merged step, the parameters of each of its passes.
  partParameters?: EffectParameter[][];
  // Set for a view-only pass's step (see `EffectPass.analyzes`): the id of
  // the effect its picture is published under. It reads its input back
  // rather than drawing over it.
  analysis?: string;
};

// The uniforms of a linked program that reads the pass's input through
// `uTex` and the pictures of the stages named `stageNames` through their
// own samplers.
export function locateUniforms(
  gl: WebGLRenderingContext,
  program: WebGLProgram,
  uniforms: string[],
  stageNames: string[],
): CompiledProgram {
  const locations: EffectUniformLocations = {};
  for (const name of uniforms) {
    locations[name] = gl.getUniformLocation(program, name);
  }
  return {
    program,
    texture: gl.getUniformLocation(program, "uTex"),
    uvScale: gl.getUniformLocation(program, "uFxUvScale"),
    uvMax: gl.getUniformLocation(program, "uFxUvMax"),
    stageTextures: stageNames.map((name) =>
      gl.getUniformLocation(program, name),
    ),
    stageUvScale: gl.getUniformLocation(program, "uFxStageUvScale"),
    stageUvMax: gl.getUniformLocation(program, "uFxStageUvMax"),
    locations,
  };
}

function discardPending(gl: WebGLRenderingContext, pending: PendingProgram) {
  gl.deleteShader(pending.vertexShader);
  gl.deleteShader(pending.fragmentShader);
  gl.deleteProgram(pending.program);
}

function stageNamesOf(pass: EffectPass) {
  return (pass.stages ?? []).map((stage) => stage.name);
}

// Hands `pass`'s stages and then its main shader to the driver.
function startPass(gl: WebGLRenderingContext, pass: EffectPass) {
  const stageNames = stageNamesOf(pass);
  const sources = [
    ...(pass.stages ?? []).map((stage, index) =>
      programSource(stage.fragmentSource, stageNames.slice(0, index)),
    ),
    programSource(pass.fragmentSource, stageNames),
  ];
  const started: PendingProgram[] = [];
  try {
    for (const source of sources) {
      started.push(startProgram(gl, FULLSCREEN_VERTEX_SOURCE, source));
    }
  } catch (error) {
    for (const program of started) {
      discardPending(gl, program);
    }
    throw error;
  }
  return started;
}

// Links `pending`, the stages' programs in order and then the main one,
// pushing each linked program onto `programs`. Discards the rest once one
// fails, and throws.
function linkPending(
  gl: WebGLRenderingContext,
  pending: PendingProgram[],
  programs: WebGLProgram[],
) {
  return pending.map((program, index) => {
    try {
      const linked = finishProgram(gl, program);
      programs.push(linked);
      return linked;
    } catch (error) {
      for (const unchecked of pending.slice(index + 1)) {
        discardPending(gl, unchecked);
      }
      throw error;
    }
  });
}

// The compiled pass from `pass`'s linked programs, the stages' in order and
// then the main one.
function compiledPass(
  gl: WebGLRenderingContext,
  pass: EffectPass,
  linked: WebGLProgram[],
): CompiledPass {
  const stageNames = stageNamesOf(pass);
  const stages = (pass.stages ?? []).map((stage, index) => ({
    ...locateUniforms(
      gl,
      linked[index],
      stage.uniforms,
      stageNames.slice(0, index),
    ),
    stage,
  }));
  const main = locateUniforms(
    gl,
    linked[stages.length],
    pass.uniforms,
    stageNames,
  );
  return { ...main, pass, stages };
}

function warnFailed(pass: EffectPass, error: unknown) {
  console.warn(`Effect "${pass.effectName}" failed to compile.`, error);
}

// Every pass's compiled programs for one WebGL context: `precompile` starts
// them up front, and any it missed compile on first use.
export class PassPrograms {
  private readonly gl: WebGLRenderingContext;
  private readonly parallel: KHR_parallel_shader_compile | null;
  // A null entry records a pass that failed to compile; it stays passthrough.
  private programs = new Map<EffectPass, CompiledPass | null>();
  // Programs `precompile` started whose status hasn't been checked yet.
  private pending = new Map<EffectPass, PendingProgram[]>();

  constructor(
    gl: WebGLRenderingContext,
    parallel: KHR_parallel_shader_compile | null,
  ) {
    this.gl = gl;
    this.parallel = parallel;
  }

  precompile(passes: readonly EffectPass[]) {
    for (const pass of passes) {
      if (this.programs.has(pass) || this.pending.has(pass)) {
        continue;
      }
      try {
        this.pending.set(pass, startPass(this.gl, pass));
      } catch (error) {
        warnFailed(pass, error);
        this.programs.set(pass, null);
      }
    }
  }

  settlePrecompiled() {
    if (!this.parallel || !this.pending.size) {
      return;
    }
    for (const [pass, pending] of this.pending) {
      const { gl, parallel } = this;
      if (pending.every((program) => isProgramReady(gl, parallel, program))) {
        this.get(pass);
      }
    }
  }

  get(pass: EffectPass) {
    if (this.programs.has(pass)) {
      return this.programs.get(pass) ?? null;
    }

    let compiled: CompiledPass | null = null;
    const programs: WebGLProgram[] = [];
    try {
      const pending = this.pending.get(pass) ?? startPass(this.gl, pass);
      this.pending.delete(pass);
      const linked = linkPending(this.gl, pending, programs);
      compiled = compiledPass(this.gl, pass, linked);
    } catch (error) {
      for (const program of programs) {
        this.gl.deleteProgram(program);
      }
      warnFailed(pass, error);
    }

    this.programs.set(pass, compiled);
    return compiled;
  }

  dispose() {
    for (const compiled of this.programs.values()) {
      this.deleteCompiled(compiled);
    }
    this.programs.clear();
    for (const pending of this.pending.values()) {
      for (const program of pending) {
        discardPending(this.gl, program);
      }
    }
    this.pending.clear();
  }

  private deleteCompiled(compiled: CompiledPass | null) {
    if (!compiled) {
      return;
    }
    this.gl.deleteProgram(compiled.program);
    for (const stage of compiled.stages) {
      this.gl.deleteProgram(stage.program);
    }
  }
}
