// drawLayer draws one layer of the composite into its slot with WebGL.
/// <reference lib="dom" />
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { CompositeLayer } from "./composition-draw.ts";
import { drawLayer, type LayerDraw } from "./composition-draw-layer.ts";
import { createWebGlResources } from "./composition-draw-resources.ts";
import { Z_ORDER_COMPOSITION } from "./composition-order.ts";
import { SILENT_AUDIO_BANDS } from "./fx-shaders/audio-bands.ts";
import { resolveEffectChain } from "./fx-shaders/registry.ts";

type Handle = { kind: string; id: number };

type DrawCall = {
  program: Handle | null;
  framebuffer: Handle | null;
  texture: Handle | null;
  maskTexture: Handle | null;
  scissor: number[] | null;
  floats: Record<string, number>;
};

// A WebGLRenderingContext stand-in that tracks the program, framebuffer,
// texture units, scissor and float uniforms, and snapshots them at every
// draw. Constants resolve to their own names, and other calls are ignored.
function createRecordingGl() {
  let nextId = 1;
  const handle = (kind: string): Handle => ({ kind, id: nextId++ });
  const state = {
    program: null as Handle | null,
    framebuffer: null as Handle | null,
    activeTexture: "TEXTURE0",
    textures: new Map<string, Handle | null>(),
    scissor: null as number[] | null,
    floats: {} as Record<string, number>,
  };
  const draws: DrawCall[] = [];
  const methods: Record<string, (...args: never[]) => unknown> = {
    createBuffer: () => handle("buffer"),
    createTexture: () => handle("texture"),
    createFramebuffer: () => handle("framebuffer"),
    createShader: () => handle("shader"),
    createProgram: () => handle("program"),
    getShaderParameter: () => true,
    getProgramParameter: () => true,
    getAttribLocation: () => 0,
    getUniformLocation: (_program: Handle, name: string) => ({ name }),
    checkFramebufferStatus: () => "FRAMEBUFFER_COMPLETE",
    getParameter: () => 4096,
    useProgram: (program: Handle) => {
      state.program = program;
    },
    bindFramebuffer: (_target: string, framebuffer: Handle | null) => {
      state.framebuffer = framebuffer;
    },
    activeTexture: (unit: string) => {
      state.activeTexture = unit;
    },
    bindTexture: (_target: string, texture: Handle | null) => {
      state.textures.set(state.activeTexture, texture);
    },
    scissor: (...box: number[]) => {
      state.scissor = box;
    },
    uniform1f: (location: { name: string }, value: number) => {
      state.floats[location.name] = value;
    },
    drawArrays: () => {
      draws.push({
        program: state.program,
        framebuffer: state.framebuffer,
        texture: state.textures.get("TEXTURE0") ?? null,
        maskTexture: state.textures.get("TEXTURE1") ?? null,
        scissor: state.scissor,
        floats: { ...state.floats },
      });
    },
  };
  const gl = new Proxy(methods, {
    get(target, property) {
      if (typeof property !== "string") return undefined;
      if (property in target) return target[property];
      if (/^[A-Z0-9_]+$/.test(property)) return property;
      return () => undefined;
    },
  }) as unknown as WebGLRenderingContext;
  return { gl, draws, state, handle };
}

class FakeVideo {
  readyState = 4;
  videoWidth = 1080;
  videoHeight = 1920;
}

const globals = globalThis as Record<string, unknown>;
let savedGlobals: Record<string, unknown> = {};

beforeEach(() => {
  savedGlobals = {
    HTMLVideoElement: globals.HTMLVideoElement,
    HTMLMediaElement: globals.HTMLMediaElement,
  };
  globals.HTMLVideoElement = FakeVideo;
  globals.HTMLMediaElement = { HAVE_CURRENT_DATA: 2 };
});

afterEach(() => {
  Object.assign(globals, savedGlobals);
});

function mediaLayer(): CompositeLayer {
  return {
    clip: { startQ: 0 },
    media: { id: "media", width: 1080, height: 1920 },
    sourceKey: "media",
    isInBounds: true,
    laneRank: 0,
    clipProgress: 0.5,
    visual: {
      opacity: 1,
      scale: 1,
      translateX: 0,
      translateY: 0,
      rotationDeg: 0,
      brightness: 0,
      contrast: 1,
      saturation: 1,
      layoutAnchor: "top",
    },
    effectChain: resolveEffectChain([], "lane-0"),
  };
}

function setup(
  overrides: Partial<LayerDraw> = {},
  media: unknown = new FakeVideo(),
) {
  const recording = createRecordingGl();
  const resources = createWebGlResources(recording.gl);
  const mediaRefs = new Map<string, HTMLMediaElement>();
  if (media) mediaRefs.set("media", media as HTMLMediaElement);
  const draw: LayerDraw = {
    resources,
    target: { framebuffer: null, width: 360, height: 640 },
    order: Z_ORDER_COMPOSITION,
    mediaRefs,
    frameContext: { time: 0, audio: SILENT_AUDIO_BANDS, groupClipProgress: 0 },
    entry: mediaLayer(),
    index: 0,
    count: 1,
    motion: undefined,
    ...overrides,
  };
  return { ...recording, resources, draw };
}

describe("drawLayer", () => {
  it("draws nothing for a slot squished to nothing", () => {
    const { draws, state, draw } = setup({
      target: { framebuffer: null, width: 0, height: 640 },
    });
    assert.equal(drawLayer(draw), true);
    assert.deepEqual(draws, []);
    // Not even the scissor is touched.
    assert.equal(state.scissor, null);
  });

  it("draws nothing while it has no video to upload", () => {
    // Its media not loaded yet, or not a video element.
    for (const media of [null, { readyState: 4 }]) {
      const { draws, state, draw } = setup({}, media);
      assert.equal(drawLayer(draw), true);
      assert.deepEqual(draws, []);
      assert.equal(state.scissor, null);
    }
  });

  it("draws its media through the composite program, cropped to its slot", () => {
    const { draws, resources, draw } = setup();
    assert.equal(drawLayer(draw), true);
    assert.equal(draws.length, 1);
    const [call] = draws;
    assert.equal(call.program, resources.program as unknown as Handle);
    assert.equal(call.framebuffer, null);
    assert.deepEqual(call.scissor, [0, 0, 360, 640]);
    assert.equal(call.maskTexture ?? null, null);
  });

  describe("with a mask", () => {
    for (const mode of ["additive", "subtractive"] as const) {
      it(`draws through the masked program reading the ${mode} mask`, () => {
        const { draws, resources, draw, handle } = setup();
        const maskTexture = handle("mask");
        const framebuffer = { kind: "framebuffer", id: -1 };
        const masked: LayerDraw = {
          ...draw,
          target: {
            framebuffer: framebuffer as unknown as WebGLFramebuffer,
            width: 360,
            height: 640,
          },
          mask: {
            region: {
              texture: maskTexture as unknown as WebGLTexture,
              uvScale: [1, 1],
              uvMax: [1, 1],
            },
            mode,
          },
        };
        assert.equal(drawLayer(masked), true);
        assert.equal(draws.length, 1);
        const [call] = draws;
        assert.equal(
          call.program,
          resources.masked.program as unknown as Handle,
        );
        assert.equal(call.framebuffer, framebuffer);
        // The layer's media on unit 0 and the mask on unit 1.
        assert.equal(call.maskTexture, maskTexture);
        assert.notEqual(call.texture, maskTexture);
        assert.equal(call.floats.uMaskInvert, mode === "subtractive" ? 1 : 0);
        assert.deepEqual(call.scissor, [0, 0, 360, 640]);
      });
    }
  });
});
