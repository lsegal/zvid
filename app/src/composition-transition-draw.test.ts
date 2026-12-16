import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { sceneClearColor } from "./composition-clear-color.ts";
import type {
  CompositeLayer,
  FrameContext,
  WebGlResources,
} from "./composition-draw.ts";
import type { DrawnMask } from "./composition-layer-mask.ts";
import type { LayerDrawStep } from "./composition-layout.ts";
import { drawTransition } from "./composition-transition-draw.ts";
import {
  DEFAULT_COMPOSITION_ORDER,
  Z_ORDER_COMPOSITION,
} from "./fx/effects/order/order.ts";
import type { PreparedEffectStep, TextureRegion } from "./fx-shaders/chain.ts";

type Call = [string, ...unknown[]];
type Step = LayerDrawStep<CompositeLayer>;
type TransitionStep = Step & { type: "transition" };
type Target = {
  framebuffer: WebGLFramebuffer | null;
  width: number;
  height: number;
  region?: TextureRegion;
};

const region = (name: string): TextureRegion =>
  ({
    texture: `${name}-texture`,
    uvScale: [1, 1],
    uvMax: [1, 1],
  }) as unknown as TextureRegion;

// A WebGL context that records every call in order. Its constants are
// their own names, so the calls read as the code wrote them.
function recordingGl(calls: Call[]) {
  return new Proxy(
    {},
    {
      get: (_target, prop) => {
        const name = String(prop);
        if (/^[A-Z0-9_]+$/.test(name)) return name;
        return (...args: unknown[]) => {
          calls.push([name, ...args]);
        };
      },
    },
  ) as unknown as WebGLRenderingContext;
}

// Uniform locations named for their uniform, prefixed by `program`.
const locations = (program: string) =>
  new Proxy({}, { get: (_target, prop) => `${program}.${String(prop)}` });

type Options = {
  transition?: object;
  opacity?: number;
  runResult?: TextureRegion | null;
};

function setup(options: Options = {}) {
  const calls: Call[] = [];
  const gl = recordingGl(calls);
  const targets: { key: number; width: number; height: number }[] = [];
  const runs: unknown[][] = [];
  const transitionDraws: unknown[][] = [];
  const resources = {
    gl,
    program: "composite-program",
    positionBuffer: "position-buffer",
    uniforms: locations("composite"),
    masked: {
      program: "masked-program",
      uniforms: locations("masked"),
      maskPremultiplied: "masked.maskPremultiplied",
      mask: "masked.mask",
      maskSize: "masked.maskSize",
      maskUvScale: "masked.maskUvScale",
      maskUvMax: "masked.maskUvMax",
      maskInvert: "masked.maskInvert",
    },
    effectChain: {
      getArrangementTarget: (key: number, width: number, height: number) => {
        targets.push({ key, width, height });
        return {
          framebuffer: `fb${key}`,
          region: region(`target${key}`),
        };
      },
      run: (...args: unknown[]) => {
        runs.push(args);
        return options.runResult === null
          ? undefined
          : (options.runResult ?? region("processed"));
      },
    },
    transitions: {
      draw: (...args: unknown[]) => {
        transitionDraws.push(args);
      },
    },
  } as unknown as WebGlResources;
  const transition =
    "transition" in options ? options.transition : { type: "Crossfade" };
  const entry = {
    transition,
    clipProgress: 0.25,
    visual: { opacity: options.opacity ?? 1 },
  } as unknown as CompositeLayer;
  const outgoing = [{ type: "fx", entry: "out" }] as unknown as Step[];
  const incoming = [{ type: "fx", entry: "in" }] as unknown as Step[];
  const step = {
    type: "transition",
    entry,
    order: Z_ORDER_COMPOSITION,
    outgoing,
    incoming,
  } as TransitionStep;
  const parent: Target = {
    framebuffer: "parent-fb" as unknown as WebGLFramebuffer,
    width: 320,
    height: 180,
  };
  const drawn: { steps: Step[]; target: Target; depth: number }[] = [];
  const drawSteps = (steps: Step[], target: Target, depth: number) => {
    drawn.push({ steps, target, depth });
    calls.push(["drawSteps", steps]);
  };
  return {
    calls,
    targets,
    runs,
    transitionDraws,
    resources,
    entry,
    step,
    parent,
    drawn,
    drawSteps,
    outgoing,
    incoming,
  };
}

const frame = { time: 2.5 } as FrameContext;
const fxSteps = [{ id: "blur" }] as unknown as PreparedEffectStep[];

// The textures the parent's quads are drawn from, in draw order.
function parentDraws(calls: Call[]) {
  const pictures: { texture: unknown; program: unknown }[] = [];
  let framebuffer: unknown;
  let program: unknown;
  let texture: unknown;
  for (const [name, ...args] of calls) {
    if (name === "bindFramebuffer") framebuffer = args[1];
    else if (name === "useProgram") program = args[0];
    else if (name === "bindTexture") texture = args[1];
    else if (name === "drawArrays" && framebuffer === "parent-fb") {
      pictures.push({ texture, program });
    }
  }
  return pictures;
}

function uniformValues(calls: Call[], location: string) {
  return calls
    .filter(([name, at]) => name.startsWith("uniform") && at === location)
    .map(([, , ...values]) => values);
}

describe("drawTransition", () => {
  it("draws nothing for an FX clip without Transition settings", () => {
    const t = setup({ transition: undefined });
    let maskDrawn = false;
    drawTransition(
      t.resources,
      t.step,
      t.parent,
      0,
      t.drawSteps,
      [],
      frame,
      () => {
        maskDrawn = true;
        return undefined;
      },
    );
    assert.deepEqual(t.calls, []);
    assert.deepEqual(t.targets, []);
    assert.equal(maskDrawn, false);
  });

  it("draws each comp into its own target and blends them", () => {
    const t = setup();
    drawTransition(
      t.resources,
      t.step,
      t.parent,
      1,
      t.drawSteps,
      [],
      frame,
      () => undefined,
    );

    // Depth 1's comps and blend use pool keys -4, -5 and -6.
    assert.deepEqual(
      t.targets.map(({ key }) => key),
      [-4, -5, -6],
    );
    for (const target of t.targets) {
      assert.equal(target.width, 320);
      assert.equal(target.height, 180);
    }

    // Each comp's steps go into its target one level deeper, after the
    // target is cleared to what the canvas shows where nothing is drawn.
    assert.deepEqual(
      t.drawn.map(({ steps, target, depth }) => ({
        steps,
        framebuffer: target.framebuffer,
        width: target.width,
        height: target.height,
        depth,
      })),
      [
        {
          steps: t.outgoing,
          framebuffer: "fb-4",
          width: 320,
          height: 180,
          depth: 2,
        },
        {
          steps: t.incoming,
          framebuffer: "fb-5",
          width: 320,
          height: 180,
          depth: 2,
        },
      ],
    );
    const clearColor = sceneClearColor(Z_ORDER_COMPOSITION);
    for (const [index, steps] of [t.outgoing, t.incoming].entries()) {
      const drawAt = t.calls.findIndex(
        ([name, arg]) => name === "drawSteps" && arg === steps,
      );
      const before = t.calls.slice(0, drawAt);
      const bound = before.findLast(([name]) => name === "bindFramebuffer");
      assert.deepEqual(bound, [
        "bindFramebuffer",
        "FRAMEBUFFER",
        `fb${-4 - index}`,
      ]);
      assert.deepEqual(before.at(-2), ["clearColor", ...clearColor]);
      assert.deepEqual(before.at(-1), ["clear", "COLOR_BUFFER_BIT"]);
      // A comp may leave the scissor on; it is off again for the next.
      assert.deepEqual(t.calls[drawAt + 1], ["disable", "SCISSOR_TEST"]);
    }

    // The type blends the comps' pictures into the blend target.
    assert.deepEqual(t.transitionDraws, [
      [
        "fb-6",
        320,
        180,
        region("target-4"),
        region("target-5"),
        { type: "Crossfade" },
      ],
    ]);

    // With no other effects, the blend alone is drawn over the parent,
    // flipped, premultiplied, at full opacity.
    assert.deepEqual(t.runs, []);
    assert.deepEqual(parentDraws(t.calls), [
      { texture: "target-6-texture", program: "composite-program" },
    ]);
    assert.deepEqual(uniformValues(t.calls, "composite.axisY"), [[-0, -1]]);
    assert.deepEqual(uniformValues(t.calls, "composite.opacity"), [[1]]);
    assert.ok(
      t.calls.some((call) => call[0] === "blendColor" && call[4] === 1),
    );
  });

  it("clears empty comps to the Order's border over the background", () => {
    const t = setup();
    const order = {
      ...DEFAULT_COMPOSITION_ORDER,
      borderColor: { r: 255, g: 0, b: 0, a: 0.5 },
    };
    drawTransition(
      t.resources,
      { ...t.step, order, outgoing: [], incoming: [] },
      t.parent,
      0,
      t.drawSteps,
      [],
      frame,
      () => undefined,
    );
    const clears = t.calls.filter(([name]) => name === "clearColor");
    assert.equal(clears.length, 2);
    for (const call of clears) {
      assert.deepEqual(call, ["clearColor", ...sceneClearColor(order)]);
    }
    assert.deepEqual(
      t.drawn.map(({ steps }) => steps),
      [[], []],
    );
    assert.deepEqual(
      t.targets.map(({ key }) => key),
      [-1, -2, -3],
    );
  });

  it("runs the clip's other effects on the blend and draws their result", () => {
    const t = setup();
    drawTransition(
      t.resources,
      t.step,
      t.parent,
      0,
      t.drawSteps,
      fxSteps,
      frame,
      () => undefined,
    );
    assert.deepEqual(t.runs, [
      [
        region("target-3"),
        320,
        180,
        fxSteps,
        {
          time: 2.5,
          clipProgress: 0.25,
          resolution: [320, 180],
          bottomUp: true,
        },
      ],
    ]);
    // At full opacity and with no Mask, the result replaces the blend.
    assert.deepEqual(parentDraws(t.calls), [
      { texture: "processed-texture", program: "composite-program" },
    ]);
  });

  it("falls back to the blend when the effects draw nothing", () => {
    const t = setup({ runResult: null });
    drawTransition(
      t.resources,
      t.step,
      t.parent,
      0,
      t.drawSteps,
      fxSteps,
      frame,
      () => undefined,
    );
    assert.equal(t.runs.length, 1);
    assert.deepEqual(parentDraws(t.calls), [
      { texture: "target-3-texture", program: "composite-program" },
    ]);
  });

  it("fades the effects' result over the blend by the clip's Opacity", () => {
    const t = setup({ opacity: 0.4 });
    drawTransition(
      t.resources,
      t.step,
      t.parent,
      0,
      t.drawSteps,
      fxSteps,
      frame,
      () => undefined,
    );
    assert.deepEqual(parentDraws(t.calls), [
      { texture: "target-3-texture", program: "composite-program" },
      { texture: "processed-texture", program: "composite-program" },
    ]);
    assert.deepEqual(uniformValues(t.calls, "composite.opacity"), [[1], [0.4]]);
  });

  it("applies the effects where the clip's Mask lets them", () => {
    const t = setup();
    const mask: DrawnMask = { region: region("mask"), mode: "subtractive" };
    let maskDraws = 0;
    drawTransition(
      t.resources,
      t.step,
      t.parent,
      0,
      t.drawSteps,
      fxSteps,
      frame,
      () => {
        maskDraws += 1;
        // The Mask is drawn after the blend.
        assert.equal(t.transitionDraws.length, 1);
        return mask;
      },
    );
    assert.equal(maskDraws, 1);
    assert.equal(t.runs.length, 1);
    // The blend is drawn whole, then the effects' result through the Mask.
    assert.deepEqual(parentDraws(t.calls), [
      { texture: "target-3-texture", program: "composite-program" },
      { texture: "processed-texture", program: "masked-program" },
    ]);
    assert.deepEqual(uniformValues(t.calls, "masked.maskInvert"), [[1]]);
    assert.deepEqual(uniformValues(t.calls, "masked.maskPremultiplied"), [[1]]);
    assert.deepEqual(uniformValues(t.calls, "masked.axisY"), [[-0, -1]]);
  });

  it("skips the effects when the Mask lets them apply nowhere", () => {
    const t = setup({ opacity: 0.5 });
    drawTransition(
      t.resources,
      t.step,
      t.parent,
      0,
      t.drawSteps,
      fxSteps,
      frame,
      () => false,
    );
    assert.deepEqual(t.runs, []);
    assert.deepEqual(parentDraws(t.calls), [
      { texture: "target-3-texture", program: "composite-program" },
    ]);
  });
});
