// The shared WebGL program helpers: allocation failures free what was made,
// and compile or link errors surface the driver's log.
/// <reference lib="dom" />
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  activateProgram,
  finishProgram,
  isProgramReady,
  linkProgram,
  POSITION_ATTRIBUTE_LOCATION,
  startProgram,
} from "./gl.ts";

type Handle = { kind: "shader" | "program"; type?: number; id: number };

type FakeGlOptions = {
  failShaderType?: number;
  failProgram?: boolean;
  linked?: boolean;
  compiled?: (shader: Handle) => boolean;
  shaderLog?: string | null;
  programLog?: string | null;
  // What the driver reports for COMPLETION_STATUS_KHR.
  ready?: boolean;
};

const VERTEX_SHADER = 0x8b31;
const FRAGMENT_SHADER = 0x8b30;
const LINK_STATUS = 0x8b82;
const COMPILE_STATUS = 0x8b81;
const COMPLETION_STATUS_KHR = 0x91b1;
const PARALLEL = { COMPLETION_STATUS_KHR } as KHR_parallel_shader_compile;

// A WebGLRenderingContext stand-in that records calls and tracks the shaders
// and programs still alive.
function createFakeGl(options: FakeGlOptions = {}) {
  let nextId = 1;
  const live = new Set<Handle>();
  const calls: string[] = [];
  const release = (handle: Handle) => {
    assert.ok(live.delete(handle), `${handle.kind} freed twice or unknown`);
  };
  const gl = {
    VERTEX_SHADER,
    FRAGMENT_SHADER,
    LINK_STATUS,
    COMPILE_STATUS,
    createShader(type: number) {
      calls.push(`createShader ${type}`);
      if (type === options.failShaderType) return null;
      const shader: Handle = { kind: "shader", type, id: nextId++ };
      live.add(shader);
      return shader;
    },
    shaderSource: () => {},
    compileShader: () => {},
    createProgram() {
      calls.push("createProgram");
      if (options.failProgram) return null;
      const program: Handle = { kind: "program", id: nextId++ };
      live.add(program);
      return program;
    },
    attachShader: () => {},
    bindAttribLocation(_program: Handle, index: number, name: string) {
      calls.push(`bindAttribLocation ${index} ${name}`);
    },
    linkProgram: () => calls.push("linkProgram"),
    deleteShader: release,
    deleteProgram: release,
    getProgramParameter(_program: Handle, pname: number) {
      if (pname === LINK_STATUS) return options.linked ?? true;
      assert.equal(pname, COMPLETION_STATUS_KHR);
      return options.ready ?? false;
    },
    getShaderParameter: (shader: Handle) => options.compiled?.(shader) ?? true,
    getShaderInfoLog: () => options.shaderLog ?? null,
    getProgramInfoLog: () => options.programLog ?? null,
    useProgram(this: unknown, program: Handle | null) {
      assert.equal(this, gl);
      calls.push(`useProgram ${program?.id ?? "null"}`);
    },
  };
  return { gl: gl as unknown as WebGLRenderingContext, live, calls };
}

describe("startProgram", () => {
  it("links both shaders with the position attribute bound", () => {
    const { gl, live, calls } = createFakeGl();
    const pending = startProgram(gl, "vs", "fs");
    assert.equal(live.size, 3);
    assert.ok(
      calls.includes(
        `bindAttribLocation ${POSITION_ATTRIBUTE_LOCATION} aPosition`,
      ),
    );
    assert.equal(calls.at(-1), "linkProgram");
    assert.equal((pending.vertexShader as Handle).type, VERTEX_SHADER);
    assert.equal((pending.fragmentShader as Handle).type, FRAGMENT_SHADER);
  });

  it("throws when the vertex shader can't be allocated", () => {
    const { gl, live } = createFakeGl({ failShaderType: VERTEX_SHADER });
    assert.throws(
      () => startProgram(gl, "vs", "fs"),
      /Failed to allocate WebGL shader/,
    );
    assert.equal(live.size, 0);
  });

  it("frees the vertex shader when the fragment shader can't be allocated", () => {
    const { gl, live, calls } = createFakeGl({
      failShaderType: FRAGMENT_SHADER,
    });
    assert.throws(
      () => startProgram(gl, "vs", "fs"),
      /Failed to allocate WebGL shader/,
    );
    assert.equal(live.size, 0);
    assert.ok(!calls.includes("createProgram"));
  });

  it("frees both shaders when the program can't be allocated", () => {
    const { gl, live, calls } = createFakeGl({ failProgram: true });
    assert.throws(
      () => startProgram(gl, "vs", "fs"),
      /Failed to allocate WebGL program/,
    );
    assert.equal(live.size, 0);
    assert.ok(!calls.includes("linkProgram"));
  });
});

describe("isProgramReady", () => {
  it("is false without KHR_parallel_shader_compile", () => {
    const { gl } = createFakeGl();
    assert.equal(isProgramReady(gl, null, startProgram(gl, "vs", "fs")), false);
  });

  it("asks the driver for completion status with the extension", () => {
    const done = createFakeGl({ ready: true });
    const busy = createFakeGl({ ready: false });
    const pendingDone = startProgram(done.gl, "vs", "fs");
    const pendingBusy = startProgram(busy.gl, "vs", "fs");
    assert.equal(isProgramReady(done.gl, PARALLEL, pendingDone), true);
    assert.equal(isProgramReady(busy.gl, PARALLEL, pendingBusy), false);
  });
});

describe("finishProgram", () => {
  it("returns the linked program and frees its shaders", () => {
    const { gl, live } = createFakeGl();
    const program = linkProgram(gl, "vs", "fs") as Handle;
    assert.equal(program.kind, "program");
    assert.deepEqual([...live], [program]);
  });

  it("throws the first failing shader's log and frees everything", () => {
    const { gl, live } = createFakeGl({
      linked: false,
      compiled: (shader) => shader.type !== FRAGMENT_SHADER,
      shaderLog: "ERROR: 0:1: bad fragment",
      programLog: "link log",
    });
    assert.throws(() => linkProgram(gl, "vs", "fs"), /bad fragment/);
    assert.equal(live.size, 0);
  });

  it("falls back to a generic compile error without a shader log", () => {
    const { gl } = createFakeGl({ linked: false, compiled: () => false });
    assert.throws(
      () => linkProgram(gl, "vs", "fs"),
      /^Error: Unknown WebGL shader compile error\.$/,
    );
  });

  it("throws the program log when only linking failed", () => {
    const { gl, live } = createFakeGl({
      linked: false,
      programLog: "varying mismatch",
    });
    assert.throws(() => linkProgram(gl, "vs", "fs"), /varying mismatch/);
    assert.equal(live.size, 0);
  });

  it("falls back to a generic link error without a program log", () => {
    const { gl } = createFakeGl({ linked: false });
    const pending = startProgram(gl, "vs", "fs");
    assert.throws(
      () => finishProgram(gl, pending),
      /^Error: Unknown WebGL link error\.$/,
    );
  });
});

describe("activateProgram", () => {
  it("calls useProgram on the context", () => {
    const { gl, calls } = createFakeGl();
    const program = linkProgram(gl, "vs", "fs") as Handle;
    activateProgram(gl, program as unknown as WebGLProgram);
    activateProgram(gl, null);
    assert.deepEqual(calls.slice(-2), [
      `useProgram ${program.id}`,
      "useProgram null",
    ]);
  });
});
