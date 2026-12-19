// The LUT media store: its subscription, file loading and errors, bundled
// LUTs, and texture binding when the context can't make one.
/// <reference lib="dom" />
import assert from "node:assert/strict";
import { afterEach, describe, it, mock } from "node:test";
import type { MediaItem } from "../../../media.ts";
import { BUNDLED_LUTS, bundledLutUrl } from "./bundled.ts";
import {
  bindLutTexture,
  getLutError,
  getLutMedia,
  getLutMediaVersion,
  isLutReady,
  loadBundledLuts,
  loadLutFiles,
  readCubeLut,
  setLutMedia,
  subscribeLutMedia,
} from "./lut-media.ts";

// An identity LUT over 2 points a side.
const CUBE = `LUT_3D_SIZE 2
0 0 0
1 0 0
0 1 0
1 1 0
0 0 1
1 0 1
0 1 1
1 1 1
`;

function cubeUrl(text: string, tag: string) {
  // The tag keeps each test's URL, and so its cached load, its own.
  return `data:text/plain;charset=utf-8,${encodeURIComponent(`# ${tag}\n${text}`)}`;
}

function lutItem(name: string, overrides: Partial<MediaItem> = {}): MediaItem {
  return {
    id: name,
    name,
    kind: "lut",
    durationSeconds: 0,
    hasAudio: false,
    hasVideo: false,
    color: "#000",
    accent: "#000",
    previewUrl: cubeUrl(CUBE, name),
    sourcePath: `/looks/${name}`,
    availability: "ready",
    ...overrides,
  };
}

describe("LUT media", () => {
  afterEach(() => {
    mock.restoreAll();
    setLutMedia([]);
  });

  it("keeps only LUT media and notifies subscribers on a change", () => {
    const calls: number[] = [];
    const unsubscribe = subscribeLutMedia(() =>
      calls.push(getLutMediaVersion()),
    );
    const before = getLutMediaVersion();
    const video = { ...lutItem("clip.mp4"), kind: "video" } as MediaItem;
    setLutMedia([lutItem("a.cube"), video]);
    assert.deepEqual(
      getLutMedia().map((item) => item.name),
      ["a.cube"],
    );
    assert.deepEqual(calls, [before + 1]);

    // The same list again is no change.
    setLutMedia([lutItem("a.cube")]);
    assert.equal(getLutMediaVersion(), before + 1);
    assert.deepEqual(calls, [before + 1]);

    unsubscribe();
    setLutMedia([]);
    assert.equal(getLutMediaVersion(), before + 2);
    assert.deepEqual(calls, [before + 1]);
  });

  it("notifies subscribers once a file finishes loading", async () => {
    setLutMedia([lutItem("notify.cube")]);
    let notified = 0;
    const unsubscribe = subscribeLutMedia(() => {
      notified++;
    });
    assert.equal(isLutReady("Custom:/looks/notify.cube"), false);
    await loadLutFiles(["/looks/notify.cube"]);
    unsubscribe();
    assert.equal(notified, 1);
    assert.equal(isLutReady("Custom:/looks/notify.cube"), true);
  });

  it("rejects a file the server won't return", async () => {
    mock.method(
      globalThis,
      "fetch",
      async () => new Response("missing", { status: 404 }),
    );
    await assert.rejects(
      readCubeLut("https://example.invalid/missing.cube"),
      /could not be read \(404\)/,
    );
  });

  it("reports a failed read as the LUT's error", async () => {
    const warn = mock.method(console, "warn", () => {});
    mock.method(
      globalThis,
      "fetch",
      async () => new Response("", { status: 500 }),
    );
    setLutMedia([
      lutItem("down.cube", { previewUrl: "https://example.invalid/down.cube" }),
    ]);
    await loadLutFiles(["/looks/down.cube"]);
    const value = "Custom:/looks/down.cube";
    assert.equal(isLutReady(value), false);
    assert.match(getLutError(value) ?? "", /could not be read \(500\)/);
    assert.equal(warn.mock.callCount(), 1);
  });

  it("reports a non-Error rejection as text", async () => {
    mock.method(console, "warn", () => {});
    mock.method(globalThis, "fetch", async () => {
      throw "offline";
    });
    setLutMedia([
      lutItem("text.cube", { previewUrl: "https://example.invalid/text.cube" }),
    ]);
    await loadLutFiles(["/looks/text.cube"]);
    assert.equal(getLutError("Custom:/looks/text.cube"), "offline");
  });

  it("prefers the media's own error, from when it was imported", () => {
    setLutMedia([lutItem("rejected.cube", { lastError: "Not a LUT." })]);
    assert.equal(getLutError("Custom:/looks/rejected.cube"), "Not a LUT.");
  });

  it("has no error for None, an unknown path, or a loaded file", async () => {
    setLutMedia([lutItem("fine.cube")]);
    await loadLutFiles(["/looks/fine.cube", "/looks/unknown.cube"]);
    assert.equal(getLutError("None"), undefined);
    assert.equal(getLutError("Custom:/looks/unknown.cube"), undefined);
    assert.equal(getLutError("Custom:/looks/fine.cube"), undefined);
    assert.equal(isLutReady("Custom:/looks/unknown.cube"), false);
  });

  it("loads a bundled LUT's file and grades with it once ready", async () => {
    const entry = BUNDLED_LUTS[0];
    const requested: string[] = [];
    mock.method(globalThis, "fetch", async (url: string) => {
      requested.push(url);
      return new Response(CUBE);
    });
    assert.equal(isLutReady(entry.id), false);
    await loadBundledLuts([entry]);
    assert.deepEqual(requested, [bundledLutUrl(entry)]);
    assert.equal(isLutReady(entry.id), true);
    // Matched case-insensitively, as sessions may store it.
    assert.equal(isLutReady(entry.id.toUpperCase()), true);
  });

  it("is never ready for an unknown built-in or None", () => {
    assert.equal(isLutReady("builtin:no-such-look"), false);
    assert.equal(isLutReady("None"), false);
    assert.equal(isLutReady(undefined), false);
  });

  it("binds nothing, and restores unit 0, when no texture can be made", async () => {
    setLutMedia([lutItem("nogl.cube")]);
    await loadLutFiles(["/looks/nogl.cube"]);
    const active: number[] = [];
    let uploads = 0;
    const gl = {
      TEXTURE0: 0x84c0,
      activeTexture(unit: number) {
        active.push(unit);
      },
      createTexture: () => null,
      texImage2D() {
        uploads++;
      },
    } as unknown as WebGLRenderingContext;
    assert.equal(bindLutTexture(gl, "Custom:/looks/nogl.cube", 3), undefined);
    assert.deepEqual(active, [0x84c0 + 3, 0x84c0]);
    assert.equal(uploads, 0);
  });

  it("uploads a texture once per context and rebinds it after", async () => {
    setLutMedia([lutItem("cached.cube")]);
    await loadLutFiles(["/looks/cached.cube"]);
    const value = "Custom:/looks/cached.cube";
    function fakeGl() {
      const texture = {};
      const bound: unknown[] = [];
      let uploads = 0;
      const gl = {
        TEXTURE0: 0x84c0,
        activeTexture() {},
        createTexture: () => texture,
        bindTexture(_target: number, bindTo: unknown) {
          bound.push(bindTo);
        },
        pixelStorei() {},
        texParameteri() {},
        texImage2D() {
          uploads++;
        },
      } as unknown as WebGLRenderingContext;
      return { gl, texture, bound, uploads: () => uploads };
    }
    const first = fakeGl();
    const bound = bindLutTexture(first.gl, value, 2);
    assert.deepEqual(bound?.domainMin, [0, 0, 0]);
    assert.deepEqual(bound?.domainMax, [1, 1, 1]);
    assert.equal(bindLutTexture(first.gl, value, 2), bound);
    assert.equal(first.uploads(), 1);
    assert.deepEqual(first.bound, [first.texture, first.texture]);

    // Another context gets its own texture.
    const second = fakeGl();
    bindLutTexture(second.gl, value, 2);
    assert.equal(second.uploads(), 1);
  });

  it("binds nothing for a LUT that isn't ready", () => {
    const gl = {
      activeTexture() {
        assert.fail("no texture unit should change");
      },
    } as unknown as WebGLRenderingContext;
    assert.equal(bindLutTexture(gl, "None", 1), undefined);
  });
});
