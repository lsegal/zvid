// The effect chain's render targets allocate, pool and free WebGL
// textures and framebuffers.
/// <reference lib="dom" />
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { renderStats } from "../render-stats.ts";
import { ChainTargets } from "./chain-targets.ts";

type Handle = { kind: string; id: number };

type FakeGlOptions = {
  maxTextureSize?: number;
  failTexture?: boolean;
  failFramebuffer?: boolean;
  framebufferStatus?: number;
};

// A WebGLRenderingContext stand-in that tracks the textures and
// framebuffers alive and the sizes textures are allocated at.
function createFakeGl(options: FakeGlOptions = {}) {
  let nextId = 1;
  const live = new Set<Handle>();
  const textureSizes: Array<[number, number]> = [];
  const create = (kind: string, fail?: boolean) => () => {
    if (fail) {
      return null;
    }
    const handle = { kind, id: nextId++ };
    live.add(handle);
    return handle;
  };
  const release = (handle: Handle) => {
    assert.ok(live.delete(handle), `${handle.kind} freed twice or unknown`);
  };
  const gl = {
    MAX_TEXTURE_SIZE: 0x0d33,
    TEXTURE_2D: 0x0de1,
    FRAMEBUFFER: 0x8d40,
    FRAMEBUFFER_COMPLETE: 0x8cd5,
    getParameter: () => options.maxTextureSize ?? 0,
    createTexture: create("texture", options.failTexture),
    createFramebuffer: create("framebuffer", options.failFramebuffer),
    deleteTexture: release,
    deleteFramebuffer: release,
    bindTexture: () => {},
    texParameteri: () => {},
    texImage2D: (...args: unknown[]) => {
      textureSizes.push([args[3] as number, args[4] as number]);
    },
    bindFramebuffer: () => {},
    framebufferTexture2D: () => {},
    checkFramebufferStatus: () => options.framebufferStatus ?? 0x8cd5,
  };
  return {
    gl: gl as unknown as WebGLRenderingContext,
    live,
    textureSizes,
  };
}

describe("ChainTargets", () => {
  it("throws when WebGL cannot allocate a texture or framebuffer", () => {
    for (const failure of [{ failTexture: true }, { failFramebuffer: true }]) {
      const { gl } = createFakeGl(failure);
      const targets = new ChainTargets(gl);
      assert.throws(
        () => targets.getScene(32, 32),
        /Failed to allocate WebGL effect framebuffer/,
      );
    }
  });

  it("frees an incomplete framebuffer and its texture before throwing", () => {
    const { gl, live } = createFakeGl({ framebufferStatus: 0x8cd6 });
    const targets = new ChainTargets(gl);
    assert.throws(
      () => targets.getLayer(10, 10),
      /WebGL effect framebuffer is incomplete \(36054\)/,
    );
    assert.equal(live.size, 0);
  });

  it("counts every target it allocates", () => {
    const { gl } = createFakeGl();
    const targets = new ChainTargets(gl);
    const before = renderStats.targetAllocations;
    targets.getScene(8, 8);
    targets.get(targets.pingPong, 8, 8, 2);
    assert.equal(renderStats.targetAllocations, before + 3);
  });

  it("reuses the scene at the same size and replaces it at another", () => {
    const { gl, live, textureSizes } = createFakeGl();
    const targets = new ChainTargets(gl);
    const first = targets.getScene(100, 50);
    assert.equal(targets.getScene(100, 50), first);
    assert.equal(live.size, 2);

    const second = targets.getScene(200, 80);
    assert.notEqual(second, first);
    assert.deepEqual([second.width, second.height], [200, 80]);
    assert.ok(!live.has(first.texture as unknown as Handle));
    assert.ok(!live.has(first.framebuffer as unknown as Handle));
    assert.equal(live.size, 2);
    assert.deepEqual(textureSizes, [
      [100, 50],
      [200, 80],
    ]);
  });

  it("allocates a new set when a pooled one has too few targets", () => {
    const { gl, live } = createFakeGl();
    const targets = new ChainTargets(gl);
    const [single] = targets.get(targets.stage, 16, 16, 1);
    const pair = targets.get(targets.stage, 16, 16, 2);
    assert.equal(pair.length, 2);
    assert.ok(!pair.includes(single));
    // The single set is still pooled and reused for a one-target request.
    assert.deepEqual(targets.get(targets.stage, 16, 16, 1), [single]);
    assert.equal(live.size, 6);
  });

  it("buckets pooled sizes unless exact, capped by the max texture size", () => {
    const { gl, textureSizes } = createFakeGl({ maxTextureSize: 100 });
    const targets = new ChainTargets(gl);
    targets.get(targets.analysis, 70, 10, 1);
    assert.deepEqual(textureSizes.at(-1), [100, 64]);

    targets.exact = true;
    const [exact] = targets.get(targets.analysis, 70, 10, 1);
    assert.deepEqual([exact.width, exact.height], [70, 10]);
    // An exact request doesn't reuse a larger bucketed target.
    assert.equal(textureSizes.length, 2);
  });

  it("falls back to a 4096 max texture size when WebGL reports none", () => {
    const { gl, textureSizes } = createFakeGl();
    const targets = new ChainTargets(gl);
    // A zero cap would leave the picture unbucketed at 70 × 1.
    targets.get(targets.analysis, 70, 1, 1);
    assert.deepEqual(textureSizes.at(-1), [128, 64]);
    targets.get(targets.analysis, 5000, 1, 1);
    assert.deepEqual(textureSizes.at(-1), [5000, 64]);
  });

  it("keeps a mask pool per slot and an arrangement pool per depth", () => {
    const { gl, live } = createFakeGl();
    const targets = new ChainTargets(gl);
    const maskA = targets.getMask(30, 20, 0);
    const maskB = targets.getMask(30, 20, 1);
    assert.notEqual(maskA.framebuffer, maskB.framebuffer);
    assert.equal(targets.getMask(30, 20, 0).framebuffer, maskA.framebuffer);

    const outer = targets.getArrangement(0, 30, 20);
    const inner = targets.getArrangement(1, 30, 20);
    assert.notEqual(outer.framebuffer, inner.framebuffer);
    assert.equal(
      targets.getArrangement(0, 30, 20).framebuffer,
      outer.framebuffer,
    );
    assert.deepEqual(outer.region.uvScale, [30 / 64, 20 / 64]);
    assert.equal(live.size, 8);
  });

  it("frees every pooled target and the scene on releaseAll", () => {
    const { gl, live } = createFakeGl();
    const targets = new ChainTargets(gl);
    targets.getScene(40, 40);
    targets.getLayer(40, 40);
    targets.getMask(40, 40, 0);
    targets.getMask(40, 40, 2);
    targets.getArrangement(0, 40, 40);
    targets.get(targets.pingPong, 40, 40, 2);
    targets.get(targets.stage, 40, 40, 1);
    targets.get(targets.analysis, 40, 40, 1);
    assert.equal(live.size, 18);

    targets.releaseAll();
    assert.equal(live.size, 0);

    // Released twice frees nothing more, and the pools work afterwards.
    targets.releaseAll();
    const scene = targets.getScene(40, 40);
    targets.getMask(40, 40, 0);
    assert.equal(live.size, 4);
    assert.ok(live.has(scene.texture as unknown as Handle));
  });
});
