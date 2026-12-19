// Creating and releasing the WebGL resources the compositor draws with.
/// <reference lib="dom" />
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  createWebGlResources,
  disposeWebGlResources,
  ensureWebGlResources,
} from "./composition-draw-resources.ts";
import { POSITION_ATTRIBUTE_LOCATION } from "./fx-shaders/gl.ts";

type Handle = { kind: string; id: number };

// A WebGLRenderingContext stand-in that hands out numbered handles and
// records every buffer upload and every delete. Constants resolve to their
// own names, and calls it doesn't model are accepted and ignored.
function createFakeGl(options: { buffers?: boolean } = {}) {
  let nextId = 1;
  const handle = (kind: string): Handle => ({ kind, id: nextId++ });
  const created: Handle[] = [];
  const create = (kind: string) => () => {
    const made = handle(kind);
    created.push(made);
    return made;
  };
  const uploads: Array<{ buffer: Handle | null; data: number[] }> = [];
  const deleted: Handle[] = [];
  let boundBuffer: Handle | null = null;
  const remove = (target: Handle | null) => {
    if (target) deleted.push(target);
  };
  const methods: Record<string, (...args: never[]) => unknown> = {
    createBuffer: options.buffers === false ? () => null : create("buffer"),
    createTexture: create("texture"),
    createFramebuffer: create("framebuffer"),
    createShader: create("shader"),
    createProgram: create("program"),
    getShaderParameter: () => true,
    getProgramParameter: () => true,
    getAttribLocation: () => POSITION_ATTRIBUTE_LOCATION,
    getUniformLocation: (_program: Handle, name: string) => ({ name }),
    checkFramebufferStatus: () => "FRAMEBUFFER_COMPLETE",
    getParameter: () => 4096,
    bindBuffer: (_target: string, buffer: Handle | null) => {
      boundBuffer = buffer;
    },
    bufferData: (_target: string, data: Float32Array) => {
      uploads.push({ buffer: boundBuffer, data: [...data] });
    },
    deleteBuffer: remove,
    deleteProgram: remove,
    deleteTexture: remove,
    deleteFramebuffer: remove,
    deleteShader: remove,
  };
  const gl = new Proxy(methods, {
    get(target, property) {
      if (typeof property !== "string") return undefined;
      if (property in target) return target[property];
      if (/^[A-Z0-9_]+$/.test(property)) return property;
      return () => undefined;
    },
  }) as unknown as WebGLRenderingContext;
  return { gl, created, uploads, deleted };
}

describe("ensureWebGlResources", () => {
  it("builds the resources on the canvas's WebGL context", () => {
    const { gl } = createFakeGl();
    const requested: unknown[] = [];
    const canvas = {
      getContext: (kind: string, attributes: WebGLContextAttributes) => {
        requested.push([kind, attributes]);
        return gl;
      },
    } as unknown as HTMLCanvasElement;
    const attributes = { alpha: false, premultipliedAlpha: true };

    const resources = ensureWebGlResources(canvas, attributes);

    assert.deepEqual(requested, [["webgl", attributes]]);
    assert.equal(resources.gl, gl);
    assert.equal((resources.program as Handle).kind, "program");
  });

  it("throws when the canvas has no WebGL context", () => {
    const canvas = {
      getContext: () => null,
    } as unknown as HTMLCanvasElement;

    assert.throws(
      () => ensureWebGlResources(canvas, {}),
      /WebGL is unavailable on this device/,
    );
  });
});

describe("createWebGlResources", () => {
  it("uploads a full-canvas quad into the position buffer", () => {
    const { gl, uploads } = createFakeGl();

    const resources = createWebGlResources(gl);

    assert.equal((resources.positionBuffer as Handle).kind, "buffer");
    assert.deepEqual(uploads[0], {
      buffer: resources.positionBuffer,
      data: [-1, -1, 1, -1, -1, 1, 1, 1],
    });
    assert.equal(resources.fxSteps.size, 0);
    assert.deepEqual(resources.drawnLayers, []);
  });

  it("throws when the position buffer cannot be allocated", () => {
    const { gl } = createFakeGl({ buffers: false });

    assert.throws(
      () => createWebGlResources(gl),
      /Failed to allocate WebGL position buffer/,
    );
  });
});

describe("disposeWebGlResources", () => {
  it("deletes the buffer, programs and textures it holds", () => {
    const { gl, deleted } = createFakeGl();
    const resources = createWebGlResources(gl);
    const texture = gl.createTexture() as WebGLTexture;
    resources.textureMap.set("clip-1", texture);
    resources.readyTextureIds.add("clip-1");

    disposeWebGlResources(resources);

    assert.ok(deleted.includes(resources.positionBuffer as Handle));
    for (const program of [
      resources.program,
      resources.fxMask.program,
      resources.maskedFxMask.program,
      resources.masked.program,
    ]) {
      assert.ok(
        deleted.includes(program as Handle),
        `program ${(program as Handle).id} deleted`,
      );
    }
    assert.ok(deleted.includes(texture as Handle));
    assert.equal(resources.textureMap.size, 0);
    assert.equal(resources.readyTextureIds.size, 0);
  });

  it("deletes each precompiled effect program", () => {
    const { gl, created, deleted } = createFakeGl();
    const resources = createWebGlResources(gl);
    const programs = created.filter(({ kind }) => kind === "program");

    disposeWebGlResources(resources);

    const deletedPrograms = new Set(
      deleted.filter(({ kind }) => kind === "program"),
    );
    assert.ok(programs.length > 4, "effect programs were precompiled");
    for (const program of programs) {
      assert.ok(deletedPrograms.has(program), `program ${program.id} deleted`);
    }
  });
});
