// The effect chain's compiled programs: building and freeing them, and
// cleaning up after a pass that fails to compile or link.
/// <reference lib="dom" />
import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import { PassPrograms, programSource } from "./chain-programs.ts";
import type { EffectPass, EffectStage } from "./types.ts";

type Handle = { kind: "shader" | "program"; id: number };

type FakeGlOptions = {
  // 1-based indices of `createShader` calls that fail to allocate.
  failShaderAt?: number[];
  // 1-based indices of created programs that fail to link.
  failLinkAt?: number[];
  // Whether a program reports that the driver finished it.
  ready?: (program: Handle) => boolean;
};

// A WebGLRenderingContext stand-in that tracks the shaders and programs
// alive, so a test can check that every failure path frees what it made.
function createFakeGl(options: FakeGlOptions = {}) {
  let nextId = 1;
  let shaderCalls = 0;
  const programs: Handle[] = [];
  const live = new Set<Handle>();
  const failedLinks = new Set<Handle>();
  const release = (handle: Handle) => {
    assert.ok(live.delete(handle), `${handle.kind} freed twice or unknown`);
  };
  const methods: Record<string, (...args: never[]) => unknown> = {
    createShader: () => {
      shaderCalls++;
      if (options.failShaderAt?.includes(shaderCalls)) return null;
      const shader: Handle = { kind: "shader", id: nextId++ };
      live.add(shader);
      return shader;
    },
    createProgram: () => {
      const program: Handle = { kind: "program", id: nextId++ };
      programs.push(program);
      if (options.failLinkAt?.includes(programs.length)) {
        failedLinks.add(program);
      }
      live.add(program);
      return program;
    },
    deleteShader: release,
    deleteProgram: release,
    getShaderParameter: () => true,
    getShaderInfoLog: () => null,
    getProgramInfoLog: () => "link failed",
    getProgramParameter: (program: Handle, parameter: string) => {
      if (parameter === "COMPLETION_STATUS_KHR") {
        return options.ready?.(program) ?? false;
      }
      return !failedLinks.has(program);
    },
    getUniformLocation: (program: Handle, name: string) => ({
      program: program.id,
      name,
    }),
  };
  const gl = new Proxy(methods, {
    get(target, property) {
      if (typeof property !== "string") return undefined;
      if (property in target) return target[property];
      if (/^[A-Z0-9_]+$/.test(property)) return property;
      return () => undefined;
    },
  }) as unknown as WebGLRenderingContext;
  const liveCount = (kind: Handle["kind"]) =>
    [...live].filter((handle) => handle.kind === kind).length;
  return { gl, programs, liveCount };
}

const parallel = {
  COMPLETION_STATUS_KHR: "COMPLETION_STATUS_KHR",
} as unknown as KHR_parallel_shader_compile;

function stage(name: string): EffectStage {
  return {
    name,
    fragmentSource: `void main() { gl_FragColor = texture2D(uTex, vUv); }`,
    uniforms: [`${name}Amount`],
    setUniforms() {},
  };
}

function pass(effectName: string, stages?: EffectStage[]): EffectPass {
  return {
    effectName,
    fragmentSource: `void main() { gl_FragColor = texture2D(uTex, vUv); }`,
    uniforms: ["uAmount"],
    setUniforms() {},
    stages,
  };
}

function muteWarnings(t: TestContext) {
  return t.mock.method(console, "warn", () => {});
}

describe("programSource", () => {
  it("reads the input and each named stage through their own samplers", () => {
    const source = programSource(
      "vec4 a = texture2D(uTex, vUv); vec4 b = texture2D( uBlur , vUv);",
      ["uBlur"],
    );
    assert.match(source, /uniform vec2 uFxStageUvScale;/);
    assert.match(source, /vec4 a = fxTexture2D\(uTex, vUv\);/);
    assert.match(source, /vec4 b = fxStageTexture2D\(uBlur , vUv\);/);
  });

  it("leaves out the stage header for a pass without stages", () => {
    const source = programSource("texture2D(uTex, vUv)", []);
    assert.doesNotMatch(source, /uFxStageUvScale/);
    assert.match(source, /fxTexture2D\(uTex, vUv\)$/);
  });
});

describe("PassPrograms", () => {
  it("compiles a pass with stages and finds each program's uniforms", () => {
    const { gl, programs, liveCount } = createFakeGl();
    const cache = new PassPrograms(gl, null);
    const blurred = pass("Blur", [stage("uFirst"), stage("uSecond")]);

    const compiled = cache.get(blurred);
    assert.ok(compiled);
    assert.equal(compiled.pass, blurred);
    assert.equal(compiled.program, programs[2]);
    assert.deepEqual(
      compiled.stages.map((entry) => entry.program),
      programs.slice(0, 2),
    );
    assert.deepEqual(compiled.stageTextures, [
      { program: programs[2].id, name: "uFirst" },
      { program: programs[2].id, name: "uSecond" },
    ]);
    assert.deepEqual(compiled.stages[1].stageTextures, [
      { program: programs[1].id, name: "uFirst" },
    ]);
    assert.deepEqual(compiled.stages[0].locations, {
      uFirstAmount: { program: programs[0].id, name: "uFirstAmount" },
    });
    assert.equal(cache.get(blurred), compiled);
    assert.equal(liveCount("shader"), 0);
    assert.equal(liveCount("program"), 3);

    cache.dispose();
    assert.equal(liveCount("program"), 0);
  });

  it("frees the stages already started when a later shader can't be made", (t) => {
    const warn = muteWarnings(t);
    // The stage's two shaders are made, then the main vertex shader fails.
    const { gl, liveCount } = createFakeGl({ failShaderAt: [3] });
    const cache = new PassPrograms(gl, null);
    const broken = pass("Broken", [stage("uFirst")]);

    assert.equal(cache.get(broken), null);
    assert.equal(liveCount("shader"), 0);
    assert.equal(liveCount("program"), 0);
    assert.equal(warn.mock.callCount(), 1);
    assert.match(
      String(warn.mock.calls[0].arguments[0]),
      /Effect "Broken" failed to compile\./,
    );
    assert.match(
      String(warn.mock.calls[0].arguments[1]),
      /Failed to allocate WebGL shader\./,
    );

    // The failure is remembered: the pass stays passthrough without retrying.
    assert.equal(cache.get(broken), null);
    assert.equal(warn.mock.callCount(), 1);
  });

  it("records a pass precompile can't start, and never retries it", (t) => {
    const warn = muteWarnings(t);
    const { gl, liveCount } = createFakeGl({ failShaderAt: [1] });
    const cache = new PassPrograms(gl, parallel);
    const broken = pass("Broken");

    cache.precompile([broken]);
    assert.equal(warn.mock.callCount(), 1);
    cache.precompile([broken]);
    assert.equal(warn.mock.callCount(), 1);
    assert.equal(cache.get(broken), null);
    assert.equal(liveCount("shader"), 0);
    assert.equal(liveCount("program"), 0);

    cache.dispose();
  });

  it("frees the linked stages when the main program fails to link", (t) => {
    const warn = muteWarnings(t);
    const { gl, liveCount } = createFakeGl({ failLinkAt: [2] });
    const cache = new PassPrograms(gl, null);

    assert.equal(cache.get(pass("Broken", [stage("uFirst")])), null);
    assert.equal(liveCount("shader"), 0);
    assert.equal(liveCount("program"), 0);
    assert.match(String(warn.mock.calls[0].arguments[1]), /link failed/);
  });

  it("discards the unchecked programs when an earlier one fails to link", (t) => {
    muteWarnings(t);
    const { gl, liveCount } = createFakeGl({ failLinkAt: [1] });
    const cache = new PassPrograms(gl, parallel);
    const broken = pass("Broken", [stage("uFirst"), stage("uSecond")]);

    cache.precompile([broken]);
    assert.equal(liveCount("program"), 3);
    assert.equal(cache.get(broken), null);
    assert.equal(liveCount("shader"), 0);
    assert.equal(liveCount("program"), 0);
  });

  it("settles only the precompiled passes the driver has finished", () => {
    const ready = new Set<number>();
    const { gl, programs } = createFakeGl({
      ready: (program) => ready.has(program.id),
    });
    const cache = new PassPrograms(gl, parallel);
    const first = pass("First");
    const second = pass("Second");
    cache.precompile([first, second]);
    // Precompiling again doesn't start a pass twice.
    cache.precompile([first, second]);
    assert.equal(programs.length, 2);

    ready.add(programs[0].id);
    cache.settlePrecompiled();
    // The finished pass is compiled; the other is still pending, so asking
    // for it compiles it now from the programs precompile started.
    assert.equal(cache.get(first)?.program, programs[0]);
    assert.equal(cache.get(second)?.program, programs[1]);
    assert.equal(programs.length, 2);
  });

  it("settles nothing without the parallel compile extension", () => {
    const { gl, programs } = createFakeGl({ ready: () => true });
    const cache = new PassPrograms(gl, null);
    const first = pass("First");
    cache.precompile([first]);
    cache.settlePrecompiled();
    assert.equal(cache.get(first)?.program, programs[0]);
  });

  it("frees compiled, failed and still-pending passes on dispose", (t) => {
    muteWarnings(t);
    const { gl, liveCount } = createFakeGl({ failShaderAt: [3] });
    const cache = new PassPrograms(gl, parallel);
    const compiled = pass("Compiled");
    const broken = pass("Broken");
    const pending = pass("Pending", [stage("uFirst")]);

    assert.ok(cache.get(compiled));
    assert.equal(cache.get(broken), null);
    cache.precompile([pending]);
    assert.equal(liveCount("program"), 3);
    assert.equal(liveCount("shader"), 4);

    cache.dispose();
    assert.equal(liveCount("program"), 0);
    assert.equal(liveCount("shader"), 0);
  });
});
