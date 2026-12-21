// applyFxClip drives WebGL, so these tests record what it asks of a fake
// context: whether it draws at all, and how it blends what it draws.
/// <reference lib="dom" />
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type {
  CompositeLayer,
  FrameContext,
  WebGlResources,
} from "./composition-draw.ts";
import { applyFxClip, type FxMaskProgram } from "./composition-fx-clip.ts";
import type { PreparedEffectStep, TextureRegion } from "./fx-shaders/chain.ts";

const WIDTH = 320;
const HEIGHT = 180;

type Call = { name: string; args: unknown[] };

// A WebGL context that names every constant by itself and records each
// method call with its arguments.
function recordingGl() {
  const calls: Call[] = [];
  const gl = new Proxy(
    {},
    {
      get(_target, name) {
        if (typeof name !== "string") {
          return undefined;
        }
        if (name === name.toUpperCase()) {
          return name;
        }
        return (...args: unknown[]) => {
          calls.push({ name, args });
          return null;
        };
      },
    },
  ) as unknown as WebGLRenderingContext;
  return { gl, calls };
}

function fxMaskProgram(name: string): FxMaskProgram {
  return {
    program: { name } as unknown as WebGLProgram,
    texture: null,
    axisX: null,
    axisY: null,
    offset: null,
    uvScale: null,
    uvMax: null,
  };
}

function region(name: string): TextureRegion {
  return {
    texture: { name } as unknown as WebGLTexture,
    uvScale: [1, 1],
    uvMax: [1, 1],
  } as TextureRegion;
}

function setup(opacity: number, adjusted: TextureRegion | null | "source") {
  const { gl, calls } = recordingGl();
  const source = region("scene");
  const runs: unknown[][] = [];
  const resources = {
    gl,
    positionBuffer: {} as WebGLBuffer,
    fxMask: fxMaskProgram("fxMask"),
    maskedFxMask: fxMaskProgram("maskedFxMask"),
    effectChain: {
      run: (...args: unknown[]) => {
        runs.push(args);
        return adjusted === "source" ? source : adjusted;
      },
    },
  } as unknown as WebGlResources;
  const entry = {
    clipProgress: 0.25,
    visual: { opacity },
  } as unknown as CompositeLayer;
  const apply = () =>
    applyFxClip(
      resources,
      { framebuffer: {} as WebGLFramebuffer, region: source },
      { width: WIDTH, height: HEIGHT },
      entry,
      [] as PreparedEffectStep[],
      { time: 2 } as FrameContext,
    );
  return { calls, runs, apply, source };
}

const names = (calls: Call[]) => calls.map((call) => call.name);

describe("applyFxClip", () => {
  it("leaves the composite alone at 0% opacity without running the chain", () => {
    for (const opacity of [0, -0.5, Number.NaN]) {
      const { calls, runs, apply } = setup(opacity, region("adjusted"));
      apply();
      assert.equal(runs.length, 0, `opacity ${opacity}`);
      assert.deepEqual(calls, [], `opacity ${opacity}`);
    }
  });

  it("draws nothing when the chain yields no picture", () => {
    const { calls, runs, apply } = setup(1, null);
    apply();
    assert.equal(runs.length, 1);
    assert.deepEqual(calls, []);
  });

  it("draws nothing when the chain hands back the composite unchanged", () => {
    const { calls, runs, apply, source } = setup(1, "source");
    apply();
    assert.equal(runs.length, 1);
    assert.equal(runs[0][0], source);
    assert.deepEqual(runs[0].slice(1, 3), [WIDTH, HEIGHT]);
    assert.deepEqual(runs[0][4], {
      time: 2,
      clipProgress: 0.25,
      resolution: [WIDTH, HEIGHT],
      bottomUp: true,
    });
    assert.deepEqual(calls, []);
  });

  it("replaces the composite outright at full opacity", () => {
    const { calls, apply } = setup(1, region("adjusted"));
    apply();
    assert.ok(calls.some((c) => c.name === "disable" && c.args[0] === "BLEND"));
    assert.ok(!calls.some((c) => c.name === "enable" && c.args[0] === "BLEND"));
    assert.ok(!names(calls).includes("blendFunc"));
    assert.equal(names(calls).at(-1), "drawArrays");
  });

  it("mixes the result over the composite by a partial opacity", () => {
    const { calls, apply } = setup(0.4, region("adjusted"));
    apply();
    const blendAt = calls.findIndex(
      (c) => c.name === "enable" && c.args[0] === "BLEND",
    );
    const drawAt = names(calls).indexOf("drawArrays");
    assert.ok(blendAt >= 0 && blendAt < drawAt);
    assert.deepEqual(
      calls.find((c) => c.name === "blendColor")?.args,
      [0, 0, 0, 0.4],
    );
    assert.deepEqual(calls.find((c) => c.name === "blendFunc")?.args, [
      "CONSTANT_ALPHA",
      "ONE_MINUS_CONSTANT_ALPHA",
    ]);
    assert.ok(
      !calls.some((c) => c.name === "disable" && c.args[0] === "BLEND"),
    );
    assert.deepEqual(calls.find((c) => c.name === "bindTexture")?.args[1], {
      name: "adjusted",
    });
  });
});
