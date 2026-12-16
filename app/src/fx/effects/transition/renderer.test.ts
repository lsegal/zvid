// The Transition renderer drives WebGL.
/// <reference lib="dom" />
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { TextureRegion } from "../../../fx-shaders/chain.ts";
import { POSITION_ATTRIBUTE_LOCATION } from "../../../fx-shaders/gl.ts";
import {
  DEFAULT_TRANSITION_TYPE,
  findTransitionType,
  TRANSITION_TYPES,
} from "./registry.ts";
import { TransitionRenderer, transitionFragmentSource } from "./renderer.ts";
import type { TransitionSettings } from "./transition.ts";

type Handle = { kind: string; id: number; name?: string };
type Call = [string, ...unknown[]];

// A WebGLRenderingContext stand-in that records every call in order.
// Constants resolve to their own names, shaders compile and programs link
// unless `failLink` is set, and uniform locations carry their names.
function createRecordingGl({ failLink = false } = {}) {
  let nextId = 1;
  const calls: Call[] = [];
  const fragmentSources: string[] = [];
  const shaderTypes = new Map<Handle, unknown>();
  const handle = (kind: string, name?: string): Handle => ({
    kind,
    id: nextId++,
    name,
  });
  const methods: Record<string, (...args: never[]) => unknown> = {
    createShader: (type: unknown) => {
      const shader = handle("shader");
      shaderTypes.set(shader, type);
      return shader;
    },
    createProgram: () => handle("program"),
    shaderSource: (shader: Handle, source: string) => {
      if (shaderTypes.get(shader) === "FRAGMENT_SHADER") {
        fragmentSources.push(source);
      }
    },
    getShaderParameter: () => !failLink,
    getShaderInfoLog: () => "bad shader",
    getProgramParameter: () => !failLink,
    getUniformLocation: (_program: Handle, name: string) =>
      handle("location", name),
  };
  const gl = new Proxy(methods, {
    get(target, property) {
      if (typeof property !== "string") return undefined;
      if (/^[A-Z0-9_]+$/.test(property)) return property;
      return (...args: never[]) => {
        calls.push([property, ...args]);
        return target[property]?.(...args);
      };
    },
  }) as unknown as WebGLRenderingContext;
  const named = (name: string) => calls.filter(([call]) => call === name);
  // The value each uniform was last set to, by name.
  const uniforms = () => {
    const values: Record<string, unknown[]> = {};
    for (const [call, location, ...rest] of calls) {
      if (/^uniform[12][if]$/.test(call)) {
        values[(location as Handle).name ?? ""] = rest;
      }
    }
    return values;
  };
  return { gl, calls, named, uniforms, fragmentSources };
}

const region = (id: number, scale: number, max: number): TextureRegion => ({
  texture: { kind: "texture", id } as unknown as WebGLTexture,
  uvScale: [scale, scale / 2],
  uvMax: [max, max / 2],
});

const settings = (
  overrides: Partial<TransitionSettings> = {},
): TransitionSettings => ({
  type: "Dissolve",
  direction: [1, 0],
  softness: 0.25,
  irisIn: false,
  vertical: false,
  count: 6,
  origin: [0.5, 0.5],
  progress: 0.4,
  ...overrides,
});

const nonDefaultType = () => {
  const other = TRANSITION_TYPES.find(
    (type) => type !== DEFAULT_TRANSITION_TYPE,
  );
  assert.ok(other, "expected a transition type besides the default");
  return other;
};

describe("transitionFragmentSource", () => {
  it("wraps the type's GLSL in the shared transition shader", () => {
    const type = findTransitionType("Dissolve");
    const source = transitionFragmentSource(type);
    assert.ok(
      source.includes(`vec4 transitionColor(vec2 uv, float p) {${type.glsl}}`),
    );
    assert.match(source, /gl_FragColor = transitionColor\(vUv, uProgress\);/);
    for (const uniform of ["uCompA", "uCompB", "uProgress", "uResolution"]) {
      assert.match(source, new RegExp(`uniform \\w+ ${uniform};`));
    }
  });
});

describe("TransitionRenderer", () => {
  const framebuffer = { kind: "framebuffer" } as unknown as WebGLFramebuffer;
  const positionBuffer = { kind: "buffer" } as unknown as WebGLBuffer;

  it("draws the blend of two comps with the settings' uniforms", () => {
    const recording = createRecordingGl();
    const renderer = new TransitionRenderer(recording.gl, positionBuffer);
    const a = region(10, 0.5, 0.49);
    const b = region(11, 0.75, 0.74);
    renderer.draw(
      framebuffer,
      320,
      180,
      a,
      b,
      settings({
        direction: [0, -1],
        softness: 0.1,
        irisIn: true,
        vertical: true,
        count: 3,
        origin: [0.25, 0.75],
        progress: 0.6,
      }),
    );

    assert.deepEqual(recording.named("bindFramebuffer"), [
      ["bindFramebuffer", "FRAMEBUFFER", framebuffer],
    ]);
    assert.deepEqual(recording.named("viewport"), [
      ["viewport", 0, 0, 320, 180],
    ]);
    const [[, program]] = recording.named("useProgram");
    assert.equal((program as Handle).kind, "program");
    assert.deepEqual(recording.named("bindBuffer"), [
      ["bindBuffer", "ARRAY_BUFFER", positionBuffer],
    ]);
    assert.deepEqual(recording.named("enableVertexAttribArray"), [
      ["enableVertexAttribArray", POSITION_ATTRIBUTE_LOCATION],
    ]);
    assert.deepEqual(recording.named("vertexAttribPointer"), [
      [
        "vertexAttribPointer",
        POSITION_ATTRIBUTE_LOCATION,
        2,
        "FLOAT",
        false,
        0,
        0,
      ],
    ]);
    assert.deepEqual(recording.named("disable"), [
      ["disable", "BLEND"],
      ["disable", "SCISSOR_TEST"],
    ]);
    assert.deepEqual(recording.named("drawArrays"), [
      ["drawArrays", "TRIANGLE_STRIP", 0, 4],
    ]);
    assert.deepEqual(recording.uniforms(), {
      uCompA: [0],
      uCompB: [1],
      uCompAScale: [0.5, 0.25],
      uCompAMax: [0.49, 0.245],
      uCompBScale: [0.75, 0.375],
      uCompBMax: [0.74, 0.37],
      uDirection: [0, -1],
      uSoftness: [0.1],
      uIrisIn: [1],
      uVertical: [1],
      uCount: [3],
      uOrigin: [0.25, 0.75],
      uResolution: [320, 180],
      uProgress: [0.6],
    });

    // Comp B on unit 1 and comp A on unit 0 while drawing; afterwards unit
    // 1 is unbound and unit 0 is left active.
    const sequence = recording.calls
      .filter(
        ([call]) =>
          call === "activeTexture" ||
          call === "bindTexture" ||
          call === "drawArrays",
      )
      .map(([call, ...args]) =>
        call === "bindTexture" ? [call, args[0], args[1]] : [call, ...args],
      );
    assert.deepEqual(sequence, [
      ["activeTexture", "TEXTURE1"],
      ["bindTexture", "TEXTURE_2D", b.texture],
      ["activeTexture", "TEXTURE0"],
      ["bindTexture", "TEXTURE_2D", a.texture],
      ["drawArrays", "TRIANGLE_STRIP", 0, 4],
      ["activeTexture", "TEXTURE1"],
      ["bindTexture", "TEXTURE_2D", null],
      ["activeTexture", "TEXTURE0"],
    ]);
  });

  it("sends false flags as zero", () => {
    const recording = createRecordingGl();
    const renderer = new TransitionRenderer(recording.gl, positionBuffer);
    renderer.draw(
      framebuffer,
      8,
      8,
      region(1, 1, 1),
      region(2, 1, 1),
      settings(),
    );
    const uniforms = recording.uniforms();
    assert.deepEqual(uniforms.uIrisIn, [0]);
    assert.deepEqual(uniforms.uVertical, [0]);
  });

  it("links each type's program once and reuses it", () => {
    const recording = createRecordingGl();
    const renderer = new TransitionRenderer(recording.gl, positionBuffer);
    const other = nonDefaultType();
    const draw = (type: string) =>
      renderer.draw(
        framebuffer,
        8,
        8,
        region(1, 1, 1),
        region(2, 1, 1),
        settings({ type }),
      );

    draw(DEFAULT_TRANSITION_TYPE.name);
    draw(DEFAULT_TRANSITION_TYPE.name);
    draw(other.name);
    draw(other.name);

    assert.equal(recording.named("linkProgram").length, 2);
    assert.deepEqual(recording.fragmentSources, [
      transitionFragmentSource(DEFAULT_TRANSITION_TYPE),
      transitionFragmentSource(other),
    ]);
    const programs = recording
      .named("useProgram")
      .map(([, program]) => program);
    assert.equal(programs[0], programs[1]);
    assert.equal(programs[2], programs[3]);
    assert.notEqual(programs[0], programs[2]);
    // Every uniform is looked up once per program.
    assert.equal(recording.named("getUniformLocation").length, 2 * 14);
  });

  it("draws a type no build knows as the default type", () => {
    const recording = createRecordingGl();
    const renderer = new TransitionRenderer(recording.gl, positionBuffer);
    const draw = (type: string) =>
      renderer.draw(
        framebuffer,
        8,
        8,
        region(1, 1, 1),
        region(2, 1, 1),
        settings({ type }),
      );

    draw("Some Future Type");
    draw(DEFAULT_TRANSITION_TYPE.name);

    assert.equal(recording.named("linkProgram").length, 1);
    assert.deepEqual(recording.fragmentSources, [
      transitionFragmentSource(DEFAULT_TRANSITION_TYPE),
    ]);
  });

  it("deletes every linked program on dispose and relinks afterwards", () => {
    const recording = createRecordingGl();
    const renderer = new TransitionRenderer(recording.gl, positionBuffer);
    const other = nonDefaultType();
    const draw = (type: string) =>
      renderer.draw(
        framebuffer,
        8,
        8,
        region(1, 1, 1),
        region(2, 1, 1),
        settings({ type }),
      );
    draw(DEFAULT_TRANSITION_TYPE.name);
    draw(other.name);
    const linked = recording.named("useProgram").map(([, program]) => program);

    renderer.dispose();
    assert.deepEqual(
      recording.named("deleteProgram").map(([, program]) => program),
      linked,
    );

    renderer.dispose();
    assert.equal(recording.named("deleteProgram").length, 2);

    draw(DEFAULT_TRANSITION_TYPE.name);
    assert.equal(recording.named("linkProgram").length, 3);
    const [, relinked] = recording.named("useProgram").at(-1) as Call;
    assert.ok(!linked.includes(relinked));
  });

  it("throws the driver's log when a type's program fails to link", () => {
    const recording = createRecordingGl({ failLink: true });
    const renderer = new TransitionRenderer(recording.gl, positionBuffer);
    assert.throws(
      () =>
        renderer.draw(
          framebuffer,
          8,
          8,
          region(1, 1, 1),
          region(2, 1, 1),
          settings(),
        ),
      /bad shader/,
    );
    assert.equal(recording.named("drawArrays").length, 0);
    renderer.dispose();
    assert.equal(
      recording.named("deleteProgram").length,
      1,
      "only the failed link deletes its program; nothing was cached",
    );
  });
});
