// Retime blends, drawn with a WebGL stand-in and recording fakes for the
// arrangement-target pool and the transition drawer.
/// <reference lib="dom" />
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import type { WebGlResources } from "./composition-draw.ts";
import { retimeBlendedTexture } from "./composition-retime-blend.ts";
import { createSourceTextures } from "./composition-textures.ts";
import type { TransitionSettings } from "./fx/effects/transition/transition.ts";
import type { TextureRegion } from "./fx-shaders/targets.ts";

// A WebGLRenderingContext stand-in: textures are numbered objects,
// constants resolve to their own names, and other calls are ignored.
function createFakeGl() {
  let nextId = 1;
  const methods: Record<string, (...args: never[]) => unknown> = {
    createTexture: () => ({ id: nextId++ }),
  };
  return new Proxy(methods, {
    get(target, property) {
      if (typeof property !== "string") return undefined;
      if (property in target) return target[property];
      if (/^[A-Z0-9_]+$/.test(property)) return property;
      return () => undefined;
    },
  }) as unknown as WebGLRenderingContext;
}

class FakeVideo {
  readyState = 4;
  paused = true;
  seeking = false;
  currentTime = 0;
  currentSrc = "blob:next";
  src = "blob:next";
  videoWidth = 640;
  videoHeight = 360;
}

type TargetRequest = { depth: number; width: number; height: number };
type TransitionDraw = {
  framebuffer: unknown;
  width: number;
  height: number;
  from: TextureRegion;
  to: TextureRegion;
  settings: TransitionSettings;
};

function createResources() {
  const targetRequests: TargetRequest[] = [];
  const draws: TransitionDraw[] = [];
  const framebuffer = { name: "blend-framebuffer" };
  const region: TextureRegion = {
    texture: { name: "blend-texture" } as unknown as WebGLTexture,
    uvScale: [0.5, 0.5],
    uvMax: [0.5, 0.5],
  };
  const resources = {
    ...createSourceTextures(createFakeGl()),
    effectChain: {
      getArrangementTarget(depth: number, width: number, height: number) {
        targetRequests.push({ depth, width, height });
        return { framebuffer, region };
      },
    },
    transitions: {
      draw(
        target: unknown,
        width: number,
        height: number,
        from: TextureRegion,
        to: TextureRegion,
        settings: TransitionSettings,
      ) {
        draws.push({ framebuffer: target, width, height, from, to, settings });
      },
    },
  } as unknown as WebGlResources;
  return { resources, targetRequests, draws, framebuffer, region };
}

const ownTexture = { name: "own" } as unknown as WebGLTexture;
const frame = { texture: ownTexture, width: 1080, height: 1920 };

function entry(blend?: {
  sourceKey: string;
  mediaTime: number;
  weight: number;
}) {
  return {
    sourceKey: "clip-a",
    media: { width: 1080, height: 1920 },
    mediaTime: 1,
    blend,
  };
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

function assertOwnFrame(region: TextureRegion) {
  assert.deepEqual(region, {
    texture: ownTexture,
    uvScale: [1, 1],
    uvMax: [1, 1],
  });
}

describe("retimeBlendedTexture", () => {
  it("draws the clip's own frame when no Retime blends it", () => {
    const { resources, targetRequests, draws } = createResources();
    assertOwnFrame(retimeBlendedTexture(resources, entry(), new Map(), frame));
    assert.equal(targetRequests.length, 0);
    assert.equal(draws.length, 0);
  });

  it("draws the clip's own frame while the blend has no weight", () => {
    const { resources, draws } = createResources();
    const next = new FakeVideo() as unknown as HTMLMediaElement;
    for (const weight of [0, -0.25]) {
      const region = retimeBlendedTexture(
        resources,
        entry({ sourceKey: "clip-a@next", mediaTime: 1.04, weight }),
        new Map([["clip-a@next", next]]),
        frame,
      );
      assertOwnFrame(region);
    }
    assert.equal(draws.length, 0);
    assert.equal(resources.textureMap.has("clip-a@next"), false);
  });

  it("draws the clip's own frame until the next frame has an element", () => {
    const { resources, draws } = createResources();
    const region = retimeBlendedTexture(
      resources,
      entry({ sourceKey: "clip-a@next", mediaTime: 1.04, weight: 0.5 }),
      new Map(),
      frame,
    );
    assertOwnFrame(region);
    assert.equal(draws.length, 0);
  });

  it("draws the clip's own frame until the next frame has decoded", () => {
    const { resources, draws } = createResources();
    const next = new FakeVideo();
    next.readyState = 1;
    const region = retimeBlendedTexture(
      resources,
      entry({ sourceKey: "clip-a@next", mediaTime: 1.04, weight: 0.5 }),
      new Map([["clip-a@next", next as unknown as HTMLMediaElement]]),
      frame,
    );
    assertOwnFrame(region);
    assert.equal(draws.length, 0);
  });

  it("crossfades the frame toward the next one, weight of the way through", () => {
    const { resources, targetRequests, draws, framebuffer, region } =
      createResources();
    const next = new FakeVideo() as unknown as HTMLMediaElement;
    const blended = retimeBlendedTexture(
      resources,
      entry({ sourceKey: "clip-a@next", mediaTime: 1.04, weight: 0.3 }),
      new Map([
        ["clip-a", new FakeVideo() as unknown as HTMLMediaElement],
        ["clip-a@next", next],
      ]),
      frame,
    );

    assert.equal(blended, region);
    // The next frame is uploaded under the blend's own source key.
    const nextTexture = resources.textureMap.get("clip-a@next");
    assert.ok(nextTexture);
    assert.equal(resources.textureMap.has("clip-a"), false);
    // It is drawn into the pool's reserved depth at the frame's size.
    assert.deepEqual(targetRequests, [
      { depth: -1, width: 1080, height: 1920 },
    ]);
    assert.equal(draws.length, 1);
    const [draw] = draws;
    assert.equal(draw?.framebuffer, framebuffer);
    assert.equal(draw?.width, 1080);
    assert.equal(draw?.height, 1920);
    assertOwnFrame(draw?.from as TextureRegion);
    assert.deepEqual(draw?.to, {
      texture: nextTexture,
      uvScale: [1, 1],
      uvMax: [1, 1],
    });
    assert.deepEqual(draw?.settings, {
      type: "Dissolve",
      direction: [1, 0],
      softness: 0,
      irisIn: false,
      vertical: false,
      count: 1,
      origin: [0.5, 0.5],
      progress: 0.3,
    });
  });

  it("draws into a whole-pixel target at least one pixel on a side", () => {
    const { resources, targetRequests, draws } = createResources();
    const next = new FakeVideo() as unknown as HTMLMediaElement;
    retimeBlendedTexture(
      resources,
      entry({ sourceKey: "clip-a@next", mediaTime: 1.04, weight: 1 }),
      new Map([["clip-a@next", next]]),
      { texture: ownTexture, width: 640.6, height: 0.2 },
    );
    assert.deepEqual(targetRequests, [{ depth: -1, width: 641, height: 1 }]);
    assert.equal(draws[0]?.width, 641);
    assert.equal(draws[0]?.height, 1);
    assert.equal(draws[0]?.settings.progress, 1);
  });
});
